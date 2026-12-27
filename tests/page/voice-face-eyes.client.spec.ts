// The live eyes: that they look at the user most of the time while they listen and less
// while they speak, jump and do not wander, blink at irregular times but never near a blink
// of the clip, leave everything to the clip that the face cannot do, and look one way and wink
// slowly when one of them is almost hidden. And the file with what the server knows of a face, read for
// every place of its clip.
import { describe, expect, it } from 'vitest'
import { APART_MS, CLIP_EYES, createLiveEyes, WINK_APART_MS } from '../../page/voice-face-eyes.ts'
import type { EyesAble, EyesMoment, EyesNow, FaceDoing, LiveEyes } from '../../page/voice-face-eyes.ts'
import type { FaceMood } from '../../page/voice-face-host.ts'
import { parseLife } from '../../page/voice-face-life.ts'
import { createLiveFace } from '../../page/voice-face-live.ts'
import type { LiveMoment } from '../../page/voice-face-live.ts'

/** A repeatable source of numbers from 0 to 1. */
function numbers(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
}
const ABLE: EyesAble = { look: ['left', 'right'], blink: true, wink: 'right', slowWink: false, baked: 0 }
const OPEN: EyesMoment = { doing: 'rest', shutSince: Infinity, shutIn: Infinity, own: false }
const STEP = 20

interface Seen extends EyesNow { readonly at: number }
function run(eyes: LiveEyes, from: number, ms: number, moment: (at: number) => EyesMoment = () => OPEN): Seen[] {
  const seen: Seen[] = []
  for (let at = from; at < from + ms; at += STEP) seen.push({ ...eyes.at(at, moment(at)), at })
  return seen
}
const doing = (what: FaceDoing) => (): EyesMoment => ({ ...OPEN, doing: what })
/** How far eyes that stay on something may shift from it. */
const SHIFTED = 0.1
/** The share of the time that it looks at the user. */
const there = (seen: readonly Seen[]): number =>
  seen.filter(({ x, y }) => Math.abs(x) <= SHIFTED && Math.abs(y) <= SHIFTED).length / seen.length
interface Blink { readonly at: number; readonly ms: number; readonly most: number }
/** Every time the eyes were closed further than the clip has them. */
function blinks(seen: readonly Seen[], side: 'left' | 'right' = 'left'): Blink[] {
  const found: Blink[] = []
  let [at, most] = [0, 0]
  for (const now of seen) {
    if (now[side] > 0) {
      if (most === 0) ({ at } = now)
      most = Math.max(most, now[side])
    } else if (most > 0) {
      found.push({ at, most, ms: now.at - at })
      most = 0
    }
  }
  return found
}

describe('where the eyes look', () => {
  it('is at the user about 70 % of the time while it listens and 40 % while it speaks', () => {
    const [rest, speaking, thinking] = (['rest', 'speaking', 'thinking'] as const)
      .map(what => there(run(createLiveEyes(numbers(3), ABLE), 0, 1_200_000, doing(what))))
    expect(rest).toBeGreaterThan(0.62)
    expect(rest).toBeLessThan(0.78)
    expect(speaking).toBeGreaterThan(0.33)
    expect(speaking).toBeLessThan(0.5)
    expect(thinking).toBeLessThan(0.4)
  })

  it('jumps there within two pictures of the clip, and not far', () => {
    const seen = run(createLiveEyes(numbers(5), ABLE), 0, 300_000, doing('speaking'))
    const moving = seen.map((now, index) => {
      const before = seen[index - 1]
      return before !== undefined && (before.x !== now.x || before.y !== now.y)
    })
    let longest = 0
    let length = 0
    for (const one of moving) { length = one ? length + 1 : 0; longest = Math.max(longest, length) }
    expect(longest * STEP).toBeLessThanOrEqual(80)
    expect(Math.max(...seen.map(({ x }) => Math.abs(x)))).toBeLessThanOrEqual(1)
    expect(Math.max(...seen.map(({ y }) => Math.abs(y)))).toBeLessThanOrEqual(1)
    // To both sides, and never only up or down.
    expect(seen.some(({ x }) => x > 0.4) && seen.some(({ x }) => x < -0.4)).toBe(true)
  })

  it('is away as thinking and an answer begin, and back at the end of it', () => {
    const eyes = createLiveEyes(numbers(7), ABLE)
    run(eyes, 0, 3_000)
    expect(there(run(eyes, 3_060, 400, doing('thinking')).slice(5))).toBe(0)
    run(eyes, 3_460, 2_000, doing('thinking'))
    expect(there(run(eyes, 5_460, 400, doing('speaking')).slice(5))).toBe(0)
    run(eyes, 5_860, 5_000, doing('speaking'))
    expect(there(run(eyes, 10_860, 2_400).slice(5))).toBe(1)
  })

  it('is left to the clip in a mood with eyes of its own, while it blinks, and to a face whose irises cannot be moved', () => {
    const kept = run(createLiveEyes(numbers(9), ABLE), 0, 60_000, () => ({ ...OPEN, doing: 'thinking', own: true }))
    expect(kept.every(({ x, y }) => x === 0 && y === 0)).toBe(true)
    const shut = run(createLiveEyes(numbers(9), ABLE), 0, 60_000, () => ({ ...OPEN, doing: 'speaking', shutSince: 0, shutIn: 0 }))
    expect(shut.every(({ x, y }) => x === 0 && y === 0)).toBe(true)
    expect(there(run(createLiveEyes(numbers(9), { ...ABLE, look: [] }), 0, 60_000, doing('speaking')))).toBe(1)
    expect(run(createLiveEyes(numbers(9), { ...ABLE, look: ['right'] }), 0, 60_000, doing('speaking')).every(({ x }) => x >= 0)).toBe(true)
  })
})

