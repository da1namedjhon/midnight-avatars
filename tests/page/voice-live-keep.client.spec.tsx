// @vitest-environment jsdom
/**
 * The live voice session across pages: a reload, another window, a page that comes
 * back, a page whose code is replaced. Each page is a fresh module graph on the same
 * window, and so on the same tab's storage; the host is a fake that keeps its
 * session and hands it over as `voice-agent.ts` describes. The microphone, the
 * recognizer, the synthesizer and the browser's locks are fakes too, everything
 * else is real. Voice starts by itself only in the cases that are about that.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechEvent } from '../../page/voice-vad.ts'
import { passMoment } from './requests-settled.ts'

/** What the fakes recorded, and what a case can make them do. */
const rig = vi.hoisted(() => ({
  mic: { opens: 0, stops: 0, muted: [] as boolean[], deny: false, hang: false },
  onFrame: (_frame: Float32Array): void => undefined,
  onEnded: (): void => undefined,
  events: [] as unknown[],
  hear: (_text: string): void => undefined,
}))

vi.mock('../../page/voice-capture.ts', () => ({
  startPcmCapture: () => Promise.reject(new Error('unused')),
  openLiveMic: (_device: string | undefined, onFrame: (frame: Float32Array) => void, onEnded: () => void) => {
    rig.mic.opens += 1
    if (rig.mic.deny) return Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    if (rig.mic.hang) return new Promise(() => undefined)
    rig.onFrame = onFrame
    rig.onEnded = onEnded
    return Promise.resolve({
      track: Object.assign(new EventTarget(), { id: 'track', label: 'Headset' }), fellBack: false,
      setMuted: (on: boolean) => { rig.mic.muted.push(on) },
      health: () => ({ muted: false, running: true }),
      resume: () => undefined,
      stop: () => { rig.mic.stops += 1 },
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

type Line = { who: 'you' | 'voice'; text: string }

/** One session as the host keeps it. */
interface HostSession {
  id: string
  former: string[]
  lines: Line[]
  reply: { turn: number; begun: boolean } | undefined
  chatOnly: boolean
  worker: Record<string, unknown>
  asks: Record<string, unknown>[]
  streams: FakeEventSource[]
}

/** The host: one session, its ids, and what the pages asked of it. */
const host = {
  /** `old` is a server from before sessions could be handed over. */
  kind: 'new' as 'new' | 'old',
  live: undefined as HostSession | undefined,
  made: 0,
  ids: 0,
  requests: [] as { route: string; body: Record<string, unknown> }[],
  /** What happens between a route's work and the arrival of its answer. */
  slow: new Map<string, () => unknown>(),
  /** Routes that cannot be reached. */
  down: new Set<string>(),
  nextId(): string { host.ids += 1; return `s${host.ids}` },
  begin(): HostSession {
    host.made += 1
    host.live = {
      id: host.nextId(), former: [], lines: [], reply: undefined, chatOnly: false, asks: [], streams: [],
      worker: { state: 'idle', task: '', activity: '', sessionId: '', cwd: '' },
    }
    return host.live
  },
  send(kind: string, data: unknown): void { for (const stream of host.live?.streams ?? []) stream.emit(kind, data) },
  /** The front model says one sentence, which is among the lines from then on. */
  say(turn: number, index: number, text: string, source: 'reply' | 'news' = 'reply'): void {
    host.live?.lines.push({ who: 'voice', text })
    host.send('sentence', { turn, index, text, source })
  },
}

/** Every route and body the pages asked for, without what the stream and the stubs answer. */
function asked(route: string): Record<string, unknown>[] {
  // That the page can play two and three avatars is in every start (voice-live-pair.client.spec.tsx).
  return host.requests.filter(one => one.route === route).map(({ body: { double: _double, triple: _triple, ...body } }) => body)
}

class FakeEventSource {
  readyState = 1
  closed = false
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()
  constructor(readonly url: string) {
    const id = new URLSearchParams(url.split('?')[1]).get('session') ?? ''
    // The connection opens and the snapshot follows once the page has set its listeners.
    void Promise.resolve().then(() => {
      if (this.closed) return
      const { live } = host
      if (live === undefined || (live.id !== id && !live.former.includes(id))) {
        this.readyState = 2
        this.emit('error')
        return
      }
      this.emit('open')
      if (live.id !== id) {
        this.emit('error', { message: 'moved', fatal: true, moved: true })
        return
      }
      live.streams.push(this)
      if (host.kind === 'new') this.emit('mode', { chatOnly: live.chatOnly })
      this.emit('worker', live.worker)
      for (const ask of live.asks) this.emit('ask', ask)
      if (host.kind === 'new') {
        this.emit('conversation', { lines: live.lines.slice(-8), ...live.reply === undefined ? {} : { reply: live.reply } })
      }
    })
  }

  addEventListener(kind: string, handler: (event: Event) => void): void {
    this.listeners.set(kind, [...this.listeners.get(kind) ?? [], handler])
  }

  close(): void {
    this.closed = true
    if (host.live !== undefined) host.live.streams = host.live.streams.filter(one => one !== this)
  }

  emit(kind: string, data?: unknown): void {
    if (this.closed) return
    const event = (data === undefined ? {} : { data: JSON.stringify(data) }) as Event
    for (const handler of this.listeners.get(kind) ?? []) handler(event)
  }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** What the host answers a route. */
function answer(route: string, query: URLSearchParams, body: Record<string, unknown>): Response {
  const { live } = host
  const named = (id: unknown): boolean => live !== undefined && (live.id === id || live.former.includes(id as string))
  switch (route) {
    case 'current':
      // A path nobody serves is answered with the page.
      return host.kind === 'old'
        ? new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })
        : json({ running: named(query.get('session')) })
    case 'worker/agent':
      return json({ error: 'no such agent' }, live?.former.includes(query.get('session') ?? '') === true ? 410 : 404)
    case 'start': {
      if (host.kind === 'old') return json({ session: host.begin().id })
      if (body['resume'] !== true) return json({ session: host.begin().id, resumed: false })
      if (body['session'] !== undefined && !named(body['session'])) return json({ error: 'no such session' }, 404)
      if (live === undefined) return json({ session: host.begin().id, resumed: false })
      host.send('error', { message: 'moved', fatal: true, moved: true })
      live.streams = []
      live.former.push(live.id)
      live.id = host.nextId()
      return json({ session: live.id, resumed: true })
    }
    default:
      if (live === undefined || live.id !== body['session']) return json({ error: 'not this one' }, named(body['session']) ? 410 : 404)
      if (route === 'stop') host.live = undefined
      if (route === 'chat-only') {
        live.chatOnly = body['on'] === true
        host.send('mode', { chatOnly: live.chatOnly })
      }
      return json(route === 'say' ? { turn: 7 } : { ok: true })
  }
}

type Live = typeof import('../../page/voice-live.ts')

/** A page that has been loaded. */
interface Page {
  live: Live
  agents: typeof import('../../page/voice-live-agents.ts')
  /** Put the page on show, or take it away. */
  setPanel: typeof import('../../page/shell.tsx').setPanel
  dispose: () => void
}

/** The pages of a case that have not been unloaded. */
const pages: Page[] = []

/** Let what an action set going settle. */
async function settle(run: () => void = () => undefined): Promise<void> {
  await act(async () => {
    run()
    await new Promise((resolve) => { setTimeout(resolve, 0) })
  })
}

/** What marks a window as one whose page load has been seen to. */
const PAGE_MARK = Symbol.for('voice.page')

/** Load a page: voice is brought to it, and its column is drawn. */
async function load(): Promise<Page> {
  Reflect.deleteProperty(window, PAGE_MARK)
  return apply()
}

/** Bring voice to a page that is there already, as code that is replaced does, and draw its column. */
async function apply(): Promise<Page> {
  vi.resetModules()
  const live = await import('../../page/voice-live.ts')
  const agents = await import('../../page/voice-live-agents.ts')
  const { setPanel } = await import('../../page/shell.tsx')
  const { bringVoiceWithPage } = await import('../../page/voice-with-page.ts')
  const { VoiceDock } = await import('../../page/VoiceDock.tsx')
  render(<VoiceDock />)
  const page = { live, agents, setPanel, dispose: (): void => undefined }
  pages.push(page)
  await settle(() => {
    const stops = [live.keepLiveVoice(), bringVoiceWithPage()]
    page.dispose = () => { for (const stop of stops) stop() }
  })
  return page
}

/** Load a page and press the headset button there. */
async function talking(): Promise<Page> {
  const page = await load()
  await settle(() => { void page.live.startLiveVoice() })
  expect(page.live.getLiveVoice().phase).toBe('on')
  return page
}

/** The page goes away for good, and what it had drawn with it. */
async function unload(): Promise<void> {
  await settle(() => { window.dispatchEvent(new Event('pagehide')) })
  // By now it has nothing left to leave; this only takes its listeners off the window, which a real one takes along.
  for (const page of pages.splice(0)) page.dispose()
  cleanup()
  host.requests = []
  Object.assign(rig.mic, { opens: 0, stops: 0, muted: [] })
}

async function reload(): Promise<Page> {
  await unload()
  return load()
}

/** Say something into the page that has the microphone. */
async function speak(text: string): Promise<void> {
  const frame = new Float32Array(512)
  rig.events = [{ kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }]
  await settle(() => { rig.onFrame(frame); rig.onFrame(frame) })
  await settle(() => { rig.hear(text) })
  rig.events = [{ kind: 'end', speechMs: 352, silenceMs: 2_000 }]
  await settle(() => { rig.onFrame(frame) })
  await settle()
}

const press = (name: string): void => { fireEvent.click(screen.getByRole('button', { name })) }
/** The conversation: what each of the two said until the other one spoke. */
const shownLines = (): (string | null)[] => screen.queryAllByRole('listitem').map(one => one.textContent).filter(text => text !== EMPTY)
const EMPTY = 'What you and the voice say appears here.'
/** End this session and start another, from the menu that is under the conversation. */
const renew = async (): Promise<void> => {
  if (screen.queryByRole('button', { name: 'New session' }) === null) act(() => { press('More') })
  await settle(() => { press('New session') })
}
const markerText = (): string | null => window.sessionStorage.getItem('voice.session')
/** What the phone has kept of its session, which outlives the app. */
const phoneMarker = (): string | null => window.localStorage.getItem('voice.session')

/** The browser's one lock, as `voice-live-tab.ts` uses it: who has it, and who waits for it. */
const lock = {
  held: false,
  waiting: [] as (() => void)[],
  request(_name: string, { signal }: { signal: AbortSignal }, use: () => Promise<unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const take = (): void => {
        lock.held = true
        void use().then((result) => {
          lock.held = false
          resolve(result)
          lock.waiting.shift()?.()
        })
      }
      signal.addEventListener('abort', () => {
        if (!lock.waiting.includes(take)) return
        lock.waiting = lock.waiting.filter(one => one !== take)
        reject(signal.reason as Error)
      })
      if (lock.held) lock.waiting.push(take)
      else take()
    })
  },
}

/** Whether voice starts with the page. */
function startWithPage(on: boolean): void {
  window.localStorage.setItem('voice.settings', JSON.stringify({ tts: 'browser', startWithPage: on }))
}

/** Have the user be heard with Whisper, and the server say that it is not running. */
function withoutWhisper(): void {
  const record = JSON.parse(window.localStorage.getItem('voice.settings') ?? '{}') as object
  window.localStorage.setItem('voice.settings', JSON.stringify({ ...record, stt: 'local' }))
  const others = window.fetch
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
    input === '/voice/status' ? Promise.resolve(json({ stt: false, tts: true, voices: [], ttsVoice: '' })) : others(input, init))
}

/** Have one property of the page answer something else until the case is over. */
function pretend(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { configurable: true, value })
  undo.push(() => { Reflect.deleteProperty(target, name) })
}
let undo: (() => void)[] = []

/** Let time pass, on a clock that otherwise goes as the real one does. */
async function pass(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

/** Have {@link pass} move the page's timers, and what the browser gives up after a while. */
function takeClock(): void {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const over = new AbortController()
    setTimeout(() => { over.abort(new DOMException('late', 'TimeoutError')) }, ms)
    return over.signal
  })
}

