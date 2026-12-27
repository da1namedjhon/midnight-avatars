/**
 * Claude Code on this PC itself, without WSL; see `claude-place.ts`.
 *
 * ## How it is started
 *
 * As the program it is, with its arguments as they are. No shell reads them, so nothing that the user has said can become a command. Which program that is
 * says `find-claude.ts`. Windows passes arguments on as one line of at most 32767 characters; the longest here, the instructions of
 * a front model, take about half of it at the most.
 *
 * It gets the environment of the app without names that look like a key (`scrubbedParentEnv` in `host/platform.ts`), as every program does. Claude Code marks
 * what it starts itself, and the app may have been started by one. Those marks are taken out, or the new one would count itself as a part of that. When the user has
 * chosen to use a key of their own, it gets that as well (`claudeSignInEnv`), in each of the ways it is started here.
 *
 * ## Commands and hooks
 *
 * Claude Code has a Bash tool on Windows when Git for Windows is installed, and a PowerShell tool in any case where that is not. Both are the same to the talk. Hooks written
 * as a command line would go to whichever of the two is there. So those of the talk name a program and its arguments, for which
 * Claude Code takes no shell, and the program is the Node that runs the app. Nothing has to be installed for them.
 *
 * ## How it ends
 *
 * One over pipes ends when its input is closed. Something that it had running can still be there then, and is found by who started whom. That line breaks where one
 * in the middle is gone, a shell for example. So it is looked what there is before the input is closed ({@link WindowsPlace.running}), and what is left of it is ended
 * after that ({@link WindowsPlace.clearUp}), but nothing that the user can see (`host/process-tree.ts`). Of one that has died only the unbroken lines are known. A terminal is the business of `spool-channel.ts`.
 *
 * ## Who has a conversation
 *
 * As in WSL, `sessions/<pid>.json` in Claude Code's folder counts for the process that began when it says: `procStart` is the time as .NET counts it, in local time,
 * and `procStartFt` as Windows does. A process whose file does not tell is judged by its command line.
 *
 * @module talk/place-windows
 */

import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { claudeSignInEnv, claudeSignInNames } from '../host/platform.ts'
import type { SubprocessRuntime } from '../host/platform.ts'
import { addFound, leftOf } from '../host/process-tree.ts'
import type { Root } from '../host/process-tree.ts'
import { endLeft, LIST_FIRST_MS, listProcesses, splitCommand } from '../host/windows-processes.ts'
import type { WindowsProcess } from '../host/windows-processes.ts'
import { KEY_REFUSED } from './claude-place.ts'
import type { ClaudePlace, ConversationState, EndedCli, Launch, ModSide, PipedCli, PipedLaunch, PipedRun, SpoolFile, Started, TerminalLaunch } from './claude-place.ts'
import { programOutput } from './claude-process.ts'
import { findClaude, NoClaude } from './find-claude.ts'
import { TRIAL_FOLDER } from './temp-folders.ts'
import { modFiles, terminalArgs } from './terminal-link.ts'
import type { TerminalRun } from './terminal-link.ts'
import { record, text } from './worker-text.ts'

/** What {@link WindowsPlace} needs. */
export interface WindowsPlaceOptions {
  subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Where the user has Claude Code; empty to have it looked for. */
  claudeBin: string
  /** Whether it gets the user's own key from the environment. */
  useOwnKey: boolean
  /** A folder that is there, for programs that need none. */
  hostCwd: string
  /** How long a program may take to end when it is told to. */
  graceMs: number
}

/** The program that keeps the line beside a terminal. */
const CHANNEL = fileURLToPath(new URL('./spool-channel.ts', import.meta.url))
/** How long it may take, two lists of processes and the end of Claude Code included. */
const CHANNEL_MS = 6000
/** How long a short program may take. */
const PROGRAM_MS = 15_000
/** The most bytes kept of what one prints. */
const OUTPUT_CAP = 4096
/** How long a conversation that somebody has is looked at again. */
const HELD_MS = 3000
/** Time between two looks. */
const LOOK_AGAIN_MS = 200
/** Times that are later than this, in steps of 100 ns, count from the year 1, others from 1601. */
const TICKS_FROM = 300_000_000_000_000_000n
/** By how much two times of one start may differ, in the same steps: a millisecond. */
const SAME_START = 10_000n

/** The mod's files on Windows. */
const MOD_FILES = ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.js', 'hooks/ask.mjs', 'hooks/pipe.mjs'] as const

/** What Claude Code tells the programs it starts about itself. */
const MARKS = [
  'CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_PID', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PROJECT_DIR', 'TRACEPARENT',
] as const

