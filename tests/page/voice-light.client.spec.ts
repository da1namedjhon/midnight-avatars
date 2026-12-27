// @vitest-environment jsdom
// Light mode against a server and a mobile line that the test plays. Without it, and on the PC's page whatever is
// stored there, every request is the one it always was. With it the sound is small on the way, what the line loses goes
// again, and nothing is sent before the user is done. Then the live conversation itself, with its real session, queue
// and speech detector, over a line as slow as the one it was made for. One that fails is in `voice-line.client.spec.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ADPCM_MEDIA_TYPE, compressWav, expandWav } from '../../page/voice-adpcm.ts'
import { wavSeconds } from '../../page/voice-face-loudness.ts'
import { createKokoroVoice, createLiveOutput } from '../../page/voice-live-output.ts'
import { startLiveSession } from '../../page/voice-live-session.ts'
import type { Fetch } from '../../page/voice-local.ts'
import type { WavPlayer } from '../../page/voice-player.ts'
import { DEFAULT_VOICE_SETTINGS, PAUSE_MS, saveVoiceSettings } from '../../page/voice-settings.ts'
import { browserSpeech, configureSpeech } from '../../page/voice-speak.ts'
import { createSpeechDetector, VAD_FRAME_SAMPLES, VAD_SAMPLE_RATE } from '../../page/voice-vad.ts'
import { Line, MOBILE } from './mobile-line.ts'

const page = vi.hoisted(() => ({ isPhone: true }))
vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => page.isPhone, isRemoteHostname: () => page.isPhone }))

/** The modules of a page that has just been loaded: they remember what the host can do. */
async function load() {
  vi.resetModules()
  const [local, status] = await Promise.all([import('../../page/voice-local.ts'), import('../../page/voice-status.ts')])
  return { ...local, ...status }
}
type Page = Awaited<ReturnType<typeof load>>

const store = (lightMode: boolean): void => { saveVoiceSettings(window.localStorage, { ...DEFAULT_VOICE_SETTINGS, lightMode }) }

/** Speech as Kokoro writes it, at 24 kHz with 32 bits a sample. */
function kokoroWav(seconds: number): Uint8Array<ArrayBuffer> {
  const count = Math.round(seconds * 24_000)
  const wav = new Uint8Array(44 + count * 4)
  const view = new DataView(wav.buffer)
  const words = [0x52494646, 0, 0x57415645, 0x666d7420]
  for (const [at, word] of words.entries()) view.setUint32(at * 4, word)
  view.setUint32(4, wav.length - 8, true)
  view.setUint32(16, 16, true)
  view.setUint16(20, 3, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 24_000, true)
  view.setUint32(28, 96_000, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 32, true)
  view.setUint32(36, 0x64617461)
  view.setUint32(40, count * 4, true)
  for (let at = 0; at < count; at += 1) view.setFloat32(44 + at * 4, 0.3 * Math.sin(at / 9), true)
  return wav
}

interface Call { url: string; init: RequestInit | undefined }

/** What the server says to a request; the page's engines are up. */
interface Host {
  /** Whether it is one from before Light mode. */
  isOld: boolean
  /** Whether it has an ffmpeg. */
  hasFfmpeg: boolean
}
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Answer a request for a sentence, in the form that `voice.ts` chooses. */
function say({ isOld, hasFfmpeg }: Host, init: RequestInit | undefined, wav: Uint8Array<ArrayBuffer>): Response {
  const accepted = isOld ? '' : new Headers(init?.headers).get('accept') ?? ''
  if (hasFfmpeg && accepted.includes('audio/mpeg')) {
    const samples = (wav.length - 44) / 4
    return new Response(new Uint8Array(Math.round(samples / 24_000 * 5_000)), {
      headers: { 'content-type': 'audio/mpeg', 'x-sound-samples': String(samples) },
    })
  }
  const small = accepted.includes(ADPCM_MEDIA_TYPE) ? compressWav(wav) : null
  return new Response(small ?? wav, { headers: { 'content-type': small === null ? 'audio/wav' : ADPCM_MEDIA_TYPE } })
}

