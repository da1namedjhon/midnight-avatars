// @vitest-environment jsdom
// Three faces, with a server, a session and a painter that the test plays: next to each other on the page of the phone, each cut
// out where its face is; and full screen, where one is large and one is small at each side: who changes places with whom, that
// the small one at the right alone keeps off a mouth, and that the small ones are drawn no larger than they are seen. That each
// keeps its canvas through all that, what is said of one that has failed, and whose files are fetched when. What holds for two as
// for three is in voice-two-seats, and the chat of the PC in voice-desk. How it looks takes a browser.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPanel } from '../../page/shell.tsx'
import { closeFaceFull, openFaceFull } from '../../page/voice-face-full.ts'
import { openFace } from '../../page/voice-face.ts'
import { largeFace, noteMiddle, noteMouth } from '../../page/voice-face-view.ts'
import type { LiveVoice } from '../../page/voice-live.ts'
import { VoiceDock } from '../../page/VoiceDock.tsx'

const voice = vi.hoisted(() => {
  const on = {
    phase: 'on', noBargeIn: '', micLost: false, noWhisper: false, typesOnly: false, soundBlocked: false, problem: '', fate: 'ended', engines: null,
    view: { state: 'listening', transcript: '', caption: '', canStop: false, lines: [], worker: null, asks: [], notice: '', muted: false, chatOnly: false },
  }
  const state: object = on
  return { on, state, listeners: new Set<() => void>() }
})
vi.mock('../../page/voice-live.ts', async original => ({
  ...await original<object>(),
  getLiveVoice: () => voice.state as LiveVoice,
  subscribeLiveVoice: (listener: () => void) => {
    voice.listeners.add(listener)
    return () => { voice.listeners.delete(listener) }
  },
}))

const painted = vi.hoisted(() => ({ made: [] as string[], closed: [] as string[] }))
vi.mock('../../page/voice-face-paint.ts', () => ({
  createFacePainter: (canvas: HTMLCanvasElement, { face }: { face: { id: string } }) => {
    canvas.dataset['of'] = face.id
    painted.made.push(face.id)
    return {
      speech: () => undefined, rest: () => undefined, empty: () => undefined, lids: () => undefined, draw: () => undefined,
      live: () => false,
      close: () => { painted.closed.push(face.id) },
    }
  },
}))

const NOVA = { id: 'nova', kind: 'image', width: 768, height: 768, frames: 1, name: 'Nova', colour: '#ff8f45', hd: true }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', colour: '#b5e0ff' }
const IDA = { ...NOVA, id: 'ida', name: 'Ida', colour: '#ffe08a' }
const UNA = { ...NOVA, id: 'una', name: 'Una', colour: '#f3dc8c' }
type One = typeof NOVA

class Bitmap {
  width = 1
  height = 1
  close = (): void => undefined
}

let asked: string[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
let status: Record<string, unknown>
let close: () => void
/** Which part of the large one a small one is, as the sheet says it. */
let drawn: string

const arrive = async (): Promise<void> => {
  await act(async () => { for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => { setImmediate(resolve) }) })
}
/** Put records on the stream. */
async function send(...records: (readonly [header: object, body?: Uint8Array])[]): Promise<void> {
  for (const [header, body = new Uint8Array()] of records) {
    const text = new TextEncoder().encode(JSON.stringify(header))
    const bytes = new Uint8Array(8 + text.length + body.length)
    const lengths = new DataView(bytes.buffer)
    lengths.setUint32(0, text.length, true)
    lengths.setUint32(4, body.length, true)
    bytes.set(text, 8)
    bytes.set(body, 8 + text.length)
    stream?.enqueue(bytes)
  }
  await arrive()
}
type Stands = readonly [state: string, message?: string]
const UP: Stands = ['ready']
/** Say who is in which place, and how each stands. */
async function use(places: readonly One[], how: readonly Stands[] = []): Promise<void> {
  const [first = NOVA, second, third] = places
  status = {
    ...status, selected: first.id,
    double: { on: second !== undefined, second: second?.id ?? '' }, triple: { on: third !== undefined, third: third?.id ?? '' },
  }
  const [[state] = UP, ...others] = how
  const other = (face: One | undefined, [stands, message = '']: Stands = UP): object | null => face === undefined ? null : { face, state: stands, message }
  await send([{ type: 'state', shown: true, state, message: '', face: first, second: other(second, others[0]), third: other(third, others[1]) }])
}
/** Change the session. */
function live({ next, ...view }: Partial<LiveVoice['view']> & { next?: string }): void {
  act(() => {
    const now = voice.state as LiveVoice
    voice.state = { ...now, next, view: { ...now.view, ...view } }
    for (const listener of [...voice.listeners]) listener()
  })
}
const THREE = [NOVA, EVE, IDA]
const says = (talking: string): void => { live({ state: 'speaking', talking, caption: 'The lake is quiet.' }) }

