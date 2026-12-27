// @vitest-environment jsdom
// Light mode over a line that fails. First the trying by itself, then an utterance on its way to a host that must not hear it
// twice, and then the live conversation, with its real session, requests and speech detector, over a mobile line that goes dead
// in the middle, as one did on a real phone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { expandWav } from '../../page/voice-adpcm.ts'
import { wavSeconds } from '../../page/voice-face-loudness.ts'
import type { Attempt } from '../../page/voice-line.ts'
import type { LiveSession } from '../../page/voice-live-session.ts'
import type { Fetch } from '../../page/voice-local.ts'
import { DEFAULT_VOICE_SETTINGS, saveVoiceSettings } from '../../page/voice-settings.ts'
import { createSpeechDetector, VAD_FRAME_SAMPLES, VAD_SAMPLE_RATE } from '../../page/voice-vad.ts'
import { Line, MOBILE } from './mobile-line.ts'
import type { Trouble } from './mobile-line.ts'

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => true, isRemoteHostname: () => true }))

/** The modules of a page that has just been loaded: they remember which way got through. */
async function load() {
  vi.resetModules()
  const [line, local, status, host, output, session] = await Promise.all([
    import('../../page/voice-line.ts'), import('../../page/voice-local.ts'), import('../../page/voice-status.ts'),
    import('../../page/voice-live-host.ts'), import('../../page/voice-live-output.ts'), import('../../page/voice-live-session.ts'),
  ])
  return { ...line, ...local, ...status, ...host, ...output, ...session }
}

const store = (lightMode: boolean): void => { saveVoiceSettings(window.localStorage, { ...DEFAULT_VOICE_SETTINGS, lightMode }) }
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const lost = (): Promise<never> => Promise.reject(new TypeError('Load failed'))
const never = (): Promise<never> => new Promise(() => undefined)

beforeEach(() => {
  vi.useFakeTimers()
  store(true)
})
afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  vi.useRealTimers()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

/** What became of a promise so far. */
function follow<T>(promise: Promise<T>): { value?: T; problem?: unknown } {
  const seen: { value?: T; problem?: unknown } = {}
  promise.then((value) => { seen.value = value }, (error: unknown) => { seen.problem = error })
  return seen
}

