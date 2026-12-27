// @vitest-environment jsdom
// The face for a slow line, in its parts and against a server the test plays: that no sound waits
// for a picture, that what goes up is small and in pieces, that the page says what has arrived and
// where the sound is, that a clip is fetched around the voice and in the end whatever the line
// loses, that of two faces the second waits for the files of the first, that the mouth only shows
// where the clip is at its place, and that turning the mode on or off in the middle of a talk, or a
// server that has none of it, ends nothing but the mouth. What the server makes of it is checked in
// `tests/server/verify-voice-face.mjs`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { expandWav } from '../../page/voice-adpcm.ts'
import { createFaceFrames } from '../../page/voice-face-frames.ts'
import type { FaceHost, FaceHostState, FaceInfo, FaceReceipt, FaceStatus, FaceStreamEvents } from '../../page/voice-face-host.ts'
import { createFaceHost, NoSuchFile, parseFace } from '../../page/voice-face-host.ts'
import { createFileOrder, createLightClip, createReceipts, loadInPieces, packSound, PIECE_BYTES } from '../../page/voice-face-light.ts'
import type { MoodClip } from '../../page/voice-face-moods.ts'
import { createFace } from '../../page/voice-face.ts'
import type { Face, FaceDrawing, FacePiece } from '../../page/voice-face.ts'
import { samplesOf } from '../../page/voice-face-loudness.ts'
import { encodeWav } from '../../page/voice-local.ts'

const NAME = '0123456789abcdef'
const FACE: FaceInfo = { id: 'aaaaaaaaaaaa', kind: 'video', width: 640, height: 640, frames: 100, head: undefined, lids: undefined, moods: ['smile'], version: 0, hd: true, hdLids: undefined, voice: '', effect: '', persona: '', named: null, light: NAME }
const PATCH = { x: 0.25, y: 0.5, width: 0.375, height: 0.25 }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const flush = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }
const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }

/** A tone of so many turns a second, as the voice sends it. */
const tone = (hertz: number, seconds = 1, rate = 24_000): ArrayBuffer =>
  encodeWav(Float32Array.from({ length: Math.round(seconds * rate) }, (_, at) => 0.5 * Math.sin(2 * Math.PI * hertz * at / rate)), rate)

describe('the sound that goes up', () => {
  /** What arrives of a tone: how loud, and at which rate. */
  const back = (sound: ArrayBuffer): { rate: number; loud: number; count: number; bytes: number } => {
    const small = packSound(sound)
    const wav = small === null ? null : expandWav(small)
    const read = wav === null ? null : samplesOf(wav.buffer)
    if (read === null || small === null) throw new Error('it cannot be read')
    const middle = read.samples.slice(200, -200)
    const loud = Math.sqrt(middle.reduce((sum, one) => sum + one * one, 0) / middle.length) * Math.SQRT2
    return { rate: read.rate, count: read.samples.length, bytes: small.length, loud }
  }

  it('is an eighth of what it was, as long, and as loud where speech is', () => {
    const wav = tone(1_000, 2)
    const { rate, count, bytes } = back(wav)
    expect([rate, count]).toEqual([12_000, 24_000])
    expect(wav.byteLength / bytes).toBeGreaterThan(7.8)
    for (const hertz of [200, 1_000, 3_000, 4_500]) expect(back(tone(hertz)).loud, `${hertz} Hz`).toBeCloseTo(0.5, 1)
  })

  it('has nothing in it that half the rate would turn into another sound', () => {
    for (const hertz of [8_000, 10_000, 11_500]) expect(back(tone(hertz)).loud, `${hertz} Hz`).toBeLessThan(0.02)
  })

  it('keeps a lower rate as it is, and is none for something else', () => {
    expect(back(tone(1_000, 1, 16_000))).toMatchObject({ rate: 16_000, count: 16_000 })
    expect(packSound(new ArrayBuffer(100))).toBeNull()
  })
})

