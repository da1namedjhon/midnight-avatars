// The live session's wire format: the posts, the stream's events, and the two
// very different things that arrive under the name `error`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chooseVoiceModel, createVoiceHost, effortName, fetchVoiceModels, modelName, parseHostEvent, recordLine, recordPiece,
  VoiceHostError,
} from '../../page/voice-live-host.ts'
import type { HostEvent } from '../../page/voice-live-host.ts'
import type { Fetch } from '../../page/voice-local.ts'

class FakeStream {
  readyState = 1
  closed = false
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener])
  }

  close(): void { this.closed = true }

  /** Deliver a frame; without data it is the connection's own event. */
  emit(type: string, data?: unknown): void {
    const event = (data === undefined ? {} : { data: JSON.stringify(data) }) as Event
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

function hostAnswering(body: unknown, status = 200, type = 'application/json') {
  const requests: { url: string; init: RequestInit | undefined }[] = []
  const fetchFn = ((url: string, init?: RequestInit) => {
    requests.push({ url, init })
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': type } }))
  }) as unknown as Fetch
  return { host: createVoiceHost(fetchFn, url => new FakeStream(url)), fetchFn, requests }
}

/** The JSON body of one recorded request. */
function bodyOf(init: RequestInit | undefined): unknown {
  return JSON.parse(init?.body as string)
}

/** What one request carries for the record; undefined for nothing. */
function recordOf(init: RequestInit | undefined): unknown {
  const header = new Headers(init?.headers).get('x-voice-record')
  return header === null ? undefined : JSON.parse(header)
}

describe('the record', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('goes along with the next request about the session, once, and says how long ago each thing was', async () => {
    const { host, requests } = hostAnswering({ turn: 4 })
    recordLine({ kind: 'sound', turn: 3 })
    vi.advanceTimersByTime(1_200)
    recordLine({ kind: 'cut', turn: 3 })
    vi.advanceTimersByTime(300)
    await host.interrupt('s1', 3)
    await host.say('s1', 'hello', undefined, false, { speech: { began: 900, ended: 600, late: 2 } })
    await host.say('s1', 'hello')
    expect(requests.map(one => recordOf(one.init))).toEqual([
      { lines: [{ kind: 'sound', turn: 3, ago: 1_500 }, { kind: 'cut', turn: 3, ago: 300 }] },
      { speech: { began: 900, ended: 600, late: 2 }, lines: [] },
      undefined,
    ])
    expect(new Headers(requests[0]?.init?.headers).get('content-type')).toBe('application/json')
  })

  it('goes along with the end of the session, and is not kept for a new one', async () => {
    const { host, requests } = hostAnswering({ session: 's2', resumed: false })
    recordLine({ kind: 'sound', turn: 8 })
    await host.stop('s1')
    recordLine({ kind: 'sound', turn: 9 })
    await host.start({ resume: false })
    await host.stop('s2')
    expect(requests.map(one => recordOf(one.init))).toEqual([{ lines: [{ kind: 'sound', turn: 8, ago: 0 }] }, undefined, undefined])
  })

  it('is kept while the session goes on under another id', async () => {
    const { host, requests } = hostAnswering({ session: 's2', resumed: true })
    recordLine({ kind: 'sound', turn: 9 })
    await host.start({ resume: true })
    await host.stop('s2')
    expect(requests.map(one => recordOf(one.init))).toEqual([undefined, { lines: [{ kind: 'sound', turn: 9, ago: 0 }] }])
  })

  it('stays small enough for a header, however long nothing is asked of the host', async () => {
    const { host, requests } = hostAnswering({ ok: true })
    for (let turn = 1; turn <= 500; turn += 1) recordLine({ kind: 'unheard', turn })
    vi.advanceTimersByTime(86_400_000)
    await host.interrupt('s1', 3)
    const header = new Headers(requests[0]?.init?.headers).get('x-voice-record') ?? ''
    expect(header.length).toBeLessThan(4_096)
    expect(header).toContain('"turn":500')
    expect(header).not.toContain('"turn":450,')
  })

  it('counts a piece of speech to the turn that sounded last, and to none before one has in this session', async () => {
    const { host, requests } = hostAnswering({ session: 's2', resumed: false })
    recordLine({ kind: 'sound', turn: 7 })
    await host.start({ resume: false })
    const piece = { rate: 10_880, made: 2_000, took: 1_838, hz: 44_100, pitch: 218, letters: 30 }
    recordPiece(piece)
    recordLine({ kind: 'sound', turn: 1 })
    recordLine({ kind: 'unheard', turn: 2 })
    recordPiece(piece)
    await host.stop('s2')
    expect(recordOf(requests[1]?.init)).toEqual({
      lines: [{ kind: 'sound', turn: 1, ago: 0 }, { kind: 'unheard', turn: 2, ago: 0 }, { kind: 'clock', turn: 1, ago: 0, ...piece }],
    })
  })

  it('keeps the latest pieces of a long reply, which never cost another line or make it too long for the host', async () => {
    const { host, requests } = hostAnswering({ ok: true })
    const start = { held: 12_345, why: 3, picture: 1, mouth: -12_345 }
    recordLine({ kind: 'sound', turn: 1_234 })
    for (let made = 10_001; made <= 10_060; made += 1) {
      if (made > 10_041) recordLine({ kind: 'face', turn: 1_234, ...start })
      recordPiece({ rate: 10_880, made, took: 11_347, hz: 44_100, source: 24_000, pitch: 218, letters: 187, quiet: 3_600_000, waits: 213 })
    }
    vi.advanceTimersByTime(86_400_000)
    await host.interrupt('s1', 3)
    const { lines } = recordOf(requests[0]?.init) as { lines: { kind: string; made?: number }[] }
    expect(lines.filter(line => line.kind !== 'clock')).toHaveLength(20)
    expect(lines.flatMap(line => line.made ?? [])).toEqual(Array.from({ length: 30 }, (_, at) => 10_031 + at))
    // The host takes 8192, and the numbers of an utterance are some 400 more.
    expect(new Headers(requests[0]?.init?.headers).get('x-voice-record')?.length).toBeLessThan(7_700)
    recordLine({ kind: 'sound', turn: 5 })
    recordPiece({ made: 1, hz: 1, pitch: 0 })
    for (let turn = 1; turn <= 49; turn += 1) recordLine({ kind: 'unheard', turn })
    await host.interrupt('s1', 3)
    const later = recordOf(requests[1]?.init) as { lines: { kind: string }[] }
    expect([later.lines.length, later.lines[0]?.kind, later.lines.some(line => line.kind === 'clock')]).toEqual([50, 'sound', false])
  })
})

