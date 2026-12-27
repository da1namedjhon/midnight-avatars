// The face from moment to moment, on a clock the test moves: when it blinks, that
// nothing jumps when speech begins or ends, that the mouth is there by the time the
// sound is, that it stops when nobody sees it, that it stands still where less
// movement was asked for, and that a clip which is late is not seen on its way.
import { describe, expect, it } from 'vitest'
import { createFaceFrames } from '../../page/voice-face-frames.ts'
import type { DueFrame } from '../../page/voice-face-frames.ts'
import { createBlinks, poseAt, REST_POSE } from '../../page/voice-face-motion.ts'
import type { FaceMoment } from '../../page/voice-face-paint.ts'
import { startFaceStage } from '../../page/voice-face-stage.ts'
import type { FaceStage } from '../../page/voice-face-stage.ts'

/** A repeatable source of numbers from 0 to 1. */
function numbers(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
}

interface Drawn extends FaceMoment { readonly at: number }

interface Rig {
  readonly stage: FaceStage
  readonly drawn: Drawn[]
  readonly spoken: number[]
  readonly rests: number[]
  /** What is due, set by the test. */
  due: DueFrame<{ close(): void }> | null
  busy: boolean
  /** Whether the clip is being changed, and whether it is not where the speech is yet. */
  changing: boolean
  late: boolean
  still: boolean
  /** Whether the page spares a computer that does not keep up. */
  spares: boolean
  /** Whether the browser hands out animation frames, which it does not in a hidden tab. */
  visible: boolean
  pending(): boolean
  now(): number
  /** Let time pass, with an animation frame every `every` milliseconds. */
  run(ms: number, every?: number): void
}

function rig(options: { still?: boolean } = {}): Rig {
  let now = 50_000
  let waiting: (() => void) | null = null
  const self: Omit<Rig, 'stage'> & { stage?: FaceStage } = {
    drawn: [], spoken: [], rests: [], due: null, busy: false, changing: false, late: false, still: options.still ?? false, visible: true, spares: false,
    pending: () => waiting !== null,
    now: () => now,
    run(ms: number, every = 16): void {
      for (const end = now + ms; now < end;) {
        now += every
        if (!self.visible) continue
        const handler = waiting
        waiting = null
        handler?.()
      }
    },
  }
  self.stage = startFaceStage({
    due: () => self.due,
    busy: () => self.busy,
    changing: () => self.changing,
    late: () => self.late,
    speech: ({ n }) => { self.spoken.push(n) },
    draw: (moment) => { self.drawn.push({ ...moment, at: now }) },
    onRest: (base) => { self.rests.push(base) },
    still: () => self.still,
    spares: () => self.spares,
    now: () => now,
    random: numbers(7),
    requestFrame: (handler) => { waiting = handler; return 1 },
    cancelFrame: () => { waiting = null },
  })
  return self as Rig
}

const frame = (n: number, job = 1): DueFrame<{ close(): void }> => ({ picture: { close: () => undefined }, job, n, base: n + 100 })

/** The largest step between two drawings, per 16 ms. */
function largestStep(drawn: readonly Drawn[]): { shift: number; turn: number } {
  let [shift, turn] = [0, 0]
  drawn.forEach(({ pose, at }, index) => {
    const before = drawn[index - 1]
    if (before === undefined) return
    const share = 16 / (at - before.at)
    shift = Math.max(shift, Math.hypot(pose.x - before.pose.x, pose.y - before.pose.y) * share)
    turn = Math.max(turn, Math.abs(pose.turn - before.pose.turn) * share)
  })
  return { shift, turn }
}

describe('blinking', () => {
  it('comes at irregular times, a few seconds apart, and each blink opens again', () => {
    const blinks = createBlinks(numbers(3))
    const starts: number[] = []
    let open = true
    let longest = 0
    let shutSince = 0
    for (let ms = 0; ms < 600_000; ms += 10) {
      const closed = blinks(ms)
      expect(closed).toBeGreaterThanOrEqual(0)
      expect(closed).toBeLessThanOrEqual(1)
      if (open && closed > 0) { starts.push(ms); shutSince = ms }
      if (!open && closed === 0) longest = Math.max(longest, ms - shutSince)
      open = closed === 0
    }
    const gaps = starts.slice(1).map((start, index) => start - (starts[index] ?? 0))
    // Ten minutes at one blink every four seconds or so.
    expect(starts.length).toBeGreaterThan(100)
    expect(starts.length).toBeLessThan(220)
    expect(Math.max(...gaps)).toBeLessThan(7_500)
    expect(Math.min(...gaps)).toBeGreaterThan(400)
    expect(new Set(gaps).size).toBeGreaterThan(50)
    expect(longest).toBeLessThanOrEqual(320)
  })

  it('goes all the way down, with steps in between', () => {
    const blinks = createBlinks(() => 0)
    const seen = Array.from({ length: 400 }, (_, step) => blinks(step * 10))
    expect(Math.max(...seen)).toBe(1)
    expect(seen.filter(closed => closed > 0.05 && closed < 0.95).length).toBeGreaterThan(10)
  })

  it('does not open its eyes on half a blink after a long time away', () => {
    const blinks = createBlinks(numbers(5))
    blinks(0)
    expect(blinks(3_600_000)).toBe(0)
  })
})

