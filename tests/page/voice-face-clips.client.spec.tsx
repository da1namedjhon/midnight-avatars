// @vitest-environment jsdom
// The clips of a face with moods on the page, with a browser the test plays: when they
// are fetched and which of them play, one that does not load, a face without moods, what
// becomes of them behind another view and without the graphics, what is given back, and the
// way of a sentence's mood from the host's event to the request for its pictures. Then the same face in HD: that only desktop full screen has it, that
// something is always shown on the way there and back, and that whatever came for it goes
// away again, also in the middle of loading. And in Light mode on the phone: that it is the
// small clip alone, whole although the line loses some of it, with the mouth laid over it, and
// that a PC with that setting asks for the very same things as without. How two clips are kept in step, and one takes
// the place of the same one in another size, has its own spec.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeFaceFull, getFaceFull, openFaceFull } from '../../page/voice-face-full.ts'
import { faceThinks, openFace, pageFace, THINK_MS } from '../../page/voice-face.ts'
import { VoiceFacePlace } from '../../page/VoiceFace.tsx'
import { parseHostEvent } from '../../page/voice-live-host.ts'
import { createKokoroVoice, createLiveOutput } from '../../page/voice-live-output.ts'
import type { LiveOutput } from '../../page/voice-live-output.ts'
import { encodeWav } from '../../page/voice-local.ts'
import { DEFAULT_VOICE_SETTINGS, loadVoiceSettings, saveVoiceSettings } from '../../page/voice-settings.ts'

/** Which picture went to which place, and what was drawn. */
const painted = vi.hoisted(() => ({
  rests: [] as { place: number; picture: unknown }[],
  /** What is in the two places now. */
  places: [null, null] as [unknown, unknown],
  shares: [] as number[],
  /** Pictures of speech, and of closed eyes with the width of the picture their place is in. */
  speech: [] as unknown[],
  lids: [] as { picture: unknown; width: number }[],
  /** Drawings of a place that had been given back. */
  blank: 0,
  closed: 0,
  /** Where each picture of speech belongs, how much of it was seen, and which painters were for mouths. */
  patches: [] as unknown[],
  speaking: [] as number[],
  mouths: [] as boolean[],
}))
const remote = vi.hoisted(() => ({ on: false }))
vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => remote.on, isRemoteHostname: () => true }))
vi.mock('../../page/voice-face-paint.ts', () => ({
  createFacePainter: (_canvas: unknown, material: { rest: unknown; lids: unknown; face: { width: number } }, isMouth = false) => {
    painted.mouths.push(isMouth)
    painted.places = [material.rest, null]
    if (material.lids !== null) painted.lids.push({ picture: material.lids, width: material.face.width })
    let emptied: number | null = null
    return {
      speech: (picture: unknown, patch: unknown) => {
        painted.speech.push(picture)
        painted.patches.push(patch)
      },
      rest: (place: 0 | 1, picture: unknown) => {
        painted.rests.push({ place, picture })
        painted.places[place] = picture
        if (emptied === place) emptied = null
      },
      empty: (place: 0 | 1) => {
        painted.places[place] = null
        emptied = place
      },
      lids: (picture: unknown, _at: unknown, width: number) => { painted.lids.push({ picture, width }) },
      draw: ({ speaking }: { speaking: number }, share: number) => {
        painted.speaking.push(speaking)
        painted.shares.push(share)
        if (emptied === (share === 1 ? 1 : 0) || (share > 0 && share < 1 && emptied !== null)) painted.blank += 1
      },
      close: () => { painted.closed += 1 },
    }
  },
}))

const FACE = { id: 'aaaaaaaaaaaa', kind: 'video', width: 640, height: 640, frames: 100 }
const LENGTH_S = 8

/** Every video element there was, with the clip it was given. */
let clips: { readonly video: HTMLVideoElement; readonly name: string }[]
let asked: string[]
let face: Record<string, unknown>
/** Addresses that answer with nothing, or with a file no browser plays, or with a clip of another length. */
let missing: string[]
let broken: string[]
let other: string[]
let revoked: string[]
/** Addresses whose answer does not come, until the request is given up. */
let slow: string[]
/** The requests that were given up. */
let dropped: string[]
/** Every bitmap there was, by what it was made from. */
let bitmaps: Bitmap[]
/** Clips that do not get to where they are sent. */
let stuck: string[]
/** How large the box is that the face is drawn in, in pixels of the screen. */
let boxed: number
/** Have the page see that this is another size now. */
let resized: Set<() => void>
let reduced: boolean
/** What was asked of the service about HD. */
let wished: unknown[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
let close: () => void

const record = (header: object): Uint8Array<ArrayBuffer> => {
  const text = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(8 + text.length)
  new DataView(bytes.buffer).setUint32(0, text.length, true)
  bytes.set(text, 8)
  return bytes
}
/** What a request brings is read outside the test's clock. */
const arrive = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => { setImmediate(resolve) })
}
const pass = async (ms: number): Promise<void> => {
  await act(async () => {
    await arrive()
    for (let left = ms; left > 0; left -= 25) {
      await vi.advanceTimersByTimeAsync(Math.min(25, left))
      await arrive()
    }
  })
}
/** What a file is called here: its mood, or what else it is, and whether it is the HD one. */
const nameOf = (url: string): string => {
  const query = new URLSearchParams(url.split('?')[1])
  const name = query.get('name')
  return `${name === null || name === 'idle' ? query.get('mood') ?? 'neutral' : name}${query.get('hd') === '1' ? ' hd' : ''}`
}
const playing = (): string[] => clips.filter(({ video }) => !video.paused).map(({ name }) => name)
const files = (): string[] => asked.filter(line => line.includes('name=idle')).map(nameOf)