const sight = (): HTMLElement => document.querySelector('[class*="sight"]') as HTMLElement
const seats = (): HTMLElement[] => [...sight().querySelectorAll<HTMLElement>('[class*="seat"]')]
const marks = (): HTMLElement[] => [...sight().querySelectorAll<HTMLElement>('[class*="mark"]')]
const canvases = (): (HTMLCanvasElement | null)[] => seats().map(seat => seat.querySelector('canvas'))
/** The names as a screen reader has them, in their order. */
const names = (): (string | null)[] => screen.getAllByRole('img').map(one => one.getAttribute('aria-label')).filter(name => name !== null)
/** Which of them have something for the sheet, in the order of their places. */
const have = (name: string): boolean[] => {
  const all = seats().map(({ dataset }) => name in dataset)
  expect(marks().map(({ dataset }) => name in dataset)).toEqual(all)
  return all
}
const note = (): Element | undefined => screen.queryAllByRole('status').find(one => one.className.includes('note'))

beforeEach(async () => {
  setPanel('voice')
  asked = []
  stream = null
  voice.state = voice.on
  painted.made.length = 0
  painted.closed.length = 0
  drawn = '0.3'
  status = { shown: true, state: 'ready', message: '', selected: 'nova', faces: [NOVA, EVE, IDA, UNA], double: { on: true, second: 'eve' }, triple: { on: true, third: 'ida' } }
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.stubGlobal('ImageBitmap', Bitmap)
  vi.stubGlobal('createImageBitmap', () => Promise.resolve(new Bitmap()))
  vi.stubGlobal('ResizeObserver', class {
    constructor(readonly sized: () => void) {}
    observe(): void { this.sized() }
    disconnect(): void {}
  })
  // jsdom has no sheets.
  const styles = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => {
    const own = styles(element)
    const isSmall = element.closest<HTMLElement>('[class*="seat"]')?.dataset['place'] === 'small'
    return new Proxy(own, { get: (_own, name) => name === 'getPropertyValue' ? (of: string) => of === '--drawn' ? isSmall ? drawn : '' : own.getPropertyValue(of) : Reflect.get(own, name) as unknown })
  })
  // jsdom lays nothing out, and what has no size is not drawn.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    asked.push(`${url.replace('/voice-face/', '')}${typeof init?.body === 'string' ? ` ${init.body}` : ''}`)
    if (url.startsWith('/voice-face/stream')) return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } })))
    return Promise.resolve(url.startsWith('/voice-face/file') ? new Response('file') : Response.json(status))
  }))
  act(() => { close = openFace() })
  await arrive()
  render(<VoiceDock />)
  await send([{ type: 'hello', stream: 's', double: true, triple: true }])
  await use(THREE)
})
afterEach(async () => {
  vi.useRealTimers()
  act(() => { closeFaceFull() })
  cleanup()
  largeFace.seats(null)
  largeFace.over()
  for (const id of ['nova', 'eve', 'ida']) noteMouth(id, null)
  act(() => { close() })
  await arrive()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('three faces on the page of the phone', () => {
  it('are next to each other in the order of their places, each on a canvas of its own', () => {
    expect(names()).toEqual(['Nova, listening', 'Eve, listening', 'Ida, listening'])
    expect(['data-several', 'data-three', 'data-swap'].map(name => sight().hasAttribute(name))).toEqual([true, true, false])
    expect(seats().map(({ dataset }) => [dataset['seat'], dataset['place'], dataset['slot']])).toEqual([['1', undefined, undefined], ['2', undefined, undefined], ['3', undefined, undefined]])
    expect(canvases().map(canvas => canvas?.dataset['of'])).toEqual(['nova', 'eve', 'ida'])
  })

  it('are each cut out where the face is in its picture, as soon as that is known', () => {
    const middles = (): string[] => seats().map(seat => seat.style.getPropertyValue('--middle'))
    expect(middles()).toEqual(['0.5', '0.5', '0.5'])
    act(() => { noteMouth('ida', 'right') })
    const guessed = Number(middles()[2])
    expect([middles().slice(0, 2), guessed > 0.5]).toEqual([['0.5', '0.5'], true])
    const eye = (x: number): object => ({ x, y: 0.4, rx: 0.05, ry: 0.02 })
    act(() => { noteMiddle('eve', { at: () => [eye(0.3), eye(0.5)] } as never, 250) })
    expect(Number(middles()[1])).not.toBe(0.5)
  })

  it('have no strip, and are the two they were, once two talk', async () => {
    const [nova, eve] = canvases()
    await use([NOVA, EVE])
    expect([names(), sight().hasAttribute('data-three'), sight().hasAttribute('data-several')]).toEqual([['Nova, listening', 'Eve, listening'], false, true])
    expect(seats().map(seat => seat.style.getPropertyValue('--middle'))).toEqual(['', ''])
    expect([canvases()[0] === nova, canvases()[1] === eve, painted.closed]).toEqual([true, true, ['ida']])
    await use([NOVA])
    expect([canvases()[0] === nova, marks(), sight().hasAttribute('data-several')]).toEqual([true, [], false])
  })

  it('have the mark on the third while that talks, and the other one while it is to answer', () => {
    says('ida')
    expect([have('talks'), names()]).toEqual([[false, false, true], ['Nova, listening', 'Eve, listening', 'Ida, talking']])
    live({ state: 'thinking', talking: undefined, next: 'ida', caption: '' })
    expect([have('talks'), have('next')]).toEqual([[false, false, false], [false, false, true]])
  })

  it('keep their canvases when all of them change places in the middle of a line, and when one is exchanged', async () => {
    says('eve')
    const [nova, eve, ida] = canvases()
    await use([EVE, IDA, NOVA])
    expect([names(), have('talks')]).toEqual([['Eve, talking', 'Ida, listening', 'Nova, listening'], [true, false, false]])
    expect(canvases().map((canvas, at) => canvas === [eve, ida, nova][at])).toEqual([true, true, true])
    await use([EVE, UNA, NOVA])
    expect([canvases()[0] === eve, canvases()[1]?.dataset['of'], canvases()[2] === nova]).toEqual([true, 'una', true])
    expect([painted.made, painted.closed]).toEqual([['nova', 'eve', 'ida', 'una'], ['ida']])
  })
})

describe('what is said of the faces', () => {
  it('names the one that has failed, and the others go on', async () => {
    const before = canvases()
    await use(THREE, [UP, UP, ['failed', 'No room on the graphics card.']])
    expect([note()?.textContent, note()?.getAttribute('title')]).toEqual(['Ida’s face did not load.Try again', 'No room on the graphics card.'])
    expect(canvases().every((canvas, at) => canvas === before[at])).toBe(true)
    says('eve')
    expect(have('talks')).toEqual([false, true, false])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await arrive()
    expect(asked).toContain('show?double=1&triple=1 {"shown":true}')
  })

  it('names two of them together, a failure before a load, and none while all do the same', async () => {
    await use(THREE, [UP, ['loading'], ['loading']])
    expect(note()?.textContent).toBe('The faces of Eve and Ida are loading…')
    await use(THREE, [UP, ['loading'], ['failed']])
    expect(note()?.textContent).toBe('Ida’s face did not load.Try again')
    await use(THREE, [['loading'], ['loading'], ['loading']])
    expect(note()?.textContent).toBe('The faces are loading…')
    await use(THREE)
    expect(note()).toBeUndefined()
  })
})

describe('full screen with three', () => {
  const open = (): void => { act(() => { openFaceFull('face') }) }
  const smalls = (): HTMLElement[] => screen.getAllByRole('button', { name: /^Show .* large$/ })
  /** Who is large, and who is at the left and at the right of it, as the buttons have it and the seats and the marks. */
  const shown = (): (string | undefined)[] => {
    const ids = seats().map(seat => seat.querySelector('canvas')?.dataset['of'])
    const at = (left: boolean): string | undefined => ids[seats().findIndex(({ dataset }) => dataset['place'] === 'small' && ('left' in dataset) === left)]
    expect(marks().map(({ dataset }) => [dataset['place'], dataset['slot']])).toEqual(seats().map(({ dataset }) => [dataset['place'], dataset['slot']]))
    expect(smalls().map(one => 'left' in one.dataset)).toEqual([true, false])
    expect(smalls().map(one => one.textContent.toLowerCase())).toEqual([at(true), at(false)])
    return [ids[seats().findIndex(({ dataset }) => dataset['place'] === 'large')], at(true), at(false)]
  }
  const swaps = (): boolean => sight().hasAttribute('data-swap')
  let turns = 0
  /** One of them begins a line of so many seconds. */
  const line = (avatar: string, seconds: number): void => {
    turns += 1
    act(() => { largeFace.follow({ turn: turns, avatar, seconds, sounds: true }) })
    says(avatar)
  }
  const pass = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })

  it('has whoever talks large and one at each side, who only change with the large one', () => {
    const before = canvases()
    open()
    expect([shown(), swaps()]).toEqual([['nova', 'eve', 'ida'], false])
    line('ida', 9)
    // The one that is not in it stays where it is.
    expect([shown(), swaps(), have('still')]).toEqual([['ida', 'eve', 'nova'], true, [false, true, false]])
    pass(680)
    expect([shown(), swaps(), have('still')]).toEqual([['ida', 'eve', 'nova'], false, [false, false, false]])
    expect(screen.getByRole('dialog').querySelector('[data-face-name]')?.textContent).toBe('Ida')
    // What is said for a moment only changes nothing.
    line('eve', 1)
    expect([shown(), have('talks')]).toEqual([['ida', 'eve', 'nova'], [false, true, false]])
    act(() => { closeFaceFull() })
    expect([canvases().map((canvas, at) => canvas === before[at]), painted.made]).toEqual([[true, true, true], ['nova', 'eve', 'ida']])
  })

  it('brings the one that is pressed forward, and the keyboard stays on that place', () => {
    open()
    const [left, right] = smalls() as [HTMLElement, HTMLElement]
    right.focus()
    fireEvent.click(right)
    expect([shown(), document.activeElement === right, right.getAttribute('aria-label')]).toEqual([['ida', 'eve', 'nova'], true, 'Show Nova large'])
    pass(680)
    fireEvent.click(left)
    expect(shown()).toEqual(['eve', 'ida', 'nova'])
  })

  it('has only the one at the right go up, off a mouth that is there', () => {
    act(() => { noteMouth('ida', 'right') })
    open()
    /** Whether the small one at the left and the one at the right are up. */
    const up = (): boolean[] => smalls().map(({ dataset }) => 'raised' in dataset)
    expect(up()).toEqual([false, false])
    fireEvent.click(smalls()[1] as HTMLElement)
    expect([shown(), up()]).toEqual([['ida', 'eve', 'nova'], [false, true]])
    pass(680)
    expect(up()).toEqual([false, true])
    fireEvent.click(smalls()[0] as HTMLElement)
    expect([shown(), up()]).toEqual([['eve', 'ida', 'nova'], [false, false]])
  })

  it('draws the small ones as large as they are seen, and one that leaves the large place only once it has', () => {
    const widths = (): (number | undefined)[] => canvases().map(canvas => canvas?.width)
    expect(widths()).toEqual([400, 400, 400])
    open()
    // Also where the box has the same size there, which nobody would hear of.
    pass(1)
    expect(widths()).toEqual([400, 120, 120])
    line('ida', 9)
    expect(widths()).toEqual([400, 120, 400])
    pass(679)
    expect(widths()).toEqual([400, 120, 400])
    pass(1)
    expect(widths()).toEqual([120, 120, 400])
    act(() => { closeFaceFull() })
    pass(1)
    // Side by side all are of one size again.
    expect(widths()).toEqual([400, 400, 400])
  })

  it('goes on with the two that are left when the large one goes, and with the first of them large', async () => {
    open()
    line('ida', 9)
    pass(680)
    vi.useRealTimers()
    await use([NOVA, EVE])
    expect(seats().map(({ dataset }) => [dataset['place'], 'left' in dataset, dataset['slot']])).toEqual([['large', false, undefined], ['small', false, undefined]])
    expect([smalls().length, sight().hasAttribute('data-three'), swaps()]).toEqual([1, false, false])
  })

  it('says on a small one what is wrong with it', async () => {
    vi.useRealTimers()
    open()
    await use(THREE, [UP, ['loading'], ['failed']])
    expect(smalls().map(one => one.textContent)).toEqual(['EveLoading…', 'IdaDoes not move'])
    expect(note()?.textContent).toBe('Ida’s face did not load.Try again')
  })
})

