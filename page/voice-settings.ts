/**
 * The voice preferences that this browser keeps: which engine drives each side,
 * which voice each engine speaks with, how long a pause has to run before what was
 * heard is treated as finished, and whether voice starts by itself. The voice session
 * itself is not kept here: it is the server's, and a page that goes away leaves word of
 * it in `voice-live-marker.ts`. Storage arrives as an argument rather than through
 * `window`, so that a test needs no browser; every access is guarded because reading
 * `localStorage` at all throws where site data is blocked.
 *
 * The voice settings edit this record and a running voice session follows it, so a write
 * has to reach the others in the same tab. The `storage` event does not: it fires in every
 * OTHER tab and never in the one that wrote. Hence {@link subscribeVoiceSettings}, which
 * {@link saveVoiceSettings} notifies after the write. Another tab of the browser is the
 * other way round, and its writes are passed on to the same subscribers: the record is
 * always written whole, so a tab that had not heard of a change made elsewhere would undo
 * it with its own next one.
 *
 * On the user's phone two things are not a choice, whatever is stored: it hears and
 * speaks through the PC, never through Safari's own engines, and it leaves the music on
 * the PC alone, where its sound does not come out ({@link loadVoiceSettings}).
 *
 * Light mode is the other way round: it is the phone's alone, for a slow mobile
 * connection, and takes nothing away on the PC whatever is stored there. What does less
 * because of it asks {@link isLightMode} each time, so a change counts at once. How many
 * pictures of the lips are drawn is the PC's alone, because the PC draws them.
 */

import { isRemotePage } from './remote-page.ts'

export type VoiceEngine = 'browser' | 'local'

/** What turns speech into text: an engine, or none for a user who only types. The app's server has the last word on it (`who-listens.ts`). */
export type SpeechToText = VoiceEngine | 'none'

export type PausePreset = 'snappy' | 'normal' | 'patient'

/**
 * How long silence has to run before an utterance counts as finished. The longer
 * ones are for a user who thinks mid-sentence.
 */
export const PAUSE_MS: Readonly<Record<PausePreset, number>> = {
  snappy: 600,
  normal: 1200,
  patient: 2000,
}

/**
 * How many pictures of the lips are drawn: as many as the PC keeps up with, all of them whatever that does, or every
 * second one at most.
 */
export type LipPictures = 'auto' | 'all' | 'fewer'

/** Hard cap on one utterance: 90 s of WAV at 16 kHz are 2.9 MB, inside the server's upload limit. */
export const MAX_UTTERANCE_MS = 90_000

/**
 * How far the music playing in OTHER Windows apps drops while the voice
 * speaks. `except` names the processes a duck must never touch, matched
 * case-insensitively on the executable name by the server: the voice itself
 * leaves through the browser the page is open in, so ducking that would duck
 * the voice. The browser actually in use is unioned in by
 * `voice-duck.ts` whether or not it is listed here.
 */
export interface VoiceDuck {
  enabled: boolean
  /** 0..1, the level the other apps are held at while the voice speaks. */
  level: number
  /** Lowercased executable names, e.g. `msedge.exe`; empty means duck everything. */
  except: string[]
}

export interface VoiceSettings {
  stt: SpeechToText
  tts: VoiceEngine
  /** `SpeechSynthesisVoice.name`; unset means "whichever the picker ranks first". */
  browserVoice?: string
  /** Kokoro voice id; unset means the host's own default. */
  localVoice?: string
  /**
   * `MediaDeviceInfo.deviceId` of the microphone the live voice session opens;
   * unset means the browser's default.
   */
  micDeviceId?: string
  pause: PausePreset
  /** Whether the live voice session starts by itself when the page is loaded. */
  startWithPage: boolean
  /** Whether the phone spares its connection: a simpler face, smaller sound, less sent, and a recording that was lost goes again. */
  lightMode: boolean
  /** Unset until the user has chosen, in the setup or in the voice settings; {@link lipPicturesOf} says what holds. */
  lipPictures?: LipPictures
  /** 0..1, applied to both engines: the WAV player's gain and `utterance.volume`. */
  volume: number
  duck: VoiceDuck
}

/** The `Storage` members the page uses, so a test can pass a plain object. */
export interface VoiceSettingsStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const SETTINGS_KEY = 'voice.settings'

