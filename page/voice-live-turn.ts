/**
 * How long the live session waits after the voice has stopped, when the host can tell
 * how finished it sounded: the times, how a text ends, and what is to be done next in
 * one silence. Nothing here keeps anything or knows a clock; `voice-live-session.ts`
 * does what it says. No React and no DOM import.
 *
 * The saved pause P stands unless there is a reason to move it. The host is asked twice
 * during the silence. When it sounded finished both times, the words are read at once
 * and go out after a short wait; the sound alone cannot tell "done" from "done, but
 * another sentence follows", and only that wait protects the second. Otherwise the words
 * are read shortly before P and go out at P. Words that end openly wait for longer than P
 * in both cases, and words that end in a figure never go out before it, since more digits
 * may follow however finished the last one sounded.
 *
 * What was heard also tells when a listener may show that they listen; see {@link attention}.
 */

import type { SentWhy } from './voice-live-host.ts'
import { isFigure, MAX_PAUSE_MS } from './voice-text.ts'

/** A score from here on says that the speaker sounded finished. */
const FINISHED_SCORE = 0.8
/**
 * The questions are asked at whole steps of this. The first is then never due before the
 * sensor has said that the voice stopped, which takes it 192 ms, and each has this long
 * for its answer before the next.
 */
const ASK_STEP_MS = 200
/** The short wait is no shorter than this, except where the pause itself is. */
const SHORT_FLOOR_MS = 1_000

/** The moments of one silence, in ms from when the voice stopped. */
export interface TurnTimes {
  /** When the host is asked how finished it sounded. */
  readonly asks: readonly number[]
  /** When the words are read if it did not sound finished, so that they are there by {@link pause}. */
  readonly read: number
  /** When whole words that sounded finished go out. */
  readonly short: number
  /** The saved pause, at which everything goes out that nothing else is known of. */
  readonly pause: number
  /** When words go out that wait for more. */
  readonly limit: number
}

/**
 * The moments that belong to a saved pause.
 * @param pause - the pause preset's window, in ms.
 * @returns the moments.
 */
export function turnTimes(pause: number): TurnTimes {
  const ask = (share: number): number => Math.ceil(pause * share / ASK_STEP_MS) * ASK_STEP_MS
  return {
    asks: [ask(0.3), ask(0.5)],
    read: Math.round(pause * 0.8),
    short: Math.max(Math.round(pause * 0.75), Math.min(pause, SHORT_FLOOR_MS)),
    pause,
    limit: Math.max(pause, Math.min(Math.round(pause * 1.5), MAX_PAUSE_MS)),
  }
}

/** How long into a pause of somebody who is not finished a listener shows that they listen. */
export const ATTEND_MS = 600
/** Below this a score says that the speaker is in the middle of something. */
const MIDDLE_SCORE = 0.5

/**
 * How a listener may show in a pause that they listen, without taking the word.
 * @param passed - how long the pause has lasted, in ms.
 * @param scores - how finished the speaker sounded, as far as that is known.
 * @returns `nod`; `murmur` when they are clearly in the middle of something, so that a sound may go with the nod; undefined for
 *   nothing, because it is too early, nothing is known yet, or they sounded finished and an answer is due.
 */
export function attention(passed: number, scores: readonly number[]): 'nod' | 'murmur' | undefined {
  if (passed < ATTEND_MS || scores.length === 0 || soundsFinished(scores)) return undefined
  return scores.every(score => score < MIDDLE_SCORE) ? 'murmur' : 'nod'
}

/**
 * Whether scores say that the speaker sounded finished.
 * @param scores - one or more of them.
 * @returns true when every one does.
 */
export function soundsFinished(scores: readonly number[]): boolean {
  return scores.every(score => score >= FINISHED_SCORE)
}

