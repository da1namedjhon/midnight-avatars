/**
 * Who turns what the user says into text: Whisper on this PC, the browser, or nobody, for a user who only types.
 *
 * The server keeps that choice, because it runs Whisper or ends it, and every page goes by it. What this browser goes by is `stt` in
 * `voice-settings.ts`, which a running talk follows and which its other tabs hear of at once. It is brought in line here when the
 * choice is made, when a talk begins, and when it was made in another browser, which is noticed by asking ({@link watchListening}).
 *
 * The browser's recognizer sends the user's voice to its maker. So it is never taken because Whisper is not there: only the user
 * chooses it. The one thing that is left as it is found is a browser that uses it already while no Whisper is installed.
 */

import { useEffect, useSyncExternalStore } from 'react'
import { appFetch } from './app-requests.ts'
import { saveAppSettings } from './app-settings.ts'
import type { AppSettings } from './app-settings.ts'
import { pageStorage } from './shell.tsx'
import { loadVoiceSettings, saveVoiceSettings } from './voice-settings.ts'
import type { SpeechToText } from './voice-settings.ts'

export type Listener = NonNullable<AppSettings['listening']>

/** How it stands, as far as the server has said. */
export interface Listening {
  /** Whom the user has chosen; undefined while that is not known. */
  readonly listener?: Listener | undefined
  readonly whisper?: 'missing' | 'off' | 'starting' | 'running' | 'failed' | undefined
  /** Where Whisper computes, now or when it is started; undefined also for one that is not the app's own. */
  readonly whisperOn?: 'card' | 'processor' | undefined
}

const LOOK_MS = 5_000
/** The same while Whisper starts. */
const LOOK_SOON_MS = 1_000

const STT: Readonly<Record<Listener, SpeechToText>> = { whisper: 'local', browser: 'browser', none: 'none' }
const LISTENER: Readonly<Record<SpeechToText, Listener>> = { local: 'whisper', browser: 'browser', none: 'none' }

/** @returns who listens, by what this browser goes by. */
export const listenerOf = (stt: SpeechToText): Listener => LISTENER[stt]

let known: Listening = {}
const listeners = new Set<() => void>()
/** The question that is on its way, and whether another has to follow it, because something was changed since. */
let asking: Promise<void> | null = null
let isStale = false
/** The choices are sent one after the other, so that the last one stays. */
let line: Promise<unknown> = Promise.resolve()

/** @returns what is known, unchanged in identity until something moves. */
export const getListening = (): Listening => known

/**
 * @param listener - called after every change.
 * @returns the unsubscribe.
 */
export function subscribeListening(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** How many want to know how it stands, and when the server is asked next for them. */
let watchers = 0
let timer = 0

/** Ask again after a while, as long as somebody wants to know. */
function lookLater(): void {
  window.clearTimeout(timer)
  if (watchers > 0) timer = window.setTimeout(() => { void lookWhoListens() }, known.whisper === 'starting' ? LOOK_SOON_MS : LOOK_MS)
}

/** Have this browser hear with what was chosen. */
function goBy(listener: Listener): void {
  const settings = loadVoiceSettings(pageStorage)
  if (settings.stt !== STT[listener]) saveVoiceSettings(pageStorage, { ...settings, stt: STT[listener] })
}

function take(now: Listening): void {
  const before = known
  if (now.listener === before.listener && now.whisper === before.whisper && now.whisperOn === before.whisperOn) return
  known = now
  const { listener, whisper } = now
  const isMissing = whisper === 'missing'
  const isNew = listener !== before.listener || isMissing !== (before.whisper === 'missing')
  if (listener !== undefined && isNew && !(listener === 'whisper' && isMissing && loadVoiceSettings(pageStorage).stt === 'browser')) goBy(listener)
  for (const one of [...listeners]) one()
}

/**
 * Ask the server how it stands. What is known stays when it does not answer.
 * @returns when that is done.
 */
export function lookWhoListens(): Promise<void> {
  if (asking !== null) {
    isStale = true
    return asking
  }
  const ask = async (): Promise<void> => {
    do {
      isStale = false
      try {
        const answer = await appFetch('/app/status')
        if (!answer.ok) continue
        const { listening, whisper, whisperOn } = await answer.json() as { listening?: Listener } & Omit<Listening, 'listener'>
        // Something was changed since this was asked, so it may be old.
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- it is set while the answer is waited for.
        if (!isStale) take({ listener: listening, whisper, whisperOn })
      } catch {
        // The next look asks again.
      }
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- as above.
    } while (isStale)
  }
  asking = ask().finally(() => {
    asking = null
    lookLater()
  })
  return asking
}

/**
 * Choose who listens. It holds for every page of the app, and is kept.
 * @param listener - whom.
 * @returns the settings of the app from now on.
 * @throws Error with a sentence for the user when that could not be kept; then nothing is changed.
 */
export function chooseListener(listener: Listener): Promise<AppSettings> {
  const chosen = line.then(async () => {
    const settings = await saveAppSettings({ listening: listener })
    goBy(settings.listening ?? listener)
    await lookWhoListens()
    return settings
  })
  line = chosen.catch(() => undefined)
  return chosen
}

/**
 * Keep asking, also while nobody sees the page: a microphone may be open there.
 * @returns stops it.
 */
export function watchListening(): () => void {
  watchers += 1
  if (watchers === 1) lookLater()
  let isWatching = true
  return () => {
    if (!isWatching) return
    isWatching = false
    watchers -= 1
    if (watchers === 0) window.clearTimeout(timer)
  }
}

/**
 * How it stands, for as long as somebody looks at it.
 * @returns it.
 */
export function useListening(): Listening {
  useEffect(() => {
    void lookWhoListens()
    return watchListening()
  }, [])
  return useSyncExternalStore(subscribeListening, getListening)
}
