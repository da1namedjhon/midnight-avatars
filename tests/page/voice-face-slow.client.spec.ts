// @vitest-environment jsdom
// A face engine that is too slow for every picture, played by the test, and three avatars that take turns: that every sentence has a
// mouth for nearly all of its length, whatever step the engine draws at and however late its first pictures come; that it is told of
// what is over, so that it never draws for nothing; and how long a sentence waits for a mouth. An engine that is told nothing and draws
// every picture, as it once was, shows with the same sentences what this is for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceHost, FaceInfo, FaceStreamEvents } from '../../page/voice-face-host.ts'
import { wavSeconds } from '../../page/voice-face-loudness.ts'
import { createFace, MOST_CAP_MS, SLOW_CAP_MS, START_CAP_MS } from '../../page/voice-face.ts'
import type { Face, SentenceRecord } from '../../page/voice-face.ts'
import { encodeWav } from '../../page/voice-local.ts'
import type { LipPictures } from '../../page/voice-settings.ts'

const faceOf = (id: string): FaceInfo => ({
  id, kind: 'video', width: 768, height: 768, frames: 250, head: undefined, lids: undefined, moods: [], version: 0,
  hd: false, hdLids: undefined, voice: '', effect: '', persona: '', named: null,
})
const FACES = [faceOf('eve'), faceOf('una'), faceOf('lin')] as const
/** How many pictures are drawn at once, and how many go with a second of sound. */
const BATCH = 5
const FPS = 25
/** Between two pictures of the screen. */
const LOOK_MS = 16

class Picture {
  close = (): void => undefined
}

class Clock {
  currentTime = 0
  state = 'running'
  outputLatency = 0
}

const later = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

interface Pace {
  /** Which pictures it draws: every one, every second one, and so on. */
  readonly every: number
  /** How long five of them take, and how long it has to listen before the first ones. */
  readonly batchMs: number
  readonly firstMs: number
  /** Whether it is an engine that can be told what is heard. */
  readonly isTold: boolean
}

/** Draws one sentence after the other, as the engine does, in a time that the test sets. */
class Engine {
  events: FaceStreamEvents | null = null
  /** How many pictures it drew, and of which numbers for each sentence. */
  drew = 0
  readonly told: string[] = []
  private readonly heard = new Map<number, { readonly at: number | null; readonly since: number }>()
  private line = Promise.resolve()
  constructor(public pace: Pace) {}

  sounds(job: number, at: number | null): void {
    this.told.push(at === null ? `${job} is over` : `${job} is heard`)
    if (this.pace.isTold) this.heard.set(job, { at, since: Date.now() })
  }

  take(job: number, seconds: number): void {
    this.line = this.line.then(() => this.draw(job, Math.round(seconds * FPS)))
  }

  /** The first picture that somebody can still see when it is ready; the end when there is none. */
  private due(job: number, total: number): number {
    const heard = this.heard.get(job)
    if (heard === undefined) return 0
    if (heard.at === null) return total
    return Math.floor((heard.at + (Date.now() - heard.since + this.pace.batchMs) / 1_000) * FPS)
  }

  private async draw(job: number, total: number): Promise<void> {
    const { every, batchMs, firstMs } = this.pace
    if (this.due(job, total) < total) await later(firstMs)
    for (let n = this.due(job, total); n < total;) {
      await later(batchMs)
      this.drew += BATCH
      for (let one = n; one < Math.min(total, n + BATCH * every); one += every) this.events?.onFrame(job, one, one, Uint8Array.of(0xff))
      n = Math.max(n + BATCH * every, this.due(job, total))
    }
    this.events?.onDone(job)
  }
}

let engine: Engine
let face: Face<Picture>
let records: SentenceRecord[]
let lines: string[]
let pictures: LipPictures
let asked: string[]
const ends: (() => void)[] = []

