// The watch over the faces, with a clock and a page that the test plays: when something that stands still is told to
// play, when it is begun anew and how often, what lets it try again, and that nothing is done where nothing is wrong. What becomes
// of a face that is drawn is in `voice-face-return.client.spec.tsx`.
import { beforeEach, describe, expect, it } from 'vitest'
import { CALM_MS, createFaceWatch, PATIENCE_MS, PAUSES_MS } from '../../page/voice-face-watch.ts'
import type { FaceWatch, Going, Rescue } from '../../page/voice-face-watch.ts'

let now: number
let visible: boolean
let timers: { readonly id: number; readonly at: number; readonly run: () => void }[]
let page: { readonly onBack: () => void; readonly onPress: () => void } | null
let done: Rescue[]
let watch: FaceWatch

/** A face that the test plays. Its clip goes on by itself while it `moves`. */
interface Face {
  is: Going['is']
  moves: boolean
  /** What its clip answers when it is told to play: that it does, that it may not, or nothing at all. */
  answers: 'yes' | 'no' | 'never'
  told: number
  /** When it was begun anew. */
  readonly anew: number[]
  /** What it is after that; as before when left out. */
  after?: Going['is']
}
let nextId = 0
const face = (change: Partial<Face> = {}): Face => ({ is: 'moving', moves: true, answers: 'yes', told: 0, anew: [], ...change })
const add = (one: Face, name = 'nova', isCheap = false): (() => void) => {
  let stoodAt = 0
  return watch.add({
    name, isCheap,
    look: (): Going => {
      if (one.moves) stoodAt = now
      const play = async (): Promise<void> => {
        one.told += 1
        if (one.answers === 'no') throw new DOMException('not without a press', 'NotAllowedError')
        if (one.answers === 'never') await new Promise(() => undefined)
        one.moves = true
      }
      return one.is === 'moving' ? { is: 'moving', at: stoodAt, play } : one.is === 'opening' ? { is: 'opening', play } : { is: one.is, at: 0 }
    },
    anew: () => {
      one.anew.push(now)
      if (one.after !== undefined) one.is = one.after
    },
  })
}
/** Let time pass, with the timers of a page that is there. */
const pass = async (ms: number): Promise<void> => {
  const end = now + ms
  for (;;) {
    const next = timers.filter(({ at }) => at <= end).sort((one, other) => one.at - other.at)[0]
    if (next === undefined) break
    timers = timers.filter(one => one !== next)
    now = Math.max(now, next.at)
    next.run()
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve()
  }
  now = end
}
const back = (): void => {
  visible = true
  page?.onBack()
}
const leave = (): void => {
  visible = false
  page?.onBack()
}
/** The page is away: its timers stand still. */
const away = (ms: number): void => {
  leave()
  now += ms
}
/** How long after a time each of the tries came. */
const after = (from: number, one: Face): number[] => one.anew.map(at => at - from)

beforeEach(() => {
  ;[now, visible, timers, page, done] = [1_000, true, [], null, []]
  watch = createFaceWatch({
    now: () => now,
    setTimer: (run, delayMs) => {
      nextId += 1
      timers.push({ id: nextId, at: now + delayMs, run })
      return nextId
    },
    clearTimer: (id) => { timers = timers.filter(one => one.id !== id) },
    visible: () => visible,
    follow: (events) => {
      page = events
      return () => { page = null }
    },
    onRescue: (rescue) => { done.push(rescue) },
  })
})

