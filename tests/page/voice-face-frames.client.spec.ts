// The schedule of the talking face: which picture belongs to which moment of the
// sound, how early the mouth may open, what happens to a picture that is late or
// missing, and that a sound which has ended, stalled or lost its output never leaves
// the mouth open. And that there is a mouth on a PC that does not keep up: where not every
// picture is drawn, where they come late, and where the page looks seldom or decodes slowly.
import { describe, expect, it } from 'vitest'
import { createFaceFrames } from '../../page/voice-face-frames.ts'
import type { FaceFrames, FaceTally } from '../../page/voice-face-frames.ts'
import { createRecordReader } from '../../page/voice-face-wire.ts'

class Picture {
  closed = 0
  constructor(readonly n: number) {}
  close(): void { this.closed += 1 }
}

/** An audio context as far as the schedule reads one. */
class Clock {
  currentTime: number
  state = 'running'
  outputLatency = 0
  constructor(at = 0) { this.currentTime = at }
}

const settle = async (): Promise<void> => { for (let turn = 0; turn < 5; turn += 1) await Promise.resolve() }

function rig(): {
  frames: FaceFrames<Picture>
  pictures: Picture[]
  send: (job: number, from: number, to: number) => Promise<void>
  /** Let the page's clock and the sound's go on together. */
  pass: (clock: Clock, ms: number) => void
  wait: (ms: number) => void
  open: () => number
} {
  const pictures: Picture[] = []
  let now = 1_000
  const frames = createFaceFrames<Picture>({
    decode: (jpeg) => {
      const picture = new Picture(jpeg[0] ?? 0)
      pictures.push(picture)
      return Promise.resolve(picture)
    },
    now: () => now,
  })
  return {
    frames, pictures,
    send: async (job, from, to) => {
      for (let n = from; n < to; n += 1) frames.add(job, n, n, new Uint8Array([n]))
      await settle()
    },
    pass: (clock, ms) => {
      now += ms
      clock.currentTime += ms / 1000
    },
    wait: (ms) => { now += ms },
    open: () => pictures.filter(picture => picture.closed === 0).length,
  }
}

describe('the schedule', () => {
  it('shows each picture at its own twenty-fifth of a second, counted from the start of the piece', async () => {
    const { frames, send, pass } = rig()
    const clock = new Clock(7.5)
    frames.open(1, () => undefined)
    await send(1, 0, 25)
    expect(frames.due()).toBeNull()
    frames.start(1, clock, 1)
    const seen: (number | undefined)[] = []
    for (let step = 0; step < 24; step += 1) {
      pass(clock, step === 0 ? 1 : 40)
      seen.push(frames.due()?.n)
      await settle()
    }
    expect(seen).toEqual(Array.from({ length: 24 }, (_, n) => n))
  })

  it('stays with the sound for a whole minute, however uneven the drawing is', async () => {
    const { frames, pass, send } = rig()
    const clock = new Clock(3)
    frames.open(1, () => undefined)
    frames.start(1, clock, 60)
    let worst = 0
    let sent = 0
    let looks = 0
    for (let ms = 0; ms < 59_800;) {
      const step = 7 + (looks * 13) % 31
      looks += 1
      ms += step
      while (sent < 1_500 && sent * 40 < ms + 400) { await send(1, sent, sent + 1); sent += 1 }
      pass(clock, step)
      const n = frames.due()?.n
      await settle()
      if (n !== undefined && ms > 200) worst = Math.max(worst, Math.abs(ms - n * 40))
    }
    // A picture stands for 40 ms, and one more may be missed between two drawings.
    expect(worst).toBeLessThanOrEqual(80)
  })

  it('waits for what the ear hears when the output takes its time', async () => {
    const { frames, send, pass } = rig()
    const clock = new Clock()
    clock.outputLatency = 0.2
    frames.open(1, () => undefined)
    await send(1, 0, 10)
    frames.start(1, clock, 1)
    pass(clock, 100)
    expect(frames.due()).toBeNull()
    pass(clock, 101)
    expect(frames.due()?.n).toBe(0)
  })

  it('drops a late picture, holds the last one for a moment, and then has none', async () => {
    const { frames, send, pass } = rig()
    const clock = new Clock()
    frames.open(1, () => undefined)
    await send(1, 0, 3)
    frames.start(1, clock, 4)
    pass(clock, 81)
    expect(frames.due()?.n).toBe(2)
    pass(clock, 160)
    expect(frames.due()?.n).toBe(2)
    pass(clock, 80)
    expect(frames.due()).toBeNull()
    // Pictures 3 to 6 are over by now; 9 is not.
    await send(1, 3, 10)
    pass(clock, 40)
    expect(frames.due()).toBeNull()
    await settle()
    pass(clock, 1)
    const late = frames.due()?.n
    expect(late).toBeGreaterThanOrEqual(8)
  })

  it('decodes only what is due soon, and closes everything it has shown or let go', async () => {
    const { frames, pictures, send, pass, open } = rig()
    const clock = new Clock()
    frames.open(1, () => undefined)
    await send(1, 0, 200)
    expect(pictures.length).toBeLessThanOrEqual(6)
    frames.start(1, clock, 8)
    let most = 0
    for (let step = 0; step < 150; step += 1) {
      pass(clock, 40)
      frames.due()
      await settle()
      most = Math.max(most, open())
    }
    expect(most).toBeLessThanOrEqual(12)
    frames.clear()
    expect(open()).toBe(0)
    expect(pictures.every(picture => picture.closed === 1)).toBe(true)
  })

  it('says once that a piece can begin, with its first picture or when it is let go', async () => {
    const { frames, send } = rig()
    const told: string[] = []
    frames.open(1, () => { told.push('one') })
    frames.open(2, () => { told.push('two') })
    expect(told).toEqual([])
    await send(1, 0, 3)
    expect(told).toEqual(['one'])
    frames.clear()
    expect(told).toEqual(['one', 'two'])
    expect(frames.busy()).toBe(false)
  })

  it('ignores the pictures of a piece it no longer expects', async () => {
    const { frames, pictures, send } = rig()
    frames.open(1, () => undefined)
    frames.drop(1)
    await send(1, 0, 5)
    await send(9, 0, 5)
    expect(pictures).toHaveLength(0)
    expect(frames.expects(1)).toBe(false)
  })
})