describe('trying again', () => {
  /** Try something of so many bytes that does as it is told each time, and for good as at the end. */
  async function begin(does: (() => Promise<Response>)[], bytes = 0) {
    const page = await load()
    const over = new AbortController()
    const began = Date.now()
    const tries: { at: number; way: Attempt['credentials']; signal: Attempt['signal'] }[] = []
    const slow: [number, boolean][] = []
    page.subscribeLine(() => { slow.push([Date.now() - began, page.isLineSlow()]) })
    const seen = follow(page.persevere((how) => {
      tries.push({ at: Date.now() - began, way: how.credentials, signal: how.signal })
      const next = does[tries.length - 1] ?? does.at(-1) ?? never
      return page.fetchWhole(next as Fetch, '/', how).then(answer => answer.text())
    }, { bytes, signal: over.signal }))
    return { page, seen, over, tries, slow, at: () => tries.map(one => one.at) }
  }
  const answer = (): Promise<Response> => Promise.resolve(new Response('here'))

  it('does not begin when the first attempt gets through, which goes the usual way', async () => {
    const { seen, tries, slow } = await begin([answer])
    await pass(0)
    expect([seen, tries.map(one => one.way), slow]).toEqual([{ value: 'here' }, [undefined], []])
  })

  it('gives an attempt that hangs its time by its size, and makes the next another way', async () => {
    const { seen, tries, slow } = await begin([never, answer, answer], 50_000)
    await pass(7_999)
    expect([tries.length, tries[0]?.signal?.aborted]).toEqual([1, false])
    await pass(1)
    expect(seen).toEqual({ value: 'here' })
    expect(tries.map(({ at, way, signal }) => [at, way, signal?.aborted])).toEqual([[0, undefined, true], [8_000, 'omit', false]])
    expect(slow).toEqual([[8_000, true], [8_000, false]])
  })

  it('stays with the way that got through', async () => {
    const { page, tries } = await begin([lost, answer])
    await pass(1_000)
    const next: Attempt[] = []
    await page.persevere((how) => {
      next.push(how)
      return Promise.resolve()
    }, { bytes: 0 })
    expect([tries.map(one => one.way), next.map(one => one.credentials)]).toEqual([[undefined, 'omit'], ['omit']])
  })

  it('gets through after 40 s in which every attempt failed or hung', async () => {
    const { seen, at, slow } = await begin([lost, lost, lost, never, never, never, never, answer])
    await pass(35_000)
    expect(seen).toEqual({})
    await pass(5_000)
    expect(seen).toEqual({ value: 'here' })
    // Each that ran out of time gives the next one longer.
    expect(at()).toEqual([0, 300, 1_300, 3_300, 7_300, 13_300, 22_300, 35_800])
    expect(slow).toEqual([[0, true], [35_800, false]])
  })

  it.each([
    ['when the browser is online again', () => { window.dispatchEvent(new Event('online')) }],
    ['when the page is seen again', () => { document.dispatchEvent(new Event('visibilitychange')) }],
  ])('goes on at once %s, and has its whole minute again', async (_name, back) => {
    const { seen, at } = await begin([lost])
    await pass(59_000)
    const before = at().length
    back()
    await pass(0)
    expect(at().slice(before)).toEqual([59_000])
    await pass(74_000)
    expect(seen).toEqual({})
    await pass(5_000)
    expect(seen.problem).toBeInstanceOf(Error)
  })

  it('does not wait for an attempt that was on its way when the line went', async () => {
    const { seen, at } = await begin([never, answer], 100_000)
    await pass(2_000)
    window.dispatchEvent(new Event('online'))
    await pass(0)
    expect([at(), seen]).toEqual([[0, 2_000], { value: 'here' }])
  })

  it('takes no notice of a page that goes out of view', async () => {
    const { at } = await begin([never], 100_000)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await pass(1_000)
    expect(at()).toEqual([0])
  })

  it.each([['an attempt', never, 1_000], ['a pause', lost, 100]])('ends at once in %s when it is given up', async (_name, does, after) => {
    const { seen, over, at, page, tries } = await begin([does])
    await pass(after)
    over.abort(new Error('voice has ended'))
    await pass(0)
    expect(seen.problem).toEqual(new Error('voice has ended'))
    await pass(60_000)
    expect([at(), tries[0]?.signal?.aborted, page.isLineSlow()]).toEqual([[0], does === never, false])
  })

  it('leaves an answer of the host as it is', async () => {
    const page = await load()
    const attempts = vi.fn(() => Promise.reject(new Error('no such session')))
    await expect(page.persevere(attempts, { bytes: 0 })).rejects.toThrow('no such session')
    expect(attempts).toHaveBeenCalledTimes(1)
  })
})

type Said = { who: 'you' | 'voice'; text: string }

/** The host's side of a conversation: it answers every utterance that reaches it, and keeps the lines of both. */
function conversation(before: Said[] = []) {
  const lines = [...before]
  const got: string[] = []
  const cut: number[] = []
  let reply: { turn: number; begun: boolean } | undefined
  return {
    lines, got, cut,
    /** The reply is over. */
    done: () => { reply = undefined },
    answer(url: string, init: RequestInit | undefined): Response {
      if (url.startsWith('/voice-agent/stream')) {
        const frame = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
        return new Response(`: connected\n\n${frame('mode', { chatOnly: false })}${frame('conversation', { lines, reply })}`, { headers: { 'content-type': 'text/event-stream' } })
      }
      const { text, turn } = JSON.parse(init?.body as string) as { text: string; turn: number }
      if (url === '/voice-agent/interrupt') {
        cut.push(turn)
        return json({ ok: true })
      }
      got.push(text)
      const line = text.replace(/\s+/g, ' ')
      lines.push({ who: 'you', text: line.length > 300 ? `${line.slice(0, 299)}…` : line })
      reply = { turn: got.length, begun: false }
      return json({ turn: got.length })
    },
  }
}

