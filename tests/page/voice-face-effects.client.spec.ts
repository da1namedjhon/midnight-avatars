// What drifts over the face, as numbers: how much there is, which way each effect goes, that it stays
// in its box, and that the place of the face stays clear. How it is drawn is in voice-face-drift.
import { describe, expect, it } from 'vitest'
import { clearOf, createDrift, driftUnit, shareAt } from '../../page/voice-face-effects.ts'
import type { Drift, DriftMote } from '../../page/voice-face-effects.ts'
import { FACE_EFFECTS } from '../../page/voice-face-host.ts'

const STEP = 0.033
const FACE = { width: 768, height: 768, head: undefined }

/** Numbers that are the same in every run. */
function numbers(seed = 7): () => number {
  let state = seed
  return () => {
    state = (state * 48_271) % 2_147_483_647
    return state / 2_147_483_647
  }
}
const make = (effect: typeof FACE_EFFECTS[number], width = 460, height = width): Drift => {
  const drift = createDrift(effect, numbers())
  drift.size(width, height)
  return drift
}
/** Those that are there, far to near. */
const there = (drift: Drift): DriftMote[] => drift.layers.flatMap(({ motes, count }) => motes.slice(0, count))
const run = (drift: Drift, steps: number): void => { for (let n = 0; n < steps; n += 1) drift.step(STEP) }
interface Put { layer: number; x: number; y: number; alpha: number }
const puts = (drift: Drift, clear = clearOf(FACE, 460, 460), level = 1, still = false): Put[] => {
  const all: Put[] = []
  drift.each(clear, level, still, (layer, x, y, _high, alpha) => { all.push({ layer, x, y, alpha }) })
  return all
}

describe.each(FACE_EFFECTS)('%s', (effect) => {
  it('has three depths: the nearer, the larger, the faster and the fewer', () => {
    const { layers } = make(effect)
    const mean = (of: (mote: DriftMote) => number): number[] =>
      layers.map(({ motes }) => motes.reduce((sum, mote) => sum + of(mote), 0) / motes.length)
    const [sizes, speeds, counts] = [mean(mote => mote.size), mean(mote => Math.abs(mote.speed)), layers.map(({ count }) => count)]
    for (const n of [1, 2]) {
      expect(sizes[n]).toBeGreaterThan(sizes[n - 1]!)
      expect(speeds[n]).toBeGreaterThan(speeds[n - 1]!)
      expect(counts[n]).toBeLessThan(counts[n - 1]!)
    }
  })

  it('has more of it in a larger box, never more than was made, and none in one without a size', () => {
    const drift = make(effect, 200)
    const few = there(drift).length
    drift.size(460, 460)
    const column = there(drift).length
    drift.size(920, 460)
    const wide = there(drift).length
    expect(few).toBeGreaterThan(0)
    expect(column).toBeGreaterThan(few)
    expect(wide).toBeGreaterThan(column)
    drift.size(20_000, 20_000)
    for (const { motes, count } of drift.layers) expect(count).toBe(motes.length)
    expect(there(drift).length).toBeLessThan(400)
  })

  it('stays within its box, a glow around it left aside, for as long as it runs', () => {
    const drift = make(effect, 460, 320)
    const unit = driftUnit(460, 320)
    for (let n = 0; n < 1_500; n += 1) {
      drift.step(0.1)
      for (const { x, y, size } of there(drift)) {
        // One step may carry it past the edge, and the next brings it back.
        const beside = (size * unit + 20) / 460
        const above = (size * unit + 20) / 320
        if (x < -beside || x > 1 + beside || y < -above || y > 1 + above + 0.5) throw new Error(`${effect} is at ${x}, ${y}`)
      }
    }
  })

  it('takes no more than a tenth of a second at once, and nothing backwards', () => {
    const [short, long, back] = [make(effect), make(effect), make(effect)]
    short.step(0.1)
    long.step(60)
    expect(there(long)).toEqual(there(short))
    const before = structuredClone(there(back))
    back.step(-5)
    expect(there(back)).toEqual(before)
  })

  it('makes no particle anew while it runs or changes its size', () => {
    const drift = make(effect)
    const made = drift.layers.map(({ motes }) => [...motes])
    run(drift, 300)
    drift.size(1_400, 1_400)
    run(drift, 300)
    for (const [n, { motes }] of drift.layers.entries()) expect(motes.every((mote, at) => mote === made[n]![at])).toBe(true)
  })

  it('leaves the eyes and the mouth clear: nothing near is there, and little and faintly of what is far', () => {
    const drift = make(effect)
    const clear = clearOf(FACE, 460, 460)
    let [over, around] = [0, 0]
    for (let n = 0; n < 200; n += 1) {
      run(drift, 5)
      for (const { layer, x, y, alpha } of puts(drift, clear)) {
        if (shareAt(clear, x / 460, y / 460) > 0) around += 1
        else {
          over += 1
          expect(layer).toBe(0)
          expect(alpha).toBeLessThanOrEqual(0.25)
        }
      }
    }
    expect(around).toBeGreaterThan(0)
    expect(over / 200).toBeLessThan(14)
  })

  it('shows as much of itself as it is told to, and is sparse where it stands still', () => {
    const drift = make(effect)
    const full = puts(drift)
    const half = puts(drift, undefined, 0.5)
    expect(Math.max(...half.map(({ alpha }) => alpha))).toBeCloseTo(Math.max(...full.map(({ alpha }) => alpha)) / 2, 5)
    expect(puts(drift, undefined, 0)).toEqual([])
    const still = puts(drift, undefined, 1, true)
    expect(still.length).toBeGreaterThan(0)
    expect(still.length).toBeLessThan(full.length * 0.7)
  })
})

