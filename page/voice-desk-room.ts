/**
 * How the chat on the PC shares its room (`VoiceDesk.tsx`): how large the faces are at its left, and how much is left for the
 * conversation beside them.
 *
 * Whoever talks has a large square picture, as high as leaves the name, the sentence that is said and the buttons their room,
 * and as wide as leaves the conversation a readable line. With two, the other one is a strip beside it, of the same height. With
 * three, the others are two squares, one above the other, that are as high as the large one together.
 *
 * These are numbers and not a rule of the sheet, because the sheet would need a container for it, and the picture that covers the
 * whole page in full screen is laid out in the chat: what is in a container is kept in it. Pure, so it is tested without a page.
 */

/** Which of its arrangements the chat has. */
export type DeskSize =
  /** Everything as large as it is drawn. */
  | 'wide'
  /** The same order, a size smaller. */
  | 'narrow'
  /** Too narrow for two columns: the faces are over the conversation. */
  | 'stacked'

/** The room of the faces, in CSS pixels. */
export interface DeskRoom {
  readonly size: DeskSize
  /** The side of the large picture. */
  readonly large: number
  /** The side of a small one, and the width of the strip. */
  readonly small: number
  /** Between any two of them. */
  readonly gap: number
  /** The width of all of them together. */
  readonly width: number
}

/** From this width on nothing is made smaller. */
const WIDE_FROM_PX = 1081
/** Below this one there is no room for a conversation beside the faces. */
const NARROW_FROM_PX = 640
/** A smaller picture is no face any more. */
const LEAST_LARGE_PX = 110
/** How much of the height the large picture has at most where the conversation is under it. */
const STACKED_SHARE = 0.36

/**
 * What is not the picture's: of the height the name, the sentence, the buttons and the edges, and of the width the conversation
 * and the edges.
 */
const TAKEN: Readonly<Record<DeskSize, { readonly high: number; readonly wide: number; readonly gap: number }>> = {
  wide: { high: 212, wide: 372, gap: 12 },
  narrow: { high: 230, wide: 336, gap: 8 },
  stacked: { high: 0, wide: 24, gap: 8 },
}

/**
 * Share the room of the chat.
 * @param width - its width.
 * @param height - its height.
 * @param seats - how many faces there are.
 * @returns the room of the faces.
 */
export function deskRoom(width: number, height: number, seats: number): DeskRoom {
  const size = width >= WIDE_FROM_PX ? 'wide' : width >= NARROW_FROM_PX ? 'narrow' : 'stacked'
  const { high, wide, gap } = TAKEN[size]
  // The others are half as wide as the large one.
  const columns = seats > 1 ? 1.5 : 1
  const most = size === 'stacked' ? height * STACKED_SHARE : height - high
  const large = Math.max(LEAST_LARGE_PX, Math.floor(Math.min(most, (width - wide - gap) / columns)))
  const small = Math.floor((large - gap) / 2)
  return { size, large, small, gap, width: seats > 1 ? large + gap + small : large }
}

/**
 * Which part of a face the strip shows.
 * @param middle - where the middle of the face is across its picture, between 0 and 1.
 * @param room - the room of the faces.
 * @returns how far from the left edge of the picture the strip begins, in CSS pixels. The strip never goes beyond the picture.
 */
export function stripFrom(middle: number, { large, small }: DeskRoom): number {
  return Math.round(Math.min(Math.max(middle * large - small / 2, 0), large - small))
}