/** The folder of Claude Code's own files. */
const claudeFolder = (): string => process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')

/** The folders of a folder; none when it is not there. */
function foldersIn(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => join(path, name))
  } catch {
    return []
  }
}

/** The files Claude Code keeps for its processes: whose each is, and what is in it. Nothing else in that folder is read. */
function sessionFiles(): Map<number, string> {
  const folder = join(claudeFolder(), 'sessions')
  const files = new Map<number, string>()
  for (const name of existsSync(folder) ? readdirSync(folder) : []) {
    const [, pid] = /^(\d+)\.json$/.exec(name) ?? []
    if (pid === undefined) continue
    try {
      files.set(Number(pid), readFileSync(join(folder, name), 'utf8'))
    } catch {
      // Its process has just ended and taken it along.
    }
  }
  return files
}

/** Whether a command line names a conversation, other than to go on with a copy of it. */
function names(command: string, id: string): boolean {
  const words = splitCommand(command)
  const has = (...options: string[]): boolean => words.some((word, at) => options.some(option => (word === option && words[at + 1] === id) || word === `${option}=${id}`))
  return has('--session-id') || (has('--resume', '-r') && !words.includes('--fork-session'))
}

/** Whether a process has a conversation; `file` is what Claude Code has noted of the process with that number. */
function holds({ command, fileTime, ticks }: WindowsProcess, id: string, file: string | undefined): boolean {
  if (file !== undefined) {
    let noted: Record<string, unknown> = {}
    try {
      noted = record(JSON.parse(file))
    } catch {
      // Being written just now, or of another form.
    }
    const began = String(noted['procStartFt'] ?? noted['procStart'] ?? '')
    if (/^\d+$/.test(began)) {
      const difference = BigInt(began) - (BigInt(began) > TICKS_FROM ? ticks : fileTime)
      if (text(noted['sessionId']) !== undefined && difference < SAME_START && difference > -SAME_START) return noted['sessionId'] === id
    } else if (file.includes(id) && command !== '') return true
  }
  return names(command, id)
}

/** The Claude Code of this PC. */
export class WindowsPlace implements ClaudePlace {
  readonly at = 'windows'
  readonly channelMs = CHANNEL_MS
  readonly trial = {
    folder: TRIAL_FOLDER,
    // Which of the two tools Claude takes depends on what is installed; both know this command.
    ask: ['Bash(mkdir *)', 'PowerShell(mkdir *)', 'PowerShell(New-Item *)'],
    make: (name: string): string => `mkdir ${name}`,
  } as const
  private readonly options: WindowsPlaceOptions

  constructor(options: WindowsPlaceOptions) {
    this.options = options
  }

  signIn(): string {
    if (this.options.useOwnKey) return KEY_REFUSED
    return `Claude Code is not signed in. Open a terminal, run ${this.command()} once to sign in, then start voice again.`
  }

  problem(cwd: string): string | undefined {
    try {
      findClaude(this.options.claudeBin)
    } catch (error: unknown) {
      if (error instanceof NoClaude) return error.message
      throw error
    }
    if (isAbsolute(cwd) && statSync(cwd, { throwIfNoEntry: false })?.isDirectory() === true) return undefined
    return `The folder that voice is to work in is not there: ${cwd}. Choose another one on this page, then start voice again.`
  }

  piped({ cwd, args, env }: PipedRun): PipedLaunch {
    const { file, args: first } = findClaude(this.options.claudeBin)
    return { argv: [file, ...first, ...args], cwd, env: { ...Object.fromEntries(MARKS.map(name => [name, undefined])), ...this.keys(), ...env }, isClaude: true }
  }

  running({ role, pid, asked, known }: PipedCli): Promise<Started> | undefined {
    // A front model starts nothing.
    if (role === 'front') return undefined
    return listProcesses(LIST_FIRST_MS).then((running) => {
      const found = new Map<number, Root>()
      addFound(found, leftOf(new Map([[pid, { asked, known }]]), running))
      return found
    })
  }

  async clearUp({ role, pid, asked, known, running }: EndedCli): Promise<void> {
    if (role === 'front') return
    await endLeft(new Map([...running, [pid, { asked, known }]]))
  }

  version(signal: AbortSignal): Promise<string> {
    return this.asked(['--version'], signal)
  }

  login(signal: AbortSignal): Promise<string> {
    return this.asked(['auth', 'status', '--json'], signal)
  }

  keyNames(): Promise<string[]> {
    return Promise.resolve(claudeSignInNames())
  }

