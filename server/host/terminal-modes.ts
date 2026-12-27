/**
 * The DEC private modes a terminal program has switched on or off: the alternate
 * screen, mouse reporting, bracketed paste, the cursor. A program sets them once,
 * so a screen that is rebuilt from the tail of its output misses those set before
 * the tail begins. {@link ModeTracker} reads what falls off the front of that
 * tail, and gives the sequences that put a fresh screen into the same modes.
 * @module host/terminal-modes
 */

/** One mode change; a sequence may name several modes. */
const MODE_CHANGE = /\u001b\[\?([\d;]+)([hl])/g
/** The start of a mode change that the text ends in the middle of. */
const UNFINISHED = /\u001b(?:\[(?:\?[\d;]*)?)?$/
/**
 * Synchronized output: on only while one frame is being drawn. Set by mistake it
 * would hold back everything that follows.
 */
const SYNCHRONIZED_OUTPUT = '2026'
/** The modes that select the alternate screen, with what each of them saves besides. */
const ALTERNATE_SCREEN: readonly string[] = ['1049', '1047', '47']

/** Follows the private modes through a program's output. */
export class ModeTracker {
  /** Whether each mode that was ever named is on. */
  private readonly modes = new Map<string, boolean>()
  /** A sequence whose end has not come yet. */
  private carry = ''

  /**
   * Read output, in order and without gaps.
   * @param output - the next part of it; it may end inside a sequence.
   */
  push(output: string): void {
    const text = this.carry + output
    this.carry = UNFINISHED.exec(text.slice(-32))?.[0] ?? ''
    if (!text.includes('\u001b[?')) return
    for (const [, names = '', final] of text.matchAll(MODE_CHANGE)) {
      for (const name of names.split(';')) if (name !== '' && name !== SYNCHRONIZED_OUTPUT) this.modes.set(name, final === 'h')
    }
  }

  /** The alternate screen is on. */
  get isAlternateScreen(): boolean {
    return ALTERNATE_SCREEN.some(name => this.modes.get(name) === true)
  }

  /**
   * What to write to a fresh screen before the output that follows what was read.
   * @returns the modes, the alternate screen first because its switch clears the
   *   screen, and the start of a sequence that the following output completes.
   */
  preamble(): string {
    const names = [...this.modes.keys()].sort((a, b) => Number(ALTERNATE_SCREEN.includes(b)) - Number(ALTERNATE_SCREEN.includes(a)))
    return names.map(name => `\u001b[?${name}${this.modes.get(name) === true ? 'h' : 'l'}`).join('') + this.carry
  }

  /**
   * Go on from here without changing this tracker.
   * @returns a copy.
   */
  copy(): ModeTracker {
    const copy = new ModeTracker()
    for (const [name, isOn] of this.modes) copy.modes.set(name, isOn)
    copy.carry = this.carry
    return copy
  }
}
