/**
 * How a component follows which avatars take part in the talk (`voice-face-pair.ts`).
 */

import { useMemo, useSyncExternalStore } from 'react'
import type { FacePlace } from './voice-face-host.ts'
import { getAvatars, speakersOf, subscribeAvatars, talkersOf } from './voice-face-pair.ts'
import type { Avatars, Speakers } from './voice-face-pair.ts'
import { pageFace } from './voice-face.ts'

/**
 * Follow what is known of the avatars.
 * @returns it.
 */
export function useAvatars(): Avatars {
  return useSyncExternalStore(subscribeAvatars, getAvatars)
}

/**
 * Follow how many are chosen to talk, also while a place is empty.
 * @returns how many.
 */
export function useTalkers(): FacePlace {
  return talkersOf(useAvatars())
}

/**
 * Follow who they are.
 * @returns two or three of them, or null while one talks.
 */
export function useSpeakers(): Speakers | null {
  const avatars = useAvatars()
  const { face } = useSyncExternalStore(pageFace.subscribe, pageFace.view)
  return useMemo(() => speakersOf(face, avatars), [face, avatars])
}
