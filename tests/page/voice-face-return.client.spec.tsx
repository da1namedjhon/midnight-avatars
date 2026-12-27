// @vitest-environment jsdom
// The faces when the user comes back to the page: that they move and speak again by themselves after what a browser may do to a
// page that nobody sees, and a PC that has slept to all of it, with a server and a browser that the test plays. Each time on the
// PC, and in Light mode, which only another device has. The watch by itself is in `voice-face-watch.client.spec.ts`.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPanel } from '../../page/shell.tsx'
import { largeFace } from '../../page/voice-face-view.ts'
import { openFace, pageFace } from '../../page/voice-face.ts'
import { VoiceFacePlace } from '../../page/VoiceFace.tsx'
import { encodeWav } from '../../page/voice-local.ts'
import { DEFAULT_VOICE_SETTINGS } from '../../page/voice-settings.ts'

const remote = vi.hoisted(() => ({ on: false }))
vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => remote.on, isRemoteHostname: () => remote.on }))
/** What was drawn of each face, and which of its painters are there. */
const painted = vi.hoisted(() => ({
  made: [] as string[], closed: [] as string[], pictures: {} as Record<string, number | undefined>, draws: {} as Record<string, number>,
  /** Whether the browser has no graphics to give. */
  isWithout: false,
}))
vi.mock('../../page/voice-face-paint.ts', () => ({
  createFacePainter: (_canvas: unknown, { face: { id } }: { face: { id: string } }) => {
    if (painted.isWithout) return null
    painted.made.push(id)
    return {
      speech: () => undefined, empty: () => undefined, lids: () => undefined, live: () => true,
      rest: (_place: number, picture: { timestamp?: number; currentTime?: number }) => {
        painted.pictures[id] = Math.round((picture.timestamp ?? (picture.currentTime ?? 0) * 1e6) / 40_000)
      },
      draw: () => { painted.draws[id] = (painted.draws[id] ?? 0) + 1 },
      close: () => { painted.closed.push(id) },
    }
  },
}))

const NOVA = { id: 'nova', kind: 'video', width: 640, height: 640, frames: 200, name: 'Nova', colour: '#ff8f45', hd: false, moods: [] as string[], light: '0000000000000001' }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', colour: '#b5e0ff' }
const IDA = { ...NOVA, id: 'ida', name: 'Ida', colour: '#ffe08a' }
const ALL = [NOVA, EVE, IDA]

/** What the browser answers `play()` with outside a press: nothing out of the ordinary, a refusal, or no word at all. */
let playing: 'allowed' | 'refused' | 'undecided'
let isPressed: boolean
/** The clips, with how far each is and since when it plays. `isDead` is one whose decoder is gone. */
let clips: { readonly video: HTMLVideoElement; at: number; since: number | null; isDead: boolean }[]
/** Whether a clip that is new gets to have a picture at all. */
let opens: boolean
let asked: string[]
/** Whether the server is there, or takes requests without ever answering them. */
let line: 'up' | 'down' | 'mute'
let hidden: boolean
/** The faces that the server has, and whether the user has them shown. */
let there: readonly typeof NOVA[]
let shown: boolean
let reduced: boolean
let streams: ReadableStreamDefaultController<Uint8Array>[]
let close: () => void