describe('the posts', () => {
  it('sends an utterance, with what was heard only when a reply was cut off', async () => {
    const { host, requests } = hostAnswering({ turn: 4 })
    expect(await host.say('s1', 'hello')).toEqual({ turn: 4 })
    await host.say('s1', 'stop', 'Well, the')
    await host.say('s1', 'wait', '')
    expect(requests.map(one => one.url)).toEqual(['/voice-agent/say', '/voice-agent/say', '/voice-agent/say'])
    expect(requests.map(one => bodyOf(one.init))).toEqual([
      { session: 's1', text: 'hello' },
      { session: 's1', text: 'stop', heard: 'Well, the' },
      { session: 's1', text: 'wait', heard: '' },
    ])
  })

  it('is told which of two avatars answers an utterance, and nothing of it while one talks', async () => {
    expect(await hostAnswering({ turn: 4, place: 2, avatar: 'una' }).host.say('s1', 'hello')).toEqual({ turn: 4, avatar: 'una' })
    expect(await hostAnswering({ turn: 4, avatar: '' }).host.say('s1', 'hello')).toEqual({ turn: 4 })
    await expect(hostAnswering({ avatar: 'una' }).host.say('s1', 'hello')).rejects.toThrow('gave the reply no turn')
  })

  it('says that an utterance was only talk, and nothing about it for any other', async () => {
    const { host, requests } = hostAnswering({ turn: 4 })
    await host.say('s1', 'hello', undefined, true)
    await host.say('s1', 'hello', 'Well', false)
    expect(requests.map(one => bodyOf(one.init))).toEqual([
      { session: 's1', text: 'hello', chat: true }, { session: 's1', text: 'hello', heard: 'Well' },
    ])
  })

  it('says in fields of their own that a reply was not heard and that one was stopped', async () => {
    const { host, requests } = hostAnswering({ turn: 4 })
    await host.say('s1', 'hello', undefined, false, { unheard: true })
    await host.say('s1', 'hello', '', false, { stopped: true, unheard: false })
    await host.say('s1', 'hello', undefined, false, { stopped: false, unheard: false, speech: { began: 900, ended: 600 } })
    expect(requests.map(one => bodyOf(one.init))).toEqual([
      { session: 's1', text: 'hello', unheard: true }, { session: 's1', text: 'hello', heard: '', stopped: true }, { session: 's1', text: 'hello' },
    ])
  })

  it('switches Chat only, which an older server does not have', async () => {
    const { host, requests } = hostAnswering({ ok: true })
    await host.chatOnly('s1', true)
    await host.chatOnly('s1', false)
    expect(requests.map(one => [one.url, one.init?.method, bodyOf(one.init)])).toEqual([
      ['/voice-agent/chat-only', 'POST', { session: 's1', on: true }], ['/voice-agent/chat-only', 'POST', { session: 's1', on: false }],
    ])
    await expect(hostAnswering('', 405, 'text/plain').host.chatOnly('s1', true)).rejects.toThrow('has no Chat only. Restart')
  })

  it('answers a permission and a question in the contract’s two shapes', async () => {
    const { host, requests } = hostAnswering({ ok: true })
    await host.answer('s1', 'a1', { allow: false })
    await host.answer('s1', 'a2', { answers: 'Blue' })
    expect(requests.map(one => bodyOf(one.init))).toEqual([
      { session: 's1', askId: 'a1', allow: false },
      { session: 's1', askId: 'a2', answers: 'Blue' },
    ])
  })

  it('lets the stop outlive the page', async () => {
    const { host, requests } = hostAnswering({ ok: true })
    await host.stop('s1')
    expect(requests[0]?.init?.keepalive).toBe(true)
  })

  it('asks for the running session or a new one, and is told which it got', async () => {
    const { host, requests } = hostAnswering({ session: 's2', resumed: true })
    expect(await host.start({ resume: true, session: 's1', left: { seen: 4, untold: [3] } })).toEqual({ session: 's2', resumed: true })
    await host.start({ resume: false })
    expect(requests.map(one => bodyOf(one.init))).toEqual([
      { resume: true, session: 's1', left: { seen: 4, untold: [3] } }, { resume: false },
    ])
    // An older host has only ever started new ones, and does not say so.
    expect(await hostAnswering({ session: 's1' }).host.start({ resume: true })).toEqual({ session: 's1', resumed: false })
    await expect(hostAnswering({}).host.start({ resume: true })).rejects.toThrow('started no session')
  })

  it('asks whether a session runs, without changing anything', async () => {
    const { host, requests } = hostAnswering({ running: true })
    expect(await host.running('s 1')).toBe(true)
    expect(requests.map(one => [one.url, one.init?.method])).toEqual([['/voice-agent/current?session=s+1', undefined]])
    expect(await hostAnswering({ running: false }).host.running('s1')).toBe(false)
    await expect(hostAnswering('<!doctype html>', 200, 'text/html').host.running('s1')).rejects.toMatchObject({ fatal: true })
    await expect(hostAnswering({ error: 'shutting down' }, 503).host.running('s1')).rejects.toMatchObject({ fatal: false })
  })

  it('asks whether another page has taken a session, by a route that only reads', async () => {
    const { host, requests } = hostAnswering({ error: 'taken over' }, 410)
    expect(await host.taken('s 1')).toBe(true)
    expect(requests.map(one => [one.url, one.init?.method])).toEqual([['/voice-agent/worker/agent?session=s+1&id=none', undefined]])
    expect(await hostAnswering({ error: 'no such agent' }, 404).host.taken('s1')).toBe(false)
    await expect(hostAnswering({ error: 'shutting down' }, 503).host.taken('s1')).rejects.toMatchObject({ fatal: false })
  })

  it('knows an unclaimed route from an answer', async () => {
    const { host } = hostAnswering('<!doctype html>', 200, 'text/html')
    await expect(host.start({ resume: true })).rejects.toThrow('Restart the app')
  })

  it('passes the host’s own words on, and says whether the session survives them', async () => {
    const failure = async (status: number): Promise<VoiceHostError> => {
      const { host } = hostAnswering({ error: 'nope' }, status)
      return await host.say('s1', 'x').then(() => { throw new Error('resolved') }, (error: unknown) => error as VoiceHostError)
    }
    expect(await failure(404)).toMatchObject({ message: 'nope', fatal: true })
    expect(await failure(403)).toMatchObject({ fatal: true })
    expect(await failure(410)).toMatchObject({ fatal: true, status: 410 })
    expect(await failure(409)).toMatchObject({ fatal: false, status: 409 })
    expect(await failure(500)).toMatchObject({ fatal: false })
  })

  it('calls an unreachable host unreachable', async () => {
    const host = createVoiceHost(() => Promise.reject(new TypeError('x')), url => new FakeStream(url))
    await expect(host.say('s1', 'x')).rejects.toThrow('The app’s server does not answer')
  })
})