describe('eyes that stay on somebody', () => {
  it('shift by a tenth of a glance at most, every one to three seconds, and not in a mood with eyes of its own', () => {
    const seen = run(createLiveEyes(numbers(25), ABLE), 0, 600_000).filter(({ x, y }) => Math.abs(x) <= SHIFTED && Math.abs(y) <= SHIFTED)
    const stays: number[] = []
    let since = 0
    for (const [index, now] of seen.entries()) {
      const before = seen[index - 1]
      if (before === undefined || (before.x === now.x && before.y === now.y)) continue
      // One that lasted from shift to shift, without a glance in between.
      if (before.at === now.at - STEP) stays.push(now.at - since)
      since = now.at
    }
    expect(stays.length).toBeGreaterThan(50)
    expect(Math.max(...stays)).toBeLessThanOrEqual(3_000 + STEP)
    expect(new Set(seen.map(({ x }) => x)).size).toBeGreaterThan(50)
    expect(Math.max(...seen.map(({ x }) => Math.abs(x)))).toBeGreaterThan(0.08)
  })

  it('go against the head that turns, as far as the face allows, and to no side it cannot look to', () => {
    const against = (x: number, y: number) => (): EyesMoment => ({ ...OPEN, against: { x, y } })
    const mean = (seen: readonly Seen[], of: 'x' | 'y'): number => seen.reduce((sum, now) => sum + now[of], 0) / seen.length
    const [plain, turned] = [() => OPEN, against(-0.4, 0.3)].map(moment => run(createLiveEyes(numbers(27), ABLE), 0, 3_000, moment))
    expect(mean(turned ?? [], 'x') - mean(plain ?? [], 'x')).toBeCloseTo(-0.4, 5)
    expect(mean(turned ?? [], 'y') - mean(plain ?? [], 'y')).toBeCloseTo(0.3, 5)
    const far = run(createLiveEyes(numbers(27), ABLE), 0, 60_000, against(-3, 3))
    expect(far.every(({ x, y }) => x === -1 && y === 1)).toBe(true)
    const oneSided = run(createLiveEyes(numbers(27), { ...ABLE, look: ['right'] }), 0, 60_000, against(-0.4, 0))
    expect(oneSided.every(({ x }) => x >= 0)).toBe(true)
  })

  it('take the upper lids down with them, never up, and not on a face whose lids cannot be drawn', () => {
    const seen = run(createLiveEyes(numbers(29), ABLE), 0, 120_000, doing('speaking'))
    expect(seen.every(({ y, lids }) => y > 0 ? lids > 0 && lids <= 0.15 : lids === 0)).toBe(true)
    expect(seen.some(({ lids }) => lids > 0.1)).toBe(true)
    // That is no blink.
    expect(blinks(seen).every(({ most }) => most === 1)).toBe(true)
    expect(run(createLiveEyes(numbers(29), { ...ABLE, blink: false }), 0, 120_000, doing('speaking')).every(({ lids }) => lids === 0)).toBe(true)
  })
})