describe('what the page says of its pictures', () => {
  /** The receipts, with what was said and what lets each one arrive. */
  const rig = (isEnough = (): boolean => false): { receipts: ReturnType<typeof createReceipts>; got: number[]; arrive: (() => void)[] } => {
    const [got, arrive]: [number[], (() => void)[]] = [[], []]
    const receipts = createReceipts({
      read: () => isEnough() ? null : { at: null, jobs: [1], last: 1 },
      send: (receipt: FaceReceipt) => { got.push(receipt.got); return new Promise((resolve) => { arrive.push(resolve) }) },
      setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
      clearTimer: (id) => { clearTimeout(id) },
    })
    return { receipts, got, arrive }
  }

  it('goes at once for two of them, and a moment later for one', async () => {
    const { receipts, got, arrive } = rig()
    receipts.arrived(1_500)
    expect(got).toEqual([])
    receipts.arrived(1_500)
    expect(got).toEqual([3_000])
    arrive[0]?.()
    await flush()
    receipts.arrived(1_000)
    await pass(199)
    expect(got).toEqual([3_000])
    await pass(1)
    expect(got).toEqual([3_000, 4_000])
  })

  it('is one request at a time, and the next one has all that came meanwhile', async () => {
    const { receipts, got, arrive } = rig()
    receipts.arrived(3_000)
    for (let more = 0; more < 5; more += 1) receipts.arrived(3_000)
    receipts.tell()
    expect(got).toEqual([3_000])
    arrive[0]?.()
    await flush()
    expect(got).toEqual([3_000, 18_000])
    arrive[1]?.()
    await pass(1_000)
    expect(got).toHaveLength(2)
  })

  it('waits for as long as there are enough of them, and then goes', async () => {
    let isEnough = true
    const { receipts, got } = rig(() => isEnough)
    receipts.arrived(3_000)
    receipts.arrived(3_000)
    await pass(1_000)
    expect(got).toEqual([])
    isEnough = false
    await pass(200)
    expect(got).toEqual([6_000])
  })

  it('begins at nothing with another stream, whatever is still on its way of the one before', async () => {
    const { receipts, got, arrive } = rig()
    receipts.arrived(3_000)
    receipts.arrived(1_000)
    receipts.reset()
    receipts.arrived(3_000)
    arrive[0]?.()
    await pass(1_000)
    expect(got).toEqual([3_000, 3_000])
  })
})

describe('a clip in pieces', () => {
  const whole = Uint8Array.from({ length: PIECE_BYTES * 20 + 5 }, (_, at) => at % 251)
  interface Line { readonly asked: string[]; ms: number; fails: number; missing: boolean; free: () => Promise<void>; gone: boolean }
  const line = (patch: Partial<Line> = {}): Line & { load: () => Promise<ArrayBuffer[]> } => {
    const self: Line = { asked: [], ms: 50, fails: 0, missing: false, free: () => Promise.resolve(), gone: false, ...patch }
    return Object.assign(self, {
      load: () => loadInPieces({
        fetch: async (from: number, bytes: number) => {
          self.asked.push(`${from / PIECE_BYTES}@${Date.now()}`)
          await new Promise((resolve) => { setTimeout(resolve, self.ms) })
          if (self.missing) throw new NoSuchFile()
          if (self.fails > 0) {
            self.fails -= 1
            throw new Error('lost')
          }
          return whole.slice(from, from + bytes).buffer
        },
        free: () => self.free(),
        gone: () => self.gone,
        pause: ms => new Promise((resolve) => { setTimeout(resolve, ms) }),
        now: () => Date.now(),
      }),
    })
  }
  const joined = async (pieces: Promise<ArrayBuffer[]>): Promise<boolean> => {
    const bytes = (await pieces).flatMap(piece => [...new Uint8Array(piece)])
    return bytes.length === whole.length && bytes.every((byte, at) => byte === whole[at])
  }

  it('comes whole, several at once on a quick line and one by one on a slow one', async () => {
    vi.setSystemTime(0)
    for (const [ms, times] of [[50, 5], [400, 21]] as const) {
      const one = line({ ms })
      const pieces = joined(one.load())
      await pass(ms * 30)
      expect(await pieces).toBe(true)
      expect(new Set(one.asked.map(asked => asked.split('@')[1])).size, `${ms} ms`).toBe(times)
    }
  })

  it('makes way for a sound, and goes on after it', async () => {
    let go = (): void => undefined
    const one = line({ ms: 400 })
    const pieces = joined(one.load())
    await pass(100)
    one.free = () => new Promise((resolve) => { go = resolve })
    await pass(5_000)
    expect(one.asked).toHaveLength(1)
    one.free = () => Promise.resolve()
    go()
    await pass(20_000)
    expect(await pieces).toBe(true)
  })

  it('asks again for what the line has lost, for as long as it is wanted, and not for what there is not', async () => {
    const one = line({ fails: 6 })
    const pieces = joined(one.load())
    await pass(60_000)
    expect(await pieces).toBe(true)
    const none = line({ missing: true })
    const refused = expect(none.load()).rejects.toThrow(NoSuchFile)
    await pass(60_000)
    await refused
    expect(none.asked).toHaveLength(1)
    const left = line({ fails: Infinity })
    const over = expect(left.load()).rejects.toThrow()
    await pass(3_000)
    left.gone = true
    await pass(20_000)
    await over
    expect(left.asked.length).toBeLessThan(5)
  })
})

