// @vitest-environment jsdom
/**
 * The voice settings dropdown over a real voice session: where each control
 * writes, and what a running session does with a change. The microphone, the
 * speech sensor, the recognizer, the synthesizer and the host are fakes; the
 * store, the controller, the queue, the settings record and the dropdown are
 * real.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechEvent } from '../../page/voice-vad.ts'

/** One microphone the page opened, or tried to. */
interface FakeMic {
  deviceId: string | undefined
  track: { id: string; label: string }
  stopped: boolean
  /** Whether it is muted now; undefined until the page says. */
  muted: boolean | undefined
  frame: (frame: Float32Array) => void
  unplug: () => void
  /** Let a held opening finish: with the microphone, with the default one in its place, or not at all. */
  settle: (outcome: 'open' | 'fellBack' | Error) => void
}

/** One recognizer the page built. */
interface FakeRecognizer {
  tracks: (MediaStreamTrack | undefined)[]
  stops: number
  aborted: boolean
  hear: (text: string) => void
  fail: (error: string) => void
}

const rig = vi.hoisted(() => ({
  mics: [] as unknown[],
  /** Hold every opening until the case settles it. */
  holdMics: false,
  events: [] as unknown[],
  recognizers: [] as unknown[],
  refuseStart: false,
}))
const mics = (): FakeMic[] => rig.mics as FakeMic[]
const recognizers = (): FakeRecognizer[] => rig.recognizers as FakeRecognizer[]
const mic = (at: number): FakeMic => {
  const found = mics()[at]
  if (found === undefined) throw new Error(`no microphone ${at}`)
  return found
}
const recognizer = (at: number): FakeRecognizer => {
  const found = recognizers()[at]
  if (found === undefined) throw new Error(`no recognizer ${at}`)
  return found
}

vi.mock('../../page/voice-capture.ts', () => ({
  openLiveMic: (deviceId: string | undefined, onFrame: (frame: Float32Array) => void, onEnded: () => void) =>
    new Promise((resolve, reject) => {
      const made: FakeMic = {
        deviceId,
        track: { id: deviceId ?? 'default', label: deviceId ?? 'Default - Headset' },
        stopped: false,
        muted: undefined,
        frame: onFrame,
        unplug: onEnded,
        settle: (outcome) => {
          if (outcome instanceof Error) {
            reject(outcome)
            return
          }
          resolve({
            track: made.track,
            fellBack: outcome === 'fellBack',
            setMuted: (on: boolean) => { made.muted = on },
            health: () => ({ muted: false, running: true }),
            resume: () => undefined,
            stop: () => { made.stopped = true },
          })
        },
      }
      rig.mics.push(made)
      if (!rig.holdMics) made.settle('open')
    }),
}))

vi.mock('../../page/voice-vad.ts', async original => ({
  ...await original<typeof import('../../page/voice-vad.ts')>(),
  openSpeechSensor: () => Promise.resolve({
    bargeIn: true,
    push: () => Promise.resolve((rig.events.shift() ?? null) as SpeechEvent | null),
    reset: () => undefined,
  }),
}))

vi.mock('../../page/voice-browser-recognizer.ts', () => ({
  browserRecognizerConstructor: () => class {
    onresult: ((event: unknown) => void) | null = null
    onend: (() => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    readonly made: FakeRecognizer = {
      tracks: [],
      stops: 0,
      aborted: false,
      hear: (text) => {
        this.onresult?.({ results: { length: 1, item: () => ({ isFinal: true, item: () => ({ transcript: text }) }) } })
      },
      fail: (error) => { this.onerror?.({ error }) },
    }

    constructor() { rig.recognizers.push(this.made) }
    start(track?: MediaStreamTrack): void {
      if (rig.refuseStart) throw new Error('blocked')
      this.made.tracks.push(track)
    }

    stop(): void {
      this.made.stops += 1
      setTimeout(() => { this.onend?.() }, 0)
    }

    abort(): void { this.made.aborted = true }
  },
}))

class FakeEventSource {
  static last: FakeEventSource | undefined
  readyState = 1
  closed = false
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()
  constructor(readonly url: string) { FakeEventSource.last = this }
  addEventListener(kind: string, handler: (event: Event) => void): void {
    this.listeners.set(kind, [...this.listeners.get(kind) ?? [], handler])
  }

  close(): void { this.closed = true }
  emit(kind: string, data?: unknown): void {
    const event = (data === undefined ? {} : { data: JSON.stringify(data) }) as Event
    for (const handler of this.listeners.get(kind) ?? []) handler(event)
  }
}

const KEY = 'voice.settings'
const MODELS = {
  frontModel: { value: 'haiku', default: 'haiku', options: ['haiku', 'sonnet', 'opus'] },
  frontEffort: { value: '', default: '', options: ['', 'low', 'xhigh'] },
  workerModel: { value: '', default: '', options: ['', 'opus', 'sonnet', 'haiku'] },
}

let requests: { route: string; method: string; body: unknown }[] = []
let engines = { stt: true, tts: true }
/** The host's answer to the model route: the settings, or a whole response in their place. */
let models: typeof MODELS & { workerEffort?: typeof MODELS.workerModel } | (() => Response) = MODELS
let utterances: SpeechSynthesisUtterance[] = []
/** What the server says of the talking face; undefined for one without it. */
let faces: object | undefined
/** What the app says of who listens; undefined for one that says nothing of it, where this browser goes by its own record. */
let app: { listening: string; whisper: string; whisperOn?: string } | undefined

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function answer(route: string, method: string, body: unknown): Response {
  if (route === '/voice/status') return json({ ...engines, voices: ['af_heart', 'bf_emma'], ttsVoice: 'af_heart' })
  if (route === '/voice/stt') return json({ text: 'from the host' })
  if (route === '/voice-face/status' && faces !== undefined) return json(faces)
  if (route === '/app/status') return json(app ?? {})
  if (route === '/app/settings') {
    if (app !== undefined) Object.assign(app, body)
    return json(app === undefined ? {} : { workFolder: '', listening: app.listening })
  }
  if (route !== '/voice-agent/config') return json({ session: 's1', turn: 1, ok: true })
  if (typeof models === 'function') return models()
  if (method === 'POST') {
    const [[setting, value]] = Object.entries(body as Record<string, string>) as [[keyof typeof models, string]]
    models = { ...models, [setting]: { ...models[setting], value } }
  }
  return json(models)
}

/** Let the promises and the zero-delay timers behind an action settle, inside React's act. */
async function settle(run: () => void = () => undefined): Promise<void> {
  await act(async () => {
    run()
    for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => { setTimeout(resolve, 0) })
  })
}

