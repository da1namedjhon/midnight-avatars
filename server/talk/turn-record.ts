/**
 * The local record of the turns: which earlier words went along with which
 * utterance, when each step of a turn came, and what became of it. It is there to
 * show afterwards why a reply was about something said before.
 *
 * It keeps no words and no sound. A line is made of numbers, lists of numbers, `true`, the
 * names in this module, a time and a random mark for the session, and what a page
 * sends is cut down to that by {@link readPageRecord}.
 *
 * ## Lines
 *
 * The file has one JSON object to a line. Each has `at`, `session`, `turn` and
 * `kind`. A field that has nothing to say is left out.
 *
 * - `reply`, `news` and `confirm` are written by the host when the turn is over.
 *   `confirm` is the fixed answer to a spoken yes or no to a permission. `at` is
 *   when the user's words arrived here, or when the news began to be told, and
 *   every step of the turn is in ms from then; see {@link TurnLine}. While several avatars
 *   talk, `place` says which of them spoke, from 1 on, and `follows` after which turn the
 *   host had it go on by itself; then `at` is when it was made to. A `fresh` has the `place` too.
 * - `fresh` is written by the host when another front process takes the place of the one before: `why` is one of
 *   `FreshWhy` in `front-context.ts`, and `context` how many tokens the model had read for the last reply before that. With the
 *   `context` of the turns it shows what this saves. `turn` is only the last one before it.
 * - `sound`, `cut`, `stopped`, `unheard`, `listened` and `murmured` come from the page and say what it did
 *   with a turn; see {@link PAGE_LINES}. `at` is when that happened, and `ms` is
 *   the same in ms from the `at` of the turn. They arrive with the page's next
 *   request, so they can stand far below the line of their turn.
 * - `face`, `mic` and `clock` come from the page in the same way and hold numbers of their own,
 *   which {@link PAGE_LINES} explains. `mic` is about the microphone and not about a
 *   turn: `turn` is only the last one before it, 0 when there was none, and `ms` is
 *   left out for a turn that is not known here any more. `clock` is there to find out where a voice that was
 *   heard too high and too fast went wrong: made that way, played too fast by the page, or changed behind the page.
 *
 * Writing goes on beside the conversation, which never waits for it. A line that
 * cannot be written is lost, and the first of a row of them is logged.
 *
 * @module talk/turn-record
 */

import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { FreshWhy } from './front-context.ts'
import type { Place } from './two-voices.ts'

/**
 * Why the page sent an utterance when it did; `SentWhy` in the client's `voice-live-host.ts` is the same list.
 *
 * - `pause`: the pause was over, and its text stood still.
 * - `still`: the pause was over before that, and it went out as soon as its text stood still.
 * - `limit`: its text had not caught up with the voice, or still changed, for as long as may be waited for that.
 * - `cap`: it had lasted as long as one may.
 * - `rest`: it is words of the one before that came after that was sent.
 * - `turn`: it sounded finished, so it went out at the short wait, before the pause was over.
 * - `open`: it sounded unfinished or its text ended openly, so it waited longer than the pause.
 */
export const SENT_WHY = ['pause', 'still', 'limit', 'cap', 'rest', 'turn', 'open'] as const

