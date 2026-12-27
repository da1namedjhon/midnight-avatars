// @vitest-environment jsdom
// What moves a face live, on the page, with a browser the test plays: that it is asked
// for only when the server says that it is there, also when that is long after the face
// is seen; that it goes with the picture that is shown; and that a face without it, a file
// that is no good, a browser that cannot, and a wish for less movement leave it as it was. It says
// where the mouth is as well, for the small one of two in full screen.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { faceNods, openFace } from '../../page/voice-face.ts'
import type { LiveMoment } from '../../page/voice-face-live.ts'
import { VoiceFacePlace } from '../../page/VoiceFace.tsx'
import { setFaceMoving } from '../../page/voice-face-moving.ts'
import { getMouthsAtRight, noteMouth } from '../../page/voice-face-view.ts'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'

const painted = vi.hoisted(() => ({
  /** Whether the shader for it can be had. */
  able: true,
  lives: 0,
  drawn: [] as (LiveMoment | null)[],
  painters: 0,
}))
vi.mock('../../page/voice-face-paint.ts', () => ({
  createFacePainter: () => {
    painted.painters += 1
    return {
      speech: () => undefined, rest: () => undefined, empty: () => undefined, lids: () => undefined, close: () => undefined,
      draw: (_moment: unknown, _share: number, live: LiveMoment | null) => { painted.drawn.push(live) },
      live: () => { painted.lives += 1; return painted.able },
    }
  },
}))

const FRAMES = 100
const FACE = { id: 'aaaaaaaaaaaa', kind: 'video', width: 640, height: 640, frames: FRAMES }
const LIFE = {
  format: 1, clip: 5, frames: FRAMES, reach: 2_000, neck: [5_000, 9_000],
  stands: Array.from({ length: FRAMES }, () => [10_000, 0, 0, 0]).flat(), shut: Array.from({ length: FRAMES }, () => 0),
  eyes: null, why: {},
}

class Bitmap {
  closed = 0
  close(): void { this.closed += 1 }
}

let asked: string[]
let life: unknown
/** The faces that the status names. */
let faces: object[]
let reduced: boolean
/** How wide everything on the page is, and who wants to hear of another width. */
let width: number
let observers: Set<() => void>
let bitmaps: Bitmap[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
let close: () => void

const say = (face: object): void => {
  const text = new TextEncoder().encode(JSON.stringify({ type: 'state', shown: true, state: 'ready', message: '', face }))
  const bytes = new Uint8Array(8 + text.length)
  new DataView(bytes.buffer).setUint32(0, text.length, true)
  bytes.set(text, 8)
  stream?.enqueue(bytes)
}
const arrive = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => { setImmediate(resolve) })
}
const pass = async (ms: number): Promise<void> => {
  await act(async () => {
    await arrive()
    for (let left = ms; left > 0; left -= 20) {
      await vi.advanceTimersByTimeAsync(20)
      await arrive()
    }
  })
}
const files = (): string[] =>
  asked.filter(url => url.startsWith('/voice-face/file')).map(url => new URLSearchParams(url.split('?')[1]).get('name') ?? '')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] })
  asked = []
  life = LIFE
  faces = [FACE]
  reduced = false
  bitmaps = []
  stream = null
  Object.assign(painted, { able: true, lives: 0, painters: 0 })
  painted.drawn.length = 0
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    asked.push(url)
    if (url === '/voice-face/stream?double=1&triple=1') {
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } })))
    }
    if (url.includes('name=life')) return Promise.resolve(life === null ? new Response('', { status: 404 }) : Response.json(life))
    if (url.startsWith('/voice-face/file')) return Promise.resolve(new Response('file'))
    return Promise.resolve(Response.json({
      shown: true, state: 'off', message: '', selected: FACE.id, faces, preparing: null, problem: '',
    }))
  }))
  vi.stubGlobal('createImageBitmap', () => {
    const bitmap = new Bitmap()
    bitmaps.push(bitmap)
    return Promise.resolve(bitmap)
  })
  vi.stubGlobal('VideoFrame', class {
    readonly timestamp: number
    constructor(clip: HTMLVideoElement) { this.timestamp = Math.floor(clip.currentTime * 25) * 40_000 }
    close(): void {}
  })
  vi.stubGlobal('ImageBitmap', Bitmap)
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly changed: () => void) {}
    observe(): void {
      observers.add(this.changed)
      this.changed()
    }
    disconnect(): void { observers.delete(this.changed) }
  })
  // jsdom lays nothing out, and what has no size is not drawn.
  width = 400
  observers = new Set()
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced, addEventListener: () => undefined, removeEventListener: () => undefined }))
  URL.createObjectURL = () => 'blob:clip'
  URL.revokeObjectURL = () => undefined
  const define = (name: string, descriptor: PropertyDescriptor): void => {
    Object.defineProperty(HTMLVideoElement.prototype, name, { configurable: true, ...descriptor })
  }
  define('src', { set(this: HTMLVideoElement) { setTimeout(() => { this.dispatchEvent(new Event('loadeddata')) }, 20) } })
  define('duration', { get: () => 2 * FRAMES / 25 })
  define('readyState', { get: () => 4 })
  define('seeking', { get: () => false })
  define('currentTime', { get: () => (performance.now() / 1_000) % (2 * FRAMES / 25), set: () => undefined })
  define('play', { value: () => Promise.resolve() })
  define('pause', { value: () => undefined })
  define('load', { value: () => undefined })
})