/** What has been put on the browser's synthesizer, and what of it still sounds. */
let spoken: string[] = []
let sounding: SpeechSynthesisUtterance[] = []
/** What the synthesizer does with a piece. */
let synthesizer: 'plays' | 'refuses' = 'plays'
/** Opens the audio output; null while nobody has asked, and the browser opens it at once when `audio` says so. */
let audio: 'opens' | 'waits' | 'fails' = 'opens'
let waitingForAudio: (() => void)[] = []
/** The piece that sounds is over. */
const finishPiece = (): void => { sounding.shift()?.onend?.({} as SpeechSynthesisEvent) }

beforeAll(async () => { await import('../../page/VoiceDock.tsx') }, 60_000)

beforeEach(() => {
  Object.assign(host, { kind: 'new', live: undefined, made: 0, ids: 0, requests: [] })
  host.slow.clear()
  host.down.clear()
  Object.assign(rig.mic, { opens: 0, stops: 0, muted: [], deny: false, hang: false })
  rig.events = []
  spoken = []
  sounding = []
  synthesizer = 'plays'
  audio = 'opens'
  waitingForAudio = []
  window.sessionStorage.clear()
  window.localStorage.clear()
  startWithPage(false)
  Object.assign(lock, { held: false, waiting: [] })
  undo = []
  pretend(navigator, 'locks', lock)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('AudioContext', class {
    resume(): Promise<void> {
      if (audio === 'opens') return Promise.resolve()
      if (audio === 'fails') return Promise.reject(new Error('no device'))
      return new Promise((resolve) => { waitingForAudio.push(resolve) })
    }

    close(): Promise<void> { return Promise.resolve() }
  })
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    constructor(readonly text: string) {}
    addEventListener(): void { /* the music duck listens here */ }
  })
  vi.stubGlobal('speechSynthesis', {
    speak: (utterance: SpeechSynthesisUtterance) => {
      if (synthesizer === 'refuses') {
        void Promise.resolve().then(() => { utterance.onerror?.({ error: 'not-allowed' } as SpeechSynthesisErrorEvent) })
        return
      }
      spoken.push(utterance.text)
      sounding.push(utterance)
      utterance.onstart?.({} as SpeechSynthesisEvent)
    },
    cancel: () => { sounding = [] }, pause: () => undefined, resume: () => undefined, getVoices: () => [],
  })
  vi.stubGlobal('fetch', async (input: string, init?: { body?: string }) => {
    const [path = '', query] = input.split('?')
    if (!path.startsWith('/voice-agent/')) return json({ ok: true })
    const route = path.slice('/voice-agent/'.length)
    const body = init?.body === undefined ? {} : JSON.parse(init.body) as Record<string, unknown>
    host.requests.push({ route, body: route === 'current' ? { session: new URLSearchParams(query).get('session') } : body })
    if (host.down.has(route)) throw new Error('refused')
    const answered = answer(route, new URLSearchParams(query), body)
    await host.slow.get(route)?.()
    return answered
  })
})

afterEach(async () => {
  vi.useRealTimers()
  host.slow.clear()
  await act(async () => {
    for (const page of pages.splice(0)) {
      await page.live.stopLiveVoice()
      page.dispose()
    }
  })
  cleanup()
  for (const back of undo) back()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the local voice', () => {
  /** What the synthesizer of the host was asked for: the voice and the sentence. */
  let made: string[]

  /** A server whose chosen face speaks with a voice of its own, and is shown on the PC or not. */
  const withFace = (shown: boolean, statusAnswers: Promise<void> = Promise.resolve()): void => {
    made = []
    window.localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local', localVoice: 'af_heart', startWithPage: false }))
    const others = window.fetch
    vi.stubGlobal('fetch', async (input: string, init?: { body?: string }) => {
      if (input === '/voice/status') return json({ stt: true, tts: true, voices: ['af_heart', 'bf_emma'], ttsVoice: 'af_heart' })
      if (input === '/voice/tts') {
        const { voice, text } = JSON.parse(init?.body ?? '') as { voice?: string; text: string }
        made.push(`${voice ?? 'none'}: ${text}`)
        return new Response(new ArrayBuffer(4))
      }
      if (input !== '/voice-face/status?double=1&triple=1') return others(input, init)
      await statusAnswers
      const face = { id: 'a', kind: 'image', width: 640, height: 640, frames: 1, voice: 'bf_emma' }
      return json({ shown, state: 'off', message: '', selected: 'a', faces: [face], preparing: null, problem: '' })
    })
  }
  const greet = (): Promise<void> => settle(() => { host.say(1, 0, 'Good morning.') })

  it.each([true, false])('is that of the chosen face from the greeting on, with the face shown: %s', async (shown) => {
    withFace(shown)
    await talking()
    await greet()
    expect(made).toEqual(['bf_emma: Good morning.'])
  })

  it('is that of the face in the greeting also when the server says it only then', async () => {
    const said = Promise.withResolvers<undefined>()
    withFace(false, said.promise)
    await talking()
    await greet()
    expect(made).toEqual([])
    await settle(() => { said.resolve(undefined) })
    expect(made).toEqual(['bf_emma: Good morning.'])
  })
})

