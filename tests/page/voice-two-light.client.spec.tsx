// @vitest-environment jsdom
// Both faces on the phone in Light mode, with a server, a line and a browser that the test plays: that the first has all of its
// small files before the second asks for any of its own, also when that one is not there or is another one by then; that nothing
// comes over the line twice, whatever the two do, and nothing large ever; what is in the place of a face that has no picture yet or
// no small version at all, and what is said of that; that what moves a face live comes after all of that, once; and that no clip
// plays while nobody sees the page. The order by itself is in
// `voice-face-light.client.spec.ts`, and whose mouth moves when in `voice-two-faces.client.spec.ts`.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeFaceFull, openFaceFull } from '../../page/voice-face-full.ts'
import { PIECE_BYTES } from '../../page/voice-face-light.ts'
import { setFaceMoving } from '../../page/voice-face-moving.ts'
import { largeFace } from '../../page/voice-face-view.ts'
import { openFace, pageFace } from '../../page/voice-face.ts'
import { VoiceFacePlace } from '../../page/VoiceFace.tsx'
import { encodeWav } from '../../page/voice-local.ts'
import { DEFAULT_VOICE_SETTINGS, loadVoiceSettings, saveVoiceSettings } from '../../page/voice-settings.ts'

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => true, isRemoteHostname: () => true }))
const painted = vi.hoisted(() => ({
  made: [] as string[], closed: [] as string[], isMouth: [] as boolean[],
  /** How each face was moved in each drawing; null where it stayed as its clip has it. */
  moved: [] as { readonly id: string; readonly live: unknown }[],
}))
vi.mock('../../page/voice-face-paint.ts', () => ({
  createFacePainter: (_canvas: unknown, { face }: { face: { id: string } }, isMouth = false) => {
    painted.made.push(face.id)
    painted.isMouth.push(isMouth)
    return {
      speech: () => undefined, rest: () => undefined, empty: () => undefined, lids: () => undefined,
      draw: (_moment: unknown, _share: number, live: unknown = null) => { painted.moved.push({ id: face.id, live }) }, live: () => true,
      close: () => { painted.closed.push(face.id) },
    }
  },
}))

const NOVA = { id: 'nova', kind: 'video', width: 640, height: 640, frames: 200, name: 'Nova', colour: '#ff8f45', hd: true, moods: ['smile'], light: 'small' as string | undefined }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', colour: '#b5e0ff' }
const IDA = { ...NOVA, id: 'ida', name: 'Ida', colour: '#ffe08a' }
/** One that is made from a single picture. */
const EIR = { ...NOVA, id: 'eir', name: 'Eir', colour: '#9be28f', kind: 'image', frames: 1 }
type One = typeof NOVA & { readonly life?: boolean }
const FRAMES = 100
const LIFE = {
  format: 1, clip: 5, frames: FRAMES, reach: 2_000, neck: [5_000, 9_000],
  stands: Array.from({ length: FRAMES }, () => [10_000, 0, 0, 0]).flat(), shut: Array.from({ length: FRAMES }, () => 0),
  eyes: null, why: {},
}
const none = (one: One): One => ({ ...one, light: undefined })
/** Three pieces and a bit. */
const CLIP = 'c'.repeat(PIECE_BYTES * 3 + 100)
const PIECES = 4

/** The name of the small files, another one in each test: the page remembers which pictures the browser has. */
let version = ''
let versions = 0
/** What was asked for: the small files by face and name, a piece with where it begins, and all other addresses whole. */
let asked: string[]
/** How long a file takes. */
let slowMs: number
/** The faces whose clip is not there after all, and those whose line is down. */
let gone: string[]
let lost: string[]
let clips: { readonly video: HTMLVideoElement; isPlaying: boolean }[]
let hidden: boolean
let reduced: boolean
let isShown: boolean
let stream: ReadableStreamDefaultController<Uint8Array> | null
let close: () => void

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
/** A face as the server has it in this test. */
const made = (one: One): One => ({ ...one, light: one.light === undefined ? undefined : version })
/** Say who is in which place, and how both stand. */
const use = async (first: One, second: One | null, how: { first?: string; second?: string } = {}, ms = 0): Promise<void> => {
  stream?.enqueue(record({
    type: 'state', shown: true, state: how.first ?? 'ready', message: '', face: made(first),
    second: second === null ? null : { face: made(second), state: how.second ?? 'ready', message: '' },
  }))
  await pass(0)
  // Not before: the store is one for the whole file, and knows the two of the test before until then.
  if (!isShown) show()
  await pass(ms)
}
const show = (): void => {
  isShown = true
  render(<VoiceFacePlace onSetUp={() => undefined} />)
}
/** What the server says as a stream opens. */
const greet = (isLight: boolean): void => {
  stream?.enqueue(record({ type: 'hello', stream: 's', double: true, ...isLight ? { light: true } : {} }))
}
const turn = async (lightMode: boolean): Promise<void> => {
  act(() => { saveVoiceSettings(localStorage, { ...loadVoiceSettings(localStorage), lightMode }) })
  await pass(0)
  greet(lightMode)
}