describe('the way each one goes', () => {
  /** How far everything goes in a second, in parts of the box, without what came in anew. */
  const goes = (effect: typeof FACE_EFFECTS[number]): { up: number; down: number; mean: number } => {
    const drift = make(effect)
    const before = there(drift).map(({ y }) => y)
    for (let n = 0; n < 5; n += 1) drift.step(0.02)
    const moved = there(drift).map(({ y }, n) => (y - before[n]!) * 10).filter(by => Math.abs(by) < 5)
    return {
      up: moved.filter(by => by < 0).length / moved.length,
      down: moved.filter(by => by > 0).length / moved.length,
      mean: moved.reduce((sum, by) => sum + Math.abs(by), 0) / moved.length,
    }
  }

  it('is up for embers and down for snow and rain, which is much faster', () => {
    expect(goes('embers').up).toBe(1)
    expect(goes('snow').down).toBe(1)
    expect(goes('rain').down).toBeGreaterThan(0.9)
    expect(goes('rain').mean).toBeGreaterThan(goes('snow').mean * 8)
  })

  it('is none for gold dust, which floats', () => {
    const { up, down, mean } = goes('gold')
    expect(up).toBeGreaterThan(0.3)
    expect(down).toBeGreaterThan(0.2)
    expect(mean).toBeLessThan(goes('snow').mean / 2)
  })

  it('leans for rain alone, a little differently with the wind', () => {
    for (const effect of FACE_EFFECTS) {
      const drift = make(effect)
      const leans = Array.from({ length: 200 }, () => {
        drift.step(0.1)
        return drift.slant()
      })
      if (effect !== 'rain') expect(new Set(leans)).toEqual(new Set([0]))
      else {
        expect(Math.max(...leans)).toBeLessThan(0)
        expect(Math.max(...leans) - Math.min(...leans)).toBeGreaterThan(0.02)
      }
    }
  })

  it('has embers go out on their way, so that there are more of them below than above', () => {
    const drift = make('embers')
    run(drift, 600)
    const seen = puts(drift, { x: 5, y: 5, rx: 0.1, ry: 0.1 })
    const above = seen.filter(({ y }) => y < 153).length
    const below = seen.filter(({ y }) => y > 307).length
    expect(below).toBeGreaterThan(above * 1.5)
  })
})

describe('the place of the face', () => {
  it('is that of the head where it is known, and otherwise where a portrait has it', () => {
    const portrait = clearOf(FACE, 460, 460)
    expect(portrait.x).toBeCloseTo(0.5)
    const known = clearOf({ ...FACE, head: { x: 100, y: 200, width: 200, height: 300 } }, 460, 460)
    expect(known.x).toBeCloseTo(200 / 768)
    // Brow, chin and ears are within it.
    for (const [x, y] of [[200, 200], [200, 500], [100, 350], [300, 350]] as const) expect(shareAt(known, x / 768, y / 768)).toBe(0)
  })

  it('goes with the picture where a low or a narrow box cuts it off', () => {
    const head = { x: 284, y: 300, width: 200, height: 300 }
    const low = clearOf({ ...FACE, head }, 768, 400)
    // The lower part of the picture is kept, as the style of the box has it.
    expect(low.y * 400).toBeCloseTo(300 + 300 * 0.44 - 368 * 0.9)
    expect(low.x).toBeCloseTo(0.5)
    const narrow = clearOf({ ...FACE, head }, 400, 768)
    expect(narrow.x).toBeCloseTo(0.5)
    expect(narrow.rx * 400).toBeCloseTo(low.rx * 768)
  })

  it('has no edge: from nothing to everything it goes evenly', () => {
    const clear = clearOf(FACE, 460, 460)
    const shares = Array.from({ length: 101 }, (_, n) => shareAt(clear, 0.5 + n / 200, clear.y))
    expect([shares[0], shares.at(-1)]).toEqual([0, 1])
    for (let n = 1; n < shares.length; n += 1) {
      expect(shares[n]).toBeGreaterThanOrEqual(shares[n - 1]!)
      expect(shares[n]! - shares[n - 1]!).toBeLessThan(0.1)
    }
  })
})
