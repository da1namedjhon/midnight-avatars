/**
 * The place of one avatar in a conversation: its front process, and all that this process knows and still has to be told.
 *
 * With one avatar there is one, and which avatar sits in it changes with the user's choice. When two or three talk with the user each has its own,
 * so that no model ever has the context, the character or the memory of another.
 *
 * @module talk/seat
 */

import type { Speaker } from '../avatar/voice-avatar.ts'
import { FrontContext } from './front-context.ts'
import type { FreshWhy } from './front-context.ts'
import type { WorkerProcess } from './print-worker.ts'
import type { Known } from './prompt.ts'
import type { Place } from './two-voices.ts'

/** One place, with the turn of type `T` that its process is busy with. */
export interface Seat<T> {
  readonly place: Place
  /** The avatar that sits there while several talk; undefined with one, which is whichever is chosen. */
  speaker: Speaker | undefined
  front: WorkerProcess | undefined
  /** Why the next front process takes the place of another; undefined before the first one. */
  why: FreshWhy | undefined
  /** It failed too often, and is left alone. The first cannot be gone while the talk goes on. */
  isGone: boolean
  /** The turn that the process is busy with, also one that was cut off, until the process says that it is over. */
  turn: T | undefined
  /** The front process was started with settings that have changed since. */
  isStale: boolean
  context: FrontContext
  /** What the front process was told of the worker; undefined for nothing yet. */
  known: Known | undefined
  /** The number of the last line of the conversation that the front process knows; only with several avatars. */
  read: number
  /** The front process has begun an answer, so it carries more than it was started with. */
  isUsed: boolean
  /** Replaces a front process that nothing was said to for a long time. */
  idleTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * The persona the front process has, and whether it was told what a persona may change. The persona is
   * undefined from the message that tells of another one until the model begins to answer that.
   */
  character: { persona: string | undefined; hasRules: boolean }
  /** The kinds of sounds the front process knows of, as a list in words, and whether it was told how to make one; likewise. */
  voiced: { sounds: string | undefined; hasRules: boolean }
  /** The lines the diary got in this talk on a day, or is getting. */
  diary: { day: string; lines: number }
  /** Front processes that died since the last completed turn, and of all but the first also turns that came to nothing. */
  failures: number
  /** The last message to the model said that the worker is kept out of the conversation. */
  toldChatOnly: boolean
  /** Events the model has not been told about. */
  notes: string[]
  /**
   * What the model takes for said and nobody has heard, only while several talk. A fresh front process needs none of it, because what it is
   * told of the talk is right already.
   */
  corrections: string[]
  /** The last reply, when it was cut off before it handed over all that it may have promised, when the user had said what it answered, and whether that called for work. */
  cutOff: { saidAt: number; unfinished: string | undefined; usedWeb: boolean; acted: boolean; isMeant: boolean } | undefined
  /** What came of the last reply to the user. `spoke`: it had something to say, or was cut off while it was still writing its first sentence. */
  lastReply: { spoke: boolean; acted: boolean }
  /** The user heard nothing of a reply, and no message that says so is known to have reached the model. */
  unheard: { acted: boolean } | undefined
  /** What the user typed to the worker and the model has not been told about, newest last. */
  typed: string[]
  /** The front process does not know what was said so far. */
  recapDue: boolean
  /** The front process was given something that somebody else than the user may have written: from the web, from the worker, or out of a file. */
  hasOutside: boolean
}

/**
 * Make an empty place.
 * @param place - which one.
 * @returns the place, without a process.
 */
export function newSeat<T>(place: Place): Seat<T> {
  return {
    place,
    speaker: undefined,
    front: undefined,
    why: undefined,
    isGone: false,
    turn: undefined,
    isStale: false,
    context: new FrontContext(),
    known: undefined,
    read: 0,
    isUsed: false,
    idleTimer: undefined,
    character: { persona: '', hasRules: false },
    voiced: { sounds: '', hasRules: false },
    diary: { day: '', lines: 0 },
    failures: 0,
    toldChatOnly: false,
    notes: [],
    corrections: [],
    cutOff: undefined,
    lastReply: { spoke: false, acted: false },
    unheard: undefined,
    typed: [],
    recapDue: false,
    hasOutside: false,
  }
}
