// Which of two faces fills the screen: a line that says something takes the view, a remark leaves it, and a second one in a row
// does not; it stays for a while after it has changed; a press on the small one takes it at once, for that line; and what it
// does when a face is exchanged or gone. The time is the test's own. And whose mouth the small one has to keep off, which the
// browser remembers, if it can, as it does where the middle of a face is. With three, only the two change places that it is about.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaceEyes } from '../../page/voice-face-life.ts'
import {
  besideOf, createLargeFace, getMiddles, getMouthsAtRight, middleOf, noteMiddle, noteMouth, subscribeMouthsAtRight, turnsView,
} from '../../page/voice-face-view.ts'
import type { SpokenLine } from '../../page/voice-face-view.ts'

describe('whether the view goes over', () => {
  const usual = { talker: 'una', large: 'eve', seconds: 6, before: 'eve', sinceSwap: 60 }
  it.each([
    ['to one who says something', {}, true],
    ['not to the one who has it', { talker: 'eve' }, false],
    ['not for a remark', { seconds: 3.9 }, false],
    ['for a line of four seconds', { seconds: 4 }, true],
    ['for the second remark in a row', { seconds: 1, before: 'una' }, true],
    ['not for the first word after the user', { seconds: 1, before: undefined }, false],
    ['not right after it has changed', { sinceSwap: 3.9 }, false],
    ['not then for a second line in a row either', { sinceSwap: 3.9, before: 'una' }, false],
    ['four seconds after it has changed', { sinceSwap: 4 }, true],
  ])('%s', (_what, facts, goes) => {
    expect(turnsView({ ...usual, ...facts })).toBe(goes)
  })
})

/** A talk of Eve and Una, a minute old. */
function talk() {
  const clock = { now: 60_000 }
  const view = createLargeFace(() => clock.now)
  const turned: (string | undefined)[] = []
  view.subscribe(() => { turned.push(view.view().large) })
  view.seats(['eve', 'una'])
  let turn = 0
  /** Somebody says a line of so many seconds, which is known from its beginning. */
  const line = (avatar: string, seconds: number, more: Partial<SpokenLine> = {}): string | undefined => {
    turn += 1
    view.follow({ turn, avatar, seconds, sounds: false, ...more })
    const large = view.view().large
    view.follow({ turn, avatar, seconds, sounds: true, ...more })
    clock.now += seconds * 1_000
    view.follow(null)
    clock.now += 300
    return large
  }
  return { view, clock, turned, line }
}

describe('the large one', () => {
  it('is the first until the second has something to say, from the silence before it on', () => {
    const { view, line, turned } = talk()
    expect(view.view().large).toBe('eve')
    expect([line('eve', 8), line('una', 8), line('eve', 8)]).toEqual(['eve', 'una', 'eve'])
    expect(turned).toEqual(['eve', 'una', 'eve'])
  })

  it('stays through a remark, and not through a second one in a row', () => {
    const { line, view } = talk()
    expect([line('eve', 8), line('una', 1), line('eve', 5), line('una', 1), line('una', 1)]).toEqual(['eve', 'eve', 'eve', 'eve', 'una'])
    // What the user says in between makes the next one the first again.
    line('una', 5)
    line('eve', 1)
    view.over()
    expect([line('eve', 1), line('eve', 1)]).toEqual(['una', 'eve'])
  })

  it('is asked for again with all that comes of a line, until that is no remark any more', () => {
    const { view } = talk()
    const seen = [2, 3.5, 4.2].map((seconds) => {
      view.follow({ turn: 9, avatar: 'una', seconds, sounds: seconds > 2 })
      return view.view().large
    })
    expect(seen).toEqual(['eve', 'eve', 'una'])
  })

  it('stays for four seconds after it has changed, and then goes with what is still being said', () => {
    const { view, clock } = talk()
    view.follow({ turn: 1, avatar: 'una', seconds: 5, sounds: true })
    expect(view.view().large).toBe('una')
    clock.now += 3_000
    view.follow({ turn: 2, avatar: 'eve', seconds: 9, sounds: true })
    expect(view.view().large).toBe('una')
    clock.now += 1_000
    view.follow({ turn: 2, avatar: 'eve', seconds: 9, sounds: true })
    expect(view.view().large).toBe('eve')
  })

  it('does not count a line that was dropped before anybody heard it', () => {
    const { view } = talk()
    view.follow({ turn: 1, avatar: 'una', seconds: 1, sounds: false })
    view.follow({ turn: 2, avatar: 'una', seconds: 1, sounds: true })
    expect(view.view().large).toBe('eve')
    view.follow({ turn: 3, avatar: 'una', seconds: 1, sounds: false })
    expect(view.view().large).toBe('una')
  })

  it('counts a turn of another talk as one of its own, whatever its number', () => {
    const { view } = talk()
    view.follow({ turn: 1, avatar: 'una', seconds: 1, sounds: true })
    view.press('una')
    view.over()
    view.follow({ turn: 1, avatar: 'eve', seconds: 9, sounds: true })
    expect(view.view().large).toBe('eve')
  })
})