/** A server on a line that is no hindrance. */
function server(host: Host = { isOld: false, hasFfmpeg: false }, heard: () => Promise<Response> = () => Promise.resolve(json({ text: 'Hello.' }))) {
  const calls: Call[] = []
  const fetchFn = ((url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url === '/voice/status') return Promise.resolve(json({ stt: true, tts: true, voices: [], ttsVoice: '', turn: true, ...host.isOld ? {} : { adpcm: true } }))
    if (url === '/voice/turn') return Promise.resolve(json({ p: 0.9 }))
    return url === '/voice/tts' ? Promise.resolve(say(host, init, kokoroWav(0.5))) : heard()
  }) as Fetch
  return { calls, fetchFn, of: (path: string) => calls.filter(call => call.url.startsWith(path)) }
}

/** A browser that decodes MP3; the server here sends as many bytes as one has, and none of it is sound. */
function withMp3(): void {
  vi.stubGlobal('OfflineAudioContext', class {
    decodeAudioData(mp3: ArrayBuffer): Promise<{ getChannelData: () => Float32Array }> {
      const samples = new Float32Array(Math.round(mp3.byteLength / 5_000 * 24_000) + 1_272)
      return Promise.resolve({ getChannelData: () => samples })
    }
  })
}

beforeEach(() => {
  page.isPhone = true
  window.localStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const recording = (local: Page): ArrayBuffer =>
  local.encodeWav(Float32Array.from({ length: 8_000 }, (_, at) => 0.3 * Math.sin(at / 20)), 16_000)

describe('without Light mode', () => {
  it.each([
    ['on the phone, which has never heard of it', true, () => undefined],
    ['on the phone, where it is off', true, () => { store(false) }],
    ['on the PC, although it is stored as on there', false, () => { window.localStorage.setItem('voice.settings', '{"lightMode":true}') }],
  ])('every request is the one it always was %s', async (_name, isPhone, set) => {
    page.isPhone = isPhone
    set()
    withMp3()
    const local = await load()
    const { calls, fetchFn } = server({ isOld: false, hasFfmpeg: true })
    vi.stubGlobal('fetch', fetchFn)
    const [wav, pcm] = [recording(local), local.encodePcm(new Float32Array(9))]
    const { signal } = new AbortController()

    await local.voiceStatus()
    expect(local.turnReady()).toBe(true)
    await local.scoreTurn(fetchFn, pcm, signal)
    expect(await local.transcribeWav(fetchFn, wav, 'en')).toBe('Hello.')
    expect(new Uint8Array(await local.synthesize(fetchFn, 'Hello.', 'af_heart', 'smile'))).toEqual(kokoroWav(0.5))
    expect(calls).toEqual([
      { url: '/voice/status', init: undefined },
      { url: '/voice/turn', init: { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: pcm, signal } },
      { url: '/voice/stt?lang=en', init: { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav } },
      { url: '/voice/tts', init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"Hello.","voice":"af_heart","mood":"smile"}' } },
    ])
    // Not a copy, but the very recording.
    expect(calls[2]?.init?.body).toBe(wav)
  })

  it('a recording that is lost is not sent again', async () => {
    store(false)
    const local = await load()
    const lost = server(undefined, () => Promise.reject(new TypeError('Load failed')))
    await expect(local.transcribeWav(lost.fetchFn, recording(local))).rejects.toThrow('Load failed')
    expect(lost.calls).toHaveLength(1)
  })
})

describe('Light mode', () => {
  beforeEach(() => { store(true) })

  it('sends a recording small once the host has said that it can read that', async () => {
    const local = await load()
    const { fetchFn, of } = server()
    const wav = recording(local)
    // Nothing is known of the host yet, so it gets what any can read.
    await local.transcribeWav(fetchFn, wav)
    await local.fetchVoiceStatus(fetchFn)
    await local.transcribeWav(fetchFn, wav, 'en')
    const [first, second] = of('/voice/stt')
    expect([first?.init?.body, first?.init?.headers]).toEqual([wav, { 'content-type': 'audio/wav' }])
    expect([second?.url, second?.init?.headers]).toEqual(['/voice/stt?lang=en', { 'content-type': ADPCM_MEDIA_TYPE }])
    const small = second?.init?.body as Uint8Array
    expect(small.length / wav.byteLength).toBeLessThan(0.26)
    expect(expandWav(small)?.length).toBe(wav.byteLength)
  })

  it.each([
    ['as MP3', { isOld: false, hasFfmpeg: true }, true, 'audio/mpeg, audio/x-ima-adpcm, audio/wav'],
    ['in the other small form from a PC without ffmpeg', { isOld: false, hasFfmpeg: false }, true, 'audio/mpeg, audio/x-ima-adpcm, audio/wav'],
    ['in the other small form in a browser that decodes no MP3', { isOld: false, hasFfmpeg: true }, false, 'audio/x-ima-adpcm, audio/wav'],
    ['plain from an older host', { isOld: true, hasFfmpeg: true }, true, 'audio/mpeg, audio/x-ima-adpcm, audio/wav'],
  ])('gets a sentence %s, and gives a WAV as long as it was', async (_name, host, decodes, accept) => {
    if (decodes) withMp3()
    const local = await load()
    const { calls, fetchFn } = server(host)
    const wav = await local.synthesize(fetchFn, 'Hello.', 'af_heart')
    expect(wavSeconds(wav)).toBe(0.5)
    expect(calls).toEqual([{ url: '/voice/tts', init: {
      method: 'POST', headers: { 'content-type': 'application/json', accept }, body: '{"text":"Hello.","voice":"af_heart"}',
      signal: expect.any(AbortSignal) as AbortSignal,
    } }])
  })

  it('asks for a sentence once more, and for no MP3 after that, when the browser cannot read one', async () => {
    vi.stubGlobal('OfflineAudioContext', class {
      decodeAudioData(): Promise<never> { return Promise.reject(new DOMException('no', 'EncodingError')) }
    })
    const local = await load()
    const { calls, fetchFn } = server({ isOld: false, hasFfmpeg: true })
    expect(wavSeconds(await local.synthesize(fetchFn, 'Hello.'))).toBe(0.5)
    expect(wavSeconds(await local.synthesize(fetchFn, 'And bye.'))).toBe(0.5)
    expect(calls.map(call => new Headers(call.init?.headers).get('accept')?.includes('mpeg'))).toEqual([true, false, false])
  })

  it('says so when the sound is broken', async () => {
    const local = await load()
    await expect(local.synthesize(() => Promise.resolve(new Response('?', { headers: { 'content-type': ADPCM_MEDIA_TYPE } })), 'Hello.')).rejects.toThrow('cannot be read')
  })

  it('works with an older host, which gets plain recordings', async () => {
    const local = await load()
    const { fetchFn, of } = server({ isOld: true, hasFfmpeg: false })
    await local.fetchVoiceStatus(fetchFn)
    const wav = recording(local)
    expect(await local.transcribeWav(fetchFn, wav)).toBe('Hello.')
    expect([of('/voice/stt')[0]?.init?.body, of('/voice/stt')[0]?.init?.headers]).toEqual([wav, { 'content-type': 'audio/wav' }])
  })

  it('counts from the next sentence and the next recording on when it is switched in the middle of a talk, and so does the end of it', async () => {
    const local = await load()
    const { fetchFn, of } = server()
    vi.stubGlobal('fetch', fetchFn)
    await local.voiceStatus()
    const once = async (): Promise<unknown[]> => {
      await local.transcribeWav(fetchFn, recording(local))
      await local.synthesize(fetchFn, 'Hello.')
      return [local.turnReady(), new Headers(of('/voice/stt').at(-1)?.init?.headers).get('content-type'), new Headers(of('/voice/tts').at(-1)?.init?.headers).has('accept')]
    }
    store(false)
    expect(await once()).toEqual([true, 'audio/wav', false])
    store(true)
    expect(await once()).toEqual([false, ADPCM_MEDIA_TYPE, true])
    store(false)
    expect(await once()).toEqual([true, 'audio/wav', false])
    // Nothing had to be asked of the host for it.
    expect(of('/voice/status')).toHaveLength(1)
  })
})

describe('a recorded sound of the avatar', () => {
  it.each([[false, 1], [true, 0]])('is fetched unless Light mode is on: %s', async (lightMode, fetched) => {
    page.isPhone = true
    store(lightMode)
    const asked: string[] = []
    const fetchFn: Fetch = (url) => {
      asked.push(typeof url === 'string' ? url : '')
      return new Promise(() => undefined)
    }
    const output = createLiveOutput(createKokoroVoice(fetchFn, () => DEFAULT_VOICE_SETTINGS), {
      onSentence: () => undefined, onError: () => undefined, onRefused: () => false, onChange: () => undefined,
    })
    output.add({ turn: 1, index: 0, source: 'reply', sound: { avatar: 'a', file: 'laugh-1.wav', thinking: false } })
    await vi.waitFor(() => { expect(asked.filter(url => url.includes('laugh-1.wav'))).toHaveLength(fetched) })
    output.close()
  })
})

describe('in Light mode, what the line loses', () => {
  const words = (text: string): Response => new Response(text, { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  /** An answer that breaks off on its way. */
  const cut = (): Response => new Response(new ReadableStream({ start(stream) { stream.error(new TypeError('Load failed')) } }), { headers: { 'content-type': 'application/json' } })

  /** Send one recording to a server that answers so, one after the other and the last for good, or have it say a sentence. */
  async function send(answers: (() => Response | Promise<Response>)[], what: 'recording' | 'sentence' = 'recording') {
    vi.useFakeTimers()
    store(true)
    const local = await load()
    const at: number[] = []
    const began = Date.now()
    const bodies = new Set<unknown>()
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      at.push(Date.now() - began)
      bodies.add(init?.body)
      return await (answers[at.length - 1] ?? answers.at(-1) ?? lost)()
    }) as Fetch
    const said = (what === 'recording' ? local.transcribeWav(fetchFn, recording(local)) : local.synthesize(fetchFn, 'Hello.').then(wav => `${wavSeconds(wav)} s`))
      .then(text => ({ text }), (error: unknown) => ({ problem: (error as Error).message }))
    await vi.advanceTimersByTimeAsync(120_000)
    return { said: await said, at, bodies: bodies.size }
  }
  const lost = (): Promise<Response> => Promise.reject(new TypeError('Load failed'))

  it.each([
    ['a request that failed', lost],
    ['the plain words of a relay in front that the server is away', () => words('relay: server not reachable\n')],
    ['an answer without a type', () => new Response(null, { status: 504 })],
    ['an answer that breaks off', cut],
  ])('goes again after %s: a recording, whose words come once, and a sentence', async (_name, first) => {
    expect(await send([first, () => json({ text: 'Hello.' })])).toEqual({ said: { text: 'Hello.' }, at: [0, 300], bodies: 1 })
    expect(await send([first, () => new Response(kokoroWav(0.5))], 'sentence')).toEqual({ said: { text: '0.5 s' }, at: [0, 300], bodies: 1 })
  })

  it.each([
    ['nothing comes back', lost, 'there was no connection to the PC for more than a minute.'],
    ['only a relay in front answers', () => words('relay: server not reachable\n'), 'The app does not answer on the PC.'],
  ])('is given up after a minute when %s, and the user is told why', async (_name, answer, problem) => {
    const { said, at, bodies } = await send([answer])
    expect([said, bodies]).toEqual([{ problem }, 1])
    expect(at.slice(0, 6)).toEqual([0, 300, 1_300, 3_300, 6_300, 9_300])
    expect(at.at(-1)).toBeGreaterThanOrEqual(75_000)
    expect(at.at(-1)).toBeLessThan(79_000)
  })

  it.each([
    ['Whisper is not running', () => json({ error: 'voice: whisper-server unreachable' }, 502), 'voice: whisper-server unreachable'],
    ['the recording is no recording', () => json({ error: 'voice: not a recording' }, 400), 'voice: not a recording'],
    ['it is too long for the gate', () => new Response('too large', { status: 413, statusText: 'Payload Too Large' }), '413 Payload Too Large'],
    ['a page comes in place of an answer', () => new Response('<!doctype html>'), expect.stringContaining('JSON') as string],
  ])('does not go again when the host has answered: %s', async (_name, answer, problem) => {
    expect(await send([answer])).toEqual({ said: { problem }, at: [0], bodies: 1 })
  })
})

const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

describe('three sentences over a mobile line', () => {
  /** A real reply: how long the sentences sound, and how long Kokoro took to make each, one after the other. */
  const REPLY = [{ seconds: 3.48, makingMs: 420 }, { seconds: 5.4, makingMs: 520 }, { seconds: 8.18, makingMs: 770 }]

  /** Have the live conversation say them; the times are in ms from when the text was there. */
  async function speak(isLight: boolean, hasFfmpeg: boolean): Promise<{ first: number; gaps: number[] }> {
    vi.useFakeTimers()
    withMp3()
    store(isLight)
    let making = Promise.resolve()
    const line = new Line(MOBILE.rates, MOBILE.tripMs, async (url, init) => {
      if (url !== '/voice/tts') return json({})
      const { text } = JSON.parse(init?.body as string) as { text: string }
      const { seconds, makingMs } = REPLY[Number(text.at(-2))] ?? { seconds: 0, makingMs: 0 }
      making = making.then(() => wait(makingMs))
      await making
      return say({ isOld: false, hasFfmpeg }, init, kokoroWav(seconds))
    })
    const sounds: { from: number; to: number }[] = []
    let playing = Promise.resolve()
    const player: WavPlayer = {
      enqueue: (wav, _text, cue) => {
        playing = playing.then(async () => {
          const seconds = wavSeconds(await wav)
          sounds.push({ from: Date.now(), to: Date.now() + seconds * 1_000 })
          cue?.onStart({} as AudioContext, 0)
          await wait(seconds * 1_000)
          cue?.onEnd()
        })
      },
      cancel: () => undefined, idle: () => playing, setVolume: () => undefined, unlock: () => Promise.resolve(), release: () => undefined,
    }
    configureSpeech({ ...browserSpeech, createPlayer: () => player, duck: undefined })
    const output = createLiveOutput(createKokoroVoice(line.fetchFn, () => DEFAULT_VOICE_SETTINGS), {
      onSentence: () => undefined, onError: (message) => { throw new Error(message) }, onRefused: () => false, onChange: () => undefined,
    })
    const began = Date.now()
    for (const index of REPLY.keys()) output.add({ turn: 1, index, text: `This is sentence number ${index}.`, source: 'reply', mood: 'neutral' })
    output.endTurn(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sounds).toHaveLength(3)
    return { first: (sounds[0]?.from ?? 0) - began, gaps: [1, 2].map(nth => (sounds[nth]?.from ?? 0) - (sounds[nth - 1]?.to ?? 0)) }
  }

  it('began late and stopped between them without Light mode', async () => {
    const { first, gaps } = await speak(false, true)
    expect(first).toBeGreaterThan(10_000)
    expect(Math.min(...gaps)).toBeGreaterThan(5_000)
  })

  it.each([['as MP3', true, 1_200], ['in the other small form', false, 2_500]])('begin at once with it and follow each other %s', async (_name, hasFfmpeg, within) => {
    const { first, gaps } = await speak(true, hasFfmpeg)
    expect(first).toBeLessThan(within)
    expect(Math.max(...gaps)).toBeLessThan(20)
  })
})

describe('ten seconds of speech with two pauses over a mobile line', () => {
  /** Say it to the live conversation; the time is in ms from the last word to when the words were there, the bytes are all that went up. */
  async function talk(isLight: boolean, pause: number): Promise<{ after: number; bytes: Record<string, number>; said: string[] }> {
    vi.useFakeTimers()
    store(isLight)
    const local = await load()
    // Whisper takes a third of a second, and the voice sounds finished only at the end.
    let isDone = false
    const line = new Line(MOBILE.rates, MOBILE.tripMs, async (url, init) => {
      if (url === '/voice/status') return json({ stt: true, tts: true, voices: [], ttsVoice: '', turn: true, adpcm: true })
      await wait(url === '/voice/turn' ? 40 : 330)
      if (url === '/voice/turn') return json({ p: isDone ? 0.95 : 0.1 })
      const body = init?.body as ArrayBuffer | Uint8Array<ArrayBuffer>
      const wav = body instanceof Uint8Array ? expandWav(body)?.buffer ?? new ArrayBuffer(0) : body
      return json({ text: `${Math.round(wavSeconds(wav))} seconds.` })
    })
    vi.stubGlobal('fetch', line.fetchFn)
    const status = local.voiceStatus()
    await vi.advanceTimersByTimeAsync(1_000)
    await status
    line.sent.clear()

    const said: { text: string; at: number }[] = []
    const output = createLiveOutput(createKokoroVoice(line.fetchFn, () => DEFAULT_VOICE_SETTINGS), {
      onSentence: () => undefined, onError: () => undefined, onRefused: () => false, onChange: () => undefined,
    })
    const session = startLiveSession({
      // As `voice-live.ts` puts it together.
      ear: {
        kind: 'audio',
        transcribe: audio => local.transcribeWav(line.fetchFn, local.encodeWav(audio, VAD_SAMPLE_RATE), 'en'),
        turn: { ready: () => local.turnReady(), ask: (speech, signal) => local.scoreTurn(line.fetchFn, local.encodePcm(speech), signal) },
      },
      output, muted: false, canInterrupt: () => true, pauseMs: () => pause,
      say: (text) => {
        said.push({ text, at: Date.now() })
        return Promise.resolve(said.length)
      },
      interrupt: () => undefined, publish: () => undefined, fatal: () => undefined, log: () => undefined, record: () => undefined,
      now: () => Date.now(),
      setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
      clearTimer: (id) => { clearTimeout(id) },
    })
    const detector = createSpeechDetector()
    const mic = async (probability: number, ms: number): Promise<void> => {
      for (let elapsed = 0; elapsed < ms; elapsed += 32) {
        await vi.advanceTimersByTimeAsync(32)
        session.frame(new Float32Array(VAD_FRAME_SAMPLES).fill(probability / 3), detector.push(probability, 32))
      }
    }
    // Pauses that are nearly as long as the one that would end it.
    const [words, silence] = [(10_000 - 2 * 0.9 * pause) / 3, 0.9 * pause]
    await mic(0.9, words)
    await mic(0.02, silence)
    await mic(0.9, words)
    await mic(0.02, silence)
    await mic(0.9, words)
    isDone = true
    const ended = Date.now()
    await mic(0.02, 60_000)
    session.close()
    return { after: (said[0]?.at ?? Infinity) - ended, bytes: Object.fromEntries(line.sent), said: said.map(one => one.text) }
  }
  const total = (bytes: Record<string, number>): number => Object.values(bytes).reduce((sum, one) => sum + one, 0)

  it.each(Object.entries(PAUSE_MS))('goes up once and small in Light mode, on the %s setting', async (_name, pause) => {
    const [before, after] = [await talk(false, pause), await talk(true, pause)]
    expect(after.said).toEqual(before.said)
    expect(Object.keys(after.bytes)).toEqual(['/voice/stt'])
    // 10 s with some silence before and after, at 8 kB a second.
    expect(total(after.bytes)).toBeLessThan(100_000)
    expect(total(before.bytes)).toBeGreaterThan(4 * total(after.bytes))
    expect(after.after).toBeLessThan(before.after / 2)
  })
})