/** A file as it is called here. */
const short = (url: string): string => {
  const query = new URLSearchParams(url.split('?')[1])
  if (query.get('light') !== version) return url
  const from = query.get('from')
  return `${query.get('id') ?? ''} ${from === null ? query.get('name') ?? '' : String(Number(from) / PIECE_BYTES)}`
}
/** What was asked for of a face, once for each time. */
const of = (one: One): string[] => asked.filter(line => line.startsWith(`${one.id} `)).map(line => line.slice(one.id.length + 1))
const files = (): string[] => asked.filter(line => !line.startsWith('/voice-face/s'))
const holders = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[class*="holder"]')]
/** What there is to see of each: the canvas goes over the picture, and that over the letter. */
const seen = (): string[] => holders().map(holder =>
  holder.querySelector('canvas') !== null ? 'moves' : holder.querySelector('img') !== null ? 'picture' : holder.textContent)
const pictures = (): string[] => [...document.querySelectorAll('[class*="holder"] img')].map(one => short(one.getAttribute('src') ?? ''))
const note = (): Element | undefined => screen.queryAllByRole('status').find(one => one.className.includes('note'))

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] })
  ;[asked, gone, lost, clips] = [[], [], [], []]
  versions += 1
  version = String(versions).padStart(16, '0')
  slowMs = 200
  hidden = false
  reduced = false
  isShown = false
  stream = null
  for (const list of [painted.made, painted.closed, painted.isMouth, painted.moved]) list.length = 0
  localStorage.setItem('voice.settings', JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, lightMode: true }))
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.stubGlobal('ImageBitmap', class { close = (): void => undefined })
  vi.stubGlobal('createImageBitmap', () => Promise.resolve(new ImageBitmap()))
  vi.stubGlobal('VideoFrame', class {
    timestamp: number
    constructor(clip: HTMLVideoElement) { this.timestamp = clip.currentTime * 1e6 }
    close(): void {}
  })
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const line = short(url)
    asked.push(line)
    if (url.startsWith('/voice-face/stream')) return new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } }))
    if (!url.startsWith('/voice-face/file')) return Response.json({ shown: true, state: 'ready', message: '', selected: 'nova', faces: [NOVA, EVE, IDA, EIR].map(made), preparing: null, problem: '', double: { on: true, second: 'eve' } })
    await new Promise((resolve) => { setTimeout(resolve, slowMs) })
    init?.signal?.throwIfAborted()
    const query = new URLSearchParams(url.split('?')[1])
    const id = query.get('id') ?? ''
    if (gone.includes(id)) return new Response('', { status: 404 })
    if (lost.includes(id)) throw new TypeError('lost')
    if (query.get('name') === 'life') return Response.json(LIFE)
    const from = Number(query.get('from'))
    return new Response(query.has('from') ? CLIP.slice(from, from + Number(query.get('bytes'))) : 'file')
  })
  URL.createObjectURL = () => 'blob:clip'
  URL.revokeObjectURL = () => undefined
  const define = (name: string, descriptor: PropertyDescriptor): void => {
    Object.defineProperty(HTMLVideoElement.prototype, name, { configurable: true, ...descriptor })
  }
  const clipOf = (video: HTMLVideoElement): typeof clips[number] | undefined => clips.find(one => one.video === video)
  define('src', {
    set(this: HTMLVideoElement) {
      clips.push({ video: this, isPlaying: false })
      setTimeout(() => { this.dispatchEvent(new Event('loadeddata')) }, 20)
    },
  })
  define('duration', { get: () => 8 })
  define('readyState', { get: () => 4 })
  define('seeking', { get: () => false })
  define('currentTime', { get: () => performance.now() / 1_000 % 8, set: () => undefined })
  define('paused', { get(this: HTMLVideoElement) { return clipOf(this)?.isPlaying !== true } })
  const play = (isPlaying: boolean) => function (this: HTMLVideoElement): Promise<void> {
    const clip = clipOf(this)
    if (clip !== undefined) clip.isPlaying = isPlaying
    return Promise.resolve()
  }
  define('play', { value: play(true) })
  define('pause', { value: play(false) })
  define('load', { value: () => undefined })

  act(() => { close = openFace() })
  await pass(0)
  greet(true)
})
afterEach(async () => {
  act(() => { closeFaceFull() })
  await pass(50)
  cleanup()
  largeFace.seats(null)
  largeFace.over()
  act(() => { close() })
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  for (const name of ['src', 'duration', 'readyState', 'seeking', 'paused', 'currentTime', 'play', 'pause', 'load']) Reflect.deleteProperty(HTMLVideoElement.prototype, name)
})