const clipOf = (video: HTMLVideoElement): typeof clips[number] => {
  const clip = clips.find(one => one.video === video)
  if (clip === undefined) throw new Error('no such clip')
  return clip
}
const at = ({ at: from, since }: typeof clips[number]): number => (from + (since === null ? 0 : (performance.now() - since) / 1_000)) % 8
const stop = (clip: typeof clips[number]): void => { Object.assign(clip, { at: at(clip), since: null }) }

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
const record = (header: object): Uint8Array<ArrayBuffer> => {
  const text = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(8 + text.length)
  new DataView(bytes.buffer).setUint32(0, text.length, true)
  bytes.set(text, 8)
  return bytes
}
const isLight = (): boolean => localStorage.getItem('voice.settings')?.includes('"lightMode":true') === true
/** What the server says on a stream that has just been opened. */
const greet = (faces = there): void => {
  const stand = (face: typeof NOVA | undefined): object | null => face === undefined ? null : { face, state: 'ready', message: '' }
  streams.at(-1)?.enqueue(record({ type: 'hello', stream: `s${streams.length}`, double: true, triple: true, ...isLight() ? { light: true } : {} }))
  streams.at(-1)?.enqueue(record({
    type: 'state', shown: true, state: 'ready', message: '', face: faces[0], second: stand(faces[1]), third: stand(faces[2]),
  }))
}
const ping = (): void => { streams.at(-1)?.enqueue(record({ type: 'ping' })) }
const start = async (lightMode: boolean, faces: readonly typeof NOVA[] = ALL): Promise<void> => {
  remote.on = lightMode
  there = faces
  localStorage.setItem('voice.settings', JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, lightMode }))
  act(() => { close = openFace() })
  await pass(0)
  greet()
  await pass(0)
  render(<VoiceFacePlace onSetUp={() => undefined} />)
  await pass(3_000)
}
/** The page goes out of view, and comes back. */
const leave = async (): Promise<void> => {
  hidden = true
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await pass(0)
}
const comeBack = async (ms = 0): Promise<void> => {
  hidden = false
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await pass(ms)
}
const press = async (): Promise<void> => {
  isPressed = true
  act(() => { window.dispatchEvent(new Event('pointerup')) })
  isPressed = false
  await pass(0)
}
const canvases = (): HTMLCanvasElement[] => [...document.querySelectorAll('canvas')].filter(canvas => canvas.closest('[class*="holder"]') !== null)
const lose = (canvas: HTMLCanvasElement | undefined): void => { act(() => { canvas?.dispatchEvent(new Event('webglcontextlost')) }) }
/** Which faces have another picture of their clip after half a second. */
const moving = async (): Promise<string[]> => {
  const before = { ...painted.pictures }
  await pass(500)
  return ALL.map(({ id }) => id).filter(id => painted.pictures[id] !== before[id])
}
/** Say something, and tell whether lips were asked for it. */
const say = async (id: string): Promise<boolean> => {
  const before = asked.length
  const wav = Promise.resolve(encodeWav(new Float32Array(16_000), 16_000))
  const piece = pageFace.follow(wav, { mood: 'neutral', before: () => undefined }, id)
  await pass(1_000)
  const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
  cue.onStart({ currentTime: 0, state: 'running' }, 0)
  await pass(100)
  cue.onEnd()
  await pass(100)
  return asked.slice(before).some(url => url.startsWith('/voice-face/speak'))
}