/** The page's own stream, which the test speaks through. */
class FakeStream {
  readyState = 1
  isClosed = false
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()
  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener])
  }

  close(): void { this.isClosed = true }
  emit(type: string, data?: unknown): void {
    const event = (data === undefined ? {} : { data: JSON.stringify(data) }) as Event
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

describe('an utterance on its way to the host', () => {
  /** What the line does to each request in turn: it gets through, or is lost, or only its answer is. */
  type Fate = 'through' | 'lost' | 'answer lost' | 'answer hangs'

  /** Say something over such a line, after a conversation that the page knows of. */
  async function begin(fates: Fate[], before: Said[] = []) {
    const page = await load()
    const there = conversation(before)
    const paths: string[] = []
    const fetchFn = (async (url: string, init?: RequestInit) => {
      paths.push(url.split('/').at(-1)?.split('?')[0] ?? '')
      const fate = fates.shift() ?? 'through'
      if (fate === 'lost') return lost()
      const answer = there.answer(url, init)
      if (fate === 'through') return answer
      return fate === 'answer lost' ? lost() : never()
    }) as Fetch
    const stream = new FakeStream()
    const host = page.createVoiceHost(fetchFn, () => stream)
    const onLost = vi.fn()
    host.stream('s1', { onEvent: () => undefined, onOpen: () => undefined, onDrop: () => undefined, onLost })
    stream.emit('open')
    stream.emit('conversation', { lines: before })
    return { host, there, paths, stream, onLost }
  }

  it('goes again when it was lost, once the host has said that it does not have it', async () => {
    const { host, there, paths } = await begin(['lost'])
    const seen = follow(host.say('s1', 'Fix the parser.'))
    await pass(1_000)
    expect([seen, there.got, paths]).toEqual([{ value: { turn: 1 } }, ['Fix the parser.'], ['say', 'stream', 'stream', 'say']])
  })

  it.each(['answer lost', 'answer hangs'] as const)('does not go again when only the %s', async (fate) => {
    const { host, there, paths } = await begin([fate])
    const seen = follow(host.say('s1', 'Fix  the\nparser.'))
    await pass(5_000)
    expect([seen, there.got, paths]).toMatchObject([{ value: { turn: 1 } }, ['Fix  the\nparser.'], ['say', 'stream']])
  })

  it('has no turn when its reply is over by the time the line is back', async () => {
    const { host, there } = await begin(['answer lost', 'lost', 'lost', 'lost'])
    const seen = follow(host.say('s1', 'Hello.'))
    await pass(1_000)
    there.done()
    await pass(10_000)
    expect([seen, there.got]).toEqual([{ value: null }, ['Hello.']])
  })

  it('is told apart from the same words said before', async () => {
    const before: Said[] = [{ who: 'you', text: 'Yes.' }, { who: 'voice', text: 'Sure?' }]
    const first = await begin(['lost'], before)
    await Promise.all([first.host.say('s1', 'Yes.'), pass(1_000)])
    expect(first.there.got).toEqual(['Yes.'])
    const second = await begin(['answer lost'], before)
    await Promise.all([second.host.say('s1', 'Yes.'), pass(1_000)])
    expect(second.there.got).toEqual(['Yes.'])
    // And once more, which the page has not been told of again.
    const { host, there } = await begin(['through', 'lost', 'through', 'through', 'through', 'answer lost'], before)
    for (let nth = 0; nth < 3; nth += 1) await Promise.all([host.say('s1', 'Yes.'), pass(1_000)])
    expect(there.got).toEqual(['Yes.', 'Yes.', 'Yes.'])
  })

  it('is known although the host keeps only the beginning of a long one', async () => {
    const { host, there } = await begin(['answer lost'])
    const words = 'And then there is the other thing about the parser. '.repeat(20)
    await Promise.all([host.say('s1', words), pass(1_000)])
    expect(there.got).toEqual([words])
  })

  it('is refused by the host once, also where that is asked what it has', async () => {
    const page = await load()
    const gone = page.createVoiceHost(() => Promise.resolve(json({ error: 'no such session' }, 404)), () => new FakeStream())
    await expect(gone.say('s1', 'Hello.')).rejects.toMatchObject({ message: 'no such session', fatal: true })
    const answers = [lost, () => Promise.resolve(json({ error: 'the session has moved' }, 410))]
    const moved = page.createVoiceHost(() => answers.shift()?.() ?? never(), () => new FakeStream())
    const seen = follow(moved.say('s1', 'Hello.'))
    await pass(1_000)
    expect(seen.problem).toMatchObject({ message: 'the session has moved', status: 410, fatal: true })
  })

  it('is given up after a minute, and at once when voice ends', async () => {
    const { host } = await begin(Array.from({ length: 99 }, () => 'lost'))
    const late = follow(host.say('s1', 'Hello.'))
    const over = new AbortController()
    const ended = follow(host.say('s1', 'Hello.', undefined, false, {}, over.signal))
    await pass(5_000)
    over.abort()
    await pass(0)
    expect([late, (ended.problem as Error).name]).toEqual([{}, 'AbortError'])
    await pass(80_000)
    expect(late.problem).toMatchObject({ name: 'LineError', message: 'there was no connection to the PC for more than a minute.' })
  })

  it('goes once without Light mode, whatever becomes of it', async () => {
    store(false)
    const { host, there, paths } = await begin(['answer lost'])
    const seen = follow(host.say('s1', 'Hello.'))
    await pass(60_000)
    expect([(seen.problem as Error).message, there.got, paths]).toEqual(['The app’s server does not answer. Is it still running?', ['Hello.'], ['say']])
  })

  it('stops a reply for certain, though the line loses that', async () => {
    const { host, there } = await begin(['lost', 'answer lost'])
    const seen = follow(host.interrupt('s1', 4))
    await pass(5_000)
    expect([seen, there.cut]).toEqual([{ value: undefined }, [4, 4]])
  })

  it.each([[true, 120_000], [false, 20_000]])('has a session as long as it is tried for; Light mode %s', async (isLight, lasts) => {
    store(isLight)
    const { stream, onLost } = await begin([])
    stream.readyState = 0
    stream.emit('error')
    await pass(lasts - 1)
    expect(onLost).not.toHaveBeenCalled()
    await pass(1)
    expect(onLost).toHaveBeenCalledTimes(1)
  })
})

describe('talking over a mobile line that goes dead', () => {
  /** The live conversation with everything in it that sends, over such a line. */
  async function begin(isLight = true, hasOnlyOne = false) {
    store(isLight)
    const page = await load()
    const there = conversation()
    let transcribing = Promise.resolve()
    const line = new Line(MOBILE.rates, MOBILE.tripMs, async (url, init) => {
      if (url === '/voice/status') return json({ stt: true, tts: true, voices: [], ttsVoice: '', turn: false, adpcm: true })
      if (!url.startsWith('/voice/stt')) return there.answer(url, init)
      // Whisper, which reads one after the other and hears how long somebody spoke.
      transcribing = transcribing.then(() => wait(330))
      await transcribing
      const body = init?.body as ArrayBuffer | Uint8Array<ArrayBuffer>
      const wav = body instanceof Uint8Array ? expandWav(body)?.buffer ?? new ArrayBuffer(0) : body
      return json({ text: `${Math.round(wavSeconds(wav))} seconds.` })
    }, hasOnlyOne)
    vi.stubGlobal('fetch', line.fetchFn)
    const status = page.voiceStatus()
    await pass(1_000)
    await status
    line.requests.length = 0

    const stream = new FakeStream()
    const host = page.createVoiceHost(line.fetchFn, () => stream)
    const notices: string[] = []
    const seen = { view: page.INITIAL_VIEW }
    const over = new AbortController()
    // A voice that goes on until it is stopped.
    const output = page.createLiveOutput({
      chunks: text => [text],
      prepare: () => ({ ready: Promise.resolve(), play: (cue) => { cue.onStart() }, drop: () => undefined }),
      duck: () => undefined, cancel: () => undefined,
    }, {
      onSentence: (sentence, audible) => { session.sounded(sentence, audible) },
      onError: () => undefined, onRefused: () => false, onChange: () => { session.outputChanged() },
    })
    const session: LiveSession = page.startLiveSession({
      // As `voice-live.ts` puts it together.
      ear: {
        kind: 'audio',
        transcribe: (audio, signal) => page.transcribeWav(line.fetchFn, page.encodeWav(audio, VAD_SAMPLE_RATE), 'en', signal),
        weighWithin: () => isLight ? 2_500 : undefined,
      },
      output, muted: false, canInterrupt: () => true, pauseMs: () => 600,
      say: async (text, heard, chat, facts) => (await host.say('s1', text, heard, chat, facts, over.signal))?.turn ?? null,
      interrupt: (turn) => { host.interrupt('s1', turn, over.signal).catch(() => undefined) },
      publish: (view) => {
        seen.view = view
        if (view.notice !== '' && view.notice !== notices.at(-1)) notices.push(view.notice)
      },
      fatal: (message) => { notices.push(`over: ${message}`) }, log: () => undefined, record: () => undefined,
      now: () => Date.now(),
      setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
      clearTimer: (id) => { clearTimeout(id) },
    })
    host.stream('s1', { onEvent: (event) => { if (event.type !== 'worker-log' && event.type !== 'murmur') session.host(event) }, onOpen: () => undefined, onDrop: () => undefined, onLost: () => undefined })
    stream.emit('conversation', { lines: [] })
    const detector = createSpeechDetector()
    const mic = async (probability: number, ms: number): Promise<void> => {
      for (let elapsed = 0; elapsed < ms; elapsed += 32) {
        await pass(32)
        session.frame(new Float32Array(VAD_FRAME_SAMPLES).fill(probability / 3), detector.push(probability, 32))
      }
    }
    return {
      line, there, notices, stream, state: () => seen.view.state,
      speak: (seconds: number) => mic(0.9, seconds * 1_000),
      quiet: (seconds: number) => mic(0.02, seconds * 1_000),
      /** The requests of a kind, by when they were made. */
      tried: (path: string, since: number) => line.requests.filter(one => one.path === path).map(one => one.at - since),
      end: () => {
        session.close()
        over.abort()
      },
    }
  }

  /** One utterance over a line that is dead for a while from one second after its end; the times are in ms from its last word. */
  async function once(seconds: number, dead: { ms: number; how: Trouble['how'] } | null, isLight = true, hasOnlyOne = false) {
    const talk = await begin(isLight, hasOnlyOne)
    await talk.speak(seconds)
    const ended = Date.now()
    if (dead !== null) talk.line.fail({ from: ended + 1_000, to: ended + 1_000 + dead.ms, how: dead.how })
    let came = Infinity
    for (let waited = 0; waited < 90 && came === Infinity; waited += 0.128) {
      await talk.quiet(0.128)
      if (talk.there.got.length > 0) came = Date.now() - ended
    }
    // It would come a second time by then.
    await talk.quiet(20)
    return { came, got: talk.there.got, notices: talk.notices, tries: talk.tried('/voice/stt', ended) }
  }

  it.each([
    // Before it was tried like this, the words came after 22.7, 17.7 and 63.4 s, and those of ten seconds after 24.9, 19.9 and 65.6 s.
    [3, 8_000, 'refused', 12_500], [3, 8_000, 'late', 12_500], [3, 8_000, 'gone', 12_500],
    [10, 8_000, 'refused', 16_000], [10, 8_000, 'late', 16_000], [10, 8_000, 'gone', 16_000],
    // After 41, 36 and 81.7 s.
    [60, 8_000, 'refused', 33_000], [60, 8_000, 'late', 37_000], [60, 8_000, 'gone', 65_000],
    // Never, after 33.7 and 63.4 s.
    [3, 30_000, 'refused', 36_000], [3, 30_000, 'late', 36_000], [3, 30_000, 'gone', 36_000],
  ] as const)('has the words of %i s once, over one that is dead for %i ms (%s), within %i ms', async (seconds, ms, how, within) => {
    const { came, got, notices } = await once(seconds, { ms, how })
    expect([got.length, notices]).toEqual([1, []])
    expect(came).toBeLessThan(within)
  }, 60_000)

  it.each([['late', 18_500], ['gone', 64_500]] as const)('is no slower than it was in a browser that has only one connection (%s)', async (how, within) => {
    const { came, got } = await once(3, { ms: 8_000, how }, true, true)
    expect(got).toHaveLength(1)
    expect(came).toBeLessThan(within)
  }, 60_000)

  it.each([3, 60])('asks once over a good line, for %i s', async (seconds) => {
    expect((await once(seconds, null)).tries).toHaveLength(1)
  }, 60_000)

  it('is what it was without Light mode: asked once, and told at once that it failed', async () => {
    const { got, notices, tries } = await once(3, { ms: 8_000, how: 'refused' }, false)
    expect([got, notices, tries.length]).toEqual([[], ['Couldn’t transcribe that: Load failed'], 1])
  }, 60_000)

  it.each(['refused', 'late', 'gone'] as const)('keeps two utterances in their order while the first is stuck (%s)', async (how) => {
    const { line, there, notices, speak, quiet, tried } = await begin()
    await speak(3)
    const ended = Date.now()
    line.fail({ from: ended + 1_000, to: ended + 13_000, how })
    await quiet(1.5)
    await speak(6)
    await quiet(40)
    expect([there.got, notices]).toEqual([['4 seconds.', '7 seconds.'], []])
    expect(there.lines.map(one => one.text)).toEqual(there.got)
    // The second does not take the line from the first.
    const sizes = line.requests.filter(one => one.path === '/voice/stt').map(one => (one.init?.body as Uint8Array).length)
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b))
    expect(tried('/voice/stt', ended).length).toBeGreaterThan(2)
  }, 60_000)

  it('gives up what is on its way when voice is ended, and sends nothing any more', async () => {
    const { line, there, speak, quiet, end } = await begin()
    await speak(3)
    line.fail({ from: Date.now(), to: Date.now() + 8_000, how: 'gone' })
    await quiet(3)
    end()
    const before = line.requests.length
    await pass(120_000)
    expect([there.got, line.requests.length - before, line.requests.every(one => one.init?.signal?.aborted)]).toEqual([[], 0, true])
  }, 60_000)

  it('stops a reply for a word that the line does not carry, and sends that word later', async () => {
    const { line, there, stream, state, speak, quiet } = await begin()
    await speak(2)
    await quiet(5)
    stream.emit('sentence', { turn: 1, index: 0, text: 'There are three things to it.', source: 'reply', mood: 'neutral' })
    await quiet(0.5)
    expect([there.got.length, state()]).toEqual([1, 'speaking'])
    line.fail({ from: Date.now(), to: Date.now() + 10_000, how: 'late' })
    await speak(0.6)
    await quiet(2)
    expect(state()).toBe('speaking')
    await quiet(2)
    expect([state(), there.cut]).toEqual(['thinking', []])
    await quiet(20)
    expect([there.got.length, there.cut]).toEqual([2, [1]])
  }, 60_000)
})
