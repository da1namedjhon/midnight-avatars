/**
 * What the page sends to the terminal while the user is at it. Most of it is no
 * typing: the page's terminal also reports mouse movement and focus, and answers
 * the questions a program asks it. Only keys and the mouse's buttons and wheel
 * are something the user does.
 *
 * While the host uses the prompt box, those are kept here and follow it, because
 * a click can change what has the keyboard as much as a key can. Reports go
 * straight through, since they change neither the box nor the keyboard.
 *
 * A sequence may arrive in two pieces. Its first piece counts as a key until the
 * second shows what it is, and both share one fate. Were only the first piece
 * dropped, the digits of a mouse report would reach a dialog as typed ones, and
 * a digit chooses an answer there.
 *
 * @module talk/terminal-input
 */

/** One piece of input. */
export interface InputPart {
  data: string
  /** `pointer` is a button or the wheel; `report` is nothing the user did. */
  kind: 'key' | 'pointer' | 'report'
  /** It is one complete escape sequence. */
  isSequence: boolean
}

/** The first piece of a sequence whose rest has not come. */
interface Cut {
  data: string
  at: number
  /** When the user last did something, in case this turns out to be a report. */
  before: number
  /** It was dropped, so its rest has to be. */
  isDropped: boolean
}

const ESCAPE = '\u001b'
/** A complete sequence: the old form of a mouse report, any other CSI, SS3, OSC, DCS. */
const SEQUENCE = /\u001b(?:\[M[\s\S]{3}|\[(?!M)[0-?]*[ -/]*[@-~]|O[ -~]|\]\d[^\u0007\u001b]*(?:\u0007|\u001b\\)|P[>01][^\u001b]*\u001b\\)/y
/** The beginning of one, up to the end of the input. */
const BEGINNING = /\u001b(?:\[(?:M[\s\S]{0,2}|[0-?]*[ -/]*)|O|\](?:\d[^\u0007\u001b]*\u001b?)?|P(?:[>01][^\u001b]*\u001b?)?)?$/y
/** Longest wait for the rest of a sequence. */
const LONGEST_CUT_MS = 2000

/** What a complete sequence is. */
function kindOf(sequence: string): InputPart['kind'] {
  // Answers of the terminal: OSC and DCS, a CSI with a private marker, and the plain ones for status and size.
  if (/^.[\]P]/.test(sequence) || /^.\[(?:[?>=]|[\d;]*[nt]$)/.test(sequence)) return 'report'
  if (/^.\[[IO]$/.test(sequence)) return 'report'
  const sgr = /^.\[<(\d+)/.exec(sequence)
  const button = sgr !== null ? Number(sgr[1]) : sequence.startsWith('[M', 1) ? sequence.charCodeAt(3) - 32 : undefined
  if (button === undefined) return 'key'
  // Movement has bit 5 set, and says 3 while no button is held. The wheel has bit 6 set.
  return (button & 0b110_0011) === 0b010_0011 ? 'report' : 'pointer'
}

/**
 * Take input apart.
 * @param data - what the page sent.
 * @returns its parts in order, and the beginning of a sequence at its end.
 */
export function splitInput(data: string): { parts: InputPart[]; rest: string } {
  const parts: InputPart[] = []
  let [start, at] = [0, 0]
  const endKeys = (end: number): void => {
    if (end > start) parts.push({ data: data.slice(start, end), kind: 'key', isSequence: false })
  }
  for (;;) {
    at = data.indexOf(ESCAPE, at)
    if (at < 0) break
    SEQUENCE.lastIndex = at
    BEGINNING.lastIndex = at
    const found = SEQUENCE.exec(data)?.[0]
    if (found !== undefined) {
      endKeys(at)
      parts.push({ data: found, kind: kindOf(found), isSequence: true })
      at += found.length
      start = at
    } else if (BEGINNING.test(data)) {
      endKeys(at)
      return { parts, rest: data.slice(at) }
    } else at += 1
  }
  endKeys(data.length)
  return { parts, rest: '' }
}

/** The user's end of one terminal. */
export class UserInput {
  private readonly write: (data: string) => void
  private readonly quietMs: number
  /** What the user did while the box is in use; undefined while it goes straight through. */
  private kept: string | undefined
  /** When the user last did something. */
  private actedAt = 0
  private cut: Cut | undefined

  /**
   * @param write - writes to the terminal.
   * @param quietMs - for how long the user must have done nothing to count as quiet.
   */
  constructor(write: (data: string) => void, quietMs: number) {
    this.write = write
    this.quietMs = quietMs
  }

  /** The user has done nothing for a while, and no sequence is half sent. */
  get isQuiet(): boolean {
    return Date.now() - this.actedAt >= this.quietMs && this.openCut() === undefined
  }

  /**
   * Take what the page sent.
   * @param data - the bytes.
   * @returns whether the user did something, or may have.
   */
  take(data: string): boolean {
    const now = Date.now()
    const cut = this.openCut()
    const joined = splitInput((cut?.data ?? '') + data)
    // An Escape key and what is typed after it are no sequence.
    const isContinued = cut !== undefined && (joined.parts[0]?.isSequence ?? true)
    const { parts, rest } = cut === undefined || isContinued ? joined : splitInput(data)
    const isDropped = isContinued && cut.isDropped
    const before = isContinued ? cut.before : this.actedAt
    if (this.kept === undefined) this.write(isDropped ? parts.slice(1).map(part => part.data).join('') + (parts.length > 0 ? rest : '') : data)
    else {
      if (cut !== undefined && !isContinued && !cut.isDropped) this.kept += cut.data
      for (const part of isDropped ? parts.slice(1) : parts) {
        if (part.kind === 'report') this.write(part.data)
        else this.kept += part.data
      }
    }
    const isAct = parts.some(part => part.kind !== 'report')
    this.actedAt = isAct || rest !== '' ? now : before
    this.cut = rest === '' ? undefined : { data: rest, at: now, before: isAct ? now : before, isDropped: isDropped && parts.length === 0 }
    return isAct || rest !== ''
  }

  /** Keep what the user does from now on. */
  hold(): void {
    this.kept = ''
    this.cut = undefined
  }

  /**
   * Let what was kept follow, or drop it.
   * @param isDropped - whether it was not meant for what is on the screen now.
   */
  release(isDropped: boolean): void {
    const { kept = '', cut } = this
    this.kept = undefined
    if (isDropped) this.cut = cut === undefined ? undefined : { ...cut, isDropped }
    else this.write(kept + (cut?.data ?? ''))
  }

  /** The unfinished sequence, unless so much time has passed that it is a key of its own. */
  private openCut(): Cut | undefined {
    const { cut } = this
    return cut !== undefined && Date.now() - cut.at < (cut.data === ESCAPE ? this.quietMs : LONGEST_CUT_MS) ? cut : undefined
  }
}
