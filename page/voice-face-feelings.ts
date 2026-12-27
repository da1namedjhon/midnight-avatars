/**
 * What a face makes of the feeling in a sentence beside its words: when it turns to it, and what the face service says of the
 * brows and the head.
 *
 * A feeling that is meant is there a moment before the words. So where nothing is heard before a sentence, the face turns to its
 * mood in that silence ({@link turned}). It does so altogether or not at all, as every change of a mood here
 * (`voice-face-moods.ts` says why): there is no feeling in part, neither before a sentence nor while it eases off. A service
 * that could draw one is not asked for it, because it lays two pictures over each other for that as well.
 *
 * No DOM, and no clock.
 */

import type { FaceFacts, FaceMood } from './voice-face-host.ts'
import { CHANGE_MS } from './voice-face-moods.ts'

/** What the face service says with a picture; each of them is left out by an older one. */
export interface FrameTold {
  /** How far the brows are up, -1 to 1. Whole pictures have them like that already, light ones do not. */
  readonly brow?: number
  /** How the voice would turn the head, in degrees: above 0 it is down, to the right, and leaning to the right. */
  readonly pose?: { readonly pitch: number; readonly yaw: number; readonly roll: number }
}

const within = (value: unknown, most: number): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(most, Math.max(-most, value)) : undefined

/** No head is turned further than this by a voice, in degrees. */
const MOST_TURNED = 20

/**
 * Read what came with a picture.
 * @param facts - that, as the host has it.
 * @returns what is known of it, within what can be meant.
 */
export function toldOf(facts: FaceFacts | undefined): FrameTold {
  const brow = within(facts?.['brow'], 1)
  const angles: readonly unknown[] = Array.isArray(facts?.['pose']) ? facts['pose'] : []
  const [pitch, yaw, roll] = angles.map(angle => within(angle, MOST_TURNED))
  return {
    ...brow === undefined ? {} : { brow },
    ...pitch === undefined || yaw === undefined || roll === undefined ? {} : { pose: { pitch, yaw, roll } },
  }
}

/**
 * What a face wears by the first word of a sentence that has silence before it.
 * @param look - what it wears now.
 * @param mood - the mood of the sentence.
 * @param ms - for how long nothing is heard yet.
 * @param isReady - whether the clip of that mood can be shown at once.
 * @returns the mood when there is time to turn to it, and otherwise what it wears; the sentence begins on that.
 */
export const turned = (look: FaceMood, mood: FaceMood, ms: number, isReady: boolean): FaceMood => isReady && ms >= CHANGE_MS ? mood : look
