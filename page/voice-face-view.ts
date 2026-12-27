/**
 * Which of several faces is the large one: the one that fills the screen in full screen, or has the large picture of the chat
 * on the PC, while the others are small beside it.
 *
 * The view goes with the talk, but not with every word of it: it goes over to whoever has something to say ({@link turnsView}),
 * and stays as it is through a short remark, and for a while after it has changed. The queue of the voice tells the line that is
 * being said, or that comes next, as often as it knows more of it (`voice-live-output.ts`), so the view changes in the silence
 * between two voices, or in the middle of a line that has turned out to be a long one.
 *
 * A press on the small one brings it to the large place at once ({@link LargeFace.press}). That changes the view and nothing of
 * the talk. The line that is being said goes on without a change back, and with the next one the view follows the talk again.
 *
 * It is kept through every other view as well, so that full screen opens on whoever has it.
 *
 * Each small one has a place of its own. Whoever becomes large leaves it to the one who was, and every other one stays where it is
 * ({@link LargeView.beside}), so no more than two faces ever move.
 *
 * In full screen the small one has the lower right corner, where hardly any face has its mouth. One that is seen almost from the
 * side, and looks to the right, has it there, and over that one the small one goes into the upper corner. What the server knows
 * of a face to move it live says so ({@link noteMouth}). That comes after the face itself, on a slow line long after, so which ones
 * they are is kept in the browser, guarded and read as in `voice-face-moving.ts`. So is where the middle of a face is
 * ({@link noteMiddle}), for the place in which the PC shows no more than a strip of it.
 */

import { pageStorage } from './shell.tsx'
import type { Side } from './voice-face-eyes.ts'
import type { FaceEyes } from './voice-face-life.ts'

/** How many seconds a line has at least when it is no remark. */
const REMARK_S = 4
/** For how many seconds the view stays after it has gone over by itself. */
const KEEP_S = 4
/** How long two take to change places, in ms. The sheet has the steps of it (`VoiceFace.module.css`). */
export const SWAP_MS = 680

/** What there is to know when somebody talks. */
export interface ViewFacts {
  /** The one who talks. */
  readonly talker: string
  /** The one who is large. */
  readonly large: string
  /** How long the whole line takes, as far as it is there. */
  readonly seconds: number
  /** Who said the line before it; undefined when that was the user. */
  readonly before: string | undefined
  /** How long ago the view went over the last time, in seconds. */
  readonly sinceSwap: number
}

/**
 * Whether the view goes over to the one who talks.
 * @param facts - what there is to know.
 * @returns false for a remark, but not for the second line in a row: whoever says that has the word.
 */
export const turnsView = ({ talker, large, seconds, before, sinceSwap }: ViewFacts): boolean =>
  talker !== large && sinceSwap >= KEEP_S && (seconds >= REMARK_S || before === talker)

/** A line of one of several avatars. */
export interface SpokenLine {
  readonly turn: number
  /** Whose it is, by its id. */
  readonly avatar: string
  /** How long it takes in all, as far as it is there. */
  readonly seconds: number
  /** Whether any of it has been heard yet. */
  readonly sounds: boolean
}

/** Who is large. */
export interface LargeView {
  /** Its id; undefined while there are not two at least. */
  readonly large: string | undefined
  /** The ids of the others, each in the place that it keeps until it is large itself. */
  readonly beside: readonly string[]
  /** How often two have changed places. It stays when another one is large because the faces are others. */
  readonly changes: number
  /** Which place beside the large one the last of these changes was about: the large one comes from there, and who was large is there. */
  readonly from: number
}

export interface LargeFace {
  /**
   * How the view stands.
   * @returns the same object until it changes, and another one from then on.
   */
  readonly view: () => LargeView
  /**
   * Subscribe to {@link view}.
   * @param listener - called when it changes.
   * @returns the unsubscribe.
   */
  readonly subscribe: (listener: () => void) => () => void
  /**
   * Say which faces there are.
   * @param faces - their ids in the order of their places; null while there are not two at least. When the one who was large is
   *   gone, the first is.
   */
  seats(faces: readonly string[] | null): void
  /**
   * Take in what is being said, or comes next, whenever more of it is known.
   * @param line - the line; null while nobody talks or is about to.
   */
  follow(line: SpokenLine | null): void
  /** What has been said until now does not count any more: the user has spoken, or another talk begins. */
  over(): void
  /**
   * The user wants a small one to be the large one.
   * @param id - whom.
   */
  press(id: string): void
}