describe('the lead', () => {
  /** Follow a piece from before its sound, in steps of 10 ms, and note what is shown when. */
  async function follow(outputLatency: number, startsIn: number, lead: number | undefined) {
    const { frames, send, pass } = rig()
    const clock = new Clock(7)
    clock.outputLatency = outputLatency
    const mouths: (number | null)[] = []
    frames.open(1, () => undefined)
    await send(1, 0, 25)
    const startsAt = clock.currentTime + startsIn
    frames.start(1, clock, 0.5, startsAt, lead === undefined ? undefined : { lead, onMouth: (heard) => { mouths.push(heard) } })
    const seen: { ms: number; n: number | undefined }[] = []
    for (let step = 0; step < 100; step += 1) {
      // Off the pictures' own edges, where rounding decides.
      pass(clock, step === 0 ? 1 : 10)
      seen.push({ ms: Math.round((clock.currentTime - startsAt - outputLatency) * 1_000), n: frames.due()?.n })
      await settle()
    }
    return { seen, mouths, frames }
  }

  it.each([[0, 0.1], [0.05, 0.05], [0.25, 0]])(
    'shows the first picture 100 ms before the sound is heard and no earlier, with an output latency of %f s',
    async (outputLatency, startsIn) => {
      const { seen, mouths } = await follow(outputLatency, startsIn, 0.1)
      const early = seen.filter(({ n }) => n !== undefined)[0]
      expect(early?.n).toBe(0)
      expect(early?.ms).toBeGreaterThanOrEqual(-100)
      expect(early?.ms).toBeLessThanOrEqual(-90)
      for (const { ms, n } of seen) {
        if (ms < -100) expect(n, `${ms} ms`).toBeUndefined()
        else if (ms < 0) expect(n, `${ms} ms`).toBe(0)
        // From here on the sound counts alone, as without a lead, to its own end.
        else if (ms < 500) expect(n, `${ms} ms`).toBe(Math.floor(ms / 40))
        else expect(n, `${ms} ms`).toBeUndefined()
      }
      // Told once, with the moment itself.
      expect(mouths).toHaveLength(1)
      expect(mouths[0]).toBeCloseTo((early?.ms ?? 0) / 1_000, 2)
    },
  )

  it('is not given to a piece that was started without one', async () => {
    const { seen } = await follow(0.25, 0, undefined)
    expect(seen.find(({ n }) => n !== undefined)?.ms).toBeGreaterThanOrEqual(0)
  })

  it('ends when the sound’s clock stands still under it, and with the piece', async () => {
    const { frames, send, pass, wait } = rig()
    const clock = new Clock()
    const mouths: (number | null)[] = []
    frames.open(1, () => undefined)
    await send(1, 0, 10)
    frames.start(1, clock, 1, 0.1, { lead: 0.1, onMouth: (heard) => { mouths.push(heard) } })
    pass(clock, 10)
    expect(frames.due()?.n).toBe(0)
    wait(201)
    expect(frames.due()).toBeNull()
    pass(clock, 10)
    expect(frames.due()?.n).toBe(0)
    frames.drop(1)
    expect(frames.due()).toBeNull()
    expect(mouths).toHaveLength(1)
  })

  it('knows whether the first picture itself is there', async () => {
    const { frames, send } = rig()
    frames.open(1, () => undefined)
    expect(frames.canOpen(1)).toBe(false)
    await send(1, 1, 3)
    expect(frames.canOpen(1)).toBe(false)
    await send(1, 0, 1)
    expect(frames.canOpen(1)).toBe(true)
    frames.drop(1)
    expect(frames.canOpen(1)).toBe(false)
  })

  it('reports a piece that went by without a picture, and one that was gone before it began', async () => {
    const { frames, pass } = rig()
    const clock = new Clock()
    const mouths: string[] = []
    const watch = (name: string) => ({ lead: 0.1, onMouth: (heard: number | null) => { mouths.push(`${name} ${heard}`) } })
    frames.open(1, () => undefined)
    frames.start(1, clock, 0.5, 0, watch('late'))
    pass(clock, 400)
    expect(frames.due()).toBeNull()
    expect(mouths).toEqual([])
    pass(clock, 101)
    expect(frames.due()).toBeNull()
    expect(mouths).toEqual(['late null'])
    frames.start(2, clock, 0.5, 0, watch('gone'))
    expect(mouths).toEqual(['late null', 'gone null'])
  })
})

