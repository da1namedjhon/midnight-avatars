// @vitest-environment jsdom
// The live voice of the whole page while two avatars talk, or three: what is asked of the server, whose name stands at what, and what
// happens when another page has chosen others, when the connection is lost, and when the server knows of one avatar only.
// The microphone, the speech sensor, the recognizer, the synthesizer and the server are played, everything else is real.
import { act, cleanup } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeWav } from '../../page/voice-local.ts'
import type { SpeechEvent } from '../../page/voice-vad.ts'

const rig = vi.hoisted(() => ({
  isPhone: false,
  frame: (_frame: Float32Array): void => undefined,
  events: [] as unknown[],
  hear: (_text: string): void => undefined,
  /** What the server makes of the next words on the phone, which has no recognizer of its own. */
  words: '',
}))

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => rig.isPhone, isRemoteHostname: () => rig.isPhone }))
vi.mock('../../page/voice-capture.ts', () => ({
  startPcmCapture: () => Promise.reject(new Error('unused')),
  openLiveMic: (_device: string | undefined, onFrame: (frame: Float32Array) => void) => {
    rig.frame = onFrame
    return Promise.resolve({
      track: Object.assign(new EventTarget(), { id: 'track', label: 'Headset' }), fellBack: false, setMuted: () => undefined,
      health: () => ({ muted: false, running: true }), resume: () => undefined, stop: () => undefined,
    })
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
    start(): void {
      const said: string[] = []
      rig.hear = (text) => {
        said.push(text)
        this.onresult?.({
          results: { length: said.length, item: (index: number) => ({ isFinal: true, item: () => ({ transcript: said[index] }) }) },
        })
      }
    }

    stop(): void { /* its end changes nothing here */ }
    abort(): void { /* as above */ }
  },
}))

const EVE = { place: 1, avatar: 'eve', voice: 'af_heart' }
const UNA = { place: 2, avatar: 'una', voice: 'am_puck' }
const IDA = { place: 3, avatar: 'ida', voice: 'bf_emma' }
const FACES = [['eve', 'Eve'], ['una', 'Una'], ['ida', 'Ida'], ['max', 'Max']].map(([id, name]) => ({
  id, name, colour: '#b5e0ff', kind: 'image', width: 768, height: 1024, frames: 1,
}))
const TWO = { on: true, second: 'una', voice: 'am_puck', possible: true }
const THREE = { on: true, third: 'ida', voice: 'bf_emma', possible: true }

/** The server: what it knows of the avatars, what it was asked, and what the line does to that. */
const host = {
  selected: 'eve',
  double: TWO as typeof TWO | undefined,
  /** What is chosen for three; undefined for a server that knows of two at the most. */
  triple: undefined as typeof THREE | undefined,
  ids: 0,
  turn: 0,
  lines: [] as object[],
  reply: undefined as object | undefined,
  /** Who answers what the user says; undefined for a server that does not tell. */
  answers: undefined as string | undefined,
  requests: [] as { route: string; body: Record<string, unknown> }[],
  losing: new Map<string, number>(),
  streams: [] as FakeEventSource[],
  /** The stream of the faces; null for one that never opens. */
  faces: null as ReadableStream<Uint8Array> | null,
  /** What the making of speech waits for. */
  slow: Promise.resolve() as Promise<unknown>,
  send(kind: string, data: unknown): void { for (const stream of host.streams) stream.emit(kind, data) },
}
const asked = (route: string): Record<string, unknown>[] => host.requests.filter(one => one.route === route).map(one => one.body)

class FakeEventSource {
  readyState = 1
  private isClosed = false
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()
  constructor(url: string) {
    if (!url.startsWith('/voice-agent/')) return
    host.streams = [this]
    void Promise.resolve().then(() => { this.begin() })
  }

  /** The connection is there, and says how things stand. */
  begin(): void {
    this.emit('open')
    this.emit('conversation', { lines: host.lines, ...host.reply === undefined ? {} : { reply: host.reply } })
  }

