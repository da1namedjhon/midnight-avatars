// @vitest-environment jsdom
/**
 * A live session whose microphone goes dead without its device going away, as it does on
 * the iPhone when another face is chosen: what the page does about it by itself, and when it leaves the
 * microphone alone. When it counts as dead is in `voice-live-mic-watch.client.spec.ts`.
 * The microphone, the speech sensor and the host are fakes; the session, the watch and the face's
 * state are real. The session is module state, so each case imports a fresh module graph.
 * With the same fakes it shows that the avatar's murmur, which is in `voice-live-turn.client.spec.ts`, reaches the speaker and the record.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceInfo, FaceStatus } from '../../page/voice-face-host.ts'
import type { SpeechEvent } from '../../page/voice-vad.ts'

/** One microphone the page opened, or tried to. */
interface FakeMic {
  deviceId: string | undefined
  stopped: boolean
  /** The user's mute; undefined until the page says. */
  muted: boolean | undefined
  /** How the browser has it. */
  health: { muted: boolean; running: boolean }
  /** How often its context was resumed. */
  resumes: number
  track: EventTarget
  frame: (frame: Float32Array) => void
  unplug: () => void
}

const rig = vi.hoisted(() => ({
  mics: [] as unknown[],
  /** What becomes of the next ones that are asked for; opened when it says nothing. */
  outcomes: [] as ('refused' | 'missing' | 'default' | 'never' | Promise<void>)[],
  /** What resuming does. */
  onResume: (): void => undefined,
  /** Called as one is asked for. */
  onOpen: (): void => undefined,
  /** What the sensor makes of each frame. */
  push: (_frame: Float32Array): Promise<unknown> => Promise.resolve(null),
  resets: 0,
  remote: true,
}))
const mics = (): FakeMic[] => rig.mics as FakeMic[]
const mic = (at: number): FakeMic => {
  const found = mics()[at]
  if (found === undefined) throw new Error(`no microphone ${at}`)
  return found
}

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => rig.remote }))

vi.mock('../../page/voice-capture.ts', () => ({
  startPcmCapture: () => Promise.reject(new Error('unused')),
  openLiveMic: async (deviceId: string | undefined, onFrame: (frame: Float32Array) => void, onEnded: () => void) => {
    const made: FakeMic = {
      deviceId, stopped: false, muted: undefined, health: { muted: false, running: true }, frame: onFrame, unplug: onEnded,
      resumes: 0, track: Object.assign(new EventTarget(), { id: 'track', label: 'iPhone Microphone' }),
    }
    rig.mics.push(made)
    rig.onOpen()
    const outcome = rig.outcomes.shift()
    if (outcome === 'refused') throw Object.assign(new Error('no'), { name: 'NotReadableError' })
    if (outcome === 'missing') throw Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' })
    if (outcome === 'never') await new Promise(() => undefined)
    if (outcome instanceof Promise) await outcome
    return {
      track: made.track,
      deviceId: outcome === 'default' ? undefined : deviceId,
      fellBack: outcome === 'default',
      setMuted: (on: boolean) => { made.muted = on },
      health: () => made.stopped ? { muted: false, running: false } : made.health,
      resume: () => {
        made.resumes += 1
        rig.onResume()
      },
      stop: () => { made.stopped = true },
    }
  },
}))

vi.mock('../../page/voice-vad.ts', async original => ({
  ...await original<typeof import('../../page/voice-vad.ts')>(),
  openSpeechSensor: () => Promise.resolve({
    bargeIn: true, push: (frame: Float32Array) => rig.push(frame), reset: () => { rig.resets += 1 },
  }),
}))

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

const FRAME_MS = 100
const VOICE = new Float32Array(512).fill(0.2)
const ROOM = new Float32Array(512).fill(1e-4)
const NOTHING = new Float32Array(512)
const HELPLESS = 'The microphone does not answer. Mute and unmute it to try again.'

let requests: { route: string; header: unknown }[] = []

/** The microphone in use delivers nothing but zeros, though the browser says that it is well. */
let silent: FakeMic | null = null

/** Let time pass, with a frame of the room from every microphone that is open and well. */
async function pass(ms: number, sound = ROOM): Promise<void> {
  for (let at = 0; at < ms; at += FRAME_MS) {
    await vi.advanceTimersByTimeAsync(FRAME_MS)
    for (const one of mics()) {
      if (!one.stopped && one.health.running) one.frame(one.health.muted || one.muted === true || one === silent ? NOTHING : sound)
    }
  }
}