describe('the small files of two', () => {
  it('come one face after the other, the first as soon as one alone, and each once', async () => {
    await use(NOVA, null, {}, 2_000)
    const alone = files()
    expect(alone).toEqual(['nova 0', 'nova 1', 'nova 2', 'nova 3'])
    cleanup()
    asked = []
    clips = []
    await use(NOVA, EVE)
    show()
    await pass(slowMs * PIECES - 50)
    // Not a byte of the second is on the line, its still picture neither: the letter of its name is there.
    expect([files(), seen(), pictures()]).toEqual([alone, ['picture', 'E'], ['nova picture']])
    await pass(150)
    expect([seen(), pictures()]).toEqual([['moves', 'picture'], ['nova picture', 'eve picture']])
    await pass(2_000)
    expect([files(), seen()]).toEqual([[...alone, 'eve 0', 'eve 1', 'eve 2', 'eve 3'], ['moves', 'moves']])
    expect([clips.map(({ isPlaying }) => isPlaying), painted.isMouth.every(Boolean)]).toEqual([[true, true], true])
  })

  it('make way for what is said, both', async () => {
    await use(NOVA, EVE, {}, slowMs * PIECES + 100)
    const before = files().length
    let say = (_wav: ArrayBuffer): void => undefined
    const piece = pageFace.follow(new Promise<ArrayBuffer>((resolve) => { say = resolve }), { mood: 'neutral', before: () => undefined }, 'nova')
    await pass(3_000)
    // At most the piece that was asked for already.
    expect(files().length - before).toBeLessThan(2)
    say(encodeWav(new Float32Array(1_600), 16_000))
    piece.drop()
    await pass(3_000)
    expect(of(EVE)).toEqual(['0', '1', '2', '3'])
  })

  it('of the second come when the first has none after all, and wait while its line is down', async () => {
    gone = ['nova']
    await use(NOVA, EVE, {}, 2_000)
    expect([of(NOVA), of(EVE), seen()]).toEqual([['0'], ['0', '1', '2', '3'], ['picture', 'moves']])
    lost = ['ida']
    await use(IDA, EIR, {}, 5_000)
    expect(of(EIR)).toEqual([])
    lost = []
    await pass(10_000)
    expect([of(EIR), seen()]).toEqual([['picture'], ['moves', 'moves']])
  })

  it('of a face that is made from one picture are that picture', async () => {
    await use(EIR, EVE, {}, slowMs - 50)
    expect([files(), seen()]).toEqual([['eir picture'], ['picture', 'E']])
    await pass(2_000)
    expect([files(), seen()]).toEqual([['eir picture', 'eve 0', 'eve 1', 'eve 2', 'eve 3'], ['moves', 'moves']])
  })

  it('are not fetched again for a change of places, a turn into full screen and back, nor for the two changing there', async () => {
    await use(NOVA, EVE, {}, 3_000)
    const [before, canvases] = [files(), [...document.querySelectorAll('canvas')]]
    expect(before).toHaveLength(2 * PIECES)
    await use(EVE, NOVA, {}, 500)
    expect([...document.querySelectorAll('canvas')]).toEqual([canvases[1], canvases[0]])
    await use(NOVA, EVE, {}, 500)
    act(() => { openFaceFull('face') })
    await pass(500)
    fireEvent.click(screen.getByRole('button', { name: 'Show Eve large' }))
    await pass(1_000)
    expect([...document.querySelectorAll('[class*="backdrops"] > img')].map(one => short(one.getAttribute('src') ?? ''))).toEqual(['nova picture', 'eve picture'])
    act(() => { closeFaceFull() })
    await pass(500)
    expect([files(), painted.made, painted.closed]).toEqual([before, ['nova', 'eve'], []])
    expect([...document.querySelectorAll('canvas')].every((canvas, at) => canvas === canvases[at])).toBe(true)
  })

  it('go on where they were when the two change places in the middle of them', async () => {
    await use(NOVA, EVE, {}, slowMs * 2 - 50)
    expect(files()).toEqual(['nova 0', 'nova 1'])
    await use(EVE, NOVA, {}, slowMs * PIECES - 50)
    expect(files()).toEqual(['nova 0', 'nova 1', 'eve 0', 'eve 1', 'eve 2', 'eve 3'])
    // The picture of the one that was first came long ago.
    expect(pictures()).toEqual(['eve picture', 'nova picture'])
    await pass(2_000)
    expect([files().slice(6), seen()]).toEqual([['nova 2', 'nova 3'], ['moves', 'moves']])
  })

  it('of another second one come when it is there, in the middle of those of the one before it as well', async () => {
    await use(NOVA, EVE, {}, slowMs * (PIECES + 2) - 50)
    expect(of(EVE)).toEqual(['0', '1'])
    await use(NOVA, IDA, {}, 3_000)
    expect([of(NOVA), of(EVE), of(IDA), seen()]).toEqual([['0', '1', '2', '3'], ['0', '1'], ['0', '1', '2', '3'], ['moves', 'moves']])
    expect([painted.made, painted.closed]).toEqual([['nova', 'ida'], []])
  })

  it('are the only ones there: nothing large is asked for, whatever the two do', async () => {
    await use(NOVA, none(EVE), {}, 2_000)
    await use(none(NOVA), EVE, {}, 2_000)
    act(() => { openFaceFull('face') })
    await pass(500)
    const all = [...asked, ...[...document.querySelectorAll('img')].map(one => one.getAttribute('src') ?? '').filter(Boolean).map(short)]
    expect(all.filter(line => line.startsWith('/voice-face/file') || line.startsWith('/voice-face/hd'))).toEqual([])
  })
})