  addEventListener(kind: string, handler: (event: Event) => void): void {
    this.listeners.set(kind, [...this.listeners.get(kind) ?? [], handler])
  }

  close(): void { this.isClosed = true }
  emit(kind: string, data?: unknown): void {
    const event = (data === undefined ? {} : { data: JSON.stringify(data) }) as Event
    if (!this.isClosed) for (const handler of this.listeners.get(kind) ?? []) handler(event)
  }
}

const json = (body: unknown): Response => Response.json(body)

async function answer(input: string, init?: RequestInit): Promise<Response> {
  const route = input.split('?')[0]?.replace(/^\//, '') ?? ''
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
  host.requests.push({ route, body })
  const lost = host.losing.get(route) ?? 0
  if (lost > 0) {
    host.losing.set(route, lost - 1)
    throw new TypeError('Load failed')
  }
  if (route === 'voice-face/stream') return host.faces === null ? new Promise(() => undefined) : new Response(host.faces)
  if (route.startsWith('voice-face/')) {
    return json({ shown: true, state: 'off', message: '', selected: host.selected, faces: FACES, preparing: null, problem: '', ...host.double === undefined ? {} : { double: host.double }, ...host.triple === undefined ? {} : { triple: host.triple } })
  }
  // The phone hears and speaks with the server.
  if (route === 'voice/status') return json({ stt: rig.isPhone, tts: rig.isPhone, voices: ['af_heart', 'am_puck'], ttsVoice: 'af_heart', adpcm: true, turn: false })
  if (route === 'voice/stt') return json({ text: rig.words })
  if (route === 'voice/tts') {
    await host.slow
    made.push(body['text'] as string)
    return new Response(encodeWav(new Float32Array(made.length * 1_600), 16_000))
  }
  if (route === 'voice-agent/start') {
    host.ids += 1
    return json({ session: `s${host.ids}`, resumed: body['resume'] === true && host.ids > 1 })
  }
  if (route === 'voice-agent/say') {
    host.turn += 100
    return json({ turn: host.turn, ...host.answers === undefined ? {} : { place: 2, avatar: host.answers } })
  }
  return Promise.resolve(json({ ok: true, running: true }))
}

/** What began to sound, and what ends each piece that still does. */
let spoken: string[]
let sounding: (() => void)[]
/** The sentences the server has spoken for the phone, by the length of their sound. */
let made: string[]

/** The phone's loudspeaker. */
class Loudspeaker {
  currentTime = 0
  state = 'running'
  outputLatency = 0
  readonly destination = {}
  decodeAudioData = (wav: ArrayBuffer): Promise<{ duration: number }> => Promise.resolve({ duration: (wav.byteLength - 44) / 2 / 16_000 })
  resume = (): Promise<void> => Promise.resolve()
  close = (): Promise<void> => Promise.resolve()
  createGain = (): object => ({ gain: { value: 1 }, connect: () => undefined })
  createAnalyser = (): object => ({ fftSize: 0, connect: () => undefined, getFloatTimeDomainData: () => undefined })
  createBufferSource = (): object => {
    const node = {
      buffer: null as { duration: number } | null,
      onended: null as (() => void) | null,
      connect: () => undefined,
      start: (): void => {
        spoken.push(made[Math.round((node.buffer?.duration ?? 0) * 10) - 1] ?? '?')
        sounding.push(() => { node.onended?.() })
      },
      stop: (): void => { sounding = [] },
    }
    return node
  }
}

type Live = typeof import('../../page/voice-live.ts')
let live: Live
/** Which of the two fills the screen, as the page has it. */
let largeFace: typeof import('../../page/voice-face-view.ts').largeFace
let dispose = (): void => undefined
const pass = async (ms = 0): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

/** Load a page and press the headset button there. */
async function talk(settings: object = {}): Promise<void> {
  window.localStorage.setItem('voice.settings', JSON.stringify({ ...rig.isPhone ? {} : { tts: 'browser', stt: 'browser' }, startWithPage: false, ...settings }))
  Reflect.deleteProperty(window, Symbol.for('voice.page'))
  vi.resetModules()
  live = await import('../../page/voice-live.ts')
  ;({ largeFace } = await import('../../page/voice-face-view.ts'))
  dispose = live.keepLiveVoice()
  void live.startLiveVoice()
  await pass(50)
  expect(live.getLiveVoice()).toMatchObject({ phase: 'on', problem: '' })
}
const view = (): ReturnType<Live['getLiveVoice']>['view'] => live.getLiveVoice().view
const names = (): (string | undefined)[][] => view().lines.map(one => [one.by?.name ?? one.who, one.text])

/** One of them says something. */
async function line(turn: number, text: string, by: object, follows?: number): Promise<void> {
  host.send('sentence', { turn, index: 0, text, source: 'reply', ...by, ...follows === undefined ? {} : { follows } })
  host.send('turn-end', { turn, ...follows === undefined ? {} : { follows } })
  await pass()
}
/** The sounding line is over, and the time between two voices goes by. */
async function finish(): Promise<void> {
  act(() => { sounding.shift()?.() })
  await pass(300)
}
/** The user says something. */
async function speak(text: string): Promise<void> {
  rig.events = [{ kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }]
  for (let n = 0; n < 2; n += 1) { rig.frame(new Float32Array(512)); await pass() }
  rig.words = text
  act(() => { rig.hear(text) })
  await pass()
  rig.events = [{ kind: 'end', speechMs: 352, silenceMs: 2_000 }]
  rig.frame(new Float32Array(512))
  await pass(1_500)
}

// The first load of the module graph can outlast a case's own time limit on a busy machine.
beforeAll(async () => { await import('../../page/voice-live.ts') }, 60_000)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  Object.assign(host, { selected: 'eve', double: TWO, triple: undefined, ids: 0, turn: 0, lines: [], reply: undefined, answers: undefined, requests: [], losing: new Map(), streams: [], faces: null, slow: Promise.resolve() })
  Object.assign(rig, { isPhone: false, events: [], words: '', hear: () => undefined })
  spoken = []
  sounding = []
  made = []
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', answer)
  vi.stubGlobal('AudioContext', Loudspeaker)
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    constructor(readonly text: string) {}
    addEventListener(): void { /* the music duck listens here */ }
  })
  vi.stubGlobal('speechSynthesis', {
    speak: (utterance: SpeechSynthesisUtterance) => {
      spoken.push(utterance.text)
      sounding.push(() => { utterance.onend?.({} as SpeechSynthesisEvent) })
      utterance.onstart?.({} as SpeechSynthesisEvent)
    },
    cancel: () => { sounding = [] }, pause: () => undefined, resume: () => undefined, getVoices: () => [],
  })
})

