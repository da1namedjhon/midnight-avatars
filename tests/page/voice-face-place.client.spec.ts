// @vitest-environment jsdom
// Whether the picture of the face goes on without a jump, and its mouth with the voice, through the whole of the page:
// the real output queue, player and face, against a loudspeaker and a face service that take their time, as the real ones
// do. Every 40 ms it is noted which picture of the clip is seen. Asked is what the user sees when a reply goes in front
// of news, when they speak while news waits, when they choose another avatar in the middle of a reply, and when they hide
// the face and show it again: no jump, no picture of another avatar, a mouth that moves with each sentence that begins
// once the face is up, and a voice that never waits for any of that.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelFace, openFace, pageFace } from '../../page/voice-face.ts'
import type { FaceMood } from '../../page/voice-face-host.ts'
import { createKokoroVoice, createLiveOutput } from '../../page/voice-live-output.ts'
import type { LiveOutput, SentenceMood } from '../../page/voice-live-output.ts'
import { encodeWav } from '../../page/voice-local.ts'
import { loadVoiceSettings } from '../../page/voice-settings.ts'
import { sharedPlayer } from '../../page/voice-speak.ts'

const MOODS: readonly FaceMood[] = ['smile', 'concerned']
const faceNamed = (id: string) => ({ id, kind: 'video', width: 640, height: 640, frames: 250, moods: MOODS })
const [ANNA, BERT, CARA] = [faceNamed('aaaaaaaaaaaa'), faceNamed('bbbbbbbbbbbb'), faceNamed('cccccccccccc')]
type Avatar = typeof ANNA
/** The pictures of a clip, forwards and backwards. */
const CLIP = 500
/** The turn of the news, which is there before the replies: the numbers go up. */
const NEWS = 1
const REPLY_ONE = 2
const REPLY_TWO = 3
/** Time between two pictures, and between two looks at the face. */
const PICTURE_MS = 40

/** How long everything sounds that is said or played here, in seconds; no two are alike. */
const LENGTHS: Readonly<Record<string, number>> = {
  'chuckle-1.wav': 0.8, 'News one.': 3, 'News two.': 2, 'Answer one.': 1.2, 'Answer two.': 1.6, 'Answer three.': 1.8, 'Answer four.': 2.2, 'Yes.': 0.6,
}
/** How long the server takes to make a sentence. */
const VOICE_MS = 120
/** How long the service takes to its first picture, and how many it draws a second after that. */
const FIRST_MS = 160
const DRAWN_A_SECOND = 60

const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const wavOf = (name: string): ArrayBuffer => encodeWav(new Float32Array(Math.round((LENGTHS[name] ?? 0) * 16_000)), 16_000)
const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

/** What was sent to be drawn. */
interface Job {
  readonly job: number
  readonly text: string
  readonly face: string
  readonly base: number | undefined
  readonly mood: string | null
  readonly from: string | null
}

/** What was seen and heard at one moment. */
interface Look {
  readonly at: number
  /** The picture of the clip. */
  readonly place: number
  /** Whose picture it is, when it is one of speech. */
  readonly speaks: string | null
  readonly mood: FaceMood
  /** What is on the loudspeaker. */
  readonly heard: string | null
}

let stream: ReadableStreamDefaultController<Uint8Array> | null
let jobs: Job[]
let looks: Look[]
/** What is on the loudspeaker, and when each thing began there. */
let onSpeaker: string | null
let began: { readonly text: string; readonly at: number }[]
let releases: (() => void)[]
let selected: Avatar
let isShown: boolean
let state: 'loading' | 'ready'
/** Where the clip that is seen is, and since when. */
let clip: { place: number; at: number }
/** When this test began: the face of the page is the same one in all of them, and its clock must not go back. */
let epoch = 0
/** When the box began to draw the face it has. */
let drawnSince: number