describe('a face without small files', () => {
  it('has the first letter of its name in its colour, says so, and the other one moves', async () => {
    await use(NOVA, none(EVE), {}, 2_000)
    expect([seen(), files()]).toEqual([['moves', 'E'], ['nova 0', 'nova 1', 'nova 2', 'nova 3']])
    expect(holders()[1]?.querySelector('span')?.style.getPropertyValue('--name')).toBe('#b5e0ff')
    expect([note()?.textContent, note()?.hasAttribute('data-one')]).toEqual(['Eve has no small version for Light mode yet.', true])
    act(() => { openFaceFull('face') })
    await pass(500)
    expect([seen(), note()?.textContent]).toEqual([['moves', 'E'], 'Eve has no small version for Light mode yet.'])
    act(() => { closeFaceFull() })
    // They are made: it moves from then on, and nothing of the other one is loaded again.
    await use(NOVA, EVE, {}, 2_000)
    expect([seen(), note(), of(NOVA)]).toEqual([['moves', 'moves'], undefined, ['0', '1', '2', '3']])
  })

  it('in the first place keeps the second waiting for nothing', async () => {
    await use(none(NOVA), EVE, {}, slowMs * PIECES + 100)
    expect([seen(), files(), note()?.textContent]).toEqual([['N', 'moves'], ['eve 0', 'eve 1', 'eve 2', 'eve 3'], 'Nova has no small version for Light mode yet.'])
  })

  it('is spoken of after what loads or has failed, and once for both', async () => {
    await use(NOVA, none(EVE), { first: 'loading' })
    expect(note()?.textContent).toBe('Nova’s face is loading…')
    await use(NOVA, none(EVE), { first: 'failed' })
    expect(note()?.textContent).toBe('Nova’s face did not load.Try again')
    await use(none(NOVA), none(EVE))
    expect([note()?.textContent, note()?.hasAttribute('data-one'), seen()]).toEqual(['These faces have no small version for Light mode yet.', false, ['N', 'E']])
  })

  it('has no letter alone, nor outside Light mode, where two have what they always had', async () => {
    await use(none(NOVA), null)
    expect([seen(), note()?.textContent]).toEqual([[''], 'This face has no small version for Light mode yet.'])
    asked = []
    await turn(false)
    await use(NOVA, none(EVE), {}, 2_000)
    expect([seen(), note(), document.querySelectorAll('[class*="initial"]').length]).toEqual([['moves', 'moves'], undefined, 0])
    // There the large ones of both are fetched side by side, and that one of them has small files by now is no reason to begin anew.
    expect(files().slice(0, 2)).toEqual(['/voice-face/file?id=nova&name=idle', '/voice-face/file?id=eve&name=idle'])
  })
})

