/**
 * How the talk gets a terminal for the program that works for it, so that the page can show it and type into it.
 *
 * `terminal.ts` keeps the terminals and serves them to the page; it offers here to start one while it is loaded. The talk
 * (`../talk/`) asks for one. This module is all that the two know of each other, so each of them can be left out: without
 * `terminal.ts` there is no terminal to look at, and the talk works without one.
 * @module host/hosted-terminals
 */

/** What to run, and who hears of it. */
export interface HostedTerminalOptions {
  /** The program. */
  file: string
  args: readonly string[]
  /** The Windows folder it starts in. */
  cwd: string
  /** Laid over the environment that every program gets, see `scrubbedParentEnv`. */
  env: Readonly<Record<string, string>>
  /** The size to start with; a page that shows it sets its own. */
  size?: TerminalSize | undefined
  /** Takes what a page types, in place of the program; pass it on with {@link HostedTerminal.write}. */
  onInput: (data: string) => void
  /**
   * Hears what the program prints, as it comes. It is all that the screen shows, the user's account and work included, so nothing of
   * it may go into a log, a file or an error.
   */
  onOutput?: ((data: string) => void) | undefined
  /** Called once, when the program has ended. */
  onExit: (exitCode: number) => void
}

/** A terminal's size in cells. */
export interface TerminalSize {
  rows: number
  cols: number
}

/** A terminal that was started. */
export interface HostedTerminal {
  /** What the page calls it by. */
  readonly id: string
  /** Its size now. */
  readonly size: TerminalSize
  /**
   * Write to the program's input; ignored once it has ended.
   * @param data - the bytes a keyboard would send.
   */
  write(data: string): void
  /** End the program if it still runs, and forget the terminal. */
  release(): void
}

/** Starts a terminal. */
export type TerminalStarter = (options: HostedTerminalOptions) => HostedTerminal

let starter: TerminalStarter | undefined

/**
 * Offer to start terminals. The latest offer counts.
 * @param start - starts one; throws when the program cannot be started.
 * @returns withdraws the offer.
 */
export function provideTerminals(start: TerminalStarter): () => void {
  starter = start
  return () => { if (starter === start) starter = undefined }
}

/**
 * Start a terminal.
 * @param options - what to run, and who hears of it.
 * @returns the terminal.
 * @throws when nobody offers terminals, or the program cannot be started.
 */
export function startHostedTerminal(options: HostedTerminalOptions): HostedTerminal {
  if (starter === undefined) throw new Error('terminals are not available')
  return starter(options)
}