describe('a typed message', () => {
  it('goes to the worker’s own route', async () => {
    const { host, requests } = hostAnswering({ ok: true, as: 'answer' })
    await host.sendWorker('s1', 'fix it\nplease')
    expect(requests.map(one => [one.url, one.init?.method])).toEqual([['/voice-agent/worker/send', 'POST']])
    expect(bodyOf(requests[0]?.init)).toEqual({ session: 's1', text: 'fix it\nplease' })
  })

  it('cannot be sent to an older server, which says a restart is needed', async () => {
    for (const { host } of [hostAnswering('', 405, 'text/plain'), hostAnswering('<html>', 200, 'text/html')]) {
      await expect(host.sendWorker('s1', 'x')).rejects.toThrow('Restart the app to type')
    }
  })

  it('is refused in the host’s words, or because the page is not on that PC', async () => {
    await expect(hostAnswering({ error: 'body too large' }, 413).host.sendWorker('s1', 'x')).rejects.toThrow('body too large')
    await expect(hostAnswering('not from here', 403, 'text/plain').host.sendWorker('s1', 'x')).rejects.toThrow('Only the PC')
  })
})

describe('what an agent did', () => {
  const never = new AbortController().signal

  it('is asked for from the newest entry on, and read field by field', async () => {
    const entry = { id: 5, kind: 'tool', text: 'Read', detail: 'a.ts' }
    const { host, requests } = hostAnswering({ state: 'running', entries: [entry, { id: 6, kind: 'thinking', text: 'hm' }, null, 'x'] })
    expect(await host.agentLog('s 1', 'a&b', 4, never)).toEqual({ state: 'running', entries: [entry] })
    expect(requests.map(one => [one.url, one.init?.method])).toEqual([['/voice-agent/worker/agent?session=s+1&id=a%26b&after=4', undefined]])
    for (const [state, read] of [['done', 'done'], ['failed', 'failed'], ['stopped', 'stopped'], ['paused', 'done']]) {
      expect(await hostAnswering({ state }).host.agentLog('s', 'a', 0, never)).toEqual({ state: read, entries: [] })
    }
  })

  it('cannot be had from an older server, which says a restart is needed', async () => {
    for (const { host } of [hostAnswering('<html>', 200, 'text/html'), hostAnswering('', 404, 'text/plain')]) {
      await expect(host.agentLog('s', 'a', 0, never)).rejects.toMatchObject({ message: expect.stringContaining('Restart the app') as string, fatal: true })
    }
  })

  it('is told apart from a log the host has dropped, and from a page that is not on that PC', async () => {
    await expect(hostAnswering({ error: 'voice-agent: no such agent' }, 404).host.agentLog('s', 'a', 0, never))
      .rejects.toMatchObject({ message: 'The app’s server no longer keeps what this agent did.', fatal: true })
    await expect(hostAnswering('not from here', 403, 'text/plain').host.agentLog('s', 'a', 0, never)).rejects.toThrow('Only the PC')
  })

  it('gives the request up when it is told to', async () => {
    const signals: (AbortSignal | null | undefined)[] = []
    const host = createVoiceHost(((_url: string, init?: RequestInit) => {
      signals.push(init?.signal)
      return new Promise(() => undefined)
    }) as unknown as Fetch, url => new FakeStream(url))
    const leaving = new AbortController()
    void host.agentLog('s', 'a', 0, leaving.signal)
    expect(signals[0]?.aborted).toBe(false)
    leaving.abort()
    expect(signals[0]?.aborted).toBe(true)
  })
})