type Live = typeof import('../../page/voice-live.ts')

type FakeDevices = EventTarget & { enumerateDevices: () => Promise<MediaDeviceInfo[]> }

/** Say which devices the browser lists; `on` changes the list of ones already in place. */
function plugged(list: MediaDeviceInfo[], on?: FakeDevices): FakeDevices {
  const enumerateDevices = (): Promise<MediaDeviceInfo[]> => Promise.resolve(list)
  if (on !== undefined) return Object.assign(on, { enumerateDevices })
  const devices = Object.assign(new EventTarget(), { enumerateDevices })
  Object.defineProperty(window.navigator, 'mediaDevices', { configurable: true, value: devices })
  return devices
}

/** What is folded away on the PC. */
const FOLDS = [/^Speech engines/, /^Music and other apps/, /^Start of voice/]
/** Draw the dropdown, open, on a fresh module graph, with what is folded away in it opened or not. */
async function open(unfolded = true): Promise<{ live: Live }> {
  vi.resetModules()
  const live = await import('../../page/voice-live.ts')
  const { VoiceConfig } = await import('../../page/VoiceConfig.tsx')
  const Stage = () => <VoiceConfig anchor={useRef<HTMLButtonElement | null>(null)} onClose={() => undefined} />
  await settle(() => { render(<Stage />) })
  if (unfolded) for (const name of FOLDS) for (const line of screen.queryAllByRole('button', { name })) fireEvent.click(line)
  return { live }
}

/** Draw the dropdown over a running session. */
async function running(): Promise<{ live: Live; stream: FakeEventSource }> {
  const { live } = await open()
  await settle(() => { void live.startLiveVoice() })
  const stream = FakeEventSource.last
  if (stream === undefined) throw new Error('no stream was opened')
  await settle(() => { stream.emit('open') })
  expect(live.getLiveVoice().phase).toBe('on')
  return { live, stream }
}

const saved = (): Record<string, unknown> => JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>
const save = (record: object): void => { window.localStorage.setItem(KEY, JSON.stringify(record)) }
const select = (name: string): HTMLSelectElement => screen.getByRole<HTMLSelectElement>('combobox', { name })
const choices = (name: string): (string | null)[] => [...select(name).options].map(option => option.textContent)
const pick = (name: string, value: string): Promise<void> => settle(() => { fireEvent.change(select(name), { target: { value } }) })
const slide = (name: RegExp, value: number): Promise<void> => settle(() => {
  fireEvent.change(screen.getByRole('slider', { name }), { target: { value: String(value) } })
})
const posted = (): unknown[] => requests.filter(one => one.route === '/voice-agent/config' && one.method === 'POST').map(one => one.body)
const asked = (route: string): number => requests.filter(one => one.route === route).length

/** One sentence of a turn, spoken at once by the browser's voice. */
const speak = (stream: FakeEventSource, turn = 1): Promise<void> => settle(() => {
  stream.emit('sentence', { turn, index: 0, text: 'Working on it.', source: 'reply' })
})
/** The last sentence has been spoken, and the host has nothing more to say in that turn. */
const endTurn = (stream: FakeEventSource, turn = 1): Promise<void> => settle(() => {
  utterances.at(-1)?.onend?.({} as SpeechSynthesisEvent)
  stream.emit('turn-end', { turn })
})
/** Say something, from the first voiced frame to the end of the pause. */
async function utter(from: FakeMic, text?: string): Promise<void> {
  const frame = new Float32Array(512).fill(0.5)
  rig.events = [{ kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }]
  await settle(() => { from.frame(frame); from.frame(frame) })
  if (text !== undefined) await settle(() => { recognizers().at(-1)?.hear(text) })
  rig.events = [{ kind: 'end', speechMs: 352, silenceMs: 2_000 }]
  await settle(() => { from.frame(frame) })
}
const said = (): unknown[] => requests.filter(one => one.route === '/voice-agent/say').map(one => (one.body as { text: string }).text)