describe('what moves a face live', () => {
  const alive = (one: One): One => ({ ...one, life: true })
  const lifeOf = (id: string, name: string): string => `/voice-face/file?${new URLSearchParams({ id, name }).toString()}`
  const isMoved = (id: string): boolean => (painted.moved.findLast(one => one.id === id)?.live ?? null) !== null

  it('comes after the small files of both, one file after the other, and the faces are there without it', async () => {
    await use(alive(NOVA), alive(EVE), {}, slowMs * 2 * PIECES + 50)
    expect(files()).toHaveLength(2 * PIECES + 2)
    expect(files().slice(2 * PIECES).sort()).toEqual([lifeOf('eve', 'life'), lifeOf('nova', 'life')])
    expect([seen(), isMoved('nova'), isMoved('eve')]).toEqual([['moves', 'moves'], false, false])
    await pass(2 * slowMs + 100)
    expect(files().slice(2 * PIECES + 2).sort()).toEqual([lifeOf('eve', 'depth'), lifeOf('nova', 'depth')])
    expect([isMoved('nova'), isMoved('eve')]).toEqual([true, true])
  })

  it('makes way for what is said, and is fetched once for as long as the page is there', async () => {
    await use(alive(NOVA), null, {}, slowMs * PIECES - 50)
    let say = (_wav: ArrayBuffer): void => undefined
    const piece = pageFace.follow(new Promise<ArrayBuffer>((resolve) => { say = resolve }), { mood: 'neutral', before: () => undefined })
    await pass(3_000)
    expect(files().filter(line => line.includes('name=life'))).toEqual([])
    say(encodeWav(new Float32Array(1_600), 16_000))
    piece.drop()
    await pass(3_000)
    expect(isMoved('nova')).toBe(true)
    // Drawn anew, as after a turn out of Light mode and back into it.
    cleanup()
    painted.moved.length = 0
    show()
    await pass(3_000)
    expect(isMoved('nova')).toBe(true)
    for (const name of ['life', 'depth']) expect(files().filter(line => line === lifeOf('nova', name)), name).toHaveLength(1)
  })

  it('is not fetched where it would not be seen, nor for a face that has none', async () => {
    reduced = true
    await use(alive(NOVA), EVE, {}, 5_000)
    expect(files()).toHaveLength(2 * PIECES)
    cleanup()
    reduced = false
    act(() => { setFaceMoving(false) })
    show()
    await pass(3_000)
    expect(files().some(line => line.includes('name=life'))).toBe(false)
    act(() => { setFaceMoving(true) })
    await pass(1_000)
    expect(files().filter(line => line.includes('name=life'))).toEqual([lifeOf('nova', 'life')])
    expect([isMoved('nova'), isMoved('eve')]).toEqual([true, false])
  })
})

describe('a page that nobody sees', () => {
  const see = async (isSeen: boolean): Promise<void> => {
    hidden = !isSeen
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    // A hidden page has no pictures to draw.
    if (isSeen) await pass(100)
  }
  const playing = (): boolean[] => clips.map(({ isPlaying }) => isPlaying)

  it('has neither clip playing, and both go on when it is seen again', async () => {
    await use(NOVA, EVE, {}, 3_000)
    expect(playing()).toEqual([true, true])
    await see(false)
    expect(playing()).toEqual([false, false])
    await see(true)
    expect(playing()).toEqual([true, true])
  })

  it('has a single one play as before', async () => {
    await use(NOVA, null, {}, 2_000)
    await see(false)
    expect(playing()).toEqual([true])
    await see(true)
    expect(playing()).toEqual([true])
  })
})