type Live = typeof import('../../page/voice-live.ts')
interface Page { live: Live; choose: (id: string) => void }
let page: Page | null = null

/** A session that is on, with one face shown. */
async function talking(): Promise<Page> {
  vi.resetModules()
  const live = await import('../../page/voice-live.ts')
  const { pageFace } = await import('../../page/voice-face.ts')
  const faces = ['red', 'blue'].map((id): FaceInfo => ({
    id, kind: 'video', width: 2, height: 2, frames: 9, head: undefined, lids: undefined, moods: [], version: 1, hd: false, hdLids: undefined, voice: '', effect: '', persona: '', named: null,
  }))
  const choose = (selected: string): void => {
    const status: FaceStatus = {
      shown: true, remembers: false, state: 'ready', message: '', selected, faces, preparing: null, problem: '',
    }
    pageFace.adopt(status)
  }
  page = { live, choose }
  void live.startLiveVoice()
  await pass(500)
  expect(live.getLiveVoice().phase).toBe('on')
  FakeEventSource.last?.emit('open')
  choose('red')
  await pass(1_000)
  return page
}

/** Say something into a microphone, and be quiet for as long as it takes to be sent. */
async function speak(into: FakeMic): Promise<void> {
  const events: SpeechEvent[] = [
    { kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }, { kind: 'end', speechMs: 352, silenceMs: 2_000 },
  ]
  for (const event of events) {
    rig.push = () => Promise.resolve(event)
    into.frame(VOICE)
    await vi.advanceTimersByTimeAsync(0)
  }
  rig.push = () => Promise.resolve(null)
  await pass(3_000)
}

/** How many utterances were sent. */
const said = (): number => requests.filter(one => one.route === '/voice-agent/say').length
/** What the record was told of the microphone. */
const micLines = (): unknown[] => requests
  .flatMap(({ header }) => (header as { lines?: { kind: string }[] } | null)?.lines ?? [])
  .filter(line => line.kind === 'mic')

const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  Object.assign(rig, {
    mics: [], outcomes: [], onOpen: () => undefined, onResume: () => undefined, push: () => Promise.resolve(null), resets: 0, remote: true,
  })
  requests = []
  silent = null
  page = null
  window.localStorage.clear()
  window.sessionStorage.clear()
  // As on the phone, where nothing else can be chosen.
  window.localStorage.setItem('voice.settings', JSON.stringify({ stt: 'local' }))
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('AudioContext', class {
    resume(): Promise<void> { return Promise.resolve() }
    close(): Promise<void> { return Promise.resolve() }
  })
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true, value: Object.assign(new EventTarget(), { enumerateDevices: () => Promise.resolve([]) }),
  })
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const route = input.split('?')[0] ?? ''
    const header = new Headers(init?.headers).get('x-voice-record')
    requests.push({ route, header: header === null ? null : JSON.parse(header) as unknown })
    if (route === '/voice/status') return Promise.resolve(json({ stt: true, tts: true, voices: [], ttsVoice: '' }))
    if (route === '/voice/stt') return Promise.resolve(json({ text: 'Hello there.' }))
    if (route.startsWith('/voice-agent/')) return Promise.resolve(json({ session: 's1', turn: 1, running: true, taken: false }))
    return Promise.reject(new Error('not here'))
  })
})