/** The browser recognizer: listening on this PC needs whisper-server, which is not always there. */
const DEFAULT_STT = 'browser' satisfies VoiceEngine
/** Kokoro on this PC, speaking the server's default voice until `localVoice` names another. */
const DEFAULT_TTS: VoiceEngine = 'local'
/** The shortest window, because the pause is paid on every single utterance. */
const DEFAULT_PAUSE: PausePreset = 'snappy'
/** On, because the page is opened to talk; the microphone's own permission is still the browser's to ask for. */
const DEFAULT_START_WITH_PAGE = true
/** Off, because it costs quality, and only the user knows when the line is worth that. */
const DEFAULT_LIGHT_MODE = false
/** The PC knows best what it keeps up with. */
const DEFAULT_LIP_PICTURES: LipPictures = 'auto'
const DEFAULT_VOLUME = 0.85
const DEFAULT_DUCK_LEVEL = 0.15
/**
 * The voice itself leaves through the browser this page is open in, so that browser is
 * the one process a duck must skip. These are the usual two; `voice-duck.ts` adds
 * whichever browser is ACTUALLY running on top of this.
 */
const DEFAULT_DUCK_EXCEPT: readonly string[] = ['msedge.exe', 'chrome.exe']

/** What an empty storage loads as, and the fallback for every field that fails to coerce. */
export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = {
  stt: DEFAULT_STT,
  tts: DEFAULT_TTS,
  pause: DEFAULT_PAUSE,
  startWithPage: DEFAULT_START_WITH_PAGE,
  lightMode: DEFAULT_LIGHT_MODE,
  volume: DEFAULT_VOLUME,
  duck: { enabled: true, level: DEFAULT_DUCK_LEVEL, except: [...DEFAULT_DUCK_EXCEPT] },
}

/** Who is told of every write; see the header. */
const listeners = new Set<(next: VoiceSettings) => void>()

/** Hand the record on to every subscriber. */
function tell(settings: VoiceSettings): void {
  for (const listener of [...listeners]) listener(settings)
}

/** Another tab has written to the storage that both have; the key is null when it has emptied it. */
function onOtherTab({ key }: StorageEvent): void {
  if (key === null || key === SETTINGS_KEY) tell(loadVoiceSettings(window.localStorage))
}

/**
 * Read one key, treating a storage that refuses to answer as an empty one.
 * @param storage - the browser store, or a stub.
 * @param key - the key to read.
 * @returns the stored string, or null when absent or unreadable.
 */
function readKey(storage: VoiceSettingsStorage, key: string): string | null {
  try {
    return storage.getItem(key)
  } catch {
    // Blocked site data: the preferences then live for this page load only.
    return null
  }
}

/**
 * The stored JSON as an object, whatever it turns out to be.
 * @param raw - the stored string, or null when nothing is stored.
 * @returns the parsed record, or an empty one for absent, corrupt, or non-object JSON.
 */
