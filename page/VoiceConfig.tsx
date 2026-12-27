/**
 * The voice settings: a gear, and the dropdown it opens. Everything in it can be
 * changed while a voice session runs, and none of it ends one.
 *
 * It has four groups. What is changed often stands at the top of it and in the open: the volume, the
 * voice, on the phone Light mode, and the avatars (`VoiceFaceSettings.tsx`). After them come the
 * microphone, with the switch for Whisper (`VoiceListening.tsx`), and the models. What is set once is folded away (`VoiceFold.tsx`), and the closed fold says
 * what is chosen in it, or that something in it does not work; long explanations are behind a question
 * mark (`VoiceHelpHint.tsx`).
 *
 * Two kinds of setting stand side by side. How the page hears and speaks is the
 * record in `voice-settings.ts`, which this browser keeps; a running session
 * follows it by itself (`voice-live.ts`). Only who listens is chosen for the whole app (`who-listens.ts`). Which models talk and work, and how hard they think, is the
 * host's, read when the dropdown opens and written one choice at a time, so a
 * control always shows what the host has confirmed (`voice-models-desk.ts`). What an older host does not
 * have is left out. The talking models are with the avatars, and the models here are the rest. Only where there is no avatar all are here.
 *
 * The page places the two parts (`VoicePage.tsx`). The gear stands with the buttons of
 * the talk while there is one, and in the title row otherwise; the dropdown is a child of
 * the stage, which has the height for it. From the talk it opens beside the gear. The full screen view of the face has both
 * parts of its own (`VoiceFaceFull.tsx`), because nothing outside it can be seen there.
 *
 * At its end is the way back to the setup, where the server has one (`setup/SetupPage.tsx`).
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement, ReactNode, RefObject } from 'react'
import { Busy } from './Busy.tsx'
import { GearIcon } from './icons.tsx'
import { DuckControls, localVoiceOptions, MicrophonePicker, PAUSE_OPTIONS, useVoiceRecord, VolumeSlider } from './VoiceControls.tsx'
import type { ControlSkin, PickOption, VoiceRecord } from './VoiceControls.tsx'
import { getLiveVoice, subscribeLiveVoice } from './voice-live.ts'
import { closeFaceFull } from './voice-face-full.ts'
import { talkersOf } from './voice-face-pair.ts'
import { useAvatars } from './voice-face-two.ts'
import { chooseVoiceModel, fetchVoiceModels } from './voice-live-host.ts'
import type { ModelChoice, ModelSetting } from './voice-live-host.ts'
import type { VoiceStatus } from './voice-local.ts'
import { claudeName, CLAUDES_CHOICE, placeModels, useClaudeDesk } from './voice-models-desk.ts'
import type { ClaudeDesk } from './voice-models-desk.ts'
import { isRemotePage } from './remote-page.ts'
import type { SpeechToText, VoiceEngine, VoiceSettings } from './voice-settings.ts'
import { orderBrowserVoices, pickBrowserVoice } from './voice-speak.ts'
import { forgetVoiceStatus, PHONE_NO_HEARING, PHONE_NO_SPEECH, voiceFetch, voiceStatus } from './voice-status.ts'
import { openSetup, useSetupView } from './setup/setup-view.ts'
import { VoiceFaceSettings } from './VoiceFaceSettings.tsx'
import { Fold } from './VoiceFold.tsx'
import { HelpHint } from './VoiceHelpHint.tsx'
import { listenerOptions, useListenerDesk, WhisperSwitch } from './VoiceListening.tsx'
import type { ListenerDesk } from './VoiceListening.tsx'

const TITLE = 'Voice settings'
/** Space between the gear and the dropdown, in CSS pixels. */
const GAP_PX = 6
/** How often the local engines are asked about while the dropdown is open; one that was loading becomes choosable. */
const STATUS_POLL_MS = 5_000
/** What a host that does not answer amounts to. */
const NO_ENGINES: VoiceStatus = { stt: false, tts: false, voices: [], ttsVoice: '' }

const SKIN: ControlSkin = {
  row: 'cc-voice-row',
  label: 'cc-voice-label',
  select: 'cc-term-pick',
  slider: 'cc-voice-slider',
  reading: 'cc-voice-reading',
  toggle: 'cc-voice-toggle',
}