/** A session with three avatars that are up and in sight, and an engine of that pace. */
async function open(pace: Pace): Promise<void> {
  engine = new Engine(pace)
  const nothing = (): Promise<never> => Promise.reject(new Error('not asked here'))
  const status = {
    shown: true, remembers: false, state: 'ready', message: '', selected: 'eve', faces: FACES, preparing: null, problem: '',
  } as const
  const host: FaceHost = {
    status: () => Promise.resolve(status), show: () => Promise.resolve(status), select: nothing, look: nothing, memory: nothing,
    keepMemory: nothing, clearMemory: nothing, remove: nothing, upload: nothing, removeMood: nothing, speakSmall: nothing, heard: nothing,
    piece: nothing, cancel: () => Promise.resolve(), wake: () => Promise.resolve(), hd: () => Promise.resolve(),
    stream(events) {
      engine.events = events
      return () => { engine.events = null }
    },
    speak: (job, sound, _base, _expression, avatar, wanted) => {
      asked.push(`${job} ${avatar ?? 'nobody'}${wanted === undefined ? '' : ` ${wanted}`}`)
      engine.take(job, wavSeconds(sound))
      return Promise.resolve(true)
    },
    sounds: (job, at) => {
      engine.sounds(job, at)
      return Promise.resolve()
    },
  }
  face = createFace<Picture>({
    host, decode: () => Promise.resolve(new Picture()), now: () => Date.now(),
    setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number, clearTimer: (id) => { clearTimeout(id) },
    visible: () => true, hasSound: () => true, pictures: () => pictures,
    onSentence: (record) => { records.push(record) }, log: (line) => { lines.push(line) },
  })
  ends.push(face.open())
  await vi.advanceTimersByTimeAsync(0)
  const [first, second, third] = FACES
  engine.events?.onState({
    shown: true, state: 'ready', message: '', face: first,
    second: { face: second, state: 'ready', message: '' }, third: { face: third, state: 'ready', message: '' },
  })
  for (const { id } of FACES) {
    const at = (inMs: number): number => Math.round((Date.now() + inMs) * FPS / 1_000)
    ends.push(face.of(id).attach({ wake: () => undefined, clipAt: at, moods: () => [], wears: () => 'neutral' }))
  }
  for (const place of [1, 2, 3] as const) ends.push(face.stand(place))
}

interface Heard {
  /** The part of its length that its avatar had a picture of the mouth. */
  readonly mouth: number
  /** For how long nothing was heard before it, in milliseconds, although it was ready to be said. */
  readonly silence: number
}

/**
 * Have a reply said: one sentence after the other, each by the next avatar and with its voice made while the one before is heard.
 * @param seconds - how long each is.
 */
async function reply(seconds: readonly number[]): Promise<Heard[]> {
  const clock = new Clock()
  const order = seconds.map((length, at) => ({ length, by: FACES[at % FACES.length]?.id ?? '' }))
  const waiting = [...order]
  const pieces = order.map((own, at) => {
    // The voice of the first is there soon, and each further one a while after the one before it.
    const sound = later(300 + at * 700).then(() => encodeWav(new Float32Array(Math.round(own.length * 16_000)).fill(0.4), 16_000))
    const before = (): typeof own | undefined => waiting[waiting.indexOf(own) - 1]
    const piece = face.follow(sound, { mood: 'neutral', before: () => before() === undefined ? undefined : 'neutral', place: () => waiting.indexOf(own) }, own.by)
    const state = { ready: null as number | null, sound: null as number | null, ...own, piece, own }
    void piece.wav.then(() => { state.ready = Date.now() })
    void sound.then(() => { state.sound = Date.now() })
    return state
  })
  const heard: Heard[] = []
  let quietSince = Date.now()
  const look = async (): Promise<void> => {
    clock.currentTime += LOOK_MS / 1_000
    await vi.advanceTimersByTimeAsync(LOOK_MS)
  }
  for (const { piece, own, by, length, ...rest } of pieces) {
    const state = pieces.find(one => one.own === own) ?? rest
    while (state.ready === null) await look()
    const silence = Date.now() - Math.max(quietSince, state.sound ?? 0)
    const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
    waiting.splice(waiting.indexOf(own), 1)
    const from = clock.currentTime + (cue.lead?.(clock) ?? 0)
    cue.onStart(clock, from)
    pieces[pieces.findIndex(one => one.own === own) + 1]?.piece.soon?.()
    let [looks, seen] = [0, 0]
    while (clock.currentTime < from + length) {
      await look()
      if (clock.currentTime <= from || clock.currentTime >= from + length) continue
      looks += 1
      if (face.of(by).due() !== null) seen += 1
    }
    cue.onEnd()
    quietSince = Date.now()
    heard.push({ mouth: seen / looks, silence })
  }
  return heard
}