function answer(url: string): Response {
  asked.push(url)
  if (url.startsWith('/voice-face/stream')) return new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } }))
  if (url === '/voice/tts') return new Response(encodeWav(new Float32Array(8_000), 16_000))
  if (url.startsWith('/voice-face/file')) return missing.includes(nameOf(url)) ? new Response('', { status: 404 }) : new Response(nameOf(url))
  return Response.json({ shown: true, state: 'off', message: '', selected: FACE.id, faces: [face], preparing: null, problem: '' })
}

class Bitmap {
  closed = 0
  constructor(readonly name: string) {}
  close(): void { this.closed += 1 }
}

/** A picture taken out of a clip, with the time it belongs to. */
class Picture {
  readonly timestamp: number
  constructor(readonly clip: HTMLVideoElement) { this.timestamp = Math.floor(clip.currentTime * 25) * 40_000 }
  close(): void {}
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] })
  clips = []
  asked = []
  missing = []
  broken = []
  other = []
  revoked = []
  slow = []
  dropped = []
  bitmaps = []
  stuck = []
  boxed = 1_000
  resized = new Set()
  remote.on = false
  reduced = false
  wished = []
  stream = null
  close = () => undefined
  face = { ...FACE, moods: ['smile', 'thinking', 'concerned', 'surprised', 'amused'] }
  painted.rests.length = 0
  painted.shares.length = 0
  painted.speech.length = 0
  painted.lids.length = 0
  for (const list of [painted.patches, painted.speaking, painted.mouths]) list.length = 0
  painted.blank = 0
  painted.closed = 0
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url === '/voice-face/hd') wished.push(JSON.parse(init?.body as string))
    const given = answer(url)
    if (!url.startsWith('/voice-face/file') || !slow.includes(nameOf(url))) return Promise.resolve(given)
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        dropped.push(nameOf(url))
        reject(new DOMException('given up', 'AbortError'))
      })
    })
  }))
  vi.stubGlobal('VideoFrame', Picture)
  vi.stubGlobal('ImageBitmap', Bitmap)
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const bitmap = new Bitmap(await blob.text())
    bitmaps.push(bitmap)
    return bitmap
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly changed: () => void) {}
    observe(): void {
      resized.add(this.changed)
      this.changed()
    }

    disconnect(): void { resized.delete(this.changed) }
  })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced, addEventListener: () => undefined, removeEventListener: () => undefined }))
  for (const side of ['clientWidth', 'clientHeight']) Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => boxed })
  // A browser that gives the desktop at once, and takes it back at once.
  let shown: Element | null = null
  const turn = (to: Element | null): Promise<void> => {
    shown = to
    document.dispatchEvent(new Event('fullscreenchange'))
    return Promise.resolve()
  }
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => shown })
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: () => turn(null) })
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value(this: HTMLElement) { return turn(this) } })
  const names = new Map<string, string>()
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const address = `blob:${names.size}`
    names.set(address, '')
    void blob.text().then((name) => { names.set(address, name) })
    return address
  })
  URL.revokeObjectURL = vi.fn((address: string) => { revoked.push(names.get(address) ?? '') })
  // A video whose clock is the test's, as far as this page uses one.
  const state = new WeakMap<HTMLVideoElement, { at: number; since: number | null; rate: number }>()
  const of = (video: HTMLVideoElement): { at: number; since: number | null; rate: number } => {
    const held = state.get(video) ?? { at: 0, since: null, rate: 1 }
    state.set(video, held)
    return held
  }
  const at = (video: HTMLVideoElement): number => {
    const { at, since, rate } = of(video)
    return (at + (since === null ? 0 : (performance.now() - since) / 1_000 * rate)) % LENGTH_S
  }
  /** Put its clock to another place or another speed, whether it runs or not. */
  const set = (video: HTMLVideoElement, change: { at?: number; rate?: number }): void => {
    const held = of(video)
    Object.assign(held, { at: at(video), ...change, since: held.since === null ? null : performance.now() })
  }
  const define = (name: string, descriptor: PropertyDescriptor): void => {
    Object.defineProperty(HTMLVideoElement.prototype, name, { configurable: true, ...descriptor })
  }
  define('src', {
    set(this: HTMLVideoElement, address: string) {
      setTimeout(() => {
        const name = names.get(address) ?? ''
        clips.push({ video: this, name })
        this.dispatchEvent(new Event(broken.includes(name) ? 'error' : 'loadeddata'))
      }, 20)
    },
  })
  define('duration', { get(this: HTMLVideoElement) { return other.includes(clips.find(({ video }) => video === this)?.name ?? '') ? 5 : LENGTH_S } })
  define('readyState', { get: () => 4 })
  define('seeking', { get(this: HTMLVideoElement) { return stuck.includes(clips.find(({ video }) => video === this)?.name ?? '') } })
  define('paused', { get(this: HTMLVideoElement) { return of(this).since === null } })
  define('currentTime', {
    get(this: HTMLVideoElement) { return at(this) },
    set(this: HTMLVideoElement, to: number) { set(this, { at: to }) },
  })
  define('playbackRate', {
    get(this: HTMLVideoElement) { return of(this).rate },
    set(this: HTMLVideoElement, rate: number) { set(this, { rate }) },
  })
  define('play', { value(this: HTMLVideoElement) { of(this).since ??= performance.now(); return Promise.resolve() } })
  define('pause', { value(this: HTMLVideoElement) { Object.assign(of(this), { at: at(this), since: null }) } })
  define('load', { value: () => undefined })
})