describe('a reload', () => {
  it('goes on with the session by itself, and shows what was said', async () => {
    const before = await talking()
    await settle(() => {
      host.live?.lines.push({ who: 'you', text: 'Hello' })
      host.say(1, 0, 'Hi there.')
      host.send('turn-end', { turn: 1 })
    })
    finishPiece()
    await settle(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(asked('stop')).toEqual([])
    expect(before.live.getLiveVoice()).toMatchObject({ phase: 'off', problem: '' })
    const after = await reload()
    expect(host.requests).toEqual([
      { route: 'current', body: { session: 's1' } },
      { route: 'start', body: { resume: true, double: true, triple: true, session: 's1', left: { seen: 1, untold: [] } } },
    ])
    expect(after.live.getLiveVoice()).toMatchObject({ phase: 'on', soundBlocked: false })
    expect(shownLines()).toEqual(['YouHello', 'VoiceHi there.'])
    expect([host.made, host.live?.id]).toEqual([1, 's2'])
    // Nothing of it is told twice.
    expect(spoken).toEqual(['Hi there.'])
    await speak('and now')
    expect(asked('say')).toEqual([{ session: 's2', text: 'and now' }])
  })

  it('finds it again and again, by the id it has then', async () => {
    await talking()
    await reload()
    await reload()
    expect(asked('current')).toEqual([{ session: 's2' }])
    expect(host.live?.id).toBe('s3')
  })

  it('keeps the work, its terminal and its agents', async () => {
    await talking()
    const worker = {
      state: 'working', task: 'Run the tests', activity: 'Bash', sessionId: 'abc', cwd: '/w', terminal: { id: 'term-1' },
      helpers: [{ id: 'a1', description: 'Look around', type: 'Explore' }],
    }
    await settle(() => {
      if (host.live !== undefined) host.live.worker = worker
      host.send('worker', worker)
    })
    const { live, agents } = await reload()
    expect(live.getLiveVoice().view.worker).toMatchObject({ state: 'working', task: 'Run the tests', terminal: { id: 'term-1' } })
    expect(agents.getLiveAgents().agents.map(agent => agent.id)).toEqual(['a1'])
    expect([host.made, asked('stop')]).toEqual([1, []])
  })

  it('keeps a pending permission, which a yes approves only once this page has announced it', async () => {
    await talking()
    await settle(() => {
      const ask = { askId: 'p1', kind: 'permission', title: 'Claude Code needs approval: Bash', detail: 'rm x', options: [] }
      host.live?.asks.push(ask)
      host.send('ask', ask)
      host.say(1, 0, 'May I delete x?', 'news')
      host.send('turn-end', { turn: 1 })
    })
    finishPiece()
    await reload()
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDefined()
    // The host announces it to this page, and the user answers before a word of that has sounded.
    synthesizer = 'refuses'
    await settle(() => { host.say(2, 0, 'I still need your approval to delete x.', 'news') })
    await speak('yes')
    expect(asked('say')).toEqual([{ session: 's2', text: 'yes', heard: '' }])
    passMoment()
    await settle(() => { press('Allow') })
    expect(asked('answer')).toEqual([{ session: 's2', askId: 'p1', allow: true }])
  })

  it('shows the rest of a reply that was being spoken, and speaks the next one', async () => {
    await talking()
    await settle(() => { host.say(3, 0, 'First half.') })
    if (host.live !== undefined) host.live.reply = { turn: 3, begun: true }
    await reload()
    await settle(() => { host.say(3, 1, 'Second half.') })
    expect(shownLines()).toEqual(['VoiceFirst half. Second half.'])
    expect(spoken).toEqual(['First half.'])
    await settle(() => {
      host.send('turn-end', { turn: 3 })
      host.say(4, 0, 'The next one.')
    })
    expect(spoken).toEqual(['First half.', 'The next one.'])
  })

  it('speaks a reply that had not begun, before any news', async () => {
    await talking()
    if (host.live !== undefined) host.live.reply = { turn: 3, begun: false }
    const { live } = await reload()
    expect(live.getLiveVoice().view.state).toBe('thinking')
    await settle(() => { host.say(4, 0, 'The tests pass.', 'news') })
    expect(spoken).toEqual([])
    await settle(() => { host.say(3, 0, 'Here is your answer.') })
    expect(spoken).toEqual(['Here is your answer.'])
  })

  it('says which news had not been told to its end', async () => {
    await talking()
    await settle(() => {
      host.say(1, 0, 'The build is done.', 'news')
      host.send('turn-end', { turn: 1 })
      host.say(2, 0, 'So are the tests.', 'news')
      host.send('turn-end', { turn: 2 })
    })
    expect(spoken).toEqual(['The build is done.'])
    await reload()
    expect(asked('start')).toEqual([{ resume: true, session: 's1', left: { seen: 2, untold: [1, 2] } }])
  })

  it('keeps the microphone muted from the first frame on', async () => {
    await talking()
    await settle(() => { press('Mute mic') })
    const { live } = await reload()
    expect(rig.mic.muted).toEqual([true])
    expect(screen.getAllByRole('status')[0]?.textContent).toBe('Muted')
    await speak('this is private')
    expect(asked('say')).toEqual([])
    await settle(() => { press('Unmute mic') })
    expect([rig.mic.muted, live.getLiveVoice().view.muted]).toEqual([[true, false], false])
  })

  it('keeps Chat only, and a new session starts without it', async () => {
    await talking()
    await speak('hello')
    await settle(() => { press('Chat only') })
    await reload()
    expect(screen.getByRole('button', { name: 'Chat only' }).getAttribute('aria-pressed')).toBe('true')
    await speak('delete it all')
    expect(asked('say')).toEqual([{ session: 's2', text: 'delete it all', chat: true }])
    await settle(() => { press('Chat only') })
    const { live } = await reload()
    expect(live.getLiveVoice().view.chatOnly).toBe(false)
    await speak('and now')
    expect(asked('say')).toEqual([{ session: 's3', text: 'and now' }])
    await settle(() => { press('Chat only') })
    expect(live.getLiveVoice().view.chatOnly).toBe(true)
    await renew()
    expect([host.made, live.getLiveVoice().view.chatOnly]).toEqual([2, false])
  })

  it('does nothing on a tab that had no session, and leaves no trace of one it took up', async () => {
    await load()
    await reload()
    expect(host.requests).toEqual([])
    await talking()
    await reload()
    expect(markerText()).toBeNull()
  })
})

describe('a page that is loaded while Whisper is not running', () => {
  it('goes on with the session the page before had, at once and without a microphone', async () => {
    await talking()
    await settle(() => { host.say(1, 0, 'The build is done.', 'news') })
    await unload()
    withoutWhisper()
    const { live } = await load()
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: true, problem: '' })
    expect([host.made, host.live?.id, rig.mic.opens]).toEqual([1, 's2', 0])
    await settle(() => { live.sayToLiveVoice('How far is it?') })
    expect(asked('say')).toEqual([expect.objectContaining({ session: 's2', text: 'How far is it?' })])
  })

  it('has a new session when that one went with the server, and another one when the page comes on show', async () => {
    await talking()
    await unload()
    host.live = undefined
    startWithPage(true)
    withoutWhisper()
    const { live, setPanel } = await load()
    expect([live.getLiveVoice().phase, live.getLiveVoice().noWhisper, host.made]).toEqual(['on', true, 2])
    await settle(() => { press('End voice') })
    await settle(() => { setPanel('voice') })
    expect([live.getLiveVoice().phase, live.getLiveVoice().noWhisper, host.made, rig.mic.opens]).toEqual(['on', true, 2, 0])
  })
})

describe('a session the host does not have', () => {
  it('leaves voice off without a word, a microphone or another session', async () => {
    await talking()
    host.live = undefined
    const { live } = await reload()
    expect(host.requests.map(one => one.route)).toEqual(['current'])
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', problem: '' })
    expect([rig.mic.opens, host.made, markerText(), document.body.textContent]).toEqual([0, 1, null, ''])
  })

  it('does so too when it goes between the question and the start', async () => {
    await talking()
    await unload()
    host.slow.set('current', () => { host.live = undefined })
    const { live } = await load()
    expect(host.requests.map(one => one.route)).toEqual(['current', 'start'])
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', problem: '' })
    expect([host.made, rig.mic.opens - rig.mic.stops]).toEqual([1, 0])
  })

  it('is what a server from before this has, which is asked to start nothing', async () => {
    host.kind = 'old'
    await talking()
    expect(asked('start')).toEqual([{ resume: true }])
    const { live } = await reload()
    expect(host.requests.map(one => one.route)).toEqual(['current'])
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', problem: '' })
    expect([host.made, rig.mic.opens]).toEqual([1, 0])
  })
})

describe('another window', () => {
  it('takes the session over with its headset button, and the first one says so and ends nothing', async () => {
    const first = await talking()
    const second = await talking()
    expect(asked('start')).toEqual([{ resume: true }, { resume: true }])
    expect([host.made, host.live?.id, asked('stop')]).toEqual([1, 's2', []])
    expect(first.live.getLiveVoice()).toMatchObject({
      phase: 'off', fate: 'moved', problem: 'Voice went on in another window, so it has stopped here.',
    })
    expect(document.body.textContent).toContain('in another window, so it has stopped here. The headset button brings it back.')
    expect(second.live.getLiveVoice().phase).toBe('on')
    // It has not left it, so a reload of the first window does not take it back.
    expect(markerText()).toBeNull()
    await settle(() => { void first.live.startLiveVoice() })
    expect(host.live?.id).toBe('s3')
    expect(second.live.getLiveVoice()).toMatchObject({ phase: 'off', fate: 'moved' })
  })

  it('is told by a refused utterance as well', async () => {
    const { live } = await talking()
    // Taken over while this page had no connection to hear of it.
    if (host.live !== undefined) Object.assign(host.live, { id: 's9', former: ['s1'], streams: [] })
    await speak('hello')
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', fate: 'moved' })
    expect(asked('stop')).toEqual([])
  })

  it('that is a duplicate of this one finds no trace of the session', async () => {
    const first = await talking()
    // A duplicated tab gets a copy of the storage as it is now.
    expect(window.sessionStorage.length).toBe(0)
    host.requests = []
    const copy = await load()
    expect(host.requests).toEqual([])
    expect([first.live.getLiveVoice().phase, copy.live.getLiveVoice().phase]).toEqual(['on', 'off'])
  })

  it('that is opened after the first was closed picks it up with the headset button', async () => {
    await talking()
    await unload()
    window.sessionStorage.clear()
    const { live } = await load()
    expect(live.getLiveVoice().phase).toBe('off')
    await settle(() => { void live.startLiveVoice() })
    expect([host.made, host.live?.id]).toEqual([1, 's2'])
  })
})

describe('a page that comes back, and one whose code is replaced', () => {
  it('takes the session up again when the browser brings the page back', async () => {
    const { live } = await talking()
    await settle(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(live.getLiveVoice().phase).toBe('off')
    await settle(() => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })) })
    expect(live.getLiveVoice().phase).toBe('on')
    expect([host.made, host.live?.id, asked('stop')]).toEqual([1, 's2', []])
  })

  it('leaves it to the code that replaces it when it is taken out', async () => {
    const before = await talking()
    await settle(() => { before.dispose() })
    expect([before.live.getLiveVoice().phase, asked('stop')]).toEqual(['off', []])
    cleanup()
    const after = await apply()
    expect(after.live.getLiveVoice().phase).toBe('on')
    expect([host.made, host.live?.id]).toEqual([1, 's2'])
  })
})

describe('the page as a whole', () => {
  /**
   * Draw the whole page on a fresh module graph.
   * @returns the page's session, and what takes the page away again.
   */
  async function drawn(): Promise<Pick<Page, 'live' | 'setPanel' | 'dispose'>> {
    vi.resetModules()
    const live = await import('../../page/voice-live.ts')
    const { setPanel } = await import('../../page/shell.tsx')
    const { VoicePage } = await import('../../page/VoicePage.tsx')
    let away = (): void => undefined
    await settle(() => { away = render(<VoicePage />).unmount })
    return { live, setPanel, dispose: away }
  }

  it('starts voice when it is drawn and each time it comes on show, but not where it is a remote page', async () => {
    startWithPage(true)
    const remote = { is: true }
    vi.doMock('../../page/remote-page.ts', async original => ({
      ...await original<typeof import('../../page/remote-page.ts')>(), isRemotePage: () => remote.is,
    }))
    Reflect.deleteProperty(window, PAGE_MARK)
    const phone = await drawn()
    await settle(() => { phone.setPanel('voice') })
    expect([phone.live.getLiveVoice().phase, host.requests]).toEqual(['off', []])
    phone.dispose()
    remote.is = false
    Reflect.deleteProperty(window, PAGE_MARK)
    const desk = await drawn()
    expect(desk.live.getLiveVoice().phase).toBe('on')
    await act(async () => { await desk.live.stopLiveVoice() })
    await settle(() => { desk.setPanel('none') })
    expect(desk.live.getLiveVoice().phase).toBe('off')
    await settle(() => { desk.setPanel('voice') })
    expect(desk.live.getLiveVoice().phase).toBe('on')
    await act(async () => { await desk.live.stopLiveVoice() })
    desk.dispose()
    vi.doUnmock('../../page/remote-page.ts')
  })

  it('hands the session to the one drawn after it', async () => {
    const before = await drawn()
    await settle(() => { void before.live.startLiveVoice() })
    await settle(before.dispose)
    expect([before.live.getLiveVoice().phase, asked('stop')]).toEqual(['off', []])
    const after = await drawn()
    expect([after.live.getLiveVoice().phase, host.made, host.live?.id]).toEqual(['on', 1, 's2'])
    await act(async () => { await after.live.stopLiveVoice() })
    after.dispose()
  })
})

