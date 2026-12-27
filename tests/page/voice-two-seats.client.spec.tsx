// @vitest-environment jsdom
// Both faces next to each other over the voice column, with a server, a session and a painter that the test plays: which is where,
// what each is called, who has the mark while somebody talks, thinks or listens, and that it goes with the loudness; that each is
// drawn on its own canvas, which it keeps through everything the other one does, and through a change of places; what is said when
// one of them loads or has failed; and full screen, where one is large: who, how the two change places, what a press on the small
// one does, what becomes of a change that something comes in between, whose mouth the small one keeps off, and no HD for two. How it
// looks takes a browser.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPanel } from '../../page/shell.tsx'
import { closeFaceFull, getFaceFull, openFaceFull } from '../../page/voice-face-full.ts'
import { openFace, pageFace } from '../../page/voice-face.ts'
import { largeFace, noteMouth } from '../../page/voice-face-view.ts'
import { encodeWav } from '../../page/voice-local.ts'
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

const painted = vi.hoisted(() => ({ made: [] as string[], closed: [] as string[], spoken: [] as string[] }))
vi.mock('../../page/voice-face-paint.ts', () => ({
  createFacePainter: (_canvas: unknown, { face }: { face: { id: string } }) => {
    painted.made.push(face.id)
    return {
      speech: () => { painted.spoken.push(face.id) },
      rest: () => undefined, empty: () => undefined, lids: () => undefined, draw: () => undefined, live: () => false,
      close: () => { painted.closed.push(face.id) },
    }
  },
}))

const NOVA = { id: 'nova', kind: 'image', width: 768, height: 768, frames: 1, name: 'Nova', colour: '#ff8f45', hd: true }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', colour: '#b5e0ff' }
const IDA = { ...NOVA, id: 'ida', name: 'Ida', colour: '#ffe08a' }
const NOBODY = { ...NOVA, id: 'nobody', name: undefined, colour: undefined }
type One = typeof NOBODY | typeof NOVA

class Bitmap {
  width = 1
  height = 1
  close = (): void => undefined
}

