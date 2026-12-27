/**
 * How a command gets into WSL: the beginning of its command line, and how a text becomes one word of a shell script. The talk needs it where Claude Code is
 * kept in there, and the avatar engine always.
 *
 * @module talk/wsl-command
 */

/** Which WSL runs a command. */
export interface WslChoice {
  /** The `wsl.exe` to spawn. */
  wslExe: string
  /** The name of the Linux. It is always given: the one that WSL starts without a name can be the app's own. */
  distro: string
}

/**
 * The beginning of every command line that runs something in WSL.
 * @param choice - which WSL.
 * @returns the program and the choice of the Linux.
 */
export function wslCommand({ wslExe, distro }: WslChoice): string[] {
  return [wslExe, '-d', distro]
}

/**
 * Quote one word for a POSIX shell.
 * @param word - the literal argument.
 * @returns the word as the shell will read it back unchanged.
 */
export function shellQuote(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll('\'', '\'\\\'\'')}'`
}