/** The host's settings in the order they are drawn, with the words for an empty value. */
const MODEL_ROWS: readonly { readonly setting: ModelSetting; readonly label: string; readonly unset: string }[] = [
  { setting: 'frontModel', label: 'Talking model', unset: CLAUDES_CHOICE },
  { setting: 'frontEffort', label: 'Talking effort', unset: 'The model’s own' },
  { setting: 'workerModel', label: 'Working model', unset: CLAUDES_CHOICE },
  { setting: 'workerEffort', label: 'Worker effort', unset: 'Automatic' },
]
/** Those that each avatar has for itself, so that they are not here where it is shown with them. */
const OF_TALKING: ReadonlySet<ModelSetting> = new Set(['frontModel', 'frontEffort'])
/** What stands in their place then. */
const MODEL_OF_EACH = 'Each avatar has a talking model of its own, under Avatar.'
const MODEL_OF_ONE = 'The talking model is chosen with the avatar, under Avatar.'

/**
 * The button that opens the dropdown.
 * @param props.open - whether it is open.
 * @param props.onToggle - opens or closes it.
 * @param props.anchor - receives the button, which the dropdown hangs from and gives the focus back to.
 * @returns the button.
 */
export function VoiceConfigGear(
  { open, onToggle, anchor }: { open: boolean; onToggle: () => void; anchor: RefObject<HTMLButtonElement | null> },
): ReactElement {
  return (
    <button
      ref={anchor as RefObject<HTMLButtonElement>}
      type="button"
      className={open ? 'cc-action cc-voice-gear is-on' : 'cc-action cc-voice-gear'}
      title={TITLE}
      aria-label={TITLE}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onToggle}
    >
      <GearIcon />
    </button>
  )
}

/**
 * Which local engines are up, asked for as long as the dropdown is open.
 * @returns the status, or null before the first answer.
 */
function useEngineStatus(): VoiceStatus | null {
  const [status, setStatus] = useState<VoiceStatus | null>(null)
  useEffect(() => {
    let live = true
    const refresh = (): void => {
      // The shared answer may be half a minute old, and a running session checks
      // an engine against it: ask again, so the two agree.
      forgetVoiceStatus()
      void voiceStatus().catch(() => NO_ENGINES).then((next) => { if (live) setStatus(next) })
    }
    refresh()
    const timer = setInterval(refresh, STATUS_POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])
  return status
}

/**
 * The browser's voices, which arrive some time after the page asks.
 * @returns the voices in picker order.
 */
function useBrowserVoices(): readonly SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<readonly SpeechSynthesisVoice[]>([])
  useEffect(() => {
    const synthesis = (window as Partial<Window>).speechSynthesis
    if (synthesis === undefined) return
    const refresh = (): void => { setVoices(orderBrowserVoices(synthesis.getVoices(), navigator.language)) }
    refresh()
    synthesis.addEventListener('voiceschanged', refresh)
    return () => { synthesis.removeEventListener('voiceschanged', refresh) }
  }, [])
  return voices
}

/**
 * One row holding a select.
 * @param props.label - its name.
 * @param props.value - the chosen option's value.
 * @param props.options - the options; a disabled one is shown but cannot be chosen.
 * @param props.onChoose - called with the picked value.
 * @returns the row.
 */
function PickRow({ label, value, options, onChoose }: {
  label: string
  value: string
  options: readonly PickOption[]
  onChoose: (value: string) => void
}): ReactElement {
  return (
    <label className={SKIN.row}>
      <span className={SKIN.label}>{label}</span>
      <select className={SKIN.select} value={value} onChange={(event) => { onChoose(event.target.value) }}>
        {options.map(option => (
          <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.text}</option>
        ))}
      </select>
    </label>
  )
}

/**
 * The choice between the browser's engine and the host's own.
 * @param props.label - the row's name.
 * @param props.engine - the saved engine.
 * @param props.local - what the host's engine is called.
 * @param props.unready - what is wrong with it, or '' when it can be chosen or is not known yet.
 * @param props.ready - whether it can be chosen.
 * @param props.onChoose - called with the picked engine.
 * @returns the row.
 */