beforeEach(() => {
  setPanel('voice')
  remote.on = false
  there = ALL
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] })
  ;[asked, clips, streams] = [[], [], []]
  ;[playing, isPressed, opens, line, hidden, shown, reduced] = ['allowed', false, true, 'up', false, true, false]
  Object.assign(painted, { made: [], closed: [], pictures: {}, draws: {}, isWithout: false })
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('ImageBitmap', class { close = (): void => undefined })
  vi.stubGlobal('createImageBitmap', () => Promise.resolve(new ImageBitmap()))
  vi.stubGlobal('VideoFrame', class {
    timestamp: number
    constructor(video: HTMLVideoElement) {
      const clip = clipOf(video)
      if (clip.isDead) throw new Error('no picture')
      this.timestamp = at(clip) * 1e6
    }

    close(): void {}
  })
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push(url)
    if (line === 'down') throw new TypeError('no line')
    if (line === 'mute') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new DOMException('gone', 'AbortError')) })
      })
    }
    if (url.startsWith('/voice-face/stream')) return new Response(new ReadableStream<Uint8Array>({ start: (to) => { streams.push(to) } }))
    if (url.startsWith('/voice-face/file')) return new Response('file')
    if (url.startsWith('/voice-face/speak')) return Response.json({ ok: true })
    if (url.startsWith('/voice-face/show')) ({ shown } = JSON.parse(init?.body as string) as { shown: boolean })
    return Response.json({
      shown, state: 'ready', message: '', selected: 'nova', faces: there, preparing: null, problem: '',
      double: { on: true, second: 'eve' }, triple: { on: true, third: 'ida' },
    })
  })
  URL.createObjectURL = () => 'blob:clip'
  URL.revokeObjectURL = () => undefined
  const define = (name: string, descriptor: PropertyDescriptor): void => {
    Object.defineProperty(HTMLVideoElement.prototype, name, { configurable: true, ...descriptor })
  }
  define('src', {
    set(this: HTMLVideoElement) {
      clips.push({ video: this, at: 0, since: null, isDead: false })
      if (opens) setTimeout(() => { this.dispatchEvent(new Event('loadeddata')) }, 20)
    },
  })
  define('duration', { get: () => 8 })
  define('readyState', { get: () => 4 })
  define('seeking', { get: () => false })
  define('currentTime', { get(this: HTMLVideoElement) { return at(clipOf(this)) }, set: () => undefined })
  define('paused', { get(this: HTMLVideoElement) { return clipOf(this).since === null } })
  define('play', {
    value(this: HTMLVideoElement): Promise<void> {
      if (playing === 'refused' && !isPressed) return Promise.reject(new DOMException('not allowed', 'NotAllowedError'))
      if (playing === 'undecided' && !isPressed) return new Promise(() => undefined)
      clipOf(this).since ??= performance.now()
      return Promise.resolve()
    },
  })
  define('pause', { value(this: HTMLVideoElement) { stop(clipOf(this)) } })
  define('load', { value: () => undefined })
})
afterEach(async () => {
  cleanup()
  largeFace.seats(null)
  largeFace.over()
  act(() => { close() })
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  for (const name of ['src', 'duration', 'readyState', 'seeking', 'currentTime', 'paused', 'play', 'pause', 'load']) {
    Reflect.deleteProperty(HTMLVideoElement.prototype, name)
  }
})

/** Where the faces are drawn, and whether that is with the small files of Light mode. */
const BOTH = [['on the PC', false], ['in Light mode', true]] as const

describe.each(BOTH)('the user comes back to three faces %s', (_name, lightMode) => {
  it('whose graphics the browser has taken: all three move and are asked to speak', async () => {
    await start(lightMode)
    await leave()
    for (const canvas of canvases()) lose(canvas)
    // Nothing is loaded for a page that nobody sees.
    const files = asked.length
    await pass(60_000)
    expect([painted.made.length, asked.length - files]).toEqual([3, 0])
    await comeBack(1_500)
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
    expect(await say('eve')).toBe(true)
  })

  it.each(['refused', 'undecided'] as const)('whose graphics are gone, and whose clips are %s: they are asked to speak at once, and move with the first press', async (how) => {
    await start(lightMode)
    await leave()
    for (const canvas of canvases()) lose(canvas)
    playing = how
    await comeBack(2_000)
    expect(await say('nova')).toBe(true)
    expect(canvases()).toHaveLength(3)
    expect(await moving()).toEqual([])
    await press()
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
  })

  it('whose graphics are gone, and whose clips are refused until the page is used in some other way: they move about a second after that', async () => {
    await start(lightMode)
    await leave()
    for (const canvas of canvases()) lose(canvas)
    playing = 'refused'
    await comeBack(10_000)
    expect(await moving()).toEqual([])
    // As after a key. Nothing says so.
    playing = 'allowed'
    await pass(1_100)
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
    expect(painted.made).toHaveLength(6)
  })

  it('whose clips the browser has stopped: they play again', async () => {
    await start(lightMode)
    await leave()
    for (const clip of clips) stop(clip)
    await comeBack(100)
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
    expect(painted.made).toHaveLength(3)
  })

  it('when there are no graphics to be had at first', async () => {
    await start(lightMode)
    await leave()
    for (const canvas of canvases()) lose(canvas)
    painted.isWithout = true
    await comeBack(1_000)
    painted.isWithout = false
    await pass(4_000)
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
    expect(await say('ida')).toBe(true)
  })

  it('and the clips of the new drawings never open: another one is made, and those open', async () => {
    await start(lightMode)
    await leave()
    for (const canvas of canvases()) lose(canvas)
    opens = false
    await comeBack(1_000)
    opens = true
    await pass(8_000)
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
  })
})

