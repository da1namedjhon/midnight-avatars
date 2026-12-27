// The voice preferences of this browser: every fallback of the loader, field by field,
// how the volume and the duck are read, that a write is told in the same tab, what another
// tab writes, a storage that is blocked, and Light mode, which only the phone can have on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceSettings, VoiceSettingsStorage } from '../../page/voice-settings.ts'
import {
  DEFAULT_VOICE_SETTINGS, MAX_UTTERANCE_MS, PAUSE_MS, isLightMode, lipPicturesOf, loadVoiceSettings, saveVoiceSettings,
  subscribeVoiceSettings,
} from '../../page/voice-settings.ts'

const SETTINGS_KEY = 'voice.settings'

const DEFAULTS: VoiceSettings = {
  stt: 'browser',
  tts: 'local',
  pause: 'snappy',
  startWithPage: true,
  lightMode: false,
  volume: 0.85,
  duck: { enabled: true, level: 0.15, except: ['msedge.exe', 'chrome.exe'] },
}

function memoryStorage(seed: Record<string, string> = {}): VoiceSettingsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed))
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    removeItem: (key) => { data.delete(key) },
  }
}

function blockedStorage(): VoiceSettingsStorage {
  return {
    getItem: () => { throw new DOMException('site data blocked') },
    setItem: () => { throw new DOMException('site data blocked') },
    removeItem: () => { throw new DOMException('site data blocked') },
  }
}

describe('PAUSE_MS', () => {
  it('holds the three windows the gear offers, all above the streaming-ASR default', () => {
    expect(PAUSE_MS).toEqual({ snappy: 600, normal: 1200, patient: 2000 })
  })
})

describe('MAX_UTTERANCE_MS', () => {
  it('caps one utterance at 90 seconds, well above the most patient pause', () => {
    expect(MAX_UTTERANCE_MS).toBe(90_000)
    expect(MAX_UTTERANCE_MS).toBeGreaterThan(PAUSE_MS.patient)
  })
})

describe('DEFAULT_VOICE_SETTINGS', () => {
  it('is what an empty storage loads as', () => {
    expect(DEFAULT_VOICE_SETTINGS).toEqual(DEFAULTS)
  })
})

describe('loadVoiceSettings falls back field by field', () => {
  it('returns the browser’s listening, the local voice and the snappy pause when nothing is stored', () => {
    expect(loadVoiceSettings(memoryStorage())).toEqual(DEFAULTS)
  })

  it('reads a complete record back', () => {
    const stored: VoiceSettings = {
      stt: 'local',
      tts: 'local',
      browserVoice: 'Microsoft Aria Online (Natural)',
      localVoice: 'af_bella',
      pause: 'patient',
      startWithPage: false,
      lightMode: false,
      lipPictures: 'fewer',
      volume: 0.4,
      duck: { enabled: false, level: 0.3, except: ['spotify.exe'] },
    }
    const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify(stored) })
    expect(loadVoiceSettings(storage)).toEqual(stored)
  })

  it('defaults an unknown engine name back to the default for that side', () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ stt: 'whisper', tts: 7 }) })
    const settings = loadVoiceSettings(storage)
    expect(settings.stt).toBe('browser')
    expect(settings.tts).toBe('local')
  })

  it('keeps a stored browser voice engine', () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ tts: 'browser' }) })
    expect(loadVoiceSettings(storage).tts).toBe('browser')
  })

  it('drops a voice name that is not a non-empty string', () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ browserVoice: '', localVoice: 42 }) })
    const settings = loadVoiceSettings(storage)
    expect(settings).not.toHaveProperty('browserVoice')
    expect(settings).not.toHaveProperty('localVoice')
  })

  // The shortest one, because the pause is paid on every utterance.
  it('defaults an unknown pause preset back to snappy', () => {
    expect(loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ pause: 'instant' }) })).pause)
      .toBe('snappy')
    expect(loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ pause: 3 }) })).pause).toBe('snappy')
  })

  it('reads each pause preset back', () => {
    expect(loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ pause: 'snappy' }) })).pause)
      .toBe('snappy')
    expect(loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ pause: 'normal' }) })).pause)
      .toBe('normal')
    expect(loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ pause: 'patient' }) })).pause)
      .toBe('patient')
  })

  it('falls back to the defaults for corrupt JSON', () => {
    expect(loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: '{not json' }))).toEqual(DEFAULTS)
  })

  it('falls back to the defaults for JSON that is not an object', () => {
    expect(loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: '5' }))).toEqual(DEFAULTS)
    expect(loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: 'null' }))).toEqual(DEFAULTS)
  })

  it('falls back to the defaults when storage refuses to be read', () => {
    expect(loadVoiceSettings(blockedStorage())).toEqual(DEFAULTS)
  })

  it('gives a record without the volume and the duck their defaults', () => {
    const short = { stt: 'local', tts: 'local', pause: 'snappy' }
    const settings = loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify(short) }))
    expect(settings.volume).toBe(0.85)
    expect(settings.duck).toEqual({ enabled: true, level: 0.15, except: ['msedge.exe', 'chrome.exe'] })
    expect(settings.startWithPage).toBe(true)
    expect(settings.stt).toBe('local')
  })
})

