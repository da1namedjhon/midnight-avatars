// @vitest-environment jsdom
// Speech that waits for a face that is not up, through the whole of the page's voice: the
// real turn-taking, output queue, player and face, wired as `voice-live.ts` wires them.
// The server, the microphone, the loudspeaker and the clock are played. What is asked is
// what the user notices: that nothing sounds before the face can speak it, in its order;
// that Stop, talking over it and End work while it waits, and what they silence is never
// heard later; and that the wait is neither taken for speech nor for a fault. The same rig has
// the recorded sounds: that one is heard in its place, never given to the face to speak, and never
// in the way of a sentence.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelFace, faceExpected, faceThinks, openFace, pageFace } from '../../page/voice-face.ts'
import type { FaceDrawing } from '../../page/voice-face.ts'
import { createKokoroVoice, createLiveOutput } from '../../page/voice-live-output.ts'
import { INITIAL_VIEW, startLiveSession } from '../../page/voice-live-session.ts'
import type { LiveSession, LiveView } from '../../page/voice-live-session.ts'
import { encodeWav } from '../../page/voice-local.ts'
import { loadVoiceSettings } from '../../page/voice-settings.ts'
import { sharedPlayer } from '../../page/voice-speak.ts'
import { createSpeechDetector, VAD_FRAME_SAMPLES } from '../../page/voice-vad.ts'

const FRAME_MS = 32
const FACE = { id: 'aaaaaaaaaaaa', kind: 'image', width: 768, height: 1024, frames: 1 }
const PLAIN: FaceDrawing = { clipAt: () => undefined, wake: () => undefined, moods: () => [], wears: () => 'neutral' }

/** What the server was asked about the face, and the sentences it was sent for it. */
let asked: string[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
/** What the loudspeaker began to play, by its text, and what was stopped before its end. */
let heard: string[]
let stopped: string[]
/** Ends the piece on the loudspeaker. */
let endPiece: () => void
/** The texts by the length of their sound, which is all the loudspeaker is given. */
let texts: string[]
/** The recordings the server has, and whether it is slow to give them. */
let recordings: string[]
let isStuck: boolean
let releases: (() => void)[]

const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
/** Let everything through that waits for nothing but a turn of the loop. */
const settle = async (): Promise<void> => { for (let turn = 0; turn < 12; turn += 1) await pass(0) }

/** Put one record on the face's stream. */
async function record(header: object, body = new Uint8Array()): Promise<void> {
  const text = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(8 + text.length + body.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, text.length, true)
  view.setUint32(4, body.length, true)
  bytes.set(text, 8)
  bytes.set(body, 8 + text.length)
  stream?.enqueue(bytes)
  await settle()
}
const face = (state: string, message = ''): Promise<void> => record({ type: 'state', shown: true, state, message, face: FACE })
/** The first pictures of a sentence arrive, by the number it was sent under. */
async function pictures(job: number): Promise<void> {
  for (let n = 0; n < 4; n += 1) await record({ type: 'frame', job, n, base: 0 }, Uint8Array.of(1))
}
/** The numbers of the sentences the server was sent for the face. */
const sent = (): number[] => asked.filter(line => line.startsWith('speak ')).map(line => Number(line.slice(6)))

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
    let text = ''
    const node = {
      buffer: null as { duration: number } | null,
      onended: null as (() => void) | null,
      connect: () => undefined,
      start: (): void => {
        text = texts[Math.round((node.buffer?.duration ?? 0) * 10) - 1] ?? '?'
        heard.push(text)
        endPiece = () => { node.onended?.() }
      },
      stop: (): void => { stopped.push(text) },
    }
    return node
  }
}

/** What the server says to a request for a recording. */
async function recording(query: string | undefined, signal: AbortSignal | null | undefined): Promise<Response> {
  const name = new URLSearchParams(query).get('name') ?? ''
  if (isStuck) await new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => { reject(new Error('given up')) }) })
  if (!recordings.includes(name)) return Response.json({ error: 'voice-face: no such file' }, { status: 404 })
  texts.push(name)
  return new Response(encodeWav(new Float32Array(texts.length * 1_600), 16_000))
}