describe('the faces are begun', () => {
  it.each(BOTH)('while the server is gone for ten seconds: they move and speak soon after it is back %s', async (_name, lightMode) => {
    remote.on = lightMode
    localStorage.setItem('voice.settings', JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, lightMode }))
    act(() => { close = openFace() })
    await pass(0)
    greet()
    await pass(0)
    line = 'down'
    render(<VoiceFacePlace onSetUp={() => undefined} />)
    await comeBack(10_000)
    expect(canvases()).toEqual([])
    line = 'up'
    await pass(12_000)
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
    expect(await say('nova')).toBe(true)
  })

  it('and a file stops coming in the middle: it is asked for again', async () => {
    const fetchNow = globalThis.fetch
    const stuck = new Set<string>()
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!url.startsWith('/voice-face/file?id=eve') || stuck.has(url)) return fetchNow(url, init)
      stuck.add(url)
      return new Response(new ReadableStream<Uint8Array>({ start: (to) => { to.enqueue(new Uint8Array(1)) } }))
    })
    await start(false)
    expect(await moving()).toEqual(['nova'])
    await pass(25_000)
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
    expect(painted.made).toHaveLength(3)
  })

  it('and the first requests are never answered: they are asked for again', async () => {
    localStorage.setItem('voice.settings', JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, lightMode: false }))
    act(() => { close = openFace() })
    await pass(0)
    greet()
    await pass(0)
    line = 'mute'
    render(<VoiceFacePlace onSetUp={() => undefined} />)
    await comeBack(5_000)
    line = 'up'
    await pass(30_000)
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
  })
})

/** How many of the canvases can be seen. */
const seen = (): number => canvases().filter(({ style }) => style.visibility === '').length
/** What the watch says that it did. */
const rescues = (): string[] => vi.mocked(console.debug).mock.calls.map(([line]) => String(line)).filter(line => line.startsWith('voice face watch'))

describe('a face that stands still', () => {
  it.each(BOTH)('because its decoder is gone is drawn anew %s, without the picture going, and the other two are not touched', async (_name, lightMode) => {
    // With a mood the PC takes the pictures out of the clip one by one, as Light mode does without.
    await start(lightMode, ALL.map(face => ({ ...face, moods: ['smile'] })))
    const [nova, eve, ida] = canvases()
    const clip = clips.filter(({ since }) => since !== null)[1]
    await leave()
    if (clip !== undefined) clip.isDead = true
    await comeBack()
    const files = asked.length
    for (let turn = 0; turn < 80; turn += 1) {
      await pass(100)
      expect(seen()).toBeGreaterThanOrEqual(3)
    }
    expect([painted.made, painted.closed]).toEqual([['nova', 'eve', 'ida', 'eve'], ['eve']])
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
    expect([canvases()[0] === nova, canvases()[1] === eve, canvases()[2] === ida]).toEqual([true, false, true])
    // Its clip is the one that has come before.
    expect(asked.slice(files).filter(url => url.startsWith('/voice-face/file'))).toEqual([])
  })

  it('leaves a line in the log each time something is done about it, and when the browser wants a press for the new clip to play', async () => {
    await start(true, [NOVA])
    await leave()
    for (const canvas of canvases()) lose(canvas)
    playing = 'refused'
    await comeBack(5_000)
    expect(rescues()).toEqual([
      'voice face watch: nova was lost for 0 ms, begun anew, try 1',
      expect.stringMatching(/^voice face watch: nova was moving for 2\d{3} ms, told to play$/),
      expect.stringMatching(/^voice face watch: nova was refused for 2\d{3} ms, and wants a press to play$/),
    ])
  })
})