/**
 * Who is in which place beside the large one.
 * @param before - who was, of whom some may be gone.
 * @param faces - all there are now, in the order of their places in the settings.
 * @param large - the large one of them.
 * @returns the others: each where it was, and a new one where one has gone.
 */
export function besideOf(before: readonly string[], faces: readonly string[], large: string): readonly string[] {
  const others = faces.filter(id => id !== large)
  const fresh = others.filter(id => !before.includes(id))
  const placed = before.map(id => others.includes(id) ? id : fresh.shift()).filter(id => id !== undefined)
  return [...placed, ...fresh]
}

/**
 * Begin to follow a talk.
 * @param now - the time in ms.
 * @returns the view, without any faces.
 */
export function createLargeFace(now: () => number): LargeFace {
  let faces: readonly string[] = []
  let view: LargeView = { large: undefined, beside: [], changes: 0, from: 0 }
  /** When the view went over by itself. It has never done so, or a press has taken its place, while this is as long ago as can be. */
  let swappedAt = -Infinity
  /** Who said the line before {@link line}. */
  let before: string | undefined
  /** The line that was followed last, and whether it has been heard. */
  let line: { readonly turn: number; readonly avatar: string; heard: boolean } | undefined
  /** Whether a small one was pressed during that line. */
  let isPressed = false
  const listeners = new Set<() => void>()

  const set = (next: LargeView): void => {
    if (next.large === view.large && next.beside.join() === view.beside.join()) return
    view = next
    for (const listener of [...listeners]) listener()
  }
  /** Have a small one and the large one change places. */
  const change = (id: string): void => {
    const { large, beside, changes } = view
    if (large === undefined || id === large) return
    set({ large: id, beside: beside.map(one => one === id ? large : one), changes: changes + 1, from: beside.indexOf(id) })
  }

  return {
    view: () => view,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    seats(all: readonly string[] | null): void {
      faces = all ?? []
      const isThere = view.large !== undefined && faces.includes(view.large)
      if (!isThere) swappedAt = -Infinity
      const large = isThere ? view.large : faces[0]
      const beside = large === undefined ? [] : besideOf(view.beside, faces, large)
      set({ ...view, large, beside, from: Math.min(view.from, Math.max(0, beside.length - 1)) })
    },
    follow(said: SpokenLine | null): void {
      if (said === null) return
      const { turn, avatar, seconds, sounds } = said
      if (line?.turn !== turn) {
        // One that was dropped before anybody heard it is nothing that was said.
        if (line?.heard === true) before = line.avatar
        line = { turn, avatar, heard: false }
        isPressed = false
      }
      line.heard ||= sounds
      const { large } = view
      if (large === undefined || isPressed || !faces.includes(avatar)) return
      if (!turnsView({ talker: avatar, large, seconds, before, sinceSwap: (now() - swappedAt) / 1000 })) return
      swappedAt = now()
      change(avatar)
    },
    over(): void {
      before = undefined
      line = undefined
      isPressed = false
    },
    press(id: string): void {
      if (!faces.includes(id)) return
      isPressed = line !== undefined
      swappedAt = -Infinity
      change(id)
    },
  }
}

/** Something that is known of the faces and kept in the browser. */
interface Kept<T> {
  readonly get: () => T
  readonly subscribe: (listener: () => void) => () => void
  set(next: T): void
}

/**
 * Keep something in the browser, from one page to the next.
 * @param key - under which key.
 * @param read - reads it from what is stored, which is '' while there is nothing.
 * @param write - the other way round.
 * @returns it: the same object until it is set, and another one from then on.
 */