/** What the page measured of an utterance, in ms before it was sent unless said otherwise. */
export interface Speech {
  /** The voice began. */
  began?: number
  /** It last stopped. */
  ended?: number
  /** How long after it began the recognizer's first text came, in ms. */
  textAfter?: number
  /** How many words that text had. More than can be said in that time were said before. */
  textWords?: number
  /**
   * How many words came between the utterance before and this one, too late for the one
   * before; the page threw them away. Words of the speaker that the microphone heard count too.
   */
  late?: number
  /** How many of those the page asked the user to say again. */
  lost?: number
  /** How many utterances before this one the page gave up, because no word of them came. */
  unread?: number
  /** How many of its own words came before it can have had any: they are the rest of the one before. */
  carried?: number
  /** Absent when it was typed. */
  why?: typeof SENT_WHY[number]
  /** The pause its text had earned, in ms from when the voice stopped. */
  pause?: number
  /**
   * When its words last changed, in ms after the voice stopped: how far the text ran behind
   * the voice. Below zero when nothing new had come since, so that the end was missing.
   */
  textLast?: number
  /** How long the voice was on while the recognizer was between two of its runs, in ms. What was said then is lost. */
  gap?: number
  /** How finished it sounded when the page first asked during the silence at its end, 0 to 1; see `voice/turn-model.ts`. */
  turnP1?: number
  /** The same when it asked again. */
  turnP2?: number
  /** The longest the page waited for one of its scores, in ms. */
  turnMs?: number
  /** How many pauses of 600 ms or more were inside it, after which the voice went on. */
  pauses?: number
  /** The longest of those, in ms. */
  pauseMax?: number
  /** How many of those sounded finished. 0 is written too: it says that they were scored. */
  pausesDone?: number
}

/** The whole numbers of a {@link Speech}, as a page sends them. */
const SPEECH_FIELDS = [
  'began', 'ended', 'textAfter', 'textWords', 'late', 'lost', 'unread', 'carried', 'pause', 'textLast', 'gap',
  'turnMs', 'pauses', 'pauseMax', 'pausesDone',
] as const satisfies readonly (keyof Speech)[]

/** Its scores, which lie between 0 and 1. */
const SPEECH_SCORES = ['turnP1', 'turnP2'] as const satisfies readonly (keyof Speech)[]

/**
 * What a page may tell of a turn, by kind, with the names of the numbers a line of
 * that kind may carry. Another kind of line is one more entry here, and one more in
 * `PageLine` in the client's `voice-live-host.ts`.
 *
 * - `sound`: the first of it became audible.
 * - `cut`: the user spoke over it while it was being spoken, or something of it could not be spoken.
 * - `stopped`: they stopped it by hand, whether or not it had sounded.
 * - `unheard`: they went on speaking before any of it had sounded, so it was dropped.
 * - `listened`: they said only a word or two over it that show that one listens, or nothing with a word in it, and it went on.
 * - `murmured`: the avatar made a soft sound of listening while they were telling something; the turn is only the last one before it.
 * - `face`: speech began with the talking face up or waited for. `held` is how long the sound was held
 *   back, in ms, and `why` what for: 0 nothing, 1 its first picture, 2 a face that was loading, 3 one that
 *   was asleep. `picture` is 1 when the first picture was there as the sound began, and `mouth` how many ms
 *   after the sound the mouth began to move, below 0 before it; it is left out when it never did.
 * - `mic`: the microphone did not listen although nobody had muted it. The line is written when that is
 *   over, or given up. `why` is what showed it: 1 the browser had muted the track, 2 the audio context did
 *   not run, 3 no frames came, 4 they held nothing but zeros. With the other two the microphone was well and
 *   its frames were lost in the page, and they are written once in a session: 5 working on a frame failed, 6 the
 *   page was too far behind. `how` is the last thing done before it came back: 0 it had not, 1 nothing, 2 the
 *   context was resumed, 3 the track was muted and unmuted, 4 the device was opened again. `dead` is how
 *   long it was so, in ms, and `face` how many ms before that another face was chosen; it is left out when none was.
 * - `clock`: a piece of speech, mostly a sentence, was over, or was cut after it had sounded for 500 ms at least. The
 *   turn is the one that began to sound last. `rate` is how far the page's sound clock went against real time meanwhile,
 *   in ten-thousandths: 10000 is right, 10880 is 8.8 % too fast. It is left out for a piece too short to tell. `made` is the
 *   length of the sound in ms, and `took` how long it really sounded, left out when it was cut. `hz` is the sampling rate of the
 *   page's sound output, and `source` that of the sound as it arrived. `pitch` is the median pitch of the voice in the sound as it
 *   was made, in Hz, 0 when none was found, and `letters` how many characters the piece had. `quiet` is how long the player had
 *   been silent before it, in ms, an hour at most; it is left out for the first. `waits` is how long the browser says its
 *   sound takes to the speaker, in ms.
 */
