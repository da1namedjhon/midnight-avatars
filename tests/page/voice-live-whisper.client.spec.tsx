// @vitest-environment jsdom
/**
 * The live voice session while Whisper, which the user has chosen to be heard with, is
 * not running: a start without it, which is that of the page or of a press, its coming up
 * later, and its going away in the middle. And the session of a user who only types, for whom
 * nobody listens, until they switch Whisper on again. The voice column and the worker's pane are
 * drawn, so that a case can type where the user does. The microphone, the speech sensor,
 * the recognizer, the synthesizer, the emulator and the host are fakes, everything else
 * is real.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechEvent } from '../../page/voice-vad.ts'
import { FakeSocket } from './terminal-socket.ts'

/** One microphone the page opened. */
interface FakeMic {
  deviceId: string | undefined
  stopped: boolean
  muted: boolean
  frame: (frame: Float32Array) => void
  unplug: () => void
}

/** What becomes of a microphone that is asked for. */
type Outcome = 'missing' | 'refused' | Promise<void>

const rig = vi.hoisted(() => ({
  mics: [] as unknown[],
  /** What becomes of the next ones; opened when it says nothing. */
  outcomes: [] as unknown[],
  events: [] as unknown[],
  recognizers: [] as { track: unknown; hear: (text: string) => void; isOver: boolean }[],
  terms: [] as { type: (data: string) => void }[],
}))
const mics = (): FakeMic[] => rig.mics as FakeMic[]
const mic = (at: number): FakeMic => {
  const found = mics()[at]
  if (found === undefined) throw new Error(`no microphone ${at}`)
  return found
}
const open = (): FakeMic[] => mics().filter(one => !one.stopped)

vi.mock('../../page/voice-capture.ts', () => ({
  startPcmCapture: () => Promise.reject(new Error('unused')),
  openLiveMic: async (deviceId: string | undefined, onFrame: (frame: Float32Array) => void, onEnded: () => void) => {
    const made: FakeMic = { deviceId, stopped: false, muted: false, frame: onFrame, unplug: onEnded }
    const outcome = rig.outcomes.shift() as Outcome | undefined
    if (outcome === 'missing') throw Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' })
    if (outcome === 'refused') throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
    rig.mics.push(made)
    await outcome
    return {
      track: { id: 'track', label: 'Headset' }, deviceId, fellBack: false,
      setMuted: (on: boolean) => { made.muted = on },
      health: () => ({ muted: false, running: true }),
      resume: () => undefined,
      stop: () => { made.stopped = true },
    }
  },
}))

vi.mock('../../page/voice-vad.ts', async original => ({
  ...await original<typeof import('../../page/voice-vad.ts')>(),
  openSpeechSensor: () => Promise.resolve({
    bargeIn: true, push: () => Promise.resolve((rig.events.shift() ?? null) as SpeechEvent | null), reset: () => undefined,
  }),
}))

vi.mock('../../page/voice-browser-recognizer.ts', () => ({
  browserRecognizerConstructor: () => class {
    onresult: ((event: unknown) => void) | null = null
    mine: { isOver: boolean } | undefined
    start(track: unknown): void {
      this.mine = rig.recognizers[rig.recognizers.push({
        track, isOver: false,
        hear: (text) => {
          this.onresult?.({ results: { length: 1, item: () => ({ isFinal: true, item: () => ({ transcript: text }) }) } })
        },
      }) - 1]
    }

    stop(): void { /* its end changes nothing here */ }
    abort(): void { if (this.mine !== undefined) this.mine.isOver = true }
  },
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options = {}
    unicode = { activeVersion: '6' }
    modes = { bracketedPasteMode: false }
    buffer = { active: { length: 0, viewportY: 0, baseY: 0, getLine: () => undefined } }
    rows = 40
    cols = 120
    loadAddon(): void { /* the addons are stubbed to nothing */ }
    open(host: HTMLElement): void { host.append(document.createElement('textarea')) }
    attachCustomKeyEventHandler(): void { /* no case presses a chord */ }
    onData(type: (data: string) => void): void { rig.terms.push({ type }) }
    onScroll(): { dispose: () => void } { return { dispose: () => undefined } }
    reset(): void { /* nothing is on it */ }
    write(_chunk: string, done?: () => void): void { done?.() }
    dispose(): void { /* nothing is held */ }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void { /* the mock terminal is already sized */ } } }))
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class { activate(): void { /* unused */ } } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { activate(): void { /* unused */ } } }))

