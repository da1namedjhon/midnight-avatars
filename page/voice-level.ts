/**
 * How loud it is at the moment: the user while the voice listens, the voice while it speaks. It moves about 30 times a
 * second and must never have React draw anything again, so it goes to its listeners as a bare number, and they write it
 * straight to a custom property of CSS.
 */

const MIN_LEVEL = 0
const MAX_LEVEL = 1

const levelListeners = new Set<(level: number) => void>()

/**
 * Publish the current loudness. Clamped to [0, 1], and a level that is not a
 * number at all reads as silence — an empty capture frame yields NaN.
 * @param level - the raw level.
 */
export function setVoiceLevel(level: number): void {
  const clamped = Number.isFinite(level) ? Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, level)) : MIN_LEVEL
  for (const listener of levelListeners) listener(clamped)
}

/**
 * Subscribe to the level channel.
 * @param listener - called with each clamped level.
 * @returns the unsubscribe.
 */
export function subscribeVoiceLevel(listener: (level: number) => void): () => void {
  levelListeners.add(listener)
  return () => { levelListeners.delete(listener) }
}