afterEach(async () => {
  faceThinks(false)
  act(() => { closeFaceFull() })
  await pass(50)
  expect(getFaceFull()).toBeNull()
  expect(painted.blank).toBe(0)
  cleanup()
  close()
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const name of ['src', 'duration', 'readyState', 'seeking', 'paused', 'currentTime', 'playbackRate', 'play', 'pause', 'load']) {
    Reflect.deleteProperty(HTMLVideoElement.prototype, name)
  }
  for (const name of ['clientWidth', 'clientHeight', 'requestFullscreen']) Reflect.deleteProperty(HTMLElement.prototype, name)
  for (const name of ['fullscreenElement', 'exitFullscreen']) Reflect.deleteProperty(document, name)
})

/** Show the face, and let its clips come. */
async function show(ms = 1_000): Promise<void> {
  act(() => { close = openFace() })
  await pass(0)
  // Not before: the page's face is one for the whole file, and knows the one of the test before until then.
  render(<VoiceFacePlace onSetUp={() => undefined} />)
  stream?.enqueue(record({ type: 'hello', stream: 'one' }))
  stream?.enqueue(record({ type: 'state', shown: true, state: 'ready', message: '', face }))
  await pass(ms)
}

/** The browser takes the graphics away. */
const lose = (): void => { act(() => { document.querySelector('canvas')?.dispatchEvent(new Event('webglcontextlost')) }) }

/** The clips of a face with every mood, in the order they are fetched in. */
const SMALL = ['neutral', 'thinking', 'smile', 'concerned', 'surprised', 'amused']