describe('eyes that listen', () => {
  const hearing = (): EyesMoment => ({ ...OPEN, listens: 'user' })

  it('stay on the user longer, and blink less, while they speak', () => {
    const [rest, listening] = [() => OPEN, hearing].map(moment => run(createLiveEyes(numbers(33), ABLE), 0, 1_200_000, moment))
    expect(there(listening ?? [])).toBeGreaterThan(0.88)
    expect(blinks(listening ?? []).length / 20).toBeGreaterThan(8)
    expect(blinks(listening ?? []).length / 20).toBeLessThan(12)
    expect(blinks(rest ?? []).length).toBeGreaterThan(1.25 * blinks(listening ?? []).length)
  })

  it('come back to the user who begins to speak, and blink once as they have finished', () => {
    let long = 0
    for (let seed = 1; seed <= 40; seed += 1) {
      const eyes = createLiveEyes(numbers(seed), ABLE)
      run(eyes, 0, 4_000)
      const begins = run(eyes, 4_000, 3_000, hearing)
      expect(there(begins.slice(4))).toBe(1)
      expect(blinks(begins).every(({ at }) => at < 4_100 || at >= 5_500)).toBe(true)
      const quiet = blinks(begins).every(({ at, ms }) => at + ms < 5_500) && begins.at(-1)?.left === 0
      const after = blinks(run(eyes, 7_000, 700, at => ({ ...OPEN, doing: at < 7_200 ? 'rest' : 'thinking' })))
      if (quiet) expect(after.filter(({ at }) => at <= 7_040), `seed ${seed}`).toHaveLength(1)
      // It is the only one, also when the voice goes on to think right after that.
      expect(after.filter(({ ms }) => ms > 320).length).toBeLessThanOrEqual(1)
      long += after.filter(({ ms }) => ms > 320).length
    }
    expect(long).toBeGreaterThan(4)
    expect(long).toBeLessThan(28)
  })

  it('look over to the other avatar for as long as they are told to, and then at the user', () => {
    for (const side of ['left', 'right'] as const) {
      const eyes = createLiveEyes(numbers(35), ABLE)
      run(eyes, 0, 500)
      const over = run(eyes, 500, 1_200, () => ({ ...OPEN, listens: 'other', aside: side })).slice(4)
      expect(over.every(({ x }) => side === 'left' ? x < -0.45 : x > 0.45)).toBe(true)
      expect(there(run(eyes, 1_700, 2_400, () => ({ ...OPEN, listens: 'other', aside: null })).slice(4))).toBe(1)
    }
    // Not where the face cannot look to that side, and not to the other one instead.
    const oneSided = createLiveEyes(numbers(35), { ...ABLE, look: ['right'] })
    expect(run(oneSided, 0, 900, () => ({ ...OPEN, listens: 'other', aside: 'left' })).every(({ x }) => x >= 0 && x <= SHIFTED)).toBe(true)
  })
})

