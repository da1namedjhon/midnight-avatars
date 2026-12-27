// @vitest-environment jsdom
// The phone's page in Light mode while its line loses things: what it says about that, and what becomes of the user's words
// when the page goes out of view before they have arrived. The microphone, the speech sensor and the host are fakes, everything
// else is real.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechEvent } from '../../page/voice-vad.ts'

const rig = vi.hoisted(() => ({ frame: (_frame: Float32Array): void => undefined, events: [] as unknown[] }))

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => true, isRemoteHostname: () => true }))
vi.mock('../../page/voice-capture.ts', () => ({
  startPcmCapture: () => Promise.reject(new Error('unused')),
  openLiveMic: (_device: string | undefined, onFrame: (frame: Float32Array) => void) => {
    rig.frame = onFrame
    return Promise.resolve({
      track: Object.assign(new EventTarget(), { id: 'track', label: 'Phone' }), fellBack: false, setMuted: () => undefined,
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

/** What the line does to a request of a kind; it gets through when nothing is said. `answer lost` reaches the host. */
type Fate = 'lost' | 'hangs' | 'answer lost'

/** The host: one session, which another page can take up, and what the line does on the way there. */
const host = { id: 0, lines: [] as { who: 'you' | 'voice'; text: string }[], fates: {} as Partial<Record<'stt' | 'say', Fate>>, asked: [] as string[] }
const said = (): string[] => host.lines.map(line => line.text)
const asked = (route: string): number => host.asked.filter(one => one === route).length

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const conversation = (): string => JSON.stringify({ lines: host.lines })

class FakeEventSource {
  readyState = 1
  isClosed = false
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()
  constructor(url: string) {
    if (!url.startsWith('/voice-agent/')) return
    void Promise.resolve().then(() => {
      this.emit('open', '')
      this.emit('conversation', conversation())
    })
  }

  addEventListener(kind: string, handler: (event: Event) => void): void {
    this.listeners.set(kind, [...this.listeners.get(kind) ?? [], handler])
  }

  close(): void { this.isClosed = true }
  private emit(kind: string, data: string): void {
    if (!this.isClosed) for (const handler of this.listeners.get(kind) ?? []) handler({ data } as unknown as Event)
  }
}

/** What the host answers, once a request has got there. */
function answer(route: string, body: Record<string, unknown>): Response {
  switch (route) {
    case '/voice/status': return json({ stt: true, tts: true, voices: [], ttsVoice: '', turn: false, adpcm: true })
    case '/voice/stt': return json({ text: 'Fix the parser.' })
    case '/voice-agent/current': return json({ running: true })
    case '/voice-agent/worker/agent': return json({ error: 'no such agent' }, 404)
    case '/voice-agent/start':
      host.id += 1
      return json({ session: `s${host.id}`, resumed: body['resume'] === true && host.id > 1 })
    case '/voice-agent/stream':
      return new Response(`event: conversation\ndata: ${conversation()}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    case '/voice-agent/say':
      host.lines.push({ who: 'you', text: body['text'] as string })
      return json({ turn: host.lines.length })
    default: return json({ ok: true })
  }
}

async function overTheLine(input: string, init?: RequestInit): Promise<Response> {
  const route = input.split('?')[0] ?? ''
  host.asked.push(route)
  const fate = route === '/voice/stt' ? host.fates.stt : route === '/voice-agent/say' ? host.fates.say : undefined
  if (fate === 'hangs') return new Promise(() => undefined)
  if (fate === 'lost') throw new TypeError('Load failed')
  const answered = answer(route, typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {})
  if (fate === 'answer lost') throw new TypeError('Load failed')
  return Promise.resolve(answered)
}

type Live = typeof import('../../page/voice-live.ts')
let live: Live
let dispose = (): void => undefined
const notice = (): string => live.getLiveVoice().view.notice
const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }

/** Load the phone's page, where the user presses the headset button. */
async function load(lightMode = true): Promise<void> {
  window.localStorage.setItem('voice.settings', JSON.stringify({ lightMode }))
  Reflect.deleteProperty(window, Symbol.for('voice.page'))
  vi.resetModules()
  live = await import('../../page/voice-live.ts')
  dispose = live.keepLiveVoice()
  // The microphone never stands still, which would be told.
  setInterval(() => { rig.frame(new Float32Array(512).fill(0.2)) }, 100)
  void live.startLiveVoice()
  await pass(100)
  expect(live.getLiveVoice()).toMatchObject({ phase: 'on', problem: '' })
}

/** Say something, and be quiet until the pause is over. */
async function speak(): Promise<void> {
  rig.events = [{ kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }, { kind: 'end', speechMs: 352, silenceMs: 600 }]
  await pass(1_800)
}

function show(visibility: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility })
  document.dispatchEvent(new Event('visibilitychange'))
}
/** The page goes out of view for so long, in which the phone lets it do nothing, and the line is good again by then. */
async function leaveFor(ms: number): Promise<void> {
  show('hidden')
  vi.setSystemTime(Date.now() + ms)
  host.fates = {}
  show('visible')
  await pass(2_000)
}

// The first load of the module graph can outlast a case's own time limit on a busy machine.
beforeAll(async () => { await import('../../page/voice-live.ts') }, 60_000)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  Object.assign(rig, { events: [] })
  Object.assign(host, { id: 0, lines: [], fates: {}, asked: [] })
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', overTheLine)
  vi.stubGlobal('AudioContext', class {
    state = 'running'
    destination = {}
    resume(): Promise<void> { return Promise.resolve() }
    close(): Promise<void> { return Promise.resolve() }
    addEventListener(): void { /* it never changes */ }
    removeEventListener(): void { /* as above */ }
    createGain(): unknown { return { gain: { value: 1 }, connect: () => undefined, disconnect: () => undefined } }
  })
})

afterEach(async () => {
  void live.stopLiveVoice()
  dispose()
  await pass(1_000)
  Reflect.deleteProperty(document, 'visibilityState')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('while the line is bad', () => {
  it.each(['stt', 'say'] as const)('says so for as long as something goes again: %s', async (what) => {
    await load()
    host.fates = { [what]: 'lost' }
    await speak()
    await pass(10_000)
    expect([notice(), said()]).toEqual(['The connection is slow. Trying again…', []])
    host.fates = {}
    await pass(5_000)
    expect([notice(), said()]).toEqual(['', ['Fix the parser.']])
  })

  it('tells the user after a minute, and does not take it for Whisper being gone', async () => {
    await load()
    host.fates = { stt: 'lost' }
    await speak()
    const before = asked('/voice/status')
    await pass(90_000)
    expect(notice()).toBe('Couldn’t transcribe that: there was no connection to the PC for more than a minute. Please say it again.')
    expect([live.getLiveVoice().noWhisper, asked('/voice/status') - before]).toEqual([false, 0])
  })

  it.each(['stt', 'say'] as const)('stops trying when voice is ended: %s', async (what) => {
    await load()
    host.fates = { [what]: 'lost' }
    await speak()
    await live.stopLiveVoice()
    const before = host.asked.length
    host.fates = {}
    await pass(120_000)
    expect([said(), host.asked.slice(before).filter(route => route !== '/voice-agent/current')]).toEqual([[], []])
  })
})

describe('what was said just before the page went out of view', () => {
  it.each([
    ['was still being read', { stt: 'hangs' }],
    ['had not reached the host', { say: 'hangs' }],
    ['had reached it, whose answer had not come', { say: 'answer lost' }],
  ] as const)('is sent once when the page is back, if it %s', async (_name, fates) => {
    await load()
    host.fates = fates
    await speak()
    await leaveFor(20_000)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', problem: '', view: { notice: '' } })
    expect([host.id, said()]).toEqual([2, ['Fix the parser.']])
    // And stands there once.
    expect(live.getLiveVoice().view.lines.map(line => line.text)).toEqual(['Fix the parser.'])
  })

  it('is sent although it is the same as what was said before', async () => {
    await load()
    await speak()
    host.fates = { say: 'hangs' }
    await speak()
    await leaveFor(5_000)
    expect(said()).toEqual(['Fix the parser.', 'Fix the parser.'])
  })

  it('is not sent any more after a minute, and the user is told', async () => {
    await load()
    host.fates = { stt: 'hangs' }
    await speak()
    await leaveFor(61_000)
    expect([said(), notice()]).toEqual([[], 'What you said last did not reach the PC. Please say it again.'])
  })

  it('is lost without Light mode, as it always was', async () => {
    await load(false)
    host.fates = { stt: 'hangs' }
    await speak()
    await leaveFor(5_000)
    expect([said(), notice(), host.id]).toEqual([[], '', 2])
  })
})