function EngineRow({ label, engine, local, unready, ready, onChoose }: {
  label: string
  engine: VoiceEngine
  local: string
  unready: string
  ready: boolean
  onChoose: (engine: VoiceEngine) => void
}): ReactElement {
  return (
    <PickRow
      label={label}
      value={engine}
      options={[
        { value: 'browser', text: 'Browser' },
        { value: 'local', text: unready === '' ? local : `${local} (${unready})`, disabled: !ready },
      ]}
      onChoose={(value) => { onChoose(value === 'local' ? 'local' : 'browser') }}
    />
  )
}

/**
 * The voice of the engine the settings name.
 * @param props.record - the voice record.
 * @param props.status - the host's engines, or null before the first answer.
 * @returns the row.
 */
function VoiceRow({ record, status }: { record: VoiceRecord; status: VoiceStatus | null }): ReactElement {
  const { settings, update } = record
  const browserVoices = useBrowserVoices()
  if (settings.tts === 'browser') {
    return (
      <PickRow
        label="Browser voice"
        value={pickBrowserVoice(browserVoices, settings)?.name ?? ''}
        options={browserVoices.map(voice => ({ value: voice.name, text: `${voice.name} (${voice.lang})` }))}
        onChoose={(browserVoice) => { update({ browserVoice }) }}
      />
    )
  }
  const chosen = settings.localVoice ?? status?.ttsVoice ?? ''
  return (
    <PickRow
      label="Local voice"
      value={chosen}
      options={localVoiceOptions(status?.voices ?? [], chosen)}
      onChoose={(localVoice) => { update({ localVoice }) }}
    />
  )
}

/**
 * One group of the dropdown, named by its heading.
 * @param props.title - the heading.
 * @param props.help - what is to be known about all of it, for behind a question mark; '' or absent for nothing.
 * @param props.children - its rows.
 * @returns the group.
 */
function Group({ title, help = '', children }: { title: string; help?: string; children: ReactNode }): ReactElement {
  const id = useId()
  const head = <h3 className="cc-voice-head" id={id}>{title}</h3>
  return (
    <div className="cc-voice-group" role="group" aria-labelledby={id}>
      {help === '' ? head : <HelpHint about={`the group ${title}`} text={help}>{head}</HelpHint>}
      {children}
    </div>
  )
}

const HEARS: Readonly<Record<SpeechToText, string>> = { local: 'Whisper', browser: 'Browser', none: 'Typing only' }

/**
 * What the closed fold says of the speech engines.
 * @param settings - the voice record.
 * @param status - the host's engines, or null before the first answer.
 * @param isStarting - whether Whisper is starting, which is no fault.
 * @returns the two in use, or which of them does not work.
 */
function enginesNote({ stt, tts }: VoiceSettings, status: VoiceStatus | null, isStarting: boolean): { note: string; tone?: 'wrong' } {
  const [deaf, dumb] = [stt === 'local' && !isStarting && status?.stt === false, tts === 'local' && status?.tts === false]
  if (deaf && dumb) return { note: 'Both not running', tone: 'wrong' }
  if (deaf) return { note: 'Whisper not running', tone: 'wrong' }
  if (dumb) return { note: 'Kokoro not ready', tone: 'wrong' }
  if (stt === 'browser' && tts === 'browser') return { note: 'Browser' }
  return { note: `${HEARS[stt]}, ${tts === 'local' ? 'Kokoro' : 'Browser'}` }
}

/**
 * How the agent is heard: its volume and its voice, and folded away what the PC alone has a choice of.
 * @param props.status - the host's engines, or null before the first answer.
 * @param props.listening - who listens.
 * @returns the group.
 */