describe('how often it is drawn', () => {
  it('is with every other picture of the screen in silence, with every one while it speaks, and only as often as there are pictures to spare the PC', () => {
    const self = rig()
    const drawnIn = (work: () => void): number => {
      const before = self.drawn.length
      work()
      return self.drawn.length - before
    }
    /** A second of speech, on a screen with a picture every 16 ms. */
    const speak = (): void => {
      for (let n = 0; n < 25; n += 1) {
        self.due = frame(n)
        self.run(40)
      }
      self.due = null
    }
    expect(drawnIn(() => { self.run(960) })).toBe(30)
    expect(drawnIn(speak)).toBeGreaterThan(55)
    self.run(1_000)
    self.spares = true
    const [spoken, drawn] = [self.spoken.length, drawnIn(speak)]
    expect(drawn).toBeLessThan(40)
    // None of the mouth is left out.
    expect(self.spoken.length - spoken).toBe(25)
  })
})

describe('the movement', () => {
  it('is small and slow', () => {
    for (let ms = 0; ms < 120_000; ms += 40) {
      const pose = poseAt(ms)
      expect(Math.abs(pose.x)).toBeLessThan(0.01)
      expect(Math.abs(pose.y)).toBeLessThan(0.006)
      expect(Math.abs(pose.turn)).toBeLessThan(0.02)
    }
  })

  it('does not jump, and goes on, when speech begins and ends', () => {
    const self = rig()
    self.run(5_000)
    const quiet = largestStep(self.drawn)
    const from = self.drawn.length
    for (let n = 0; n < 75; n += 1) {
      self.due = frame(n)
      self.run(40)
    }
    self.due = null
    self.run(2_000)
    const around = self.drawn.slice(from - 5)
    const moving = largestStep(around)
    expect(moving.shift).toBeLessThan(quiet.shift * 2)
    expect(moving.turn).toBeLessThan(quiet.turn * 2)
    // Under speech the head is where it would have been without.
    for (const { pose, at } of around) expect(pose).toEqual(poseAt(at))
    // The mouth is faded in and out, never switched.
    around.forEach(({ speaking }, index) => {
      const before = around[index - 1]
      if (before !== undefined) expect(Math.abs(speaking - before.speaking)).toBeLessThanOrEqual(0.41)
    })
    expect(Math.max(...around.map(moment => moment.speaking))).toBe(1)
    expect(around.at(-1)?.speaking).toBe(0)
  })

  it('has the eyes blink while it speaks, too', () => {
    const self = rig()
    for (let n = 0; n < 400; n += 1) {
      self.due = frame(n)
      self.run(40)
    }
    expect(self.drawn.some(({ closed, speaking }) => closed === 1 && speaking === 1)).toBe(true)
  })
})

describe('speech', () => {
  it('takes each picture once, and is closed within 200 ms of the last', () => {
    const self = rig()
    self.due = frame(0)
    self.run(200)
    self.due = frame(1)
    self.run(40)
    self.due = frame(0, 2)
    self.run(40)
    expect(self.spoken).toEqual([0, 1, 0])
    const from = self.drawn.length
    self.due = null
    self.run(200)
    const closing = self.drawn.slice(from)
    expect(closing.at(-1)?.speaking).toBe(0)
    // Once, with the place in the clip it ended on.
    expect(self.rests).toEqual([100])
  })

  it.each([[0.1, 1], [0, 0]])('with a lead of %f s has the mouth faded in to %f as the sound begins', async (lead, share) => {
    const self = rig()
    const clock = { currentTime: 0, state: 'running' }
    const frames = createFaceFrames<{ close(): void }>({
      decode: () => Promise.resolve({ close: () => undefined }),
      now: () => self.now(),
    })
    frames.open(1, () => undefined)
    for (let n = 0; n < 10; n += 1) frames.add(1, n, n, new Uint8Array([n]))
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
    self.run(500, 10)
    frames.start(1, clock, 1, 0.1, { lead, onMouth: () => undefined })
    // Up to the last drawing before the sound.
    for (let step = 0; step < 9; step += 1) {
      clock.currentTime += 0.01
      self.due = frames.due()
      self.run(10, 10)
    }
    expect(self.drawn.at(-1)?.speaking).toBe(share)
  })

  it('draws at half the rate while nothing is said', () => {
    const self = rig()
    self.run(1_600)
    const quiet = self.drawn.length
    self.due = frame(0)
    self.run(1_600)
    expect(quiet).toBeLessThanOrEqual(51)
    expect(self.drawn.length - quiet).toBeGreaterThanOrEqual(99)
  })
})

