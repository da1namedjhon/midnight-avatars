/**
 * Where Claude Code runs. There are two ways, and the setting `claudeOn` says which. The user can name it; otherwise the app finds out where there is
 * one (`../setup/claude-home.ts`):
 *
 * - `windows`: the Claude Code that is installed on this PC, started as the program it is (`place-windows.ts`);
 * - `wsl`: one that is installed in WSL, for somebody who has it there (`place-wsl.ts`).
 *
 * Everything in which the two differ is behind {@link ClaudePlace}: command lines and how a text is quoted in them, folders, the environment, temporary files,
 * how a process is found and ended, and where the conversations lie. The rest of the talk asks the place and does not know which one it is.
 *
 * In both ways it is the user's own Claude Code, unchanged and signed in by them. The app has no sign-in, and never reads the file in which Claude Code keeps
 * its own.
 *
 * ## A key of the user's own
 *
 * Claude Code can also be signed in with a key that stands in the environment. It then counts more than the user's Claude plan, and is what is billed. So a place
 * hands such a key on only when the user has chosen that (`useOwnKey`), and otherwise takes it out, also where their profile in Linux would bring it. The names
 * are in `CLAUDE_SIGN_IN` in `../host/platform.ts`. What Claude Code's own settings say about a key is between the user and Claude Code.
 *
 * @module talk/claude-place
 */

import type { Root } from '../host/process-tree.ts'
import type { TerminalRun } from './terminal-link.ts'

/** The ways, by the name each has in the settings. */
export const CLAUDE_WAYS = ['windows', 'wsl'] as const

/** What the user is told when Claude Code is not let in, although it has got their own key. */
export const KEY_REFUSED = 'Claude Code could not sign in with your own key. Look whether that key is still right, or switch "Use my own key" off in the setup, '
  + 'which is in the voice settings. Then start voice again.'

/** What the subprocess service takes to start a program. */
export interface Launch {
  /** The program and its arguments. */
  argv: string[]
  /** The Windows folder it starts in. */
  cwd: string
  /** Laid over what every program gets; `undefined` takes a name out. */
  env: NodeJS.ProcessEnv
}

/** A Claude Code that is spoken to through its input and output, without a screen. */
export interface PipedRun {
  /** `front` holds the conversation and runs no commands; `worker` works, and needs the search path that the user has. */
  role: 'front' | 'worker'
  /** The folder it works in, as the place names folders. */
  cwd: string
  args: readonly string[]
  /** Further environment. */
  env?: Readonly<Record<string, string>>
}

/** How to start one. */
export interface PipedLaunch extends Launch {
  /** Whether the program that is started is Claude Code itself. Otherwise it prints Claude Code's process id as a `host_pid` line first. */
  isClaude: boolean
}

/** A Claude Code over pipes, and when it was started. */
export interface PipedCli extends Root {
  role: PipedRun['role']
  /** Its process id in its place. */
  pid: number
}

/** Processes: the id of each, and when it was started. */
export type Started = ReadonlyMap<number, Root>

/** One that has been ended or has ended, as far as is known. */
export interface EndedCli extends PipedCli {
  /** What {@link ClaudePlace.running} has found; empty when nobody has looked. */
  running: Started
  /** `closed`: it has ended because its input was closed. `stuck`: it has not. `lost`: it has ended unasked, or what carried it has. */
  how: 'closed' | 'stuck' | 'lost'
}

/** A file for the spool folder, by its path in there with `/`. */
export interface SpoolFile {
  path: string
  content: string
}

/** What the mod needs of its place. */
export interface ModSide {
  /** The mod's files, by their path in the mod. */
  files: SpoolFile[]
  /** The command that writes what it reads to the end of `events.jsonl`. */
  writer: string[]
  /** The command that prints `commands.jsonl` from its beginning, and then whatever is added to it. */
  reader: string[]
}

/** How to start Claude Code in a terminal. */
export interface TerminalLaunch {
  file: string
  args: string[]
  /** The Windows folder it starts in. */
  cwd: string
  env: Record<string, string>
}

/**
 * What is known of a conversation:
 *
 * - `free`: its file is there, and no process has it;
 * - `held`: a process has it;
 * - `missing`: there is no file, or nothing in it;
 * - `unknown`: that could not be found out.
 */
export type ConversationState = 'free' | 'held' | 'missing' | 'unknown'