describe('pictures of which not every one is drawn', () => {
  /** Every so many of a piece of three seconds arrive, and the page looks every so often: the share of its looks with a picture. */
  const share = async (every: number, lookMs: number, lateMs = 0, decodeMs = 0): Promise<{ shown: number; share: number; tally: FaceTally | undefined }> => {
    let now = 1_000
    let tally: FaceTally | undefined
    const decoding: { readonly at: number; readonly done: () => void }[] = []
    const frames = createFaceFrames<Picture>({
      decode: ([n = 0]) => new Promise((resolve) => { decoding.push({ at: now + decodeMs, done: () => { resolve(new Picture(n)) } }) }),
      now: () => now, onOver: (its) => { tally = its },
    })
    const clock = new Clock()
    const numbers = Array.from({ length: Math.ceil(75 / every) }, (_, at) => at * every)
    frames.open(1, () => undefined)
    frames.start(1, clock, 3)
    const seen = new Set<number>()
    let [looks, found] = [0, 0]
    for (let at = 0; at < 3_000; at += 1) {
      now += 1
      clock.currentTime += 0.001
      // They come half a second ahead, or so much later than that.
      for (; numbers[0] !== undefined && numbers[0] * 40 <= at + 500 - lateMs; numbers.shift()) frames.add(1, numbers[0], numbers[0], Uint8Array.of(numbers[0]))
      for (const one of decoding.splice(0)) {
        if (one.at <= now) one.done()
        else decoding.push(one)
      }
      await Promise.resolve()
      if (at % lookMs !== 0) continue
      const due = frames.due()
      looks += 1
      if (due !== null) {
        found += 1
        seen.add(due.n)
      }
    }
    frames.drop(1)
    return { shown: seen.size, share: found / looks, tally }
  }

  it.each([2, 3, 4])('leave no hole where one of %i is, and each of them is seen', async (every) => {
    const { shown, share: seen, tally } = await share(every, 16)
    expect(shown).toBeGreaterThanOrEqual(Math.ceil(75 / every) - 1)
    expect(seen).toBeGreaterThan(0.98)
    expect(tally).toMatchObject({ job: 1, came: Math.ceil(75 / every), shown, late: Math.ceil(75 / every) - shown })
  })

  it.each([2, 3, 4])('are shown as well when each comes a little after its moment, one of %i', async (every) => {
    // 100 ms after it was due.
    expect((await share(every, 16, 600)).share).toBeGreaterThan(0.9)
  })

  it('are seen too on a page that looks four times a second, or takes long to decode them', async () => {
    expect((await share(2, 250)).share).toBeGreaterThan(0.8)
    expect((await share(1, 250)).share).toBeGreaterThan(0.8)
    expect((await share(1, 16, 0, 200)).share).toBeGreaterThan(0.8)
    expect((await share(3, 120, 0, 150)).share).toBeGreaterThan(0.8)
  })
})