describe('blinks of its own', () => {
  it('come 12 to 18 times a minute where the clip has none, at irregular times, some of them double', () => {
    const found = blinks(run(createLiveEyes(numbers(11), ABLE), 0, 1_200_000))
    expect(found.length / 20).toBeGreaterThan(12)
    expect(found.length / 20).toBeLessThan(18)
    const gaps = found.slice(1).map(({ at }, index) => at - (found[index]?.at ?? 0) - (found[index]?.ms ?? 0))
    const doubles = gaps.filter(gap => gap < 300)
    expect(doubles.length / found.length).toBeGreaterThan(0.05)
    expect(doubles.length / found.length).toBeLessThan(0.25)
    // No beat: they are as far apart from their mean as chance has it.
    const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length
    expect(Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - mean) ** 2, 0) / gaps.length)).toBeGreaterThan(0.5 * mean)
    expect(Math.max(...found.map(({ ms }) => ms))).toBeLessThanOrEqual(320)
    expect(Math.min(...found.map(({ most }) => most))).toBe(1)
  })

  it('stay away from those of the clip, and are few where that has many', () => {
    // Shut for 200 ms every 2.6 s.
    const clip = (at: number): EyesMoment => {
      const since = at % 2_600
      return { ...OPEN, shutSince: Math.max(0, since - 200), shutIn: since < 200 ? 0 : 2_600 - since }
    }
    const found = blinks(run(createLiveEyes(numbers(13), { ...ABLE, baked: 23 }), 0, 1_200_000, clip))
    expect(found.length / 20).toBeGreaterThan(1)
    expect(found.length / 20).toBeLessThan(5)
    for (const { at, ms } of found) {
      expect(at % 2_600 - 200).toBeGreaterThanOrEqual(APART_MS - STEP)
      expect(2_600 - (at + ms) % 2_600).toBeGreaterThanOrEqual(APART_MS - STEP)
    }
  })

  it('are now and then a long one as the user has finished', () => {
    const longest = Array.from({ length: 60 }, (_, seed) => {
      const eyes = createLiveEyes(numbers(seed + 1), ABLE)
      run(eyes, 0, 1_000)
      return Math.max(0, ...blinks(run(eyes, 1_000, 900, doing('thinking'))).map(({ ms }) => ms))
    }).filter(ms => ms > 450)
    expect(longest.length).toBeGreaterThan(10)
    expect(longest.length).toBeLessThan(35)
    expect(Math.max(...longest)).toBeLessThanOrEqual(580)
  })

  it('do not begin halfway through after a tab was away', () => {
    const eyes = createLiveEyes(numbers(15), ABLE)
    run(eyes, 0, 5_000)
    expect(eyes.at(3_600_000, OPEN)).toMatchObject({ left: 0, right: 0 })
  })

  it('are left out where the lids cannot be drawn', () => {
    expect(blinks(run(createLiveEyes(numbers(17), { ...ABLE, blink: false }), 0, 120_000))).toEqual([])
  })
})

describe('a wink', () => {
  it('shuts one eye once for about a third of a second', () => {
    const eyes = createLiveEyes(() => 0.9, ABLE)
    run(eyes, 0, 200)
    eyes.wink()
    const seen = run(eyes, 200, 1_000)
    expect(blinks(seen, 'left')).toEqual([])
    const [wink, ...others] = blinks(seen, 'right')
    expect(others).toEqual([])
    expect(wink?.most).toBe(1)
    expect(wink?.ms).toBeGreaterThanOrEqual(300)
    expect(wink?.ms).toBeLessThanOrEqual(380)
  })

  it('is held longer where the other eye is hardly seen, and has as much room before a blink of the clip', () => {
    const slow = { ...ABLE, slowWink: true }
    const eyes = createLiveEyes(() => 0.9, slow)
    run(eyes, 0, 200)
    eyes.wink()
    const seen = run(eyes, 200, 1_000)
    expect(blinks(seen, 'left')).toEqual([])
    const [wink] = blinks(seen, 'right')
    expect(wink?.ms).toBeGreaterThanOrEqual(500)
    expect(wink?.ms).toBeLessThanOrEqual(580)
    expect(seen.filter(({ right }) => right === 1).length * STEP).toBeGreaterThanOrEqual(220)
    // Room for one that is over sooner is not enough for this one.
    for (const [able, winks] of [[ABLE, 1], [slow, 0]] as const) {
      const before = createLiveEyes(() => 0.9, able)
      run(before, 0, 200)
      before.wink()
      const soon = run(before, 200, 700, at => ({ ...OPEN, shutIn: 1_000 - at }))
      expect(blinks(soon, 'right')).toHaveLength(winks)
    }
  })

  it('and a long blink are left out when they were asked for while nothing was drawn', () => {
    const eyes = createLiveEyes(() => 0.9, ABLE)
    run(eyes, 0, 200)
    eyes.wink()
    // The tab was away for an hour.
    expect(blinks(run(eyes, 3_600_000, 1_000), 'right')).toEqual([])
    eyes.wink()
    expect(blinks(run(eyes, 3_601_000, 1_000), 'right')).toHaveLength(1)
    // With a chance of 0 the first blink is due at 1.7 s, and the long one that says the user was heard waits for its end.
    const heard = createLiveEyes(() => 0, ABLE)
    run(heard, 0, 1_740)
    expect(heard.at(1_740, { ...OPEN, doing: 'thinking' }).left).toBeGreaterThan(0)
    expect(blinks(run(heard, 3_600_000, 1_000, doing('thinking')))).toEqual([])
  })

  it('waits for the end of a blink of the clip, and is nothing for a face that cannot', () => {
    const eyes = createLiveEyes(() => 0.9, ABLE)
    run(eyes, 0, 200)
    eyes.wink()
    const clip = (at: number): EyesMoment => at < 600 ? { ...OPEN, shutSince: 0, shutIn: 0 } : { ...OPEN, shutSince: at - 600 }
    const found = blinks(run(eyes, 200, 1_500, clip), 'right')
    expect(found).toHaveLength(1)
    // So long after it that the two are not taken for one, and no longer.
    expect(found[0]?.at).toBeGreaterThanOrEqual(600 + WINK_APART_MS)
    expect(found[0]?.at).toBeLessThanOrEqual(600 + WINK_APART_MS + 2 * STEP)
    const without = createLiveEyes(() => 0.9, { ...ABLE, wink: null })
    run(without, 0, 200)
    without.wink()
    expect(run(without, 200, 1_000).every(({ left, right }) => left === 0 && right === 0)).toBe(true)
  })
})