afterEach(async () => {
  setFaceMoving(true)
  cleanup()
  close()
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
  for (const name of ['src', 'duration', 'readyState', 'seeking', 'currentTime', 'play', 'pause', 'load']) {
    Reflect.deleteProperty(HTMLVideoElement.prototype, name)
  }
})

async function show(face: object): Promise<void> {
  act(() => { close = openFace() })
  await pass(0)
  render(<VoiceFacePlace onSetUp={() => undefined} />)
  say(face)
  await pass(400)
}

it('is asked for with the face, and goes with the picture that is shown', async () => {
  await show({ ...FACE, life: true })
  expect(files().filter(name => name === 'life' || name === 'depth')).toEqual(['life', 'depth'])
  expect(painted.lives).toBe(1)
  expect(bitmaps.at(-1)?.closed).toBe(1)
  painted.drawn.length = 0
  await pass(2_000)
  const moments = painted.drawn.filter(one => one !== null)
  expect(moments.length).toBe(painted.drawn.length)
  expect(new Set(moments.map(one => one.n)).size).toBeGreaterThan(30)
  expect(Math.max(...moments.map(one => Math.abs(one.head.yaw)))).toBeGreaterThan(0)
  const pitch = Math.max(...moments.map(one => one.head.pitch))
  painted.drawn.length = 0
  faceNods()
  await pass(400)
  expect(Math.max(...painted.drawn.map(one => one?.head.pitch ?? 0))).toBeGreaterThan(pitch + 0.02)
})

it('rests with its clip while its box is not laid out, and goes on where it was', async () => {
  const lay = (px: number): void => {
    width = px
    for (const changed of [...observers]) changed()
  }
  const paused = vi.spyOn(HTMLVideoElement.prototype, 'pause')
  await show(FACE)
  const canvas = document.querySelector('canvas')
  const before = [painted.painters, asked.length]
  paused.mockClear()
  lay(0)
  await pass(200)
  expect(paused).toHaveBeenCalled()
  painted.drawn.length = 0
  await pass(3_000)
  expect(painted.drawn).toHaveLength(0)

  const played = vi.spyOn(HTMLVideoElement.prototype, 'play')
  lay(400)
  await pass(500)
  expect(played).toHaveBeenCalled()
  expect(painted.drawn.length).toBeGreaterThan(5)
  expect([painted.painters, asked.length]).toEqual(before)
  expect(document.querySelector('canvas')).toBe(canvas)
})

it('may come later, and nothing is loaded again for it', async () => {
  await show(FACE)
  expect(files()).not.toContain('life')
  expect(painted.drawn.length).toBeGreaterThan(5)
  expect(painted.drawn.every(one => one === null)).toBe(true)
  say({ ...FACE, life: true })
  await pass(300)
  expect(painted.drawn.at(-1)).not.toBeNull()
  expect(painted.painters).toBe(1)
  for (const name of ['idle', 'life', 'depth']) expect(files().filter(one => one === name), name).toHaveLength(1)
})