afterEach(async () => {
  void page?.live.stopLiveVoice()
  await vi.advanceTimersByTimeAsync(1_000)
  Reflect.deleteProperty(document, 'visibilityState')
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a microphone that goes dead while another face is chosen', () => {
  it('is opened again without a touch, is heard, and the record says so', async () => {
    const { live, choose } = await talking()
    choose('blue')
    await pass(500)
    mic(0).health.muted = true
    await pass(5_000)
    expect(mics().map(one => one.stopped)).toEqual([true, false])
    expect(mic(1).muted).toBe(false)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false, view: { notice: '' } })
    await speak(mic(1))
    expect(said()).toBe(1)
    expect(micLines()).toEqual([
      { kind: 'mic', turn: 0, why: 1, how: 4, dead: expect.any(Number) as number, face: expect.any(Number) as number, ago: expect.any(Number) as number },
    ])
  })

  it('goes on with the same one when that comes back, and the new one is not needed', async () => {
    const { choose } = await talking()
    choose('blue')
    mic(0).health.muted = true
    await pass(1_700)
    mic(0).health.muted = false
    await pass(10_000)
    expect(mics()).toHaveLength(1)
    await speak(mic(0))
    expect(said()).toBe(1)
    expect(micLines()).toMatchObject([{ why: 1, how: 2 }])
  })

  it('lets go of the device first when it seems well but has no sound', async () => {
    const { choose } = await talking()
    choose('blue')
    silent = mic(0)
    let wasStopped: boolean | undefined
    rig.onOpen = () => { wasStopped = mic(0).stopped }
    await pass(10_000)
    expect(mics()).toHaveLength(2)
    expect(wasStopped).toBe(true)
    await speak(mic(1))
    expect(said()).toBe(1)
    expect(micLines()).toMatchObject([{ why: 4, how: 4 }])
  })

  it('still sends what was being said when it died', async () => {
    const { choose } = await talking()
    rig.push = () => Promise.resolve({ kind: 'start', speechMs: 320 })
    mic(0).frame(VOICE)
    await vi.advanceTimersByTimeAsync(0)
    rig.push = () => Promise.resolve(null)
    await pass(1_000, VOICE)
    choose('blue')
    mic(0).health.running = false
    await pass(8_000)
    expect(said()).toBe(1)
  })

  it('stays muted when the user has muted it, and is not opened again', async () => {
    const { live, choose } = await talking()
    live.toggleLiveMute()
    choose('blue')
    mic(0).health.muted = true
    await pass(30_000)
    expect(mics()).toHaveLength(1)
    expect(mic(0).muted).toBe(true)
    // It is seen to once the user wants to be heard.
    live.toggleLiveMute()
    await pass(5_000)
    expect(mics().map(one => one.stopped)).toEqual([true, false])
  })

  it('stays muted when the user mutes it while it is being opened', async () => {
    const { live, choose } = await talking()
    const opening = Promise.withResolvers<undefined>()
    rig.outcomes = [opening.promise]
    choose('blue')
    mic(0).health.muted = true
    await pass(5_000)
    live.toggleLiveMute()
    opening.resolve(undefined)
    await pass(1_000)
    expect(mics().map(one => [one.stopped, one.muted])).toEqual([[true, true], [false, true]])
    expect(live.getLiveVoice().view.muted).toBe(true)
  })

  it('is left alone when it is only quiet', async () => {
    const { choose } = await talking()
    choose('blue')
    await pass(90_000)
    expect(mics()).toHaveLength(1)
    expect(micLines()).toEqual([])
  })

  it.each([
    ['on the PC', false, 'blue'],
    ['while the face stays the same', true, 'red'],
  ])('is left alone without a sound %s', async (_when, remote, face) => {
    rig.remote = remote
    const { choose } = await talking()
    choose(face)
    silent = mic(0)
    await pass(30_000)
    expect(mics()).toHaveLength(1)
  })

  it('is opened twice at most when that does not work, the user is told, and their mute tries it again', async () => {
    const { live, choose } = await talking()
    rig.outcomes = ['refused', 'refused', 'refused', 'refused']
    choose('blue')
    mic(0).health.muted = true
    await pass(120_000)
    expect(mics()).toHaveLength(3)
    // It may still come back by itself, so it was not let go of.
    expect(mic(0).stopped).toBe(false)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false, view: { notice: HELPLESS } })
    live.toggleLiveMute()
    await pass(1_000)
    expect(live.getLiveVoice().view.notice).toBe('')
    live.toggleLiveMute()
    await pass(120_000)
    expect(mics()).toHaveLength(5)
  })

  it('leaves another notice in its place when it comes back late', async () => {
    const { live, choose } = await talking()
    rig.outcomes = ['refused', 'refused']
    choose('blue')
    mic(0).health.muted = true
    await pass(30_000)
    FakeEventSource.last?.emit('error', { message: 'Something else.', fatal: false })
    mic(0).health.muted = false
    await pass(2_000)
    expect(live.getLiveVoice().view.notice).toBe('Something else.')
  })

  it('is given up when it takes too long, and one that opens after that is let go of', async () => {
    const { choose } = await talking()
    const opening = Promise.withResolvers<undefined>()
    rig.outcomes = [opening.promise, 'never']
    choose('blue')
    mic(0).health.muted = true
    await pass(17_000)
    expect(mics()).toHaveLength(2)
    await pass(8_000)
    expect(mics()).toHaveLength(3)
    opening.resolve(undefined)
    await pass(500)
    expect(mics().map(one => one.stopped)).toEqual([false, true, false])
  })
})

