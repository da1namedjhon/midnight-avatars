/**
 * In which folders Claude Code may work without its terminal.
 *
 * A folder can hold hooks, MCP servers, settings and instructions that Claude Code follows. In a terminal it asks before all that
 * whether the user trusts the folder (`trust-question.ts`). As `claude -p` it does not ask, and would follow them at once: with the
 * first task a folder that somebody has just copied from the web could start programs. So `claude -p` is started in a folder only when
 *
 * - a Claude Code has started in a terminal there before without asking. The user has answered its question earlier, for this folder or
 *   for one it is in ({@link StartedFolders}); or
 * - no terminal can be shown, and the user has told the app itself that they trust this folder (`trustedFolder` in `app/settings.ts`).
 *
 * Until then tasks wait; see `worker-switch.ts`. A no at the question takes back both, for good: also the next talk, and the app
 * after a restart, find neither.
 *
 * A yes at the question is not enough by itself. In most folders Claude Code asks once and never again, but in some, as the home folder,
 * each time, and the first time these look the same. So a folder where it has asked counts as one where it asks again, until it has
 * started there without. That costs one more start in the terminal, and the other way round `claude -p` would begin where it still asks.
 *
 * What is noted is only what the app has seen itself, by the word of its own mod. Claude Code's files are not looked at.
 *
 * @module talk/folder-trust
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { record, text } from './worker-text.ts'

/** A folder that a terminal has started in. */
interface StartedFolder {
  /** The folder, exactly as Claude Code was started with it. */
  folder: string
  /** Where that Claude Code runs. */
  on: string
  /** When it was noted, as an ISO time. */
  at: string
  /** Claude Code has asked before its last start there, and may do so again. So that start says nothing about the next one. */
  asksAgain?: true
}

/** How many folders are kept, the latest. */
const KEPT = 200

/** The folders, in a file. It is read each time, so that whoever asks sees what another has written. */
export class StartedFolders {
  private readonly path: string
  private readonly log: (message: string) => void

  /**
   * @param path - the file. A missing one means that there are none; one that cannot be read is logged and means the same.
   * @param log - writes one warning line.
   */
  constructor(path: string, log: (message: string) => void) {
    this.path = path
    this.log = log
  }

  /**
   * Look a folder up.
   * @param folder - its path, compared to the letter.
   * @param on - where Claude Code runs.
   * @returns what is noted of it; undefined for nothing.
   */
  find(folder: string, on: string): StartedFolder | undefined {
    return this.load().find(one => one.folder === folder && one.on === on)
  }

  /**
   * Note a folder, in place of what was noted of it.
   * @param folder - its path.
   * @param on - where Claude Code runs.
   * @param asksAgain - see {@link StartedFolder.asksAgain}.
   */
  keep(folder: string, on: string, asksAgain = false): void {
    this.write([...this.without(folder, on), { folder, on, at: new Date().toISOString(), ...(asksAgain ? { asksAgain } : {}) }].slice(-KEPT))
  }

  /**
   * Note nothing of a folder any more.
   * @param folder - its path.
   * @param on - where Claude Code runs.
   */
  forget(folder: string, on: string): void {
    if (this.find(folder, on) !== undefined) this.write(this.without(folder, on))
  }

  private without(folder: string, on: string): StartedFolder[] {
    return this.load().filter(one => one.folder !== folder || one.on !== on)
  }

  private load(): StartedFolder[] {
    try {
      const { started } = record(JSON.parse(readFileSync(this.path, 'utf8')))
      return (Array.isArray(started) ? started : []).map(record).flatMap(({ folder, on, at, asksAgain }) => {
        if (typeof folder !== 'string' || typeof on !== 'string') return []
        return [{ folder, on, at: text(at) ?? '', ...(asksAgain === undefined ? {} : { asksAgain: true as const }) }]
      })
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`the folders Claude Code has started in cannot be read, so it asks in its terminal first: ${String(error)}`)
      return []
    }
  }

  private write(started: readonly StartedFolder[]): void {
    const temp = `${this.path}.tmp`
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(temp, `${JSON.stringify({ started }, null, 2)}\n`, 'utf8')
      renameSync(temp, this.path)
    } catch (error: unknown) {
      this.log(`in which folders Claude Code has started could not be written down: ${String(error)}`)
    }
  }
}

/** What {@link FolderTrust} needs. */
export interface FolderTrustOptions {
  started: StartedFolders
  /** The folder of the work. */
  folder: string
  /** Where Claude Code runs. */
  on: string
  /** Whether the user has told the app that they trust this folder; undefined while what they have chosen is about another one. */
  said: () => boolean | undefined
  /** Take that back, because they have said no to Claude Code. */
  unsay: () => void
}

/** How it stands with the folder of one talk. */
export class FolderTrust {
  private readonly options: FolderTrustOptions
  /** A terminal has started there in this talk. */
  private hasStarted = false
  /** What the user had told the app last of this folder. A talk stays in its folder when they choose another one for the next. */
  private wasSaid: boolean

  constructor(options: FolderTrustOptions) {
    this.options = options
    this.wasSaid = options.said() === true
  }

  /** Whether a Claude Code has started in a terminal there: in this talk, or before without asking. */
  get isSeen(): boolean {
    const { started, folder, on } = this.options
    if (this.hasStarted) return true
    const noted = started.find(folder, on)
    return noted !== undefined && noted.asksAgain !== true
  }

  /** Whether that is so, or the user has told the app that they trust the folder. */
  get isGiven(): boolean {
    this.wasSaid = this.options.said() ?? this.wasSaid
    return this.wasSaid || this.isSeen
  }

  /** Claude Code asks in its terminal whether they trust it, so what was noted does not hold. */
  onAsked(): void {
    const { started, folder, on } = this.options
    this.hasStarted = false
    if (started.find(folder, on) !== undefined) started.keep(folder, on, true)
  }

  /**
   * It has started in its terminal.
   * @param wasAsked - whether it has asked before that.
   */
  onStarted(wasAsked: boolean): void {
    const { started, folder, on } = this.options
    this.hasStarted = true
    const noted = started.find(folder, on)
    if (noted === undefined || (noted.asksAgain === true && !wasAsked)) started.keep(folder, on, wasAsked)
  }

  /** The user has said no there. */
  onRefused(): void {
    const { started, folder, on, unsay } = this.options
    this.hasStarted = false
    this.wasSaid = false
    started.forget(folder, on)
    unsay()
  }
}