it.each([
  ['a file that is gone', () => { life = null }],
  ['one of another version', () => { life = { ...LIFE, format: 2 } }],
  ['one of another clip', () => { life = { ...LIFE, frames: FRAMES + 1 } }],
  ['a browser that does not take the shader', () => { painted.able = false }],
  ['a wish for less movement', () => { reduced = true }],
])('leaves the face as its clip has it with %s', async (_what, spoil) => {
  spoil()
  await show({ ...FACE, life: true })
  await pass(500)
  expect(painted.drawn.length).toBeGreaterThan(0)
  expect(painted.drawn.every(one => one === null)).toBe(true)
  faceNods()
  await pass(100)
  expect(painted.drawn.every(one => one === null)).toBe(true)
})

it.each([
  ['an eye behind the nose at the right', 'right', true],
  ['one there at the left', 'left', false],
  ['both eyes to be seen', undefined, false],
])('tells whether the mouth is in the lower right corner: a face with %s', async (_what, hidden, isThere) => {
  life = { ...LIFE, eyes: { rows: Array.from({ length: 36 * FRAMES }, () => 5_000), gaze: [0, 0, 0], blink: true, wink: null, hidden } }
  // It holds even where nothing is to move.
  reduced = true
  await show({ ...FACE, life: true })
  expect([...getMouthsAtRight()]).toEqual(isThere ? [FACE.id] : [])
  noteMouth(FACE.id, null)
})

it('can be switched off in the settings, and on again, for as long as there is a face that can do it', async () => {
  const box = (): HTMLInputElement | null => screen.queryByRole<HTMLInputElement>('checkbox', { name: 'Live movement' })
  /** It is folded away with full screen. */
  const unfold = (): void => { act(() => { fireEvent.click(screen.getByRole('button', { name: /full screen$/i })) }) }
  const settings = render(<VoiceFaceSettings engines={null} />)
  await pass(20)
  unfold()
  expect(box()).toBeNull()
  settings.unmount()

  faces = [FACE, { ...FACE, id: 'bbbbbbbbbbbb', life: true }]
  await show({ ...FACE, life: true })
  render(<VoiceFaceSettings engines={null} />)
  await pass(20)
  unfold()
  expect(box()?.checked).toBe(true)
  expect(painted.drawn.at(-1)).not.toBeNull()
  act(() => { fireEvent.click(screen.getByRole('checkbox', { name: 'Live movement' })) })
  await pass(100)
  expect([box()?.checked, painted.drawn.at(-1)]).toEqual([false, null])
  expect(localStorage.getItem('voice.face-moving')).toBe('off')
  act(() => { fireEvent.click(screen.getByRole('checkbox', { name: 'Live movement' })) })
  await pass(100)
  expect(painted.drawn.at(-1)).not.toBeNull()
  // Nothing was loaded again for it.
  expect(painted.painters).toBe(1)
})

it('stops by itself while the computer takes too long for a picture of the screen, and comes back when it is fast enough again', async () => {
  let frameMs = 16
  vi.stubGlobal('requestAnimationFrame', (handler: (at: number) => void) => setTimeout(() => { handler(performance.now()) }, frameMs))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(id) })
  const lines = vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  const steps = (): string[] => lines.mock.calls.flat().map(String).filter(line => line.startsWith('voice face: step')).map(line => line.slice(12, 18))
  await show({ ...FACE, life: true })
  await pass(20_000)
  expect([steps(), painted.drawn.at(-1) === null]).toEqual([[], false])
  frameMs = 90
  await pass(15_000)
  expect([steps(), painted.drawn.at(-1)]).toEqual([['step 1', 'step 2'], null])
  frameMs = 16
  await pass(130_000)
  expect(steps()).toEqual(['step 1', 'step 2', 'step 1', 'step 0'])
  expect(painted.drawn.at(-1)).not.toBeNull()
  // It is the same drawing all along.
  expect(painted.painters).toBe(1)
  lines.mockRestore()
})
