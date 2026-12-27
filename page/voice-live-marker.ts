/**
 * What a page leaves behind when it goes away while its live voice session runs on
 * at the host, so that whatever is loaded in its place takes that session up again.
 *
 * It is written as the page goes and removed as it is read. `sessionStorage` stays
 * with its tab through a reload, but a duplicated tab starts with a copy of it: a
 * copy made while the session runs holds no marker, so the duplicate leaves the
 * session where it is. A marker has no age there, because only the host knows whether the
 * session is still there.
 *
 * The phone keeps it in {@link deviceStorage} instead. iOS ends a web app that is out of
 * view without a word, and the tab's storage goes with it. There it is also written while
 * voice is on, and it is worth nothing after {@link MARKER_LASTS_MS}: a session that was
 * left that long ago is not what the user opens the app for.
 */

import type { LeftOff } from './voice-live-host.ts'

/** A session a page was on when it went away. */
export interface LiveMarker {
  /** The host's id for it, or one it had before; '' when the page went before the host had named it. */
  readonly session: string
  /** Undefined when the page did not know it, which can only be while the session has no name. */
  readonly left: LeftOff | undefined
  /** Whether the microphone was muted. */
  readonly muted: boolean
}

const KEY = 'voice.session'

/** The storage's members this uses; a test passes its own. */
export type MarkerStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/**
 * This tab's storage. Reaching it throws where site data is blocked, which each
 * call below guards against.
 */
export const tabStorage: MarkerStorage = {
  getItem: key => window.sessionStorage.getItem(key),
  setItem: (key, value) => { window.sessionStorage.setItem(key, value) },
  removeItem: (key) => { window.sessionStorage.removeItem(key) },
}

/** How long a marker in {@link deviceStorage} holds. */
export const MARKER_LASTS_MS = 12 * 60 * 60_000
/** A marker that says the same as the one that is kept is written again only after this. */
const FRESH_MS = 60_000

/**
 * A storage whose entries carry the time they were written, and are not there any more
 * once that is {@link MARKER_LASTS_MS} ago.
 * @param kept - where they are kept.
 * @param now - the time of day, which goes on while the page does not.
 * @returns the storage.
 */
export function lastingStorage(kept: MarkerStorage, now: () => number): MarkerStorage {
  /** What is kept, with its age; one that carries no time, or one from the future, is not taken. */
  const read = (key: string): { value: string; age: number } | null => {
    const [, at, value] = /^(\d+) (.*)$/s.exec(kept.getItem(key) ?? '') ?? []
    if (at === undefined || value === undefined) return null
    const age = now() - Number(at)
    return age >= 0 && age < MARKER_LASTS_MS ? { value, age } : null
  }
  return {
    getItem: key => read(key)?.value ?? null,
    setItem: (key, value) => {
      const last = read(key)
      if (last?.value !== value || last.age >= FRESH_MS) kept.setItem(key, `${now()} ${value}`)
    },
    removeItem: (key) => { kept.removeItem(key) },
  }
}

/** This device's storage, which outlives the app; see {@link tabStorage}. */
export const deviceStorage: MarkerStorage = lastingStorage({
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => { window.localStorage.setItem(key, value) },
  removeItem: (key) => { window.localStorage.removeItem(key) },
}, () => Date.now())

/**
 * Leave a marker.
 * @param storage - the tab's storage, or the phone's.
 * @param marker - the session, and where its page left off.
 */
export function writeLiveMarker(storage: MarkerStorage, marker: LiveMarker): void {
  try {
    storage.setItem(KEY, JSON.stringify(marker))
  } catch {
    // No storage: the headset button still finds the session.
  }
}

/**
 * Read a marker's text.
 * @param raw - the stored text.
 * @returns the marker, or null for anything else.
 */
function parseMarker(raw: string): LiveMarker | null {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof decoded !== 'object' || decoded === null) return null
  const { session, left, muted } = decoded as Record<string, unknown>
  if (typeof session !== 'string') return null
  const { seen, untold } = (typeof left === 'object' && left !== null ? left : {}) as Record<string, unknown>
  return {
    session,
    // To the host "nothing yet" would mean that it has to tell everything again.
    left: session === '' && left === undefined
      ? undefined
      : {
        seen: typeof seen === 'number' ? seen : 0,
        untold: Array.isArray(untold) ? (untold as unknown[]).filter(turn => typeof turn === 'number') : [],
      },
    // Without a word on it the microphone stays shut, which the user can see and undo.
    muted: muted !== false,
  }
}

/**
 * Take back a marker that has become untrue.
 * @param storage - the tab's storage, or the phone's.
 */
export function clearLiveMarker(storage: MarkerStorage): void {
  try {
    storage.removeItem(KEY)
  } catch {
    // No storage, so there is none.
  }
}

/**
 * Take the marker the page before has left, which removes it.
 * @param storage - the tab's storage, or the phone's.
 * @returns the marker, or null when there is none.
 */
export function takeLiveMarker(storage: MarkerStorage): LiveMarker | null {
  try {
    const raw = storage.getItem(KEY)
    if (raw === null) return null
    storage.removeItem(KEY)
    return parseMarker(raw)
  } catch {
    return null
  }
}