function answer(url: string, init?: RequestInit): Response | Promise<Response> {
  if (url === '/voice/tts') {
    const { text } = JSON.parse(init?.body as string) as { text: string }
    texts.push(text)
    return new Response(encodeWav(new Float32Array(texts.length * 1_600), 16_000))
  }
  const [path, query] = url.replace('/voice-face/', '').split('?') as [string, string | undefined]
  if (path === 'stream') {
    return new Response(new ReadableStream<Uint8Array>({
      start: (to) => {
        stream = to
        init?.signal?.addEventListener('abort', () => { stream = null })
      },
    }))
  }
  if (path === 'file') return recording(query, init?.signal)
  if (path !== 'status') asked.push(path === 'speak' ? `speak ${new URLSearchParams(query).get('job')}` : path)
  return Response.json({ shown: true, state: 'loading', message: '', selected: FACE.id, faces: [FACE], preparing: null, problem: '' })
}

interface Live {
  readonly session: LiveSession
  view(): LiveView
  /** The states the page has shown, without repeats. */
  readonly states: string[]
  readonly interrupted: number[]
  /** What the server was told with each thing the user said: what was heard of the reply before, and whether nothing was. */
  readonly told: { readonly heard: string | undefined; readonly unheard: boolean | undefined }[]
  /** The user says something, which is sent as the next turn. */
  say(text: string): Promise<void>
  /** The user's voice is on for so long. */
  voiced(ms: number): Promise<void>
  quiet(ms: number): Promise<void>
  /** A sentence of the server. */
  sentence(turn: number, text: string, source?: 'reply' | 'news'): Promise<void>
  /** A recorded sound of the server, before the next sentence. */
  sound(turn: number, file: string, thinking?: boolean): Promise<void>
  end(turn: number): Promise<void>
  /** End voice. */
  close(): void
}

/** A voice session with the face on the page, as `voice-live.ts` puts it together. */
async function start(): Promise<Live> {
  /** What the recognizer makes of the next utterance. */
  let words = ''
  const detector = createSpeechDetector()
  let view: LiveView = INITIAL_VIEW
  const states: string[] = []
  const interrupted: number[] = []
  const told: Live['told'][number][] = []
  let turn = 0
  let index = 0
  const output = createLiveOutput(createKokoroVoice((url, init) => fetch(url, init), () => loadVoiceSettings(localStorage)), {
    onSentence: (sentence, audible) => { session.sounded(sentence, audible) },
    onSound: () => { session.soundPlays() },
    onError: (message) => { session.notice(message) },
    onRefused: () => true,
    onChange: () => { session.outputChanged() },
  })
  const session = startLiveSession({
    ear: { kind: 'audio', transcribe: () => Promise.resolve(words) },
    output,
    muted: false,
    canInterrupt: () => true,
    pauseMs: () => 600,
    say: (_text, heardOfIt, _chat, { unheard }) => {
      told.push({ heard: heardOfIt, unheard })
      turn += 1
      return Promise.resolve(turn)
    },
    interrupt: (cut) => { interrupted.push(cut) },
    publish: (next) => {
      view = next
      if (states.at(-1) !== next.state) states.push(next.state)
      faceThinks(next.state === 'thinking')
      if (next.state === 'hearing' || next.state === 'thinking') faceExpected()
    },
    fatal: (message) => { throw new Error(message) },
    log: () => undefined,
    record: () => undefined,
    now: () => performance.now(),
    setTimer: (handler, delayMs) => window.setTimeout(handler, delayMs),
    clearTimer: (id) => { window.clearTimeout(id) },
  })
  const closeFace = openFace()
  releases = [pageFace.stand(), pageFace.attach(PLAIN), closeFace, () => { session.close() }]
  await settle()
  const mic = async (probability: number, ms: number): Promise<void> => {
    for (let elapsed = 0; elapsed < ms; elapsed += FRAME_MS) {
      await pass(FRAME_MS)
      if (session.deaf()) continue
      session.frame(new Float32Array(VAD_FRAME_SAMPLES).fill(probability), detector.push(probability, FRAME_MS))
    }
  }
  return {
    session,
    view: () => view,
    states,
    interrupted,
    told,
    async say(text) {
      await mic(0.9, 320)
      words = text
      await mic(0.02, 700)
      await settle()
    },
    voiced: ms => mic(0.9, ms),
    quiet: ms => mic(0.02, ms),
    async sentence(ofTurn, text, source = 'reply') {
      session.host({ type: 'sentence', turn: ofTurn, index, text, source, mood: 'neutral' })
      index += 1
      await settle()
    },
    async sound(ofTurn, file, thinking = false) {
      session.host({ type: 'sound', turn: ofTurn, index, source: 'reply', sound: { avatar: FACE.id, file, thinking } })
      await settle()
    },
    async end(ofTurn) {
      session.host({ type: 'turn-end', turn: ofTurn })
      await settle()
    },
    close() {
      closeFace()
      session.close()
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  asked = []
  stream = null
  heard = []
  stopped = []
  texts = []
  recordings = ['chuckle-1.wav', 'sigh-2.wav', 'hmm-1.wav']
  isStuck = false
  releases = []
  endPiece = () => undefined
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.stubGlobal('AudioContext', Loudspeaker)
  vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 1, height: 1, close: () => undefined }))
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => Promise.resolve(answer(url, init))))
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
})