describe('the clips of the moods', () => {
  it('are fetched one after the other once the face is there, and stand still until they are worn', async () => {
    await show(25)
    // The face is drawn before a second clip was as much as asked for.
    expect(document.querySelector('canvas')).not.toBeNull()
    expect(files()).toEqual(['neutral', 'thinking'])
    await pass(200)
    expect(files()).toEqual(SMALL)
    expect(playing()).toEqual(['neutral'])

    faceThinks(true)
    await pass(THINK_MS + 1_500)
    expect(playing()).toEqual(['thinking'])
    faceThinks(false)
    await pass(1_500)
    expect(playing()).toEqual(['neutral'])
    // In between both were seen.
    expect(painted.shares.some(share => share > 0.3 && share < 0.7)).toBe(true)
    expect(painted.shares.at(-1)).toBe(0)
  })

  it('go away with the face, every one of them', async () => {
    await show()
    faceThinks(true)
    await pass(THINK_MS + 1_000)
    cleanup()
    expect(playing()).toEqual([])
    expect([...revoked].sort()).toEqual([...SMALL].sort())
    expect(painted.closed).toBe(1)
  })

  it('are kept when the browser takes the graphics away: the face is drawn anew at once, or when somebody sees the page again', async () => {
    await show()
    const first = document.querySelector('canvas')
    lose()
    await pass(1_000)
    expect([painted.mouths.length, painted.closed, document.querySelector('canvas') === first]).toEqual([2, 1, false])
    expect([files(), playing()]).toEqual([SMALL, ['neutral']])

    await pass(5_000)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    lose()
    await pass(60_000)
    expect([painted.mouths.length, playing()]).toEqual([2, []])
    hidden.mockRestore()
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await pass(200)
    expect([painted.mouths.length, files(), playing()]).toEqual([3, SMALL, ['neutral']])
  })

  const size = (to: number): void => {
    boxed = to
    act(() => { for (const changed of resized) changed() })
  }

  it.each([['with moods', {}], ['without', { moods: [] }]])('all stand still behind another view, and go on when that is left: a face %s', async (_what, change) => {
    face = { ...face, ...change }
    await show()
    for (const ms of [500, 510, 520, 530]) {
      size(0)
      await pass(ms)
      expect(playing()).toEqual([])
      size(1_000)
      await pass(ms)
      expect(playing()).toEqual(['neutral'])
    }
    expect(painted.mouths).toHaveLength(1)
  })

  it('are there again when the graphics went away behind another view, as soon as that is left', async () => {
    await show()
    size(0)
    lose()
    await pass(10_000)
    expect([painted.mouths.length, playing()]).toEqual([2, []])
    size(1_000)
    await pass(200)
    expect([painted.mouths.length, playing(), document.querySelector('canvas')?.style.visibility]).toEqual([2, ['neutral'], ''])
  })

  it.each([
    ['is not there', () => { missing = ['smile'] }],
    ['cannot be played', () => { broken = ['smile'] }],
    ['is not the same clip', () => { other = ['smile'] }],
  ])('that %s is a mood the face does not have, and the others are as they were', async (_what, spoil) => {
    spoil()
    await show()
    expect(files()).toEqual(SMALL)
    const said = (mood: 'smile' | 'concerned'): ReturnType<typeof pageFace.follow> =>
      pageFace.follow(Promise.resolve(encodeWav(new Float32Array(1_600), 16_000)), { mood, before: () => undefined })
    said('smile')
    said('concerned')
    await pass(10)
    const sent = asked.filter(line => line.startsWith('/voice-face/speak')).map(line => new URLSearchParams(line.split('?')[1]))
    expect(sent.map(query => [query.get('from'), query.get('mood')])).toEqual([['neutral', 'neutral'], ['neutral', 'concerned']])
    pageFace.cancel()
  })

  it('are not asked for when the face has none, and its one clip is drawn as it plays', async () => {
    face = FACE
    await show()
    faceThinks(true)
    await pass(THINK_MS + 1_000)
    expect(files()).toEqual(['neutral'])
    expect(painted.rests.length).toBeGreaterThan(10)
    // The video itself, in the one place, as ever.
    expect(painted.rests.every(({ place, picture }) => place === 0 && picture === clips[0]?.video)).toBe(true)
    expect(painted.shares.every(share => share === 0)).toBe(true)
  })

  it('are left alone by a browser that cannot tell a picture’s number', async () => {
    vi.stubGlobal('VideoFrame', undefined)
    Reflect.deleteProperty(window, 'VideoFrame')
    await show()
    expect(files()).toEqual(['neutral'])
    vi.stubGlobal('VideoFrame', Picture)
  })

  it('are worn where less movement is asked for as well, and nothing is drawn once the face is calm again', async () => {
    reduced = true
    await show()
    expect(files()).toEqual(SMALL)
    const drawings = async (ms: number): Promise<number> => {
      const before = painted.shares.length
      await pass(ms)
      return painted.shares.length - before
    }
    expect(await drawings(2_000)).toBe(0)
    const piece = pageFace.follow(Promise.resolve(encodeWav(new Float32Array(16_000), 16_000)), { mood: 'smile', before: () => undefined })
    await pass(100)
    const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
    const clock = { currentTime: 0, state: 'running' }
    cue.onStart(clock, 0)
    clock.currentTime = 0.5
    await pass(1_500)
    expect(playing()).toEqual(['smile'])
    cue.onEnd()
    piece.drop()
    await pass(8_000)
    // It wore off to the end, although nothing else moves.
    expect(playing()).toEqual(['neutral'])
    expect(await drawings(2_000)).toBe(0)
  })
})