/** The service: one sentence after the other. */
const service = {
  waiting: [] as Job[],
  isAtWork: false,
  /** Where it goes on by itself. */
  next: 0,
  era: 0,
  reset(): void {
    this.waiting = []
    this.isAtWork = false
    this.era += 1
  },
  take(job: Job): void {
    this.waiting.push(job)
    if (!this.isAtWork) void this.work()
  },
  async work(): Promise<void> {
    const { era } = this
    this.isAtWork = true
    for (let job = this.waiting.shift(); job !== undefined; job = this.waiting.shift()) {
      const from = job.base ?? this.next
      const total = Math.ceil((LENGTHS[job.text] ?? 0) * 25)
      this.next = from + total
      await wait(FIRST_MS)
      for (let n = 0; n < total; n += 1) {
        if (n > 0 && n % 6 === 0) await wait(6_000 / DRAWN_A_SECOND)
        if (era !== this.era) return
        record({ type: 'frame', job: job.job, n, base: (from + n) % CLIP }, Uint8Array.of(1))
      }
      record({ type: 'done', job: job.job })
    }
    this.isAtWork = false
  },
}

/** Put one record on the face's stream. */
function record(header: object, body = new Uint8Array()): void {
  const text = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(8 + text.length + body.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, text.length, true)
  view.setUint32(4, body.length, true)
  bytes.set(text, 8)
  bytes.set(body, 8 + text.length)
  stream?.enqueue(bytes)
}
const tellState = (): void => { record({ type: 'state', shown: isShown, state, message: '', face: selected }) }

/** The clip of the face goes on by itself. */
const clipNow = (): number => clip.place + (performance.now() - clip.at) / PICTURE_MS
/** The box draws the face from now on, its clip from the beginning. */
function draw(from = 0): void {
  clip = { place: from, at: performance.now() }
  drawnSince = performance.now()
  releases.push(pageFace.attach({
    wake: () => undefined, moods: () => MOODS, wears: () => pageFace.mood(),
    clipAt: inMs => (Math.round(clipNow() + inMs / PICTURE_MS) % CLIP + CLIP) % CLIP,
  }))
}

/**
 * Have the service loaded, which is up after `loadMs` unless it is ended before that.
 * @param isNew - whether the box of the face was gone, or had another one in it.
 */
function load(loadMs: number, isNew: boolean): void {
  state = 'loading'
  service.reset()
  const mine = service.era
  tellState()
  // The box is there long before the service.
  if (isNew) void wait(60).then(() => { if (service.era === mine) draw() })
  void wait(loadMs).then(() => {
    if (service.era !== mine) return
    service.next = 0
    state = 'ready'
    tellState()
  })
}
/** Choose an avatar as the settings do. */
function choose(face: Avatar, loadMs: number): void {
  selected = face
  load(loadMs, true)
}