describe('the files of several faces', () => {
  interface Small { readonly id: string; readonly light?: string }
  const [eve, una, lin] = ['eve', 'una', 'lin'].map(id => ({ id, light: NAME })) as [Small, Small, Small]
  /** Who is there, and the order that goes by it. */
  const places = (...faces: Small[]): ReturnType<typeof createFileOrder> & {
    seat: (...faces: Small[]) => void
    listening: () => number
  } => {
    let now = faces
    const listeners = new Set<() => void>()
    const order = createFileOrder({
      faces: () => now.filter(({ light }) => light !== undefined).map(({ id }) => id),
      atOnce: 1,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    })
    return {
      ...order,
      seat: (...others) => {
        now = others
        for (const listener of [...listeners]) listener()
      },
      listening: () => listeners.size,
    }
  }
  /** Wait for a turn, and say whether it has come. */
  const waits = (order: ReturnType<typeof places>, id: string, signal = new AbortController().signal): { came: boolean } => {
    const self = { came: false }
    void order.turn(id, signal).then(() => { self.came = true })
    return self
  }

  it('come one after the other, and a single one waits for nobody', async () => {
    const order = places(eve)
    expect([order.mayLoad('eve'), order.mayShow(eve)]).toEqual([true, true])
    order.seat(eve, una)
    const [first, second] = [waits(order, 'eve'), waits(order, 'una')]
    await flush()
    expect([first.came, second.came, order.mayShow(eve), order.mayShow(una)]).toEqual([true, false, true, false])
    order.served('eve')
    await flush()
    expect([second.came, order.mayShow(una), order.listening()]).toEqual([true, true, 0])
  })

  it('of the second wait for nothing where the first has none, or is not there', () => {
    expect(places({ id: 'eve' }, una).mayLoad('una')).toBe(true)
    expect(places(una).mayLoad('una')).toBe(true)
  })

  it('go by who is first at the time, and a picture that was shown once stays', async () => {
    const order = places(eve, una)
    const unas = waits(order, 'una')
    order.seat(una, eve)
    await flush()
    expect([unas.came, order.mayLoad('eve'), order.mayShow(una), order.mayShow(eve)]).toEqual([true, false, true, false])
    order.seat(eve, una)
    expect([order.mayLoad('una'), order.mayShow(una)]).toEqual([false, true])
    // Those of another version are other files.
    expect(order.mayShow({ ...una, light: 'fedcba9876543210' })).toBe(false)
  })

  it('wait for another first one, not for the one that left, and for one that is drawn anew', () => {
    const order = places(eve, una)
    const leaves = order.served('eve')
    expect(order.mayLoad('una')).toBe(true)
    order.seat(lin, una)
    leaves()
    expect(order.mayLoad('una')).toBe(false)
    order.served('lin')
    expect(order.mayLoad('una')).toBe(true)
    order.seat(eve, una)
    expect(order.mayLoad('una')).toBe(false)
  })

  it('are all there, of every face that has some, before anything comes that can wait', async () => {
    const waitsFor = (order: ReturnType<typeof places>, signal = new AbortController().signal): { came: boolean } => {
      const self = { came: false }
      void order.rest(signal).then(() => { self.came = true })
      return self
    }
    const order = places(eve, una)
    const [rest, gone] = [waitsFor(order), new AbortController()]
    const given = waitsFor(order, gone.signal)
    order.served('eve')
    await flush()
    expect(rest.came).toBe(false)
    order.served('una')
    await flush()
    expect([rest.came, given.came, order.listening()]).toEqual([true, true, 0])
    // One without small files, or an empty place, keeps nobody waiting; somebody who gives up does not wait either.
    const alone = places(eve, { id: 'una' })
    alone.served('eve')
    const [late, never] = [waitsFor(alone), waitsFor(places(eve), AbortSignal.abort())]
    await flush()
    expect([late.came, never.came]).toEqual([true, true])
  })

  it('of a third come after those of both others, whichever of them is done first', async () => {
    const order = places(eve, una, lin)
    const third = waits(order, 'lin')
    order.served('una')
    await flush()
    expect([order.mayLoad('una'), third.came]).toEqual([false, false])
    order.served('eve')
    await flush()
    expect([order.mayLoad('una'), third.came, order.listening()]).toEqual([true, true, 0])
    // One in the middle that has none keeps nobody waiting.
    expect(places({ id: 'eve' }, { id: 'una' }, lin).mayLoad('lin')).toBe(true)
  })

  it('of the first two come at the same time where two may, and those of the third after them', () => {
    let now = ['eve', 'una']
    const order = createFileOrder({ faces: () => now, atOnce: 2, subscribe: () => () => undefined })
    expect(['eve', 'una'].map(order.mayLoad)).toEqual([true, true])
    now = ['eve', 'una', 'lin']
    expect(now.map(order.mayLoad)).toEqual([true, true, false])
    order.served('eve')
    expect(order.mayLoad('lin')).toBe(false)
    // One that takes the place of another is ahead from then on.
    now = ['lin', 'eve', 'una']
    expect(now.map(order.mayLoad)).toEqual([true, true, false])
    now = ['eve', 'una', 'lin']
    const leaves = order.served('una')
    expect(order.mayLoad('lin')).toBe(true)
    leaves()
    expect(order.mayLoad('lin')).toBe(false)
  })

  it('are waited for no longer once the face goes', async () => {
    const order = places(eve, una)
    const stop = new AbortController()
    const second = waits(order, 'una', stop.signal)
    await flush()
    expect([second.came, order.listening()]).toEqual([false, 1])
    stop.abort()
    await flush()
    expect([second.came, order.listening()]).toEqual([true, 0])
  })
})