describe('the clip under it', () => {
  it('is told where the speech is, also between two of its pictures, and nothing in silence', () => {
    const self = rig()
    self.run(100)
    expect(self.drawn.at(-1)?.base).toBeNull()
    self.due = frame(5)
    self.run(16)
    expect(self.drawn.at(-1)?.base).toBe(105)
    self.run(32)
    expect(self.drawn.at(-1)?.base).toBeCloseTo(105.8)
    self.due = null
    self.run(16)
    expect(self.drawn.at(-1)?.base).toBeNull()
  })

  it('is known by its picture for as long as the last one that was spoken shows', () => {
    const self = rig()
    self.run(100)
    expect(self.drawn.at(-1)?.under).toBeNull()
    self.due = frame(5)
    self.run(200)
    expect(self.drawn.at(-1)?.under).toBe(105)
    const from = self.drawn.length
    self.due = null
    self.run(400)
    const closing = self.drawn.slice(from)
    expect(closing.filter(({ speaking }) => speaking > 0).length).toBeGreaterThan(2)
    for (const { speaking, under } of closing) expect(under).toBe(speaking > 0 ? 105 : null)
  })

  it('is not seen while it is late: the last picture stays, but not for long', () => {
    const self = rig()
    self.due = frame(5)
    self.run(200)
    self.late = true
    self.due = null
    self.run(160)
    expect([self.drawn.at(-1)?.speaking, self.rests.length]).toEqual([1, 0])
    // It is there: now the mouth closes as always.
    self.late = false
    self.run(200)
    expect([self.drawn.at(-1)?.speaking, self.rests]).toEqual([0, [105]])

    self.due = frame(6)
    self.run(200)
    self.late = true
    self.due = null
    self.run(290)
    expect(self.drawn.at(-1)?.speaking).toBe(1)
    self.run(170)
    expect([self.drawn.at(-1)?.speaking, self.rests]).toEqual([0, [105, 106]])
  })

  it('goes straight on into a sentence that begins while the last picture stays', () => {
    const self = rig()
    self.due = frame(5)
    self.run(200)
    self.late = true
    self.due = null
    self.run(100)
    self.due = frame(0, 2)
    self.run(500)
    expect([self.spoken, self.rests, self.drawn.at(-1)?.speaking]).toEqual([[5, 0], [], 1])
    // The next pause is measured anew.
    self.due = null
    self.run(280)
    expect(self.drawn.at(-1)?.speaking).toBe(1)
  })

  it('is drawn as often as speech while it changes', () => {
    const self = rig()
    self.changing = true
    self.run(1_600)
    expect(self.drawn.length).toBeGreaterThanOrEqual(99)
  })
})

describe('on a fast screen', () => {
  it('draws no more often than can be seen, but every new picture at once', () => {
    const self = rig()
    self.run(1_000, 4)
    expect(self.drawn.length).toBeLessThanOrEqual(33)
    const quiet = self.drawn.length
    for (let n = 0; n < 25; n += 1) {
      self.due = frame(n)
      self.run(4, 4)
      expect(self.spoken.at(-1)).toBe(n)
      expect(self.drawn.at(-1)?.at).toBe(self.now())
      self.run(36, 4)
    }
    expect(self.drawn.length - quiet).toBeLessThanOrEqual(80)
  })
})

describe('when it stops', () => {
  it('does nothing in a tab nobody sees, and goes on without a jump of the mouth after', () => {
    const self = rig()
    self.run(500)
    const before = self.drawn.length
    self.visible = false
    self.run(60_000)
    expect(self.drawn.length).toBe(before)
    self.visible = true
    self.due = frame(3)
    self.run(16)
    expect(self.drawn.length).toBe(before + 1)
    expect(self.drawn.at(-1)?.closed).toBe(0)
  })

  it('does nothing any more once it was stopped', () => {
    const self = rig()
    self.run(500)
    const before = self.drawn.length
    self.stage.stop()
    expect(self.pending()).toBe(false)
    self.stage.wake()
    self.run(500)
    expect(self.drawn.length).toBe(before)
    expect(self.pending()).toBe(false)
  })

  it('leaves nothing of the last word on a still face, however fast the display is', () => {
    for (const every of [2, 4, 7, 16]) {
      const r = rig({ still: true })
      r.due = frame(0)
      r.stage.wake()
      r.run(200, every)
      r.due = null
      r.run(400, every)
      expect(r.drawn.at(-1)?.speaking, `every ${every} ms`).toBe(0)
      expect(r.pending()).toBe(false)
    }
  })

  it('stands still where less movement was asked for, and runs only for speech', () => {
    const self = rig({ still: true })
    self.run(30_000)
    expect(self.drawn).toHaveLength(1)
    expect(self.pending()).toBe(false)

    self.busy = true
    self.stage.wake()
    self.run(200)
    self.due = frame(0)
    self.run(400)
    self.due = null
    self.busy = false
    self.run(1_000)
    expect(self.pending()).toBe(false)
    expect(Math.max(...self.drawn.map(moment => moment.speaking))).toBe(1)
    expect(self.drawn.at(-1)?.speaking).toBe(0)
    expect(self.drawn.every(({ pose, closed }) => pose === REST_POSE && closed === 0)).toBe(true)
  })
})