describe('the time of a wink', () => {
  /** How long a wink takes, and one drawing more. */
  const WINK_MS = 350

  it('is not shortly before a blink of the clip either, but after that', () => {
    const room = 200 + WINK_MS + WINK_APART_MS
    // Where there is not quite enough before it: once it is over, and as long again after that.
    for (const [shutAt, from] of [[room + 40, 200], [room - 40, room - 40 + 200 + WINK_APART_MS]] as const) {
      const eyes = createLiveEyes(() => 0.9, ABLE)
      run(eyes, 0, 200)
      eyes.wink()
      const clip = (at: number): EyesMoment => at < shutAt
        ? { ...OPEN, shutIn: shutAt - at }
        : { ...OPEN, shutIn: at < shutAt + 200 ? 0 : Infinity, shutSince: Math.max(0, at - shutAt - 200) }
      const [wink, ...others] = blinks(run(eyes, 200, 2_500, clip), 'right')
      expect(others).toEqual([])
      expect(Math.abs((wink?.at ?? 0) - from), `shut at ${shutAt}`).toBeLessThanOrEqual(2 * STEP)
    }
  })

  it('is as long after a blink of its own', () => {
    // With a chance of 0 that one begins at 1.7 s.
    const eyes = createLiveEyes(() => 0, { ...ABLE, look: [] })
    const before = run(eyes, 0, 1_800)
    expect(before.at(-1)?.left).toBeGreaterThan(0)
    eyes.wink()
    const seen = [...before, ...run(eyes, 1_800, 1_000)]
    const [blink] = blinks(seen, 'left')
    const wink = blinks(seen, 'right').at(-1)
    const ended = (blink?.at ?? 0) + (blink?.ms ?? 0)
    expect((wink?.at ?? 0) - ended).toBeGreaterThanOrEqual(WINK_APART_MS - STEP)
    expect((wink?.at ?? 0) - ended).toBeLessThanOrEqual(WINK_APART_MS + 2 * STEP)
  })

  it('has passed when what it goes with is over before it could begin, and one that has begun is not cut off', () => {
    const clip = (at: number): EyesMoment => at < 600 ? { ...OPEN, shutSince: 0, shutIn: 0 } : { ...OPEN, shutSince: at - 600 }
    for (const [over, winks] of [[900, 0], [1_100, 1]] as const) {
      const eyes = createLiveEyes(() => 0.9, ABLE)
      run(eyes, 0, 200)
      let now = 200
      eyes.wink(() => now < over)
      const seen: Seen[] = []
      for (; now < 2_000; now += STEP) seen.push({ ...eyes.at(now, clip(now)), at: now })
      const found = blinks(seen, 'right')
      expect(found).toHaveLength(winks)
      for (const { ms } of found) expect(ms).toBeGreaterThanOrEqual(300)
    }
  })
})

/** What the server says of a face with four pictures, the third of them with its eyes shut. */
function known(patch: object = {}): Record<string, unknown> {
  const eye = (at: number): number[] => Array.from({ length: 18 }, (_, index) => at * 1_000 + index)
  return {
    format: 1, frames: 4, clip: 1, reach: 4_000, neck: [5_000, 7_000],
    stands: [0, 1, 2, 3].flatMap(at => [10_000 + at, at, 10 * at, -10 * at]), shut: [0, 0, 1, 0],
    eyes: { rows: [0, 1, 2, 3].flatMap(at => [...eye(at), ...eye(at + 4)]), gaze: [500, 1_000, 400], blink: true, wink: 'left' },
    ...patch,
  }
}