  async lookUp(id: string, signal: AbortSignal): Promise<ConversationState> {
    try {
      const projects = join(claudeFolder(), 'projects')
      if (!existsSync(projects)) return 'unknown'
      if (!foldersIn(projects).some(folder => (statSync(join(folder, `${id}.jsonl`), { throwIfNoEntry: false })?.size ?? 0) > 0)) return 'missing'
      const deadline = Date.now() + HELD_MS
      for (;;) {
        const running = await listProcesses(undefined, signal)
        // Windows gave no list.
        if (signal.aborted || running.length === 0) return 'unknown'
        const files = sessionFiles()
        if (!running.some(entry => holds(entry, id, files.get(entry.pid)))) return 'free'
        if (Date.now() >= deadline) return 'held'
        await sleep(LOOK_AGAIN_MS)
      }
    } catch {
      // Something could not be read, so nothing is known.
      return 'unknown'
    }
  }

  forget(id: string): Promise<void> {
    for (const folder of foldersIn(join(claudeFolder(), 'projects'))) {
      const file = join(folder, `${id}.jsonl`)
      if (!existsSync(file)) continue
      try {
        rmSync(file, { force: true })
        rmSync(join(folder, id), { recursive: true, force: true })
        for (const empty of [join(folder, 'memory'), folder]) if (existsSync(empty) && readdirSync(empty).length === 0) rmdirSync(empty)
      } catch {
        // Something has a file of it open. It does no harm there.
      }
    }
    return Promise.resolve()
  }

  printHook(said: string): Record<string, unknown> {
    return { type: 'command', command: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', said] }
  }

  channel(): Launch {
    return { argv: [process.execPath, CHANNEL], cwd: this.options.hostCwd, env: {} }
  }

  channelSource(): string {
    return readFileSync(CHANNEL, 'utf8')
  }

  mod(dir: string): ModSide {
    const files = modFiles(MOD_FILES).map(({ path, content }) => ({ path, content: path === 'hooks/hooks.json' ? this.hooks(content) : content }))
    const pipe = join(dir, 'mod', 'hooks', 'pipe.mjs')
    return {
      files,
      writer: [process.execPath, pipe, 'write', join(dir, 'events.jsonl')],
      reader: [process.execPath, pipe, 'read', join(dir, 'commands.jsonl')],
    }
  }

  terminal(dir: string, run: TerminalRun): TerminalLaunch & { files: SpoolFile[] } {
    const { file, args, env } = this.own()
    return {
      file,
      args: [...args, ...terminalArgs({ settings: join(dir, 'settings.json'), mod: join(dir, 'mod') }, run)],
      cwd: run.cwd,
      env: { ...env, ...run.env },
      files: [],
    }
  }

  own(): TerminalLaunch {
    const { file, args } = findClaude(this.options.claudeBin)
    // The environment of a terminal can only be added to. An empty mark counts as none.
    const marks = Object.fromEntries(MARKS.filter(name => process.env[name] !== undefined).map(name => [name, '']))
    return { file, args: [...args], cwd: this.trial.folder, env: { ...marks, ...this.keys() } }
  }

  /** The user's own key, when it is to be used. */
  private keys(): Record<string, string> {
    return this.options.useOwnKey ? claudeSignInEnv() : {}
  }

  /** What the user types to start it, in the terminal that Windows opens, which is PowerShell. */
  private command(): string {
    let command = 'claude'
    try {
      command = findClaude(this.options.claudeBin).command
    } catch {
      // It was there a moment ago.
    }
    return /\s/.test(command) ? `& "${command}"` : command
  }

  /** The mod's hooks, with a program in the place of the shell script. */
  private hooks(content: string): string {
    const { hooks, ...rest } = JSON.parse(content) as { hooks: { PermissionRequest: [{ hooks: [Record<string, unknown>] }] } }
    const [{ hooks: [script] }] = hooks.PermissionRequest
    const program = { ...script, command: process.execPath, args: ['${CLAUDE_PLUGIN_ROOT}/hooks/ask.mjs'] }
    return JSON.stringify({ ...rest, hooks: { PermissionRequest: [{ hooks: [program] }] } }, null, 2)
  }

  /** What Claude Code prints when it is asked something about itself. */
  private asked(args: readonly string[], signal: AbortSignal): Promise<string> {
    const { subprocess, graceMs, hostCwd } = this.options
    const { argv, cwd, env } = this.piped({ role: 'front', cwd: hostCwd, args })
    return programOutput({ argv, cwd, env }, { subprocess, timeoutMs: PROGRAM_MS, graceMs, maxBytes: OUTPUT_CAP, signal })
  }
}