describe('an end nobody announced', () => {
  it('is over once the piece has been heard to its end', async () => {
    const { frames, send, pass } = rig()
    const clock = new Clock()
    frames.open(1, () => undefined)
    await send(1, 0, 25)
    frames.start(1, clock, 0.5)
    pass(clock, 200)
    expect(frames.due()).not.toBeNull()
    pass(clock, 301)
    expect(frames.due()).toBeNull()
    expect(frames.busy()).toBe(false)
  })

  it('closes the mouth within 200 ms when the sound stands still, and goes on when it does', async () => {
    const { frames, send, pass, wait } = rig()
    const clock = new Clock()
    frames.open(1, () => undefined)
    await send(1, 0, 25)
    frames.start(1, clock, 2)
    pass(clock, 40)
    expect(frames.due()).not.toBeNull()
    wait(150)
    expect(frames.due()).not.toBeNull()
    wait(51)
    expect(frames.due()).toBeNull()
    pass(clock, 40)
    expect(frames.due()).not.toBeNull()
  })

  it('ends a piece whose context was closed under it', async () => {
    const { frames, send, pass, open } = rig()
    const clock = new Clock()
    frames.open(1, () => undefined)
    await send(1, 0, 25)
    frames.start(1, clock, 2)
    pass(clock, 80)
    expect(frames.due()).not.toBeNull()
    clock.state = 'closed'
    expect(frames.due()).toBeNull()
    expect(frames.busy()).toBe(false)
    // Those still being decoded are closed when that is done.
    await settle()
    expect(open()).toBe(0)
  })

  it('counts each piece on its own context, whatever time that one starts from', async () => {
    const { frames, send, pass } = rig()
    const before = new Clock(500)
    frames.open(1, () => undefined)
    frames.open(2, () => undefined)
    await send(1, 0, 10)
    await send(2, 0, 10)
    frames.start(1, before, 1)
    pass(before, 41)
    expect(frames.due()).toMatchObject({ job: 1, n: 1 })
    frames.drop(1)
    before.state = 'closed'
    // The replacement begins at zero.
    const after = new Clock(0)
    frames.start(2, after, 1)
    expect(frames.due()).toMatchObject({ job: 2, n: 0 })
    pass(after, 81)
    expect(frames.due()).toMatchObject({ job: 2, n: 2 })
  })
})

describe('the records of the stream', () => {
  const record = (header: object, body: number[] = []): Uint8Array => {
    const text = new TextEncoder().encode(JSON.stringify(header))
    const bytes = new Uint8Array(8 + text.length + body.length)
    const view = new DataView(bytes.buffer)
    view.setUint32(0, text.length, true)
    view.setUint32(4, body.length, true)
    bytes.set(text, 8)
    bytes.set(body, 8 + text.length)
    return bytes
  }

  it('come out whole, however the network cuts them', () => {
    const all = [record({ type: 'hello', stream: 'é' }), record({ type: 'frame', n: 0 }, [1, 2, 3]), record({ type: 'frame', n: 1 }, [])]
    const bytes = new Uint8Array(all.reduce((sum, one) => sum + one.length, 0))
    let at = 0
    for (const one of all) { bytes.set(one, at); at += one.length }
    for (let size = 1; size <= bytes.length; size += 1) {
      const reader = createRecordReader()
      const found = []
      for (let from = 0; from < bytes.length; from += size) found.push(...reader.push(bytes.slice(from, from + size)))
      expect(found.map(({ header, body }) => [header['type'], [...body]])).toEqual([['hello', []], ['frame', [1, 2, 3]], ['frame', []]])
    }
  })

  it('refuse a stream that is something else', () => {
    expect(() => createRecordReader().push(new TextEncoder().encode('<!doctype html><html>'))).toThrow('not readable')
  })
})