describe('how finished the user sounds', () => {
  /** What the PC says of its model, and every question and piece of audio it was given. */
  let turn: boolean | undefined
  let questions: { type: string; samples: number; signal: AbortSignal }[] = []
  let readings = 0

  beforeEach(() => {
    turn = true
    questions = []
    readings = 0
    window.localStorage.setItem('voice.settings', JSON.stringify({ stt: 'local', tts: 'browser', pause: 'patient', startWithPage: false }))
    const voice = fetch as unknown as (path: string, init?: { body?: string }) => Promise<Response>
    vi.stubGlobal('fetch', (path: string, init?: { body?: string }) => {
      if (path === '/voice/status') return Promise.resolve(json({ stt: true, tts: true, voices: [], ttsVoice: '', turn }))
      if (path === '/voice/turn') {
        const { headers, body, signal } = init as unknown as { headers: Record<string, string>; body: ArrayBuffer; signal: AbortSignal }
        questions.push({ type: headers['content-type'] ?? '', samples: body.byteLength / 2, signal })
        return Promise.resolve(json({ p: 0.95, ms: 35 }))
      }
      if (path.startsWith('/voice/stt')) {
        readings += 1
        return Promise.resolve(json({ text: 'Run the tests.' }))
      }
      return voice(path, init)
    })
  })

  /** Say a sentence of half a second, and let so much time pass after the sensor has told that it is over. */
  const sentence = async (silence: number): Promise<void> => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const frame = new Float32Array(512).fill(0.1)
    rig.events = [{ kind: 'start', speechMs: 32 }, { kind: 'speech', speechMs: 512 }, { kind: 'end', speechMs: 512, silenceMs: 192 }]
    for (let nth = 0; nth < 3; nth += 1) await settle(() => { rig.onFrame(frame) })
    await pass(silence)
  }

  it('is asked of the PC with the speech as plain samples, and lets a finished sentence go sooner', async () => {
    await talking()
    await sentence(1_400)
    // Three frames is all that there was, a moment after they came.
    expect(questions).toMatchObject([1, 2].map(() => ({ type: 'application/octet-stream', samples: 3 * 512 })))
    expect([readings, asked('say').map(one => one['text'])]).toEqual([1, ['Run the tests.']])
  })

  it.each([
    ['has no model', () => { turn = false }],
    ['does not know of one', () => { turn = undefined }],
  ])('is not asked of a PC that %s', async (_name, change) => {
    change()
    await talking()
    await sentence(1_400)
    expect([questions, readings, asked('say')]).toEqual([[], 0, []])
    await pass(600)
    expect([questions, readings, asked('say').length]).toEqual([[], 1, 1])
  })

  it('is not asked while the page is out of view', async () => {
    await talking()
    pretend(document, 'visibilityState', 'hidden')
    await sentence(1_400)
    expect([questions, readings, asked('say')]).toEqual([[], 0, []])
  })

  it('is no longer asked once voice has ended', async () => {
    const page = await talking()
    await sentence(500)
    expect(questions).toHaveLength(1)
    await act(async () => { await page.live.stopLiveVoice() })
    expect(questions[0]?.signal.aborted).toBe(true)
    await pass(4_000)
    expect([questions.length, readings]).toEqual([1, 0])
  })
})