describe('what the server knows of a face', () => {
  it('is read for every place of a clip that plays forwards and backwards', () => {
    const life = parseLife(known(), 4)
    expect(life?.reach).toBe(0.4)
    expect(life?.neck).toEqual({ x: 0.5, y: 0.7 })
    expect([0, 3, 4, 7, 8, -1].map(n => life?.head(n).x)).toEqual([0, 0.003, 0.003, 0, 0, 0])
    expect(life?.eyes?.gaze).toEqual({ left: 0.05, right: 0.1, y: 0.04 })
    expect(life?.eyes?.at(6).map(({ x, lid }) => [x, lid])).toEqual([[0.1, 0.1017], [0.5, 0.5017]])
    // Shut in pictures 2 and 5 of 8.
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(n => life?.shut(n))).toEqual([
      { since: 3, in: 2 }, { since: 4, in: 1 }, { since: 0, in: 0 }, { since: 1, in: 2 },
      { since: 2, in: 1 }, { since: 0, in: 0 }, { since: 1, in: 4 }, { since: 2, in: 3 },
    ])
    expect(life?.baked).toBeCloseTo(2 * 60 / (8 / 25))
  })

  it('is nothing when it is of another version, of another clip, or not whole', () => {
    const wrong = [{ format: 2 }, { frames: 5 }, { stands: [1, 2] }, { shut: ['x'] }, { neck: undefined }]
    for (const other of [null, 'life', ...wrong.map(known)]) {
      expect(parseLife(other, 4)).toBeNull()
    }
  })

  it('can do without the eyes, which then stay as the clip has them', () => {
    for (const eyes of [null, { rows: [1, 2, 3] }]) {
      const life = parseLife(known({ eyes }), 4)
      expect(life?.eyes).toBeNull()
      if (life === null) return
      const face = createLiveFace(life, numbers(3))
      face.wink()
      for (let ms = 0; ms < 20_000; ms += 30) expect(face.at(ms, { n: 0, doing: 'speaking', loud: 0.5, own: null }).eyes).toBe(CLIP_EYES)
    }
  })

  it('names the eye that is almost hidden, which never winks, whatever the file says', () => {
    const of = (more: object): ReturnType<typeof parseLife> => parseLife(known({ eyes: { ...known()['eyes'] as object, ...more } }), 4)
    expect(of({ hidden: 'right', gaze: [0, 900, 0] })?.eyes)
      .toMatchObject({ hidden: 'right', blink: true, wink: 'left', gaze: { left: 0, right: 0.09, y: 0 } })
    expect(of({ hidden: 'left', blink: false })?.eyes).toMatchObject({ hidden: 'left', blink: false, wink: null })
    // A file from when such a face could only blink.
    expect(of({ hidden: 'right', gaze: [0, 0, 0], wink: null })?.eyes)
      .toMatchObject({ hidden: 'right', blink: true, wink: null, gaze: { left: 0, right: 0, y: 0 } })
    // A file from before there was such a thing, and one that is wrong.
    for (const more of [{}, { hidden: null }, { hidden: 'up' }, { hidden: 1 }, { hidden: ['left'] }]) {
      expect(of(more)?.eyes).toMatchObject({ hidden: null, wink: 'left', gaze: { left: 0.05, right: 0.1, y: 0.04 } })
    }
  })

  it('leaves room for some of the page in a clip as they are made now, with one blink in five seconds', () => {
    const FRAMES = 132
    const life = parseLife(known({
      frames: FRAMES, stands: Array.from({ length: FRAMES }, () => [10_000, 0, 0, 0]).flat(),
      shut: Array.from({ length: FRAMES }, (_, n) => n >= 50 && n < 58 ? 100 : 0), eyes: null,
    }), FRAMES)
    if (life === null) throw new Error('it was not read')
    expect(life.baked).toBeCloseTo(11.4, 1)
    const eyes = createLiveEyes(numbers(19), { ...ABLE, baked: life.baked })
    const found = blinks(run(eyes, 0, 1_200_000, (at) => {
      const { since, in: soon } = life.shut(Math.floor(at / 40))
      return { ...OPEN, shutSince: since * 40, shutIn: soon * 40 }
    }))
    expect(found.length / 20 + life.baked).toBeGreaterThan(13)
    expect(found.length / 20 + life.baked).toBeLessThan(16)
  })

  it('has no blink of a clip that has none', () => {
    const life = parseLife(known({ shut: [0, 0, 0, 0] }), 4)
    expect(life?.shut(3)).toEqual({ since: Infinity, in: Infinity })
    expect(life?.baked).toBe(0)
  })
})

