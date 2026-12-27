/**
 * Finds out whether a Claude Code that has not started is asking whether the user trusts the folder.
 *
 * It asks that once for each folder, before anything else. So the mod is not there yet, and nothing but the screen says so. This is
 * the only place where the talk reads the screen, and it looks for this one question. It is the user's to answer: nothing here, or
 * anywhere else in the app, writes a key for it or notes the answer in Claude Code's own files.
 *
 * The question is known by the answer it offers, "Yes, I trust this folder", or by the words of the question itself. The program
 * may put words into place with the cursor instead of blanks, break a line anywhere and draw a frame around it. So only the
 * letters count. Another wording is not guessed at: that is a screen nobody knows, and is treated as one.
 *
 * So is Claude Code's question whether it may use a key that it has found, which it asks once when the user has chosen to use their own
 * (`useOwnKey`). It is theirs to answer as well: they are told to look at the terminal, and nothing is typed into it.
 *
 * The screen can show the user's account. So only its last part is kept, in memory, until Claude Code has started or the question is
 * found, and no word of it goes into a log, a file or an error.
 *
 * @module talk/trust-question
 */

/** How much of what was printed is kept, in characters: several times the question with all its colours. */
const KEPT = 16_384
/** Codes that are no text: titles and links, then colours and moves of the cursor, then what else there is. */
const CODES = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[ -/]*[0-Z\\^-~]/g
/** What the question comes with, in the words of Claude Code 2.1.325 to 2.1.358, and of those before; letters only. */
const QUESTION = /itrustthis(?:folder|directory|workspace|project)|createdoroneyoutrust|doyoutrustthefilesinthis/

/** What a Claude Code that has not started has on its screen. */
export class StartScreen {
  private printed = ''

  /**
   * Take what was printed.
   * @param data - the next of it, cut anywhere.
   * @returns whether the question is on the screen.
   */
  shows(data: string): boolean {
    this.printed = (this.printed + data).slice(-KEPT)
    return QUESTION.test(this.printed.replace(CODES, '').replace(/[^A-Za-z]+/g, '').toLowerCase())
  }

  /** Forget it. */
  clear(): void {
    this.printed = ''
  }
}