describe('the clip under the mouth', () => {
  /** A clip that plays with the test's clock, and takes a moment to go somewhere else. */
  const rig = (length = 200): {
    clip: MoodClip<number>
    at: () => number
    put: number[]
    seeks: number[]
    rates: Set<number>
    to: (n: number) => void
    step: (speech: number | null) => number
  } => {
    let [place, since, rate, there] = [0, Date.now(), 1, 0]
    const [put, seeks, rates]: [number[], number[], Set<number>] = [[], [], new Set()]
    const at = (): number => (place + (Date.now() - since) / 40 * rate) % length
    const to = (n: number): void => { [place, since] = [n, Date.now()] }
    const clip: MoodClip<number> = {
      at, seeking: () => Date.now() < there, pause: () => undefined,
      seek: (n) => { seeks.push(n); to(n); there = Date.now() + 200 },
      play: (next) => { rates.add(next); if (next !== rate) { to(at()); rate = next } },
      grab: () => Date.now() < there ? null : { n: Math.floor(at()), image: Math.floor(at()), close: () => undefined },
    }
    return { clip, at, put, seeks, rates, to, step: createLightClip({ clip, length, put: (n) => { put.push(n) }, now: () => Date.now() }) }
  }
  /** Go on for a while, with speech that began at this picture of the clip; the last of what was seen of the mouth. */
  const speak = async (step: (speech: number | null) => number, from: number, ms: number): Promise<number[]> => {
    const seen: number[] = []
    for (let passed = 0; passed < ms; passed += 20) {
      seen.push(step(from + passed / 40))
      await pass(20)
    }
    return seen
  }

  it('shows the mouth at once where it is at the same picture, and leaves the clip alone', async () => {
    const { step, seeks, rates, put } = rig()
    await speak(() => step(null), 0, 400)
    const seen = await speak(step, 10, 1_000)
    expect([seen.at(6), Math.min(...seen.slice(6)), seeks, [...rates]]).toEqual([1, 1, [], [1]])
    expect(new Set(put).size).toBe(put.length)
  })

  it('brings a clip that is a little off there by playing it faster or slower, without a jump, and closes the mouth until then', async () => {
    for (const off of [-12, 12]) {
      const { step, seeks, to, at } = rig()
      to(50 + off)
      step(null)
      const seen = await speak(step, 50, 3_000)
      expect([seen[10], seen.at(-1), seeks], String(off)).toEqual([0, 1, []])
      expect(Math.abs(at() - 125)).toBeLessThan(1)
    }
  })

  it('takes a leap to a place that is far away, also over the end of the clip, and shows the mouth once it is there', async () => {
    const { step, seeks, to } = rig()
    to(150)
    step(null)
    const seen = await speak(step, 195, 2_000)
    expect(seeks).toHaveLength(1)
    expect([seen[8], seen.at(-1)]).toEqual([0, 1])
    const over = rig()
    over.to(199)
    over.step(null)
    await speak(over.step, 3, 1_000)
    expect(over.seeks).toEqual([])
  })
})

describe('the pictures of the mouth', () => {
  it('may stand in for longer than whole ones, and say how far the sound is past them', async () => {
    const clock = { currentTime: 0, state: 'running' }
    const frames = createFaceFrames({ decode: () => Promise.resolve({ close: () => undefined }), now: () => Date.now() })
    for (const job of [1, 2]) frames.open(job, () => undefined)
    frames.add(1, 0, 40, new Uint8Array(1), PATCH)
    frames.add(2, 0, 40, new Uint8Array(1))
    await flush()
    for (const [job, hold] of [[1, 8], [2, 5]] as const) {
      clock.currentTime = 0
      expect(frames.sounds()?.job).not.toBe(job)
      frames.start(job, clock, 10)
      clock.currentTime = 0.1
      expect(frames.sounds()).toEqual({ job, n: 2 })
      const due = frames.due()
      expect(due).toMatchObject({ job, n: 0, base: 40 })
      if (job === 1) expect([due?.mouth?.patch, due?.mouth?.past.toFixed(2)]).toEqual([PATCH, '2.50'])
      else expect(due).not.toHaveProperty('mouth')
      clock.currentTime = (hold + 0.5) / 25
      expect(frames.due()).not.toBeNull()
      clock.currentTime = (hold + 1.5) / 25
      expect(frames.due()).toBeNull()
    }
  })
})