describe('the models', () => {
  const models = {
    frontModel: { value: 'sonnet', default: 'haiku', options: ['haiku', 'sonnet'] },
    frontEffort: { value: '', default: '', options: ['', 'low'] },
    workerModel: { value: '', default: '', options: ['', 'opus'] },
  }

  it('are read without a session, and changed one at a time', async () => {
    const { fetchFn, requests } = hostAnswering(models)
    expect(await fetchVoiceModels(fetchFn)).toEqual(models)
    expect(await chooseVoiceModel(fetchFn, 'workerModel', 'opus')).toEqual(models)
    expect(requests.map(one => [one.url, one.init?.method])).toEqual([
      ['/voice-agent/config?double=1&triple=1', undefined], ['/voice-agent/config?double=1&triple=1', 'POST'],
    ])
    expect(bodyOf(requests[1]?.init)).toEqual({ workerModel: 'opus' })
  })

  it('cannot be had from an older server, which says a restart is needed', async () => {
    for (const { fetchFn } of [hostAnswering('<html>', 200, 'text/html'), hostAnswering({}), hostAnswering({ frontModel: 'haiku' })]) {
      await expect(fetchVoiceModels(fetchFn)).rejects.toThrow('Restart the app')
    }
  })

  it('have the worker’s effort only where the server has it, and then whole', async () => {
    const workerEffort = { value: '', default: '', options: ['', 'medium', 'max'] }
    expect(await fetchVoiceModels(hostAnswering({ ...models, workerEffort }).fetchFn)).toStrictEqual({ ...models, workerEffort })
    expect(await fetchVoiceModels(hostAnswering(models).fetchFn)).toStrictEqual(models)
    await expect(fetchVoiceModels(hostAnswering({ ...models, workerEffort: 'max' }).fetchFn)).rejects.toThrow('Restart the app')
  })

  it('are not blamed on the server’s age when it refused the page', async () => {
    const { fetchFn } = hostAnswering('not available remotely', 403, 'text/plain; charset=utf-8')
    await expect(fetchVoiceModels(fetchFn)).rejects.toThrow('Only the PC that the app runs on')
    // The phone's page offers nothing that only the PC may do.
    vi.stubGlobal('location', { hostname: 'pc.example' })
    await expect(fetchVoiceModels(fetchFn)).rejects.toThrow('The PC refused this request of the phone.')
    vi.unstubAllGlobals()
  })

  it('pass the host’s refusal on', async () => {
    const { fetchFn } = hostAnswering({ error: 'voice-agent: frontModel must be one of "haiku"' }, 400)
    await expect(chooseVoiceModel(fetchFn, 'frontModel', 'gpt')).rejects.toThrow('must be one of')
  })
})