function kept<T>(key: string, read: (stored: string) => T, write: (value: T) => string): Kept<T> {
  let value: T | undefined
  const listeners = new Set<() => void>()
  return {
    get(): T {
      if (value !== undefined) return value
      let stored = ''
      try {
        stored = pageStorage.getItem(key) ?? ''
      } catch {
        // Blocked site data.
      }
      value = read(stored)
      return value
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next: T): void {
      value = next
      try {
        pageStorage.setItem(key, write(next))
      } catch {
        // Blocked or full storage: it holds for this page load only.
      }
      for (const listener of [...listeners]) listener()
    },
  }
}

const words = (stored: string): readonly string[] => stored.split(' ').filter(word => word !== '')

const mouthsAtRight = kept<ReadonlySet<string>>('voice.face-mouths-at-right', stored => new Set(words(stored)), ids => [...ids].join(' '))

/**
 * Which faces have their mouth in the lower right corner of their picture, as far as it is known.
 * @returns their ids: the same object until one comes or goes, and another one from then on.
 */
export const getMouthsAtRight = (): ReadonlySet<string> => mouthsAtRight.get()

/**
 * Subscribe to {@link getMouthsAtRight}.
 * @param listener - called when it changes.
 * @returns the unsubscribe.
 */
export const subscribeMouthsAtRight = (listener: () => void): () => void => mouthsAtRight.subscribe(listener)

/**
 * Learn how a face looks, and remember it.
 * @param id - whose face.
 * @param hidden - the eye that its nose hides, which is on the side that it looks to (`FaceEyes.hidden`); null for one that shows both.
 */
export function noteMouth(id: string, hidden: Side | null): void {
  const known = mouthsAtRight.get()
  if (known.has(id) === (hidden === 'right')) return
  mouthsAtRight.set(new Set(hidden === 'right' ? [...known, id] : [...known].filter(one => one !== id)))
}

/** By their ids, as parts of the width of their picture; written as `id:0.47`. */
const middles = kept<ReadonlyMap<string, number>>('voice.face-middles', stored => new Map(words(stored).flatMap((word) => {
  const [id = '', middle] = word.split(':')
  const at = Number(middle)
  return at > 0 && at < 1 ? [[id, at] as const] : []
})), all => [...all].map(([id, at]) => `${id}:${at}`).join(' '))

/**
 * Where across its picture the middle of each face is, as far as it is known.
 * @returns the middles by the ids: the same object until one changes, and another one from then on.
 */
export const getMiddles = (): ReadonlyMap<string, number> => middles.get()

/**
 * Subscribe to {@link getMiddles}.
 * @param listener - called when it changes.
 * @returns the unsubscribe.
 */
export const subscribeMiddles = (listener: () => void): () => void => middles.subscribe(listener)

/** Of how many pictures of a clip the middle of a face is taken. */
const LOOKS = 12

/**
 * Learn where the middle of a face is, and remember it. It is that between its eyes, which has the mouth under it, also on a face
 * that is seen from the side.
 * @param id - whose face.
 * @param eyes - what is known of its eyes; null for nothing.
 * @param frames - how many pictures its clip has.
 */
export function noteMiddle(id: string, eyes: FaceEyes | null, frames: number): void {
  if (eyes === null) return
  const seen = Array.from({ length: LOOKS }, (_none, at) => {
    const [one, other] = eyes.at(Math.floor(at * frames / LOOKS))
    return (one.x + other.x) / 2
  })
  // To a hundredth, which is nothing that anybody sees.
  const middle = Math.round(seen.reduce((sum, x) => sum + x, 0) / LOOKS * 100) / 100
  if (middle > 0 && middle < 1 && middles.get().get(id) !== middle) middles.set(new Map([...middles.get(), [id, middle]]))
}

/** The middle of a face that looks to the right, for as long as no more than that is known of it. */
const MIDDLE_AT_RIGHT = 0.75

/**
 * Where the middle of a face is.
 * @param id - whose face.
 * @param known - {@link getMiddles}.
 * @param atRight - {@link getMouthsAtRight}.
 * @returns its place across the picture, between 0 and 1.
 */
export const middleOf = (id: string, known: ReadonlyMap<string, number>, atRight: ReadonlySet<string>): number =>
  known.get(id) ?? (atRight.has(id) ? MIDDLE_AT_RIGHT : 0.5)

/** The view of this page. */
export const largeFace: LargeFace = createLargeFace(() => performance.now())