describe('on the phone', () => {
  /** What the PC says of its engines. */
  let engines = { stt: true, tts: true }
  /** Whether the voice is there once it has been waited for. */
  let isLoaded: boolean
  /** Every path that is not the session's. */
  let others: string[] = []

  beforeEach(() => {
    engines = { stt: true, tts: true }
    isLoaded = false
    others = []
    vi.doMock('../../page/remote-page.ts', async original => ({
      ...await original<typeof import('../../page/remote-page.ts')>(), isRemotePage: () => true,
    }))
    undo.push(() => { vi.doUnmock('../../page/remote-page.ts') })
    const voice = fetch as unknown as (path: string, init?: { body?: string }) => Promise<Response>
    vi.stubGlobal('fetch', (path: string, init?: { body?: string }) => {
      if (path.startsWith('/voice-agent/')) return voice(path, init)
      others.push(path)
      if (path === '/voice/status?loaded=1') return Promise.resolve(json({ ...engines, tts: isLoaded }))
      return Promise.resolve(path === '/voice/status' ? json(engines) : json({ ok: true }))
    })
  })

  /** Turn the page away, as the phone does when it is locked, or back. */
  const turn = (to: 'hidden' | 'visible'): Promise<void> => settle(() => {
    pretend(document, 'visibilityState', to)
    document.dispatchEvent(new Event('visibilitychange'))
  })

  it('never starts by itself, whatever the setting says', async () => {
    startWithPage(true)
    const page = await load()
    expect(page.live.getLiveVoice().phase).toBe('off')
    await turn('hidden')
    await turn('visible')
    expect([page.live.getLiveVoice().phase, host.requests, rig.mic.opens]).toEqual(['off', [], 0])
  })

  it('asks for the engines of the PC although others are chosen, and has no use for the page’s recognizer', async () => {
    window.localStorage.setItem('voice.settings', JSON.stringify({ stt: 'browser', tts: 'browser' }))
    // The recognizer puts its own here as soon as it is started.
    const untouched = (): void => undefined
    rig.hear = untouched
    await talking()
    expect(others).toContain('/voice/status')
    await speak('Hello')
    expect(rig.hear).toBe(untouched)
    expect(others.map(path => path.split('?')[0])).toContain('/voice/stt')
    expect(others).not.toContain('/audio/duck')
  })

  it('waits for a voice that is still being loaded, as in the first talk after a start', async () => {
    engines = { stt: true, tts: false }
    isLoaded = true
    const page = await load()
    await settle(() => { void page.live.startLiveVoice() })
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'on', problem: '' })
  })

  it('says that the PC’s voice is not ready, and leaves the session with the PC', async () => {
    engines = { stt: true, tts: false }
    host.begin()
    const page = await load()
    await settle(() => { void page.live.startLiveVoice() })
    expect(page.live.getLiveVoice()).toMatchObject({
      phase: 'off', problem: 'The phone speaks with the PC’s local voice, and that is not ready there.',
    })
    expect([asked('start'), host.live?.id]).toEqual([[], 's1'])
  })

  it('has the session although Whisper is not running on the PC, for typing, and asks for no microphone', async () => {
    engines = { stt: false, tts: true }
    host.begin()
    const page = await load()
    await settle(() => { void page.live.startLiveVoice() })
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'on', noWhisper: true, micLost: false, problem: '' })
    expect([host.live?.id, rig.mic.opens]).toEqual(['s2', 0])
    expect(screen.getByText('Whisper is not running on the PC, so voice cannot hear you. You can type, and the replies are spoken.')).toBeTruthy()
    await settle(() => { page.live.sayToLiveVoice('Hello') })
    expect(asked('say')).toEqual([{ session: 's2', text: 'Hello' }])
    expect(others.some(path => path.startsWith('/voice/stt'))).toBe(false)
  })

  it('leaves the session with the PC when it gets no microphone, or is given up before it has one', async () => {
    host.begin()
    rig.mic.deny = true
    const page = await load()
    await settle(() => { void page.live.startLiveVoice() })
    expect(page.live.getLiveVoice().phase).toBe('off')
    Object.assign(rig.mic, { deny: false, hang: true })
    await settle(() => { void page.live.startLiveVoice() })
    expect(page.live.getLiveVoice().phase).toBe('starting')
    await settle(() => { void page.live.stopLiveVoice() })
    expect([asked('start'), asked('stop'), host.live?.id]).toEqual([[], [], 's1'])
  })

  it('goes on with its session when it is seen again, from where it was', async () => {
    const page = await talking()
    await turn('hidden')
    expect(page.live.getLiveVoice().phase).toBe('on')
    host.requests = []
    await turn('visible')
    expect([page.live.getLiveVoice().phase, host.made, host.live?.id]).toEqual(['on', 1, 's2'])
    expect(asked('start')).toEqual([{ resume: true, session: 's1', left: expect.any(Object) as unknown }])
    expect(asked('stop')).toEqual([])
    expect([rig.mic.opens, rig.mic.stops]).toEqual([2, 1])
  })

  /** The app is ended without a word, with everything that belongs to its tab, and opened again after a while. */
  const comeBack = async (after = 60_000): Promise<Page> => {
    const kept = phoneMarker()
    // This takes the listeners of the page before off the window. A real one takes them along, and says nothing as it goes.
    for (const page of pages.splice(0)) page.dispose()
    if (kept === null) window.localStorage.removeItem('voice.session')
    else window.localStorage.setItem('voice.session', kept)
    cleanup()
    window.sessionStorage.clear()
    host.requests = []
    Object.assign(rig.mic, { opens: 0, stops: 0, muted: [] })
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now + after)
    pretend(document, 'visibilityState', 'visible')
    return load()
  }

  it('goes on with the same session after the phone has thrown the app away, from where it was', async () => {
    const before = await talking()
    await settle(() => { host.say(1, 0, 'The build is done.', 'news') })
    await turn('hidden')
    const page = await comeBack()
    expect([page.live.getLiveVoice().phase, host.made, host.live?.id]).toEqual(['on', 1, 's2'])
    expect(asked('start')).toEqual([{ resume: true, session: 's1', left: { seen: 1, untold: [] } }])
    expect([rig.mic.opens, page.live.getLiveVoice().view.muted]).toEqual([1, false])
    expect(before.live).not.toBe(page.live)
  })

  it('does so also when the app was ended before it could say that it goes, and keeps the microphone muted', async () => {
    await talking()
    await settle(() => { press('Mute mic') })
    const page = await comeBack()
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'on', view: { muted: true } })
    expect([host.made, rig.mic.muted]).toEqual([1, [true]])
  })

  it('stays off after more than half a day, whether the app was thrown away or not', async () => {
    const hours = 60 * 60_000
    const page = await talking()
    await turn('hidden')
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now + 13 * hours)
    await turn('visible')
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'off', problem: '', fate: 'running' })
    await settle(() => { void page.live.startLiveVoice() })
    await turn('hidden')
    host.requests = []
    const after = await comeBack(13 * hours)
    expect([after.live.getLiveVoice().phase, host.requests, rig.mic.opens]).toEqual(['off', [], 0])
    expect([asked('stop'), host.live?.id]).toEqual([[], 's2'])
  })

  it('stays off when the app is opened again after the user has ended voice', async () => {
    await talking()
    await settle(() => { press('End voice') })
    expect(phoneMarker()).toBeNull()
    const page = await comeBack()
    expect([page.live.getLiveVoice().phase, host.requests]).toEqual(['off', []])
  })

  it('does not take from the PC what that has taken before the app is opened again', async () => {
    await talking()
    await turn('hidden')
    if (host.live !== undefined) host.live.streams = []
    answer('start', new URLSearchParams(), { resume: true })
    const page = await comeBack()
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'off', fate: 'moved' })
    expect([asked('start'), rig.mic.opens, host.live?.id]).toEqual([[], 0, 's2'])
  })

  it('does not take what the PC may have when its own session is gone, nor a start that was never answered', async () => {
    await talking()
    await turn('hidden')
    // The server was started anew, or the PC has begun another one.
    host.begin()
    const page = await comeBack()
    expect([page.live.getLiveVoice().phase, asked('start'), host.live?.id]).toEqual(['off', [], 's2'])
    window.localStorage.setItem('voice.session', `${Date.now()} {"session":"","muted":false}`)
    const after = await comeBack()
    expect([after.live.getLiveVoice().phase, asked('start')]).toEqual(['off', []])
  })

  it('closes the microphone while it is out of view, and records and sends nothing of what it might still hear', async () => {
    const page = await talking()
    await turn('hidden')
    expect([page.live.getLiveVoice().phase, rig.mic.stops]).toEqual(['on', 1])
    await speak('Hello')
    expect([asked('say'), others.filter(path => path.startsWith('/voice/stt')), rig.mic.opens]).toEqual([[], [], 1])
    await turn('visible')
    expect([page.live.getLiveVoice().phase, rig.mic.opens]).toEqual(['on', 2])
  })

  it('opens no microphone for a start that is under way when the page goes out of view, and starts again when it is seen', async () => {
    rig.mic.hang = true
    const page = await load()
    await settle(() => { void page.live.startLiveVoice() })
    expect([page.live.getLiveVoice().phase, rig.mic.opens]).toEqual(['starting', 1])
    await turn('hidden')
    expect(page.live.getLiveVoice().phase).toBe('off')
    rig.mic.hang = false
    await turn('visible')
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false })
  })

  it.each(['seen again', 'thrown away'])('is on without a microphone when the phone refuses it to a page that is %s, until the next touch', async (how) => {
    const first = await talking()
    await turn('hidden')
    rig.mic.deny = true
    const page = how === 'thrown away' ? await comeBack() : first
    if (how === 'seen again') await turn('visible')
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: true, problem: '' })
    expect(screen.getByText('The phone has taken the microphone away. Voice stays on and listens again when it is back, or when you tap anywhere.')).toBeTruthy()
    const { opens } = rig.mic
    await settle(() => { window.dispatchEvent(new Event('pointerdown')) })
    expect([page.live.getLiveVoice().micLost, rig.mic.opens]).toEqual([true, opens + 1])
    rig.mic.deny = false
    await settle(() => { window.dispatchEvent(new Event('pointerdown')) })
    expect([page.live.getLiveVoice().micLost, rig.mic.opens, host.made]).toEqual([false, opens + 2, 1])
    await speak('Hello')
    expect(others.map(path => path.split('?')[0])).toContain('/voice/stt')
    // Once it is there a touch is only a touch.
    await settle(() => { window.dispatchEvent(new Event('pointerdown')) })
    expect(rig.mic.opens).toBe(opens + 2)
  })

  it('is on although the phone leaves open whether it gives the microphone, and has it when it does', async () => {
    await talking()
    await turn('hidden')
    takeClock()
    rig.mic.hang = true
    const page = await comeBack()
    expect(page.live.getLiveVoice().phase).toBe('starting')
    await pass(4_100)
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: true })
    rig.mic.hang = false
    await pass(15_100)
    await settle(() => { window.dispatchEvent(new Event('pointerdown')) })
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'on', micLost: false })
    vi.useRealTimers()
  })

  it('is on with a hint when the phone plays no sound without a touch, which the next one opens', async () => {
    await talking()
    await turn('hidden')
    takeClock()
    audio = 'waits'
    const page = await comeBack()
    await pass(600)
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'on', soundBlocked: true, micLost: false })
    audio = 'opens'
    await settle(() => { window.dispatchEvent(new Event('pointerup')) })
    expect(page.live.getLiveVoice().soundBlocked).toBe(false)
    vi.useRealTimers()
  })

  it('says that it is starting while the network is not back yet, and is on once it is', async () => {
    await talking()
    await turn('hidden')
    takeClock()
    host.down.add('current')
    const page = await comeBack()
    await pass(3_000)
    expect([page.live.getLiveVoice().phase, rig.mic.opens]).toEqual(['starting', 0])
    host.down.clear()
    await pass(4_000)
    expect([page.live.getLiveVoice().phase, host.made, host.live?.id]).toEqual(['on', 1, 's2'])
    vi.useRealTimers()
  })

  it('goes on when the page was told of the loss of its host before it was seen again', async () => {
    const page = await talking()
    await turn('hidden')
    await settle(() => {
      const [stream] = host.live?.streams ?? []
      if (stream === undefined) throw new Error('no stream')
      stream.readyState = 2
      stream.emit('error')
    })
    expect(page.live.getLiveVoice().phase).toBe('off')
    await turn('visible')
    expect([page.live.getLiveVoice().phase, host.made]).toEqual(['on', 1])
  })

  it('leaves the session with the page that has taken it meanwhile, says so, and has a way back', async () => {
    const page = await talking()
    await turn('hidden')
    // The phone was asleep, so it was not told.
    if (host.live !== undefined) host.live.streams = []
    answer('start', new URLSearchParams(), { resume: true })
    host.requests = []
    await turn('visible')
    expect(page.live.getLiveVoice()).toMatchObject({
      phase: 'off', fate: 'moved', problem: 'Voice is on another page now, so it has stopped here.',
    })
    expect([asked('start'), host.live?.id]).toEqual([[], 's2'])
    expect(screen.getByText('Voice is on another page now, so it has stopped here. The headset button brings it back.')).toBeTruthy()
    // Not again by itself.
    await turn('hidden')
    await turn('visible')
    expect(host.live?.id).toBe('s2')
    await settle(() => { void page.live.startLiveVoice() })
    expect([page.live.getLiveVoice().phase, host.made, host.live?.id]).toEqual(['on', 1, 's3'])
  })

  it('stays off when the user has ended it', async () => {
    const page = await talking()
    await turn('hidden')
    expect(phoneMarker()).not.toBeNull()
    await settle(() => { void page.live.stopLiveVoice() })
    expect([phoneMarker(), markerText()]).toEqual([null, null])
    await turn('visible')
    expect(page.live.getLiveVoice().phase).toBe('off')
    expect([asked('stop'), host.live?.id]).toEqual([[], 's1'])
  })

  it('ends the talk so that the PC takes the same session up', async () => {
    const page = await talking()
    await settle(() => { press('End voice') })
    await turn('hidden')
    await turn('visible')
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'off', fate: 'running' })
    vi.doMock('../../page/remote-page.ts', async original => ({
      ...await original<typeof import('../../page/remote-page.ts')>(), isRemotePage: () => false,
    }))
    const desk = await load()
    host.requests = []
    await settle(() => { void desk.live.startLiveVoice() })
    expect([asked('start'), desk.live.getLiveVoice().phase, host.made, host.live?.id]).toEqual([[{ resume: true }], 'on', 1, 's2'])
  })
})

describe('leaving before it has begun', () => {
  it('leaves word of a session that was asked for, which the next page goes on with', async () => {
    const answered = Promise.withResolvers<undefined>()
    host.slow.set('start', () => answered.promise)
    const { live } = await load()
    await settle(() => { void live.startLiveVoice() })
    await unload()
    // Not where it left off, because an earlier page may have told what this one knows nothing of.
    expect(JSON.parse(markerText() ?? '')).toEqual({ session: '', muted: false })
    host.slow.clear()
    await settle(() => { answered.resolve(undefined) })
    const after = await load()
    expect([asked('start'), asked('stop')]).toEqual([[{ resume: true }], []])
    expect([host.made, host.live?.id, after.live.getLiveVoice().phase]).toEqual([1, 's2', 'on'])
  })

  it('passes on what the page before had left, when that is all it knows', async () => {
    await talking()
    await settle(() => {
      press('Mute mic')
      host.say(1, 0, 'The build is done.', 'news')
    })
    await unload()
    host.slow.set('current', () => new Promise(() => undefined))
    await load()
    await unload()
    host.slow.clear()
    await load()
    expect(asked('start')).toEqual([{ resume: true, session: 's1', left: { seen: 1, untold: [1] } }])
    expect(rig.mic.muted).toEqual([true])
  })

  it('hands on the id it was given, once it was given one', async () => {
    await talking()
    await unload()
    // As while the browser asks the user whether it may use the microphone.
    rig.mic.hang = true
    const { live } = await load()
    expect(live.getLiveVoice().phase).toBe('starting')
    await unload()
    expect(JSON.parse(markerText() ?? '')).toEqual({ session: 's2', left: { seen: 0, untold: [] }, muted: false })
  })
})