describe('the files of three', () => {
  it('are asked for by the first two at once, and by the third when those have theirs', async () => {
    cleanup()
    act(() => { close() })
    await arrive()
    const wait = new Map<string, () => void>()
    const answer = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (!url.startsWith('/voice-face/file')) return answer(url, init)
      const id = new URL(url, 'http://page').searchParams.get('id') ?? ''
      return new Promise((resolve) => { wait.set(id, () => { resolve(new Response('file')) }) })
    }))
    act(() => { close = openFace() })
    await arrive()
    await send([{ type: 'hello', stream: 's', double: true, triple: true }])
    await use(THREE)
    render(<VoiceDock />)
    await arrive()
    expect([...wait.keys()]).toEqual(['nova', 'eve'])
    // Neither of the two waits for the other, and the third for both.
    wait.get('eve')?.()
    await arrive()
    expect([canvases().map(canvas => canvas !== null), [...wait.keys()]]).toEqual([[false, true, false], ['nova', 'eve']])
    wait.get('nova')?.()
    await arrive()
    expect([...wait.keys()]).toEqual(['nova', 'eve', 'ida'])
    wait.get('ida')?.()
    await arrive()
    expect(canvases().map(canvas => canvas?.dataset['of'])).toEqual(['nova', 'eve', 'ida'])
  })
})