afterEach(async () => {
  for (const release of releases) release()
  cancelFace()
  sharedPlayer().release()
  await settle()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

/** A session whose face sleeps, in which the user has asked something and the first two sentences of the answer are there. */
async function asleep(): Promise<Live> {
  const live = await start()
  await face('ready')
  await face('asleep')
  await live.say('how is the build')
  await live.sentence(1, 'The build is green.')
  await live.sentence(1, 'All tests passed.')
  return live
}

describe('a reply to a face that sleeps', () => {
  it('is waited for from the user’s first word on, and begins with the face, in its order', async () => {
    const live = await start()
    await face('ready')
    await face('asleep')
    expect(asked).toEqual([])
    await live.voiced(320)
    // Long before there is anything to say.
    expect([live.view().state, asked]).toEqual(['hearing', ['wake']])
    await face('loading')
    await live.say('how is the build')
    await live.sentence(1, 'The build is green.')
    await live.sentence(1, 'All tests passed.')
    await live.sentence(1, 'Nothing else is open.')
    await live.end(1)
    await pass(8_000)
    expect(heard).toEqual([])
    expect([live.view().state, live.view().notice, pageFace.view().holding]).toEqual(['thinking', '', true])

    await face('ready')
    expect([heard, sent()]).toEqual([[], [1, 2, 3]])
    await pictures(1)
    expect(heard).toEqual(['The build is green.'])
    expect([live.view().state, pageFace.view().holding]).toEqual(['speaking', false])
    endPiece()
    await settle()
    endPiece()
    await settle()
    endPiece()
    await settle()
    expect(heard).toEqual(['The build is green.', 'All tests passed.', 'Nothing else is open.'])
    expect(live.view().state).toBe('listening')
    expect(asked.filter(line => line === 'wake')).toHaveLength(1)
    expect(live.interrupted).toEqual([])
  })

  it('is not taken for a sound: the microphone stays open, nothing is lowered, and nothing is an echo', async () => {
    const live = await asleep()
    await face('loading')
    expect(live.view()).toMatchObject({ state: 'thinking', canStop: true, caption: '' })
    expect(live.session.deaf()).toBe(false)
    // The very words of the reply that waits, said by the user: none of it has sounded, so they are theirs.
    await live.say('the build is green')
    expect(live.view().lines.filter(line => line.who === 'you').map(line => line.text)).toEqual(['how is the build', 'the build is green'])
  })

  it('is heard after half a minute without the face', async () => {
    await asleep()
    await face('loading')
    await pass(28_000)
    expect(heard).toEqual([])
    await pass(2_000)
    await settle()
    expect(heard).toEqual(['The build is green.'])
    // The face that comes in the middle of it joins with the sentences behind.
    await face('ready')
    expect(sent()).toHaveLength(1)
  })

  it.each([
    ['fails', () => face('failed', 'There is not enough free memory.')],
    ['is hidden', async () => {
      void pageFace.show(false)
      await settle()
    }],
    ['is taken by another page', () => record({ type: 'taken' })],
    ['loses its connection', async () => {
      stream?.close()
      await settle()
    }],
    ['is seen by nobody any more', async () => {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
      await settle()
    }],
    ['is not needed any more', async () => {
      releases.shift()?.()
      await settle()
    }],
  ])('is heard at once when the face %s meanwhile', async (_name, turn) => {
    await asleep()
    await face('loading')
    await pass(3_000)
    expect(heard).toEqual([])
    await turn()
    expect(heard).toEqual(['The build is green.'])
  })
})

describe('a reply that waits for the face', () => {
  /** Long enough for a face that loads, and for everything that was given up to come back if it could. */
  async function faceComes(): Promise<void> {
    await face('loading')
    await face('ready')
    for (const job of sent()) await pictures(job)
    await pass(31_000)
    await settle()
  }

  it('is never heard after Stop, and the next one is', async () => {
    const live = await asleep()
    await face('loading')
    live.session.stopTalking()
    await settle()
    expect([live.view().state, pageFace.view().holding, live.interrupted]).toEqual(['listening', false, [1]])
    await faceComes()
    expect(heard).toEqual([])
    await live.say('and the tests')
    await live.sentence(2, 'They are green, too.')
    await pictures(sent().at(-1) ?? 0)
    expect(heard).toEqual(['They are green, too.'])
  })

  it('is never heard when the user talks over it, and the answer to that waits in its place', async () => {
    const live = await asleep()
    await face('loading')
    await live.say('no, the other build')
    expect(live.interrupted).toEqual([])
    expect(heard).toEqual([])
    await live.sentence(2, 'The other one is red.')
    await pass(2_000)
    expect([heard, pageFace.view().holding]).toEqual([[], true])
    await face('ready')
    for (const job of sent()) await pictures(job)
    await pass(31_000)
    expect(heard).toEqual(['The other one is red.'])
  })

  it('is never heard after End', async () => {
    const live = await asleep()
    await face('loading')
    live.close()
    await settle()
    expect([stream, pageFace.view().holding]).toEqual([null, false])
    await pass(31_000)
    expect([heard, sent()]).toEqual([[], []])
  })

  it('goes before news that was there sooner', async () => {
    const live = await start()
    await face('loading')
    await live.sentence(7, 'The worker is done.', 'news')
    await live.end(7)
    await pass(1_000)
    expect(heard).toEqual([])
    await live.say('how is the build')
    await live.sentence(1, 'The build is green.')
    await live.end(1)
    expect(heard).toEqual([])
    await face('ready')
    for (const job of sent()) await pictures(job)
    endPiece()
    await settle()
    endPiece()
    await settle()
    expect(heard).toEqual(['The build is green.', 'The worker is done.'])
  })

  it('does not keep a browser’s own voice waiting', async () => {
    await start()
    await face('loading')
    localStorage.setItem('voice.settings', JSON.stringify({ tts: 'browser' }))
    pageFace.refresh()
    expect(pageFace.view()).toMatchObject({ state: 'off', holding: false })
    expect(stream).toBeNull()
  })
})

describe('a recorded sound', () => {
  const SMILING: FaceDrawing = { ...PLAIN, moods: () => ['smile', 'concerned'], wears: () => pageFace.mood() }
  /** The loudspeaker is through with what is on it, and the next piece begins. */
  const next = async (): Promise<void> => {
    endPiece()
    await settle()
  }
  /** The face has the first pictures of every sentence it was sent. */
  const drawn = async (): Promise<void> => { for (const job of sent()) await pictures(job) }
  /** A session whose face is up and has moods, in which the user has asked something. */
  async function up(): Promise<Live> {
    const live = await start()
    await record({ type: 'state', shown: true, state: 'ready', message: '', face: { ...FACE, moods: ['smile', 'concerned'] } })
    releases.push(pageFace.attach(SMILING))
    await live.say('how is the build')
    return live
  }

  it('is heard between the two sentences it stands between, with the smile and a closed mouth, and is in no line', async () => {
    const live = await up()
    await live.sentence(1, 'The build is green.')
    await live.sound(1, 'chuckle-1.wav')
    await live.sentence(1, 'At last.')
    await live.end(1)
    await drawn()
    expect([heard, pageFace.mood()]).toEqual([['The build is green.'], 'neutral'])
    await next()
    expect([heard, pageFace.mood(), pageFace.due()]).toEqual([['The build is green.', 'chuckle-1.wav'], 'smile', null])
    expect([live.view().state, live.view().caption]).toEqual(['speaking', 'The build is green.'])
    await next()
    expect([heard.slice(2), pageFace.mood()]).toEqual([['At last.'], 'neutral'])
    await next()
    // The two sentences, and nothing for what was between them.
    expect(sent()).toHaveLength(2)
    expect(live.view().lines.map(line => line.text)).toEqual(['how is the build', 'The build is green.', 'At last.'])
    expect([live.view().state, live.view().notice]).toEqual(['listening', ''])
  })

  it('that is no laughter leaves the face as it is', async () => {
    const live = await up()
    live.session.host({ type: 'sentence', turn: 1, index: 0, text: 'It failed.', source: 'reply', mood: 'concerned' })
    await settle()
    live.session.host({ type: 'sound', turn: 1, index: 1, source: 'reply', sound: { avatar: FACE.id, file: 'sigh-2.wav', thinking: false } })
    await drawn()
    await next()
    expect([heard, pageFace.mood(), sent().length]).toEqual([['It failed.', 'sigh-2.wav'], 'concerned', 1])
  })

  it('that is not there, or does not come, is left out, and the next sentence does not wait for it', async () => {
    const live = await up()
    await live.sentence(1, 'Yes.')
    await live.sound(1, 'chuckle-9.wav')
    await live.sentence(1, 'It is done.')
    await drawn()
    await next()
    expect([heard, live.view().notice]).toEqual([['Yes.', 'It is done.'], ''])
    await live.end(1)
    await next()

    isStuck = true
    await live.say('and now')
    await live.sound(2, 'chuckle-1.wav')
    await live.sentence(2, 'Nothing.')
    await drawn()
    await pass(1_400)
    expect(heard).toHaveLength(2)
    await pass(200)
    expect([heard.slice(2), live.view().notice]).toEqual([['Nothing.'], ''])
  })

  it('is stopped by the user, and a reply of which only that was heard counts as unheard', async () => {
    const live = await up()
    await live.sound(1, 'chuckle-1.wav')
    await live.sentence(1, 'The build is green.')
    expect([heard, live.view().state]).toEqual([['chuckle-1.wav'], 'speaking'])
    await live.voiced(1_200)
    expect([stopped, live.interrupted]).toEqual([['chuckle-1.wav'], [1]])
    await live.say('never mind')
    expect(heard).toEqual(['chuckle-1.wav'])
    expect(live.told.at(-1)).toEqual({ heard: undefined, unheard: true })
  })

  it('has no part in what was heard of a reply that is cut off in it', async () => {
    const live = await up()
    await live.sentence(1, 'The build is green.')
    await live.sound(1, 'chuckle-1.wav')
    await live.sentence(1, 'At last.')
    await drawn()
    await next()
    await live.voiced(1_200)
    await live.say('never mind')
    expect([stopped, live.told.at(-1)]).toEqual([['chuckle-1.wav'], { heard: 'The build is green.', unheard: false }])
  })

  it('of thinking fills the wait, after which the voice is still thinking and the answer begins as ever', async () => {
    const live = await up()
    await live.sound(1, 'hmm-1.wav', true)
    expect([heard, live.view().state]).toEqual([['hmm-1.wav'], 'speaking'])
    await next()
    expect(live.view().state).toBe('thinking')
    await live.sentence(1, 'The build is green.')
    await drawn()
    expect([heard.slice(1), sent().length]).toEqual([['The build is green.'], 1])
  })

  it('of thinking is not heard once the sentence is there or the user speaks', async () => {
    const live = await up()
    isStuck = true
    await live.sound(1, 'hmm-1.wav', true)
    await live.sentence(1, 'The build is green.')
    await drawn()
    expect(heard).toEqual(['The build is green.'])
    isStuck = false
    await live.sound(1, 'hmm-1.wav', true)
    await live.end(1)
    await next()
    expect(heard).toHaveLength(1)

    await live.say('and the tests')
    await live.voiced(320)
    await live.sound(2, 'hmm-1.wav', true)
    await live.quiet(300)
    expect(heard).toHaveLength(1)
  })
})