/** One of the two ways. */
export interface ClaudePlace {
  /** The name of the place, such as `windows` or `wsl Ubuntu`. What was found out or agreed in one does not count in another, and is kept with it. */
  readonly at: string
  /**
   * What the user is told when Claude Code is not signed in: how they sign in to it themselves.
   * @returns whole sentences.
   */
  signIn(): string
  /**
   * Look for what keeps Claude Code from starting there.
   * @param cwd - the folder it is to work in.
   * @returns what the user can do about it; undefined when nothing is known.
   */
  problem(cwd: string): string | undefined
  /**
   * How to start one over pipes.
   * @throws when it is not there; the message is for the user.
   */
  piped(run: PipedRun): PipedLaunch
  /**
   * Look what one over pipes has running, before it is told to end.
   * @returns what {@link clearUp} has to know of that; it never rejects. Undefined when nothing has to be known, and nobody has to wait.
   */
  running(cli: PipedCli): Promise<Started> | undefined
  /**
   * End what is still there of one over pipes and must not stay. When it is `stuck`, whatever was started for it is ended right after this in any case.
   * @returns when that is done; it never rejects.
   */
  clearUp(cli: EndedCli): Promise<void>
  /**
   * Ask Claude Code which version it is.
   * @returns what it prints.
   * @throws when it cannot be started.
   */
  version(signal: AbortSignal): Promise<string>
  /**
   * Ask Claude Code how its sign-in stands, which costs nothing. A version that does not know the question must not take it for a prompt:
   * `--json` is no option of a talk, so it ends with an error there.
   * @returns what it prints, a JSON object with `loggedIn`. The user's name and address are in it too, so it goes nowhere else.
   * @throws when it cannot be started.
   */
  login(signal: AbortSignal): Promise<string>
  /**
   * Look which variables with a key of the user's Claude Code could be given. In WSL this loads their profile, so it is not for every request.
   * @returns the names, and nothing of what is in them; undefined when that could not be found out. It never rejects.
   */
  keyNames(signal: AbortSignal): Promise<string[] | undefined>
  /**
   * Find out whether a conversation can be gone on with: its file is there, and no running Claude Code has it. Two that write one conversation would mix it up,
   * and `claude --resume` does not refuse the second.
   *
   * The Claude Code of a server that was just ended may still be ending. Therefore a conversation somebody has is looked at again for a few seconds. Nothing of the
   * conversation is read.
   * @param id - the conversation, which must be a UUID.
   * @param signal - ends the lookup.
   * @returns its state; it never rejects.
   */
  lookUp(id: string, signal: AbortSignal): Promise<ConversationState>
  /**
   * Remove a conversation, and the folder of its project when nothing else is in it.
   * @param id - the conversation, which must be a UUID.
   */
  forget(id: string): Promise<void>
  /**
   * A command hook of Claude Code's that prints a text.
   * @param text - what it prints, to the letter.
   * @returns the entry for its settings.
   */
  printHook(text: string): Record<string, unknown>

  /** The program that keeps the line beside a terminal; `terminal-link.ts` says what it is told and what it says. */
  channel(): Launch
  /** How long that program may take to end Claude Code and itself once its input is closed, in ms. */
  readonly channelMs: number
  /** That program's source, by which one state of it is told from another. */
  channelSource(): string
  /**
   * What the mod needs.
   * @param dir - the spool folder.
   */
  mod(dir: string): ModSide
  /**
   * How to start Claude Code in a terminal, in the spool folder that has its settings and the mod.
   * @param dir - the spool folder.
   * @param run - what to run.
   * @returns how, and what else has to be in the spool folder for it.
   * @throws when it is not there; the message is for the user.
   */
  terminal(dir: string, run: TerminalRun): TerminalLaunch & { files: SpoolFile[] }
  /**
   * How to start Claude Code the way the user does it themselves, in the folder of the {@link trial}. What they agree to there holds for the trial.
   * @returns how; the environment is laid over the usual one.
   * @throws when it is not there; the message is for the user.
   */
  own(): TerminalLaunch

  /** What a trial of the terminal does in this place. */
  readonly trial: {
    /** The Windows folder it takes place in. Always the same one, because Claude Code remembers every folder it was used in. */
    readonly folder: string
    /** The permission rules that have Claude Code ask before {@link make}. */
    readonly ask: readonly string[]
    /** The shell command that makes `name` in the folder. */
    make(name: string): string
  }
}