describe('a microphone that the phone takes away in the middle of a talk', () => {
  /** The browser mutes the track or unmutes it, and says so. */
  const turn = (muted: boolean): void => {
    mic(0).health.muted = muted
    mic(0).track.dispatchEvent(new Event(muted ? 'mute' : 'unmute'))
  }
  /** One frame of the user's voice, and what the sensor makes of it. */
  const voice = async (event: SpeechEvent): Promise<void> => {
    rig.push = () => Promise.resolve(event)
    mic(0).frame(VOICE)
    await vi.advanceTimersByTimeAsync(0)
    rig.push = () => Promise.resolve(null)
  }
  /** The user is speaking when it goes, and it is back after so long. */
  const speakInto = async (ms: number): Promise<void> => {
    await voice({ kind: 'start', speechMs: 32 })
    await voice({ kind: 'speech', speechMs: 640 })
    rig.onResume = () => { setTimeout(() => { turn(false) }, ms) }
    turn(true)
    await pass(200)
    await voice({ kind: 'end', speechMs: 640, silenceMs: 200 })
    await pass(ms - 200)
  }

  it('is resumed at once, and a short moment without it shows nowhere', async () => {
    const { live } = await talking()
    const shown: string[] = []
    const forget = live.subscribeLiveVoice(() => { shown.push(JSON.stringify(live.getLiveVoice())) })
    const { resets } = rig
    turn(true)
    expect(mic(0).resumes).toBe(1)
    await pass(200)
    turn(false)
    await pass(20_000)
    forget()
    expect(shown).toEqual([])
    expect(rig.resets).toBe(resets)
    expect([mics().length, mic(0).resumes]).toEqual([1, 1])
    await speak(mic(0))
    expect(micLines()).toEqual([])
  })

  it('leaves the sentence whole when it is soon back, and says that a moment of it is missing', async () => {
    window.localStorage.setItem('voice.settings', JSON.stringify({ stt: 'local', pause: 'normal' }))
    const { live } = await talking()
    await speakInto(700)
    await voice({ kind: 'start', speechMs: 32 })
    await voice({ kind: 'speech', speechMs: 96 })
    await voice({ kind: 'end', speechMs: 96, silenceMs: 200 })
    expect(live.getLiveVoice().view.notice).toBe('')
    await pass(3_000)
    expect(said()).toBe(1)
    expect(live.getLiveVoice().view.notice).toBe('I missed a moment of that.')
    expect(mics()).toHaveLength(1)
    await speak(mic(0))
    expect(live.getLiveVoice().view.notice).toBe('')
    expect(micLines()).toEqual([{ kind: 'mic', turn: 0, why: 1, how: 2, dead: 700, ago: expect.any(Number) as number }])
  })

  it('is said to be silent when it is gone for five seconds, is not opened again, and is there as soon as the phone gives it back', async () => {
    const { live } = await talking()
    turn(true)
    await pass(5_000)
    expect(live.getLiveVoice().view.notice).toBe(HELPLESS)
    turn(false)
    await pass(200)
    expect(live.getLiveVoice().view.notice).toBe('')
    await speak(mic(0))
    expect([said(), mics().length]).toEqual([1, 1])
    expect(micLines()).toMatchObject([{ why: 1, how: 0 }, { why: 1, how: 1 }])
  })

  it('is left alone while nobody sees the page', async () => {
    await talking()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    turn(true)
    await pass(5_000)
    expect([mics().length, mic(0).resumes]).toEqual([1, 0])
  })

  it('says nothing of that when the user may have finished', async () => {
    const { live } = await talking()
    await speakInto(700)
    await pass(3_000)
    expect([said(), live.getLiveVoice().view.notice]).toEqual([1, ''])
  })

  it('is left alone on the PC until it has lasted, and nothing is said of a moment', async () => {
    rig.remote = false
    const { live } = await talking()
    turn(true)
    await pass(900)
    expect(mic(0).resumes).toBe(0)
    turn(false)
    await pass(5_000)
    turn(true)
    await pass(1_700)
    expect(mic(0).resumes).toBe(1)
    turn(false)
    await pass(2_000)
    await speak(mic(0))
    expect(micLines()).toMatchObject([{ why: 1, how: 2 }])
    expect(live.getLiveVoice().view.notice).toBe('')
  })
})