// The first load of the module graph can outlast a case's own time limit on a busy machine.
beforeAll(async () => { await import('../../page/VoiceConfig.tsx') }, 60_000)

beforeEach(() => {
  Object.assign(rig, { mics: [], holdMics: false, events: [], recognizers: [], refuseStart: false })
  requests = []
  engines = { stt: true, tts: true }
  models = MODELS
  faces = undefined
  app = undefined
  utterances = []
  FakeEventSource.last = undefined
  window.localStorage.clear()
  // These cases speak through the browser's voice; the default engine is the local one.
  save({ tts: 'browser' })
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('AudioContext', class {
    resume(): Promise<void> { return Promise.resolve() }
    close(): Promise<void> { return Promise.resolve() }
    decodeAudioData(): Promise<never> { return Promise.reject(new Error('no audio here')) }
  })
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    constructor(readonly text: string) {}
    addEventListener(): void { /* the music duck listens here */ }
  })
  vi.stubGlobal('speechSynthesis', {
    speak: (utterance: SpeechSynthesisUtterance) => {
      utterances.push(utterance)
      utterance.onstart?.({} as SpeechSynthesisEvent)
    },
    cancel: () => undefined,
    pause: () => undefined,
    resume: () => undefined,
    getVoices: () => [{ name: 'Zira', lang: 'en-US' }, { name: 'Aria Natural', lang: 'en-US' }],
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })
  // jsdom has none, and its getters refuse a stand-in for the whole navigator.
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: () => Promise.resolve([
        { kind: 'audioinput', deviceId: 'desk', label: 'Desk mic' },
        { kind: 'audioinput', deviceId: 'headset', label: 'Headset' },
      ]),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  })
  vi.stubGlobal('fetch', (input: string, init?: { method?: string; body?: unknown }) => {
    const route = input.split('?')[0] ?? ''
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    requests.push({ route, method, body })
    return Promise.resolve(answer(route, method, body))
  })
})

afterEach(async () => {
  const live = await import('../../page/voice-live.ts')
  await act(async () => { await live.stopLiveVoice() })
  cleanup()
  Reflect.deleteProperty(window.navigator, 'mediaDevices')
  vi.unstubAllGlobals()
})