class Loudspeaker {
  state = 'running'
  outputLatency = 0
  readonly destination = {}
  private readonly openedAt = performance.now()
  get currentTime(): number { return (performance.now() - this.openedAt) / 1_000 }
  decodeAudioData = async (wav: ArrayBuffer): Promise<{ duration: number }> => {
    const duration = (wav.byteLength - 44) / 2 / 16_000
    // Nobody else can read it any more, as with the real one.
    wav.transfer()
    await wait(8)
    return { duration }
  }
  resume = (): Promise<void> => Promise.resolve()
  close = (): Promise<void> => Promise.resolve()
  createGain = (): object => ({ gain: { value: 1 }, connect: () => undefined })
  createAnalyser = (): object => ({ fftSize: 0, connect: () => undefined, getFloatTimeDomainData: () => undefined })
  createBufferSource = (): object => {
    let over: ReturnType<typeof setTimeout> | undefined
    const node = {
      buffer: null as { duration: number } | null,
      onended: null as (() => void) | null,
      connect: () => undefined,
      start: (at: number): void => {
        const seconds = node.buffer?.duration ?? 0
        const text = Object.keys(LENGTHS).find(one => Math.abs((LENGTHS[one] ?? 0) - seconds) < 0.001) ?? '?'
        const lead = Math.max(0, at - this.currentTime) * 1_000
        over = setTimeout(() => {
          began.push({ text, at: performance.now() })
          onSpeaker = text
          over = setTimeout(() => {
            onSpeaker = null
            node.onended?.()
          }, seconds * 1_000)
        }, lead)
      },
      stop: (): void => {
        clearTimeout(over)
        onSpeaker = null
      },
    }
    return node
  }
}

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/voice/tts') {
    const { text } = JSON.parse(init?.body as string) as { text: string }
    await wait(VOICE_MS)
    return new Response(wavOf(text))
  }
  const [path, query] = url.replace('/voice-face/', '').split('?') as [string, string | undefined]
  const asked = new URLSearchParams(query)
  if (path === 'file') return new Response(wavOf(asked.get('name') ?? ''))
  if (path === 'stream') {
    const body = new ReadableStream<Uint8Array>({
      start: (to) => {
        stream = to
        init?.signal?.addEventListener('abort', () => { if (stream === to) stream = null })
      },
    })
    tellState()
    return new Response(body)
  }
  if (path === 'speak') {
    const seconds = (init?.body as ArrayBuffer).byteLength / 2 / 16_000
    if (state !== 'ready') return Response.json({ error: 'not ready' }, { status: 409 })
    const base = asked.get('base')
    const job: Job = {
      job: Number(asked.get('job')), face: selected.id, mood: asked.get('mood'), from: asked.get('from'),
      text: Object.keys(LENGTHS).find(one => Math.abs((LENGTHS[one] ?? 0) - seconds) < 0.01) ?? '?',
      base: base === null ? undefined : Number(base),
    }
    jobs.push(job)
    service.take(job)
  }
  if (path === 'cancel') {
    service.reset()
  }
  if (path === 'show') {
    isShown = (JSON.parse(init?.body as string) as { shown: boolean }).shown
    if (!isShown) service.reset()
    state = 'loading'
  }
  return Response.json({ shown: isShown, state, message: '', selected: selected.id, faces: [ANNA, BERT, CARA], preparing: null, problem: '' })
}

interface Talk {
  readonly output: LiveOutput
  /** The host sends something of a turn; see {@link NEWS}. */
  say(turn: number, text: string, mood?: SentenceMood): void
  chuckle(turn: number): void
  /** Let time pass, and look at the face meanwhile. */
  go(ms: number): Promise<void>
}

/** A talk with the first avatar, which is up and seen. */
async function talk(): Promise<Talk> {
  const output = createLiveOutput(createKokoroVoice((url, init) => fetch(url, init), () => loadVoiceSettings(localStorage)), {
    onSentence: () => undefined, onError: (message) => { throw new Error(message) }, onRefused: () => true, onChange: () => undefined,
  })
  releases.push(() => { output.close() }, openFace(), pageFace.stand())
  await pass(0)
  draw(40)
  let index = 0
  const sourceOf = (turn: number): 'reply' | 'news' => turn === NEWS ? 'news' : 'reply'
  return {
    output,
    say(turn, text, mood = 'neutral') {
      output.add({ turn, index, text, source: sourceOf(turn), mood })
      index += 1
    },
    chuckle(turn) {
      output.add({ turn, index, source: sourceOf(turn), sound: { avatar: ANNA.id, file: 'chuckle-1.wav', thinking: false } })
      index += 1
    },
    async go(ms) {
      for (let gone = 0; gone < ms; gone += PICTURE_MS) {
        await pass(PICTURE_MS)
        // Twice: the first look has what is due decoded.
        pageFace.due()
        await pass(0)
        const due = pageFace.due()
        // Under speech the clip is kept in line with it.
        if (due !== null) clip = { place: due.base, at: performance.now() }
        looks.push({
          at: performance.now(), place: Math.round(clipNow()) % CLIP, mood: pageFace.mood(), heard: onSpeaker,
          speaks: due === null ? null : jobs.find(({ job }) => job === due.job)?.face ?? '?',
        })
      }
    },
  }
}