let asked: string[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
let status: Record<string, unknown>
let close: () => void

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
/** Say who is in which place, and how both stand. */
async function use(first: One, second: One | null, how: { first?: string; second?: string; message?: string } = {}): Promise<void> {
  const { message = '' } = how
  status = { ...status, selected: first.id, double: { on: second !== null, second: second?.id ?? '' } }
  await send([{
    type: 'state', shown: true, state: how.first ?? 'ready', message: '', face: first,
    second: second === null ? null : { face: second, state: how.second ?? 'ready', message },
  }])
}
/** Change the session. */
function live({ next, ...view }: Partial<LiveVoice['view']> & { next?: string }): void {
  act(() => {
    const now = voice.state as LiveVoice
    voice.state = { ...now, next, view: { ...now.view, ...view } }
    for (const listener of [...voice.listeners]) listener()
  })
}
const says = (talking: string): void => { live({ state: 'speaking', talking, caption: 'The lake is quiet.' }) }

const sight = (): HTMLElement => document.querySelector('[class*="sight"]') as HTMLElement
const seats = (): HTMLElement[] => [...sight().querySelectorAll<HTMLElement>('[class*="seat"]')]
const marks = (): HTMLElement[] => [...sight().querySelectorAll<HTMLElement>('[class*="mark"]')]
const canvases = (): (HTMLCanvasElement | null)[] => seats().map(seat => seat.querySelector('canvas'))
/** The names as a screen reader has them, in their order. */
const names = (): (string | null)[] => screen.getAllByRole('img').map(one => one.getAttribute('aria-label')).filter(name => name !== null)
/** What the sheet knows of each mark. */
const shown = (): string[] => marks().map(({ dataset }) => `${dataset['seat'] ?? ''}${'talks' in dataset ? ' talks' : ''}${'next' in dataset ? ' next' : ''}`)
const note = (): Element | undefined => screen.queryAllByRole('status').find(one => one.className.includes('note'))

beforeEach(async () => {
  setPanel('voice')
  asked = []
  stream = null
  voice.state = voice.on
  painted.made.length = 0
  painted.closed.length = 0
  painted.spoken.length = 0
  status = { shown: true, state: 'ready', message: '', selected: 'nova', faces: [NOVA, EVE, IDA, NOBODY], double: { on: true, second: 'eve' } }
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.stubGlobal('ImageBitmap', Bitmap)
  vi.stubGlobal('createImageBitmap', () => Promise.resolve(new Bitmap()))
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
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
  await send([{ type: 'hello', stream: 's', double: true }])
  await use(NOVA, EVE)
})
afterEach(async () => {
  vi.useRealTimers()
  act(() => { closeFaceFull() })
  cleanup()
  largeFace.seats(null)
  largeFace.over()
  noteMouth('eve', null)
  act(() => { close() })
  await arrive()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('two faces in the box', () => {
  it('are next to each other, the first before the second, each with a canvas of its own', () => {
    expect(names()).toEqual(['Nova, listening', 'Eve, listening'])
    expect([sight().hasAttribute('data-several'), ...seats().map(({ dataset }) => dataset['seat'])]).toEqual([true, '1', '2'])
    expect(canvases().every(canvas => canvas !== null)).toBe(true)
    expect(painted.made).toEqual(['nova', 'eve'])
    expect(marks().map(one => [one.getAttribute('aria-hidden'), one.style.getPropertyValue('--name')])).toEqual([['true', '#ff8f45'], ['true', '#b5e0ff']])
  })

  it('have the mark on the one who talks, and on none while the user does', () => {
    expect(shown()).toEqual(['1', '2'])
    says('nova')
    expect([shown(), names(), seats().map(({ dataset }) => 'talks' in dataset)]).toEqual([['1 talks', '2'], ['Nova, talking', 'Eve, listening'], [true, false]])
    says('eve')
    expect([shown(), names()]).toEqual([['1', '2 talks'], ['Nova, listening', 'Eve, talking']])
    live({ state: 'hearing', talking: undefined, caption: '' })
    expect(shown()).toEqual(['1', '2'])
  })

  it('have another mark on the one who answers next, when that is known', () => {
    live({ state: 'thinking' })
    expect(shown()).toEqual(['1', '2'])
    live({ state: 'thinking', next: 'eve' })
    expect(shown()).toEqual(['1', '2 next'])
    says('eve')
    expect(shown()).toEqual(['1', '2 talks'])
  })

  it('are drawn each with its own speech, and the mark goes with how loud that is', async () => {
    const clock = { currentTime: 0, state: 'running', outputLatency: 0 }
    const wav = Promise.resolve(encodeWav(new Float32Array(32_000).fill(0.4), 16_000))
    const piece = pageFace.follow(wav, { mood: 'neutral', before: () => undefined }, 'eve')
    await arrive()
    const job = new URLSearchParams(asked.find(line => line.startsWith('speak?'))?.split('?')[1])
    expect(job.get('avatar')).toBe('eve')
    await send(...Array.from({ length: 12 }, (_none, n) => [{ type: 'frame', job: Number(job.get('job')), n, base: 0 }, Uint8Array.of(0xff)] as const))
    const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
    cue.onStart(clock, 0)
    says('eve')
    clock.currentTime = 0.3
    const loud = (): string[] => marks().map(one => one.style.getPropertyValue('--loud'))
    await vi.waitFor(() => { expect(Number(loud()[1])).toBeGreaterThan(0.5) })
    expect(loud()[0]).toBe('')
    await vi.waitFor(() => { expect(painted.spoken.length).toBeGreaterThan(0) })
    expect(new Set(painted.spoken)).toEqual(new Set(['eve']))
    act(() => { cue.onEnd() })
    live({ state: 'listening', talking: undefined, caption: '' })
    expect(loud()).toEqual(['', ''])
  })

  it('keep their canvases when the two change places, and the order goes with the places', async () => {
    const [nova, eve] = canvases()
    await use(EVE, NOVA)
    expect(names()).toEqual(['Eve, listening', 'Nova, listening'])
    expect(canvases()).toEqual([eve, nova])
    expect(canvases()[0]).toBe(eve)
    await use(NOVA, EVE)
    expect(canvases()[0]).toBe(nova)
    expect([painted.made, painted.closed]).toEqual([['nova', 'eve'], []])
  })

  it('load nothing again for another one beside them, nor for being alone', async () => {
    const [nova, eve] = canvases()
    await use(NOVA, IDA)
    expect([names(), canvases()[0] === nova]).toEqual([['Nova, listening', 'Ida, listening'], true])
    expect([painted.made, painted.closed]).toEqual([['nova', 'eve', 'ida'], ['eve']])
    expect(eve?.isConnected).toBe(false)
    await use(NOVA, null)
    expect([names(), canvases()[0] === nova, marks(), sight().hasAttribute('data-several')]).toEqual([['The assistant’s face'], true, [], false])
    // The one in the second place goes on alone.
    await use(NOVA, IDA)
    const [, ida] = canvases()
    await use(IDA, null)
    expect([names(), canvases()[0] === ida]).toEqual([['The assistant’s face'], true])
  })

  it('have words for one without a name as well', async () => {
    await use(NOVA, NOBODY, { second: 'loading' })
    expect(names()).toEqual(['Nova, listening', 'The assistant’s face'])
    expect(note()?.textContent).toBe('One face is loading…')
  })
})

describe('what is said of the faces', () => {
  it('names the one that loads, while the other one stays as it is', async () => {
    const [nova] = canvases()
    await use(NOVA, EVE, { second: 'loading' })
    expect([note()?.textContent, note()?.hasAttribute('data-one'), canvases()[0] === nova]).toEqual(['Eve’s face is loading…', true, true])
    await use(NOVA, EVE, { first: 'loading' })
    expect(note()?.textContent).toBe('Nova’s face is loading…')
    await use(NOVA, EVE)
    expect(note()).toBeUndefined()
  })

  it('names the one that has failed, tries it again, and the marks go on', async () => {
    await use(NOVA, EVE, { second: 'failed', message: 'No room on the graphics card.' })
    expect([note()?.textContent, note()?.getAttribute('title')]).toEqual(['Eve’s face did not load.Try again', 'No room on the graphics card.'])
    says('eve')
    expect(shown()).toEqual(['1', '2 talks'])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await arrive()
    expect(asked).toContain('show?double=1&triple=1 {"shown":true}')
    expect(asked.filter(line => line.startsWith('stream'))).toEqual(['stream?double=1&triple=1'])
  })

  it('is about both when both load', async () => {
    await use(NOVA, EVE, { first: 'loading', second: 'loading' })
    expect([note()?.textContent, note()?.hasAttribute('data-one')]).toEqual(['The faces are loading…', false])
    await use(NOVA, null, { first: 'loading' })
    expect(note()?.textContent).toBe('The face is loading…')
  })
})

describe('full screen', () => {
  const open = (): void => { act(() => { openFaceFull('face') }) }
  const title = (): HTMLElement | null => screen.getByRole('dialog').querySelector('[data-face-name]')
  const small = (): HTMLElement => screen.getByRole('button', { name: /^Show .* large$/ })
  /** Whose seat is large and whose is small, in the order of the places, as the marks and the button have it as well. */
  const sizes = (): (string | undefined)[] => {
    const all = seats().map(({ dataset }) => dataset['place'])
    expect(marks().map(({ dataset }) => dataset['place'])).toEqual(all)
    expect(all[Number(small().dataset['seat']) - 1]).toBe('small')
    return all
  }
  const swaps = (): boolean => sight().hasAttribute('data-swap')
  /** Whose blurred picture is behind it all. */
  const behind = (): (string | null)[] =>
    [...document.querySelectorAll('[class*="backdrops"] > img')].map(one => one.hasAttribute('data-on') ? one.getAttribute('src') : null)
  let turns = 0
  /** One of the two begins a line of so many seconds. */
  const line = (avatar: string, seconds: number, turn = turns += 1): void => {
    act(() => { largeFace.follow({ turn, avatar, seconds, sounds: true }) })
    says(avatar)
  }
  const pass = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }

  it('has the first as large as one alone and the second small, and the name of the large one above', () => {
    const before = canvases()
    open()
    expect([sizes(), names()]).toEqual([['large', 'small'], ['Nova, listening', 'Eve, listening']])
    expect([title()?.textContent, title()?.getAttribute('role'), title()?.hasAttribute('data-fresh')]).toEqual(['Nova', null, false])
    expect([small().textContent, small().getAttribute('aria-label'), swaps()]).toEqual(['Eve', 'Show Eve large', false])
    expect(behind()).toEqual(['/voice-face/file?id=nova&name=picture', null])
    act(() => { closeFaceFull() })
    expect(seats().map(({ dataset }) => dataset['place'])).toEqual([undefined, undefined])
    expect([screen.queryByRole('button', { name: /large$/ }), canvases().map((canvas, at) => canvas === before[at])]).toEqual([null, [true, true]])
    expect(painted.made).toEqual(['nova', 'eve'])
  })

  it('has the two change places when the talk goes over, on the canvases they have, and is done with that after 680 ms', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const before = canvases()
    open()
    line('nova', 9)
    expect([sizes(), swaps(), shown()]).toEqual([['large', 'small'], false, ['1 talks', '2']])
    line('eve', 9)
    expect([sizes(), swaps(), shown()]).toEqual([['small', 'large'], true, ['1', '2 talks']])
    expect([title()?.textContent, title()?.hasAttribute('data-fresh'), behind()]).toEqual(['Eve', true, [null, '/voice-face/file?id=eve&name=picture']])
    expect(small().textContent).toBe('Nova')
    pass(679)
    expect(swaps()).toBe(true)
    pass(1)
    expect([swaps(), title()?.hasAttribute('data-fresh'), sizes()]).toEqual([false, false, ['small', 'large']])
    expect([names(), canvases().map((canvas, at) => canvas === before[at]), painted.made]).toEqual([['Nova, listening', 'Eve, talking'], [true, true], ['nova', 'eve']])
  })

  it('stays as it is for a remark, for the user, and while somebody thinks, with the mark on the small one', () => {
    open()
    line('nova', 9)
    line('eve', 1)
    expect([sizes(), shown(), title()?.textContent]).toEqual([['large', 'small'], ['1', '2 talks'], 'Nova'])
    live({ state: 'hearing', talking: undefined, caption: '' })
    expect([sizes(), shown()]).toEqual([['large', 'small'], ['1', '2']])
    live({ state: 'thinking', next: 'eve' })
    expect([sizes(), shown(), swaps()]).toEqual([['large', 'small'], ['1', '2 next'], false])
  })

  it('brings the small one forward at a press, which asks nothing of the server, and follows the talk again from the next line on', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    open()
    line('nova', 9, 1_001)
    const before = asked.length
    const button = small()
    button.focus()
    fireEvent.click(button)
    expect([sizes(), swaps(), title()?.textContent]).toEqual([['small', 'large'], true, 'Eve'])
    // The keyboard stays where it was, and brings the other one back.
    expect([small() === button, document.activeElement === button, button.getAttribute('aria-label')]).toEqual([true, true, 'Show Nova large'])
    pass(5_000)
    line('nova', 30, 1_001)
    expect([sizes(), swaps(), asked.length]).toEqual([['small', 'large'], false, before])
    line('nova', 9, 1_002)
    expect([sizes(), swaps()]).toEqual([['large', 'small'], true])
  })

  it('turns back in the middle of a change, which then takes its whole time again', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    open()
    fireEvent.click(small())
    pass(400)
    fireEvent.click(small())
    expect([sizes(), swaps()]).toEqual([['large', 'small'], true])
    pass(679)
    expect(swaps()).toBe(true)
    pass(1)
    expect(swaps()).toBe(false)
  })

  it('has each of the two keep to the corner that the mouth of the other one leaves free, whichever is large', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    /** Who has the upper corner as the small one, in the order of the places, and whether the small one there is now has it. */
    const raised = (): boolean[] => {
      const all = seats().map(({ dataset }) => 'raised' in dataset)
      expect(marks().map(({ dataset }) => 'raised' in dataset)).toEqual(all)
      expect('raised' in small().dataset).toBe(all[Number(small().dataset['seat']) - 1])
      return all
    }
    open()
    expect(raised()).toEqual([false, false])
    // Eve looks to the right. She is small now, and nothing is in the way of Nova's mouth.
    act(() => { noteMouth('eve', 'right') })
    expect([sizes(), raised(), 'raised' in small().dataset]).toEqual([['large', 'small'], [true, false], false])
    // Nova grows from where she is going to be, and Eve comes back where Nova leaves room: neither jumps when the change is over.
    fireEvent.click(small())
    expect([sizes(), swaps(), raised(), 'raised' in small().dataset]).toEqual([['small', 'large'], true, [true, false], true])
    pass(680)
    expect([sizes(), swaps(), raised(), 'raised' in small().dataset]).toEqual([['small', 'large'], false, [true, false], true])
    fireEvent.click(small())
    expect([sizes(), swaps(), raised(), 'raised' in small().dataset]).toEqual([['large', 'small'], true, [true, false], false])
    act(() => { closeFaceFull() })
    expect(seats().some(({ dataset }) => 'raised' in dataset)).toBe(false)
  })

  it('goes on with a change while the face that comes forward loads or fails, and says on the small one what is wrong with that', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    open()
    await use(NOVA, EVE, { second: 'loading' })
    expect([small().textContent, note()]).toEqual(['EveLoading…', undefined])
    fireEvent.click(small())
    expect([sizes(), swaps(), note()?.textContent, small().textContent]).toEqual([['small', 'large'], true, 'Eve’s face is loading…', 'Nova'])
    await use(NOVA, EVE, { second: 'failed' })
    expect([sizes(), swaps(), note()?.textContent]).toEqual([['small', 'large'], true, 'Eve’s face did not load.Try again'])
    pass(680)
    fireEvent.click(small())
    expect([sizes(), small().textContent, small().querySelector('small')?.dataset['tone']]).toEqual([['large', 'small'], 'EveDoes not move', 'wrong'])
    expect(note()?.textContent).toBe('Eve’s face did not load.Try again')
    await use(NOVA, EVE)
    expect([sizes(), small().textContent, note()]).toEqual([['large', 'small'], 'Eve', undefined])
  })

  it('has the first large again, without a change, when the one who comes forward is exchanged for another', async () => {
    const [nova] = canvases()
    open()
    fireEvent.click(small())
    expect(swaps()).toBe(true)
    await use(NOVA, IDA)
    expect([sizes(), swaps(), title()?.textContent, small().textContent]).toEqual([['large', 'small'], false, 'Nova', 'Ida'])
    expect([canvases()[0] === nova, painted.made]).toEqual([true, ['nova', 'eve', 'ida']])
    // And the large one stays where it is when the other one is exchanged, or the two change places in the settings.
    fireEvent.click(small())
    await use(EVE, IDA)
    expect([sizes(), title()?.textContent]).toEqual([['small', 'large'], 'Ida'])
    await use(IDA, EVE)
    expect([sizes(), title()?.textContent, names()]).toEqual([['large', 'small'], 'Ida', ['Ida, listening', 'Eve, listening']])
  })

  it('is that of a single face as soon as one talks alone, also when the second was large or on its way', async () => {
    const [nova] = canvases()
    open()
    fireEvent.click(small())
    await use(NOVA, null)
    const alone = (): unknown[] => [
      sight().hasAttribute('data-several'), swaps(), marks().length, screen.queryByRole('button', { name: /large$/ }), behind(),
      seats().map(({ dataset }) => Object.keys(dataset)), title()?.textContent, title()?.getAttribute('role'), names(),
    ]
    expect(alone()).toEqual([false, false, 0, null, [], [[]], 'Nova', 'status', ['The assistant’s face']])
    expect([canvases()[0] === nova, document.querySelectorAll('img[class*="backdrop"]').length]).toEqual([true, 1])
    // It begins with the first again.
    await use(NOVA, EVE)
    expect([sizes(), swaps()]).toEqual([['large', 'small'], false])
  })

  it('is left in the middle of a change, which is over when it is opened again', () => {
    open()
    fireEvent.click(small())
    act(() => { closeFaceFull() })
    expect(swaps()).toBe(false)
    open()
    expect([sizes(), swaps(), title()?.hasAttribute('data-fresh')]).toEqual([['small', 'large'], false, false])
  })

  it('has the first face alone where the server draws one, under its own name, whoever talks', async () => {
    status = { ...status, double: { on: true, second: 'eve' } }
    await send([{ type: 'state', shown: true, state: 'ready', message: '', face: NOVA }])
    open()
    line('eve', 9)
    expect([names(), title()?.textContent, title()?.getAttribute('role'), sight().hasAttribute('data-several')]).toEqual([['The assistant’s face'], 'Nova', 'status', false])
    expect(screen.queryByRole('button', { name: /large$/ })).toBeNull()
  })

  it('has the name of whoever talks while the faces are hidden', async () => {
    open()
    await send([{ type: 'state', shown: false, state: 'off', message: '', face: NOVA, second: { face: EVE, state: 'off', message: '' } }])
    expect([seats(), title()?.textContent]).toEqual([[], 'Nova'])
    line('eve', 1)
    expect(title()?.textContent).toBe('Eve')
  })

  it('has no HD over the desktop for two, and has it for one', async () => {
    // The browser's own full screen, as far as it matters here.
    let filled: Element | null = null
    const turn = (to: Element | null): Promise<void> => {
      filled = to
      document.dispatchEvent(new Event('fullscreenchange'))
      return Promise.resolve()
    }
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => filled })
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: () => turn(null) })
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value(this: HTMLElement) { return turn(this) } })
    const hd = (): string[] => asked.filter(line => line.startsWith('hd') || line.includes('hd=1'))
    act(() => { openFaceFull('face', 'desktop') })
    await arrive()
    expect(getFaceFull()?.way).toBe('desktop')
    expect(hd()).toEqual([])
    await use(NOVA, null)
    expect(hd()).toEqual(['hd {"stream":"s","hd":true}', 'file?id=nova&name=picture&hd=1'])
    await use(NOVA, EVE)
    expect(hd().at(-1)).toBe('hd {"stream":"s","hd":false}')
    act(() => { closeFaceFull() })
    await arrive()
    Reflect.deleteProperty(document, 'fullscreenElement')
    Reflect.deleteProperty(document, 'exitFullscreen')
    Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
  })
})
