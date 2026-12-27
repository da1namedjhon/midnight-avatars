// @vitest-environment jsdom
// The canvas over the face, with frames, sizes and a clock the test plays: when there is one, when it
// is drawn on, and that nothing is left of it. What is drawn where has its own spec.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceEffect, FaceInfo } from '../../page/voice-face-host.ts'
import { setPanel } from '../../page/shell.tsx'
import { openFace } from '../../page/voice-face.ts'
import { VoiceFacePlace } from '../../page/VoiceFace.tsx'
import { FaceEffects } from '../../page/VoiceFaceEffects.tsx'

const FACE: FaceInfo = {
  id: 'aaaaaaaaaaaa', kind: 'image', width: 768, height: 768, frames: 1, head: undefined, lids: undefined,
  moods: [], version: 0, hd: false, hdLids: undefined, voice: '', effect: '', persona: '', named: null,
}
const wearing = (effect: FaceEffect | '', more: Partial<FaceInfo> = {}): FaceInfo => ({ ...FACE, ...more, effect })

let now: number
let frames: Map<number, () => void>
/** What was drawn on the canvas on the page: how often it was emptied, and with what each particle showed. */
let drawings: number[][]
let has2d: boolean
let boxed: number
let resized: Set<() => void>
let reduced: { matches: boolean; tell: Set<() => void> }
let visible: DocumentVisibilityState

/** A context that keeps count, on every canvas that is on the page; the others hold sprites. */
function contextOf(canvas: HTMLCanvasElement): object | null {
  if (!has2d) return null
  const gradient = { addColorStop: () => undefined }
  const context = {
    globalAlpha: 1,
    createRadialGradient: () => gradient, createLinearGradient: () => gradient,
    fillRect: () => undefined, setTransform: () => undefined,
    clearRect: () => { if (canvas.isConnected) drawings.push([]) },
    drawImage: () => { drawings.at(-1)?.push(context.globalAlpha) },
  }
  return context
}

beforeEach(() => {
  now = 1_000
  frames = new Map()
  drawings = []
  has2d = true
  boxed = 460
  resized = new Set()
  reduced = { matches: false, tell: new Set() }
  visible = 'visible'
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (handler: () => void) => {
    id += 1
    frames.set(id, handler)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (one: number) => { frames.delete(one) })
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const contexts = new WeakMap<HTMLCanvasElement, object | null>()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!contexts.has(this)) contexts.set(this, contextOf(this))
    return contexts.get(this) as never
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly changed: () => void) {}
    observe(): void {
      resized.add(this.changed)
      this.changed()
    }
    disconnect(): void { resized.delete(this.changed) }
  })
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return reduced.matches },
    addEventListener: (_: string, handler: () => void) => { reduced.tell.add(handler) },
    removeEventListener: (_: string, handler: () => void) => { reduced.tell.delete(handler) },
  }))
  for (const side of ['clientWidth', 'clientHeight']) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => boxed })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const side of ['clientWidth', 'clientHeight']) Reflect.deleteProperty(HTMLElement.prototype, side)
  Reflect.deleteProperty(document, 'visibilityState')
})