afterEach(async () => {
  await act(async () => { await live.stopLiveVoice() })
  dispose()
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a talk with two avatars', () => {
  it('is what every start offers, a new one and one that is taken over', async () => {
    await talk()
    expect(asked('voice-agent/start')).toEqual([{ resume: true, double: true, triple: true }])
    await act(async () => { await live.stopLiveVoice() })
    await act(async () => { void live.startLiveVoice() })
    await pass(50)
    expect(asked('voice-agent/start').map(one => [one['double'], one['triple']])).toEqual([[true, true], [true, true]])
  })

  it('has every line under its name, and tells the server that each turn sounds', async () => {
    await talk()
    await line(1, 'The lake is quiet.', EVE)
    await line(2, 'It is not.', UNA, 1)
    expect([view().talking, spoken, asked('voice-agent/sounding')]).toEqual(['eve', ['The lake is quiet.'], [{ session: 's1', turn: 1 }]])
    await finish()
    expect([view().talking, view().caption]).toEqual(['una', 'It is not.'])
    await finish()
    expect(names()).toEqual([['Eve', 'The lake is quiet.'], ['Una', 'It is not.']])
    expect(asked('voice-agent/sounding').map(one => one['turn'])).toEqual([1, 2])
    // Nobody has said anything here.
    expect([asked('voice-agent/say'), asked('voice-agent/interrupt')]).toEqual([[], []])
  })

  it('stops for the user, whose words say what was heard of it', async () => {
    await talk()
    await line(1, 'The lake is quiet.', EVE)
    await line(2, 'It is not.', UNA, 1)
    await speak('Wait a moment.')
    expect(asked('voice-agent/interrupt')).toEqual([{ session: 's1', turn: 1 }])
    expect(asked('voice-agent/say')).toMatchObject([{ text: 'Wait a moment.', heard: 'The lake is quiet.', cut: 1, dropped: [2] }])
    expect(spoken).toEqual(['The lake is quiet.'])
    await line(101, 'Yes?', UNA)
    expect(spoken.at(-1)).toBe('Yes?')
  })

  it('goes on without a word about it when the server does not hear that a turn sounds', async () => {
    host.losing.set('voice-agent/sounding', 9)
    await talk()
    await line(1, 'The lake is quiet.', EVE)
    await finish()
    expect([view().notice, live.getLiveVoice().phase]).toEqual(['', 'on'])
  })
})