describe('a microphone that the phone gives back muted', () => {
  it('is opened again without a touch when the page is seen again, and with a touch of the app once it was given up', async () => {
    const { live } = await talking()
    Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: true })
    const forget = live.keepLiveVoice()
    const turn = async (to: string): Promise<void> => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: to })
      document.dispatchEvent(new Event('visibilitychange'))
      await pass(500)
    }
    await turn('hidden')
    expect(mic(0).stopped).toBe(true)
    // So are the ones after it.
    rig.onOpen = () => { mic(mics().length - 1).health.muted = true }
    await turn('visible')
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false })
    await pass(20_000)
    expect([mics().length, live.getLiveVoice().phase, live.getLiveVoice().view.notice]).toEqual([4, 'on', HELPLESS])
    rig.onOpen = () => undefined
    window.dispatchEvent(new Event('pointerdown'))
    await pass(6_000)
    expect(mics().map(one => one.stopped)).toEqual([true, true, true, true, false])
    expect(live.getLiveVoice().view.notice).toBe('')
    await speak(mic(4))
    expect(said()).toBe(1)
    Reflect.deleteProperty(window.navigator, 'standalone')
    forget()
  })
})

describe('a microphone that is really gone', () => {
  it('is waited for as any that was unplugged, and nothing else is opened', async () => {
    const { live, choose } = await talking()
    choose('blue')
    mic(0).unplug()
    await pass(60_000)
    expect(mics()).toHaveLength(1)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: true, view: { notice: '' } })
    expect(micLines()).toEqual([])
  })

  it('counts as lost when another one answers in its place', async () => {
    window.localStorage.setItem('voice.settings', JSON.stringify({ micDeviceId: 'headset' }))
    const { live, choose } = await talking()
    rig.outcomes = ['default']
    choose('blue')
    mic(0).health.muted = true
    await pass(30_000)
    expect(mics().map(one => [one.deviceId, one.stopped])).toEqual([['headset', true], ['headset', true]])
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: true })
  })

  it('may end just as the new one opens, which then takes its place', async () => {
    const { live, choose } = await talking()
    rig.onOpen = () => { if (mics().length === 2) mic(0).unplug() }
    choose('blue')
    mic(0).health.muted = true
    await pass(10_000)
    expect(mics().map(one => one.stopped)).toEqual([true, false])
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false })
  })
})

describe('a start with no microphone connected', () => {
  const start = async (): Promise<Live> => {
    vi.resetModules()
    const live = await import('../../page/voice-live.ts')
    page = { live, choose: () => undefined }
    void live.startLiveVoice()
    await pass(500)
    return live
  }

  it('is on, takes what is typed, and hears the headset once that is connected', async () => {
    rig.outcomes = ['missing']
    const live = await start()
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: true, problem: '' })
    live.sayToLiveVoice('typed')
    await pass(500)
    expect(said()).toBe(1)

    const devices = window.navigator.mediaDevices
    devices.enumerateDevices = () => Promise.resolve([{ kind: 'audioinput', deviceId: 'headset', label: 'Headset' } as MediaDeviceInfo])
    devices.dispatchEvent(new Event('devicechange'))
    await pass(500)
    expect(mic(1)).toMatchObject({ deviceId: 'headset', stopped: false, muted: false })
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false })
    await speak(mic(1))
    expect(said()).toBe(2)
  })

  it('still fails, with the reason, when there is one that will not open', async () => {
    rig.outcomes = ['refused']
    const live = await start()
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', problem: 'no' })
  })
})