describe('nothing is done', () => {
  it('while all is well, for as long as it likes, also through many returns', async () => {
    const [one, other] = [face(), face()]
    add(one)
    add(other, 'eve')
    await pass(600_000)
    for (let turn = 0; turn < 20; turn += 1) {
      away(turn * 700)
      back()
      await pass(turn * 300)
      page?.onPress()
    }
    expect([one.told, one.anew, other.told, other.anew, done]).toEqual([0, [], 0, [], []])
  })

  it.each(['resting', 'asking'] as const)('for one that is %s, as with less movement asked for or while a file comes', async (is) => {
    const one = face({ is })
    add(one)
    await pass(PATIENCE_MS.asking - 1_000)
    page?.onPress()
    away(60_000)
    back()
    await pass(PATIENCE_MS.asking - 1_000)
    expect([one.told, one.anew]).toEqual([0, []])
  })

  it('while nobody sees the page, whatever has stopped, and no timer runs then', async () => {
    const one = face()
    add(one)
    await pass(1_000)
    leave()
    one.is = 'lost'
    watch.look()
    await pass(600_000)
    expect([one.anew, timers]).toEqual([[], []])
  })

  it('once nothing is watched any more: neither a timer nor a listener is left', async () => {
    const [first, second] = [add(face()), add(face(), 'eve')]
    first()
    expect([timers.length, page]).toEqual([1, expect.anything()])
    second()
    expect([timers, page]).toEqual([[], null])
    add(face())
    expect([timers.length, page]).toEqual([1, expect.anything()])
    await pass(10_000)
    expect(done).toEqual([])
  })
})

describe('a clip that stands still', () => {
  it('is told to play after two seconds, and that is all when it does', async () => {
    const one = face()
    add(one)
    away(60_000)
    one.moves = false
    back()
    await pass(PATIENCE_MS.moving - 100)
    expect(one.told).toBe(0)
    await pass(60_000)
    expect([one.told, one.anew]).toEqual([1, []])
    expect(done).toEqual([{ name: 'nova', was: 'moving', stillMs: PATIENCE_MS.moving, tries: 0 }])
  })

  it('and never says whether it plays is drawn anew two seconds later, with pauses that grow, and not for ever', async () => {
    const one = face({ moves: false, answers: 'never' })
    add(one)
    const from = now
    await pass(600_000)
    const [first = 0, ...others] = after(from, one)
    expect(first).toBeLessThanOrEqual(PATIENCE_MS.moving + PAUSES_MS[0] + 500)
    const gaps = others.map((at, n) => at - ([first, ...others][n] ?? 0))
    expect(gaps).toHaveLength(PAUSES_MS.length - 1)
    // It has two seconds, and two more after it was told to play, also where the pause would be over.
    for (const [n, gap] of gaps.entries()) expect(gap).toBeGreaterThanOrEqual(PAUSES_MS[n] ?? 0)
    expect(gaps.at(-1)).toBeGreaterThanOrEqual(16_000)
    expect(done.filter(({ tries }) => tries > 0).map(({ tries }) => tries)).toEqual([1, 2, 3, 4, 5])
  })

  it('and may not play is left as it is until a press, which has it play at once', async () => {
    const one = face({ moves: false, answers: 'no' })
    add(one)
    away(60_000)
    back()
    await pass(300_000)
    expect(one.anew).toEqual([])
    expect(done.map(({ was, tries }) => [was, tries])).toEqual([['moving', 0], ['refused', 0]])
    const told = one.told
    one.answers = 'yes'
    page?.onPress()
    expect(one.told).toBe(told + 1)
    await pass(60_000)
    expect([one.moves, one.anew]).toEqual([true, []])
  })

  it('and does not move after a press either is drawn anew two seconds after that, also when more presses come', async () => {
    const one = face({ moves: false, answers: 'never' })
    add(one)
    await pass(600_000)
    const tries = one.anew.length
    const from = now
    for (let turn = 0; turn < 6; turn += 1) {
      page?.onPress()
      await pass(500)
    }
    expect(one.anew).toHaveLength(tries + 1)
    expect((one.anew.at(-1) ?? 0) - from).toBeLessThanOrEqual(2_500)
  })

  it('is the only one of three that is touched', async () => {
    const [nova, eve, ida] = [face(), face({ answers: 'never' }), face()]
    add(nova)
    add(eve, 'eve')
    add(ida, 'ida')
    away(60_000)
    eve.moves = false
    back()
    await pass(5_000)
    page?.onPress()
    expect([nova.told, nova.anew, ida.told, ida.anew]).toEqual([0, [], 0, []])
    expect(eve.anew).toHaveLength(1)
    expect(new Set(done.map(({ name }) => name))).toEqual(new Set(['eve']))
  })
})

