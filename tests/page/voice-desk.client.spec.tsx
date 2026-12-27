// @vitest-environment jsdom
// The talk on the PC, where it has the whole page, with a server, a session and a painter that the test plays: who of one, two or
// three is large and where the others are, that this follows the talk and a press without a canvas being made anew, what stands
// there with no face to be seen, the line that is left over Claude Code, and where a request is asked. How it looks takes a browser.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPanel } from '../../page/shell.tsx'
import type { DeskTab } from '../../page/voice-desk-tab.ts'
import { openFace, pageFace } from '../../page/voice-face.ts'
import type { FaceView } from '../../page/voice-face.ts'
import type { FaceEyes } from '../../page/voice-face-life.ts'
import { largeFace, noteMiddle } from '../../page/voice-face-view.ts'
import type { LiveVoice } from '../../page/voice-live.ts'
import { VoiceDesk } from '../../page/VoiceDesk.tsx'
import { passMoment } from './requests-settled.ts'

const voice = vi.hoisted(() => {
  const on = {
    phase: 'on', noBargeIn: '', micLost: false, noWhisper: false, typesOnly: false, soundBlocked: false, problem: '', fate: 'ended', engines: null,
    view: { state: 'listening', transcript: '', caption: '', canStop: false, lines: [], worker: null, asks: [], notice: '', muted: false, chatOnly: false },
  }
  const state: object = on
  return { on, state, listeners: new Set<() => void>(), answers: [] as unknown[] }
})
vi.mock('../../page/voice-live.ts', async original => ({
  ...await original<object>(),
  getLiveVoice: () => voice.state as LiveVoice,
  subscribeLiveVoice: (listener: () => void) => {
    voice.listeners.add(listener)
    return () => { voice.listeners.delete(listener) }
  },
  answerLiveAsk: (...answer: unknown[]) => {
    voice.answers.push(answer)
    return Promise.resolve()
  },
}))

const painted = vi.hoisted(() => ({ made: [] as string[] }))
vi.mock('../../page/voice-face-paint.ts', () => ({
  createFacePainter: (_canvas: unknown, { face }: { face: { id: string } }) => {
    painted.made.push(face.id)
    return {
      speech: () => undefined, rest: () => undefined, empty: () => undefined, lids: () => undefined, draw: () => undefined,
      live: () => false, close: () => undefined,
    }
  },
}))

const NOVA = { id: 'nova', kind: 'image', width: 768, height: 768, frames: 1, name: 'Nova', colour: '#ff8f45', hd: true }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', colour: '#b5e0ff' }
const IDA = { ...NOVA, id: 'ida', name: 'Ida', colour: '#ffe08a' }
const PERMISSION = { askId: 'p1', kind: 'permission', title: 'Claude Code wants to run a command', detail: 'pnpm run build', options: [] }

class Bitmap {
  width = 1
  height = 1
  close = (): void => undefined
}

let stream: ReadableStreamDefaultController<Uint8Array> | null
let status: Record<string, unknown>
let close: () => void

const arrive = async (): Promise<void> => {
  await act(async () => { for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => { setImmediate(resolve) }) })
}
async function send(record: object): Promise<void> {
  const text = new TextEncoder().encode(JSON.stringify(record))
  const bytes = new Uint8Array(8 + text.length)
  new DataView(bytes.buffer).setUint32(0, text.length, true)
  bytes.set(text, 8)
  stream?.enqueue(bytes)
  await arrive()
}
/** Have the server draw one or two of them, or none. */
async function use(first: object | null, second: object | null = null, isShown = true): Promise<void> {
  status = { ...status, shown: isShown, double: { on: second !== null, second: second === null ? '' : 'eve' } }
  await send({
    type: 'state', shown: isShown, state: 'ready', message: '', face: first,
    second: second === null ? null : { face: second, state: 'ready', message: '' },
  })
}
/** Change the session. */
function live(view: object): void {
  act(() => {
    const now = voice.state as LiveVoice
    voice.state = { ...now, view: { ...now.view, ...view } }
    for (const listener of [...voice.listeners]) listener()
  })
}
let turns = 0
/** One of them begins a line of so many seconds. */
function line(avatar: string, seconds: number): void {
  turns += 1
  act(() => { largeFace.follow({ turn: turns, avatar, seconds, sounds: true }) })
  live({ state: 'speaking', talking: avatar, caption: 'The lake is quiet.' })
}

