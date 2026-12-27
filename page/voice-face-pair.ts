/**
 * The avatars that take part in the talk, as far as this page knows: how many are to talk, one, two or three, and what each is
 * called. Every status the face host answers with tells it (`voice-face-host.ts`), whoever on the page has asked, so
 * nothing is asked for here.
 *
 * The first is the face in use, which the page's face knows sooner ({@link pageFace}): the stream tells it when another
 * page has chosen one. Of the others it tells that as well where the server draws them. Whoever notices that the two do not fit
 * has the status asked for again (`voice-live.ts`).
 *
 * A server that knows of one avatar only says nothing of more, and one that knows of two nothing of a third; then there are never
 * more here.
 */

import type { FaceInfo, FacePair, FacePlace, FaceStatus, FaceTrio } from './voice-face-host.ts'
import { speakerOf } from './voice-face-name.ts'
import type { Speaker } from './voice-face-name.ts'

/** What the last status said. */
export interface Avatars {
  /** What is chosen for two; null while that is not known, and where the server knows of one only. */
  readonly double: FacePair | null
  /** What is chosen for three; null while that is not known, and where the server knows of two at the most. */
  readonly triple: FaceTrio | null
  /** The face in use when it was asked. */
  readonly first: string
  readonly faces: readonly FaceInfo[]
}

/** The two or three that talk, in the order of their places. */
export type Speakers = readonly [first: Speaker, second: Speaker, ...third: Speaker[]]

const NONE: Avatars = { double: null, triple: null, first: '', faces: [] }
let avatars: Avatars = NONE
const listeners = new Set<() => void>()

/**
 * Take over what a status says.
 * @param status - the status.
 */
export function noteAvatars({ double, triple, selected, faces }: FaceStatus): void {
  const next: Avatars = { double: double ?? null, triple: triple ?? null, first: selected, faces }
  // While something is under way in the server it is asked every second, and as a rule nothing here has changed.
  if (JSON.stringify(next) === JSON.stringify(avatars)) return
  avatars = next
  for (const listener of [...listeners]) listener()
}

/**
 * What is known of them.
 * @returns the same object until it changes.
 */
export function getAvatars(): Avatars {
  return avatars
}

/**
 * Subscribe to {@link getAvatars}.
 * @param listener - called when it changes.
 * @returns the unsubscribe.
 */
export function subscribeAvatars(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * How many avatars are chosen to talk, also while a place is empty.
 * @param of - what is known.
 * @returns how many.
 */
export function talkersOf({ double, triple }: Pick<Avatars, 'double' | 'triple'>): FacePlace {
  if (triple?.on === true) return 3
  return double?.on === true ? 2 : 1
}

/**
 * Who is chosen for the places behind the first that are in use.
 * @param of - what is known.
 * @returns their ids, in the order of the places; '' for an empty one.
 */
export function chosenBeside(of: Pick<Avatars, 'double' | 'triple'>): readonly string[] {
  return [of.double?.second ?? '', of.triple?.third ?? ''].slice(0, talkersOf(of) - 1)
}

/**
 * Who an avatar is.
 * @param id - its id, as an event of the talk has it.
 * @param of - what is known.
 * @returns undefined for one that is not known here, or that has no name.
 */
export function speakerWith(id: string, { faces }: Avatars = avatars): Speaker | undefined {
  return speakerOf(faces.find(face => face.id === id) ?? null)
}

/**
 * The two or three that talk. An empty place is passed over.
 * @param first - the face in use, as the page's face has it.
 * @param of - what is known.
 * @returns null while one talks: because that is chosen, because the other places are empty, or because not all are known.
 */
export function speakersOf(first: FaceInfo | null, of: Avatars = avatars): Speakers | null {
  if (first === null) return null
  const ids = [first.id, ...chosenBeside(of).filter(id => id !== '')]
  // For a moment the face that the stream names can be one that the status still has in another place.
  if (new Set(ids).size < ids.length) return null
  const [one, two, ...rest] = [speakerOf(first), ...ids.slice(1).map(id => speakerWith(id, of))]
  const others = rest.filter(speaker => speaker !== undefined)
  return one === undefined || two === undefined || others.length < rest.length ? null : [one, two, ...others]
}

/**
 * Whether an avatar has a place, as far as is known.
 * @param place - the place.
 * @param id - the avatar.
 * @param first - the face in use, as the page's face has it.
 * @returns false also while one talks.
 */
export function isInPlace(place: FacePlace, id: string, first: FaceInfo | null): boolean {
  const beside = chosenBeside(avatars)
  return beside.length > 0 && (place === 1 ? first?.id : beside[place - 2]) === id
}