/** The host's event stream. */
class FakeEventSource {
  static last: FakeEventSource | undefined
  readyState = 1
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()
  constructor(readonly url: string) { if (url.startsWith('/voice-agent/')) FakeEventSource.last = this }
  addEventListener(kind: string, handler: (event: Event) => void): void {
    this.listeners.set(kind, [...this.listeners.get(kind) ?? [], handler])
  }

  close(): void { /* nothing is told after this */ }
  emit(kind: string, data?: unknown): void {
    const event = (data === undefined ? {} : { data: JSON.stringify(data) }) as Event
    for (const handler of this.listeners.get(kind) ?? []) handler(event)
  }
}

/** What the page asked of the host. */
let requests: { route: string; body: unknown }[] = []
/** What the host says of its engines; null while it does not answer. */
let engines: { stt: boolean; tts: boolean } | null
/** Whether Whisper reads what it is sent. */
let reads = true
/** What the app says of who listens; undefined for one that does not. */
let app: { listening: string; whisper: string; whisperOn: string } | undefined
/** What the page said through the browser's voice. */
let spoken: string[] = []

const asked = (route: string): number => requests.filter(one => one.route === route).length
const said = (): unknown[] => requests.filter(one => one.route === '/voice-agent/say').map(one => (one.body as { text: string }).text)

/** Let time pass, inside React's act. */
async function pass(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

type Live = typeof import('../../page/voice-live.ts')
let live: Live
/** Takes voice out of the page. */
let dispose = (): void => undefined

/** Load a page, on which the user presses the headset button or voice starts by itself. */
async function load(how: 'asked' | 'by itself' = 'asked'): Promise<void> {
  save({ startWithPage: how === 'by itself' })
  Reflect.deleteProperty(window, Symbol.for('voice.page'))
  vi.resetModules()
  live = await import('../../page/voice-live.ts')
  const { VoiceDock } = await import('../../page/VoiceDock.tsx')
  const { VoiceWorkerPane } = await import('../../page/VoiceWorkerPane.tsx')
  const { setPanel } = await import('../../page/shell.tsx')
  setPanel('voice')
  render(<><VoiceDock /><VoiceWorkerPane /></>)
  dispose = live.keepLiveVoice()
  if (how === 'asked') act(() => { void live.startLiveVoice() })
  await pass(100)
  act(() => { FakeEventSource.last?.emit('open') })
}

const KEY = 'voice.settings'
/** Change the settings, as the dropdown does. */
function save(patch: object): void {
  const record = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as object
  window.localStorage.setItem(KEY, JSON.stringify({ ...record, ...patch }))
}
async function change(patch: object): Promise<void> {
  const { loadVoiceSettings, saveVoiceSettings } = await import('../../page/voice-settings.ts')
  act(() => { saveVoiceSettings(window.localStorage, { ...loadVoiceSettings(window.localStorage), ...patch }) })
  await pass(100)
}

const NOTICE = 'Whisper is not running, so voice cannot hear you. You can type, and the replies are spoken.'
/** What the column says it is doing, and every notice in it. */
const status = (): (string | null)[] => screen.getAllByRole('status').map(one => one.textContent)
const voiceBox = (): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the voice' })
const workerBox = (): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Claude Code' })

/** What the dot beside it shows. */
const sign = (): string | null | undefined => document.querySelector('.cc-live-dot')?.getAttribute('data-state')

/** Type a message to the voice where the user does, and have it answered. */
async function chat(text: string, turn = 1): Promise<void> {
  if (screen.queryByRole('textbox', { name: 'Message the voice' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Type a message' }))
  fireEvent.change(voiceBox(), { target: { value: text } })
  fireEvent.keyDown(voiceBox(), { key: 'Enter' })
  await pass(100)
  act(() => {
    FakeEventSource.last?.emit('sentence', { turn, index: 0, text: `Answer to ${text}`, source: 'reply' })
    FakeEventSource.last?.emit('turn-end', { turn })
  })
  await pass(100)
}

/** Say something into a microphone, and be quiet for as long as it takes to be sent. */
async function speak(into: FakeMic): Promise<void> {
  const frame = new Float32Array(512).fill(0.2)
  rig.events = [
    { kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }, { kind: 'end', speechMs: 352, silenceMs: 2_000 },
  ]
  for (let at = 0; at < 3; at += 1) {
    into.frame(frame)
    await pass(0)
  }
  await pass(3_000)
}

/** The page as the browser shows it, or does not. */
function show(visibility: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

const json = (body: unknown, code = 200): Response =>
  new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } })

// The first load of the module graph can outlast a case's own time limit on a busy machine.
beforeAll(async () => {
  await import('../../page/VoiceDock.tsx')
  await import('../../page/VoiceWorkerPane.tsx')
}, 60_000)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  Object.assign(rig, { mics: [], outcomes: [], events: [], recognizers: [], terms: [] })
  FakeSocket.all = []
  FakeEventSource.last = undefined
  requests = []
  engines = { stt: false, tts: true }
  reads = true
  app = undefined
  spoken = []
  window.localStorage.clear()
  window.sessionStorage.clear()
  save({ stt: 'local', tts: 'browser' })
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('AudioContext', class {
    resume(): Promise<void> { return Promise.resolve() }
    close(): Promise<void> { return Promise.resolve() }
  })
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    constructor(readonly text: string) {}
    addEventListener(): void { /* the music duck listens here */ }
  })
  vi.stubGlobal('speechSynthesis', {
    speak: (utterance: SpeechSynthesisUtterance) => {
      spoken.push(utterance.text)
      utterance.onstart?.({} as SpeechSynthesisEvent)
      utterance.onend?.({} as SpeechSynthesisEvent)
    },
    cancel: () => undefined, pause: () => undefined, resume: () => undefined, getVoices: () => [],
  })
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true, value: Object.assign(new EventTarget(), { enumerateDevices: () => Promise.resolve([]) }),
  })
  vi.stubGlobal('fetch', (input: string, init?: { body?: unknown }) => {
    const route = input.split('?')[0] ?? ''
    requests.push({ route, body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined })
    if (route === '/voice/status') {
      return engines === null ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(json({ ...engines, voices: [], ttsVoice: '' }))
    }
    if (route === '/app/status') return Promise.resolve(json(app ?? {}))
    if (route === '/app/settings') return Promise.resolve(json({ workFolder: '', ...Object.assign(app ?? {}, requests.at(-1)?.body) }))
    if (route === '/voice/stt') return Promise.resolve(reads ? json({ text: 'Hello there.' }) : json({ error: 'whisper-server is unreachable' }, 502))
    return Promise.resolve(json({ session: 's1', turn: asked('/voice-agent/say'), running: true, ok: true }))
  })
})