describe('a face that is there in HD', () => {
  const HD = SMALL.map(name => `${name} hd`)
  /** As `kept` has them. */
  const ALL_SMALL = [...SMALL].sort()
  const go = async (way: 'page' | 'desktop' | null, ms = 2_500): Promise<void> => {
    act(() => {
      if (way === null) closeFaceFull()
      else openFaceFull('face', way)
    })
    await pass(ms)
  }
  /** Which clip is seen. */
  const seen = (): string | undefined => {
    const picture = painted.places[painted.shares.at(-1) === 1 ? 1 : 0]
    if (picture instanceof Bitmap) return picture.name
    return picture instanceof Picture ? clips.find(({ video }) => video === picture.clip)?.name : undefined
  }
  const side = (): number | undefined => document.querySelector('canvas')?.width
  /** The addresses of clips that are still held. */
  const kept = (): string[] => {
    const left = clips.map(({ name }) => name)
    for (const name of revoked) left.splice(left.indexOf(name), 1)
    return left.sort()
  }

  beforeEach(() => { face = { ...face, hd: true } })

  it('is there on the desktop only: there it has its files and its pictures, and neither before nor after, on a canvas as large', async () => {
    boxed = 3_000
    await show()
    expect([files(), wished, side()]).toEqual([SMALL, [], 1_920])
    asked.length = 0

    await go('desktop')
    expect(files()).toEqual(HD)
    expect(wished).toEqual([{ stream: 'one', hd: true }])
    expect([side(), seen(), playing()]).toEqual([1_920, 'neutral hd', ['neutral hd']])
    faceThinks(true)
    await pass(THINK_MS + 1_500)
    expect([seen(), playing()]).toEqual(['thinking hd', ['thinking hd']])
    faceThinks(false)
    await pass(1_500)

    asked.length = 0
    await go(null)
    expect(wished.at(-1)).toEqual({ stream: 'one', hd: false })
    expect([side(), seen(), playing()]).toEqual([1_920, 'neutral', ['neutral']])
    // The small ones were there all along, and every large one is gone.
    expect([files(), kept()]).toEqual([[], ALL_SMALL])
    faceThinks(true)
    await pass(THINK_MS + 1_500)
    expect(seen()).toBe('thinking')
  })

  it('stays when fewer pictures of the lips are chosen, goes when the PC does not keep up with it, and comes back when all are chosen', async () => {
    boxed = 3_000
    const choose = async (lipPictures: 'auto' | 'all' | 'fewer'): Promise<void> => {
      act(() => { saveVoiceSettings(window.localStorage, { ...DEFAULT_VOICE_SETTINGS, lipPictures }) })
      await pass(2_500)
    }
    await show()
    await go('desktop')
    expect([seen(), wished]).toEqual(['neutral hd', [{ stream: 'one', hd: true }]])
    await choose('fewer')
    expect([seen(), wished.length]).toEqual(['neutral hd', 1])
    const quick = window.requestAnimationFrame
    vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => setTimeout(() => { draw(performance.now()) }, 90))
    await pass(8_000)
    vi.stubGlobal('requestAnimationFrame', quick)
    expect([seen(), wished.at(-1), kept()]).toEqual(['neutral', { stream: 'one', hd: false }, ALL_SMALL])
    await go(null)
    await go('desktop')
    expect([seen(), wished]).toEqual(['neutral', [{ stream: 'one', hd: true }, { stream: 'one', hd: false }]])
    await choose('all')
    expect([seen(), wished.at(-1)]).toEqual(['neutral hd', { stream: 'one', hd: true }])
    await choose('auto')
  })

  it('that comes while the face says something is taken over after that, without a word of it lost', async () => {
    boxed = 3_000
    face = { ...face, hd: false }
    await show()
    await go('desktop')
    const piece = pageFace.follow(Promise.resolve(encodeWav(new Float32Array(16_000 * 7), 16_000)))
    await pass(10)
    const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
    cue.onStart({ currentTime: 0, state: 'running' }, 0)
    face = { ...face, hd: true }
    stream?.enqueue(record({ type: 'state', shown: true, state: 'ready', message: '', face }))
    await pass(50)
    await pass(3_000)
    await pass(50)
    expect([seen(), painted.mouths.length, wished]).toEqual(['neutral', 1, []])
    act(() => { cue.onEnd?.() })
    await pass(1_500)
    await pass(3_000)
    expect([seen(), painted.mouths.length, wished]).toEqual(['neutral hd', 2, [{ stream: 'one', hd: true }]])
    pageFace.cancel()
  })

  it('is as large as the box needs, and no larger', async () => {
    boxed = 1_200
    await show()
    await go('desktop')
    expect(side()).toBe(1_200)
  })

  it('is on a smaller canvas in the page of the phone, and on a large one in full screen there', async () => {
    remote.on = true
    boxed = 3_000
    await show()
    expect(side()).toBe(768)
    await go('page')
    expect(side()).toBe(1_920)
    await go(null)
    expect(side()).toBe(768)
  })

  it('fetches and asks nothing for the page view, though its canvas is large there, but does so when that goes over to the desktop', async () => {
    boxed = 3_000
    await show()
    asked.length = 0
    await go('page')
    expect([files(), wished, side(), seen()]).toEqual([[], [], 1_920, 'neutral'])
    await go('desktop')
    expect([files(), side(), seen()]).toEqual([HD, 1_920, 'neutral hd'])
    await go('page')
    expect([wished.length, side(), seen(), kept()]).toEqual([2, 1_920, 'neutral', ALL_SMALL])
    await go(null)
    expect(side()).toBe(1_920)
  })

  it('is there again after the browser has taken the graphics away, and was given back before it was asked for once more', async () => {
    await show()
    await go('desktop')
    lose()
    await go('desktop')
    expect([seen(), playing(), painted.mouths.length, painted.closed]).toEqual(['neutral hd', ['neutral hd'], 2, 1])
    expect(wished).toEqual([true, false, true].map(hd => ({ stream: 'one', hd })))
    expect(kept()).toEqual([...SMALL, ...HD].sort())
  })

  it('is not begun anew under speech, however long its clip takes to get to its place there on a busy PC, but is after that', async () => {
    await show()
    await go('desktop')
    const piece = pageFace.follow(Promise.resolve(encodeWav(new Float32Array(16_000 * 7), 16_000)))
    await pass(10)
    const sent = new URLSearchParams(asked.find(line => line.startsWith('/voice-face/speak'))?.split('?')[1])
    const [job, base] = [Number(sent.get('job')), Number(sent.get('base'))]
    const clock = { currentTime: 0, state: 'running' }
    const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
    cue.onStart(clock, 0)
    stuck = ['neutral hd']
    for (let n = 0; n < 175; n += 1) {
      stream?.enqueue(record({ type: 'frame', job, n, base: (base + n) % 200 }))
      clock.currentTime = n / 25
      await pass(40)
    }
    expect([painted.speaking.at(-1), painted.mouths.length, painted.closed]).toEqual([1, 1, 0])
    act(() => { cue.onEnd?.() })
    // It is told to play first, which the small one under it is not.
    await pass(3_000)
    expect([painted.mouths.length, playing()]).toEqual([1, ['neutral hd']])
    await pass(3_000)
    expect([painted.mouths.length, painted.closed]).toEqual([2, 1])
    stuck = []
    pageFace.cancel()
  })

  it.each([
    ['has no HD', { hd: false }],
    ['is from a server that does not know of it', { hd: undefined }],
  ])('that %s has its small pictures on the desktop, on a large canvas', async (_what, change) => {
    boxed = 3_000
    face = { ...face, ...change }
    await show()
    asked.length = 0
    await go('desktop')
    expect([asked.filter(line => line.includes('hd')), wished, side(), seen()]).toEqual([[], [], 1_920, 'neutral'])
    await go(null)
    expect(side()).toBe(1_920)
  })

  it('shows the small clips until the large ones are there', async () => {
    slow = ['neutral hd']
    await show()
    const before = painted.shares.length
    await go('desktop', 5_000)
    expect([seen(), playing(), painted.shares.length > before + 100]).toEqual(['neutral', ['neutral'], true])
  })

  it.each([
    ['is not there', () => { missing = ['neutral hd', 'smile hd'] }],
    ['cannot be played', () => { broken = ['neutral hd', 'smile hd'] }],
    ['is not the same clip', () => { other = ['neutral hd', 'smile hd'] }],
  ])('keeps the small clip where the large one %s, and has the others', async (_what, spoil) => {
    await show()
    spoil()
    await go('desktop')
    expect(seen()).toBe('neutral')
    expect(kept()).toEqual([...SMALL, ...HD.filter(name => name !== 'neutral hd' && name !== 'smile hd')].sort())
    faceThinks(true)
    await pass(THINK_MS + 1_500)
    expect(seen()).toBe('thinking hd')
    faceThinks(false)
    await go(null)
    expect([seen(), kept()]).toEqual(['neutral', ALL_SMALL])
  })

  it('gives up what is on its way when the desktop is left, and can go there again', async () => {
    slow = ['thinking hd']
    await show()
    await go('desktop', 800)
    expect(files().at(-1)).toBe('thinking hd')
    await go(null)
    expect([dropped, files().includes('smile hd'), kept(), seen()]).toEqual([['thinking hd'], false, ALL_SMALL, 'neutral'])
    slow = []
    await go('desktop')
    expect(seen()).toBe('neutral hd')
  })

  it('leaves nothing behind however often and quickly it goes to and fro', async () => {
    await show()
    for (const ms of [0, 10, 30, 60, 200, 450, 700]) {
      await go('desktop', ms)
      await go(null, ms)
    }
    await pass(3_000)
    expect([seen(), playing(), kept(), painted.closed]).toEqual(['neutral', ['neutral'], ALL_SMALL, 0])
    expect(wished.at(-1)).toEqual({ stream: 'one', hd: false })
  })

  it.each([
    ['while a clip is on its way', ['smile hd'], 800],
    ['once all of it is there', [], 2_500],
  ])('takes everything with it when it goes away %s', async (_when, late, ms) => {
    slow = late
    await show()
    await go('desktop', ms)
    cleanup()
    await pass(100)
    expect([dropped, playing(), kept(), painted.closed]).toEqual([late, [], [], 1])
    expect(wished.at(-1)).toEqual({ stream: 'one', hd: false })
  })

  it('and was made from one picture has that and its eyelids in the other size, and back', async () => {
    const lids = { x: 200, y: 300, width: 200, height: 60, count: 4 }
    face = {
      ...FACE, kind: 'image', frames: 1, moods: [], hd: true,
      lids, hdLids: { x: 600, y: 900, width: 600, height: 180, count: 4 },
    }
    await show()
    expect(painted.lids.map(({ width }) => width)).toEqual([640])
    await go('desktop')
    expect(asked.filter(line => line.includes('hd=1')).map(nameOf)).toEqual(['picture hd', 'lids hd'])
    expect(seen()).toBe('picture hd')
    expect(painted.lids.at(-1)).toEqual({ picture: expect.objectContaining({ name: 'lids hd' }) as unknown, width: 1_920 })
    await go(null)
    expect([seen(), painted.lids.at(-1)?.width]).toEqual(['picture', 640])
    // The small ones are kept for the next time, until the face goes.
    expect(bitmaps.map(({ name, closed }) => `${name} ${closed}`).sort()).toEqual(['lids 0', 'lids hd 1', 'picture 0', 'picture hd 1'])
    cleanup()
    expect(bitmaps.every(({ closed }) => closed === 1)).toBe(true)
  })

  it('has its clip in HD where less movement is asked for, or no picture can be told from another', async () => {
    reduced = true
    await show()
    await go('desktop')
    // With its moods, which are worn there as well.
    expect([files().slice(SMALL.length, SMALL.length + 1), seen()]).toEqual([['neutral hd'], 'neutral hd'])
    await go(null)
    cleanup()
    close()
    reduced = false
    asked.length = 0
    vi.stubGlobal('VideoFrame', undefined)
    Reflect.deleteProperty(window, 'VideoFrame')
    await show()
    await go('desktop')
    // Nothing could tell when the two show the same picture.
    expect([files(), wished.at(-1)]).toEqual([['neutral'], { stream: 'one', hd: true }])
    vi.stubGlobal('VideoFrame', Picture)
  })
})

