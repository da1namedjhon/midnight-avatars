// What a face does while it listens, by numbers alone: that it leans a little and only after a while for the user, looks over to
// the other avatar now and then and mostly not. Who listens to whom, who nods, and that it wears no mood of the other one, is in
// `voice-two-faces.client.spec.ts`.
import { describe, expect, it } from 'vitest'
import { createListener } from '../../page/voice-face-listener.ts'
import type { Listener, ListenerNow, Listens } from '../../page/voice-face-listener.ts'

function numbers(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
}
const STEP = 50
const run = (listener: Listener, from: number, ms: number, listens: Listens, side: 'left' | 'right' = 'right'): (ListenerNow & { at: number })[] =>
  Array.from({ length: ms / STEP }, (_, step) => ({ ...listener.at(from + step * STEP, listens, side), at: from + step * STEP }))
const isStraight = ({ aside, pose }: ListenerNow): boolean => aside === null && pose.yaw === 0 && pose.pitch === 0 && pose.roll === 0

describe('a face that listens', () => {
  it('does nothing while nobody is to be listened to', () => {
    expect(run(createListener(numbers(1)), 0, 60_000, null).every(isStraight)).toBe(true)
  })

  it('leans to one side for the user once they have been speaking for a while, and straightens at the end', () => {
    const sides = Array.from({ length: 20 }, (_, seed) => {
      const listener = createListener(numbers(seed * 7 + 1))
      const seen = run(listener, 0, 12_000, 'user')
      expect(seen.filter(({ at }) => at < 700).every(isStraight)).toBe(true)
      const leaning = seen.filter(({ at }) => at >= 1_650)
      expect(leaning.every(({ pose, aside }) => aside === null && pose.yaw === 0)).toBe(true)
      expect(leaning.every(({ pose }) => Math.abs(pose.roll) >= 0.7 && Math.abs(pose.roll) <= 1.3)).toBe(true)
      // It stays as it is, and does not rock.
      expect(new Set(leaning.map(({ pose }) => pose.roll)).size).toBe(1)
      expect(run(listener, 12_000, 1_000, null).every(isStraight)).toBe(true)
      return Math.sign(leaning[0]?.pose.roll ?? 0)
    })
    expect(new Set(sides)).toEqual(new Set([-1, 1]))
  })

  it('looks over to the other avatar now and then, on the side where that one is, and at the user for the most part', () => {
    for (const side of ['left', 'right'] as const) {
      const seen = run(createListener(numbers(5)), 0, 600_000, 'other', side)
      expect(seen.filter(({ at }) => at < 1_200).every(isStraight)).toBe(true)
      const over = seen.filter(({ aside }) => aside !== null)
      expect(over.every(({ aside, pose }) => aside === side && (side === 'left' ? pose.yaw < 0 : pose.yaw > 0) && Math.abs(pose.yaw) < 2)).toBe(true)
      expect(over.length / seen.length).toBeGreaterThan(0.1)
      expect(over.length / seen.length).toBeLessThan(0.25)
      const looks = seen.filter(({ aside }, at) => aside !== null && seen[at - 1]?.aside === null).map(({ at }) => at)
      const gaps = looks.slice(1).map((at, index) => at - (looks[index] ?? 0))
      expect(Math.min(...gaps)).toBeGreaterThan(5_000)
      expect(new Set(gaps).size).toBeGreaterThan(20)
    }
  })
})