afterEach(async () => {
  act(() => {
    void live.stopLiveVoice()
    dispose()
  })
  await pass(1_000)
  cleanup()
  Reflect.deleteProperty(document, 'visibilityState')
  Reflect.deleteProperty(window.navigator, 'mediaDevices')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a start without Whisper', () => {
  it.each(['asked', 'by itself'] as const)('is on at once when it is %s, answers what is typed, and leaves the microphone alone', async (how) => {
    await load(how)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: true, micLost: false, problem: '' })
    expect([status(), sign()]).toEqual([['Not listening', NOTICE], 'deaf'])
    await chat('How are the tests?')
    expect([said(), spoken]).toEqual([['How are the tests?'], ['Answer to How are the tests?']])
    expect(status()).toEqual(['Not listening', NOTICE])
    expect(screen.queryByRole('alert')).toBeNull()
    expect([mics(), asked('/voice/stt')]).toEqual([[], 0])
  })

  it('takes messages for Claude Code, and keys in its terminal', async () => {
    await load('by itself')
    expect(workerBox().disabled).toBe(false)
    fireEvent.change(workerBox(), { target: { value: 'Fix the parser' } })
    fireEvent.keyDown(workerBox(), { key: 'Enter' })
    await pass(100)
    expect(requests.find(one => one.route === '/voice-agent/worker/send')?.body).toMatchObject({ text: 'Fix the parser' })
    act(() => {
      FakeEventSource.last?.emit('worker', { state: 'idle', task: '', activity: '', sessionId: 'abc', cwd: '/w', terminal: { id: 'v1' } })
    })
    await pass(100)
    act(() => { FakeSocket.all.at(-1)?.emit('open') })
    act(() => { rig.terms.at(-1)?.type('/help') })
    await pass(100)
    expect(requests.find(one => one.route === '/terminal/input')?.body).toEqual({ session: 'v1', data: '/help' })
  })

  it('listens by itself once Whisper runs, which can be long after the server', async () => {
    await load('by itself')
    await pass(45_000)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: true, problem: '' })
    expect(mics()).toEqual([])
    engines = { stt: true, tts: true }
    await pass(5_000)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: false, micLost: false, view: { notice: '' } })
    expect([status(), sign()]).toEqual([['Listening'], 'listening'])
    expect(mics()).toMatchObject([{ stopped: false, muted: false }])
    await speak(mic(0))
    expect([asked('/voice/stt'), said()]).toEqual([1, ['Hello there.']])
  })

  it('stays as it is when Whisper never comes, and asks for it now and then', async () => {
    await load('by itself')
    const before = asked('/voice/status')
    await pass(600_000)
    expect(asked('/voice/status') - before).toBe(120)
    expect(status()).toEqual(['Not listening', NOTICE])
    await chat('Still there?')
    expect([live.getLiveVoice().phase, spoken, mics()]).toEqual(['on', ['Answer to Still there?'], []])
  })

  it('does not ask while nobody sees the page, and does at once when somebody does', async () => {
    await load()
    show('hidden')
    const before = asked('/voice/status')
    await pass(60_000)
    expect(asked('/voice/status')).toBe(before)
    engines = { stt: true, tts: true }
    show('visible')
    await pass(100)
    expect(status()).toEqual(['Listening'])
    // It has what it asked for.
    const after = asked('/voice/status')
    show('visible')
    await pass(20_000)
    expect(asked('/voice/status')).toBe(after)
  })

  it('stays muted when it can hear', async () => {
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'Mute mic' }))
    expect(status()).toEqual(['Not listening', NOTICE])
    engines = { stt: true, tts: true }
    await pass(5_000)
    expect(status()).toEqual(['Muted'])
    expect(mics()).toMatchObject([{ stopped: false, muted: true }])
  })

  it('has the microphone that was chosen meanwhile, and opens none for the choice', async () => {
    await load()
    await change({ micDeviceId: 'desk' })
    expect(mics()).toEqual([])
    engines = { stt: true, tts: true }
    await pass(5_000)
    expect(mics()).toMatchObject([{ deviceId: 'desk', stopped: false }])
  })

  it('says one thing at a time when there is no microphone either, and hears one that is connected later', async () => {
    rig.outcomes = ['missing']
    await load()
    expect(status()).toEqual(['Not listening', NOTICE])
    engines = { stt: true, tts: true }
    await pass(5_000)
    expect(status()).toEqual(['No microphone', 'No microphone is connected. You can type, and voice listens again when you connect it.'])
    const devices = window.navigator.mediaDevices
    devices.enumerateDevices = () => Promise.resolve([{ kind: 'audioinput', deviceId: 'headset', label: 'Headset' } as MediaDeviceInfo])
    devices.dispatchEvent(new Event('devicechange'))
    await pass(1_000)
    expect(status()).toEqual(['Listening'])
    await speak(mic(0))
    expect(said()).toEqual(['Hello there.'])
  })

  it('goes on when the browser then refuses the microphone, and says why it does not hear', async () => {
    rig.outcomes = ['refused']
    await load()
    engines = { stt: true, tts: true }
    await pass(5_000)
    expect(live.getLiveVoice()).toMatchObject({
      phase: 'on', noWhisper: false, micLost: true, view: { notice: 'The microphone would not open (Microphone access denied).' },
    })
    await chat('Never mind.')
    expect(spoken).toEqual(['Answer to Never mind.'])
  })

  it('hears through the browser’s recognizer once that is chosen', async () => {
    await load()
    await change({ stt: 'browser' })
    expect(status()).toEqual(['Listening'])
    expect([mics().length, rig.recognizers.length]).toEqual([1, 1])
    expect(rig.recognizers[0]?.track).toMatchObject({ id: 'track' })
    const before = asked('/voice/status')
    await pass(20_000)
    expect([asked('/voice/status'), asked('/voice/stt')]).toEqual([before, 0])
  })

  it('leaves nothing behind when it is ended', async () => {
    await load()
    fireEvent.click(screen.getByRole('button', { name: 'End voice' }))
    const before = asked('/voice/status')
    engines = { stt: true, tts: true }
    await pass(20_000)
    show('visible')
    await pass(100)
    expect([live.getLiveVoice().phase, asked('/voice/status'), mics()]).toEqual(['off', before, []])
  })

  it('lets go of a microphone that opens when it is over', async () => {
    const opened = Promise.withResolvers<undefined>()
    rig.outcomes = [opened.promise]
    await load()
    engines = { stt: true, tts: true }
    await pass(5_000)
    expect(mics()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'End voice' }))
    opened.resolve(undefined)
    await pass(100)
    expect([live.getLiveVoice().phase, open()]).toEqual(['off', []])
  })
})