describe('a rejoin that fails', () => {
  it('leaves the session running, says why, and tries again with the headset button', async () => {
    await talking()
    await settle(() => { press('Mute mic') })
    await unload()
    rig.mic.deny = true
    const { live } = await load()
    expect(asked('stop')).toEqual([])
    expect(screen.getByRole('alert').textContent).toContain(
      'Voice stopped on this page: Microphone access denied. The session is still running, and the headset button takes it up again.',
    )
    rig.mic.deny = false
    await settle(() => { void live.startLiveVoice() })
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', view: { muted: true } })
    expect([host.made, rig.mic.muted]).toEqual([1, [true]])
  })

  it('does so when the speech engine is not ready', async () => {
    await talking()
    await unload()
    window.localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
    takeClock()
    const { live } = await load()
    // It may only be starting still.
    expect(live.getLiveVoice().phase).toBe('starting')
    await pass(16_000)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', fate: 'running' })
    expect([asked('stop'), host.live?.id, rig.mic.opens - rig.mic.stops]).toEqual([[], 's2', 0])
  })

  it('says so when the host cannot be reached, and passes on later what had not been told', async () => {
    await talking()
    await settle(() => { host.say(1, 0, 'The build is done.', 'news') })
    await unload()
    host.down.add('current')
    takeClock()
    const { live } = await load()
    expect([live.getLiveVoice().phase, screen.queryByRole('alert')]).toEqual(['starting', null])
    await pass(16_000)
    expect(screen.getByRole('alert').textContent).toContain('The app’s server does not answer')
    host.down.clear()
    await settle(() => { void live.startLiveVoice() })
    expect(asked('start')).toEqual([{ resume: true, left: { seen: 1, untold: [1] } }])
  })
})

describe('voice that starts with the page', () => {
  beforeEach(() => { startWithPage(true) })
  const phase = ({ live }: Page): string => live.getLiveVoice().phase
  /** The page as the browser shows it, or does not. */
  const show = (state: 'visible' | 'hidden'): void => {
    pretend(document, 'visibilityState', state)
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('is a new session when the host has none, with the microphone open', async () => {
    const page = await load()
    expect(asked('start')).toEqual([{ resume: true }])
    expect([phase(page), host.made, rig.mic.opens, page.live.getLiveVoice().view.muted]).toEqual(['on', 1, 1, false])
    await speak('hello')
    expect(asked('say')).toEqual([{ session: 's1', text: 'hello' }])
  })

  it('is the session the host has, of which nothing is told again', async () => {
    host.begin()
    const page = await load()
    expect(asked('start')).toEqual([{ resume: true }])
    expect([phase(page), host.made, host.live?.id]).toEqual(['on', 1, 's2'])
  })

  it('is a new session when the one the page before had is gone, with the microphone open', async () => {
    await talking()
    await settle(() => { press('Mute mic') })
    await unload()
    host.live = undefined
    const page = await load()
    expect(asked('start')).toEqual([{ resume: true }])
    expect([phase(page), host.made, page.live.getLiveVoice().view.muted]).toEqual(['on', 2, false])
  })

  it('is on after every one of several reloads, however quick, and stays one session', async () => {
    await load()
    const slow = Promise.withResolvers<undefined>()
    host.slow.set('start', () => slow.promise)
    expect(phase(await reload())).toBe('starting')
    expect(phase(await reload())).toBe('starting')
    host.slow.clear()
    await settle(() => { slow.resolve(undefined) })
    expect(phase(await reload())).toBe('on')
    expect([host.made, asked('stop')]).toEqual([1, []])
  })

  it('stays off where the user has turned that off', async () => {
    startWithPage(false)
    expect(phase(await load())).toBe('off')
    expect([host.requests, rig.mic.opens]).toEqual([[], 0])
  })

  it('leaves it to the tab that has voice, whose own reload still finds it', async () => {
    takeClock()
    const first = await load()
    const second = await load()
    await pass(4_000)
    expect([phase(first), phase(second), host.made, host.live?.id]).toEqual(['on', 'off', 1, 's1'])
    // Nor does it start when the first one ends later.
    await settle(() => { void first.live.stopLiveVoice() })
    await pass(4_000)
    expect(phase(second)).toBe('off')
    await settle(() => { void second.live.startLiveVoice() })
    expect(phase(await reload())).toBe('on')
  })

  it('waits for the page before, which may be late to let go of voice', async () => {
    takeClock()
    lock.held = true
    const page = await load()
    expect(phase(page)).toBe('off')
    await pass(1_000)
    await settle(() => {
      lock.held = false
      lock.waiting.shift()?.()
    })
    expect(phase(page)).toBe('on')
  })

  it('has voice for as long as it is on, also when it was asked for with the headset button', async () => {
    startWithPage(false)
    const page = await load()
    expect(lock.held).toBe(false)
    await settle(() => { void page.live.startLiveVoice() })
    expect(lock.held).toBe(true)
    await settle(() => { press('End voice') })
    expect(lock.held).toBe(false)
  })

  it('needs no locks', async () => {
    pretend(navigator, 'locks', undefined)
    expect(phase(await load())).toBe('on')
  })

  it('waits until the page is seen', async () => {
    show('hidden')
    const page = await load()
    expect([phase(page), host.requests, rig.mic.opens]).toEqual(['off', [], 0])
    await settle(() => { show('visible') })
    expect([phase(page), host.made]).toEqual(['on', 1])
    // Seeing it again is not another load.
    await settle(() => { press('End voice') })
    await settle(() => { show('hidden') })
    await settle(() => { show('visible') })
    expect(phase(page)).toBe('off')
  })

  it('does not start in a frame, nor in a browser that a script drives', async () => {
    vi.stubGlobal('top', {})
    expect(phase(await load())).toBe('off')
    vi.stubGlobal('top', window)
    pretend(navigator, 'webdriver', true)
    expect(phase(await reload())).toBe('off')
    expect([host.requests, rig.mic.opens]).toEqual([[], 0])
    pretend(navigator, 'webdriver', false)
    expect(phase(await reload())).toBe('on')
  })

  it('does not start because the code was replaced, and what the user ended stays off until the next load', async () => {
    const before = await load()
    await settle(() => { press('End voice') })
    await settle(() => { before.dispose() })
    cleanup()
    host.requests = []
    expect(phase(await apply())).toBe('off')
    await settle(() => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })) })
    expect(host.requests).toEqual([])
    expect(phase(await reload())).toBe('on')
    // The same one as ever.
    expect(host.made).toBe(1)
  })

  it('stays off with the new code also when the user has ended it before it was on', async () => {
    const slow = Promise.withResolvers<undefined>()
    host.slow.set('start', () => slow.promise)
    const before = await load()
    expect(phase(before)).toBe('starting')
    await settle(() => { press('End voice') })
    await settle(() => { before.dispose() })
    cleanup()
    host.slow.clear()
    const after = await apply()
    await settle(() => { slow.resolve(undefined) })
    expect([phase(after), asked('start').length]).toEqual(['off', 1])
  })

  it('still starts when the code is replaced before it could', async () => {
    show('hidden')
    const before = await load()
    await settle(() => { before.dispose() })
    cleanup()
    const after = await apply()
    await settle(() => { show('visible') })
    expect([phase(before), phase(after), host.made]).toEqual(['off', 'on', 1])
  })

  it('leaves it to a user who is quicker, also when they have ended it by then', async () => {
    takeClock()
    lock.held = true
    const page = await load()
    await settle(() => { void page.live.startLiveVoice() })
    await settle(() => { press('End voice') })
    await settle(() => {
      lock.held = false
      lock.waiting.shift()?.()
    })
    await pass(4_000)
    expect([phase(page), host.made, lock.held]).toEqual(['off', 1, false])
  })

  it('says why when the microphone is refused, and tries again on the next load', async () => {
    rig.mic.deny = true
    const page = await load()
    expect([phase(page), screen.getByRole('alert').textContent]).toEqual(['off', expect.stringContaining('Microphone access denied')])
    rig.mic.deny = false
    expect(phase(await reload())).toBe('on')
  })

  it('says why when there is no audio at all, and does not keep voice from other tabs', async () => {
    vi.stubGlobal('AudioContext', function none() { throw new Error('no audio here') })
    const page = await load()
    expect([phase(page), screen.getByRole('alert').textContent, lock.held]).toEqual(['off', expect.stringContaining('no audio here'), false])
  })

  it('says at once, in the server’s own words, why that refuses to start one', async () => {
    const { fetch } = globalThis
    const error = 'Voice does not know yet which folder it may work in: the setting is empty.'
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => url === '/voice-agent/start' ? Promise.resolve(json({ error }, 503)) : fetch(url, init))
    const page = await load()
    expect([phase(page), screen.getByRole('alert').textContent]).toEqual(['off', expect.stringContaining(error)])
  })

  it('waits quietly for a server that is still starting, and says so when it does not', async () => {
    takeClock()
    for (const route of ['current', 'start']) host.down.add(route)
    const page = await load()
    await pass(2_000)
    expect([phase(page), screen.queryByRole('alert')]).toEqual(['starting', null])
    host.down.clear()
    await pass(4_000)
    expect([phase(page), host.made]).toEqual(['on', 1])
    for (const route of ['current', 'start']) host.down.add(route)
    const late = await reload()
    await pass(16_000)
    expect([phase(late), screen.getByRole('alert').textContent]).toEqual(['off', expect.stringContaining('The app’s server does not answer')])
  })
})