describe('where each control writes', () => {
  it('puts how the page hears and speaks into the one voice record', async () => {
    await open()
    await pick('Browser voice', 'Zira')
    await pick('Speech to text', 'whisper')
    await pick('Text to speech', 'local')
    await pick('Local voice', 'bf_emma')
    await pick('Pause before sending', 'patient')
    await pick('Microphone', 'headset')
    await slide(/Agent volume/, 40)
    await slide(/Background level/, 30)
    await settle(() => { fireEvent.click(screen.getByRole('checkbox', { name: /Duck other apps/ })) })
    expect(saved()).toMatchObject({
      browserVoice: 'Zira', stt: 'local', tts: 'local', localVoice: 'bf_emma', pause: 'patient', micDeviceId: 'headset',
      volume: 0.4, duck: { enabled: false, level: 0.3 },
    })
    expect(posted()).toEqual([])
  })

  it('lets the user choose whether voice starts by itself, which it does unless told not to', async () => {
    await open()
    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Start voice when the page opens' })
    expect(box.checked).toBe(true)
    await settle(() => { fireEvent.click(box) })
    expect([box.checked, saved()]).toMatchObject([false, { startWithPage: false }])
  })

  it('offers Light mode on the phone only, where it is off until it is switched on', async () => {
    await open()
    expect(screen.queryByRole('checkbox', { name: 'Light mode' })).toBeNull()
    cleanup()
    vi.doMock('../../page/remote-page.ts', () => ({ isRemotePage: () => true, isRemoteHostname: () => true }))
    try {
      await open()
      const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Light mode' })
      expect(screen.queryByText(/^For slow mobile connections/)).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'About Light mode' }))
      expect(screen.getByText(/^For slow mobile connections/).textContent)
        .toBe('For slow mobile connections: the face is simpler, the sound is smaller, and failed recordings are sent again.')
      expect(box.checked).toBe(false)
      await settle(() => { fireEvent.click(box) })
      expect([box.checked, saved()]).toMatchObject([true, { lightMode: true }])
      await settle(() => { fireEvent.click(box) })
      expect([box.checked, saved()]).toMatchObject([false, { lightMode: false }])
    } finally {
      vi.doUnmock('../../page/remote-page.ts')
    }
  })

  it('shows what another surface saves, and the voices of the engine in use only', async () => {
    await open()
    expect(select('Browser voice').value).toBe('Aria Natural')
    const settings = await import('../../page/voice-settings.ts')
    await settle(() => {
      settings.saveVoiceSettings(window.localStorage, { ...settings.DEFAULT_VOICE_SETTINGS, tts: 'local', pause: 'normal' })
    })
    expect(select('Pause before sending').value).toBe('normal')
    expect(screen.queryByRole('combobox', { name: 'Browser voice' })).toBeNull()
    expect([select('Local voice').value, choices('Local voice')]).toEqual(['af_heart', ['af_heart', 'bf_emma']])
  })

  it('offers a voice that is up, and Whisper where it is installed', async () => {
    engines = { stt: false, tts: false }
    app = { listening: 'browser', whisper: 'missing' }
    await open()
    expect(choices('Text to speech')).toEqual(['Browser', 'Local (Kokoro) (not ready)'])
    expect(choices('Speech to text')).toEqual(['Local (whisper, not installed)', 'Browser (not private)', 'Nobody, typing only'])
    const disabled = (): boolean[] => [...select('Speech to text').options].map(option => option.disabled)
    expect(disabled()).toEqual([true, false, false])
    cleanup()
    // It is started when it is chosen.
    app = { listening: 'browser', whisper: 'off' }
    await open()
    expect([choices('Speech to text')[0], disabled()]).toEqual(['Local (whisper)', [false, false, false]])
  })

  it('sends each model to the host, marks the defaults, and needs no session', async () => {
    await open()
    expect(choices('Talking model')).toEqual(['Haiku (default)', 'Sonnet', 'Opus'])
    expect(choices('Talking effort')).toEqual(['The model’s own (default)', 'Low', 'Extra high'])
    expect(choices('Working model')).toEqual(['Claude Code’s choice (default)', 'Opus', 'Sonnet', 'Haiku'])
    await pick('Talking model', 'sonnet')
    await pick('Talking effort', 'low')
    await pick('Working model', 'opus')
    expect(posted()).toEqual([{ frontModel: 'sonnet' }, { frontEffort: 'low' }, { workerModel: 'opus' }])
    expect([select('Talking model').value, select('Talking effort').value, select('Working model').value]).toEqual(['sonnet', 'low', 'opus'])
    expect(saved()).toEqual({ tts: 'browser' })
    expect(asked('/voice-agent/start')).toBe(0)
  })

  it('chooses the worker’s effort, automatic unless it is fixed, and says when it counts', async () => {
    models = { ...MODELS, workerEffort: { value: '', default: '', options: ['', 'medium', 'high', 'xhigh', 'max'] } }
    await open()
    expect(choices('Worker effort')).toEqual(['Automatic (default)', 'Medium', 'High', 'Extra high', 'Max'])
    expect(document.body.textContent).not.toContain('Worker effort counts from the next task')
    fireEvent.click(screen.getByRole('button', { name: 'About the worker effort' }))
    expect(document.body.textContent).toContain('Worker effort counts from the next task')
    await pick('Worker effort', 'max')
    expect([posted(), select('Worker effort').value]).toEqual([[{ workerEffort: 'max' }], 'max'])
  })

  it('has no worker effort on a server that does not have it, and all the rest', async () => {
    await open()
    expect(screen.queryByRole('combobox', { name: 'Worker effort' })).toBeNull()
    expect(document.body.textContent).not.toContain('Worker effort')
    expect(select('Working model').value).toBe('')
  })

  it('keeps showing what the host has when it refuses a choice, and says why', async () => {
    await open()
    models = () => json({ error: 'voice-agent: the choice could not be saved, so nothing changed' }, 500)
    await pick('Talking model', 'opus')
    expect(select('Talking model').value).toBe('haiku')
    expect(screen.getByRole('alert').textContent).toContain('nothing changed')
  })
})