describe('starting voice with the page', () => {
  it('is on unless the record turns it off', () => {
    const load = (record: Record<string, unknown>): boolean =>
      loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify(record) })).startWithPage
    expect(loadVoiceSettings(memoryStorage()).startWithPage).toBe(true)
    expect([{ pause: 'normal' }, { startWithPage: true }, { startWithPage: 0 }, { startWithPage: 'no' }].map(load))
      .toEqual([true, true, true, true])
    expect(load({ startWithPage: false })).toBe(false)
  })
})

describe('loadVoiceSettings coerces the volume and the duck', () => {
  /**
   * Load one hand-written record.
   * @param record - the fields to store.
   * @returns the settings the loader made of them.
   */
  const load = (record: Record<string, unknown>): VoiceSettings =>
    loadVoiceSettings(memoryStorage({ [SETTINGS_KEY]: JSON.stringify(record) }))

  it('keeps a volume inside 0..1', () => {
    expect(load({ volume: 0 }).volume).toBe(0)
    expect(load({ volume: 1 }).volume).toBe(1)
    expect(load({ volume: 0.42 }).volume).toBe(0.42)
  })

  it('falls back for a volume out of range, or one that is not a number at all', () => {
    expect(load({ volume: 1.5 }).volume).toBe(0.85)
    expect(load({ volume: -0.2 }).volume).toBe(0.85)
    expect(load({ volume: '0.5' }).volume).toBe(0.85)
    expect(load({ volume: null }).volume).toBe(0.85)
  })

  it('applies the same rule to the duck level', () => {
    expect(load({ duck: { level: 0.05 } }).duck.level).toBe(0.05)
    expect(load({ duck: { level: 12 } }).duck.level).toBe(0.15)
  })

  it('defaults a duck that is not an object, and one field at a time inside it', () => {
    expect(load({ duck: 'off' }).duck).toEqual(DEFAULTS.duck)
    expect(load({ duck: { enabled: false } }).duck)
      .toEqual({ enabled: false, level: 0.15, except: ['msedge.exe', 'chrome.exe'] })
    expect(load({ duck: { enabled: 'no' } }).duck.enabled).toBe(true)
  })

  it('falls back to the default exclusions for anything that is not a list', () => {
    expect(load({ duck: { except: 'msedge.exe' } }).duck.except).toEqual(['msedge.exe', 'chrome.exe'])
    expect(load({ duck: { except: null } }).duck.except).toEqual(['msedge.exe', 'chrome.exe'])
  })

  it('trims, lowercases and drops the empties of a stored list, and keeps an empty one empty', () => {
    expect(load({ duck: { except: [' MsEdge.EXE ', '', 'Spotify.exe', 7] } }).duck.except)
      .toEqual(['msedge.exe', 'spotify.exe'])
    expect(load({ duck: { except: [] } }).duck.except).toEqual([])
  })
})