describe('parseHostEvent', () => {
  it('reads every event of the contract', () => {
    const read = (type: Parameters<typeof parseHostEvent>[0], data: unknown): HostEvent | null =>
      parseHostEvent(type, JSON.stringify(data))
    expect(read('sound', { turn: 1, index: 2, source: 'news', avatar: 'a', file: 'sigh-1.wav' }))
      .toEqual({ type: 'sound', turn: 1, index: 2, source: 'news', sound: { avatar: 'a', file: 'sigh-1.wav', thinking: false } })
    expect(read('sound', { turn: 1, index: 0, avatar: 'a', file: 'hmm-1.wav', thinking: true })).toMatchObject({ source: 'reply', sound: { thinking: true } })
    for (const broken of [{}, { turn: 1, index: 0, avatar: 'a' }, { turn: 1, index: 0, file: 'hmm-1.wav' }, { turn: 1, avatar: 'a', file: 'hmm-1.wav' }]) expect(read('sound', broken)).toBeNull()
    expect(read('murmur', { avatar: 'a', file: 'mmhm-1.wav' })).toEqual({ type: 'murmur', mark: { avatar: 'a', file: 'mmhm-1.wav' } })
    expect([read('murmur', {}), read('murmur', { avatar: 'a' })]).toEqual([{ type: 'murmur', mark: null }, { type: 'murmur', mark: null }])
    expect(read('sentence', { turn: 1, index: 0, text: 'Hi.', source: 'news' }))
      .toEqual({ type: 'sentence', turn: 1, index: 0, text: 'Hi.', source: 'news', mood: 'neutral' })
    // One it does not know, and `thinking`, which no sentence is said in, are neutral.
    expect(['smile', 'concerned', 'amused', 'surprised', 'wink', 'neutral', 'thinking', 'angry', 3].map(mood => read('sentence', { turn: 1, index: 0, text: 'Hi.', mood })))
      .toMatchObject(['smile', 'concerned', 'amused', 'surprised', 'wink', 'neutral', 'neutral', 'neutral', 'neutral'].map(mood => ({ mood })))
    expect(read('turn-end', { turn: 1, interrupted: false })).toEqual({ type: 'turn-end', turn: 1 })
    expect(read('turn-end', { turn: 1, interrupted: true })).toEqual({ type: 'turn-end', turn: 1, interrupted: true })
    expect(read('mode', { chatOnly: true })).toEqual({ type: 'mode', chatOnly: true })
    expect(read('mode', { chatOnly: false })).toEqual({ type: 'mode', chatOnly: false })
    expect(read('worker', { state: 'working', task: 'tests' }))
      .toEqual({ type: 'worker', worker: { state: 'working', task: 'tests', activity: '', sessionId: '', cwd: '' } })
    expect(read('worker', {
      state: 'working', model: 'claude-opus-5-6', effort: 'xhigh', moreHelpers: 2,
      helpers: [{ id: 'a', description: 'Look around', type: 'Explore', model: 'claude-haiku-5-5' }, { id: 'b', description: 'Fix it' }],
    })).toEqual({
      type: 'worker',
      worker: {
        state: 'working', task: '', activity: '', sessionId: '', cwd: '', model: 'claude-opus-5-6', effort: 'xhigh', moreHelpers: 2,
        helpers: [
          { id: 'a', description: 'Look around', type: 'Explore', model: 'claude-haiku-5-5' },
          { id: 'b', description: 'Fix it', type: '', model: '' },
        ],
      },
    })
    expect(read('worker', {
      state: 'idle', moreEndedHelpers: 4,
      endedHelpers: [{ id: 'a', description: 'Look', type: 'Explore', model: 'm', state: 'failed' }, { id: 'b', description: 'Fix', state: 'odd' }, { state: 'done' }],
    })).toEqual({
      type: 'worker',
      worker: {
        state: 'idle', task: '', activity: '', sessionId: '', cwd: '', moreEndedHelpers: 4,
        endedHelpers: [
          { id: 'a', description: 'Look', type: 'Explore', model: 'm', state: 'failed' }, { id: 'b', description: 'Fix', type: '', model: '', state: 'done' },
        ],
      },
    })
    expect(read('ask', { askId: 'a', kind: 'question', title: 'Colour', detail: 'Which?', options: ['Red', { label: 'Blue' }, 3] }))
      .toEqual({ type: 'ask', ask: { askId: 'a', kind: 'question', title: 'Colour', detail: 'Which?', options: ['Red', 'Blue'] } })
    expect(read('worker-log', { id: 3, kind: 'tool', text: 'Run the tests', detail: 'pnpm test' }))
      .toEqual({ type: 'worker-log', entry: { id: 3, kind: 'tool', text: 'Run the tests', detail: 'pnpm test' } })
    expect(read('worker-log', { id: 4, kind: 'done', text: 'Finished' }))
      .toEqual({ type: 'worker-log', entry: { id: 4, kind: 'done', text: 'Finished', detail: '' } })
    expect(read('ask-closed', { askId: 'a' })).toEqual({ type: 'ask-closed', askId: 'a' })
    expect(read('error', { message: 'gone', fatal: true })).toEqual({ type: 'error', message: 'gone', fatal: true })
    expect(read('error', { message: 'elsewhere', fatal: true, moved: true }))
      .toEqual({ type: 'error', message: 'elsewhere', fatal: true, moved: true })
  })

  it('reads the conversation so far, without what is no line or no reply', () => {
    const read = (data: unknown): HostEvent | null => parseHostEvent('conversation', JSON.stringify(data))
    const lines = [{ who: 'you', text: 'Hello' }, { who: 'voice', text: 'Hi.' }]
    expect(read({ lines, reply: { turn: 3, begun: true } })).toStrictEqual({ type: 'conversation', lines, reply: { turn: 3, begun: true } })
    expect(read({ lines, reply: { turn: 3 } })).toStrictEqual({ type: 'conversation', lines, reply: { turn: 3, begun: false } })
    expect(read({ lines: [null, 'x', { who: 'you' }, { who: 'odd', text: 'Hm.' }], reply: { turn: '3' } }))
      .toStrictEqual({ type: 'conversation', lines: [{ who: 'voice', text: 'Hm.' }] })
    expect(read({})).toStrictEqual({ type: 'conversation', lines: [] })
  })

  it('reads when each helper and the latest batch began and ended, and what the host’s clock said', () => {
    const [a, b] = [{ id: 'a', description: 'Look', type: '', model: '' }, { id: 'b', description: 'Fix', type: '', model: '' }]
    const worker = {
      state: 'working', task: '', activity: '', sessionId: '', cwd: '', now: 9_000, batch: { count: 2, startedAt: 1_000 },
      helpers: [{ ...a, startedAt: 1_000 }], endedHelpers: [{ ...b, state: 'done', startedAt: 2_000, endedAt: 5_000 }],
    }
    expect(parseHostEvent('worker', JSON.stringify(worker))).toStrictEqual({ type: 'worker', worker })
    const over = { ...worker, helpers: undefined, batch: { count: 2, startedAt: 1_000, endedAt: 7_000 } }
    expect(parseHostEvent('worker', JSON.stringify(over))).toEqual({ type: 'worker', worker: over })
  })

  it('leaves out a time that is none, and a batch that cannot be used without one', () => {
    const helper = { id: 'a', description: 'Look', type: '', model: '' }
    const worker = { state: 'working', task: '', activity: '', sessionId: '', cwd: '' }
    for (const batch of [undefined, null, 3, {}, { count: 2 }, { count: 0, startedAt: 1 }, { count: 2, startedAt: '1' }]) {
      const sent = {
        ...worker, now: 'noon', batch, helpers: [{ ...helper, startedAt: '8' }], endedHelpers: [{ ...helper, state: 'done', startedAt: null, endedAt: {} }],
      }
      expect(parseHostEvent('worker', JSON.stringify(sent)))
        .toStrictEqual({ type: 'worker', worker: { ...worker, helpers: [helper], endedHelpers: [{ ...helper, state: 'done' }] } })
    }
  })

  it('reads the terminal the worker is on the screen of, and why a task of its is held', () => {
    const worker = { state: 'asking', task: '', activity: '', sessionId: '', cwd: '' }
    const read = (sent: object): HostEvent | null => parseHostEvent('worker', JSON.stringify({ ...worker, ...sent }))
    expect(read({ terminal: { id: 't7', more: 1 }, held: { reason: 'Answer the question first.' } })).toStrictEqual({
      type: 'worker', worker: { ...worker, terminal: { id: 't7' }, held: { reason: 'Answer the question first.' } },
    })
    // A hold without a reason is still one.
    expect(read({ held: {} })).toStrictEqual({ type: 'worker', worker: { ...worker, held: { reason: 'Claude Code cannot take a task right now.' } } })
    for (const wrong of [{ terminal: 't7', held: 'yes' }, { terminal: { id: '' }, held: null }, { terminal: { id: 7 }, held: false }, { terminal: null }]) {
      expect(read(wrong)).toStrictEqual({ type: 'worker', worker })
    }
  })

  it('leaves out of a worker what is no model, no effort, no helper and no count', () => {
    const worker = { state: 'working', task: 'tests', activity: '', sessionId: '', cwd: '' }
    for (const wrong of [
      { model: 7, effort: 3, helpers: 'x', moreHelpers: -1, endedHelpers: 'x', moreEndedHelpers: '2' },
      { model: '', effort: '', helpers: [], moreHelpers: 0, endedHelpers: [], moreEndedHelpers: 0 },
      { model: null, helpers: [null, 3, 'a', { description: 'no id' }, { id: '' }], moreHelpers: 1.5 },
    ]) {
      expect(parseHostEvent('worker', JSON.stringify({ ...worker, ...wrong }))).toStrictEqual({ type: 'worker', worker })
    }
  })

  it('drops what is not one', () => {
    expect(parseHostEvent('sentence', '{')).toBeNull()
    expect(parseHostEvent('sentence', 'null')).toBeNull()
    expect(parseHostEvent('sentence', '{"turn":1,"text":"x"}')).toBeNull()
    expect(parseHostEvent('ask', '{"kind":"permission"}')).toBeNull()
    for (const wrong of ['{}', '{"chatOnly":"true"}', '{"chatOnly":null}']) expect(parseHostEvent('mode', wrong)).toBeNull()
    const entry = { id: 1, kind: 'text', text: 'x' }
    for (const wrong of [{ id: '1' }, { id: 0 }, { id: 1.5 }, { id: null }, { kind: 'thinking' }, { kind: 7 }, { text: '' }, { text: ['x'] }]) {
      expect(parseHostEvent('worker-log', JSON.stringify({ ...entry, ...wrong }))).toBeNull()
    }
    expect(parseHostEvent('worker-log', '{"id":1,"kind":"te')).toBeNull()
    expect(parseHostEvent('worker-log', '[]')).toBeNull()
  })
})