describe('how it is laid out', () => {
  const FACE = { id: 'aaaaaaaaaaaa', kind: 'image', width: 768, height: 768, frames: 1, name: 'Nova', colour: '#ff8f45', persona: '' }
  const headings = (): (string | null)[] => screen.getAllByRole('heading').map(one => one.textContent)
  /** The names of what a group has in the open, from top to bottom. */
  const inOpen = (name: string): string[] => {
    const all = [...screen.getByRole('group', { name }).querySelectorAll<HTMLElement>('input, select, button')]
    return all.map(one => one.getAttribute('aria-label') ?? (one.closest('label') ?? one).querySelector('.cc-voice-label')?.textContent ?? (one.closest('label') ?? one).textContent ?? '')
  }
  beforeEach(() => { faces = { shown: true, remembers: true, state: 'off', message: '', selected: FACE.id, faces: [FACE], preparing: null, problem: '' } })

  it('has four groups with headings, and in the open what is changed often, the volume, the voice and the avatars first', async () => {
    save({ stt: 'local', tts: 'local', startWithPage: false, duck: { enabled: true, level: 0.2 } })
    await open(false)
    expect(headings()).toEqual(['Voice', 'Avatar', 'Microphone', 'Models'])
    expect(inOpen('Voice')).toEqual(['Agent volume', 'Local voice', 'Speech enginesWhisper, Kokoro', 'Music and other appsLowered to 20%', 'Start of voiceWith the button'])
    expect(inOpen('Avatar')).toEqual([
      'Nova', 'Edit avatarsName, voice, persona, moods', 'Add an avatarFrom a picture or a clip', 'Lip pictures, full screen',
    ])
    expect(inOpen('Microphone')).toEqual(['Whisper, speech to text', 'About Whisper', 'Microphone', 'Pause before sending'])
    expect(inOpen('Models')).toEqual(['About the group Models', 'Talking model', 'Talking effort', 'Working model'])
  })

  it('has Light mode right after the voice on the phone, and nothing there of what only the PC has', async () => {
    vi.doMock('../../page/remote-page.ts', () => ({ isRemotePage: () => true, isRemoteHostname: () => true }))
    try {
      await open(false)
      expect(headings()).toEqual(['Voice', 'Avatar', 'Microphone', 'Models'])
      expect(inOpen('Voice')).toEqual(['Agent volume', 'Local voice', 'Light mode', 'About Light mode'])
      expect(inOpen('Avatar')).toEqual([
        'Nova', 'Edit avatarsName, voice, persona, moods', 'Add an avatarFrom a picture or a clip', 'Full screen',
      ])
    } finally {
      vi.doUnmock('../../page/remote-page.ts')
    }
  })

  it('opens and closes a fold in place, and keeps what is in it', async () => {
    await open(false)
    const line = screen.getByRole('button', { name: /^Speech engines/ })
    expect([line.tagName, line.getAttribute('aria-expanded'), screen.queryByRole('combobox', { name: 'Speech to text' })]).toEqual(['BUTTON', 'false', null])
    line.focus()
    fireEvent.click(line)
    expect([document.activeElement === line, line.getAttribute('aria-expanded'), select('Speech to text').value]).toEqual([true, 'true', 'browser'])
    fireEvent.click(line)
    expect([line.getAttribute('aria-expanded'), screen.queryByRole('combobox', { name: 'Speech to text' })]).toEqual(['false', null])
  })

  it.each([
    [{ stt: false, tts: true }, { stt: 'local', tts: 'local' }, 'Whisper not running', 'wrong'],
    [{ stt: true, tts: false }, { stt: 'local', tts: 'local' }, 'Kokoro not ready', 'wrong'],
    [{ stt: false, tts: false }, { stt: 'local', tts: 'local' }, 'Both not running', 'wrong'],
    [{ stt: false, tts: false }, { stt: 'browser', tts: 'browser' }, 'Browser', undefined],
    [{ stt: false, tts: true }, { stt: 'browser', tts: 'local' }, 'Browser, Kokoro', undefined],
    [{ stt: false, tts: true }, { stt: 'none', tts: 'local' }, 'Typing only, Kokoro', undefined],
  ])('says on the closed line when an engine in use is not there: %j with %j', async (up, record, words, tone) => {
    engines = up
    save(record)
    await open(false)
    const note = screen.getByRole('button', { name: /^Speech engines/ }).lastElementChild as HTMLElement
    expect([note.textContent, note.dataset['tone']]).toEqual([words, tone])
  })

  it('has the long explanation of the models behind a question mark', async () => {
    await open(false)
    expect(document.body.textContent).not.toContain('Talking changes with the next reply')
    const mark = screen.getByRole('button', { name: 'About the group Models' })
    fireEvent.click(mark)
    expect(document.getElementById(mark.getAttribute('aria-controls') ?? '')?.textContent)
      .toBe('Talking changes with the next reply, and the conversation goes on. The working model changes with the first task after the current work is done.')
    fireEvent.click(mark)
    expect(document.body.textContent).not.toContain('Talking changes with the next reply')
  })
})

describe('an older server', () => {
  it('has no model controls, says a restart is needed, and everything else works', async () => {
    models = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })
    const { live } = await running()
    expect(screen.getByRole('alert').textContent).toContain('Restart the app')
    expect(screen.queryByRole('combobox', { name: 'Talking model' })).toBeNull()
    await pick('Microphone', 'desk')
    expect(mics().map(one => [one.deviceId, one.stopped])).toEqual([[undefined, true], ['desk', false]])
    expect(live.getLiveVoice().phase).toBe('on')
  })
})