/** Three replies of three avatars, with a moment to think between them. */
async function talk(): Promise<Heard[]> {
  const heard: Heard[] = []
  for (const seconds of [[2.4, 3.6, 4.2], [3, 1.8, 5], [2.2, 4, 3.2]]) {
    heard.push(...await reply(seconds))
    await vi.advanceTimersByTimeAsync(2_500)
  }
  return heard
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  records = []
  lines = []
  asked = []
  pictures = 'auto'
})
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end()
  vi.useRealTimers()
})

/** As measured on a laptop: first pictures after 650 to 1,000 ms, and fewer than 25 a second. */
const SLOW = [
  { every: 2, batchMs: 333, firstMs: 350, isTold: true },
  { every: 3, batchMs: 417, firstMs: 350, isTold: true },
  { every: 4, batchMs: 625, firstMs: 350, isTold: true },
] as const satisfies readonly Pace[]

describe('three avatars whose pictures are drawn too slowly', () => {
  it.each(SLOW)('have a mouth for nearly all of every sentence when one of $every pictures is drawn', async (pace) => {
    await open(pace)
    const heard = await talk()
    // The first sentence of all: nobody knew yet how long its pictures take.
    expect(heard[0]?.mouth).toBeGreaterThan(0.6)
    for (const { mouth } of heard.slice(1)) expect(mouth).toBeGreaterThan(0.85)
    expect(heard.reduce((sum, { mouth }) => sum + mouth, 0) / heard.length).toBeGreaterThan(0.93)
    // Nobody waits for a mouth for longer than that, and in the middle of a reply hardly at all.
    for (const { silence } of heard) expect(silence).toBeLessThanOrEqual(MOST_CAP_MS + 2 * LOOK_MS)
  })

  it('have hardly any where the engine draws every picture and does not let go of what is over, as it once did', async () => {
    await open({ every: 1, batchMs: 333, firstMs: 350, isTold: false })
    const heard = await talk()
    expect(heard.slice(2).reduce((sum, { mouth }) => sum + mouth, 0) / heard.slice(2).length).toBeLessThan(0.1)
  })

  it('have the engine draw nothing of a sentence that is over, and join in one that is late', async () => {
    await open({ every: 1, batchMs: 500, firstMs: 350, isTold: true })
    const heard = await talk()
    // Ten pictures a second, and all of them wanted: it cannot keep up, but each sentence has some of them, and nothing piles up.
    for (const { mouth } of heard) expect(mouth).toBeGreaterThan(0.25)
    const all = [2.4, 3.6, 4.2, 3, 1.8, 5, 2.2, 4, 3.2].reduce((sum, seconds) => sum + seconds, 0) * FPS
    expect(engine.drew).toBeLessThan(0.7 * all)
  })

  it('leave a record of every sentence, in numbers', async () => {
    await open(SLOW[1])
    await reply([2.4, 3.6])
    expect(records).toHaveLength(2)
    expect(records[1]).toMatchObject({ place: 2, state: 'ready', lengthMs: 3_600, capMs: expect.any(Number) as number })
    const { tally } = records[1] ?? {}
    expect(tally?.came).toBe(30)
    expect(tally?.shown).toBeGreaterThan(25)
    expect((tally?.shown ?? 0) + (tally?.late ?? 0)).toBeLessThanOrEqual(30)
    expect(tally?.blank).toBeLessThan((tally?.looks ?? 0) * 0.1)
  })
})