describe('a host that does not say whether Whisper runs', () => {
  it('is waited for by a start nobody pressed for', async () => {
    engines = null
    await load('by itself')
    await pass(3_000)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'starting', noWhisper: false })
    engines = { stt: false, tts: true }
    await pass(4_000)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: true })
  })

  it('is told at once to a user who pressed', async () => {
    engines = null
    await load()
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', problem: expect.stringContaining('The app’s server does not answer') as string })
    expect(mics()).toEqual([])
  })
})

describe('Whisper going away in a session', () => {
  beforeEach(() => { engines = { stt: true, tts: true } })
  /** Its window is closed. */
  const close = (): void => {
    engines = { stt: false, tts: true }
    reads = false
  }

  it('ends nothing: the microphone is closed, that is said once, and typing goes on', async () => {
    await load()
    close()
    await speak(mic(0))
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: true, view: { notice: '' } })
    expect([status(), open(), asked('/voice/stt')]).toEqual([['Not listening', NOTICE], [], 1])
    await chat('Hello?')
    await pass(60_000)
    expect([said(), spoken, asked('/voice/stt'), mics().length]).toEqual([['Hello?'], ['Answer to Hello?'], 1, 1])
  })

  it('is over when it runs again, with the microphone as muted as it was', async () => {
    await load()
    close()
    await speak(mic(0))
    fireEvent.click(screen.getByRole('button', { name: 'Mute mic' }))
    engines = { stt: true, tts: true }
    reads = true
    await pass(5_000)
    expect([status(), open()]).toEqual([['Muted'], [mic(1)]])
    expect(mic(1).muted).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Unmute mic' }))
    await speak(mic(1))
    expect(said()).toEqual(['Hello there.'])
  })

  it('is not what a single failure is', async () => {
    await load()
    reads = false
    await speak(mic(0))
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: false })
    expect(live.getLiveVoice().view.notice).toContain('whisper-server is unreachable')
    expect(open()).toEqual([mic(0)])
  })

  it('leaves no microphone open that was being opened then', async () => {
    await load()
    const opened = Promise.withResolvers<undefined>()
    rig.outcomes = [opened.promise]
    await change({ micDeviceId: 'desk' })
    expect(mics()).toHaveLength(2)
    close()
    await speak(mic(0))
    opened.resolve(undefined)
    await pass(100)
    expect([status(), open()]).toEqual([['Not listening', NOTICE], []])
    engines = { stt: true, tts: true }
    await pass(5_000)
    expect(open()).toMatchObject([{ deviceId: 'desk' }])
  })

  it('takes the place of a microphone that was gone already', async () => {
    await load()
    close()
    // The end of the utterance is on its way when the headset is unplugged.
    const frame = new Float32Array(512).fill(0.2)
    rig.events = [{ kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }]
    for (let at = 0; at < 2; at += 1) {
      mic(0).frame(frame)
      await pass(0)
    }
    act(() => { mic(0).unplug() })
    await pass(3_000)
    expect(status()).toEqual(['Not listening', NOTICE])
    engines = { stt: true, tts: true }
    reads = true
    await pass(5_000)
    expect(status()).toEqual(['Listening'])
  })
})