describe('modelName', () => {
  it('turns a model’s full name into words, without its date or variant', () => {
    const names = {
      'claude-opus-5-6': 'Opus 5.6',
      'claude-opus-5-6[1m]': 'Opus 5.6',
      'claude-haiku-4-5-20251001': 'Haiku 4.5',
      'claude-sonnet-4-20250514': 'Sonnet 4',
      'claude-fable-6': 'Fable 6',
    }
    expect(Object.keys(names).map(modelName)).toEqual(Object.values(names))
  })

  it('leaves a name of another form as it is', () => {
    for (const id of ['', 'opus', 'claude-3-5-sonnet-20241022', 'us.anthropic.claude-opus-5-6-v1:0', 'claude-opus-5-6-preview', 'gpt-5']) {
      expect(modelName(id)).toBe(id)
    }
  })
})

describe('effortName', () => {
  it('puts a level in words, and leaves one it does not know as it is', () => {
    expect(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(effortName)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max', 'ultra'])
  })
})

describe('the stream', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function follow() {
    let source: FakeStream | undefined
    const seen: string[] = []
    const host = createVoiceHost(() => Promise.reject(new Error('unused')), (url) => {
      source = new FakeStream(url)
      return source
    })
    const close = host.stream('s 1', {
      onEvent: (event) => { seen.push(event.type) },
      onOpen: (again) => { seen.push(again ? 'reopen' : 'open') },
      onDrop: () => { seen.push('drop') },
      onLost: (message) => { seen.push(`lost ${message}`) },
    })
    if (source === undefined) throw new Error('no stream was opened')
    return { source, seen, close }
  }

  it('tells the host’s error event from the connection’s', () => {
    const { source, seen } = follow()
    expect(source.url).toBe('/voice-agent/stream?session=s%201')
    source.emit('open')
    source.emit('error', { message: 'x', fatal: false })
    source.readyState = 0
    source.emit('error')
    source.emit('open')
    expect(seen).toEqual(['open', 'error', 'drop', 'reopen'])
  })

  it('gives up on a connection that stays down, once', () => {
    const { source, seen } = follow()
    source.emit('open')
    source.readyState = 0
    source.emit('error')
    vi.advanceTimersByTime(10_000)
    source.emit('error')
    vi.advanceTimersByTime(10_000)
    expect(seen.at(-1)).toContain('lost The connection to the app’s server is lost')
    expect(seen.filter(one => one.startsWith('lost'))).toHaveLength(1)
    expect(source.closed).toBe(true)
  })

  it('is lost at once when the host refuses the stream', () => {
    const { source, seen } = follow()
    source.readyState = 2
    source.emit('error')
    expect(seen[0]).toContain('Restart the app')
  })

  it('stays quiet after it was closed', () => {
    const { source, seen, close } = follow()
    source.emit('open')
    source.readyState = 0
    source.emit('error')
    close()
    vi.advanceTimersByTime(60_000)
    expect(seen).toEqual(['open', 'drop'])
  })
})