describe('who the two are', () => {
  /** How often it is asked for while a line is said; as with one avatar that happens as they begin to think. */
  async function looksDuring(turn: number, avatar: string | null): Promise<number> {
    const before = asked('voice-face/status').length
    await line(turn, 'I am new here.', avatar === null ? {} : { ...UNA, avatar }, turn === 1 ? undefined : turn - 1)
    await finish()
    return asked('voice-face/status').length - before
  }

  it('is asked for once more when somebody else speaks than was chosen here, and not again and again', async () => {
    await talk()
    const usual = await looksDuring(1, 'una')
    // Another page has chosen another second.
    host.double = { ...TWO, second: 'ida' }
    expect([await looksDuring(2, 'ida') - usual, names().at(-1)]).toEqual([1, ['Ida', 'I am new here.']])
    expect(await looksDuring(3, 'ida') - usual).toBe(0)
    expect([await looksDuring(4, 'nobody') - usual, await looksDuring(5, 'nobody') - usual]).toEqual([1, 0])
    expect(names().at(-1)).toEqual(['voice', 'I am new here.'])
  })

  it('is asked for when one talks alone although two were chosen here', async () => {
    await talk()
    const usual = await looksDuring(1, 'una')
    host.double = { ...TWO, on: false }
    expect([await looksDuring(2, null) - usual, names().at(-1)]).toEqual([1, ['Eve', 'I am new here.']])
    expect(await looksDuring(3, null) - usual).toBe(0)
  })
})

