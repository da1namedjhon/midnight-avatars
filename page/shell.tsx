/**
 * What every part of the page shares: whether the voice page is on show, the browser's
 * lasting storage, and the one kind of note the page tells an error or a hint with.
 *
 * Whether the page is on show is said by whoever puts it there ({@link setPanel}). Out of
 * sight nothing of it is lost: the faces rest, the terminal lets go of its stream, and the
 * talk goes on. It is a store of the module, because what follows it stands in different
 * parts of the tree, and partly outside of it.
 */
import { useEffect, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type { VoiceSettingsStorage } from './voice-settings.ts'

/** What is on show: the voice page, or nothing of it. */
export type PanelId = 'none' | 'voice'

let current: PanelId = 'none'
const subs = new Set<() => void>()

/**
 * Say what is on show.
 * @param next - the voice page, or 'none' while it is out of sight.
 */
export function setPanel(next: PanelId): void {
  if (current === next) return
  current = next
  for (const fn of subs) fn()
}

/**
 * Follow what is on show.
 * @returns it.
 */
export function usePanel(): PanelId {
  const [panel, set] = useState<PanelId>(current)
  useEffect(() => {
    const listener = (): void => { set(current) }
    subs.add(listener)
    return () => { subs.delete(listener) }
  }, [])
  return panel
}

/**
 * Follow what is on show from outside React.
 * @param listener - called after every change, inside the press that made it.
 * @returns the unsubscribe.
 */
export function subscribePanel(listener: (panel: PanelId) => void): () => void {
  const moved = (): void => { listener(current) }
  subs.add(moved)
  return () => { subs.delete(moved) }
}

/**
 * `window.localStorage` behind the three methods that this page's stored records use.
 * Reaching it at all throws where site data is blocked, which is why every call sits
 * inside the guards of the module that keeps the record rather than here.
 */
export const pageStorage: VoiceSettingsStorage = {
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => { window.localStorage.setItem(key, value) },
  removeItem: (key) => { window.localStorage.removeItem(key) },
}

/**
 * An error or a hint: a bordered line by the control that it is about, announced as it
 * appears, and dismissable when the caller can clear it. It never takes height from a
 * neighbour that fills the page.
 * @param props - the tone, what the note says, and the handler that clears it; the
 *   button for that appears only when a handler is given.
 * @returns the note.
 */
export function Note({ tone, children, onDismiss }: {
  tone: 'error' | 'notice'
  children?: ReactNode
  onDismiss?: () => void
}): ReactElement {
  const error = tone === 'error'
  return (
    <div className={error ? 'cc-note is-error' : 'cc-note is-notice'} role={error ? 'alert' : 'status'}>
      <span className="cc-note-text">{children}</span>
      {onDismiss !== undefined && (
        <button type="button" className="cc-note-x" title="Dismiss" aria-label="Dismiss" onClick={onDismiss}>{'\u2715'}</button>
      )}
    </div>
  )
}