describe('the requests', () => {
  const record = (header: object, body = new Uint8Array(0)): Uint8Array<ArrayBuffer> => {
    const text = new TextEncoder().encode(JSON.stringify(header))
    const bytes = new Uint8Array(8 + text.length + body.length)
    new DataView(bytes.buffer).setUint32(0, text.length, true)
    new DataView(bytes.buffer).setUint32(4, body.length, true)
    bytes.set(text, 8)
    bytes.set(body, 8 + text.length)
    return bytes
  }
  interface Asked { readonly url: string; readonly init: RequestInit | undefined }
  /** A host over a line whose requests, apart from the stream, end as `answer` says. */
  const rig = (light: boolean, answer: (one: Asked) => Promise<Response>): {
    host: FaceHost
    asked: Asked[]
    heard: unknown[]
    send: (...records: Uint8Array<ArrayBuffer>[]) => Promise<void>
  } => {
    const [asked, heard]: [Asked[], unknown[]] = [[], []]
    let to: ReadableStreamDefaultController<Uint8Array> | null = null
    const host = createFaceHost(((url: string, init?: RequestInit) => {
      const one = { url, init }
      asked.push(one)
      if (!url.startsWith('/voice-face/stream')) {
        return new Promise((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')) })
          answer(one).then(resolve, reject)
        })
      }
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (controller) => { to = controller } })))
    }) as typeof fetch)
    const note = (what: string) => (...rest: unknown[]): void => { heard.push([what, ...rest]) }
    host.stream({ onOpen: note('open'), onState: note('state'), onFrame: note('frame'), onDone: note('done'), onHd: note('hd'), onEnd: note('end') } satisfies FaceStreamEvents, ...light ? [true] : [])
    return { host, asked, heard, send: async (...records) => { for (const one of records) to?.enqueue(one); await flush() } }
  }
  const fine = (): Promise<Response> => Promise.resolve(Response.json({ ok: true }))

  it('of the normal feed are what they were', async () => {
    const { host, asked, heard, send } = rig(false, fine)
    await send(record({ type: 'hello', stream: 's' }), record({ type: 'frame', job: 1, n: 0, base: 4, side: 640 }, Uint8Array.of(0xff, 0xd8)))
    expect(heard).toEqual([['open', false], ['frame', 1, 0, 4, Uint8Array.of(0xff, 0xd8), undefined]])
    const wav = tone(100, 0.1)
    await host.speak(3, wav, 7, { mood: 'smile', from: 'neutral' })
    await host.speak(4, wav, undefined)
    await host.speak(5, wav, undefined, undefined, 'eve', 'fewer')
    await host.sounds(5, -0.1)
    await host.sounds(5, null)
    await host.wake()
    await host.cancel()
    expect(asked.map(({ url, init }) => [url, init?.method, init?.headers, init?.credentials, init?.body === wav ? 'the wav' : init?.body])).toEqual([
      ['/voice-face/stream?double=1&triple=1', undefined, undefined, undefined, undefined],
      ['/voice-face/speak?stream=s&job=3&base=7&mood=smile&from=neutral', 'POST', { 'content-type': 'audio/wav' }, undefined, 'the wav'],
      ['/voice-face/speak?stream=s&job=4', 'POST', { 'content-type': 'audio/wav' }, undefined, 'the wav'],
      ['/voice-face/speak?stream=s&job=5&avatar=eve&pictures=fewer', 'POST', { 'content-type': 'audio/wav' }, undefined, 'the wav'],
      ['/voice-face/heard', 'POST', { 'content-type': 'application/json' }, undefined, '{"stream":"s","job":5,"at":-0.1}'],
      ['/voice-face/heard', 'POST', { 'content-type': 'application/json' }, undefined, '{"stream":"s","job":5,"at":null}'],
      ['/voice-face/wake', 'POST', { 'content-type': 'application/json' }, undefined, '{"stream":"s"}'],
      ['/voice-face/cancel', 'POST', { 'content-type': 'application/json' }, undefined, '{"stream":"s"}'],
    ])
  })

  it('of the light one ask for it, and say where a mouth belongs in parts of the width', async () => {
    const { host, asked, heard, send } = rig(true, fine)
    await send(record({ type: 'hello', stream: 's', light: true }), record({ type: 'frame', job: 1, n: 2, base: 4, side: 640, at: [160, 320, 240, 160] }, Uint8Array.of(0x52)))
    expect(heard).toEqual([['open', true], ['frame', 1, 2, 4, Uint8Array.of(0x52), PATCH]])
    await host.heard({ got: 5, at: { job: 1, n: 3 }, jobs: [1], last: 2 })
    expect(asked.slice(-1).map(({ url, init }) => [url, init?.body])).toEqual([['/voice-face/wake', '{"stream":"s","got":5,"at":{"job":1,"n":3},"jobs":[1],"last":2}']])
    expect(asked[0]?.url).toBe('/voice-face/stream?light=1&double=1&triple=1')
  })

  it('send a sound in pieces, two at a time, and no more of it once it is not wanted', async () => {
    const { host, asked, send } = rig(true, fine)
    await send(record({ type: 'hello', stream: 's', light: true }))
    const sound = Uint8Array.from({ length: 13_000 }, (_, at) => at % 256)
    expect(await host.speakSmall(1, sound, 9, () => true)).toBe(true)
    const pieces = asked.slice(1)
    expect(pieces.map(({ url }) => url)).toEqual([0, 1, 2].map(part => `/voice-face/speak?stream=s&job=1&base=9&part=${part}&of=3`))
    expect(pieces.flatMap(({ init }) => [...init?.body as Uint8Array])).toEqual([...sound])
    let wanted = true
    const taken = host.speakSmall(2, sound, undefined, () => wanted)
    expect(asked).toHaveLength(6)
    wanted = false
    expect(await taken).toBe(false)
    expect(await host.speakSmall(3, sound.slice(0, 10), undefined, () => true)).toBe(true)
    expect(asked.slice(4).map(({ url }) => url)).toEqual(['/voice-face/speak?stream=s&job=2&part=0&of=3', '/voice-face/speak?stream=s&job=2&part=1&of=3', '/voice-face/speak?stream=s&job=3'])
  })

  it('take the stream for lost when one of them does not get through, and go the other way from then on', async () => {
    let lost = true
    const { host, asked, heard, send } = rig(true, () => lost ? new Promise(() => undefined) : fine())
    await send(record({ type: 'hello', stream: 's', light: true }))
    const taken = host.speakSmall(1, new Uint8Array(10), undefined, () => true)
    await pass(5_999)
    expect(heard).toEqual([['open', true]])
    await pass(1)
    expect([await taken, heard.at(-1)]).toEqual([false, ['end', false]])
    lost = false
    await host.piece(FACE, 0, 100)
    expect([asked[1]?.init?.credentials, asked[2]?.init?.credentials]).toEqual([undefined, 'omit'])
    expect(asked[2]?.url).toBe(`/voice-face/file?id=${FACE.id}&name=idle&light=${NAME}&from=0&bytes=100`)
  })

  it('say that there is no such file, which leaves the stream alone', async () => {
    const { host, heard, send } = rig(true, () => Promise.resolve(new Response('{}', { status: 404 })))
    await send(record({ type: 'hello', stream: 's', light: true }))
    await expect(host.piece(FACE, 0, 100)).rejects.toThrow(NoSuchFile)
    await host.heard({ got: 0, at: null, jobs: [], last: 0 })
    expect(heard).toEqual([['open', true]])
  })

  it('know a face by the name of its small files only when that is one', () => {
    const { head, lids, hdLids, ...plain } = FACE
    expect([head, lids, hdLids]).toEqual([undefined, undefined, undefined])
    expect(parseFace(plain)?.light).toBe(NAME)
    for (const light of ['', 'x', '../../etc', NAME.toUpperCase(), 5, null]) expect(parseFace({ ...plain, light })).not.toHaveProperty('light')
  })
})