describe('another microphone while a session runs', () => {
  it('opens the new one first, then moves the frames and the recognizer over, then stops the old one', async () => {
    const { live } = await running()
    rig.holdMics = true
    await pick('Microphone', 'headset')
    expect(mics().map(one => one.stopped)).toEqual([false, false])
    expect(recognizer(0).stops).toBe(0)
    await settle(() => { mic(1).settle('open') })
    expect(mics().map(one => one.stopped)).toEqual([true, false])
    expect(recognizers()).toHaveLength(1)
    expect(recognizer(0).tracks).toEqual([mic(0).track, mic(1).track])

    // Only the new one is heard, and only its loss counts.
    await utter(mic(0))
    expect(rig.events).toHaveLength(1)
    expect(said()).toEqual([])
    await settle(() => { mic(0).unplug() })
    expect(live.getLiveVoice().phase).toBe('on')
    await utter(mic(1), 'new microphone')
    expect(said()).toEqual(['new microphone'])
    plugged([])
    await settle(() => { mic(1).unplug() })
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: true, problem: '' })
  })

  describe('that was unplugged', () => {
    const input = (deviceId: string, label: string): MediaDeviceInfo =>
      ({ kind: 'audioinput', deviceId, label }) as MediaDeviceInfo
    const WEBCAM = input('webcam', 'Webcam')

    it('goes on without it, leaves other microphones alone, and hears the headset when it is back', async () => {
      const devices = plugged([WEBCAM])
      const { live, stream } = await running()
      await settle(() => { mic(0).unplug() })
      await settle(() => { devices.dispatchEvent(new Event('devicechange')) })
      expect(mics()).toHaveLength(1)
      expect(mic(0).stopped).toBe(true)
      expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: true })
      expect(stream.closed).toBe(false)

      plugged([WEBCAM, input('default', 'Default - Headset'), input('headset', 'Headset')], devices)
      await settle(() => { devices.dispatchEvent(new Event('devicechange')) })
      expect(mics().map(one => one.deviceId)).toEqual([undefined, 'headset'])
      expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false })
      await utter(mic(1), 'back again')
      expect(said()).toEqual(['back again'])

      // And again, as often as it happens.
      await settle(() => { mic(1).unplug() })
      expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: true })
    })

    it('takes a headset in another port, and stays muted if it was', async () => {
      const devices = plugged([])
      const { live } = await running()
      await settle(() => { live.toggleLiveMute() })
      await settle(() => { mic(0).unplug() })
      plugged([input('other-port', 'Headset (2)')], devices)
      await settle(() => { devices.dispatchEvent(new Event('devicechange')) })
      expect(mic(1)).toMatchObject({ deviceId: 'other-port', muted: true })
      expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false })
    })

    it('stops waiting when the user ends the session', async () => {
      const devices = plugged([])
      const { live } = await running()
      await settle(() => { mic(0).unplug() })
      await settle(() => { void live.stopLiveVoice() })
      plugged([input('headset', 'Headset')], devices)
      await settle(() => { devices.dispatchEvent(new Event('devicechange')) })
      expect(mics()).toHaveLength(1)
      expect(live.getLiveVoice()).toMatchObject({ phase: 'off', micLost: false, problem: '' })
    })
  })

  it.each([
    ['refused', Object.assign(new Error('no'), { name: 'NotAllowedError' }), 'Microphone access denied'],
    ['missing, with the default one opened in its place', 'fellBack' as const, 'it is not connected'],
  ])('keeps the old one when the new one is %s, and says why', async (_what, outcome, reason) => {
    save({ micDeviceId: 'desk' })
    const { live } = await running()
    rig.holdMics = true
    await pick('Microphone', 'headset')
    await settle(() => { mic(1).settle(outcome) })
    expect(mic(0).stopped).toBe(false)
    if (outcome === 'fellBack') expect(mic(1).stopped).toBe(true)
    expect(recognizer(0).tracks).toEqual([mic(0).track])
    expect(live.getLiveVoice().view.notice).toBe(`That microphone would not open (${reason}), so the one before stays in use.`)
    expect([select('Microphone').value, saved().micDeviceId]).toEqual(['desk', 'desk'])
    expect(mics()).toHaveLength(2)

    // The next try that works takes the reason down.
    await pick('Microphone', '')
    await settle(() => { mic(2).settle('open') })
    expect([mic(0).stopped, live.getLiveVoice().view.notice]).toEqual([true, ''])
  })

  it('ends up with the last choice and one open microphone after a quick second change', async () => {
    await running()
    rig.holdMics = true
    await pick('Microphone', 'headset')
    await pick('Microphone', 'desk')
    expect(mics().map(one => one.deviceId)).toEqual([undefined, 'headset'])
    await settle(() => { mic(1).settle('open') })
    expect(mic(1).stopped).toBe(true)
    await settle(() => { mic(2).settle('open') })
    expect(mics().map(one => [one.deviceId, one.stopped])).toEqual([[undefined, true], ['headset', true], ['desk', false]])
    expect(recognizer(0).tracks).toEqual([mic(0).track, mic(2).track])
  })

  it('goes back to the one in use when the choice is taken back while the other opens', async () => {
    await running()
    rig.holdMics = true
    await pick('Microphone', 'headset')
    await pick('Microphone', '')
    await settle(() => { mic(1).settle('open') })
    expect(mics().map(one => one.stopped)).toEqual([false, true])
  })

  it('stays muted', async () => {
    const { live } = await running()
    await settle(() => { live.toggleLiveMute() })
    await pick('Microphone', 'headset')
    expect([mic(1).muted, live.getLiveVoice().view.muted]).toEqual([true, true])
    await utter(mic(1), 'nobody should hear this')
    expect(said()).toEqual([])
    await settle(() => { live.toggleLiveMute() })
    expect(mic(1).muted).toBe(false)
  })

  it('stops one that finishes opening after the session has ended', async () => {
    const { live } = await running()
    rig.holdMics = true
    await pick('Microphone', 'headset')
    await settle(() => { void live.stopLiveVoice() })
    await settle(() => { mic(1).settle('open') })
    expect(mics().map(one => one.stopped)).toEqual([true, true])
  })
})