describe('a user who only types', () => {
  /** Whisper as the app has it, and whether it runs. */
  const whisper = (listening: string, state: string): void => {
    app = { listening, whisper: state, whisperOn: 'card' }
    engines = { stt: state === 'running', tts: true }
  }
  /** Choose who listens, as the switch does. The server ends Whisper or starts it, which takes a while. */
  const choose = async (listener: 'whisper' | 'browser' | 'none'): Promise<void> => {
    const { chooseListener } = await import('../../page/who-listens.ts')
    whisper(listener, listener === 'whisper' ? 'starting' : 'off')
    act(() => { void chooseListener(listener) })
    await pass(100)
  }
  const stt = (): unknown => (JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as { stt?: string }).stt

  it.each(['asked', 'by itself'] as const)('begins without a microphone when it is %s, is answered aloud, and is not told all the time', async (how) => {
    whisper('none', 'off')
    await load(how)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', typesOnly: true, problem: '' })
    expect([status(), sign(), stt()]).toEqual([['Typing only'], 'deaf', 'none'])
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Mute mic' }).disabled).toBe(true)
    await chat('How are the tests?')
    // Whatever else runs: it is not asked for.
    engines = { stt: true, tts: true }
    const before = asked('/voice/status')
    await pass(60_000)
    expect([said(), spoken, asked('/voice/status') - before]).toEqual([['How are the tests?'], ['Answer to How are the tests?'], 0])
    expect([mics(), rig.recognizers, asked('/voice/stt')]).toEqual([[], [], 0])
  })

  it('has the microphone closed at once when Whisper is switched off, also during a reply, and is heard again in the same talk', async () => {
    whisper('whisper', 'running')
    await load()
    await speak(mic(0))
    expect([status(), said()]).toEqual([['Thinking'], ['Hello there.']])
    await choose('none')
    expect([open(), stt()]).toEqual([[], 'none'])
    act(() => { FakeEventSource.last?.emit('sentence', { turn: 1, index: 0, text: 'Hello.', source: 'reply' }) })
    act(() => { FakeEventSource.last?.emit('turn-end', { turn: 1 }) })
    await pass(100)
    expect([spoken, status()]).toEqual([['Hello.'], ['Typing only']])
    await chat('Go on.', 2)

    await choose('whisper')
    const starting = 'Whisper is starting, and voice hears you as soon as it runs. You can type until then.'
    expect([status(), open(), stt()]).toEqual([['Not listening', starting], [], 'local'])
    await pass(20_000)
    expect(open()).toEqual([])
    whisper('whisper', 'running')
    await pass(1_100)
    expect([status(), open().length]).toEqual([['Listening'], 1])
    await speak(mic(1))
    expect([said().at(-1), asked('/voice-agent/start')]).toEqual(['Hello there.', 1])
  })

  it('has the browser’s recognizer ended as well, which does not begin again by itself', async () => {
    whisper('browser', 'off')
    await load()
    expect([open().length, rig.recognizers.map(one => one.isOver)]).toEqual([1, [false]])
    await choose('none')
    expect([open(), rig.recognizers.map(one => one.isOver), status()]).toEqual([[], [true], ['Typing only']])
    // Whisper is chosen and never comes.
    await choose('whisper')
    await pass(60_000)
    expect([open(), rig.recognizers.length]).toEqual([[], 1])
    await choose('browser')
    expect([open().length, rig.recognizers.map(one => one.isOver), status()]).toEqual([1, [true, false], ['Listening']])
  })

  it('ends with what was chosen last, also while a microphone is being opened', async () => {
    whisper('none', 'off')
    await load()
    const opened = Promise.withResolvers<undefined>()
    rig.outcomes = [opened.promise]
    await choose('whisper')
    whisper('whisper', 'running')
    await pass(1_100)
    expect(mics()).toMatchObject([{ stopped: false }])
    await choose('none')
    opened.resolve(undefined)
    await pass(100)
    expect([open(), status()]).toEqual([[], ['Typing only']])

    for (const listener of ['whisper', 'none', 'whisper'] as const) await choose(listener)
    whisper('whisper', 'running')
    await pass(1_100)
    expect([open().length, status()]).toEqual([1, ['Listening']])
    for (const listener of ['none', 'whisper', 'none'] as const) await choose(listener)
    whisper('none', 'off')
    await pass(20_000)
    expect([open(), status(), stt()]).toEqual([[], ['Typing only'], 'none'])
  })

  it('goes by what is chosen in another tab at once, and in another browser soon, also while nobody sees the page', async () => {
    whisper('whisper', 'running')
    await load()
    expect(open()).toHaveLength(1)
    save({ stt: 'none' })
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: window.localStorage.getItem(KEY) })) })
    expect(open()).toEqual([])
    save({ stt: 'local' })
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: window.localStorage.getItem(KEY) })) })
    await pass(100)
    expect(open()).toHaveLength(1)
    show('hidden')
    whisper('none', 'off')
    await pass(5_100)
    expect([open(), stt()]).toEqual([[], 'none'])
  })
})
