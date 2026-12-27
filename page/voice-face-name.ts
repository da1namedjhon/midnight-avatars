/**
 * What a face is called on the page: whose name stands over a line of the conversation, and
 * how much room a name takes. Pure, so it is tested without a page.
 */

import type { FaceInfo } from './voice-face-host.ts'

/** Whoever said something: the face that was in use then. */
export interface Speaker {
  readonly id: string
  readonly name: string
  /** As `#rrggbb`. The page is always dark, so there is one. */
  readonly colour: string
}

/**
 * The face as one who speaks.
 * @param face - the face in use.
 * @returns undefined when there is none, or the server knows of no names.
 */
export function speakerOf(face: FaceInfo | null): Speaker | undefined {
  return face === null || face.named === null ? undefined : { id: face.id, ...face.named }
}

/**
 * Some names in a row, as they are said in a sentence.
 * @param names - the names.
 * @returns them, with "and" before the last; '' for none.
 */
export function namesInWords(names: readonly string[]): string {
  const last = names.at(-1) ?? ''
  return names.length < 2 ? last : `${names.slice(0, -1).join(', ')} and ${last}`
}

/** The widths of the letters of the font in em, rounded up, and what none of them names. */
const WIDTHS: readonly (readonly [letters: RegExp, ems: number])[] = [
  [/[ijIJ .'\u2019-]/, 0.4],
  [/[els357]/, 0.57],
  [/[bfptzFLS124689]/, 0.63],
  [/[ackruvxyBEPTYZ0]/, 0.71],
  [/[dghnoqACKRVX]/, 0.79],
  [/[mwDGHNOQU]/, 0.89],
]
const WIDEST = 1.09
/** What is between two letters, and at the two ends of the name (VoiceFaceName.module.css). */
const SPACING = 0.07
const ENDS = 0.2

/**
 * How wide a name is at most, so that its size can follow from the room there is before it is drawn.
 * @param name - the name.
 * @returns its width in em.
 */
export function emsOf(name: string): number {
  // Without the accents, which stand over the letters.
  const letters = Array.from(name.normalize('NFD').replace(/\p{M}/gu, ''))
  const width = letters.reduce((sum, letter) => sum + SPACING + (WIDTHS.find(([kind]) => kind.test(letter))?.[1] ?? WIDEST), ENDS)
  return Math.round(width * 100) / 100
}