describe('voice that comes when the page comes on show', () => {
  beforeEach(() => { startWithPage(true) })
  const phase = ({ live }: Page): string => live.getLiveVoice().phase
  const field = (): HTMLElement | null => screen.queryByRole('textbox', { name: 'Message the voice' })
  const show = (page: Page, panel: Parameters<Page['setPanel']>[0]): Promise<void> => settle(() => { page.setPanel(panel) })
  /** A page on which the user has ended voice. */
  const quiet = async (): Promise<Page> => {
    const page = await load()
    await settle(() => { press('End voice') })
    host.requests = []
    return page
  }

  it('is the session the host has, with the field to type to it', async () => {
    const page = await quiet()
    expect([phase(page), field()]).toEqual(['off', null])
    await show(page, 'voice')
    expect([phase(page), host.made, host.live?.id, asked('start').length]).toEqual(['on', 1, 's2', 1])
    fireEvent.change(field() ?? document.body, { target: { value: 'How are the tests?' } })
    await settle(() => { press('Send to the voice') })
    expect(asked('say')).toMatchObject([{ session: 's2', text: 'How are the tests?' }])
  })

  it('stays off when the user ends it there, until the page comes on show again', async () => {
    const page = await quiet()
    await show(page, 'voice')
    await settle(() => { press('End voice') })
    expect([phase(page), field()]).toEqual(['off', null])
    // The page that is on show already does not come on show, and a render says nothing.
    await show(page, 'voice')
    render(<div />)
    await show(page, 'none')
    expect([phase(page), asked('start').length]).toEqual(['off', 1])
    await show(page, 'voice')
    expect([phase(page), asked('start').length, host.made]).toEqual(['on', 2, 1])
  })

  it('does not start on a page that was on show already when it was brought', async () => {
    const page = await quiet()
    page.dispose()
    page.setPanel('voice')
    const { bringVoiceWithPage } = await import('../../page/voice-with-page.ts')
    await settle(() => { page.dispose = bringVoiceWithPage() })
    expect([phase(page), host.requests]).toEqual(['off', []])
  })

  it('does not start where the user has turned that off, nor does its field open', async () => {
    startWithPage(false)
    const page = await load()
    await show(page, 'voice')
    expect([phase(page), host.requests, rig.mic.opens]).toEqual(['off', [], 0])
    await settle(() => { void page.live.startLiveVoice() })
    expect([phase(page), field()]).toEqual(['on', null])
  })

  it('leaves voice with the tab that has it', async () => {
    takeClock()
    const first = await load()
    const second = await load()
    await pass(4_000)
    await show(second, 'voice')
    await pass(4_000)
    expect([phase(first), phase(second), host.live?.id]).toEqual(['on', 'off', 's1'])
  })

  it('leaves it with the phone, which has taken it from here, until the user asks for it', async () => {
    const page = await load()
    await settle(() => { answer('start', new URLSearchParams(), { resume: true }) })
    expect(page.live.getLiveVoice()).toMatchObject({ phase: 'off', fate: 'moved' })
    host.requests = []
    await show(page, 'voice')
    expect([phase(page), asked('start'), host.live?.id]).toEqual(['off', [], 's2'])
    await settle(() => { void page.live.startLiveVoice() })
    expect([phase(page), host.live?.id, host.made]).toEqual(['on', 's3', 1])
  })

  it('does not start in a browser that a script drives', async () => {
    const page = await quiet()
    pretend(navigator, 'webdriver', true)
    await show(page, 'voice')
    expect([phase(page), host.requests]).toEqual(['off', []])
  })

  it('is the one the page is starting already, whose field opens once it takes a message', async () => {
    const slow = Promise.withResolvers<undefined>()
    host.slow.set('start', () => slow.promise)
    const page = await load()
    await show(page, 'voice')
    expect([phase(page), field()]).toEqual(['starting', null])
    host.slow.clear()
    await settle(() => { slow.resolve(undefined) })
    expect([phase(page), asked('start').length]).toEqual(['on', 1])
    expect(document.activeElement).toBe(field())
  })

  it('opens no field where the page has gone by then', async () => {
    const slow = Promise.withResolvers<undefined>()
    host.slow.set('start', () => slow.promise)
    const page = await load()
    await show(page, 'voice')
    await show(page, 'none')
    host.slow.clear()
    await settle(() => { slow.resolve(undefined) })
    expect([phase(page), field()]).toEqual(['on', null])
  })

  it('leaves the keyboard in the field that has it, such as another one of the page', async () => {
    const page = await load()
    const shell = document.body.appendChild(document.createElement('textarea'))
    shell.focus()
    await show(page, 'voice')
    expect([field() === null, document.activeElement]).toEqual([false, shell])
    shell.remove()
    // Pressed for, it has it.
    act(() => { press('Type a message') })
    act(() => { press('Type a message') })
    expect(document.activeElement).toBe(field())
  })

  it('does not start any more once it is taken out', async () => {
    const page = await quiet()
    page.dispose()
    await show(page, 'voice')
    expect([phase(page), host.requests]).toEqual(['off', []])
  })
})

describe('the talking face', () => {
  it('is told when the voice begins to think and when it no longer does', async () => {
    const { live } = await talking()
    // Of the same modules as the page.
    const { pageFace } = await import('../../page/voice-face.ts')
    const told: boolean[] = []
    vi.spyOn(pageFace, 'think').mockImplementation((on) => { if (told.at(-1) !== on) told.push(on) })
    await speak('hello')
    expect([live.getLiveVoice().view.state, told.at(-1)]).toEqual(['thinking', true])
    await settle(() => { host.say(7, 0, 'Hi there.') })
    expect([live.getLiveVoice().view.state, told]).toEqual(['speaking', [false, true, false]])
  })
})

describe('trouble on the way', () => {
  it('ends nothing on the host, which goes on with the headset button', async () => {
    const { live } = await talking()
    await settle(() => { host.send('error', { message: 'Claude needs a login.', fatal: true }) })
    expect(asked('stop')).toEqual([])
    expect(screen.getByRole('alert').textContent).toContain('Voice stopped on this page: Claude needs a login. The session is still running')
    await settle(() => { void live.startLiveVoice() })
    expect([host.made, host.live?.id]).toEqual([1, 's2'])
  })

  it('is called an end when the host has ended it', async () => {
    await talking()
    await settle(() => {
      host.send('error', { message: 'Another voice session was started.', fatal: true })
      host.live = undefined
    })
    expect(screen.getByRole('alert').textContent).toContain('Voice session ended: Another voice session was started.')
  })
})

