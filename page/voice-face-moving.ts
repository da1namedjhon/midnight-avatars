/**
 * Whether a face on this page is moved live, on top of what its clip does: small movements of
 * the head, a nod, looks aside, blinks and a wink (`voice-face-live.ts`). It is, unless the user
 * switched it off.
 *
 * Kept in the browser, and guarded, because that can refuse to keep anything. The choice is read on first
 * use, so the module loads without a page.
 */

import { pageStorage } from './shell.tsx'

const MOVING_KEY = 'voice.face-moving'

let state: boolean | null = null
const listeners = new Set<() => void>()

/**
 * The switch as it is.
 * @returns whether faces are moved live.
 */
export function getFaceMoving(): boolean {
  if (state !== null) return state
  try {
    state = pageStorage.getItem(MOVING_KEY) !== 'off'
  } catch {
    // Blocked site data.
    state = true
  }
  return state
}

/**
 * Subscribe to the switch.
 * @param listener - called after every change.
 * @returns the unsubscribe.
 */
export function subscribeFaceMoving(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Turn the switch, and remember it.
 * @param on - whether faces are to be moved live.
 */
export function setFaceMoving(on: boolean): void {
  state = on
  try {
    pageStorage.setItem(MOVING_KEY, on ? 'on' : 'off')
  } catch {
    // Blocked or full storage: it holds for this page load only.
  }
  for (const listener of [...listeners]) listener()
}