describe('nothing is drawn anew, played or asked for', () => {
  /** Leave the page and come back to it, several times, and stay for a while. */
  const comeAndGo = async (): Promise<readonly string[]> => {
    const before = asked.length
    for (let turn = 0; turn < 4; turn += 1) {
      await leave()
      await pass(turn * 1_000)
      await comeBack(turn * 700)
    }
    for (let turn = 0; turn < 8; turn += 1) {
      await pass(5_000)
      ping()
    }
    // The page asks at each return what holds, as ever.
    return asked.slice(before).filter(url => !url.startsWith('/voice-face/status'))
  }

  it.each(BOTH)('while all is well %s', async (_name, lightMode) => {
    await start(lightMode)
    expect(await comeAndGo()).toEqual([])
    expect([painted.made, painted.closed, rescues()]).toEqual([['nova', 'eve', 'ida'], [], []])
  })

  it.each(BOTH)('where less movement is asked for %s', async (_name, lightMode) => {
    reduced = true
    await start(lightMode)
    expect(seen()).toBe(3)
    expect(await comeAndGo()).toEqual([])
    expect([painted.made, rescues()]).toEqual([['nova', 'eve', 'ida'], []])
  })

  it.each(BOTH)('for faces that the user has hidden %s', async (_name, lightMode) => {
    await start(lightMode)
    await act(async () => { await pageFace.show(false) })
    expect(canvases()).toEqual([])
    expect(await comeAndGo()).toEqual([])
    expect([painted.made, rescues()]).toEqual([['nova', 'eve', 'ida'], []])
    await act(async () => { await pageFace.show(true) })
  })

  it.each(BOTH)('for faces whose box is not laid out, as behind another view, %s', async (_name, lightMode) => {
    await start(lightMode)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0)
    for (const clip of clips) clip.isDead = true
    expect(await comeAndGo()).toEqual([])
    expect([painted.made, rescues()]).toEqual([['nova', 'eve', 'ida'], []])
  })

  it.each(BOTH)('while the files come slowly %s', async (_name, lightMode) => {
    const fetchNow = globalThis.fetch
    const later = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!url.startsWith('/voice-face/file')) return fetchNow(url, init)
      if (lightMode) {
        await later(5_500)
        return fetchNow(url, init)
      }
      return new Response(new ReadableStream<Uint8Array>({
        async start(to): Promise<void> {
          for (let part = 0; part < 3; part += 1) {
            await later(9_000)
            to.enqueue(new Uint8Array(1))
          }
          to.close()
        },
      }))
    })
    await start(lightMode)
    await comeBack()
    for (let turn = 0; turn < 9; turn += 1) {
      await pass(10_000)
      ping()
    }
    expect([painted.made, rescues()]).toEqual([['nova', 'eve', 'ida'], []])
  })
})

describe('the stream of the faces', () => {
  it.each(BOTH)('that is asked for and never answered is asked for again %s', async (_name, lightMode) => {
    await start(lightMode)
    line = 'mute'
    act(() => {
      close()
      close = openFace()
    })
    await pass(1_000)
    line = 'up'
    const before = streams.length
    await pass(9_000)
    expect(streams.length).toBeGreaterThan(before)
    greet()
    await pass(100)
    expect(await say('nova')).toBe(true)
  })

  it('on which nothing comes any more is opened anew, and one on which the server says that it is there is not', async () => {
    await start(false)
    for (let turn = 0; turn < 8; turn += 1) {
      await pass(15_000)
      ping()
    }
    expect(streams).toHaveLength(1)
    await pass(37_000)
    expect(streams).toHaveLength(2)
    greet()
    await pass(100)
    expect(await say('nova')).toBe(true)
    expect(painted.made).toHaveLength(3)
  })

  it('and the faces are there within seconds when the server is back ten seconds after the user', async () => {
    await start(false)
    await leave()
    for (const canvas of canvases()) lose(canvas)
    line = 'down'
    act(() => { streams.at(-1)?.error(new TypeError('no line')) })
    await comeBack(1_000)
    // What moves them is here already.
    expect(await moving()).toEqual(['nova', 'eve', 'ida'])
    await pass(8_500)
    line = 'up'
    await pass(8_000)
    expect(streams).toHaveLength(2)
    greet()
    await pass(100)
    expect(await say('ida')).toBe(true)
  })

  it('is there a second after the server is, however long that was gone before', async () => {
    await start(false)
    line = 'down'
    act(() => { streams.at(-1)?.error(new TypeError('no line')) })
    await pass(50_000)
    act(() => {
      close()
      close = openFace()
    })
    await pass(500)
    line = 'up'
    const before = streams.length
    await pass(1_000)
    expect(streams.length).toBe(before + 1)
  })
})