describe('the talk that the user ends', () => {
  const WORKING = { state: 'working', task: 'Run the tests', activity: 'Bash', sessionId: 'abc', cwd: '/w' }

  it('falls silent at once, and leaves the session with its work at the host', async () => {
    const { live } = await talking()
    await settle(() => {
      if (host.live !== undefined) host.live.worker = WORKING
      host.send('worker', WORKING)
      host.say(1, 0, 'The build is done.', 'news')
    })
    expect(sounding).toHaveLength(1)
    act(() => { press('End voice') })
    expect([sounding, rig.mic.opens - rig.mic.stops]).toEqual([[], 0])
    await settle()
    expect(lock.held).toBe(false)
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', problem: '', fate: 'running' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect([asked('stop'), host.live?.id, markerText()]).toEqual([[], 's1', null])
  })

  it('goes on with the next start here, with what had not been told and the microphone open', async () => {
    const { live } = await talking()
    await settle(() => {
      if (host.live !== undefined) host.live.worker = WORKING
      press('Mute mic')
      host.say(1, 0, 'The build is done.', 'news')
    })
    await settle(() => { press('End voice') })
    await settle(() => { void live.startLiveVoice() })
    expect(asked('start')).toEqual([{ resume: true }, { resume: true, left: { seen: 1, untold: [1] } }])
    expect([host.made, host.live?.id, asked('stop')]).toEqual([1, 's2', []])
    expect(live.getLiveVoice()).toMatchObject({ phase: 'on', view: { muted: false, worker: { state: 'working', task: 'Run the tests' } } })
  })

  it('goes on with a start on the next page, which does not make one by itself', async () => {
    await talking()
    await settle(() => { press('End voice') })
    const { live } = await reload()
    expect([host.requests, live.getLiveVoice().phase]).toEqual([[], 'off'])
    await settle(() => { void live.startLiveVoice() })
    expect([asked('start'), host.made, host.live?.id]).toEqual([[{ resume: true }], 1, 's2'])
  })

  it('has a permission that Claude Code waits for on show again', async () => {
    const { live } = await talking()
    await settle(() => {
      const ask = { askId: 'p1', kind: 'permission', title: 'Claude Code needs approval: Bash', detail: 'rm x', options: [] }
      host.live?.asks.push(ask)
      host.send('ask', ask)
    })
    await settle(() => { press('End voice') })
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
    await settle(() => { void live.startLiveVoice() })
    passMoment()
    await settle(() => { press('Allow') })
    expect(asked('answer')).toEqual([{ session: 's2', askId: 'p1', allow: true }])
  })

  it('is not told again what another page has told meanwhile, nor what another session is about', async () => {
    const { live } = await talking()
    const leave = (): Promise<void> => settle(() => {
      host.say(1, 0, 'The build is done.', 'news')
      void live.stopLiveVoice()
    })
    await leave()
    // Another page has it for a while.
    answer('start', new URLSearchParams(), { resume: true })
    await settle(() => { void live.startLiveVoice() })
    expect(asked('start').at(-1)).toEqual({ resume: true })
    await leave()
    // Another page has started a new one.
    host.begin()
    await settle(() => { void live.startLiveVoice() })
    expect(asked('start').at(-1)).toEqual({ resume: true })
    expect([live.getLiveVoice().phase, host.made]).toEqual(['on', 2])
  })

  it('is not taken from the next start by its own, which the host had not answered', async () => {
    const first = Promise.withResolvers<undefined>()
    host.slow.set('start', () => first.promise)
    const { live } = await load()
    await settle(() => { void live.startLiveVoice() })
    await settle(() => { void live.stopLiveVoice() })
    await settle(() => { void live.startLiveVoice() })
    // The second one waits, or it could reach the host before the first.
    expect([asked('start'), live.getLiveVoice().phase]).toEqual([[{ resume: true }], 'starting'])
    host.slow.clear()
    await settle(() => { first.resolve(undefined) })
    expect([asked('start').length, live.getLiveVoice().phase, host.made, asked('stop')]).toEqual([2, 'on', 1, []])
    await speak('hello')
    expect(asked('say')).toEqual([{ session: 's2', text: 'hello' }])
  })

  it('claims nothing when it is over before the host was asked, neither a new session nor another page’s', async () => {
    const { live } = await load()
    const inOneGo = (): Promise<void> => settle(() => {
      void live.startLiveVoice()
      void live.stopLiveVoice()
    })
    await inOneGo()
    expect(host.made).toBe(0)
    host.begin()
    await inOneGo()
    expect([asked('start'), asked('stop'), host.live?.id, rig.mic.opens - rig.mic.stops]).toEqual([[], [], 's1', 0])
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', fate: 'ended' })
    await settle(() => { void live.startLiveVoice() })
    expect([live.getLiveVoice().phase, host.live?.id]).toEqual(['on', 's2'])
  })

  it('stays where it is while a page is still taking it up', async () => {
    await talking()
    await unload()
    const answered = Promise.withResolvers<undefined>()
    host.slow.set('current', () => answered.promise)
    const { live } = await load()
    await settle(() => { void live.stopLiveVoice() })
    await settle(() => { answered.resolve(undefined) })
    expect([asked('start'), asked('stop'), host.live?.id, rig.mic.opens]).toEqual([[], [], 's1', 0])
  })

  it('is the new session’s after New session, also when the host could not be told of the end of the old one', async () => {
    const { live } = await talking()
    host.down.add('stop')
    await renew()
    host.down.clear()
    expect([asked('start').at(-1), host.made]).toEqual([{ resume: false }, 2])
    await settle(() => { press('End voice') })
    await settle(() => { void live.startLiveVoice() })
    expect(asked('start').at(-1)).toMatchObject({ resume: true })
    expect([live.getLiveVoice().phase, host.made, host.live?.id]).toEqual(['on', 2, 's3'])
  })

  it('is one new session after New session, however soon it is ended and started again', async () => {
    const { live } = await talking()
    const slow = Promise.withResolvers<undefined>()
    host.slow.set('start', () => slow.promise)
    await renew()
    await settle(() => { void live.stopLiveVoice() })
    await settle(() => { void live.startLiveVoice() })
    host.slow.clear()
    await settle(() => { slow.resolve(undefined) })
    expect(asked('start')).toEqual([{ resume: true }, { resume: false }, { resume: true }])
    expect([live.getLiveVoice().phase, host.made, host.live?.id]).toEqual(['on', 2, 's3'])
  })

  it('is not the old session when New session was given up before the host was asked for one', async () => {
    const slow = Promise.withResolvers<undefined>()
    host.slow.set('start', () => slow.promise)
    const { live } = await load()
    await settle(() => { void live.startLiveVoice() })
    await settle(() => { void live.renewLiveVoice() })
    await settle(() => { void live.stopLiveVoice() })
    await settle(() => { void live.startLiveVoice() })
    host.slow.clear()
    await settle(() => { slow.resolve(undefined) })
    expect([asked('stop'), asked('start').length]).toEqual([[{ session: 's1' }], 2])
    expect([live.getLiveVoice().phase, host.made]).toEqual(['on', 2])
  })
})

describe('the New session button', () => {
  it('ends this session and starts another at once while nothing is being worked on', async () => {
    const { live } = await talking()
    await settle(() => { host.say(1, 0, 'Hello.') })
    await settle(() => { press('Mute mic') })
    await renew()
    expect(asked('stop')).toEqual([{ session: 's1' }])
    expect(asked('start').at(-1)).toEqual({ resume: false })
    expect([host.made, shownLines(), live.getLiveVoice().phase]).toEqual([2, [], 'on'])
    // It was not asked to open the microphone.
    expect(live.getLiveVoice().view.muted).toBe(true)
  })

  it.each(['working', 'asking'])('asks once more while the worker is %s, and takes that back after a while', async (state) => {
    await talking()
    await settle(() => { host.send('worker', { state, task: 'Run the tests', activity: '', sessionId: 'abc', cwd: '/w' }) })
    act(() => { press('More') })
    vi.useFakeTimers()
    act(() => { press('New session') })
    expect([host.made, asked('stop')]).toEqual([1, []])
    expect(screen.getByRole('button', { name: 'Confirm new session' }).className).toBe('cc-kill')
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(screen.queryByRole('button', { name: 'Confirm new session' })).toBeNull()
    vi.useRealTimers()
    await renew()
    await settle(() => { press('Confirm new session') })
    expect([host.made, asked('stop')]).toEqual([2, [{ session: 's1' }]])
  })
})

describe('a browser that plays nothing yet', () => {
  const NOTE = 'The browser plays no sound here yet. Click anywhere or press a key to hear the voice; it waits until then.'

  it('keeps everything until the user clicks, and says so', async () => {
    await talking()
    await unload()
    audio = 'waits'
    const { live } = await load()
    await settle(() => { host.say(1, 0, 'The build is done.', 'news') })
    expect(document.body.textContent).not.toContain(NOTE)
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 550) }) })
    expect(document.body.textContent).toContain(NOTE)
    expect([spoken, shownLines()]).toEqual([[], []])
    // The browser opens the output for a click, once it is asked again.
    await settle(() => {
      audio = 'opens'
      fireEvent.pointerDown(document.body)
    })
    expect(spoken).toEqual(['The build is done.'])
    expect(shownLines()).toEqual(['VoiceThe build is done.'])
    expect(live.getLiveVoice().soundBlocked).toBe(false)
    expect(document.body.textContent).not.toContain(NOTE)
  })

  it('has the page left again tell what waited', async () => {
    await talking()
    await unload()
    audio = 'waits'
    await load()
    await settle(() => { host.say(1, 0, 'The build is done.', 'news') })
    await reload()
    expect(asked('start')).toEqual([{ resume: true, session: 's2', left: { seen: 1, untold: [1] } }])
  })

  it('says nothing about it when the output opens with the microphone', async () => {
    await talking()
    await unload()
    // Asked before the microphone is open it waits; asked after, it opens.
    audio = 'waits'
    host.slow.set('start', () => { audio = 'opens' })
    const { live } = await load()
    await settle(() => { host.say(1, 0, 'The build is done.', 'news') })
    expect(spoken).toEqual(['The build is done.'])
    expect(live.getLiveVoice().soundBlocked).toBe(false)
  })

  it('takes back what the synthesizer refused, and speaks it after a key press', async () => {
    await talking()
    await unload()
    synthesizer = 'refuses'
    const { live } = await load()
    await settle(() => {
      host.say(1, 0, 'The build is done.', 'news')
      host.say(1, 1, 'All tests pass.', 'news')
    })
    expect([spoken, live.getLiveVoice().soundBlocked]).toEqual([[], true])
    synthesizer = 'plays'
    await settle(() => { fireEvent.keyDown(document.body, { key: 'a' }) })
    await settle(finishPiece)
    expect(spoken).toEqual(['The build is done.', 'All tests pass.'])
    expect(live.getLiveVoice().soundBlocked).toBe(false)
  })

  it('does not wait on a page that has been used, where a refusal has another reason', async () => {
    Object.defineProperty(window.navigator, 'userActivation', { configurable: true, value: { hasBeenActive: true } })
    try {
      synthesizer = 'refuses'
      const { live } = await talking()
      await settle(() => { host.say(1, 0, 'The build is done.', 'news') })
      expect(live.getLiveVoice().soundBlocked).toBe(false)
      expect(document.body.textContent).toContain('Speech error: not-allowed')
      expect(shownLines()).toEqual(['VoiceThe build is done.'])
    } finally {
      Reflect.deleteProperty(window.navigator, 'userActivation')
    }
  })

  it('goes on without the output when that cannot be opened at all', async () => {
    audio = 'fails'
    const { live } = await talking()
    await settle(() => { host.say(1, 0, 'Hello.') })
    expect([spoken, live.getLiveVoice().soundBlocked]).toEqual([['Hello.'], false])
  })
})

describe('what the host is told besides the words', () => {
  /** What each request carries for the record, by route, without those that carry nothing. */
  function records(): [string, unknown][] {
    return vi.mocked(fetch).mock.calls.flatMap(([input, init]) => {
      const header = new Headers(init?.headers).get('x-voice-record')
      return header === null ? [] : [[(input as string).replace('/voice-agent/', ''), JSON.parse(header)]]
    })
  }

  it('is that a reply was stopped by hand, and when each turn sounded', async () => {
    vi.stubGlobal('fetch', vi.fn(fetch))
    const { live } = await talking()
    await speak('run the tests')
    await settle(() => { host.say(7, 0, 'Let me see.') })
    await settle(() => { press('Stop talking') })
    await speak('what time is it')
    await settle(() => { void live.stopLiveVoice() })
    expect(asked('interrupt')).toEqual([{ session: 's1', turn: 7 }])
    expect(asked('say')).toEqual([
      { session: 's1', text: 'run the tests' }, { session: 's1', text: 'what time is it', heard: 'Let me see.', stopped: true },
    ])
    const speech = { began: expect.any(Number) as number, ended: expect.any(Number) as number }
    const ago = expect.any(Number) as number
    expect(records()).toEqual([
      ['say', { speech: expect.objectContaining(speech) as object, lines: [] }],
      ['interrupt', { lines: [{ kind: 'sound', turn: 7, ago }, { kind: 'stopped', turn: 7, ago }] }],
      ['say', { speech: expect.objectContaining(speech) as object, lines: [] }],
    ])
    expect(JSON.stringify(records())).not.toMatch(/tests|see|time/)
  })
})