describe('a live face', () => {
  const lifeOf = (more: object = {}): NonNullable<ReturnType<typeof parseLife>> => {
    const life = parseLife(known({ shut: [0, 0, 0, 0], ...more }), 4)
    if (life === null) throw new Error('it was not read')
    return life
  }
  const REST = { n: 0, doing: 'rest', loud: null, own: null } as const

  it('goes along with the voice by what comes with its pictures, and its eyes stay on the user meanwhile', () => {
    const [plain, told] = [null, { pose: { yaw: 5, pitch: 0, roll: 0 } }].map((says) => {
      const face = createLiveFace(lifeOf(), numbers(41))
      return Array.from({ length: 200 }, (_, step) => face.at(step * STEP, { ...REST, doing: 'speaking', loud: 0.5, told: says }))
    })
    const mean = (seen: readonly LiveMoment[] | undefined, of: (one: LiveMoment) => number): number =>
      (seen ?? []).reduce((sum, one) => sum + of(one), 0) / 200
    const turned = mean(told, one => one.head.yaw) - mean(plain, one => one.head.yaw)
    expect(turned).toBeGreaterThan(0.8 * Math.PI / 180)
    // The head goes to the right and the irises to the left in it.
    expect(mean(told, one => one.eyes.x)).toBeLessThan(mean(plain, one => one.eyes.x))
  })

  it('looks over to the other avatar with its head as well, and to the user for the rest', () => {
    const face = createLiveFace(lifeOf(), numbers(43))
    const seen = Array.from({ length: 3_000 }, (_, step) => face.at(step * STEP, { ...REST, listens: 'other', side: 'left' }))
    const over = seen.filter(({ eyes }) => eyes.x < -0.4)
    expect(over.length / seen.length).toBeGreaterThan(0.08)
    expect(over.length / seen.length).toBeLessThan(0.25)
    expect(seen.some(({ eyes }) => eyes.x > 0.4)).toBe(false)
    const yaw = (of: typeof seen): number => of.reduce((sum, { head }) => sum + head.yaw, 0) / of.length
    expect(yaw(over)).toBeLessThan(yaw(seen))
  })

  it('has its brows lifted here only where the pictures are the mouth alone, softly, and down again in silence', () => {
    const [whole, mouth] = [false, true].map(isMouth => createLiveFace(lifeOf(), numbers(45), isMouth))
    const says = { ...REST, doing: 'speaking', loud: 0.5, told: { brow: 0.6 } } as const
    expect(Array.from({ length: 20 }, (_, step) => whole?.at(step * STEP, says).brow).every(brow => brow === 0)).toBe(true)
    mouth?.at(0, REST)
    const rising = Array.from({ length: 30 }, (_, step) => mouth?.at((step + 1) * STEP, says).brow ?? 0)
    expect(rising[0]).toBeLessThan(0.25)
    for (const [at, brow] of rising.slice(1).entries()) expect(brow).toBeGreaterThanOrEqual(rising[at] ?? 1)
    expect(rising.at(-1)).toBeCloseTo(0.6, 2)
    const falling = Array.from({ length: 40 }, (_, step) => mouth?.at((step + 31) * STEP, REST).brow ?? 1)
    expect(falling[0]).toBeGreaterThan(0.3)
    expect(falling.at(-1)).toBe(0)
  })

  it('looks one way, winks slowly with the eye that is seen, and still blinks with both when one is almost hidden', () => {
    const eyes = { ...known()['eyes'] as object, gaze: [0, 900, 0], wink: 'left', hidden: 'right' }
    const life = parseLife(known({ shut: [0, 0, 0, 0], eyes }), 4)
    if (life === null) throw new Error('it was not read')
    const face = createLiveFace(life, numbers(23))
    const seen: Seen[] = []
    for (let at = 0; at < 240_000; at += STEP) {
      if (at % 10_000 === 0) face.wink()
      seen.push({ ...face.at(at, { n: 0, doing: at % 40_000 < 30_000 ? 'rest' : 'speaking', loud: null, own: null }).eyes, at })
    }
    expect(seen.every(({ x }) => x >= 0) && seen.some(({ x }) => x > 0.4)).toBe(true)
    // The hidden one shuts only together with the other.
    expect(seen.every(({ left, right }) => right === 0 || left === right)).toBe(true)
    expect(blinks(seen, 'right').length / 4).toBeGreaterThan(8)
    const winks = blinks(seen).filter(({ at, ms }) => seen.every(now => now.at < at || now.at >= at + ms || now.right === 0))
    expect(winks.length).toBeGreaterThan(15)
    expect(Math.min(...winks.map(({ ms }) => ms))).toBeGreaterThanOrEqual(500)
  })

  it('only blinks, with both eyes and also in moods, by a file from before it could do more with one almost hidden', () => {
    const life = parseLife(known({ shut: [0, 0, 0, 0], eyes: { ...known()['eyes'] as object, gaze: [0, 0, 0], wink: null, hidden: 'right' } }), 4)
    if (life === null) throw new Error('it was not read')
    const face = createLiveFace(life, numbers(23))
    const seen: Seen[] = []
    for (let at = 0; at < 240_000; at += STEP) {
      if (at % 10_000 === 0) face.wink()
      const own = ([null, 'smile', 'amused'] as const)[Math.floor(at / 20_000) % 3] ?? null
      seen.push({ ...face.at(at, { n: 0, doing: at % 40_000 < 30_000 ? 'rest' : 'speaking', loud: null, own }).eyes, at })
    }
    expect(seen.every(({ left, right }) => left === right)).toBe(true)
    expect(there(seen)).toBe(1)
    const found = blinks(seen)
    expect(found.length / 4).toBeGreaterThan(10)
    expect(Math.min(...found.map(({ most }) => most))).toBe(1)
  })

  it.each([
    ['thinking', 400], ['smile', 800], ['amused', 800], ['surprised', 400],
  ] as const)('leaves the eyes alone in %s, and until the first pictures after it have led back', (mood, leads) => {
    const life = parseLife(known({ shut: [0, 0, 0, 0] }), 4)
    if (life === null) throw new Error('it was not read')
    const face = createLiveFace(life, numbers(21))
    const seen = (from: number, ms: number, what: FaceDoing, own: FaceMood | null): EyesNow[] =>
      Array.from({ length: ms / 20 }, (_, step) => face.at(from + step * 20, { n: 0, doing: what, loud: null, own }).eyes)
    expect(seen(0, 4_000, 'thinking', mood).every(({ x }) => x === 0)).toBe(true)
    expect(seen(4_000, leads - 20, 'speaking', null).every(({ x }) => x === 0)).toBe(true)
    expect(seen(3_980 + leads, 300, 'speaking', null).some(({ x }) => x !== 0)).toBe(true)
  })

  it('begins no blink and no wink while a surprise has the eyes wide open, for four seconds at most', () => {
    const life = parseLife(known({ shut: [0, 0, 0, 0] }), 4)
    if (life === null) throw new Error('it was not read')
    let calm = 0
    for (let one = 1; one <= 20; one += 1) {
      const face = createLiveFace(life, numbers(one))
      const seen = (from: number, ms: number, own: FaceMood | null): number =>
        Math.max(...Array.from({ length: ms / 20 }, (_, step) => {
          const { left, right } = face.at(from + step * 20, { n: 0, doing: 'speaking', loud: 0.5, own }).eyes
          return Math.max(left, right)
        }))
      seen(0, 6_000, null)
      // What was under way as it began goes on to its end, so the first moment is left out.
      seen(6_000, 400, 'surprised')
      face.wink()
      expect(seen(6_400, 3_580, 'surprised')).toBe(0)
      // A server that keeps the surprise up for the whole of a long sentence.
      expect(seen(9_980, 12_000, 'surprised')).toBe(1)
      seen(21_980, 400, 'smile')
      calm = Math.max(calm, seen(22_380, 3_580, 'smile'))
    }
    expect(calm).toBe(1)
  })
})