describe('the face in Light mode', () => {
  class Clock { currentTime = 0; state = 'running'; outputLatency = 0 }
  interface Rig {
    readonly face: Face<{ close(): void }>
    /** What the server was asked, in order. */
    readonly asked: string[]
    readonly receipts: FaceReceipt[]
    readonly streams: { readonly events: FaceStreamEvents; readonly light: boolean }[]
    light: boolean
    /** Whether the server knows Light mode. */
    knows: boolean
    status: FaceStatus
    say(state?: Partial<FaceHostState>): void
    mouth(job: number, from: number, to: number): Promise<void>
    /** Have a canvas for the face, as the page does once it has its files. */
    draw(): () => void
  }
  const drawing = (): FaceDrawing => ({ wake: () => undefined, clipAt: inMs => 10 + inMs / 40, moods: () => [], wears: () => 'neutral' })

  const rig = (light = true, face: FaceInfo = FACE): Rig => {
    const [asked, receipts, streams]: [string[], FaceReceipt[], Rig['streams']] = [[], [], []]
    const answer = (): Promise<FaceStatus> => Promise.resolve(self.status)
    const nothing = (): Promise<void> => Promise.resolve()
    const host: FaceHost = {
      status: answer, show: () => { asked.push('show'); return answer() }, select: answer, look: answer, remove: answer, upload: answer, removeMood: answer, memory: () => Promise.resolve({ text: '', version: '' }), keepMemory: nothing, clearMemory: nothing,
      stream(events, isLight = false) {
        asked.push(isLight ? 'light stream' : 'stream')
        const one = { events, light: isLight }
        streams.push(one)
        // As the server does it: first of all it says what it is.
        void Promise.resolve().then(() => { if (streams.includes(one)) events.onOpen(isLight && self.knows) })
        return () => { streams.splice(streams.indexOf(one), 1) }
      },
      speak: (job) => { asked.push(`speak ${job}`); return Promise.resolve(true) },
      speakSmall: (job, sound, base, wanted) => { asked.push(`small ${job} from ${base}${wanted() ? '' : ', not wanted'}`); expect(expandWav(sound)).not.toBeNull(); return Promise.resolve(wanted()) },
      heard: (receipt) => { receipts.push(receipt); return Promise.resolve() },
      piece: () => Promise.reject(new Error('the page asks for that')),
      sounds: (job) => { asked.push(`sounds ${job}`); return Promise.resolve() },
      cancel: () => { asked.push('cancel'); return Promise.resolve() },
      wake: () => { asked.push('wake'); return Promise.resolve() },
      hd: () => { asked.push('hd'); return Promise.resolve() },
    }
    const self: Rig = {
      asked, receipts, streams, light, knows: true,
      status: { shown: true, remembers: false, state: 'off', message: '', selected: face.id, faces: [face], preparing: null, problem: '' },
      face: createFace({
        host, decode: () => Promise.resolve({ close: () => undefined }), now: () => Date.now(),
        setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number, clearTimer: (id) => { clearTimeout(id) },
        visible: () => true, hasSound: () => true, light: () => self.light,
        log: () => undefined,
      }),
      say: (state) => { streams.at(-1)?.events.onState({ shown: true, state: 'ready', message: '', face, ...state }) },
      mouth: async (job, from, to) => {
        for (let n = from; n < to; n += 2) streams.at(-1)?.events.onFrame(job, n, 10 + n, new Uint8Array(1_500), PATCH)
        await flush()
      },
      draw: () => self.face.attach(drawing()),
    }
    return self
  }
  const ready = async (light = true, face: FaceInfo = FACE): Promise<Rig> => {
    const self = rig(light, face)
    self.face.open()
    self.face.stand()
    await flush()
    self.say({ face })
    self.draw()
    return self
  }
  const begin = (piece: FacePiece, clock: Clock): { end: () => void } => {
    const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
    expect(cue.lead?.(clock)).toBe(0)
    cue.onStart(clock)
    return { end: () => { cue.onEnd?.() } }
  }

  it('never holds a sound, asleep, loading or up, and has it drawn small as it arrives', async () => {
    const self = rig()
    self.face.open()
    self.face.stand()
    await flush()
    for (const state of ['loading', 'asleep', 'ready'] as const) {
      self.say({ state })
      if (state === 'ready') self.draw()
      const made = Promise.resolve(tone(200))
      const piece = self.face.follow(made)
      expect(piece.wav, state).toBe(made)
      expect(self.face.view().holding).toBe(false)
      await flush()
      piece.drop()
    }
    expect(self.asked.filter(line => line.startsWith('s'))).toEqual(['small 1 from 12.5'])
  })

  it('has nothing drawn before there is something to lay a mouth over, and then what waits', async () => {
    const self = rig()
    self.face.open()
    await flush()
    self.say()
    self.face.follow(Promise.resolve(tone(200)))
    await flush()
    expect(self.asked).toEqual(['light stream'])
    const leave = self.draw()
    await flush()
    expect(self.asked.slice(1)).toEqual(['small 1 from 12.5'])
    leave()
  })

  it('moves the mouth with the pictures that arrive, and tells the server where it is', async () => {
    const self = await ready()
    const pieces = [0, 1, 2].map(() => self.face.follow(Promise.resolve(tone(200, 2))))
    await flush()
    expect(self.asked.slice(1).map(line => line.split(' ').slice(0, 2).join(' '))).toEqual(['small 1', 'small 2', 'small 3'])
    const clock = new Clock()
    begin(pieces[0] as FacePiece, clock)
    await flush()
    expect(self.receipts).toEqual([{ got: 0, at: { job: 1, n: 0 }, jobs: [1, 2, 3], last: 3 }])
    clock.currentTime = 0.5
    await self.mouth(1, 12, 16)
    // It is decoded as its time comes.
    self.face.due()
    await flush()
    expect(self.face.due()).toMatchObject({ job: 1, n: 12, base: 22, mouth: { patch: PATCH, past: 0.5 } })
    expect(self.receipts.at(-1)).toEqual({ got: 3_000, at: { job: 1, n: 12 }, jobs: [1, 2, 3], last: 3 })
    pieces[1]?.drop()
    await self.mouth(1, 16, 20)
    expect(self.receipts.at(-1)).toMatchObject({ got: 6_000, jobs: [1, 3] })
    // A whole picture has no place there.
    self.streams.at(-1)?.events.onFrame(1, 13, 23, new Uint8Array(70_000))
    await flush()
    expect(self.receipts.at(-1)?.got).toBe(6_000)
    self.face.cancel()
    await flush()
    expect([self.face.due(), self.asked.at(-1)]).toEqual([null, 'cancel'])
  })

  it('has no more sent while a sentence is on its way and there is a second of pictures, and goes on after it', async () => {
    const self = await ready()
    const piece = self.face.follow(Promise.resolve(tone(200, 5)))
    await flush()
    begin(piece, new Clock())
    let made = (_wav: ArrayBuffer): void => undefined
    const next = self.face.follow(new Promise((resolve) => { made = resolve }))
    await self.mouth(1, 0, 20)
    const told = self.receipts.length
    expect(self.receipts.at(-1)?.got).toBe(15_000)
    await self.mouth(1, 20, 40)
    await pass(2_000)
    expect(self.receipts).toHaveLength(told)
    made(tone(200))
    await pass(200)
    expect(self.receipts.at(-1)?.got).toBe(30_000)
    next.drop()
  })

  it('wears no mood, and asks for nothing large', async () => {
    const self = await ready()
    self.face.sharpen(true)
    const piece = self.face.follow(Promise.resolve(tone(200)), { mood: 'smile', before: () => undefined })
    await flush()
    begin(piece, new Clock())
    expect([self.face.mood(), self.asked.filter(line => line === 'hd')]).toEqual(['neutral', []])
  })

  it('has no face for one without small files until they are made, and the voice goes on', async () => {
    const { light, ...bare } = FACE
    expect(light).toBe(NAME)
    const self = await ready(true, bare)
    const piece = self.face.follow(Promise.resolve(tone(200)))
    await flush()
    expect([self.asked, self.face.view().state]).toEqual([['light stream'], 'ready'])
    self.say({ face: FACE })
    await flush()
    expect(self.asked.slice(1)).toEqual(['small 1 from 12.5'])
    piece.drop()
  })

  it('leaves a server that knows nothing of it, says so, and does not go on trying', async () => {
    const self = rig()
    self.knows = false
    self.face.open()
    await flush()
    expect([self.streams, self.face.view().state, self.face.view().message]).toEqual([[], 'failed', 'Restart the app for the face in Light mode.'])
    const made = Promise.resolve(tone(200))
    expect(self.face.follow(made).wav).toBe(made)
    self.face.refresh()
    await pass(60_000)
    expect(self.asked).toEqual(['light stream'])
    // As the user asks for it, after the restart.
    self.knows = true
    await self.face.retry()
    await flush()
    self.say()
    expect([self.face.view().state, self.face.view().message]).toEqual(['ready', ''])
  })

  it('has the normal face at once when it is turned off on such a server', async () => {
    const self = rig()
    self.knows = false
    self.face.open()
    await flush()
    self.light = false
    self.face.refresh()
    await flush()
    self.say()
    expect([self.asked, self.face.view().state]).toEqual([['light stream', 'stream'], 'ready'])
  })

  it.each([true, false])('is turned to %s in the middle of a sentence, which is heard to its end, and the next ones have the other mouth', async (on) => {
    const self = await ready(!on)
    const pieces = [0, 1].map(() => self.face.follow(Promise.resolve(tone(200, 2))))
    await flush()
    const clock = new Clock()
    let over = false
    const cue = (pieces[0] as FacePiece).cue({ onStart: () => undefined, onEnd: () => { over = true } })
    cue.onStart(clock)
    self.light = on
    self.face.refresh()
    await flush()
    expect([self.streams.map(({ light }) => light), self.face.due()]).toEqual([[on], null])
    self.say()
    await flush()
    const sent = self.asked.filter(line => line.startsWith(on ? 'small' : 'speak'))
    expect(sent).toHaveLength(1)
    clock.currentTime = 2
    cue.onEnd?.()
    expect(over).toBe(true)
    // The same as before, refreshed once more, changes nothing.
    self.face.refresh()
    expect(self.asked.filter(line => line.endsWith('stream'))).toHaveLength(2)
  })

  it('lets go at once of a sentence that waited for the normal face when it is turned on', async () => {
    const self = rig(false)
    self.face.open()
    self.face.stand()
    await flush()
    self.say({ state: 'loading' })
    let out = false
    void self.face.follow(Promise.resolve(tone(200))).wav.then(() => { out = true })
    await pass(2_000)
    expect([out, self.face.view().holding]).toEqual([false, true])
    self.light = true
    self.face.refresh()
    await flush()
    expect([out, self.face.view().holding]).toEqual([true, false])
  })

  it('says when no sound is on its way, for what may take the line then', async () => {
    const self = await ready()
    let free = 0
    await self.face.lineFree()
    let made = (_wav: ArrayBuffer): void => undefined
    let failed = (_error: Error): void => undefined
    self.face.follow(new Promise((resolve) => { made = resolve })).wav.catch(() => undefined)
    self.face.sound(new Promise((_, reject) => { failed = reject }), undefined).wav.catch(() => undefined)
    void self.face.lineFree().then(() => { free += 1 })
    made(tone(200))
    await flush()
    expect(free).toBe(0)
    failed(new Error('lost'))
    await flush()
    expect(free).toBe(1)
  })
})