const offer = { gear: <button type="button">Settings</button> }
let shown: ReturnType<typeof render>
const go = (tab: DeskTab): void => { shown.rerender(<VoiceDesk {...offer} tab={tab} />) }

const chat = (): HTMLElement => document.querySelector('.cc-desk-chat') as HTMLElement
const talkLine = (): HTMLElement => screen.getByRole('group', { name: 'The talk' })
const place = (): HTMLElement | null => document.querySelector('[data-face="box"]')
const seats = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[class*="seat"]')]
const canvases = (): (HTMLCanvasElement | null)[] => seats().map(seat => seat.querySelector('canvas'))
/** Who is where: the place of each in the talk, with 'large' or the place beside that. */
const where = (): string[] => seats().map(({ dataset }) =>
  `${dataset['seat'] ?? ''} ${dataset['place'] === 'small' ? `beside ${dataset['slot'] ?? ''}` : dataset['place'] ?? ''}`)
const title = (): string | null | undefined => document.querySelector('[data-face-name]')?.textContent
const small = (name: string): HTMLElement => screen.getByRole('button', { name: `Show ${name} large` })

beforeEach(async () => {
  setPanel('voice')
  stream = null
  voice.state = voice.on
  voice.answers.length = 0
  painted.made.length = 0
  status = { shown: true, state: 'ready', message: '', selected: 'nova', faces: [NOVA, EVE, IDA], double: { on: true, second: 'eve' } }
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.stubGlobal('ImageBitmap', Bitmap)
  vi.stubGlobal('createImageBitmap', () => Promise.resolve(new Bitmap()))
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 1_570 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 860 })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith('/voice-face/stream')) return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } })))
    if (url.startsWith('/voice-face/show')) status = { ...status, ...JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as object }
    return Promise.resolve(url.startsWith('/voice-face/file') ? new Response('file') : Response.json(status))
  }))
  act(() => { close = openFace() })
  await arrive()
  shown = render(<VoiceDesk {...offer} tab="chat" />)
  await send({ type: 'hello', stream: 's', double: true })
  await use(NOVA, EVE)
})
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  largeFace.seats(null)
  largeFace.over()
  act(() => { close() })
  await arrive()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
  Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight')
  localStorage.clear()
})

