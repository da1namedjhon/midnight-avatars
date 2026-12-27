// @vitest-environment jsdom
/**
 * Scrolling a terminal by touch: how many lines a finger moves, of which kind, and what
 * is left alone. The emulator is a stub, and the time and the frames are the test's own;
 * that xterm.js makes one report of each wheel event is its own doing.
 */
import { fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOT, LOT_MS, scrollByTouch } from '../../page/terminal-touch.ts'
import type { TouchedTerminal } from '../../page/terminal-touch.ts'

/** Height of a line, in pixels. */
const LINE = 15
const FRAME_MS = 16

let now = 0
let frames: (() => void)[] = []
const clock = {
  now: () => now,
  frame: (run: () => void) => {
    frames.push(run)
    return () => { frames = frames.filter(other => other !== run) }
  },
}
/** Let time go by, a frame at a time. */
function pass(ms: number): void {
  for (const end = now + ms; now < end;) {
    now = Math.min(end, now + FRAME_MS)
    const due = frames
    frames = []
    for (const run of due) run()
  }
}

let element: HTMLElement
let row: HTMLElement
let kind: 'normal' | 'alternate'
let mouse: 'none' | 'any'
/** Lines the scrollback was moved by; those towards newer text are positive. */
let scrolled: number
/** The wheel events, and when each came. */
let wheel: { event: WheelEvent; at: number }[]
let end: () => void

beforeEach(() => {
  now = 1000
  frames = []
  scrolled = 0
  wheel = []
  kind = 'alternate'
  mouse = 'any'
  document.body.innerHTML = '<div><div class="xterm-screen"><div><span>text</span></div></div></div>'
  element = document.body.firstElementChild as HTMLElement
  row = element.querySelector('span') as HTMLElement
  vi.spyOn(element.querySelector('.xterm-screen') as HTMLElement, 'clientHeight', 'get').mockReturnValue(40 * LINE)
  element.addEventListener('wheel', (event) => { wheel.push({ event, at: now }) })
  end = scrollByTouch({
    element,
    rows: 40,
    modes: { get mouseTrackingMode() { return mouse } },
    buffer: { active: { get type() { return kind } } },
    scrollLines: (lines: number) => { scrolled += lines },
  } as unknown as TouchedTerminal, clock)
})

type Point = readonly [x: number, y: number]
const touches = (points: readonly Point[]): object => ({ touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) })
const down = (...points: Point[]): boolean => fireEvent.touchStart(row, touches(points))
/** @returns whether the browser may still do something of its own with it, as for the next one. */
const drag = (...points: Point[]): boolean => fireEvent.touchMove(row, touches(points))
const up = (): boolean => fireEvent.touchEnd(row, touches([]))

/** Swipe slowly by some pixels, and hold still before the finger lifts. */
function swipe(pixels: number): void {
  down([100, 300])
  for (let step = 1; step <= 5; step += 1) {
    drag([100, 300 + pixels * step / 5])
    pass(100)
  }
  pass(1000)
  up()
  pass(1000)
}
/** Swipe fast by some pixels, and lift the finger on the way. */
function flick(pixels: number): void {
  down([100, 300])
  for (let step = 1; step <= 5; step += 1) {
    pass(FRAME_MS)
    drag([100, 300 + pixels * step / 5])
  }
  up()
}
/** The wheel's notches; those towards newer text are positive. */
const notches = (): number => wheel.reduce((sum, { event }) => sum + event.deltaY, 0)

