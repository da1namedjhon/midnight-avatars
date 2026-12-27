/**
 * One interactive Claude Code in a terminal, and the line to it beside the
 * screen.
 *
 * ## Two processes
 *
 * - The terminal: Claude Code, in the session table of `host/terminal.ts`, so the page
 *   shows it and types into it with the terminal's own routes. It runs the CLI
 *   as the user would, with their settings, `CLAUDE.md` and MCP servers.
 * - The channel: a second, long-lived program that makes a private
 *   folder where Claude Code runs, the spool. It passes on what the mod (`mod/`) and its hook
 *   write there, and writes commands and answers into it.
 *
 * Both come from the place that Claude Code runs in (`claude-place.ts`), and so does what the mod needs there.
 *
 * The mod is copied into the spool folder, because Claude Code writes files
 * beside a plugin it loads. The spool folder carries commands to a session that
 * can run shell commands, so only the user may enter it.
 *
 * ## What is said on the line
 *
 * One instruction per line goes in:
 *
 * - `FILE <path> <base64>` writes a file into the spool folder;
 * - `READY` asks whether all that came before it has been done;
 * - `CMD <json>` adds a line to `commands.jsonl`, which the mod reads;
 * - `ANSWER <id> <json>` writes the answer to a permission request, if its hook still waits.
 *
 * Out come, as one JSON object per line: `spool` with the folder (`dir`), `ready`, all that is written to `events.jsonl` and `asks.jsonl`,
 * and `release`: the terminal is to be closed now.
 *
 * ## How it ends
 *
 * {@link TerminalLink.close} closes the channel's input. The channel then sees to it that the
 * CLI ends, with all that must not outlive it, and removes the folder. Where a program can only be told to end by closing its terminal,
 * the channel asks for that at the right moment.
 *
 * @module talk/terminal-link
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { SubprocessHandle, SubprocessRuntime } from '../host/platform.ts'
import type { HostedTerminal, TerminalSize, TerminalStarter } from '../host/hosted-terminals.ts'
import type { ClaudePlace, SpoolFile, TerminalLaunch } from './claude-place.ts'
import { LineSplitter, sessionArgs, within } from './claude-process.ts'
import type { SessionStart } from './claude-process.ts'
import { modeArgs } from './worker-mode.ts'
import type { Mode } from './worker-mode.ts'
import { TELL_NOTE, WORKER_NOTE } from './worker-note.ts'
import { record, text } from './worker-text.ts'

/** What the mod is asked to do; see `run` in `mod/hooks/register.js`. */
export type ModCommand =
  | { op: 'ping' | 'read' | 'clear' | 'agents' }
  | { op: 'put'; text: string }
  /** `effort` is what Claude works at from this task on; empty for the session's own level. */
  | { op: 'load' | 'submit'; text: string; effort: string }
  | { op: 'restore'; isSent: boolean }
  | { op: 'command'; name: string }
  | { op: 'stop-task'; task: string }
  | { op: 'abort'; turnId: string }

/** One line the mod or its hook wrote: its type and whatever that type carries. */
export interface ModEvent extends Record<string, unknown> {
  type: string
  /** When it was written, in milliseconds. */
  t: number
}

/** How a link came to its end. */
export interface LinkEnd {
  /** The CLI's exit code; undefined when it was not the CLI that ended. */
  exitCode: number | undefined
  /** What is known beside that, for the user. */
  detail: string
}

/** What to run in the terminal. */
export interface TerminalRun {
  /** Working directory, as the place of Claude Code names folders. */
  cwd: string
  /** Model to name on the command line; empty for none. */
  model: string
  /** How much it may do without asking. */
  mode: Mode
  session: SessionStart
  /** Size to start with; undefined for the default one. */
  size?: TerminalSize | undefined
  /** Settings of this session beside {@link SESSION_SETTINGS}. */
  settings?: Readonly<Record<string, unknown>>
  /** Further arguments of the CLI. */
  args?: readonly string[]
  /** Further environment of the CLI. */
  env?: Readonly<Record<string, string>>
}

/** What {@link TerminalLink} needs from `voice-agent.ts`. */
export interface TerminalLinkOptions {
  subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Where Claude Code runs. */
  place: ClaudePlace
  /** How long the channel may take to end beyond the time it needs for the CLI. */
  graceMs: number
  startTerminal: TerminalStarter
}

/** Who hears from the link. */
export interface TerminalLinkHandlers {
  /** The terminal is in the session table now. */
  onTerminal: () => void
  /** The mod or its hook reported something. */
  onEvent: (event: ModEvent) => void
  /** A page typed into the terminal. */
  onInput: (data: string) => void
  /** Something was printed on the screen; see `HostedTerminalOptions.onOutput` for what must not become of it. */
  onOutput?: (data: string) => void
  /** Called once, unless {@link TerminalLink.close} came first. */
  onEnd: (end: LinkEnd) => void
}

