/**
 * Whether the setup is opened again from the voice settings, over the talk that goes on under it. The first setup, which is
 * there instead of the talk, does not need this (`App.tsx`).
 */

import { useSyncExternalStore } from 'react'

export interface SetupView {
  /** Whether the server has a setup, so that there is a use for a button for it. */
  readonly isOffered: boolean
  readonly isOpen: boolean
  /** Whether it was opened for the avatars that come with the app, which it begins at then. */
  readonly isForAvatars: boolean
}

let view: SetupView = { isOffered: false, isOpen: false, isForAvatars: false }
const listeners = new Set<() => void>()

function change(next: Partial<SetupView>): void {
  view = { ...view, ...next }
  for (const listener of [...listeners]) listener()
}

/** Say that the server has a setup. */
export function offerSetup(): void {
  change({ isOffered: true })
}

/**
 * Open the setup over the talk.
 * @param isForAvatars - whether at the avatars that come with the app; otherwise at its beginning.
 */
export function openSetup(isForAvatars = false): void {
  change({ isOpen: true, isForAvatars })
}

/** Go back to the talk. */
export function closeSetup(): void {
  change({ isOpen: false })
}

/**
 * Follow it.
 * @returns how it stands.
 */
export function useSetupView(): SetupView {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, () => view)
}