export const PAGE_LINES: Readonly<Record<string, readonly string[]>> = {
  sound: [],
  cut: [],
  stopped: [],
  unheard: [],
  listened: [],
  murmured: [],
  face: ['held', 'why', 'picture', 'mouth'],
  mic: ['why', 'how', 'dead', 'face'],
  clock: ['rate', 'made', 'took', 'hz', 'source', 'pitch', 'letters', 'quiet', 'waits'],
}

/** The kinds that also say something without a turn that is known here. */
const TURNLESS: ReadonlySet<string> = new Set(['mic', 'murmured'])

/** One thing a page tells of a turn. */
export interface PageLine {
  /** A key of {@link PAGE_LINES}. */
  kind: string
  turn: number
  /** How long ago it was when the page sent it, in ms. */
  ago: number
  /** The numbers its kind may carry. */
  numbers: Partial<Record<string, number>>
}

/** What came with one request of a page. */
export interface PageRecord {
  /** The utterance the request sends, if it sends one. */
  speech: Speech | undefined
  lines: PageLine[]
}

/** What the host knows of a turn that is over. Times are epoch ms. */
export interface TurnLine {
  turn: number
  kind: 'reply' | 'news' | 'confirm'
  speech?: Speech | undefined
  /** How long the news had been waiting, in ms. */
  waited?: number | undefined
  /** How long ago each utterance was said that had got no answer and went along with this one, in ms. */
  earlier?: readonly number[] | undefined
  /** The same for those that were too old to go along and were only mentioned. */
  old?: readonly number[] | undefined
  /** How many were left out because the user had pressed Stop. */
  settled?: number | undefined
  /** The model was given the message; absent when the turn ended before that. */
  askedAt?: number | undefined
  firstTokenAt?: number | undefined
  firstSentenceAt?: number | undefined
  endedAt: number
  sentences?: number | undefined
  /** The turn was cut off before the model had finished it. */
  interrupted?: boolean | undefined
  /** The model used the web in it. */
  web?: boolean | undefined
  /** The model was given the answer to something it had looked up in what the avatar remembers. */
  recalledAt?: number | undefined
  /** The news had been told before, in part or unheard. */
  again?: boolean | undefined
  /** How many tokens the model read for it: its instructions and all of the talk that its process was sent. */
  context?: number | undefined
  /** Which of several avatars spoke; absent with one. */
  place?: Place | undefined
  /** The turn it follows, when the host began it by itself: a line between them, or an answer of another one. */
  follows?: number | undefined
}

/** Longest record taken from one request. */
const PAGE_RECORD_CAP = 8192
/** Most lines taken from one request. */
const MAX_PAGE_LINES = 64
/** Largest number taken from a page, in ms about eleven days. */
const MAX_NUMBER = 1e9
/** Turns whose beginning is known here; a page tells of the last few. */
const MAX_STARTS = 64

/** Those of a record's fields that are listed and hold a usable number, rounded. */
function numbersOf<K extends string>(record: Record<string, unknown>, names: readonly K[]): Partial<Record<K, number>> {
  const numbers: Partial<Record<K, number>> = {}
  for (const name of names) {
    const value = Object.hasOwn(record, name) ? record[name] : undefined
    if (typeof value === 'number' && Math.abs(value) <= MAX_NUMBER) numbers[name] = Math.round(value)
  }
  return numbers
}