describe('a press on the small one', () => {
  it('brings it forward at once, also while the other one talks or nobody does', () => {
    const { view, turned } = talk()
    view.press('una')
    expect(view.view().large).toBe('una')
    view.follow({ turn: 1, avatar: 'una', seconds: 9, sounds: true })
    view.press('eve')
    view.press('eve')
    expect([view.view().large, turned]).toEqual(['eve', ['eve', 'una', 'eve']])
  })

  it('holds for the line that is being said, however much more comes of it', () => {
    const { view, clock } = talk()
    view.follow({ turn: 1, avatar: 'eve', seconds: 5, sounds: true })
    view.press('una')
    clock.now += 9_000
    view.follow({ turn: 1, avatar: 'eve', seconds: 30, sounds: true })
    expect(view.view().large).toBe('una')
  })

  it('holds for the line that was about to begin', () => {
    const { view, clock } = talk()
    view.follow({ turn: 1, avatar: 'una', seconds: 9, sounds: false })
    view.press('eve')
    clock.now += 9_000
    view.follow({ turn: 1, avatar: 'una', seconds: 9, sounds: true })
    expect(view.view().large).toBe('eve')
  })

  it('leaves the next line to the talk again, at once and by the same rule', () => {
    const { view, line } = talk()
    line('eve', 1)
    view.follow({ turn: 50, avatar: 'una', seconds: 9, sounds: true })
    expect(view.view().large).toBe('una')
    view.press('eve')
    // A remark leaves it, and the four seconds since the last change do not count.
    view.follow({ turn: 51, avatar: 'eve', seconds: 1, sounds: true })
    view.follow({ turn: 52, avatar: 'una', seconds: 1, sounds: true })
    expect(view.view().large).toBe('eve')
    view.follow({ turn: 53, avatar: 'una', seconds: 9, sounds: true })
    expect(view.view().large).toBe('una')
  })

  it('does nothing for one who is not there', () => {
    const { view, turned } = talk()
    view.press('ida')
    view.seats(null)
    view.press('una')
    expect([view.view().large, turned]).toEqual([undefined, ['eve', undefined]])
  })
})

describe('other faces', () => {
  it('leave the large one where it is as long as it is there, whatever its place', () => {
    const { view } = talk()
    view.press('una')
    view.seats(['una', 'eve'])
    expect(view.view().large).toBe('una')
    view.seats(['ida', 'una'])
    expect(view.view().large).toBe('una')
  })

  it('make the first large when the one who was is gone', () => {
    const { view } = talk()
    view.press('una')
    view.seats(['eve', 'ida'])
    expect(view.view().large).toBe('eve')
    view.press('ida')
    view.seats(null)
    expect(view.view().large).toBeUndefined()
    view.seats(['eve', 'ida'])
    expect(view.view().large).toBe('eve')
    // That was no change of the view, so it may go over at once.
    view.follow({ turn: 1, avatar: 'ida', seconds: 9, sounds: true })
    view.seats(null)
    view.seats(['eve', 'ida'])
    view.follow({ turn: 2, avatar: 'ida', seconds: 9, sounds: true })
    expect(view.view().large).toBe('ida')
  })

  it('are not turned to for somebody without a face here', () => {
    const { line, view } = talk()
    line('ida', 9)
    expect(view.view().large).toBe('eve')
    view.seats(null)
    expect(line('una', 9)).toBeUndefined()
  })
})

