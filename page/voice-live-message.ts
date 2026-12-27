/**
 * The message being typed to the live voice session's Claude Code: its text,
 * whether it is on its way, and why the last one was not taken.
 *
 * Module state rather than the message box's own, so that hiding the pane,
 * another view or the end of the voice session does not lose what was
 * typed.
 */

import { sendToLiveWorker } from './voice-live.ts'

/** What the message box draws. */
export interface WorkerMessage {
  readonly text: string
  /** Whether a message is on its way to the host. */
  readonly sending: boolean
  /** Why the last message was not taken; '' once another is written or sent. */
  readonly problem: string
}

let state: WorkerMessage = { text: '', sending: false, problem: '' }
const listeners = new Set<() => void>()

/**
 * The message as it stands.
 * @returns the snapshot, unchanged in identity until something moves.
 */
export function getWorkerMessage(): WorkerMessage {
  return state
}

/**
 * Subscribe to the message.
 * @param listener - called after every change.
 * @returns the unsubscribe.
 */
export function subscribeWorkerMessage(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function setState(patch: Partial<WorkerMessage>): void {
  state = { ...state, ...patch }
  for (const listener of [...listeners]) listener()
}

/**
 * Take the text of the box.
 * @param text - all of it.
 */
export function writeWorkerMessage(text: string): void {
  setState({ text, problem: '' })
}

/**
 * Send what is in the box. The text goes once the host has taken it, and only
 * the part that was sent: what is typed meanwhile stays. Does nothing for a
 * blank message, or while one is on its way.
 * @returns settles once the host has answered.
 */
export async function sendWorkerMessage(): Promise<void> {
  const sent = state.text
  if (state.sending || sent.trim() === '') return
  setState({ sending: true, problem: '' })
  const problem = await sendToLiveWorker(sent.trim())
  const taken = problem === '' && state.text.startsWith(sent)
  setState({ sending: false, problem, ...taken ? { text: state.text.slice(sent.length) } : {} })
}