function VoiceGroup({ status, listening }: { status: VoiceStatus | null; listening: ListenerDesk }): ReactElement {
  const record = useVoiceRecord()
  const { settings, update } = record
  const { engines, view } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  /** Whisper is waited for in another way, and nobody is at once. */
  const isExchanged = engines?.stt === settings.stt || engines?.stt === 'none' || settings.stt === 'none'
  const waiting = engines !== null && (!isExchanged || engines.tts !== settings.tts)
  /** There voice has one way to hear and to speak, starts with a press, and leaves the PC's music alone. */
  const phone = isRemotePage()
  /** What stands in the way of it there. */
  const missing = status === null ? '' : !status.stt && settings.stt !== 'none' ? PHONE_NO_HEARING : !status.tts ? PHONE_NO_SPEECH : ''
  return (
    <Group title="Voice">
      {/* The chat's own notice may be behind this. */}
      {view.notice !== '' && <div className="cc-voice-notice">{view.notice}</div>}
      {phone && missing !== '' && <div className="cc-voice-notice">{missing}</div>}
      <VolumeSlider {...record} skin={SKIN} />
      <VoiceRow record={record} status={status} />
      {phone && (
        <HelpHint
          about="Light mode"
          text="For slow mobile connections: the face is simpler, the sound is smaller, and failed recordings are sent again."
        >
          <label className={SKIN.toggle}>
            <input
              type="checkbox"
              checked={settings.lightMode}
              onChange={(event) => { update({ lightMode: event.currentTarget.checked }) }}
            />
            <span>Light mode</span>
          </label>
        </HelpHint>
      )}
      {waiting && <div className="cc-voice-hint">The other engine takes over when this turn ends.</div>}
      {!phone && (
        <div className="cc-voice-folds">
          <Fold title="Speech engines" {...enginesNote(settings, status, listening.whisper === 'starting')}>
            <PickRow
              label="Speech to text"
              value={listening.listener}
              options={listenerOptions(listening)}
              onChoose={(value) => {
                const picked = listenerOptions(listening).find(option => option.value === value)
                if (picked !== undefined) listening.choose(picked.value)
              }}
            />
            <EngineRow
              label="Text to speech"
              engine={settings.tts}
              local="Local (Kokoro)"
              unready={status?.tts === false ? 'not ready' : ''}
              ready={status?.tts === true}
              onChoose={(tts) => { update({ tts }) }}
            />
          </Fold>
          <Fold title="Music and other apps" note={settings.duck.enabled ? `Lowered to ${Math.round(settings.duck.level * 100)}%` : 'Left as they are'}>
            <DuckControls {...record} skin={SKIN} />
          </Fold>
          <Fold title="Start of voice" note={settings.startWithPage ? 'By itself' : 'With the button'}>
            <label className={SKIN.toggle}>
              <input
                type="checkbox"
                checked={settings.startWithPage}
                onChange={(event) => { update({ startWithPage: event.currentTarget.checked }) }}
              />
              <span>Start voice when the page opens</span>
            </label>
          </Fold>
        </div>
      )}
    </Group>
  )
}

/**
 * What the page hears the user with, and when it takes them to be done.
 * @param props.listening - who listens.
 * @param props.onSetup - opens the setup; undefined where there is none.
 * @returns the group.
 */
function MicrophoneGroup({ listening, onSetup }: { listening: ListenerDesk; onSetup: (() => void) | undefined }): ReactElement {
  const record = useVoiceRecord()
  return (
    <Group title="Microphone">
      <WhisperSwitch desk={listening} onSetup={onSetup} />
      <MicrophonePicker {...record} skin={SKIN} />
      <PickRow
        label="Pause before sending"
        value={record.settings.pause}
        options={PAUSE_OPTIONS.map(option => ({ value: option.id, text: option.label }))}
        onChoose={(value) => {
          const picked = PAUSE_OPTIONS.find(option => option.id === value)
          if (picked !== undefined) record.update({ pause: picked.id })
        }}
      />
    </Group>
  )
}

/**
 * One value of a model setting, in words.
 * @param choice - the setting.
 * @param value - the value.
 * @param unset - the words for an empty value.
 * @returns the text, marked when it is the default.
 */
function valueText(choice: ModelChoice, value: string, unset: string): string {
  const name = claudeName(value, unset)
  return value === choice.default ? `${name} (default)` : name
}

/**
 * Which models talk and work, and how hard they think: the host's settings.
 * @param props.claude - the settings.
 * @returns the group.
 */
