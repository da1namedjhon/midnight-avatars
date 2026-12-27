/**
 * The day of a moment, as a diary has it.
 *
 * @module avatar/day
 */

/**
 * The day of a moment on this PC's calendar.
 * @param at - epoch ms.
 * @returns such as `2024-12-24`; a later day is the greater string.
 */
export function dayOf(at: number): string {
  const date = new Date(at)
  return [String(date.getFullYear()).padStart(4, '0'), ...[date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0'))].join('-')
}