describe('another speech engine while a session runs', () => {
  it('waits for the spoken reply to end before the host transcribes, and the worker goes on', async () => {
    const { live, stream } = await running()
    await settle(() => { stream.emit('worker', { state: 'working', task: 'Fix the build' }) })
    await speak(stream)
    await pick('Speech to text', 'whisper')
    expect(live.getLiveVoice().engines).toEqual({ stt: 'browser', tts: 'browser' })
    expect(recognizer(0).aborted).toBe(false)
    expect(document.body.textContent).toContain('takes over when this turn ends')
    await endTurn(stream)
    expect(live.getLiveVoice().engines).toEqual({ stt: 'local', tts: 'browser' })
    expect(recognizer(0).aborted).toBe(true)
    expect(document.body.textContent).not.toContain('takes over when this turn ends')
    await utter(mic(0))
    expect(said()).toEqual(['from the host'])
    expect(live.getLiveVoice().view.worker?.state).toBe('working')
    expect([asked('/voice-agent/start'), asked('/voice-agent/stop')]).toEqual([1, 0])
  })

  it('waits for an utterance in progress, which the engine that heard it still sends', async () => {
    const { live } = await running()
    rig.events = [{ kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }]
    const frame = new Float32Array(512)
    await settle(() => { mic(0).frame(frame); mic(0).frame(frame) })
    await settle(() => { recognizer(0).hear('run the tests') })
    await pick('Speech to text', 'whisper')
    expect(live.getLiveVoice().engines?.stt).toBe('browser')
    rig.events = [{ kind: 'end', speechMs: 352, silenceMs: 2_000 }]
    await settle(() => { mic(0).frame(frame) })
    expect(said()).toEqual(['run the tests'])
  })

  it('speaks the next reply with the other voice', async () => {
    const { live, stream } = await running()
    await speak(stream)
    await pick('Text to speech', 'local')
    expect(asked('/voice/tts')).toBe(0)
    await endTurn(stream)
    expect(live.getLiveVoice().engines?.tts).toBe('local')
    await speak(stream, 2)
    expect(utterances).toHaveLength(1)
    expect(asked('/voice/tts')).toBe(1)
  })

  it('forgets a change that is taken back before the turn ends', async () => {
    const { live, stream } = await running()
    await speak(stream)
    await pick('Speech to text', 'whisper')
    await pick('Speech to text', 'browser')
    await endTurn(stream)
    expect(live.getLiveVoice().engines?.stt).toBe('browser')
    expect([recognizers().length, recognizer(0).aborted]).toEqual([1, false])
  })

  it('refuses a voice that is not ready, and shows the one in use', async () => {
    const { live } = await running()
    // It has gone down since the dropdown last asked.
    engines = { ...engines, tts: false }
    const { forgetVoiceStatus } = await import('../../page/voice-status.ts')
    forgetVoiceStatus()
    await pick('Text to speech', 'local')
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', engines: { stt: 'browser', tts: 'browser' } })
    expect(document.body.textContent).toContain('Local text-to-speech is not ready, so nothing was changed.')
    expect([select('Text to speech').value, saved()['tts']]).toEqual(['browser', 'browser'])
    expect(recognizer(0).aborted).toBe(false)
  })

  it('lets go of the browser’s recognizer at once when Whisper is chosen and does not run yet, and nobody listens until it does', async () => {
    const { live, stream } = await running()
    await speak(stream)
    engines = { ...engines, stt: false }
    await pick('Speech to text', 'whisper')
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: true, typesOnly: false, view: { state: 'speaking' } })
    expect([recognizer(0).aborted, mic(0).stopped, recognizers().length]).toEqual([true, true, 1])
  })

  it('moves to the browser’s recognizer on the microphone in use, muted if that is', async () => {
    save({ stt: 'local' })
    const { live } = await running()
    expect(recognizers()).toHaveLength(0)
    await pick('Microphone', 'headset')
    await pick('Speech to text', 'browser')
    expect(recognizer(0).tracks).toEqual([mic(1).track])
    await utter(mic(1), 'from the page')
    expect(said()).toEqual(['from the page'])
    expect(live.getLiveVoice().engines?.stt).toBe('browser')
  })

  it('keeps the host transcribing when the browser’s recognizer will not start', async () => {
    save({ stt: 'local' })
    const { live } = await running()
    rig.refuseStart = true
    await pick('Speech to text', 'browser')
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', engines: { stt: 'local' } })
    expect(live.getLiveVoice().view.notice).toContain('blocked, so nothing was changed.')
    expect(select('Speech to text').value).toBe('whisper')
    // The server had ended Whisper for the browser, and starts it again.
    expect(requests.filter(one => one.route === '/app/settings').map(one => one.body)).toEqual([{ listening: 'browser' }, { listening: 'whisper' }])
    await utter(mic(0))
    expect(said()).toEqual(['from the host'])
  })

  it('goes back to the host when the browser’s recognizer gives up later, and ends only without that', async () => {
    save({ stt: 'local' })
    const { live } = await running()
    await pick('Speech to text', 'browser')
    // It has worked, though nothing was said.
    recognizer(0).hear('')
    await settle(() => { recognizer(0).fail('not-allowed') })
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', engines: { stt: 'local' } })
    expect(live.getLiveVoice().view.notice).toBe('Microphone access denied, so local speech-to-text is in use again.')

    await pick('Speech to text', 'browser')
    engines = { stt: false, tts: false }
    const { forgetVoiceStatus } = await import('../../page/voice-status.ts')
    forgetVoiceStatus()
    recognizer(1).hear('')
    await settle(() => { recognizer(1).fail('not-allowed') })
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', problem: 'Microphone access denied' })
  })
})