describe('the chat with faces', () => {
  it('has a single one large, with its name above and nobody beside it', async () => {
    await use(NOVA)
    expect([where(), title(), place()?.dataset['desk'], place()?.hasAttribute('data-tight')]).toEqual([[' '], 'Nova', 'wide', true])
    expect(screen.queryByRole('button', { name: /large$/ })).toBeNull()
    expect(place()?.style.getPropertyValue('--width')).toBe(place()?.style.getPropertyValue('--large'))
    const mark = document.querySelector<HTMLElement>('[class*="mark"]')
    expect('talks' in (mark?.dataset ?? {})).toBe(false)
    // The session does not say who speaks while there is one.
    live({ state: 'speaking', talking: undefined, caption: 'The lake is quiet.' })
    expect('talks' in (mark?.dataset ?? {})).toBe(true)
  })

  it('has the second one as a strip of the same height, which shows its face wherever that is in the picture', () => {
    expect([where(), title(), small('Eve').textContent]).toEqual([['1 large', '2 beside 1'], 'Nova', 'Eve'])
    expect(document.querySelector('[data-strip]')).not.toBeNull()
    const from = (): number => Number.parseInt(seats()[1]?.style.getPropertyValue('--from') ?? '', 10)
    const before = from()
    expect(before).toBeGreaterThan(0)
    // Its eyes are at the right of the picture.
    act(() => { noteMiddle('eve', { at: () => [{ x: 0.7 }, { x: 0.8 }] } as unknown as FaceEyes, 1) })
    const [large = 0, width = 0] = ['--large', '--small'].map(name => Number.parseInt(place()?.style.getPropertyValue(name) ?? '', 10))
    expect(from()).toBeGreaterThan(before)
    expect([from() < 0.7 * large, from() + width > 0.8 * large, from() + width <= large]).toEqual([true, true, true])
  })

  it('has the sentence and the buttons under them, and the conversation with what belongs to it at their side', () => {
    line('nova', 9)
    const [faces, side] = chat().children
    expect([faces?.className, side?.className]).toEqual(['cc-desk-faces', 'cc-desk-side'])
    expect(faces?.textContent).toContain('The lake is quiet.')
    for (const name of ['Mute mic', 'Settings']) expect(within(faces as HTMLElement).getByRole('button', { name })).toBeTruthy()
    expect(within(side as HTMLElement).getByRole('list', { name: 'Recent conversation' })).toBeTruthy()
    expect(within(side as HTMLElement).getByRole('button', { name: 'Type a message' })).toBeTruthy()
  })

  it('has the two change places with the talk and at a press, on the canvases they have', () => {
    const before = canvases()
    line('nova', 9)
    expect(where()).toEqual(['1 large', '2 beside 1'])
    line('eve', 9)
    expect([where(), title(), document.querySelector('[data-swap]') !== null]).toEqual([['1 beside 1', '2 large'], 'Eve', true])
    fireEvent.click(small('Nova'))
    expect([where(), title()]).toEqual([['1 large', '2 beside 1'], 'Nova'])
    expect([canvases().map((canvas, at) => canvas === before[at]), painted.made]).toEqual([[true, true], ['nova', 'eve']])
  })

  describe('and a third one', () => {
    /** Add one to those that the page has. */
    async function withThird(): Promise<void> {
      const view = pageFace.view()
      const face = { ...view.second?.face, id: IDA.id, named: { name: IDA.name, colour: IDA.colour } }
      const three = { ...view, third: { face, state: 'ready', message: '' } } as unknown as FaceView
      vi.spyOn(pageFace, 'view').mockImplementation(() => three)
      live({})
      go('chat')
      await arrive()
    }

    it('has the others in two places beside the large one, of which only the one that is asked for changes', async () => {
      const before = canvases()
      await withThird()
      expect([where(), document.querySelector('[data-strip]')]).toEqual([['1 large', '2 beside 1', '3 beside 2'], null])
      expect(canvases().slice(0, 2)).toEqual(before)
      const all = canvases()

      fireEvent.click(small('Ida'))
      expect([where(), title()]).toEqual([['1 beside 2', '2 beside 1', '3 large'], 'Ida'])
      expect(seats().map(({ dataset }) => 'still' in dataset)).toEqual([false, true, false])
      line('eve', 9)
      expect([where(), title()]).toEqual([['1 beside 2', '2 large', '3 beside 1'], 'Eve'])
      expect([canvases().map((canvas, at) => canvas === all[at]), painted.made]).toEqual([[true, true, true], ['nova', 'eve', 'ida']])
    })

    it('has all of them in the line over Claude Code', async () => {
      await withThird()
      go('claude')
      expect(within(talkLine()).getAllByRole('img').map(one => one.getAttribute('alt'))).toEqual(['Nova', 'Eve', 'Ida'])
    })
  })
})