/** Let time go by on a screen with a picture every so many milliseconds. */
const pass = (ms: number, each = 1_000 / 60): void => {
  act(() => {
    for (const end = now + ms; now < end;) {
      now += each
      const due = [...frames.values()]
      frames.clear()
      for (const handler of due) handler()
    }
  })
}
const canvas = (): HTMLCanvasElement | null => document.querySelector('canvas')
const strength = (): number => Math.max(0, ...drawings.at(-1) ?? [])
const look = (to: DocumentVisibilityState): void => {
  visible = to
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

describe('the canvas over the face', () => {
  it('is not there without an effect, and nothing runs', () => {
    render(<FaceEffects face={FACE} seen />)
    expect(canvas()).toBeNull()
    expect(frames.size).toBe(0)
  })

  it('comes softly, takes no press and says nothing, and is drawn thirty times a second at the most', () => {
    render(<FaceEffects face={wearing('snow')} seen />)
    expect(canvas()?.getAttribute('aria-hidden')).toBe('true')
    pass(100)
    const first = strength()
    expect(first).toBeGreaterThan(0)
    pass(1_000)
    expect(strength()).toBeGreaterThan(first * 2)
    for (const each of [1_000 / 60, 1_000 / 144, 1_000 / 240]) {
      drawings = []
      pass(1_000, each)
      expect(drawings.length).toBeGreaterThan(24)
      expect(drawings.length).toBeLessThanOrEqual(31)
    }
  })

  it('follows the size of its box, and no canvas is larger than it is worth', () => {
    render(<FaceEffects face={wearing('gold')} seen />)
    pass(1_000)
    expect(canvas()?.width).toBe(460)
    const few = drawings.at(-1)!.length
    boxed = 2_160
    drawings = []
    act(() => { for (const changed of resized) changed() })
    // At once: a canvas is empty after it was given a size.
    expect(drawings).toHaveLength(1)
    expect(canvas()?.width).toBe(1_024)
    expect(drawings.at(-1)!.length).toBeGreaterThan(few)
  })

  it('runs only while it can be seen, and goes on where it was', () => {
    const { rerender } = render(<FaceEffects face={wearing('embers')} seen />)
    pass(1_000)
    const away: readonly [() => void, () => void][] = [
      [() => { look('hidden') }, () => { look('visible') }],
      [() => { rerender(<FaceEffects face={wearing('embers')} seen={false} />) }, () => { rerender(<FaceEffects face={wearing('embers')} seen />) }],
      [
        () => { boxed = 0; for (const changed of resized) changed() },
        () => { boxed = 460; for (const changed of resized) changed() },
      ],
    ]
    for (const [leave, comeBack] of away) {
      leave()
      expect(frames.size).toBe(0)
      drawings = []
      pass(60_000, 1_000)
      expect(drawings).toEqual([])
      comeBack()
      expect(frames.size).toBe(1)
      pass(40)
      expect(strength()).toBeGreaterThan(0.3)
    }
  })

  it('stays where it is when the effect changes: the one goes, then the other comes', () => {
    const { rerender } = render(<FaceEffects face={wearing('rain')} seen />)
    pass(1_500)
    const [own, full] = [canvas(), strength()]
    rerender(<FaceEffects face={wearing('snow', { id: 'bbbbbbbbbbbb' })} seen />)
    expect(canvas()).toBe(own)
    pass(350)
    expect(strength()).toBeLessThan(full * 0.8)
    expect(strength()).toBeGreaterThan(0)
    drawings = []
    pass(450)
    expect(Math.min(...drawings.map(one => Math.max(0, ...one)))).toBeLessThan(0.1)
    pass(1_000)
    expect(strength()).toBeGreaterThan(0.6)
  })

  it('goes softly when there is to be no effect any more, and leaves no canvas', () => {
    const { rerender } = render(<FaceEffects face={wearing('gold')} seen />)
    pass(1_500)
    rerender(<FaceEffects face={FACE} seen />)
    expect(canvas()).not.toBeNull()
    pass(1_000)
    expect(canvas()).toBeNull()
    expect([frames.size, resized.size, reduced.tell.size]).toEqual([0, 0, 0])
    rerender(<FaceEffects face={wearing('gold')} seen />)
    pass(1_000)
    expect(strength()).toBeGreaterThan(0)
  })

  it('stands still where less movement was asked for, and moves again when it is not', () => {
    reduced.matches = true
    const { rerender } = render(<FaceEffects face={wearing('snow')} seen />)
    pass(1_000)
    const sparse = drawings.at(-1)!.length
    expect(sparse).toBeGreaterThan(0)
    expect(frames.size).toBe(0)
    drawings = []
    rerender(<FaceEffects face={wearing('rain')} seen />)
    pass(1_000)
    expect(drawings).toHaveLength(1)
    expect(drawings[0]!.length).toBeGreaterThan(0)
    rerender(<FaceEffects face={wearing('snow')} seen />)
    pass(100)
    reduced.matches = false
    act(() => { for (const tell of reduced.tell) tell() })
    pass(1_000)
    expect(drawings.at(-1)!.length).toBeGreaterThan(sparse)
    reduced.matches = true
    rerender(<FaceEffects face={FACE} seen />)
    pass(100)
    expect(canvas()).toBeNull()
  })

  it('is drawn anew once the browser gives back a canvas it had taken away', () => {
    reduced.matches = true
    render(<FaceEffects face={wearing('snow')} seen />)
    pass(100)
    drawings = []
    act(() => { canvas()?.dispatchEvent(new Event('contextrestored')) })
    pass(100)
    expect(drawings).toHaveLength(1)
  })

  it('leaves nothing behind when it goes in the middle of it', () => {
    const { unmount } = render(<FaceEffects face={wearing('embers')} seen />)
    pass(500)
    const own = canvas()!
    unmount()
    expect([frames.size, resized.size, reduced.tell.size]).toEqual([0, 0, 0])
    expect([own.width, own.height]).toEqual([0, 0])
    drawings = []
    look('hidden')
    look('visible')
    pass(500)
    expect(drawings).toEqual([])
  })

  it('is an empty one in a browser that has no 2D canvas to give', () => {
    has2d = false
    const { unmount } = render(<FaceEffects face={wearing('rain')} seen />)
    pass(500)
    look('hidden')
    expect(frames.size).toBe(0)
    unmount()
  })
})

describe('the effect in the box of the face', () => {
  let stream: ReadableStreamDefaultController<Uint8Array> | null
  let asked: string[]
  let shown: Record<string, unknown>
  let close: () => void

  const settle = (): Promise<void> => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
  const tell = async (face: object): Promise<void> => {
    shown = { ...shown, faces: [face] }
    const text = new TextEncoder().encode(JSON.stringify({ type: 'state', shown: true, state: 'loading', message: '', face }))
    const bytes = new Uint8Array(8 + text.length)
    new DataView(bytes.buffer).setUint32(0, text.length, true)
    bytes.set(text, 8)
    stream?.enqueue(bytes)
    await settle()
  }

  beforeEach(() => {
    asked = []
    stream = null
    close = () => undefined
    shown = { shown: true, state: 'off', message: '', selected: FACE.id, faces: [wearing('snow')], preparing: null, problem: '' }
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      asked.push(url)
      if (url !== '/voice-face/stream?double=1&triple=1') return Promise.resolve(Response.json(shown))
      init?.signal?.addEventListener('abort', () => { stream = null })
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } })))
    }))
    act(() => { setPanel('voice') })
  })
  afterEach(() => { act(() => { close() }) })

  it('lies over the still picture while the face loads, under the buttons, and another one does not load the face again', async () => {
    const { container } = render(<VoiceFacePlace onSetUp={() => undefined} status={<span>Listening</span>} />)
    act(() => { close = openFace() })
    await settle()
    await tell(wearing('snow'))
    const own = canvas()!
    const picture = container.querySelector('img')!
    expect(picture.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    for (const button of container.querySelectorAll('button')) {
      expect(own.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    const files = (): number => asked.filter(url => url.startsWith('/voice-face/file')).length
    const before = files()
    expect(before).toBeGreaterThan(0)
    await tell({ ...wearing('gold'), voice: 'bf_emma' })
    expect(files()).toBe(before)
    expect(canvas()).toBe(own)
    // Something else about it is another picture.
    await tell({ ...wearing('gold'), version: 1 })
    expect(files()).toBeGreaterThan(before)

    act(() => { setPanel('none') })
    expect(frames.size).toBe(0)
    act(() => { setPanel('voice') })
    expect(frames.size).toBe(1)
  })
})