describe('the switch for Whisper', () => {
  const box = (): HTMLInputElement => screen.getByRole('checkbox', { name: 'Whisper, speech to text' })
  const press = (): Promise<void> => settle(() => { fireEvent.click(box()) })
  const kept = (): unknown[] => requests.filter(one => one.route === '/app/settings').map(one => one.body)

  it('switches it off, and on again, for the whole app', async () => {
    app = { listening: 'whisper', whisper: 'running', whisperOn: 'card' }
    await open()
    expect([box().checked, saved()['stt'], select('Speech to text').value]).toEqual([true, 'local', 'whisper'])
    await press()
    expect([box().checked, saved()['stt'], select('Speech to text').value, kept()]).toEqual([false, 'none', 'none', [{ listening: 'none' }]])
    expect(screen.getByText('The microphone stays closed. You type, and the avatars still speak.')).toBeTruthy()
    app.whisper = 'starting'
    await press()
    expect([box().checked, saved()['stt'], kept().at(-1)]).toEqual([true, 'local', { listening: 'whisper' }])
    expect(screen.getByText('Whisper is starting. That can take up to a minute.')).toBeTruthy()
  })

  it.each([
    [{ listening: 'whisper', whisper: 'running', whisperOn: 'card' }, /switch it off: that frees about 2 GB of memory on the graphics card\.$/],
    [{ listening: 'none', whisper: 'off', whisperOn: 'processor' }, /switch it off: that frees memory of this PC\. The graphics card is not used for it\.$/],
    // One that the app does not start is not ended either.
    [{ listening: 'whisper', whisper: 'running' }, /into text on this PC\.$/],
  ])('says behind its question mark what that frees: %j', async (how, words) => {
    app = how
    await open()
    const mark = screen.getByRole('button', { name: 'About Whisper' })
    expect(mark.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(mark)
    expect(document.getElementById(mark.getAttribute('aria-controls') ?? '')?.textContent).toMatch(words)
  })

  it('is not on where Whisper is not installed, and says who listens then', async () => {
    app = { listening: 'whisper', whisper: 'missing' }
    await open()
    expect([box().checked, box().disabled, select('Speech to text').value, saved()['stt']]).toEqual([false, true, 'browser', undefined])
    expect(screen.getByText('Whisper is not installed.')).toBeTruthy()
    expect(screen.getByText(/^The browser listens\. Chrome and Edge send the sound of your voice to Google or Microsoft/)).toBeTruthy()
  })

  it('ends with what was pressed last, also when it is pressed quickly', async () => {
    app = { listening: 'whisper', whisper: 'running', whisperOn: 'card' }
    await open()
    await settle(() => { for (let nth = 0; nth < 3; nth += 1) fireEvent.click(box()) })
    expect([box().checked, app.listening, saved()['stt'], kept().length]).toEqual([false, 'none', 'none', 3])
  })

  it('says why when the app cannot keep it, and changes nothing', async () => {
    app = { listening: 'whisper', whisper: 'running', whisperOn: 'card' }
    await open()
    const answering = fetch
    vi.stubGlobal('fetch', (route: string, init?: RequestInit) => init?.method === 'POST' && route === '/app/settings'
      ? Promise.resolve(json({ error: 'The settings could not be saved.' }, 400))
      : answering(route, init))
    await press()
    expect([box().checked, saved()['stt'], screen.getByText('The settings could not be saved.').getAttribute('role')]).toEqual([true, 'local', 'alert'])
  })

  it('goes by what was chosen in another browser', async () => {
    app = { listening: 'whisper', whisper: 'running', whisperOn: 'card' }
    await open()
    app = { listening: 'none', whisper: 'off', whisperOn: 'card' }
    const { lookWhoListens } = await import('../../page/who-listens.ts')
    await settle(() => { void lookWhoListens() })
    expect([box().checked, saved()['stt']]).toEqual([false, 'none'])
  })
})

describe('the models while a session runs', () => {
  it('are changed on the host alone, and the session is not touched', async () => {
    const { live, stream } = await running()
    await speak(stream)
    await pick('Talking model', 'sonnet')
    await pick('Working model', 'opus')
    expect(posted()).toEqual([{ frontModel: 'sonnet' }, { workerModel: 'opus' }])
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', view: { state: 'speaking' } })
    expect([asked('/voice-agent/start'), asked('/voice-agent/stop'), asked('/voice-agent/interrupt')]).toEqual([1, 0, 0])
  })
})