describe('a swipe', () => {
  it.each([[150, -10], [-150, 10], [LINE, -1], [LINE - 1, 0], [-LINE * 2 - 1, 2]])('of %i pixels turns the wheel by %i in a full-screen program', (pixels, lines) => {
    swipe(pixels)
    expect(notches()).toBe(lines)
    expect(wheel).toHaveLength(Math.abs(lines))
    expect(scrolled).toBe(0)
  })

  it.each([[150, -10], [-150, 10], [LINE - 1, 0]])('of %i pixels moves the scrollback of a shell by %i lines', (pixels, lines) => {
    kind = 'normal'
    mouse = 'none'
    swipe(pixels)
    expect(scrolled).toBe(lines)
    expect(wheel).toHaveLength(0)
  })

  it.each([['alternate', 'none'], ['normal', 'any']] as const)('turns the wheel on the %s screen with the mouse reported to: %s', (screen, reported) => {
    kind = screen
    mouse = reported
    swipe(LINE * 3)
    expect([notches(), scrolled]).toEqual([-3, 0])
  })

  it('turns it by single lines, where the finger came down', () => {
    swipe(LINE * 3)
    for (const { event } of wheel) {
      expect([event.deltaMode, event.deltaY, event.clientX, event.clientY]).toEqual([WheelEvent.DOM_DELTA_LINE, -1, 100, 300])
    }
  })

  it('goes back and forth with the finger, and not with its trembling', () => {
    down([100, 300])
    drag([100, 346])
    pass(200)
    for (let count = 0; count < 5; count += 1) {
      drag([100, 344])
      pass(200)
      drag([100, 346])
      pass(200)
    }
    expect(wheel).toHaveLength(3)
    drag([100, 300])
    pass(200)
    expect(notches()).toBe(0)
  })

  it('sends a fast one in lots with a pause between them, and all of it', () => {
    down([100, 300])
    drag([100, 300 + LINE * 10])
    pass(1000)
    expect(notches()).toBe(-10)
    const lots = [...new Set(wheel.map(({ at }) => at))]
    expect(lots.map(lot => wheel.filter(({ at }) => at === lot).length)).toEqual([LOT, LOT, 2])
    for (const [index, lot] of lots.entries()) if (index > 0) expect(lot - (lots[index - 1] ?? 0)).toBeGreaterThanOrEqual(LOT_MS)
  })

  it('is kept from the browser from where it begins, and is no click', () => {
    down([100, 300])
    expect(drag([100, 307])).toBe(true)
    expect(drag([100, 309])).toBe(false)
    expect(up()).toBe(false)
  })

  it('goes on when the emulator draws the line under the finger anew', () => {
    down([100, 300])
    drag([100, 300 + LINE])
    pass(200)
    row.remove()
    drag([100, 300 + LINE * 3])
    pass(200)
    expect(notches()).toBe(-3)
    expect(up()).toBe(false)
  })
})

describe('what is left alone', () => {
  it('a tap, even one that trembles', () => {
    expect(down([100, 300])).toBe(true)
    expect(drag([104, 306])).toBe(true)
    expect(up()).toBe(true)
    pass(1000)
    expect(wheel).toHaveLength(0)
  })

  it('a swipe to the side, also when it turns', () => {
    down([100, 300])
    expect(drag([120, 305])).toBe(true)
    expect(drag([120, 400])).toBe(true)
    expect(up()).toBe(true)
    pass(1000)
    expect(wheel).toHaveLength(0)
  })

  it('two fingers, and one that is joined by another', () => {
    down([100, 300], [200, 300])
    expect(drag([100, 400], [200, 200])).toBe(true)
    up()
    down([100, 300])
    drag([100, 300 + LINE])
    pass(200)
    expect(drag([100, 400], [200, 300])).toBe(true)
    // Nor does the one that stays go on.
    expect(drag([100, 500])).toBe(true)
    up()
    pass(1000)
    expect(notches()).toBe(-1)
  })

  it('a long press, and what is dragged after it', () => {
    down([100, 300])
    pass(600)
    expect(drag([100, 400])).toBe(true)
    expect(up()).toBe(true)
    pass(1000)
    expect(wheel).toHaveLength(0)
  })
})

describe('after a quick swipe', () => {
  it.each([1, -1])('the text glides on, ever slower, and stops (%i)', (direction) => {
    kind = 'normal'
    mouse = 'none'
    flick(100 * direction)
    const atEnd = Math.abs(scrolled)
    const steps: number[] = []
    for (let step = 0; step < 6; step += 1) {
      const before = Math.abs(scrolled)
      pass(200)
      steps.push(Math.abs(scrolled) - before)
    }
    expect(Math.sign(scrolled)).toBe(-direction)
    expect(steps[0]).toBeGreaterThan(atEnd / 2)
    expect(steps).toEqual([...steps].sort((one, other) => other - one))
    pass(2000)
    expect(frames).toHaveLength(0)
  })

  it('sends a program no more than a lot at a time', () => {
    flick(1000)
    pass(10_000)
    for (const { at } of wheel) expect(wheel.filter(other => other.at === at).length).toBeLessThanOrEqual(LOT)
    expect(frames).toHaveLength(0)
  })

  it('a touch stops it, and is no click; the next one is', () => {
    flick(200)
    pass(100)
    const before = wheel.length
    expect(before).toBeGreaterThan(0)
    down([100, 300])
    pass(2000)
    expect(up()).toBe(false)
    pass(2000)
    expect(wheel).toHaveLength(before)
    down([100, 300])
    expect(up()).toBe(true)
  })

  it('there is no glide when the finger has stopped before it lifts, or when the touch is taken away', () => {
    down([100, 300])
    pass(FRAME_MS)
    drag([100, 300 + LINE])
    pass(80)
    up()
    pass(1000)
    expect(notches()).toBe(-1)
    down([100, 300])
    pass(FRAME_MS)
    drag([100, 400])
    fireEvent.touchCancel(row, touches([]))
    pass(1000)
    expect(notches()).toBe(-1)
  })
})

it('has nothing to do with the terminal once it is ended, in the middle of a swipe too', () => {
  flick(200)
  end()
  expect(frames).toHaveLength(0)
  const before = wheel.length
  swipe(LINE * 3)
  expect(wheel).toHaveLength(before)
})