describe('a face in Light mode', () => {
  const LIGHT = '0123456789abcdef'
  const small = (name: string): string => `/voice-face/file?id=${FACE.id}&name=${name}&light=${LIGHT}`
  const turn = async (lightMode: boolean): Promise<void> => {
    act(() => { saveVoiceSettings(localStorage, { ...loadVoiceSettings(localStorage), lightMode }) })
    await pass(0)
  }
  /** What the server says as the stream opens. */
  const greet = async (light: boolean): Promise<void> => {
    stream?.enqueue(record({ type: 'hello', stream: 'one', ...light ? { light } : {} }))
    stream?.enqueue(record({ type: 'state', shown: true, state: 'ready', message: '', face }))
    await pass(500)
  }
  const begin = async (light: boolean): Promise<void> => {
    act(() => { close = openFace() })
    await pass(0)
    render(<VoiceFacePlace onSetUp={() => undefined} />)
    await greet(light)
  }
  /** A small clip of three pieces and a bit, and of which requests for it are lost. */
  const CLIP = 'c'.repeat(8_192 * 3 + 100)
  let lost: number[]
  beforeEach(() => {
    lost = []
    face = { ...face, hd: true, life: true, light: LIGHT }
    const known = fetch
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (!url.startsWith(small('idle'))) return known(url, init)
      asked.push(url)
      if (lost.includes(asked.filter(one => one.startsWith(small('idle'))).length)) return Promise.reject(new TypeError('lost'))
      const query = new URLSearchParams(url.split('?')[1])
      const from = Number(query.get('from'))
      return Promise.resolve(new Response(CLIP.slice(from, from + Number(query.get('bytes')))))
    })
  })
  afterEach(() => { localStorage.clear() })
  /** The files of the face, and those with which it is moved live. */
  const fetched = (): string[] => asked.filter(line => line.startsWith('/voice-face/file') && !isLife(line))
  const isLife = (line: string): boolean => ['life', 'depth'].includes(nameOf(line))

  it('has its small clip and no other, although the line loses some of it, and what moves it live after that', async () => {
    remote.on = true
    lost = [2, 5]
    await turn(true)
    await begin(true)
    await pass(8_000)
    expect(fetched().every(line => line.startsWith(small('idle')))).toBe(true)
    expect(asked.findIndex(isLife)).toBeGreaterThan(asked.findLastIndex(line => line.startsWith(small('idle'))))
    // The two that were lost are asked for once more.
    for (const at of [0, 1, 2, 3]) expect(fetched()).toContain(`${small('idle')}&from=${at * 8_192}&bytes=8192`)
    expect(clips.map(({ name }) => name === CLIP)).toEqual([true])
    expect([painted.mouths, playing().length, document.querySelectorAll('canvas').length]).toEqual([[true], 1, 1])
    expect([...document.querySelectorAll('img')].map(one => one.getAttribute('src'))).toEqual([small('picture')])
    // It is drawn as it plays, one picture after the other.
    const numbers = painted.rests.map(({ picture }) => (picture as Picture).timestamp / 40_000)
    expect(numbers.slice(1, 40).every((n, at) => n > (numbers[at] ?? 0) && n - (numbers[at] ?? 0) <= 2)).toBe(true)
    faceThinks(true)
    await pass(THINK_MS + 1_000)
    expect(clips).toHaveLength(1)
  })

  it('has the mouth laid over the very picture it was drawn on, and closes it after that', async () => {
    remote.on = true
    await turn(true)
    await begin(true)
    const piece = pageFace.follow(Promise.resolve(encodeWav(new Float32Array(16_000), 16_000)))
    await pass(10)
    const [sent] = asked.filter(line => line.startsWith('/voice-face/speak'))
    const base = Number(new URLSearchParams(sent?.split('?')[1]).get('base'))
    const job = Number(new URLSearchParams(sent?.split('?')[1]).get('job'))
    const clock = { currentTime: 0, state: 'running' }
    let over = false
    const cue = piece.cue({ onStart: () => undefined, onEnd: () => { over = true } })
    // It begins a tenth of a second later.
    await pass(100)
    cue.onStart(clock)
    const jpeg = (n: number): Uint8Array => {
      const head = new TextEncoder().encode(JSON.stringify({ type: 'frame', job, n, base: (base + n) % 200, side: 640, at: [160, 320, 320, 160] }))
      const bytes = new Uint8Array(8 + head.length + 4)
      new DataView(bytes.buffer).setUint32(0, head.length, true)
      new DataView(bytes.buffer).setUint32(4, 4, true)
      bytes.set(head, 8)
      bytes.set([0x52, 0x49, 0x46, 0x46], 8 + head.length)
      return bytes
    }
    painted.speaking.length = 0
    for (let n = 0; n < 24; n += 2) {
      stream?.enqueue(jpeg(n))
      clock.currentTime = n / 25
      await pass(80)
    }
    expect(painted.speech.length).toBeGreaterThan(9)
    expect(painted.patches.every(patch => JSON.stringify(patch) === '{"x":0.25,"y":0.5,"width":0.5,"height":0.25}')).toBe(true)
    expect(painted.speaking.at(-1)).toBe(1)
    expect(clips).toHaveLength(1)
    clock.currentTime = 1
    act(() => { cue.onEnd?.() })
    await pass(300)
    expect([over, painted.speaking.at(-1)]).toEqual([true, 0])
    pageFace.cancel()
  })

  it('made from one picture has the small one', async () => {
    remote.on = true
    face = { ...face, kind: 'image', frames: 1, moods: [], lids: { x: 200, y: 300, width: 200, height: 60, count: 4 } }
    await turn(true)
    await begin(true)
    expect(fetched()).toEqual([small('picture')])
    expect([painted.mouths, painted.lids]).toEqual([[true], []])
  })

  it('comes and goes with the mode, each with its own files, and gives back what the other had', async () => {
    remote.on = true
    await turn(false)
    await begin(false)
    expect([painted.mouths, fetched().some(line => line.includes('light='))]).toEqual([[false], false])
    asked.length = 0
    await turn(true)
    await greet(true)
    expect([painted.mouths, painted.closed, fetched().every(line => line.includes('light='))]).toEqual([[false, true], 1, true])
    expect(playing().every(name => name === CLIP)).toBe(true)
    asked.length = 0
    await turn(false)
    await greet(false)
    expect([painted.mouths, painted.closed, fetched().some(line => line.includes('light='))]).toEqual([[false, true, false], 2, false])
    expect(playing()).toEqual(['neutral'])
  })

  it('is no other on the PC, whatever is stored there, and whenever its small files are made', async () => {
    const requests = async (stored: boolean): Promise<string[]> => {
      localStorage.clear()
      if (stored) localStorage.setItem('voice.settings', JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, lightMode: true }))
      asked.length = 0
      await begin(false)
      const piece = pageFace.follow(Promise.resolve(encodeWav(new Float32Array(1_600), 16_000)))
      await pass(100)
      piece.drop()
      // The small files of another version are no reason to load the face again.
      face = { ...face, light: 'fedcba9876543210' }
      stream?.enqueue(record({ type: 'state', shown: true, state: 'ready', message: '', face }))
      await pass(500)
      cleanup()
      close()
      await pass(100)
      return asked.map(line => line.replace(/(job|base)=\d+/g, '$1='))
    }
    const without = await requests(false)
    expect(await requests(true)).toEqual(without)
    expect(without.filter(line => line.includes('light') || line.includes('part='))).toEqual([])
    expect(without.filter(line => line.includes('name=idle'))).toHaveLength(SMALL.length)
    expect([without.includes('/voice-face/stream?double=1&triple=1'), painted.mouths]).toEqual([true, [false, false]])
  })
})