describe('a face whose graphics are gone', () => {
  it('is drawn anew at the very return when that came while nobody saw the page', async () => {
    const one = face()
    add(one)
    await pass(1_000)
    leave()
    Object.assign(one, { is: 'lost', after: 'moving' })
    watch.look()
    now += 60_000
    expect(one.anew).toEqual([])
    const from = now
    back()
    expect(after(from, one)).toEqual([0])
    await pass(10_000)
    expect(one.anew).toHaveLength(1)
  })

  it('is drawn anew once for each of many quick returns at the most, and not twice within two seconds', async () => {
    const one = face({ after: 'moving' })
    add(one)
    for (let turn = 0; turn < 12; turn += 1) {
      leave()
      one.is = 'lost'
      now += 200
      back()
      await pass(500)
    }
    const gaps = one.anew.slice(1).map((at, n) => at - (one.anew[n] ?? 0))
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(PAUSES_MS[0])
    expect(one.anew.length).toBeLessThanOrEqual(5)
    await pass(PAUSES_MS.at(-1) ?? 0)
    expect(one.is).toBe('moving')
  })

  it('again and again is drawn anew after pauses that grow, and is forgiven once it was well for a while', async () => {
    const one = face({ after: 'moving' })
    add(one)
    const lose = async (): Promise<number> => {
      const [count, from] = [one.anew.length, now]
      one.is = 'lost'
      watch.look()
      while (one.anew.length === count && now - from < 60_000) await pass(500)
      return now - from
    }
    expect([await lose(), await lose() >= 1_500, await lose() >= 3_500, await lose() >= 7_500]).toEqual([0, true, true, true])
    await pass(CALM_MS + 1_000)
    expect(await lose()).toBe(0)
  })
})

describe('what could not be begun', () => {
  it('is begun anew until it can be: five times by itself, once more with a press, with a return and as the window is used again', async () => {
    const one = face({ is: 'failed' })
    add(one)
    await pass(600_000)
    expect(one.anew).toHaveLength(PAUSES_MS.length)
    page?.onPress()
    await pass(60_000)
    expect(one.anew).toHaveLength(PAUSES_MS.length + 1)
    away(1_000)
    back()
    await pass(60_000)
    expect(one.anew).toHaveLength(PAUSES_MS.length + 2)
    page?.onBack()
    await pass(60_000)
    expect(one.anew).toHaveLength(PAUSES_MS.length + 3)
  })

  it('is there within seconds after a server that was gone for ten', async () => {
    const one = face({ is: 'failed' })
    add(one)
    await pass(10_000)
    one.after = 'moving'
    const from = now
    await pass(60_000)
    expect((one.anew.at(-1) ?? 0) - from).toBeLessThanOrEqual(8_000)
    expect(one.is).toBe('moving')
  })

  it('and only asks whether anything is there is tried for as long as it takes', async () => {
    const one = face({ is: 'calling' })
    add(one, 'the stream', true)
    await pass(600_000)
    expect(one.anew.length).toBeGreaterThan(PAUSES_MS.length + 5)
    const gaps = one.anew.slice(1).map((at, n) => at - (one.anew[n] ?? 0))
    expect(Math.max(...gaps)).toBeLessThanOrEqual((PAUSES_MS.at(-1) ?? 0) + 500)
  })
})

describe('the patience', () => {
  it('begins anew at a return, and after a gap that no event has told of', async () => {
    const one = face({ is: 'hearing' })
    add(one, 'the stream')
    await pass(PATIENCE_MS.hearing - 2_000)
    // Its timers stood still, and nothing said that it was hidden.
    now += 120_000
    const from = now
    await pass(PATIENCE_MS.hearing - 1_000)
    expect(one.anew).toEqual([])
    await pass(2_000)
    expect(after(from, one)[0]).toBeGreaterThanOrEqual(PATIENCE_MS.hearing)
  })
})
