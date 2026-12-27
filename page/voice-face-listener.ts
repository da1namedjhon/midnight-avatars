/**
 * What a face does while it listens: to the user, or to another avatar.
 *
 * While the user speaks it leans its head a little to one side, and a small nod may come in one of their pauses, which
 * `voice-live-session.ts` finds. While another avatar talks, each one who does not looks over to it now and then and back to
 * the user, and nods rarely as the other one ends a sentence. It does not take on how that one feels: a face wears a mood
 * altogether or not at all (`voice-face-moods.ts`), and a whole smile at every smile of the other one is too much.
 *
 * All of it is small and seldom, because a sign that comes at the wrong moment is worse than none. The numbers of all that are
 * here, with what decides when the face looks over and leans; `voice-face.ts` decides who nods, and
 * `voice-face-head.ts` and `voice-face-eyes.ts` move by it. The clock and chance arrive from outside. No DOM.
 */

import type { Side } from './voice-face-eyes.ts'

/** Whom a face listens to; null when it does not. */
export type Listens = 'user' | 'other' | null

type Range = readonly [least: number, more: number]

/** The least time between two nods to the user, of all faces together, in milliseconds. */
export const NOD_APART_MS = 6_000
/** How often a face nods as the other avatar ends a sentence, and the least time after any other nod, in milliseconds. */
export const AGREE_CHANCE = 0.3
export const AGREE_APART_MS = 9_000

/**
 * For how long it looks at the user before the first look to the other avatar, between two, and for how long at that one, in
 * milliseconds: at least, and by chance so much longer.
 */
const FIRST_LOOK: Range = [1_200, 2_600]
const OWNER_STAYS: Range = [4_200, 5_600]
const OTHER_STAYS: Range = [850, 950]
/** How far the head goes along with such a look, in degrees. */
const TURNS: Range = [1.1, 0.8]
/** How long the user has been speaking before the head leans, in milliseconds, and how far it does, in degrees: sideways and down. */
const LEANS_AFTER: Range = [700, 900]
const LEANS: Range = [0.7, 0.6]
const LEANS_DOWN = 0.35

/** What the listening does to the face at one moment. */
export interface ListenerNow {
  /** Where it looks because the other avatar is there; null while it looks at the user. */
  readonly aside: Side | null
  /** How the head is held for it, in degrees, as for {@link HeadPose}. */
  readonly pose: { readonly yaw: number; readonly pitch: number; readonly roll: number }
}

/** One face that listens, from moment to moment. */
export interface Listener {
  /**
   * Go on to a moment.
   * @param ms - a steady clock, which does not go back.
   * @param listens - whom it listens to.
   * @param side - where the other avatar is, as it lies on the screen.
   */
  at(ms: number, listens: Listens, side: Side): ListenerNow
}

const STRAIGHT: ListenerNow = { aside: null, pose: { yaw: 0, pitch: 0, roll: 0 } }

/**
 * Build the listening of one face.
 * @param random - a source of numbers from 0 to 1.
 * @returns it, with nobody to listen to.
 */
export function createListener(random: () => number): Listener {
  let whom: Listens = null
  let until = 0
  let isAside = false
  /** How far the head goes this time, in degrees; below 0 to the left. */
  let far = 0
  const between = ([least, more]: Range): number => least + more * random()
  return {
    at(ms: number, listens: Listens, side: Side): ListenerNow {
      if (listens !== whom) {
        whom = listens
        isAside = false
        until = ms + between(listens === 'user' ? LEANS_AFTER : FIRST_LOOK)
        if (listens === 'user') far = (random() < 0.5 ? -1 : 1) * between(LEANS)
      }
      if (whom === null) return STRAIGHT
      if (whom === 'user') return ms < until ? STRAIGHT : { aside: null, pose: { yaw: 0, pitch: LEANS_DOWN, roll: far } }
      if (ms >= until) {
        isAside = !isAside
        until = ms + between(isAside ? OTHER_STAYS : OWNER_STAYS)
        far = between(TURNS)
      }
      return isAside ? { aside: side, pose: { yaw: side === 'left' ? -far : far, pitch: 0, roll: 0 } } : STRAIGHT
    },
  }
}