describe('the chat without a face to be seen', () => {
  it('has their names in one line with the buttons, and goes on from there with the faces', async () => {
    const section = chat()
    const list = screen.getByRole('list', { name: 'Recent conversation' })
    fireEvent.click(screen.getByRole('button', { name: 'Hide faces' }))
    await arrive()
    expect([chat().hasAttribute('data-bare'), place(), seats()]).toEqual([true, null, []])
    line('eve', 9)
    const names = [...document.querySelectorAll<HTMLElement>('[class*="names"] > span')]
    expect(names.map(one => [one.textContent, 'quiet' in one.dataset])).toEqual([['Nova', true], ['Eve', false]])
    fireEvent.click(screen.getByRole('button', { name: 'Show faces' }))
    await arrive()
    expect([chat().hasAttribute('data-bare'), seats()].map(one => Array.isArray(one) ? one.length : one)).toEqual([false, 2])
    // The conversation stays where it is, with what has been scrolled and typed there.
    expect([chat() === section, screen.getByRole('list', { name: 'Recent conversation' }) === list]).toEqual([true, true])
  })

  it('says so where there is none at all, with the way to the settings', async () => {
    const onSetUp = vi.fn()
    shown.rerender(<VoiceDesk {...offer} onSetUp={onSetUp} tab="chat" />)
    await use(null)
    expect(chat().hasAttribute('data-bare')).toBe(true)
    expect(chat().textContent).toContain('There is no face yet.')
    fireEvent.click(screen.getByRole('button', { name: 'Add a face' }))
    expect(onSetUp).toHaveBeenCalledTimes(1)
  })
})

describe('the line of the talk over Claude Code', () => {
  it('has who talks, how it stands, the sentence, and the two buttons that cannot wait', () => {
    line('eve', 9)
    live({ canStop: true })
    go('claude')
    const pictures = within(talkLine()).getAllByRole('img')
    expect(pictures.map(one => [one.getAttribute('src'), 'talks' in one.dataset])).toEqual([
      ['/voice-face/file?id=nova&name=picture', false], ['/voice-face/file?id=eve&name=picture', true],
    ])
    expect(talkLine().querySelector('.cc-desk-says')?.getAttribute('title')).toBe('The lake is quiet.')
    expect(within(talkLine()).getByRole<HTMLButtonElement>('button', { name: 'Stop talking' }).disabled).toBe(false)
    expect(within(talkLine()).getByRole('button', { name: 'Mute mic' })).toBeTruthy()
    live({ canStop: false })
    expect(within(talkLine()).getByRole<HTMLButtonElement>('button', { name: 'Stop talking' }).disabled).toBe(true)
  })

  it('has no pictures while the user has the faces hidden, nor is there a line in the chat', async () => {
    expect(screen.queryByRole('group', { name: 'The talk' })).toBeNull()
    go('claude')
    await use(NOVA, EVE, false)
    expect(within(talkLine()).queryAllByRole('img')).toEqual([])
  })

  it('leaves the chat in the page, out of view, with the canvases it has', () => {
    const [before, section] = [canvases(), chat()]
    go('claude')
    const view = section.parentElement
    expect([view?.style.display, view?.getAttribute('role'), view?.getAttribute('aria-labelledby')]).toEqual(['none', 'tabpanel', 'cc-desk-tab-chat'])
    go('chat')
    expect([view?.style.display, chat() === section, canvases().every((canvas, at) => canvas === before[at])]).toEqual(['', true, true])
    expect(painted.made).toEqual(['nova', 'eve'])
  })
})

describe('a request of Claude Code', () => {
  const allow = (): HTMLElement[] => screen.queryAllByRole('button', { name: /^Allow/ })

  it('is asked in the chat, at the end of the conversation', () => {
    live({ asks: [PERMISSION] })
    expect(allow()).toHaveLength(1)
    expect(allow()[0]?.closest('.cc-desk-side')).not.toBeNull()
  })

  it('is asked over Claude Code as well, and leaves the keyboard on its tab once it is answered', () => {
    const tab = document.createElement('button')
    tab.id = 'cc-desk-tab-claude'
    document.body.append(tab)
    live({ asks: [PERMISSION] })
    go('claude')
    const [button] = allow()
    expect([allow().length, button?.closest('.cc-desk-asked') === null]).toEqual([1, false])
    button?.focus()
    passMoment()
    if (button !== undefined) fireEvent.click(button)
    expect(voice.answers).toHaveLength(1)
    live({ asks: [] })
    expect(document.activeElement).toBe(tab)
    tab.remove()
  })
})
