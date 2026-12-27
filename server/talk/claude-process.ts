/**
 * One long-lived Claude Code CLI process, driven over its stream-json protocol:
 * newline-delimited JSON on stdin and stdout.
 *
 * Which program that is, and how its arguments get to it, is the business of the place
 * it runs in (`claude-place.ts`): on Windows itself, or in WSL.
 *
 * `--bare` is never passed: with it Claude Code takes only an API key and never reads the login the user has made in it.
 *
 * ## What it reads from the cache
 *
 * Claude Code puts the end of the system prompt down as a point up to which Claude's cache is read and written. A front process is
 * told in there which avatar it is, so with one text every avatar would have all of the rules written anew. So the rules go before a
 * line with {@link PROMPT_SPLIT}, for which Claude Code sends two blocks, each with a point of its own (measured with 2.1.358).
 * Another avatar on the same model and within the hour finds the first one there. There are two of these: for an avatar
 * that can have work done, alone or as the first, and for one that cannot. The working directory, the day and the model stand behind
 * the first message and so are in nobody's way.
 *
 * ## How it ends
 *
 * Closing stdin is what ends the CLI: an idle one exits in about 0.5 s, and a
 * busy one too when an interrupt precedes the close. One that has a command running in the
 * background waits for that instead. So {@link ClaudeProcess.close} closes stdin first, and
 * what is still there after the grace period is ended without being asked, with all that it
 * has started.
 *
 * @module talk/claude-process
 */