describe('a sentence of the host', () => {
  it('has its pictures asked for in its mood, and from that of the sentence before it', async () => {
    await show()
    const output: LiveOutput = createLiveOutput(createKokoroVoice((input, init) => fetch(input, init), () => DEFAULT_VOICE_SETTINGS), {
      onSentence: () => undefined, onError: () => undefined, onRefused: () => true, onChange: () => undefined,
    })
    // Nothing is played here; what is prepared is asked for all the same.
    output.hold(true)
    const told = [['Good morning!', 'smile'], ['One test fails.', 'concerned'], ['The rest is fine.', undefined]]
    told.forEach(([text, mood], index) => {
      const event = parseHostEvent('sentence', JSON.stringify({ turn: 1, index, text, source: 'reply', mood }))
      if (event?.type === 'sentence') output.add(event)
    })
    await pass(1_500)
    const sent = asked.filter(line => line.startsWith('/voice-face/speak')).map(line => new URLSearchParams(line.split('?')[1]))
    expect(sent.map(query => [query.get('from'), query.get('mood')])).toEqual([['neutral', 'smile'], ['smile', 'concerned'], ['concerned', 'neutral']])
    output.close()
  })

  // The last one: the page's face is one for the whole file, and has just spoken after this.
  it('begins on a picture that the clip has, however far ahead that is, or how long ago', async () => {
    await show()
    const pictures = LENGTH_S * 25
    const wav = (seconds: number): Promise<ArrayBuffer> => Promise.resolve(encodeWav(new Float32Array(seconds * 16_000), 16_000))
    const now = (): number => (clips[0]?.video.currentTime ?? 0) * 25
    const bases = (): number[] => asked.filter(line => line.startsWith('/voice-face/speak'))
      .map(line => Number(new URLSearchParams(line.split('?')[1]).get('base') ?? NaN))
    const near = (base: number | undefined, wanted: number): void => { expect(Math.abs((base ?? NaN) - wanted)).toBeLessThan(5) }
    pageFace.sound(wav(12), undefined)
    pageFace.follow(wav(1))
    await pass(10)
    near(bases()[0], (now() + 12 * 25) % pictures)
    pageFace.cancel()

    // The server is slow to answer for the sentence before, and this one sounds before it can be sent.
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const quick = fetch
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const answered = await quick(url, init)
      if (url.startsWith('/voice-face/speak')) await promise
      return answered
    })
    const cue = { onStart: () => undefined, onEnd: () => undefined, onRefused: () => undefined }
    pageFace.follow(wav(1))
    await pass(10)
    const late = pageFace.follow(wav(6))
    await pass(10)
    expect(bases()).toHaveLength(2)
    late.cue(cue).onStart({ currentTime: 5, state: 'running' }, 0)
    resolve(undefined)
    await pass(10)
    near(bases()[2], (now() - 5 * 25 + pictures) % pictures)
    pageFace.cancel()
  })
})