/** Where the picture went on more than a quarter of a second away from where it was, and by how many pictures, with this face. */
function jumps(): string[] {
  return looks.slice(1).flatMap((look, at) => {
    const before = looks[at]
    if (before === undefined || before.at < drawnSince) return []
    const off = ((look.place - before.place - 1) % CLIP + CLIP) % CLIP
    const size = off > CLIP / 2 ? off - CLIP : off
    return Math.abs(size) > 6 ? [`${size} at ${look.heard ?? 'rest'}`] : []
  })
}
/** How long after the sound of a sentence the mouth began to move with it, in ms and below 0 when it led; null when it never did. */
function mouthAfter(text: string): number | null {
  const at = began.findLast(one => one.text === text)?.at ?? Infinity
  const seconds = LENGTHS[text] ?? 0
  const first = looks.find(look => look.speaks !== null && look.at >= at - 100 && look.at < at + seconds * 1_000)
  return first === undefined ? null : first.at - at
}
const order = (): string[] => began.map(({ text }) => text)
/** The silence between each two things that were heard one right after the other, in ms. */
const gapsAfter = (first: string): number[] => {
  const heard = began.slice(began.findIndex(({ text }) => text === first))
  return heard.slice(1).map(({ at }, one) => Math.round(at - (heard[one]?.at ?? 0) - (LENGTHS[heard[one]?.text ?? ''] ?? 0) * 1_000))
}
const jobsFor = (text: string): Job[] => jobs.filter(job => job.text === text)

beforeEach(async () => {
  vi.useFakeTimers()
  await pass(epoch)
  stream = null
  jobs = []
  looks = []
  onSpeaker = null
  began = []
  releases = []
  selected = ANNA
  isShown = true
  state = 'ready'
  service.reset()
  service.next = 0
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.stubGlobal('AudioContext', Loudspeaker)
  vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 1, height: 1, close: () => undefined }))
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => answer(url, init)))
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
})