describe('a talk with three avatars', () => {
  beforeEach(() => { host.triple = THREE })

  it('has the lines of all under their names, one after the other, and tells of each that it sounds', async () => {
    await talk()
    await line(1, 'The lake is quiet.', EVE)
    await line(2, 'It is not.', UNA, 1)
    await line(3, 'It depends.', IDA, 2)
    const heard: unknown[] = []
    for (let turn = 1; turn < 4; turn += 1) {
      heard.push([view().talking, view().caption])
      await finish()
    }
    expect(heard).toEqual([['eve', 'The lake is quiet.'], ['una', 'It is not.'], ['ida', 'It depends.']])
    expect(names()).toEqual([['Eve', 'The lake is quiet.'], ['Una', 'It is not.'], ['Ida', 'It depends.']])
    expect(asked('voice-agent/sounding').map(one => one['turn'])).toEqual([1, 2, 3])
  })

  it('stops for the user, and says of the third what was cut off, or that it was not heard at all', async () => {
    await talk()
    await line(1, 'The lake is quiet.', EVE)
    await line(2, 'It is not.', UNA, 1)
    await line(3, 'It depends.', IDA, 2)
    await finish()
    await speak('Wait a moment.')
    expect(asked('voice-agent/interrupt')).toEqual([{ session: 's1', turn: 2 }])
    expect(asked('voice-agent/say')).toMatchObject([{ text: 'Wait a moment.', heard: 'It is not.', cut: 2, dropped: [3] }])
    host.answers = 'ida'
    await line(101, 'On what?', IDA)
    expect([spoken.at(-1), view().talking]).toEqual(['On what?', 'ida'])
    await speak('On the wind.')
    expect(asked('voice-agent/say').at(-1)).toMatchObject({ heard: 'On what?', cut: 101 })
    expect(live.getLiveVoice().next).toBe('ida')
  })

  it('goes on when the third is another one from one line to the next, whom it asks about once', async () => {
    await talk()
    /** How often it is asked who they are while a line is said. */
    const looks = async (turn: number, text: string, by: object, follows?: number): Promise<number> => {
      const before = asked('voice-face/status').length
      await line(turn, text, by, follows)
      await finish()
      return asked('voice-face/status').length - before
    }
    await looks(1, 'The lake is quiet.', EVE)
    const usual = await looks(2, 'It depends.', IDA, 1)
    host.triple = { ...THREE, third: 'max' }
    const max = { ...IDA, avatar: 'max' }
    expect([await looks(3, 'I am new here.', max, 2), await looks(4, 'So you are.', EVE, 3), await looks(5, 'I still am.', max, 4)]).toEqual([usual + 1, usual, usual])
    expect(names().slice(1)).toEqual([['Ida', 'It depends.'], ['Max', 'I am new here.'], ['Eve', 'So you are.'], ['Max', 'I still am.']])
    expect(asked('voice-agent/start')).toHaveLength(1)
  })

  it('goes on with the two others while the third cannot speak, which is said as the server says it', async () => {
    await talk()
    await line(1, 'It depends.', IDA)
    await finish()
    act(() => { host.send('error', { message: 'The third avatar cannot speak at the moment. The other two go on.', fatal: false }) })
    await pass()
    expect([view().notice, live.getLiveVoice().phase]).toEqual(['The third avatar cannot speak at the moment. The other two go on.', 'on'])
    await line(2, 'The lake is quiet.', EVE)
    await finish()
    await line(3, 'It is not.', UNA, 2)
    await finish()
    expect(names().slice(1)).toEqual([['Eve', 'The lake is quiet.'], ['Una', 'It is not.']])
  })

  it('has the lines of the third, and its reply, when it is found again', async () => {
    host.lines = [{ who: 'voice', text: 'The lake is quiet.', place: 1, avatar: 'eve' }, { who: 'voice', text: 'It depends.', place: 3, avatar: 'ida' }]
    host.reply = { turn: 7, begun: false, place: 3, avatar: 'ida' }
    await talk()
    expect([names(), live.getLiveVoice().next]).toEqual([[['Eve', 'The lake is quiet.'], ['Ida', 'It depends.']], 'ida'])
  })

  it('has the third large in full screen once it has more to say than a remark', async () => {
    await talk()
    largeFace.seats(['eve', 'una', 'ida'])
    await line(1, 'I have thought about that lake for a long time, and it is not as quiet as it looks from up here.', IDA)
    await finish()
    expect(largeFace.view()).toMatchObject({ large: 'ida', beside: ['una', 'eve'] })
  })
})

describe('the view of full screen', () => {
  const LONG = 'I have thought about that lake for a long time, and it is not as quiet as it looks from up here.'

  it('goes over to the other one in the silence before they have more to say than a remark', async () => {
    await talk()
    largeFace.seats(['eve', 'una'])
    const seen: (string | undefined)[] = []
    const over = (): void => { act(() => { sounding.shift()?.() }) }
    await line(1, LONG, EVE)
    await line(2, LONG, UNA, 1)
    seen.push(largeFace.view().large)
    over()
    // Nobody is heard yet.
    expect(spoken).toHaveLength(1)
    seen.push(largeFace.view().large)
    await pass(6_000)
    await line(3, 'Is it not?', EVE, 2)
    await finish()
    seen.push(largeFace.view().large)
    expect(seen).toEqual(['eve', 'una', 'una'])
  })

  it('is not moved by a first short word after the user, also when the same one had the last', async () => {
    await talk()
    largeFace.seats(['eve', 'una'])
    await line(1, 'No.', UNA)
    await finish()
    await speak('Are you sure?')
    await line(100, 'Yes.', UNA)
    await finish()
    expect(largeFace.view().large).toBe('eve')
    await line(101, 'Quite.', UNA, 100)
    expect(largeFace.view().large).toBe('una')
  })
})

