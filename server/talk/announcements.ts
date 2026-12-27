/**
 * What the user has been told of the requests that wait for them, and whether their yes can be meant for one.
 *
 * A yes is a short word, and people say it to all sorts of things: to a question of an avatar, to a joke, to somebody in the room. It is taken for
 * an agreement only when nothing else can be meant ({@link Announcements.isConsent}): the user has heard the announcement to its end, and
 * nobody has said anything since, neither they nor an avatar.
 *
 * What was heard only the page knows. It tells when the first of a turn became audible, and which turn was cut off or could not be spoken as a whole, with its next request
 * (`turn-record.ts`), so before the words that come with that are looked at. A page that plays nothing tells nothing, and then no yes counts.
 *
 * Pure: the caller passes the clock.
 *
 * @module talk/announcements
 */

import { heardAnnouncement, utteranceWords } from './prompt.ts'
import type { PageLine } from './turn-record.ts'

/** What was said of one request, the last time. Times are epoch ms. */
interface Announcement {
  turn: number
  /** The words of the host; '' for a question, which the model puts in its own. */
  text: string
  /** It asks for a yes or a no. */
  asks: boolean
  at: number
  /** When the request was announced for the first time. */
  firstAt: number
}

/** One turn that an avatar spoke in, in the order in which they went out. */
interface SpokenTurn {
  id: number
  /** When the first of it became audible; undefined as long as that is not known. */
  soundAt: number | undefined
  /** The user spoke over it or stopped it. */
  isCut: boolean
}

/** Turns kept, of which the page may still tell something. */
const MAX_TURNS = 64
/** What the page tells of a turn that was not played to its end. */
const CUT: ReadonlySet<string> = new Set(['cut', 'stopped', 'unheard'])

/** The announcements of the requests that wait. */
export class Announcements {
  private readonly made = new Map<string, Announcement>()
  private turns: SpokenTurn[] = []
  /** When the user last said something. */
  private userAt = -Infinity

  /**
   * Words of a turn go out to be spoken.
   * @param turn - the turn.
   */
  speaks(turn: number): void {
    if (this.turns.at(-1)?.id !== turn && this.find(turn) === undefined) this.turns = [...this.turns, { id: turn, soundAt: undefined, isCut: false }].slice(-MAX_TURNS)
  }

  /**
   * A request is announced, in a turn of its own.
   * @param askId - the request.
   * @param announcement - the turn, its words, whether they ask for a yes or a no, and when.
   */
  add(askId: string, { turn, text, asks, at }: Omit<Announcement, 'firstAt'>): void {
    this.speaks(turn)
    this.made.set(askId, { turn, text, asks, at, firstAt: this.made.get(askId)?.firstAt ?? at })
  }

  /**
   * Take what the page tells of the turns.
   * @param lines - what came with one request of it.
   * @param now - epoch ms.
   */
  played(lines: readonly PageLine[], now: number): void {
    for (const { kind, turn, ago } of lines) {
      const spoken = this.find(turn)
      if (spoken === undefined) continue
      if (kind === 'sound') spoken.soundAt ??= now - ago
      else if (CUT.has(kind)) spoken.isCut = true
    }
  }

  /**
   * The user has said something. What they have said before counts for the rest here, so this comes last.
   * @param at - epoch ms it arrived.
   */
  userSpoke(at: number): void {
    this.userAt = at
  }

  /** Whether the last announcement of a request was cut off. */
  isCut(askId: string): boolean {
    return this.find(this.made.get(askId)?.turn)?.isCut === true
  }

  /** Whether a request was announced. */
  has(askId: string): boolean {
    return this.made.has(askId)
  }

  /** When the last of them went out; -Infinity for none. */
  get lastAt(): number {
    return Math.max(...[...this.made.values()].map(({ at }) => at))
  }

  /** A request is settled. */
  drop(askId: string): void {
    this.made.delete(askId)
  }

  /** Nothing counts as announced any more. */
  clear(): void {
    this.made.clear()
  }

  /**
   * Whether a no can be meant for a request. It is easier than a yes, because a wrong one does no harm.
   * @param askId - the request.
   * @param heard - what was audible of what the user spoke over; undefined when they spoke over nothing.
   * @param now - epoch ms.
   * @param minMs - how long ago the announcement has to be, at the least.
   */
  isRefusal(askId: string, heard: string | undefined, now: number, minMs: number): boolean {
    const announced = this.made.get(askId)
    return announced !== undefined && now - announced.firstAt >= minMs && (heard === undefined || heardAnnouncement(heard, announced.text))
  }

  /**
   * Whether a yes can only be meant for a request: its announcement asked for one, was heard to the end, and is the last thing that anybody
   * has said.
   * @param askId - the request.
   * @param heard - as for {@link isRefusal}.
   * @param now - epoch ms.
   * @param between - how long ago the announcement has to have begun to sound, at the least and at the most, in ms.
   */
  isConsent(askId: string, heard: string | undefined, now: number, [least, most]: readonly [number, number]): boolean {
    const soundAt = this.find(this.made.get(askId)?.turn)?.soundAt
    return soundAt !== undefined && heard === undefined && this.isOpen(askId) && now - soundAt >= least && now - soundAt <= most
  }

  /**
   * Whether nothing has come between a request and the user's answer yet.
   * @param askId - the request.
   * @returns false when it has to be announced once more before a yes can count.
   */
  isOpen(askId: string): boolean {
    const announced = this.made.get(askId)
    const own = this.find(announced?.turn)
    if (announced?.asks !== true || own === undefined || own.isCut || this.userAt >= (own.soundAt ?? announced.at)) return false
    const index = this.turns.indexOf(own)
    // The page can play an answer before an announcement that was sent to it earlier, and tells so.
    const isBefore = ({ soundAt }: SpokenTurn, at: number): boolean =>
      soundAt === undefined || own.soundAt === undefined || soundAt === own.soundAt ? at < index : soundAt < own.soundAt
    return this.turns.every((turn, at) => at === index || isBefore(turn, at))
  }

  /**
   * Whether an announcement is still to be heard: it went out, and the page has not told anything of it.
   * @param askId - the request.
   * @param now - epoch ms.
   * @param most - after how long the page is not going to play it any more, in ms.
   */
  isComing(askId: string, now: number, most: number): boolean {
    const announced = this.made.get(askId)
    const own = this.find(announced?.turn)
    return announced !== undefined && own !== undefined && own.soundAt === undefined && !own.isCut && now - announced.at <= most
  }

  /**
   * Whether what the page tells of what was heard is about an announcement, and so about no words of a model's.
   * @param heard - what was audible; '' when a request is still to be heard.
   * @param now - epoch ms.
   * @param most - as for {@link isComing}.
   */
  isAbout(heard: string, now: number, most: number): boolean {
    const words = utteranceWords(heard)
    return [...this.made].some(([askId, { text }]) => text !== '' && (words === '' ? this.isComing(askId, now, most) : ` ${utteranceWords(text)} `.includes(` ${words} `)))
  }

  private find(turn: number | undefined): SpokenTurn | undefined {
    return this.turns.find(({ id }) => id === turn)
  }
}