/** Quotes and brackets that close after the mark of the sentence they are in. */
const CLOSERS = /["'”’»)\]}\s]+$/u
/** The mark of a finished sentence. Two dots or more are that of one that trails off. */
const FINAL_MARK = /(?:[?!]|(?:^|[^.])\.)$/u
/** What separates words. An apostrophe and a combining mark are part of theirs. */
const BETWEEN_WORDS = /[^\p{L}\p{N}\p{M}'’]+/u

/**
 * Words after which something has to follow, although Whisper puts a full stop behind
 * whatever it is given: conjunctions, articles, possessives, a few prepositions, and the
 * sounds of somebody thinking. They are English, as the words of `voice-text.ts` are. That
 * module has a longer list for a recognizer that writes no marks. Here there is a full stop
 * that says otherwise, and a word too many costs the user a second and a half after a finished
 * sentence. So a word that commonly ends one is left out: "I think so.", "do that.", "tell me
 * what it is.", "turn it on.", "thank you.", "for a while.".
 */
const OPEN_WORDS = new Set([
  'and', 'or', 'but', 'because', 'if', 'whether', 'than',
  'the', 'a', 'an', 'my', 'your', 'our', 'their', 'every',
  'to', 'of', 'for', 'with', 'into',
  'um', 'uh', 'er', 'erm', 'hmm',
])

/** Number words that `voice-text.ts` does not list. */
const MORE_FIGURES = new Set(['zero', 'billion'])

/**
 * How a text ends, which says whether more of it is to be expected:
 * - `whole`: with the mark of a finished sentence;
 * - `figure`: with such a mark after a number, in digits or spelt out;
 * - `open`: without one, with "..." or a comma, or with a full stop after one of {@link OPEN_WORDS};
 * - `empty`: it has no words.
 */
export type TextEnding = 'whole' | 'figure' | 'open' | 'empty'

/**
 * Tell how a transcribed text ends.
 * @param text - the text, with the marks its recognizer gave it.
 * @returns the kind of ending.
 */
export function textEnding(text: string): TextEnding {
  const last = text.split(BETWEEN_WORDS).findLast(word => /[\p{L}\p{N}]/u.test(word))
  if (last === undefined) return 'empty'
  const bare = text.replace(CLOSERS, '')
  if (!FINAL_MARK.test(bare)) return 'open'
  const word = last.toLowerCase()
  // As a capital it is the letter: "plan A."
  if (bare.endsWith('.') && last !== 'A' && OPEN_WORDS.has(word)) return 'open'
  return isFigure(word) || MORE_FIGURES.has(word) ? 'figure' : 'whole'
}

/** What is known in a silence so far. */
export interface TurnSoFar {
  /** How many questions have been asked. */
  readonly asked: number
  /** The answers, each in the place of its question. */
  readonly scores: readonly (number | undefined)[]
  /** The words, once they are being read: undefined until they are there, null when that has failed. */
  readonly early: { readonly text: string | null | undefined } | null
}

/** What to do next in a silence, and when, in ms from when the voice stopped. */
export type TurnStep =
  /** Ask how finished it sounds, or read the words. */
  | { readonly kind: 'ask' | 'read'; readonly at: number }
  /** Send what was said. */
  | { readonly kind: 'send'; readonly at: number; readonly why: SentWhy }

/**
 * Decide what is next in a silence. It never waits for an answer: until both scores are
 * there, the time to send is the saved pause.
 * @param times - the moments that belong to that pause.
 * @param soFar - what is known.
 * @returns the step, which holds until more is known.
 */
export function nextStep(times: TurnTimes, { asked, scores, early }: TurnSoFar): TurnStep {
  const { asks, read, short, pause, limit } = times
  const ask = asks[asked]
  if (ask !== undefined) return { kind: 'ask', at: ask }
  const given = scores.filter(score => score !== undefined)
  const atPause: TurnStep = { kind: 'send', at: pause, why: 'pause' }
  if (given.length < asks.length) return atPause
  const isFinished = soundsFinished(given)
  if (early === null) return { kind: 'read', at: isFinished ? 0 : read }
  const atLimit: TurnStep = { kind: 'send', at: limit, why: 'open' }
  // Nothing could go out before the words are there, so it is left open whether there will be more of them.
  if (early.text === undefined) return atLimit
  if (early.text === null) return atPause
  switch (textEnding(early.text)) {
    case 'open': return atLimit
    case 'whole': return isFinished ? { kind: 'send', at: short, why: 'turn' } : atPause
    case 'figure':
    case 'empty': return atPause
  }
}