describe('no microphone is opened', () => {
  it.each([
    ['has ended', (live: Live) => { void live.stopLiveVoice() }],
    ['has gone to another page', () => { FakeEventSource.last?.emit('error', { message: 'moved', fatal: true, moved: true }) }],
  ])('once the session %s', async (_what, leave) => {
    const { live, choose } = await talking()
    choose('blue')
    mic(0).health.muted = true
    await pass(1_500)
    leave(live)
    choose('red')
    await pass(60_000)
    expect(live.getLiveVoice().phase).toBe('off')
    expect(mics().map(one => one.stopped)).toEqual([true])
  })

  it('for a session that ends while one is being opened: that one is let go of', async () => {
    const { live, choose } = await talking()
    const opening = Promise.withResolvers<undefined>()
    rig.outcomes = [opening.promise]
    choose('blue')
    mic(0).health.muted = true
    await pass(5_000)
    void live.stopLiveVoice()
    opening.resolve(undefined)
    await pass(1_000)
    expect(mics().map(one => one.stopped)).toEqual([true, true])
  })

  it('while nobody sees the page', async () => {
    rig.remote = false
    await talking()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    mic(0).health.muted = true
    await pass(60_000)
    expect(mics()).toHaveLength(1)
  })
})

describe('frames the page cannot work on', () => {
  it('do not take the later ones with them, and are on record once', async () => {
    await talking()
    rig.push = () => Promise.reject(new Error('broken'))
    await pass(500)
    rig.push = () => Promise.resolve(null)
    await speak(mic(0))
    expect(said()).toBe(1)
    expect(micLines()).toMatchObject([{ why: 5, how: 1, dead: 0 }])
  })

  it('are dropped when they have waited too long, so that what is said now is heard now', async () => {
    await talking()
    const stuck = Promise.withResolvers<null>()
    let pushed = 0
    rig.push = () => {
      pushed += 1
      return stuck.promise
    }
    await pass(10_000)
    expect(pushed).toBe(1)
    stuck.resolve(null)
    await pass(100)
    // Only those of the last three seconds, and the one that comes now.
    expect(pushed).toBeGreaterThan(25)
    expect(pushed).toBeLessThan(35)
    await speak(mic(0))
    expect(said()).toBe(1)
    expect(micLines()).toMatchObject([{ why: 6, how: 1 }])
  })
})

describe('the murmur of the avatar while the user is telling something', () => {
  it('is loaded when the host names it, played softly in a pause, and told to the host', async () => {
    const heard: { src: string; volume: number; played: number }[] = []
    const asked: string[] = []
    Object.assign(URL, { createObjectURL: () => 'blob:mm-hm', revokeObjectURL: () => undefined })
    vi.stubGlobal('Audio', class {
      src = ''
      volume = 1
      played = 0
      readonly readyState = 4
      constructor() { heard.push(this) }
      play(): Promise<void> {
        this.played += 1
        return Promise.resolve()
      }

      pause(): void { /* it is over by then */ }
    })
    vi.spyOn(Math, 'random').mockReturnValue(0)
    window.localStorage.setItem('voice.settings', JSON.stringify({ stt: 'local', pause: 'normal' }))
    const others = globalThis.fetch as (input: string, init?: RequestInit) => Promise<Response>
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      if (input === '/voice/status') return Promise.resolve(json({ stt: true, tts: true, turn: true, voices: [], ttsVoice: '' }))
      if (input.startsWith('/voice-face/file')) {
        asked.push(input)
        return Promise.resolve(new Response('mm-hm'))
      }
      return input === '/voice/turn' ? Promise.resolve(json({ p: 0.1 })) : others(input, init)
    })
    await talking()
    FakeEventSource.last?.emit('murmur', { avatar: 'red', file: 'mmhm-1.wav' })
    await pass(100)
    // By the page itself: the element alone would be refused.
    expect(asked).toEqual(['/voice-face/file?id=red&name=mmhm-1.wav'])
    expect(heard).toMatchObject([{ src: 'blob:mm-hm', played: 0 }])
    const event = async (next: SpeechEvent, ms: number): Promise<void> => {
      rig.push = () => Promise.resolve(next)
      mic(0).frame(VOICE)
      await vi.advanceTimersByTimeAsync(0)
      rig.push = () => Promise.resolve(null)
      await pass(ms)
    }
    await event({ kind: 'start', speechMs: 64 }, 9_000)
    await event({ kind: 'speech', speechMs: 9_064 }, 200)
    await event({ kind: 'end', speechMs: 9_064, silenceMs: 200 }, 6_000)
    expect(heard).toHaveLength(1)
    expect(heard[0]?.played).toBe(1)
    expect(heard[0]?.volume).toBeLessThan(0.34)
    expect(said()).toBe(1)
    expect(requests.flatMap(({ header }) => (header as { lines?: { kind: string }[] } | null)?.lines ?? [])).toMatchObject([{ kind: 'murmured', turn: 0 }])
  })
})