describe('who answers next', () => {
  const next = (): (string | undefined)[] => [view().state, live.getLiveVoice().next]

  it('is not known while nothing of the answer is there, and told of it from then on until it is heard', async () => {
    rig.isPhone = true
    await talk()
    await speak('What do you say, Una?')
    expect(next()).toEqual(['thinking', undefined])
    let make = (): void => undefined
    host.slow = new Promise<void>((resolve) => { make = resolve })
    await line(100, 'I say yes.', UNA)
    expect(next()).toEqual(['thinking', 'una'])
    make()
    await pass(50)
    expect([next(), view().talking]).toEqual([['speaking', undefined], 'una'])
    // What waits behind that is no answer to anything that is thought about.
    await line(101, 'I say no.', EVE, 100)
    expect(next()).toEqual(['speaking', undefined])
  })

  it('is told by the server for a reply that it is at work on as the talk is found again', async () => {
    host.reply = { turn: 7, begun: false, avatar: 'una' }
    await talk()
    expect(next()).toEqual(['thinking', 'una'])
    await line(7, 'I say yes.', UNA)
    await finish()
    expect(next()).toEqual(['listening', undefined])
    await speak('And you?')
    expect(next()).toEqual(['thinking', undefined])
  })

  it('is told by the server when it takes what the user says, until something else is said', async () => {
    await talk()
    host.answers = 'una'
    await speak('What do you say, Una?')
    expect(next()).toEqual(['thinking', 'una'])
    await line(100, 'I say yes.', UNA)
    expect(next()).toEqual(['speaking', undefined])
    await finish()
    host.answers = undefined
    await speak('And who else?')
    expect(next()).toEqual(['thinking', undefined])
    // The words of the talk go before what the server has said first.
    await line(200, 'Me.', EVE)
    expect(view().talking).toBe('eve')
  })

  it('is nobody while one talks', async () => {
    host.double = { ...TWO, on: false }
    host.reply = { turn: 7, begun: false }
    await talk()
    expect(next()).toEqual(['thinking', undefined])
  })
})

describe('the stream of the faces', () => {
  /** Has the stream say who has the places behind the first, and gives how often it was asked who they are then. */
  async function openFaces(): Promise<(second: string | null, third?: string | null) => Promise<number>> {
    rig.isPhone = true
    let to: ReadableStreamDefaultController<Uint8Array> | null = null
    host.faces = new ReadableStream<Uint8Array>({ start: (controller) => { to = controller } })
    const tell = async (header: object): Promise<void> => {
      const text = new TextEncoder().encode(JSON.stringify(header))
      const bytes = new Uint8Array(8 + text.length)
      new DataView(bytes.buffer).setUint32(0, text.length, true)
      bytes.set(text, 8)
      to?.enqueue(bytes)
      await pass(10)
    }
    const faceOf = (one: string): object | undefined => FACES.find(face => face.id === one)
    const other = (id: string | null): object | null => id === null ? null : { face: faceOf(id), state: 'ready', message: '' }
    await talk()
    await tell({ type: 'hello', stream: 'f', double: true, triple: true })
    return async (second, third) => {
      const before = asked('voice-face/status').length
      await tell({
        type: 'state', shown: true, state: 'ready', message: '', face: faceOf('eve'), second: other(second),
        ...third === undefined ? {} : { third: other(third) },
      })
      return asked('voice-face/status').length - before
    }
  }

  it('has the status asked for once when it names another second avatar than was chosen here, or none any more', async () => {
    const second = await openFaces()
    expect(await second('una')).toBe(0)
    host.double = { ...TWO, second: 'ida' }
    expect([await second('ida'), await second('ida')]).toEqual([1, 0])
    host.double = { ...TWO, on: false, second: 'ida' }
    expect([await second(null), await second(null)]).toEqual([1, 0])
  })

  it('has it asked for in the same way when the third is another one, or gone, or there again', async () => {
    host.triple = THREE
    const beside = await openFaces()
    expect(await beside('una', 'ida')).toBe(0)
    host.triple = { ...THREE, third: 'max' }
    expect([await beside('una', 'max'), await beside('una', 'max')]).toEqual([1, 0])
    host.triple = { ...THREE, on: false, third: 'max' }
    expect([await beside('una', null), await beside('una', null)]).toEqual([1, 0])
    host.triple = { ...THREE, third: 'max' }
    expect([await beside('una', 'max'), await beside('una', 'max')]).toEqual([1, 0])
  })
})