/** Those of a record's fields that are listed and hold a score, to three places. */
function scoresOf<K extends string>(record: Record<string, unknown>, names: readonly K[]): Partial<Record<K, number>> {
  const scores: Partial<Record<K, number>> = {}
  for (const name of names) {
    const value = Object.hasOwn(record, name) ? record[name] : undefined
    if (typeof value === 'number' && value >= 0 && value <= 1) scores[name] = Math.round(value * 1000) / 1000
  }
  return scores
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** One line of a page, or nothing for what is not one. */
function pageLine(value: unknown): PageLine[] {
  if (!isRecord(value)) return []
  const { kind } = value
  const { turn, ago } = numbersOf(value, ['turn', 'ago'])
  if (typeof kind !== 'string' || !Object.hasOwn(PAGE_LINES, kind) || turn === undefined || ago === undefined) return []
  return [{ kind, turn, ago, numbers: numbersOf(value, PAGE_LINES[kind] ?? []) }]
}

/** What a page tells of an utterance: the numbers, and a reason that is one of {@link SENT_WHY}. */
function speechOf(record: Record<string, unknown>): Speech {
  const why = SENT_WHY.find(one => Object.hasOwn(record, 'why') && one === record['why'])
  return { ...numbersOf(record, SPEECH_FIELDS), ...scoresOf(record, SPEECH_SCORES), ...why === undefined ? {} : { why } }
}

/**
 * Read what a page sent along with a request.
 * @param header - the request's `x-voice-record` header: JSON of the form
 *   `{ speech?, lines? }`, with the fields of {@link Speech} and of {@link PageLine}, the numbers of a line beside its others.
 * @returns what of it is of that form; the rest is left out without a word.
 */
export function readPageRecord(header: unknown): PageRecord {
  const nothing = { speech: undefined, lines: [] }
  if (typeof header !== 'string' || header.length > PAGE_RECORD_CAP) return nothing
  let sent: unknown
  try {
    sent = JSON.parse(header)
  } catch {
    // A page that says nothing readable is recorded without its part.
    return nothing
  }
  if (!isRecord(sent)) return nothing
  return {
    speech: isRecord(sent['speech']) ? speechOf(sent['speech']) : undefined,
    lines: Array.isArray(sent['lines']) ? sent['lines'].slice(0, MAX_PAGE_LINES).flatMap(pageLine) : [],
  }
}

/** A file of lines that never grows far: when it is full it becomes the one older file, and a new one begins. */
export class RecordFile {
  private readonly path: string
  private readonly maxBytes: number
  private readonly warn: (message: string) => void
  private readonly what: string
  /** Keeps the lines in their order. It never rejects. */
  private writing: Promise<void> = Promise.resolve()
  private isFailing = false

  /**
   * @param path - the file. The older one is beside it, with `.1` after its name.
   * @param maxBytes - the size over which it does not grow.
   * @param warn - writes one warning line.
   * @param what - what it holds, for that line.
   */
  constructor(path: string, maxBytes: number, warn: (message: string) => void, what = 'the turns') {
    this.path = path
    this.maxBytes = maxBytes
    this.warn = warn
    this.what = what
  }

  /**
   * Add a line, some time soon.
   * @param line - what it is to say.
   */
  append(line: object): void {
    const text = `${JSON.stringify(line)}\n`
    this.writing = this.writing.then(() => this.write(text)).then(() => { this.isFailing = false }, (error: unknown) => {
      if (!this.isFailing) this.warn(`the record of ${this.what} cannot be written: ${String(error)}`)
      this.isFailing = true
    })
  }

  /**
   * Wait for the lines added so far.
   * @returns when each of them is written or lost.
   */
  settled(): Promise<void> {
    return this.writing
  }

  private async write(text: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    // Asked each time, because another server may write to it as well.
    const size = await stat(this.path).then(found => found.size, () => 0)
    if (size > 0 && size + Buffer.byteLength(text) > this.maxBytes) await rename(this.path, `${this.path}.1`)
    await appendFile(this.path, text)
  }
}

/** The record of one session. */
export class TurnRecord {
  private readonly session: string
  private readonly append: (line: object) => void
  /** When the latest turns began, by turn, in epoch ms. */
  private readonly starts = new Map<number, number>()

  /**
   * @param session - a mark that tells its lines from those of other sessions.
   * @param append - takes each line.
   */
  constructor(session: string, append: (line: object) => void) {
    this.session = session
    this.append = append
  }

  /**
   * Note a turn that begins, so that what is told of it later can be placed.
   * @param turn - the turn.
   * @param at - epoch ms, the `at` of its line.
   */
  began(turn: number, at: number): void {
    this.starts.set(turn, at)
    const [oldest] = this.starts.keys()
    if (oldest !== undefined && this.starts.size > MAX_STARTS) this.starts.delete(oldest)
  }

  /**
   * Write what the host knows of a turn that is over.
   * @param line - the turn, which has {@link began}.
   */
  turn(line: TurnLine): void {
    const at = this.starts.get(line.turn)
    if (at === undefined) return
    const since = (time: number | undefined): number | undefined => time === undefined ? undefined : time - at
    const { speech } = line
    const before = (ms: number | undefined): number | undefined => ms === undefined ? undefined : -ms
    this.append({
      ...this.head(at, line.turn, line.kind),
      began: before(speech?.began),
      ended: before(speech?.ended),
      textAfter: speech?.textAfter,
      textWords: speech?.textWords,
      why: speech?.why,
      pause: speech?.pause,
      textLast: speech?.textLast,
      gap: some(speech?.gap),
      turnP1: speech?.turnP1,
      turnP2: speech?.turnP2,
      turnMs: speech?.turnMs,
      pauses: some(speech?.pauses),
      pauseMax: some(speech?.pauseMax),
      pausesDone: speech?.pausesDone,
      carried: some(speech?.carried),
      late: some(speech?.late),
      lost: some(speech?.lost),
      unread: some(speech?.unread),
      waited: line.waited,
      earlier: line.earlier?.length === 0 ? undefined : line.earlier,
      old: line.old?.length === 0 ? undefined : line.old,
      settled: some(line.settled),
      asked: since(line.askedAt),
      token: since(line.firstTokenAt),
      sentence: since(line.firstSentenceAt),
      end: since(line.endedAt),
      sentences: line.sentences,
      interrupted: flag(line.interrupted),
      web: flag(line.web),
      recalled: since(line.recalledAt),
      again: flag(line.again),
      context: line.context,
      place: line.place,
      follows: line.follows,
    })
  }

  /**
   * Write that another front process has taken the place of the one before.
   * @param turn - the last turn before it.
   * @param why - the reason.
   * @param context - how many tokens the model had read for its last reply; undefined when that is not known.
   * @param place - whose process it is, of several avatars; left out with one.
   */
  fresh(turn: number, why: FreshWhy, context: number | undefined, place?: Place): void {
    this.append({ ...this.head(Date.now(), turn, 'fresh'), why, context, place })
  }

  /**
   * Write what a page tells.
   * @param lines - what came with its request. One about a turn not known here is left out, unless its kind needs none.
   */
  page(lines: readonly PageLine[]): void {
    const now = Date.now()
    for (const { kind, turn, ago, numbers } of lines) {
      const start = this.starts.get(turn)
      if (start === undefined && !TURNLESS.has(kind)) continue
      this.append({ ...this.head(now - ago, turn, kind), ms: start === undefined ? undefined : now - ago - start, ...numbers })
    }
  }

  private head(at: number, turn: number, kind: string): object {
    return { at: new Date(at).toISOString(), session: this.session, turn, kind }
  }
}

/** A count, or nothing for none. */
function some(count: number | undefined): number | undefined {
  return count === 0 ? undefined : count
}

/** A flag that is only written when it is set. */
function flag(isSet: boolean | undefined): true | undefined {
  return isSet === true ? true : undefined
}
