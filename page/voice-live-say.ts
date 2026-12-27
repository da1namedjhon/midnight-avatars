/**
 * What the user is typing to the voice: whether the field for it is open, and its
 * text. The chat and the full screen view of the face show the same one, one at a
 * time, so going from one to the other loses nothing, nor does closing the field.
 *
 * It is not the message box of Claude Code's pane (`voice-live-message.ts`): what is
 * sent here is a turn of the conversation, as if it had been said.
 */

import { faceExpected } from './voice-face.ts'
import { sayToLiveVoice } from './voice-live.ts'

/** What the field draws. */
export interface Say {
  readonly open: boolean
  /** Whether it opened without a press of its button, so that it leaves the keyboard to whatever is being typed in. */
  readonly byItself: boolean
  readonly text: string
}

let state: Say = { open: false, byItself: false, text: '' }
const listeners = new Set<() => void>()

/**
 * The field as it stands.
 * @returns the snapshot, unchanged in identity until something moves.
 */
export function getSay(): Say {
  return state
}

/**
 * Subscribe to the field.
 * @param listener - called after every change.
 * @returns the unsubscribe.
 */
export function subscribeSay(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function setState(patch: Partial<Say>): void {
  state = { ...state, ...patch }
  for (const listener of [...listeners]) listener()
}

/**
 * Open or close the field. Its text stays.
 * @param open - which of the two.
 * @param byItself - whether nobody pressed for it.
 */
export function openSay(open: boolean, byItself = false): void {
  if (state.open !== open) setState({ open, byItself })
}

/**
 * Take the text of the field.
 * @param text - all of it.
 */
export function writeSay(text: string): void {
  if (text !== '') faceExpected()
  setState({ text })
}

/** Say what is in the field, and empty it. A blank text is nothing, and without a session it stays. */
export function sendSay(): void {
  if (state.text.trim() !== '' && sayToLiveVoice(state.text)) setState({ text: '' })
}