describe('saveVoiceSettings writes the record whole', () => {
  it('stores the settings as JSON under the shared key', () => {
    const storage = memoryStorage()
    const settings: VoiceSettings = { ...DEFAULTS, tts: 'local', localVoice: 'af_heart', pause: 'snappy' }
    saveVoiceSettings(storage, settings)
    expect(storage.data.get(SETTINGS_KEY)).toBe(JSON.stringify(settings))
    expect(loadVoiceSettings(storage)).toEqual(settings)
  })

  it('ignores a storage that refuses to be written', () => {
    expect(() => { saveVoiceSettings(blockedStorage(), DEFAULTS) }).not.toThrow()
  })
})

describe('subscribeVoiceSettings tells this tab about a write', () => {
  it('hands every subscriber the record that was just written', () => {
    const seen: VoiceSettings[] = []
    const other: VoiceSettings[] = []
    const stopFirst = subscribeVoiceSettings(next => seen.push(next))
    const stopSecond = subscribeVoiceSettings(next => other.push(next))
    const written: VoiceSettings = { ...DEFAULTS, volume: 0.5 }
    saveVoiceSettings(memoryStorage(), written)
    stopFirst()
    stopSecond()
    expect(seen).toEqual([written])
    expect(other).toEqual([written])
  })

  it('stops telling a subscriber that unsubscribed', () => {
    const seen: VoiceSettings[] = []
    const stop = subscribeVoiceSettings(next => seen.push(next))
    saveVoiceSettings(memoryStorage(), DEFAULTS)
    stop()
    saveVoiceSettings(memoryStorage(), DEFAULTS)
    expect(seen).toHaveLength(1)
  })

  it('notifies even when the storage refused the write, because the choice still applies', () => {
    const seen: VoiceSettings[] = []
    const stop = subscribeVoiceSettings(next => seen.push(next))
    saveVoiceSettings(blockedStorage(), DEFAULTS)
    stop()
    expect(seen).toEqual([DEFAULTS])
  })

  it('unsubscribes exactly once, however often the unsubscribe is called', () => {
    const seen: VoiceSettings[] = []
    const stop = subscribeVoiceSettings(next => seen.push(next))
    stop()
    stop()
    saveVoiceSettings(memoryStorage(), DEFAULTS)
    expect(seen).toEqual([])
  })
})

describe('what another tab of the browser writes', () => {
  /** The page's own events, and what the tabs share. */
  const events = new EventTarget()
  const storage = memoryStorage()
  /** The other tab writes, and this one is told as a browser does it. */
  const elsewhere = (key: string | null, settings: VoiceSettings): void => {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    events.dispatchEvent(Object.assign(new Event('storage'), { key }))
  }
  beforeEach(() => {
    storage.data.clear()
    vi.stubGlobal('window', { localStorage: storage })
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events))
    vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events))
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('reaches whoever shows the settings here, so that the next change here does not undo it', () => {
    let shown = loadVoiceSettings(storage)
    const stop = subscribeVoiceSettings((next) => { shown = next })
    elsewhere(SETTINGS_KEY, { ...DEFAULTS, pause: 'patient' })
    // Every surface changes the whole record that it shows.
    saveVoiceSettings(storage, { ...shown, volume: 0.5 })
    stop()
    expect(loadVoiceSettings(storage)).toEqual({ ...DEFAULTS, pause: 'patient', volume: 0.5 })
  })

  it('is told once to each, also when the other tab has emptied the storage, and not for another key', () => {
    const told: string[] = []
    const stops = [subscribeVoiceSettings(({ pause }) => { told.push(`a ${pause}`) }), subscribeVoiceSettings(({ pause }) => { told.push(`b ${pause}`) })]
    elsewhere('something.else', { ...DEFAULTS, pause: 'normal' })
    expect(told).toEqual([])
    elsewhere(null, { ...DEFAULTS, pause: 'patient' })
    expect(told).toEqual(['a patient', 'b patient'])
    for (const stop of stops) stop()
    elsewhere(SETTINGS_KEY, DEFAULTS)
    expect(told).toHaveLength(2)
  })
})