describe('a talk that is found again', () => {
  const LINES = [{ who: 'voice', text: 'The lake is quiet.', place: 1, avatar: 'eve' }, { who: 'voice', text: 'It is not.', place: 2, avatar: 'una' }]

  it('has its lines under their names, on another page as well', async () => {
    host.lines = LINES
    await talk()
    expect(names()).toEqual([['Eve', 'The lake is quiet.'], ['Una', 'It is not.']])
    // The phone takes it over.
    act(() => { host.send('error', { message: 'moved', fatal: true, moved: true }) })
    await pass(50)
    expect(live.getLiveVoice().phase).toBe('off')
    rig.isPhone = true
    dispose()
    await talk()
    expect(names()).toEqual([['Eve', 'The lake is quiet.'], ['Una', 'It is not.']])
    expect(asked('voice-agent/start').at(-1)).toMatchObject({ resume: true, double: true, triple: true })
  })

  it('goes on after the connection was lost in the middle of an exchange', async () => {
    await talk()
    await line(1, 'The lake is quiet.', EVE)
    host.lines = LINES
    act(() => { host.streams[0]?.emit('error') })
    await pass(100)
    await act(async () => { host.streams[0]?.begin() })
    await finish()
    await line(3, 'I hear it.', EVE, 2)
    await finish()
    expect(names()).toEqual([['Eve', 'The lake is quiet.'], ['Una', 'It is not.'], ['Eve', 'I hear it.']])
    expect(spoken.at(-1)).toBe('I hear it.')
    expect(asked('voice-agent/sounding').map(one => one['turn'])).toContain(3)
  })
})

describe('on the phone in Light mode', () => {
  beforeEach(() => { rig.isPhone = true })

  it('tells the server for certain that a turn sounds, and what the user says once', async () => {
    host.losing.set('voice-agent/sounding', 2)
    await talk({ lightMode: true })
    await line(1, 'The lake is quiet.', EVE)
    await pass(10_000)
    expect(asked('voice-agent/sounding')).toEqual(Array.from({ length: 3 }, () => ({ session: 's1', turn: 1 })))
    await line(2, 'It is not.', UNA, 1)
    await speak('Wait a moment.')
    expect(asked('voice-agent/say')).toMatchObject([{ heard: 'It is not.', cut: 2 }])
    expect(asked('voice-agent/say')).toHaveLength(1)
  })
})

describe('a server that knows of one avatar only', () => {
  it('is asked as before, but for the word that the page can play two', async () => {
    host.double = undefined
    await talk()
    await line(1, 'The lake is quiet.', {})
    expect([names(), view().talking]).toEqual([[['Eve', 'The lake is quiet.']], undefined])
    await speak('Wait a moment.')
    expect(asked('voice-agent/sounding')).toEqual([])
    expect(asked('voice-agent/interrupt')).toEqual([{ session: 's1', turn: 1 }])
    expect(asked('voice-agent/say')).toEqual([{ session: 's1', text: 'Wait a moment.', heard: 'The lake is quiet.' }])
  })
})