/** What the voice agent's session needs that the user's settings do not say. They are given on the command line, for this session only. */
export const SESSION_SETTINGS = {
  // The page draws the terminal of the full-screen interface, and only that has the prompt box at a fixed place.
  tui: 'fullscreen',
  // Without this, Left in an empty prompt box moves the session to the background and shows the list of all sessions.
  disableAgentView: true,
} as const

/** What the channel says when the terminal is to be closed; it is heard after everything else is over. */
export const RELEASE_LINE = '{"type":"release"}'
/** Bytes of the channel's own messages kept for a failure message. */
const NOISE_CAP = 2000
/**
 * Files of the mod as they are in the repository; read at every start, so that a change of them needs no restart.
 * @param paths - which, by their path in the mod.
 * @returns them.
 */
export function modFiles(paths: readonly string[]): SpoolFile[] {
  // Bash takes no carriage returns, which a Windows checkout may have put in.
  return paths.map(path => ({ path, content: readFileSync(new URL(`./mod/${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n') }))
}

/**
 * Tell one state of the mod and of the channel from another.
 * @param place - where Claude Code runs.
 * @returns a short hash of both.
 */
export function modVersion(place: ClaudePlace): string {
  const { files, writer, reader } = place.mod('')
  const hash = createHash('sha256').update(place.channelSource()).update(JSON.stringify([SESSION_SETTINGS, writer, reader]))
  for (const { path, content } of files) hash.update(path).update(content)
  return hash.digest('hex').slice(0, 16)
}

/**
 * The CLI's arguments: the user's own settings, the few this session needs over
 * them, and the mod.
 * @param paths - where the file with those settings is, and the mod's folder.
 * @param run - what to run.
 * @returns the arguments after the executable.
 */
export function terminalArgs({ settings, mod }: { settings: string; mod: string }, run: TerminalRun): string[] {
  return [
    '--settings', settings,
    '--plugin-dir', mod,
    ...modeArgs(run.mode),
    ...(run.model === '' ? [] : ['--model', run.model]),
    ...sessionArgs(run.session),
    ...(run.args ?? []),
  ]
}

/** A Claude Code in a terminal. Construction starts it; a failure to start arrives through `onEnd`. */
export class TerminalLink {
  private readonly options: TerminalLinkOptions
  private readonly run: TerminalRun
  private readonly handlers: TerminalLinkHandlers
  private readonly channel: SubprocessHandle | undefined
  /** Resolves when the channel is gone. */
  private readonly gone: Promise<void>
  private terminal: HostedTerminal | undefined
  /** How the terminal is started, once the spool folder is known. */
  private launch: TerminalLaunch | undefined
  private readonly waiting = new Map<string, (result: Record<string, unknown> | undefined) => void>()
  private commands = 0
  /** Set once the link has ended or is closing; nothing is written or reported after it. */
  private over = false
  private closing: Promise<void> | undefined
  /** What the channel said that is no event. */
  private noise = ''

  constructor(options: TerminalLinkOptions, run: TerminalRun, handlers: TerminalLinkHandlers) {
    this.options = options
    this.run = run
    this.handlers = handlers
    try {
      this.channel = options.subprocess.spawn({
        ...options.place.channel(),
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        graceMs: options.graceMs,
      })
    } catch (error: unknown) {
      this.gone = Promise.resolve().then(() => { this.end({ exitCode: undefined, detail: String(error) }) })
      return
    }
    // A write racing the channel's exit fails with EPIPE; the exit is what counts.
    this.channel.stdin?.on('error', () => {})
    // Events and permission requests take a stream each: two writers on one could cut each other's lines.
    for (const stream of [this.channel.stdout, this.channel.stderr]) {
      const splitter = new LineSplitter()
      stream?.setEncoding('utf8')
      stream?.on('data', (chunk: string) => { for (const line of splitter.push(chunk)) this.receive(line) })
      stream?.on('error', () => { /* As above. */ })
    }
    const ended = (code: string): void => { this.end({ exitCode: undefined, detail: `The line to the terminal ended (${code}). ${this.noise}`.trim() }) }
    this.gone = this.channel.done.then(({ exitCode }) => { ended(`exit code ${String(exitCode)}`) }, (error: unknown) => { ended(String(error)) })
  }

  /** The terminal's id in the terminal's own routes, once it is there. */
  get terminalId(): string | undefined {
    return this.terminal?.id
  }

  /** The terminal's size, once it is there. */
  get size(): TerminalSize | undefined {
    return this.terminal?.size
  }

  /**
   * Write to the terminal's keyboard.
   * @param keys - the bytes a keyboard would send.
   */
  write(keys: string): void {
    if (!this.over) this.terminal?.write(keys)
  }

  /**
   * Have the mod do something.
   * @param command - what to do.
   * @param timeoutMs - how long to wait for its answer; undefined for as long as the link lasts.
   * @returns its answer, or undefined when none came. The command may still be carried out later.
   */
  command(command: ModCommand, timeoutMs?: number): Promise<Record<string, unknown> | undefined> {
    if (this.over) return Promise.resolve(undefined)
    this.commands += 1
    const id = `h${this.commands}`
    return new Promise((resolve) => {
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => { answer(undefined) }, timeoutMs)
      const answer = (result: Record<string, unknown> | undefined): void => {
        clearTimeout(timer)
        this.waiting.delete(id)
        resolve(result)
      }
      this.waiting.set(id, answer)
      this.instruct(`CMD ${JSON.stringify({ id, ...command })}`)
    })
  }

  /**
   * Answer a permission request; one that no longer waits is left alone.
   * @param askId - the request, as its event named it.
   * @param output - what its hook prints; `{}` leaves the decision to the dialog on screen.
   */
  answer(askId: string, output: Record<string, unknown>): void {
    // The id becomes part of a file name.
    if (/^[\d.]+$/.test(askId)) this.instruct(`ANSWER ${askId} ${JSON.stringify(output)}`)
  }

  /**
   * End the CLI, the channel and the terminal, and remove the folder. Repeated
   * calls share one shutdown.
   * @returns when they are gone, or could not be ended.
   */
  close(): Promise<void> {
    this.closing ??= this.shutDown()
    return this.closing
  }

  private async shutDown(): Promise<void> {
    this.finish()
    const stdin = this.channel?.stdin
    if (stdin !== undefined && !stdin.destroyed) stdin.end()
    if (!await within(this.gone, this.options.place.channelMs + this.options.graceMs)) {
      this.channel?.terminate()
      await within(this.gone, this.options.graceMs)
    }
    this.terminal?.release()
  }

  /** Write one line to the channel. */
  private instruct(line: string): void {
    const stdin = this.channel?.stdin
    if (!this.over && stdin !== undefined && !stdin.destroyed && !stdin.writableEnded) stdin.write(`${line}\n`)
  }

  private receive(line: string): void {
    if (this.over) {
      if (line === RELEASE_LINE) this.terminal?.release()
      return
    }
    if (line === '') return
    let event: Record<string, unknown>
    try {
      event = record(JSON.parse(line))
    } catch {
      // Not from the mod: a program saying what is wrong.
      this.noise = `${this.noise}\n${line}`.trim().slice(-NOISE_CAP)
      return
    }
    const type = text(event['type'])
    switch (type) {
      case undefined:
        break
      case 'spool':
        this.fill(text(event['dir']) ?? '')
        break
      case 'ready':
        this.startTerminal()
        break
      case 'cmd-done':
        this.waiting.get(String(event['id']))?.(record(event['result']))
        break
      default:
        this.handlers.onEvent({ ...event, type, t: Number(event['t']) || Date.now() })
    }
  }

  /** Put everything the CLI is started with into the spool folder. */
  private fill(dir: string): void {
    const { place } = this.options
    let launch: ReturnType<ClaudePlace['terminal']>
    try {
      launch = place.terminal(dir, this.run)
    } catch (error: unknown) {
      this.end({ exitCode: undefined, detail: String(error) })
      return
    }
    this.launch = launch
    const { files: modParts, writer, reader } = place.mod(dir)
    const constants = { writer, reader, notes: { plain: WORKER_NOTE, tell: TELL_NOTE } }
    const files = [
      ...modParts.map(({ path, content }) => ({ path: `mod/${path}`, content })),
      { path: 'mod/hooks/spool.js', content: Object.entries(constants).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)}\n`).join('') },
      { path: 'settings.json', content: JSON.stringify({ ...this.run.settings, ...SESSION_SETTINGS }) },
      ...launch.files,
    ]
    for (const { path, content } of files) this.instruct(`FILE ${path} ${Buffer.from(content).toString('base64')}`)
    this.instruct('READY')
  }

  private startTerminal(): void {
    if (this.launch === undefined) return
    const { file, args, cwd, env } = this.launch
    try {
      this.terminal = this.options.startTerminal({
        file,
        args,
        cwd,
        env,
        size: this.run.size,
        onInput: (data) => { if (!this.over) this.handlers.onInput(data) },
        onOutput: (data) => { if (!this.over) this.handlers.onOutput?.(data) },
        onExit: (exitCode) => { this.end({ exitCode, detail: '' }) },
      })
    } catch (error: unknown) {
      this.end({ exitCode: undefined, detail: String(error) })
      return
    }
    this.handlers.onTerminal()
  }

  /** Take the end of one of the two processes, and end the other. */
  private end(end: LinkEnd): void {
    if (this.over) return
    this.finish()
    void this.close()
    this.handlers.onEnd(end)
  }

  /** Report nothing more, and leave nobody waiting for an answer. */
  private finish(): void {
    this.over = true
    for (const answer of [...this.waiting.values()]) answer(undefined)
  }
}
