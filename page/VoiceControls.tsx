/**
 * Controls of the voice preferences, for the voice settings (`VoiceConfig.tsx`).
 * Each is one row, bound to the one record in `voice-settings.ts`; whoever draws
 * it says what a row looks like through {@link ControlSkin}.
 */

import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { pageStorage } from './shell.tsx'
import { loadVoiceSettings, saveVoiceSettings, subscribeVoiceSettings } from './voice-settings.ts'
import type { PausePreset, VoiceSettings } from './voice-settings.ts'

/** The class names that the parts of a row are given. */
export interface ControlSkin {
  row: string | undefined
  label: string | undefined
  select: string | undefined
  slider: string | undefined
  /** The number beside a slider. */
  reading: string | undefined
  /** A checkbox and its words. */
  toggle: string | undefined
}

/** The record as it stands, and the one way to move it. */
export interface VoiceRecord {
  settings: VoiceSettings
  /** Merge a change into the record. */
  update: (patch: Partial<VoiceSettings>) => void
}

/** What every control here is given. */
interface ControlProps extends VoiceRecord {
  skin: ControlSkin
}

/** The three pause windows, in the order they are offered. */
export const PAUSE_OPTIONS: readonly { readonly id: PausePreset; readonly label: string }[] = [
  { id: 'snappy', label: 'Snappy (0.6 s)' },
  { id: 'normal', label: 'Normal (1.2 s)' },
  { id: 'patient', label: 'Patient (2 s)' },
]

/**
 * The voice record and the one way to move it. Every control edits the same
 * key, so none may hold its own copy: a write goes to storage and comes back to
 * every other subscriber (another place with voice settings, a running voice
 * session) through the settings module's same-tab notify.
 * @returns the current record and a writer that merges one patch into it.
 */
export function useVoiceRecord(): VoiceRecord {
  const [settings, setSettings] = useState<VoiceSettings>(() => loadVoiceSettings(pageStorage))
  useEffect(() => subscribeVoiceSettings(setSettings), [])
  return {
    settings,
    update: (patch) => {
      const next = { ...settings, ...patch }
      setSettings(next)
      saveVoiceSettings(pageStorage, next)
    },
  }
}

/** One entry of a select. */
export interface PickOption {
  readonly value: string
  readonly text: string
  /** Shown, but not to be chosen. */
  readonly disabled?: boolean
}

/**
 * The host's local voices as a select offers them.
 * @param voices - those the host has; none while they are not known.
 * @param chosen - the saved one, which stays in the list when the host does not name it; '' for none.
 * @returns the entries in the host's order.
 */
export function localVoiceOptions(voices: readonly string[], chosen: string): PickOption[] {
  const known = voices.map(voice => ({ value: voice, text: voice }))
  if (chosen === '' || voices.includes(chosen)) return known
  return [...known, { value: chosen, text: voices.length === 0 ? chosen : `${chosen} (not available)` }]
}

/** A 0..1 level as the slider's whole percent. */
function percent(level: number): number {
  return Math.round(level * 100)
}

/** Chrome's stand-ins for whatever Windows has selected; the picker's own Default row is the same choice. */
const PSEUDO_DEVICES: ReadonlySet<string> = new Set(['', 'default', 'communications'])

/**
 * The microphone the live voice session uses. The names appear once the page has
 * been allowed to use a microphone.
 * @param props - the record and the skin.
 * @returns the row.
 */
export function MicrophonePicker({ settings, update, skin }: ControlProps): ReactElement {
  const [microphones, setMicrophones] = useState<readonly MediaDeviceInfo[]>([])
  const chosen = settings.micDeviceId ?? ''

  useEffect(() => {
    // Absent outside a secure context; the picker then offers the default alone.
    const devices = (navigator as { mediaDevices?: MediaDevices }).mediaDevices
    if (devices === undefined) return
    let live = true
    const refresh = (): void => {
      void devices.enumerateDevices().then((all) => {
        if (live) setMicrophones(all.filter(one => one.kind === 'audioinput' && !PSEUDO_DEVICES.has(one.deviceId)))
      }).catch(() => undefined)
    }
    refresh()
    devices.addEventListener('devicechange', refresh)
    return () => {
      live = false
      devices.removeEventListener('devicechange', refresh)
    }
  }, [])

  return (
    <label className={skin.row}>
      <span className={skin.label}>Microphone</span>
      {/* An empty id is stored as written and loads as unset. */}
      <select className={skin.select} value={chosen} onChange={(event) => { update({ micDeviceId: event.target.value }) }}>
        <option value="">Browser default</option>
        {microphones.map((one, index) => (
          <option key={one.deviceId} value={one.deviceId}>
            {one.label === '' ? `Microphone ${index + 1}` : one.label}
          </option>
        ))}
        {chosen !== '' && !microphones.some(one => one.deviceId === chosen)
          && <option value={chosen}>Saved microphone (not connected)</option>}
      </select>
    </label>
  )
}

/**
 * How loud the agent speaks, on both engines.
 * @param props - the record and the skin.
 * @returns the row.
 */
export function VolumeSlider({ settings, update, skin }: ControlProps): ReactElement {
  return (
    <label className={skin.row}>
      <span className={skin.label}>Agent volume</span>
      <input
        className={skin.slider}
        type="range"
        min={0}
        max={100}
        value={percent(settings.volume)}
        onChange={(event) => { update({ volume: Number(event.target.value) / 100 }) }}
      />
      <span className={skin.reading}>{percent(settings.volume)}%</span>
    </label>
  )
}

/**
 * Whether the music in other apps is lowered while the agent speaks, and to what.
 * @param props - the record and the skin.
 * @returns the two rows.
 */
export function DuckControls({ settings, update, skin }: ControlProps): ReactElement {
  const { duck } = settings
  return (
    <>
      <label className={skin.toggle}>
        <input
          type="checkbox"
          checked={duck.enabled}
          onChange={(event) => { update({ duck: { ...duck, enabled: event.currentTarget.checked } }) }}
        />
        <span>Duck other apps while the agent speaks</span>
      </label>
      <label className={skin.row}>
        <span className={skin.label}>Background level</span>
        <input
          className={skin.slider}
          type="range"
          min={0}
          max={100}
          disabled={!duck.enabled}
          value={percent(duck.level)}
          onChange={(event) => { update({ duck: { ...duck, level: Number(event.target.value) / 100 } }) }}
        />
        <span className={skin.reading}>{percent(duck.level)}%</span>
      </label>
    </>
  )
}