function ModelsGroup({ claude: { models, problem, ask } }: { claude: ClaudeDesk }): ReactElement {
  const avatars = useAvatars()
  const isAlone = talkersOf(avatars) === 1
  /** Whether the group Avatar has the talking models (`VoiceFaceSettings.tsx`). */
  const isWithAvatar = !isAlone || (avatars.double !== null && avatars.faces.length > 0 && models?.secondModel !== undefined)
  return (
    <Group
      title="Models"
      help={models !== null
        ? 'Talking changes with the next reply, and the conversation goes on. The working model changes with the first task after the current work is done.'
        : ''}
    >
      {models !== null && isWithAvatar && <div className="cc-voice-hint">{isAlone ? MODEL_OF_ONE : MODEL_OF_EACH}</div>}
      {models !== null && MODEL_ROWS.map(({ setting, label, unset }) => {
        const choice = models[setting]
        if (choice === undefined || (isWithAvatar && OF_TALKING.has(setting))) return null
        const row = (
          <PickRow
            key={setting}
            label={label}
            value={choice.value}
            options={choice.options.map(value => ({ value, text: valueText(choice, value, unset) }))}
            onChoose={(value) => { ask(() => chooseVoiceModel(voiceFetch, setting, value)) }}
          />
        )
        return setting !== 'workerEffort' ? row : (
          <HelpHint
            key={setting}
            about="the worker effort"
            text="Worker effort counts from the next task. On Automatic, the talking model chooses it for each task by how hard the work is."
          >
            {row}
          </HelpHint>
        )
      })}
      {problem !== '' && <div className="cc-voice-notice" role="alert">{problem}</div>}
      {models === null && problem === '' && <div className="cc-voice-hint"><Busy />Loading the models…</div>}
    </Group>
  )
}

/**
 * The dropdown. It closes on Escape, which gives the focus back to the gear and
 * goes no further, and on a press outside it. It takes the focus when it opens,
 * so Tab goes to its first control.
 * @param props.anchor - the gear it hangs from.
 * @param props.onClose - closes it.
 * @returns the dropdown, for the stage that holds the gear.
 */
export function VoiceConfig(
  { anchor, onClose }: { anchor: RefObject<HTMLButtonElement | null>; onClose: () => void },
): ReactElement {
  const box = useRef<HTMLDivElement | null>(null)
  const status = useEngineStatus()
  const listening = useListenerDesk()
  const claude = useClaudeDesk()
  const { isOffered } = useSetupView()
  useEffect(() => { claude.ask(() => fetchVoiceModels(voiceFetch)) }, [])

  // After every render: the gear moves when a session starts or ends, and when the face comes or goes.
  useLayoutEffect(() => {
    const place = (): void => {
      const own = box.current
      const stage = own?.parentElement
      const gear = anchor.current
      if (own === null || stage == null || gear === null) return
      const [on, from] = [stage.getBoundingClientRect(), gear.getBoundingClientRect()]
      own.toggleAttribute('data-beside', stage.contains(gear))
      own.style.setProperty('--from', `${Math.round(from.right - on.left + GAP_PX)}px`)
    }
    place()
    window.addEventListener('resize', place)
    return () => { window.removeEventListener('resize', place) }
  })

  useEffect(() => { box.current?.focus() }, [])

  useEffect(() => {
    // Captured on the window: the terminal under the dropdown takes Escape too.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
      anchor.current?.focus()
    }
    // Captured as well, and tested against both parts: they share no element of their own.
    const onPress = (event: PointerEvent): void => {
      const { target } = event
      if (!(target instanceof Node) || box.current?.contains(target) === true || anchor.current?.contains(target) === true) return
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPress, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPress, true)
    }
  }, [anchor, onClose])

  const toSetup = (isForAvatars: boolean): void => {
    onClose()
    anchor.current?.focus()
    // It lies over the page, and the full screen view of the face would lie over it.
    closeFaceFull()
    openSetup(isForAvatars)
  }

  return (
    <div className="cc-voice-config" ref={box} role="dialog" aria-label={TITLE} tabIndex={-1}>
      {/* There it has the whole view, so there is no elsewhere to press. */}
      {isRemotePage() && (
        <div className="cc-voice-top">
          <span className="cc-title">{TITLE}</span>
          <button type="button" className="cc-action" onClick={onClose}>Done</button>
        </div>
      )}
      <VoiceGroup status={status} listening={listening} />
      <VoiceFaceSettings engines={status} models={placeModels(claude)} onSetup={isOffered ? toSetup : undefined} />
      <MicrophoneGroup listening={listening} onSetup={isOffered ? () => { toSetup(false) } : undefined} />
      <ModelsGroup claude={claude} />
      {isOffered && (
        <Group title="Setup">
          <div className="cc-voice-setup">
            <span className="cc-voice-hint">Parts to install, Claude Code, and what it may do.</span>
            <button
              type="button"
              className="cc-action"
              aria-label="Open the setup"
              onClick={() => { toSetup(false) }}
            >
              Open
            </button>
          </div>
        </Group>
      )}
    </div>
  )
}