describe('the places beside the large one', () => {
  it('are kept by those who are in them, while the large one changes its own with one of them', () => {
    const { view } = talk()
    view.seats(['eve', 'una', 'ida'])
    expect(view.view()).toMatchObject({ large: 'eve', beside: ['una', 'ida'], changes: 0 })
    view.press('ida')
    expect(view.view()).toMatchObject({ large: 'ida', beside: ['una', 'eve'], changes: 1, from: 1 })
    view.press('una')
    expect(view.view()).toMatchObject({ large: 'una', beside: ['ida', 'eve'], changes: 2, from: 0 })
  })

  it('go to a new one when somebody is gone, and are one less when nobody comes', () => {
    const { view } = talk()
    view.seats(['eve', 'una', 'ida'])
    view.press('ida')
    view.seats(['mae', 'una', 'ida'])
    expect(view.view()).toMatchObject({ large: 'ida', beside: ['una', 'mae'], changes: 1, from: 1 })
    view.seats(['una', 'ida'])
    expect(view.view()).toMatchObject({ large: 'ida', beside: ['una'], from: 0 })
  })

  it('are in the order of the settings as long as nobody has changed them', () => {
    expect(besideOf([], ['eve', 'una', 'ida'], 'una')).toEqual(['eve', 'ida'])
    expect(besideOf(['ida', 'eve'], ['eve', 'una', 'ida'], 'una')).toEqual(['ida', 'eve'])
    expect(besideOf(['ida', 'eve'], ['eve', 'una'], 'eve')).toEqual(['una'])
  })
})

describe('the middle of a face', () => {
  /** Eyes that are at these places across the picture. */
  const eyes = (...places: readonly (readonly [number, number])[]): FaceEyes => ({
    at: (frame: number) => (places[frame % places.length] ?? [0, 0]).map(x => ({ x })),
  }) as unknown as FaceEyes

  afterEach(() => { vi.unstubAllGlobals() })

  it('is between its eyes, over its whole clip, and is known the next time', async () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } } })
    vi.resetModules()
    const page = await import('../../page/voice-face-view.ts')
    page.noteMiddle('eve', eyes([0.4, 0.5], [0.44, 0.54]), 12)
    page.noteMiddle('una', eyes([0.7, 0.8]), 12)
    page.noteMiddle('ida', null, 12)
    const known = page.getMiddles()
    page.noteMiddle('una', eyes([0.7, 0.8]), 12)
    expect([[...known], page.getMiddles() === known]).toEqual([[['eve', 0.47], ['una', 0.75]], true])
    vi.resetModules()
    expect([...(await import('../../page/voice-face-view.ts')).getMiddles()]).toEqual([['eve', 0.47], ['una', 0.75]])
  })

  it('leaves out what is stored of it and is none', async () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'eve:0.5 una:1.4 ida: mae', setItem: () => undefined } })
    vi.resetModules()
    expect([...(await import('../../page/voice-face-view.ts')).getMiddles()]).toEqual([['eve', 0.5]])
  })

  it('is that of the picture where nothing is known, and further to the right for one that looks there', () => {
    noteMiddle('nobody', null, 12)
    expect(getMiddles().has('nobody')).toBe(false)
    expect(middleOf('eve', new Map(), new Set())).toBe(0.5)
    expect(middleOf('eve', new Map(), new Set(['eve']))).toBe(0.75)
    expect(middleOf('eve', new Map([['eve', 0.6]]), new Set(['eve']))).toBe(0.6)
  })
})

describe('the faces with the mouth in the lower right corner', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('are those that look to the right so far that the nose hides an eye, and are kept for the next time', async () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } } })
    let told = 0
    const stop = subscribeMouthsAtRight(() => { told += 1 })
    const none = getMouthsAtRight()
    noteMouth('eve', null)
    noteMouth('una', 'left')
    expect([getMouthsAtRight() === none, none.size, told]).toEqual([true, 0, 0])
    noteMouth('ida', 'right')
    noteMouth('mae', 'right')
    const both = getMouthsAtRight()
    noteMouth('mae', 'right')
    expect([[...both], getMouthsAtRight() === both, told]).toEqual([['ida', 'mae'], true, 2])

    vi.resetModules()
    const next = await import('../../page/voice-face-view.ts')
    expect([...next.getMouthsAtRight()]).toEqual(['ida', 'mae'])
    // Another clip has taken the place of the one that looked aside.
    next.noteMouth('ida', null)
    next.noteMouth('mae', null)
    vi.resetModules()
    expect([...(await import('../../page/voice-face-view.ts')).getMouthsAtRight()]).toEqual([])

    stop()
    noteMouth('ida', null)
    expect(told).toBe(2)
  })

  it('are known for this page only where nothing can be stored', async () => {
    vi.resetModules()
    vi.stubGlobal('window', { get localStorage(): never { throw new Error('blocked') } })
    const page = await import('../../page/voice-face-view.ts')
    expect(page.getMouthsAtRight().size).toBe(0)
    page.noteMouth('ida', 'right')
    expect([...page.getMouthsAtRight()]).toEqual(['ida'])
  })
})