afterEach(async () => {
  for (const release of releases) release()
  cancelFace()
  sharedPlayer().release()
  await pass(100)
  epoch = performance.now() + 60_000
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

/** The longest pause that decoding makes, and the one before a mouth that has been at rest, as it is after a chuckle. */
const GAP_MS = 10
const LEAD_MS = 100
/** Whether nothing was waited for between the sentences from this one on. */
const isUnbroken = (first: string): boolean => gapsAfter(first).every(gap => gap <= GAP_MS)

describe('news that waits', () => {
  /** News comes while the user speaks, and is drawn long before it can be told. */
  async function newsWaits(...news: string[]): Promise<Talk> {
    const voice = await talk()
    voice.output.hold(true)
    for (const text of news) voice.say(NEWS, text)
    voice.output.endTurn(NEWS)
    await voice.go(4_000)
    expect(jobs.map(({ text }) => text)).toEqual(news)
    return voice
  }
  /** The user has spoken, and a reply is due. */
  const replyIsDue = ({ output }: Talk): void => {
    output.holdNews(true)
    output.hold(false)
  }
  const replyIsOver = ({ output }: Talk, turn: number): void => {
    output.endTurn(turn)
    output.holdNews(false)
  }

  it('does not move the picture when a reply that begins with a chuckle goes in front of it, nor when it is told after that', async () => {
    const voice = await newsWaits('News one.')
    replyIsDue(voice)
    await voice.go(1_000)
    voice.chuckle(REPLY_ONE)
    voice.say(REPLY_ONE, 'Answer one.', 'smile')
    replyIsOver(voice, REPLY_ONE)
    await voice.go(7_000)
    expect(order()).toEqual(['chuckle-1.wav', 'Answer one.', 'News one.'])
    expect(jumps()).toEqual([])
    expect(gapsAfter('chuckle-1.wav')[0]).toBeLessThanOrEqual(LEAD_MS + GAP_MS)
    expect(isUnbroken('Answer one.')).toBe(true)
    // It is drawn once more, as its turn comes, and only then.
    expect(jobsFor('News one.')).toHaveLength(2)
    expect(jobsFor('News one.').at(-1)).toMatchObject({ mood: 'neutral', from: 'smile' })
    expect(mouthAfter('News one.')).toBeLessThanOrEqual(PICTURE_MS)
  })

  it('is told after a reply of several sentences, which come one after the other, from where that ends, and drawn once more for it', async () => {
    const voice = await newsWaits('News one.', 'News two.')
    replyIsDue(voice)
    await voice.go(500)
    for (const text of ['Answer one.', 'Answer two.', 'Answer three.']) {
      voice.say(REPLY_ONE, text)
      // Each has begun to sound before the next one is written.
      await voice.go(1_300)
    }
    replyIsOver(voice, REPLY_ONE)
    await voice.go(8_000)
    expect(order()).toEqual(['Answer one.', 'Answer two.', 'Answer three.', 'News one.', 'News two.'])
    expect(jumps()).toEqual([])
    expect([jobsFor('News one.').length, jobsFor('News two.').length]).toEqual([2, 2])
    for (const text of ['News one.', 'News two.']) expect(mouthAfter(text)).toBeLessThanOrEqual(PICTURE_MS)
  })

  it('is told at once when nothing comes of what the user said, and the picture goes on from where it is', async () => {
    const voice = await newsWaits('News one.', 'News two.')
    const released = performance.now()
    voice.output.hold(false)
    await voice.go(6_000)
    expect(order()).toEqual(['News one.', 'News two.'])
    // As soon as ever: the mouth has always led by this much.
    expect((began[0]?.at ?? Infinity) - released).toBeLessThanOrEqual(LEAD_MS + GAP_MS)
    expect(jumps()).toEqual([])
    expect(isUnbroken('News one.')).toBe(true)
    expect(mouthAfter('News one.')).toBeLessThanOrEqual(3 * PICTURE_MS)
    expect(mouthAfter('News two.')).toBeLessThanOrEqual(PICTURE_MS)
  })

  it.each([
    ['the answer to what they said', async (voice: Talk) => {
      replyIsDue(voice)
      voice.say(REPLY_TWO, 'Answer two.')
      replyIsOver(voice, REPLY_TWO)
      await voice.go(1_000)
    }],
    ['nothing else', async (voice: Talk) => {
      voice.output.hold(false)
      await voice.go(PICTURE_MS)
    }],
  ])('has its mouth after the user cut a reply off that was told before it, with %s in between', async (_what, then) => {
    const voice = await newsWaits('News one.', 'News two.')
    replyIsDue(voice)
    voice.say(REPLY_ONE, 'Answer one.')
    replyIsOver(voice, REPLY_ONE)
    await voice.go(900)
    voice.output.hold(true)
    expect(voice.output.cut()).toMatchObject({ turn: REPLY_ONE })
    await voice.go(2_000)
    await then(voice)
    await voice.go(8_000)
    expect(order().slice(-2)).toEqual(['News one.', 'News two.'])
    expect(jumps()).toEqual([])
    expect(mouthAfter('News one.')).toBeLessThanOrEqual(4 * PICTURE_MS)
    expect(mouthAfter('News two.')).toBeLessThanOrEqual(PICTURE_MS)
  })
})

describe('in the middle of a reply', () => {
  const REPLY = [['Answer one.', 'neutral'], ['Answer two.', 'concerned'], ['Answer three.', 'smile'], ['Answer four.', 'concerned']] as const
  /** The first sentence of a reply has begun, and those behind it are made; news waits. */
  async function replying(): Promise<Talk> {
    const voice = await talk()
    voice.output.hold(true)
    voice.say(NEWS, 'News one.')
    voice.output.endTurn(NEWS)
    await voice.go(2_000)
    voice.output.holdNews(true)
    voice.output.hold(false)
    for (const [text, mood] of REPLY) voice.say(REPLY_ONE, text, mood)
    voice.output.endTurn(REPLY_ONE)
    voice.output.holdNews(false)
    await voice.go(900)
    expect(onSpeaker).toBe('Answer one.')
    return voice
  }
  /** Look at what has been drawn and seen since the last change; the face has been up since `at`. */
  function follows(face: Avatar, since: number, at: number): void {
    const after = looks.filter(look => look.at > since)
    expect(new Set(after.map(({ speaks }) => speaks))).toEqual(new Set([null, face.id]))
    expect(jumps()).toEqual([])
    expect(order()).toEqual([...REPLY.map(([text]) => text), 'News one.'])
    expect(isUnbroken('Answer one.')).toBe(true)
    for (const { text, at: from } of began) {
      // The one that begins as the face comes up has no pictures yet.
      if (from > at + FIRST_MS + 50) expect(mouthAfter(text), text).toBeLessThanOrEqual(PICTURE_MS)
    }
  }

  it.each([
    ['two sentences', 1_500, ['Answer three.', 'Answer four.']],
    ['one sentence', 3_300, ['Answer four.']],
    ['no sentence', 5_000, []],
  ])('another avatar speaks as soon as it is up, with %s left', async (_what, loadMs, left) => {
    const voice = await replying()
    const [since, sent] = [performance.now(), jobs.length]
    choose(BERT, loadMs)
    await voice.go(12_000)
    follows(BERT, since, since + loadMs)
    const own = jobs.slice(sent)
    expect(own.every(({ face }) => face === BERT.id)).toBe(true)
    // What is heard next is drawn first, in its mood, which the face goes over into from what it wears.
    expect(own.slice(0, left.length + 1).map(({ text }) => text)).toEqual([...left, 'News one.'])
    expect(own.slice(0, left.length).map(({ mood }) => mood)).toEqual(REPLY.slice(4 - left.length).map(([, mood]) => mood))
    expect(own[0]?.from).toBe(looks.findLast(({ at }) => at <= since + loadMs)?.mood)
    expect(own.slice(1, left.length + 1).map(({ from }) => from)).toEqual(own.slice(0, left.length).map(({ mood }) => mood))
    // The next reply is spoken as ever.
    voice.say(REPLY_TWO, 'Yes.', 'smile')
    voice.output.endTurn(REPLY_TWO)
    await voice.go(1_500)
    expect(mouthAfter('Yes.')).toBeLessThanOrEqual(0)
  })

  it.each([
    ['two others', BERT, CARA],
    ['another and back', BERT, ANNA],
  ])('%s chosen quickly one after the other: only the last speaks, from its first sentence on', async (_what, first, second) => {
    const voice = await replying()
    choose(first, 1_500)
    await voice.go(280)
    const [since, sent] = [performance.now(), jobs.length]
    choose(second, 1_500)
    await voice.go(12_000)
    follows(second, since, since + 1_500)
    const own = jobs.slice(sent)
    expect(own.slice(0, 3).map(({ text, mood, face }) => [text, mood, face])).toEqual([
      ['Answer three.', 'smile', second.id], ['Answer four.', 'concerned', second.id], ['News one.', 'neutral', second.id],
    ])
  })

  it.each([
    ['hidden and shown again', true, async (voice: Talk) => {
      await pageFace.show(false)
      await voice.go(280)
      await pageFace.show(true)
    }],
    ['that failed and was tried again', false, async (voice: Talk) => {
      service.reset()
      record({ type: 'state', shown: true, state: 'failed', message: 'It stopped.', face: ANNA })
      await voice.go(280)
      await pageFace.retry()
    }],
    ['taken by another page and taken back', false, async (voice: Talk) => {
      service.reset()
      record({ type: 'taken' })
      await voice.go(280)
      await pageFace.retry()
    }],
  ])('a face %s speaks the sentences that have not begun', async (_what, isNew, turn) => {
    const voice = await replying()
    const since = performance.now()
    await turn(voice)
    const loading = performance.now()
    load(1_500, isNew)
    await voice.go(12_000)
    follows(ANNA, since, loading + 1_500)
    for (const text of ['Answer three.', 'Answer four.']) expect(jobsFor(text)).toHaveLength(2)
  })
})