describe('what the engine is told', () => {
  it('is where the sound is as a sentence begins that it still draws, and nothing of one that is drawn by then', async () => {
    await open({ every: 1, batchMs: 60, firstMs: 60, isTold: true })
    const heard = await reply([2, 1])
    expect(engine.told).toEqual(['1 is heard'])
    expect(heard.every(({ mouth }) => mouth > 0.98)).toBe(true)
  })

  it('is that a sentence is over when it is still not drawn', async () => {
    await open({ every: 1, batchMs: 5_000, firstMs: 0, isTold: true })
    await reply([1, 1, 1])
    expect(engine.told).toEqual(['1 is heard', '1 is over', '2 is heard', '2 is over', '3 is heard', '3 is over'])
    await vi.advanceTimersByTimeAsync(20_000)
    // Of the first it was drawing the first pictures. Nothing was left to be done for the others.
    expect(engine.drew).toBe(5)
  })

  it.each([['auto', '1 eve'], ['all', '1 eve all'], ['fewer', '1 eve fewer']] as const)('has the choice %s in it', async (wish, words) => {
    await open({ every: 1, batchMs: 60, firstMs: 60, isTold: true })
    pictures = wish
    await reply([0.4])
    expect(asked).toEqual([words])
    // It counts from the next sentence.
    pictures = 'auto'
    await reply([0.4])
    expect(asked.at(-1)).toBe('2 eve')
  })
})

describe('the wait for the first picture', () => {
  it('is no long one again and again when they stop coming after some that were slow', async () => {
    await open(SLOW[1])
    await reply([2])
    await vi.advanceTimersByTimeAsync(6_000)
    await reply([2])
    await vi.advanceTimersByTimeAsync(6_000)
    // From now on it is stuck.
    engine.pace = { ...SLOW[1], firstMs: 600_000 }
    for (let at = 0; at < 4; at += 1) {
      await reply([2])
      await vi.advanceTimersByTimeAsync(6_000)
    }
    expect(caps().slice(2).map(cap => cap > SLOW_CAP_MS ? 'long' : cap)).toEqual(['long', SLOW_CAP_MS, SLOW_CAP_MS, 0])
  })

  const caps = (): number[] => records.map(({ capMs }) => Math.round(capMs))
  /** Replies of one short sentence each, so that nothing is heard before any of them. */
  const alone = async (count: number): Promise<Heard[]> => {
    const heard: Heard[] = []
    for (let at = 0; at < count; at += 1) {
      heard.push(...await reply([2]))
      await vi.advanceTimersByTimeAsync(6_000)
    }
    return heard
  }

  it('is as long as ever while the pictures come in time', async () => {
    await open({ every: 1, batchMs: 80, firstMs: 200, isTold: true })
    await alone(3)
    expect(caps()).toEqual([START_CAP_MS, START_CAP_MS, START_CAP_MS])
  })

  it('follows how long they took, so that the mouth is there from the start', async () => {
    await open(SLOW[1])
    const heard = await alone(4)
    const took = SLOW[1].firstMs + SLOW[1].batchMs
    expect(caps()[0]).toBe(START_CAP_MS)
    for (const cap of caps().slice(1)) {
      expect(cap).toBeGreaterThan(1.25 * took)
      expect(cap).toBeLessThanOrEqual(MOST_CAP_MS)
    }
    for (const { mouth, silence } of heard.slice(1)) {
      expect(mouth).toBeGreaterThan(0.97)
      // It is the time that they take, not the cap.
      expect(silence).toBeLessThan(took + 3 * LOOK_MS)
    }
  })

  it('is given up where they would not be there in time', async () => {
    await open({ every: 4, batchMs: 700, firstMs: 900, isTold: true })
    const heard = await alone(4)
    expect(caps()).toEqual([START_CAP_MS, 0, 0, 0])
    for (const { silence } of heard.slice(1)) expect(silence).toBeLessThan(3 * LOOK_MS)
  })

  it('is given up where none come at all, after a few tries', async () => {
    await open({ every: 1, batchMs: 60_000, firstMs: 0, isTold: true })
    await alone(5)
    expect(caps()).toEqual([START_CAP_MS, SLOW_CAP_MS, SLOW_CAP_MS, 0, 0])
  })
})