import type { SubprocessHandle, SubprocessRuntime } from '../host/platform.ts'
import type { Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import type { Root } from '../host/process-tree.ts'
import { withoutSecrets } from '../host/secrets.ts'
import type { ClaudePlace, EndedCli, Launch, PipedRun, Started } from './claude-place.ts'
import type { Instructions } from './prompt.ts'
import { modeArgs } from './worker-mode.ts'
import type { Mode } from './worker-mode.ts'

/** One parsed protocol line. */
export type ClaudeMessage = Record<string, unknown>

/** Bytes of a process's stderr kept for the failure message. */
const STDERR_TAIL = 4096
/** How much of the beginning of a longer one is left out: more than a name and the beginning of its value, which could not be told for a key any more. */
const CUT_EDGE = 64
/** Longest protocol line kept; a longer one is dropped whole. */
const LINE_CAP = 32 * 1024 * 1024
/** A tool result longer than this is skipped unparsed, because parsing megabytes would stall the event loop. The worker's log then shows the call without its output. */
const TOOL_RESULT_PARSE_CAP = 64 * 1024
/** How every tool-result line starts. */
const USER_LINE_PREFIX = '{"type":"user"'

/** The line at which Claude Code (from 2.1.275 on) parts a system prompt in what stays the same and the rest. The model does not see it. */
export const PROMPT_SPLIT = '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__'

/** The only tools the front process has. */
export const FRONT_TOOLS = ['WebSearch', 'WebFetch'] as const

/** Has Claude Code ask before every page, also before one on a site that it opens without a question otherwise. */
const ASK_FOR_PAGES = JSON.stringify({ permissions: { ask: ['WebFetch'] } })

/**
 * CLI arguments of the front process: the web and no other tool, no settings of the user's, no MCP,
 * nothing saved. It searches without asking. Before it opens a page it asks the host, which says
 * at once whether it may (`web-addresses.ts`), and refuses anything else it could ask for.
 * @param model - alias or full model name.
 * @param effort - reasoning effort, or an empty string for the CLI's default.
 * @param instructions - the standing instructions.
 * @returns the arguments after the executable.
 */
export function frontArgs(model: string, effort: string, { shared, own }: Instructions): string[] {
  return [
    '-p',
    '--model', model,
    ...(effort === '' ? [] : ['--effort', effort]),
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--verbose',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--setting-sources', '',
    '--tools', FRONT_TOOLS.join(','),
    '--allowedTools', 'WebSearch',
    '--settings', ASK_FOR_PAGES,
    '--permission-mode', 'default',
    '--permission-prompt-tool', 'stdio',
    '--system-prompt', own === '' ? shared : `${shared}\n${PROMPT_SPLIT}\n${own}`,
  ]
}

/**
 * What a Claude Code of the worker's is started on: a new session under an id of
 * our own, one there is already, or a copy of that under an id of its own, which
 * leaves the original as it is.
 */
export type SessionStart = { create: string } | { resume: string } | { copy: string; create: string }

/**
 * The CLI's arguments for a session.
 * @param session - what to start on; undefined for a new session whose id the CLI chooses.
 * @returns the arguments; none for undefined.
 */
export function sessionArgs(session: SessionStart | undefined): string[] {
  if (session === undefined) return []
  if ('resume' in session) return ['--resume', session.resume]
  return [...('copy' in session ? ['--resume', session.copy, '--fork-session'] : []), '--session-id', session.create]
}

/** What a Claude Code needs beside its arguments. */
export interface SessionSetup {
  env: Readonly<Record<string, string>>
  /** Settings, for an interactive one. */
  settings: Readonly<Record<string, unknown>>
}

/** Higher than any age in minutes and any number of tokens. */
const NEVER = '1000000000'

/**
 * What a Claude Code needs to go on with a session by itself, all of it for that
 * process only. Nobody may be at the screen, so it must not ask how to go on with
 * one that is long or old. It keeps the whole conversation instead of a summary.
 * A turn that was cut off is not taken up before Claude is asked to.
 * @param session - what it is started on.
 * @returns the environment and the settings; none for a new session.
 */
export function sessionSetup(session: SessionStart | undefined): SessionSetup {
  if (session === undefined || !('resume' in session || 'copy' in session)) return { env: {}, settings: {} }
  return {
    env: { CLAUDE_CODE_RESUME_THRESHOLD_MINUTES: NEVER, CLAUDE_CODE_RESUME_TOKEN_THRESHOLD: NEVER, CLAUDE_CODE_RESUME_INTERRUPTED_TURN: '0' },
    // It would summarize a long one at once when it has been left for an hour.
    settings: { idleCompaction: false },
  }
}

/**
 * CLI arguments of the worker process: the user's own settings, MCP servers
 * and CLAUDE.md, a saved session, and permission prompts sent to the host.
 * `--replay-user-messages` echoes each task back when the CLI starts on it, and
 * `--forward-subagent-text` adds what sub-agents write to the tool calls that
 * are passed on anyway, and every step of the sub-agents that those start.
 * @param model - alias or full model name, or an empty string for the CLI's default.
 * @param effort - reasoning effort, or an empty string for the CLI's default.
 * @param session - the session to start on; undefined for a new one.
 * @param mode - how much it may do without asking.
 * @returns the arguments after the executable.
 */
export function workerArgs(model: string, effort: string, session: SessionStart | undefined, mode: Mode): string[] {
  return [
    '-p',
    ...(model === '' ? [] : ['--model', model]),
    ...(effort === '' ? [] : ['--effort', effort]),
    ...sessionArgs(session),
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    ...modeArgs(mode),
    '--permission-prompt-tool', 'stdio',
    '--replay-user-messages',
    '--forward-subagent-text',
  ]
}

/** Splits a chunked stream into lines in time linear in its length. */
export class LineSplitter {
  private parts: string[] = []
  private size = 0
  private dropping = false

  /**
   * Take a chunk.
   * @param chunk - decoded text.
   * @returns the lines it completed, without their line breaks; a line over the cap is left out.
   */
  push(chunk: string): string[] {
    const lines: string[] = []
    let from = 0
    for (let at = chunk.indexOf('\n'); at >= 0; at = chunk.indexOf('\n', from)) {
      this.keep(chunk.slice(from, at))
      if (!this.dropping) lines.push(this.parts.join(''))
      this.parts = []
      this.size = 0
      this.dropping = false
      from = at + 1
    }
    this.keep(chunk.slice(from))
    return lines
  }

  private keep(part: string): void {
    if (part === '' || this.dropping) return
    this.size += part.length
    if (this.size > LINE_CAP) {
      this.dropping = true
      this.parts = []
      return
    }
    this.parts.push(part)
  }
}

/** How a process ended. */
export interface ClaudeExit {
  /** Exit code, or null when it was killed or never started. */
  code: number | null
  /** The last of its stderr, or the spawn failure, for the log, the page and the front model. Without keys, passwords and mail addresses. */
  detail: string
  /** True when {@link ClaudeProcess.close} ended it. */
  expected: boolean
}

/** What {@link ClaudeProcess} needs from whoever makes it. */
export interface ClaudeProcessOptions {
  subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Where it runs. */
  place: ClaudePlace
  run: PipedRun
  /** How long a closed stdin may take to end the process before it is killed. */
  graceMs: number
  /** Receives every parsed line except the pid line. */
  onMessage: (message: ClaudeMessage) => void
  /** Called once, when the process is gone. */
  onExit: (exit: ClaudeExit) => void
}

/**
 * Wait for something, but not for ever.
 * @param settled - what to wait for; it must not reject.
 * @param ms - how long.
 * @returns whether it settled in time.
 */
export async function within(settled: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => { resolve(false) }, ms) })
  try {
    return await Promise.race([settled.then(() => true), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** How often {@link until} looks. */
const POLL_MS = 20

/**
 * Wait until something holds, but not for ever.
 * @param holds - looks whether it does.
 * @param ms - how long to wait.
 * @returns whether it held in time.
 */
export async function until(holds: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (!await holds()) {
    if (Date.now() >= deadline) return false
    await sleep(POLL_MS)
  }
  return true
}

/** How {@link programOutput} runs a program. */
export interface OutputOptions {
  subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** How long it may take before it is ended. */
  timeoutMs: number
  /** How long what it has started may go on writing once it has ended. */
  graceMs: number
  /** The most bytes kept of what it prints. */
  maxBytes: number
  /** Ends it before that. */
  signal?: AbortSignal | undefined
}

/**
 * Run a short program.
 * @param launch - the program.
 * @param options - what runs it, and for how long.
 * @returns what it printed until then.
 * @throws when it cannot be started.
 */
export async function programOutput({ argv, cwd, env }: Launch, { subprocess, timeoutMs, graceMs, maxBytes, signal }: OutputOptions): Promise<string> {
  const handle = subprocess.spawn({
    argv,
    cwd,
    stdio: { stdin: 'ignore', stdout: { maxBytes }, stderr: { maxBytes: STDERR_TAIL } },
    graceMs,
    env,
    ...(signal === undefined ? {} : { signal }),
  })
  if (!await within(handle.done.catch(() => undefined), timeoutMs)) handle.terminate()
  return handle.collected.stdout?.readFrom(0).text ?? ''
}

/** No processes that are known. */
const NONE: Started = new Map()

/** A running CLI process. Construction spawns it; a spawn failure arrives through `onExit`. */
export class ClaudeProcess {
  private readonly options: ClaudeProcessOptions
  private readonly handle: SubprocessHandle | undefined
  private readonly gone: Promise<void>
  /** When the program was started: just before, and just after. */
  private readonly started: Root
  private cliPid: number | undefined
  /** Whether what it prints is Claude Code's. In WSL the user's profile can print something first, up to the pid line. */
  private hasBegun = false
  private exited = false
  private closing: Promise<void> | undefined

  constructor(options: ClaudeProcessOptions) {
    this.options = options
    const asked = Date.now()
    this.started = { asked, known: asked }
    try {
      const { argv, cwd, env, isClaude } = options.place.piped(options.run)
      this.handle = options.subprocess.spawn({
        argv,
        cwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: STDERR_TAIL } },
        graceMs: options.graceMs,
        env,
      })
      this.started = { asked, known: Date.now() }
      if (isClaude && this.handle.pid > 0) this.cliPid = this.handle.pid
      this.hasBegun = isClaude
    } catch (error: unknown) {
      this.gone = Promise.resolve().then(() => { this.finish(null, String(error)) })
      return
    }
    const { stdin, stdout } = this.handle
    // A write racing the process's exit fails with EPIPE on this stream;
    // unhandled, it would take the whole server down. The exit is what counts.
    stdin?.on('error', () => {})
    const splitter = new LineSplitter()
    stdout?.setEncoding('utf8')
    stdout?.on('data', (chunk: string) => { for (const line of splitter.push(chunk)) this.receive(line) })
    stdout?.on('error', () => { /* As above: the exit reports it. */ })
    this.gone = this.handle.done.then(
      (outcome) => { this.finish(outcome.exitCode, this.stderr()) },
      (error: unknown) => { this.finish(null, String(error)) },
    )
  }

  /** The CLI's process id in its place, once it is known. */
  get pid(): number | undefined {
    return this.cliPid
  }

  /**
   * Write one protocol message.
   * @param message - the object to send as one line.
   * @returns false when the process is gone or closing.
   */
  send(message: ClaudeMessage): boolean {
    const stdin = this.stdin()
    if (stdin === undefined) return false
    stdin.write(`${JSON.stringify(message)}\n`)
    return true
  }

  /**
   * End the process: send the farewell, close stdin, and kill what is still
   * there after the grace period. Repeated calls share one shutdown.
   * @param farewell - last messages, such as an interrupt for a running turn.
   * @returns when the process is gone, or could not be killed.
   */
  close(farewell: readonly ClaudeMessage[] = []): Promise<void> {
    if (this.closing === undefined) {
      for (const message of farewell) this.send(message)
      this.closing = this.shutDown(this.stdin())
    }
    return this.closing
  }

  private stdin(): Writable | undefined {
    if (this.exited || this.closing !== undefined) return undefined
    const stdin = this.handle?.stdin
    return stdin === undefined || stdin.destroyed || stdin.writableEnded ? undefined : stdin
  }

  private async shutDown(stdin: Writable | undefined): Promise<void> {
    const { place, run: { role } } = this.options
    const looked = this.cliPid === undefined || this.exited ? undefined : place.running({ role, pid: this.cliPid, ...this.started })
    const running = looked === undefined ? NONE : await looked
    stdin?.end()
    if (await within(this.gone, this.options.graceMs)) {
      await this.clearUp('closed', running)
      return
    }
    await this.clearUp('stuck', running)
    this.handle?.terminate()
    await within(this.gone, this.options.graceMs)
  }

  /** Have the place end what is left of the CLI there; a no-op when nothing is. */
  private async clearUp(how: EndedCli['how'], running: Started): Promise<void> {
    if (this.cliPid !== undefined) await this.options.place.clearUp({ role: this.options.run.role, pid: this.cliPid, ...this.started, how, running })
  }

  private receive(line: string): void {
    if (line.length > TOOL_RESULT_PARSE_CAP && line.startsWith(USER_LINE_PREFIX)) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      // Only JSON lines are protocol.
      return
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const message = parsed as ClaudeMessage
    if (message['type'] === 'host_pid') {
      this.cliPid = typeof message['pid'] === 'number' ? message['pid'] : undefined
      this.hasBegun = true
      return
    }
    if (this.hasBegun) this.options.onMessage(message)
  }

  private stderr(): string {
    const text = this.handle?.collected.stderr?.readFrom(0).text ?? ''
    // A character that was cut in two at its beginning counts for less.
    const isCut = Buffer.byteLength(text) > STDERR_TAIL - 4
    return isCut ? text.slice(CUT_EDGE).replace(/^\S*/, '') : text
  }

  private finish(code: number | null, detail: string): void {
    if (this.exited) return
    this.exited = true
    // What carries the CLI can die without it, and the CLI without what it has started.
    // Nobody closed its stdin in that case, so check on it.
    if (this.closing === undefined && code !== 0) void this.clearUp('lost', NONE)
    this.options.onExit({ code, detail: withoutSecrets(stripVTControlCharacters(detail)).trim(), expected: this.closing !== undefined })
  }
}