function parseRecord(raw: string | null): Record<string, unknown> {
  if (raw === null) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/**
 * One engine field, defaulting anything unrecognized.
 * @param value - the stored field.
 * @param fallback - that side's default engine.
 * @returns the engine to use.
 */
function engine(value: unknown, fallback: VoiceEngine): VoiceEngine {
  return value === 'local' || value === 'browser' ? value : fallback
}

/** The same for the side that hears, where the phone has the PC's engine or none. */
function hearing(value: unknown, isPhone: boolean): SpeechToText {
  if (value === 'none') return value
  return isPhone ? 'local' : engine(value, DEFAULT_STT)
}

/**
 * One optional name or id: a voice or a microphone.
 * @param value - the stored field.
 * @returns the name, or undefined when it is absent or not a string.
 */
function optionalName(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * The pause preset, defaulting anything unrecognized back to {@link DEFAULT_PAUSE}.
 * @param value - the stored field.
 * @returns the preset to use.
 */
function pausePreset(value: unknown): PausePreset {
  return value === 'normal' || value === 'patient' ? value : DEFAULT_PAUSE
}

/** The pictures of the lips as they were chosen: undefined when they never were, and on the phone, which has no choice of them. */
function lipPictures(value: unknown, isPhone: boolean): LipPictures | undefined {
  return !isPhone && (value === 'auto' || value === 'all' || value === 'fewer') ? value : undefined
}

/**
 * How many pictures of the lips are drawn with these settings, chosen or not.
 * @param settings - the record.
 * @returns it.
 */
export function lipPicturesOf({ lipPictures: chosen = DEFAULT_LIP_PICTURES }: Pick<VoiceSettings, 'lipPictures'>): LipPictures {
  return chosen
}

/**
 * One toggle. Anything that is not a boolean — an absent field, a hand-edited
 * string — takes the default rather than being read for truthiness.
 * @param value - the stored field.
 * @param fallback - that toggle's default.
 * @returns its position.
 */
function toggle(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * One 0..1 level. Anything that is not a real number in range — a
 * hand-edited 150, a NaN, a string — falls back rather than clamping: an
 * out-of-range value says the record was not written by this module, and its
 * intent is not worth guessing at.
 * @param value - the stored field.
 * @param fallback - the level to use instead.
 * @returns the level.
 */
function level(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return value >= 0 && value <= 1 ? value : fallback
}

/**
 * The excluded process names. A stored list is kept as written apart from
 * being trimmed, lowercased and stripped of empties — an EMPTY list is a
 * legitimate choice (duck everything), so only a non-list falls back to the
 * default.
 * @param value - the stored field.
 * @returns the names to skip.
 */
function exceptNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_DUCK_EXCEPT]
  return (value as unknown[])
    .filter((entry): entry is string => typeof entry === 'string')
    .map(entry => entry.trim().toLowerCase())
    .filter(entry => entry !== '')
}

/**
 * The ducking preferences, field by field.
 * @param value - the stored record's `duck` field.
 * @returns a complete duck record.
 */
function duckSettings(value: unknown): VoiceDuck {
  const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  return {
    enabled: typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_VOICE_SETTINGS.duck.enabled,
    level: level(record.level, DEFAULT_DUCK_LEVEL),
    except: exceptNames(record.except),
  }
}

/**
 * Load the voice preferences, falling back field by field.
 * @param storage - the browser store, or a stub.
 * @returns a complete settings record; {@link DEFAULT_VOICE_SETTINGS} where
 * nothing usable is stored. On the phone's page both engines are the
 * PC's and nothing is ducked; on every other page Light mode is off.
 */
export function loadVoiceSettings(storage: VoiceSettingsStorage): VoiceSettings {
  const record = parseRecord(readKey(storage, SETTINGS_KEY))
  const browserVoice = optionalName(record.browserVoice)
  const localVoice = optionalName(record.localVoice)
  const micDeviceId = optionalName(record.micDeviceId)
  const phone = isRemotePage()
  const pictures = lipPictures(record.lipPictures, phone)
  const duck = duckSettings(record.duck)
  return {
    stt: hearing(record.stt, phone),
    tts: phone ? 'local' : engine(record.tts, DEFAULT_TTS),
    ...browserVoice === undefined ? {} : { browserVoice },
    ...localVoice === undefined ? {} : { localVoice },
    ...micDeviceId === undefined ? {} : { micDeviceId },
    pause: pausePreset(record.pause),
    startWithPage: toggle(record.startWithPage, DEFAULT_START_WITH_PAGE),
    lightMode: phone && toggle(record.lightMode, DEFAULT_LIGHT_MODE),
    ...pictures === undefined ? {} : { lipPictures: pictures },
    volume: level(record.volume, DEFAULT_VOLUME),
    duck: phone ? { ...duck, enabled: false } : duck,
  }
}

/**
 * Whether Light mode is on, as it is stored now; {@link subscribeVoiceSettings} tells when that changes.
 * @returns false on the PC's page, always.
 */
export function isLightMode(): boolean {
  if (!isRemotePage()) return false
  try {
    return loadVoiceSettings(window.localStorage).lightMode
  } catch {
    // Blocked site data: even reaching for the storage throws then.
    return false
  }
}

/**
 * Subscribe to writes made anywhere in this tab, or in another one of this browser.
 * @param listener - called with the record as it is then.
 * @returns the unsubscribe.
 */
export function subscribeVoiceSettings(listener: (next: VoiceSettings) => void): () => void {
  // The same function again is one listener still. Without a page there are no other tabs.
  const page: Partial<Pick<Window, 'addEventListener' | 'removeEventListener'>> = globalThis
  page.addEventListener?.('storage', onOtherTab)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) page.removeEventListener?.('storage', onOtherTab)
  }
}

/**
 * Persist the voice preferences and tell the rest of this tab, so that a volume
 * that was moved is heard at once. A storage that refuses costs the user the
 * preference on the next page load, nothing more.
 * @param storage - the browser store, or a stub.
 * @param settings - the record to write whole.
 */
export function saveVoiceSettings(storage: VoiceSettingsStorage, settings: VoiceSettings): void {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // Blocked site data again: the choice still applies for this page load.
  }
  // Outside the try: a refused write still moved the preference for this page load.
  tell(settings)
}