describe('the live session’s microphone', () => {
  it('survives a round trip, and an empty choice loads as the default', () => {
    const storage = memoryStorage()
    saveVoiceSettings(storage, { ...DEFAULTS, micDeviceId: 'desk-mic' })
    expect(loadVoiceSettings(storage).micDeviceId).toBe('desk-mic')
    saveVoiceSettings(storage, { ...DEFAULTS, micDeviceId: '' })
    expect(loadVoiceSettings(storage)).not.toHaveProperty('micDeviceId')
  })
})

describe('how many pictures of the lips are drawn', () => {
  const stored = (value: unknown): VoiceSettingsStorage => memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ lipPictures: value }) })
  afterEach(() => { vi.unstubAllGlobals() })

  it('is up to the PC until something else is chosen, and whenever what is stored is not known', () => {
    expect([undefined, null, 2, true, 'none', 'auto', 'all', 'fewer'].map(value => lipPicturesOf(loadVoiceSettings(stored(value)))))
      .toEqual(['auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'all', 'fewer'])
  })

  it('is no choice on the phone, whatever is stored', () => {
    vi.stubGlobal('location', { hostname: 'pc.example' })
    expect(loadVoiceSettings(stored('all'))).not.toHaveProperty('lipPictures')
    expect(lipPicturesOf(loadVoiceSettings(stored('all')))).toBe('auto')
  })

  // The record is written whole, and a volume that was moved is no choice about the lips.
  it('stays without a choice when something else is written, and tells one that is automatic from none', () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ volume: 0.3 }) })
    saveVoiceSettings(storage, { ...loadVoiceSettings(storage), volume: 0.5 })
    expect(JSON.parse(storage.data.get(SETTINGS_KEY) ?? '')).not.toHaveProperty('lipPictures')
    saveVoiceSettings(storage, { ...loadVoiceSettings(storage), lipPictures: 'auto' })
    expect(loadVoiceSettings(storage).lipPictures).toBe('auto')
  })
})

describe('Light mode', () => {
  /** A page opened under this name, with this in its storage. */
  const page = (hostname: string, storage: VoiceSettingsStorage): void => {
    vi.stubGlobal('location', { hostname })
    vi.stubGlobal('window', { localStorage: storage })
  }
  const stored = (value: unknown): VoiceSettingsStorage => memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ lightMode: value }) })
  const PHONE = 'pc.example'
  afterEach(() => { vi.unstubAllGlobals() })

  it('is off until it is switched on, on the phone', () => {
    for (const value of [undefined, false, 'true', 1, null]) {
      page(PHONE, stored(value))
      expect(isLightMode()).toBe(false)
    }
    page(PHONE, stored(true))
    expect([isLightMode(), loadVoiceSettings(window.localStorage).lightMode]).toEqual([true, true])
  })

  it.each(['localhost', '127.0.0.1', '[::1]'])('is off on the PC, at %s, whatever is stored', (hostname) => {
    page(hostname, stored(true))
    expect([isLightMode(), loadVoiceSettings(window.localStorage).lightMode]).toEqual([false, false])
  })

  it('is read afresh each time, and whoever asks to be told hears of a change', () => {
    const storage = memoryStorage()
    page(PHONE, storage)
    const told: boolean[] = []
    const stop = subscribeVoiceSettings(({ lightMode }) => { told.push(lightMode) })
    for (const lightMode of [true, false]) {
      saveVoiceSettings(storage, { ...DEFAULTS, lightMode })
      expect(isLightMode()).toBe(lightMode)
    }
    stop()
    expect(told).toEqual([true, false])
  })

  it('is off where the page may store nothing, and where there is no page', () => {
    expect(isLightMode()).toBe(false)
    page(PHONE, blockedStorage())
    expect(isLightMode()).toBe(false)
    vi.stubGlobal('window', { get localStorage(): never { throw new DOMException('site data blocked') } })
    expect(isLightMode()).toBe(false)
  })
})
