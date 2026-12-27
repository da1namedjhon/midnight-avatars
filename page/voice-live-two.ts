/**
 * What the page keeps of a talk with two or three avatars, for its host. With one the host writes an answer and that is all of it. With
 * more it goes on by itself: one of them says something to another, or answers as well. It writes such a line ahead of its
 * time, while the one before is still being played, so only the page knows what the user has heard. It tells the host three things:
 *
 * - that a turn sounds, once for each ({@link TwoVoices.sounds}); the next line is only written after that;
 * - that the user speaks, also when nothing sounds at that moment but one of them may go on ({@link TwoVoices.breakIn});
 * - with what the user says next, which turn was spoken over and which were never heard ({@link TwoVoices.owed}). What is
 *   not named there counts as heard.
 *
 * Lines the host had begun before it knew that the user spoke arrive afterwards. They go on from a turn that is over by then, and
 * are known by that: none of them is played ({@link TwoVoices.comes}).
 *
 * Whether more than one talk is what the last event said. While one does, all of this says nothing and holds nothing up.
 */

import type { SpokenBy } from './voice-live-output.ts'

/** What an event of a turn says of it. */
export interface TurnFacts {
  readonly turn: number
  /** Absent while one avatar talks. */
  readonly by?: SpokenBy | undefined
  /** The turn it goes on from, when the host has begun it by itself. */
  readonly follows?: number | undefined
  /** Whether it is news, which is told later when it was not heard. */
  readonly isNews: boolean
}

/** What the next utterance tells of the turns before it. */
export interface Owed {
  /** The turn that was spoken over, and what was audible of it. */
  readonly cut?: { readonly turn: number; readonly heard: string }
  /** The replies of which something had arrived and nothing has sounded. */
  readonly dropped: readonly number[]
}

export interface TwoVoices {
  /** Whether more than one avatar talks. */
  isOn(): boolean
  /**
   * Take in that something of a turn has arrived.
   * @param facts - what the event says.
   * @returns whether it may be played: a line that goes on from what the user has spoken over may not.
   */
  comes(facts: TurnFacts): boolean
  /**
   * The same of the end of a turn, which may be all that comes of it.
   * @param turn - the turn.
   * @param follows - as {@link TurnFacts.follows}.
   */
  ends(turn: number, follows?: number): void
  /** The host has said which avatar answers right now, though this page has nothing of that turn yet. */
  answers(turn: number): void
  /**
   * The first sentence of a turn is audible, or was shown because it cannot be played.
   * @param turn - the turn.
   * @returns whether the host is to be told, which is once for each turn.
   */
  sounds(turn: number): boolean
  /**
   * The turn that is being spoken was stopped.
   * @param turn - the turn.
   * @param heard - what was audible of it; '' for nothing, or for a sound without words.
   */
  cuts(turn: number, heard: string): void
  /**
   * The user speaks, or has pressed Stop, while nothing sounds. What the host would go on with is over.
   * @returns the turn that sounded last, for the host to be told; undefined when nothing can follow it, or that was told before.
   */
  breakIn(): number | undefined
  /** Everything that is known here so far is over, and nothing that goes on from it is played. */
  close(): void
  /** What the next utterance is to tell. It counts as told from then on, and {@link close} is done with it. */
  owed(): Owed
  /**
   * The utterance never reached the host, so the next one tells it.
   * @param owed - what it was to tell.
   */
  owesAgain(owed: Owed): void
}

/** What is known of one turn. */
interface Turn {
  isNews: boolean
  isOfTwo: boolean
  /** Whether something of it was heard or shown. */
  isHeard: boolean
  /** Whether it was named among the dropped ones. */
  isTold: boolean
}

/** Turns that are remembered: far more than can be waiting for the next utterance. */
const MAX_TURNS = 24

/**
 * Begin to keep it.
 * @returns the talk, with one avatar as far as is known.
 */
export function createTwoVoices(): TwoVoices {
  let isOn = false
  const turns = new Map<number, Turn>()
  /** The last turn that anything is known of. */
  let latest = 0
  /** Lines that go on from this turn, or from one before it, are not played. */
  let over = 0
  let cut: Owed['cut']
  /** The reply that sounded last, as long as the host may still go on from it. */
  let mayFollow: number | undefined
  /** The turn that sounded last. */
  let heardLast: number | undefined

  const turnOf = (turn: number): Turn => {
    const known = turns.get(turn)
    if (known !== undefined) return known
    const fresh: Turn = { isNews: false, isOfTwo: false, isHeard: false, isTold: false }
    turns.set(turn, fresh)
    const oldest = turns.keys().next()
    if (turns.size > MAX_TURNS && oldest.done !== true) turns.delete(oldest.value)
    return fresh
  }

  /** Whether a turn goes on from something that is over. What goes on from it in turn does as well then. */
  const isStale = (turn: number, follows: number | undefined): boolean => {
    if (follows === undefined || follows > over || turns.get(turn)?.isHeard === true) return false
    over = Math.max(over, turn)
    return true
  }

  const close = (): void => {
    over = Math.max(over, latest)
    mayFollow = undefined
  }

  return {
    isOn: () => isOn,
    comes({ turn, by, follows, isNews }: TurnFacts): boolean {
      isOn = by !== undefined
      latest = Math.max(latest, turn)
      Object.assign(turnOf(turn), { isNews, isOfTwo: isOn })
      return !isStale(turn, follows)
    },
    ends(turn: number, follows?: number): void {
      latest = Math.max(latest, turn)
      isStale(turn, follows)
    },
    answers(turn: number): void {
      isOn = true
      latest = Math.max(latest, turn)
      turnOf(turn).isOfTwo = true
    },
    sounds(turn: number): boolean {
      const one = turnOf(turn)
      if (one.isHeard) return false
      one.isHeard = true
      // What the user says next follows this one, which nobody has interrupted.
      if (cut !== undefined && cut.heard === '') turnOf(cut.turn).isHeard = false
      cut = undefined
      heardLast = turn
      mayFollow = one.isNews || !one.isOfTwo ? undefined : turn
      return one.isOfTwo
    },
    cuts(turn: number, heard: string): void {
      if (turnOf(turn).isOfTwo) cut = { turn, heard }
      // It is named by itself.
      turnOf(turn).isHeard = true
      heardLast = turn
      close()
    },
    breakIn(): number | undefined {
      const last = mayFollow
      close()
      return last
    },
    close,
    owed(): Owed {
      close()
      const dropped = [...turns].filter(([, one]) => one.isOfTwo && !one.isNews && !one.isHeard && !one.isTold).map(([turn]) => turn)
      for (const turn of dropped) turnOf(turn).isTold = true
      const owed: Owed = { ...cut === undefined ? {} : { cut }, dropped }
      cut = undefined
      return owed
    },
    owesAgain({ cut: before, dropped }: Owed): void {
      for (const turn of dropped) turnOf(turn).isTold = false
      // Unless something else was heard since.
      if (before === undefined) return
      if (cut === undefined && heardLast === before.turn) cut = before
      else if (before.heard === '') turnOf(before.turn).isHeard = false
    },
  }
}
