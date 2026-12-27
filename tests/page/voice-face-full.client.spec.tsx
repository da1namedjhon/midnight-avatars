// @vitest-environment jsdom
// The full screen view of the face: how it opens and ends on the page and on the desktop,
// also when the browser refuses its full screen or leaves it by itself, what the view
// offers, and that the face in it is the one that was in the small box. The server's side
// of the face, the voice session and the browser's full screen are played here; the box,
// the view and the settings are real. How it looks, and that no terminal is resized by it,
// takes a browser.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createRef } from 'react'
import type { ReactElement, RefObject } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeFaceFull, FULL_WAYS, getFaceFull, holdSize, openFaceFull, subscribeFaceFull } from '../../page/voice-face-full.ts'
import { openFace, pageFace } from '../../page/voice-face.ts'
import { parseFaceStatus } from '../../page/voice-face-host.ts'
import type { LiveVoice } from '../../page/voice-live.ts'
import { openSay, writeSay } from '../../page/voice-live-say.ts'
import { VoiceFacePlace } from '../../page/VoiceFace.tsx'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'
import { passMoment } from './requests-settled.ts'

/** The voice session, and what was asked of it. */
const voice = vi.hoisted(() => {
  const on: LiveVoice = {
    phase: 'on',
    view: {
      state: 'listening', transcript: '', caption: '', canStop: false, lines: [], worker: null, asks: [], notice: '',
      muted: false, chatOnly: null,
    },
    noBargeIn: '',
    micLost: false, noWhisper: false, typesOnly: false,
    soundBlocked: false,
    problem: '',
    fate: 'ended',
    engines: null,
  }
  return { on, state: on, listeners: new Set<() => void>(), asked: [] as unknown[] }
})

vi.mock('../../page/voice-live.ts', () => {
  const does = (name: string, result?: unknown) => (...args: unknown[]) => {
    voice.asked.push([name, ...args])
    return result
  }
  return {
    getLiveVoice: () => voice.state,
    subscribeLiveVoice: (listener: () => void) => {
      voice.listeners.add(listener)
      return () => { voice.listeners.delete(listener) }
    },
    toggleLiveMute: () => { voice.asked.push(['mute']) },
    stopLiveTalking: does('stop talking'),
    sayToLiveVoice: does('say', true),
    toggleLiveChatOnly: does('chat only', Promise.resolve()),
    stopLiveVoice: does('end voice', Promise.resolve()),
    stopLiveWork: does('stop work', Promise.resolve()),
    answerLiveAsk: does('answer', Promise.resolve()),
  }
})

/** Change the session, and its view with it. */
function live(view: Partial<LiveVoice['view']>, rest: Partial<LiveVoice> = {}): void {
  act(() => {
    voice.state = { ...voice.state, ...rest, view: { ...voice.state.view, ...view } }
    for (const listener of [...voice.listeners]) listener()
  })
}

const FACE = { id: 'aaaaaaaaaaaa', kind: 'image', width: 768, height: 1024, frames: 1 }

let held: Record<string, unknown>
let requests: string[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
let close: () => void

const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }) }

/** The server reports how the face stands. */
async function face(state: string, message = ''): Promise<void> {
  const text = new TextEncoder().encode(JSON.stringify({ type: 'state', shown: held['shown'], state, message, face: FACE }))
  const bytes = new Uint8Array(8 + text.length)
  new DataView(bytes.buffer).setUint32(0, text.length, true)
  bytes.set(text, 8)
  stream?.enqueue(bytes)
  await settle()
}

beforeEach(() => {
  voice.state = voice.on
  voice.asked = []
  held = { shown: true, state: 'off', message: '', selected: FACE.id, faces: [FACE], preparing: null, problem: '' }
  requests = []
  stream = null
  close = () => undefined
  vi.stubGlobal('fetch', vi.fn((address: string, init?: RequestInit) => {
    const url = address.replace(/[?&]double=1&triple=1$/, '')
    requests.push(`${init?.method ?? 'GET'} ${url}`)
    if (url === '/voice-face/stream') {
      init?.signal?.addEventListener('abort', () => { stream = null })
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } })))
    }
    if (url === '/voice-face/select') held = { ...held, selected: (JSON.parse(init?.body as string) as { id: string }).id }
    if (url === '/voice-face/show') held = { ...held, shown: (JSON.parse(init?.body as string) as { shown: boolean }).shown }
    return Promise.resolve(Response.json(held))
  }))
})

/** How much the played browser has yet to do. */
let underWay = 0

/** The browser's own full screen, as far as the view uses it. */
interface Browser {
  /** What it was asked, in order. */
  readonly calls: string[]
  /** Leave it as F11 and the browser's Escape do. */
  leave: () => void
}

/**
 * Give jsdom a full screen like a browser's: it comes a moment after it was asked for, and
 * the page has its size back only some time after it was left.
 * @param refuses - whether the browser says no.
 * @returns the browser's side of it.
 */
function browser(refuses = false): Browser {
  const calls: string[] = []
  const small = [window.innerWidth, window.innerHeight] as const
  let shown: Element | null = null
  const soon = (run: () => void, ms: number): void => {
    underWay += 1
    setTimeout(() => {
      underWay -= 1
      act(run)
    }, ms)
  }
  const size = ([width, height]: readonly [number, number]): void => {
    vi.stubGlobal('innerWidth', width)
    vi.stubGlobal('innerHeight', height)
    window.dispatchEvent(new Event('resize'))
  }
  const turn = (to: Element | null): void => {
    shown = to
    document.dispatchEvent(new Event('fullscreenchange'))
  }
  const leave = (): void => {
    turn(null)
    soon(() => { size(small) }, 10)
  }
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => shown })
  Object.defineProperty(document, 'exitFullscreen', {
    configurable: true,
    value: () => {
      calls.push('exit')
      return new Promise<void>((resolve) => { soon(() => { leave(); resolve() }, 1) })
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
    configurable: true,
    value(this: HTMLElement) {
      calls.push(`request ${this.getAttribute('role') ?? this.tagName}`)
      return new Promise<void>((resolve, reject) => {
        soon(() => {
          if (refuses) {
            reject(new TypeError('Permissions check failed'))
            return
          }
          size([1920, 1080])
          turn(this)
          resolve()
        }, 1)
      })
    },
  })
  return { calls, leave: () => { act(leave) } }
}

/** Until the browser has gone to its full screen or left it, and the page has its size, however long that takes. */
async function moved(): Promise<void> {
  // What it does next follows from what it has just done.
  for (let still = 0; still < 3; still = underWay === 0 ? still + 1 : 0) await settle()
}

afterEach(async () => {
  act(() => {
    closeFaceFull()
    openSay(false)
    writeSay('')
  })
  await moved()
  expect(getFaceFull()).toBeNull()
  cleanup()
  close()
  held = { ...held, shown: true }
  await pageFace.show(true)
  Reflect.deleteProperty(document, 'fullscreenElement')
  Reflect.deleteProperty(document, 'exitFullscreen')
  Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
  vi.unstubAllGlobals()
  localStorage.clear()
})

/** The page: a column with the face, the talk and the gear, and something else beside it. */
function Page({ gear, onSetUp }: { gear: RefObject<HTMLButtonElement | null>; onSetUp: () => void }): ReactElement {
  return (
    <>
      <button type="button">New chat</button>
      <main>
        <div>
          <VoiceFacePlace onSetUp={onSetUp} gear={gear} />
          <section aria-label="Voice session">
            <button type="button" ref={gear as RefObject<HTMLButtonElement>}>Voice settings</button>
          </section>
        </div>
        <textarea aria-label="Terminal" />
      </main>
    </>
  )
}

/** Draw the page with a session running and a face that is ready. */
async function page(): Promise<{ setUps: () => number }> {
  let setUps = 0
  render(<Page gear={createRef()} onSetUp={() => { setUps += 1 }} />)
  act(() => { close = openFace() })
  await settle()
  await face('ready')
  return { setUps: () => setUps }
}

const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name })
const press = (name: string): void => { fireEvent.click(button(name)) }
const view = (): HTMLElement | null => screen.queryByRole('dialog', { name: 'Talking face, full screen' })
/** The view with the face in it, opened from the box, and from there on the desktop. */
async function open(way: 'Fill page' | 'Fill desktop' = 'Fill page'): Promise<HTMLElement> {
  await page()
  button('Fill page').focus()
  press('Fill page')
  if (way === 'Fill desktop') press(way)
  const shown = view()
  if (shown === null) throw new Error('no view')
  return shown
}

describe('going to full screen', () => {
  it('opens from the button beside Hide face, and ends with the one in the view', async () => {
    await page()
    expect(view()).toBeNull()
    expect(button('Fill page').parentElement).toBe(button('Hide face').parentElement)
    press('Fill page')
    expect(view()).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Fill page' })).toBeNull()
    press('Exit full screen')
    expect(view()).toBeNull()
    expect(button('Fill page')).toBeTruthy()
  })

  it('stores nothing, so that a page always opens without it', async () => {
    const stored = (): [string, unknown][] => Object.entries(localStorage)
    const before = stored()
    await open()
    expect(stored()).toEqual(before)
    vi.resetModules()
    const loadedAnew = await import('../../page/voice-face-full.ts')
    expect([getFaceFull(), loadedAnew.getFaceFull()]).toEqual([{ from: 'face', way: 'page', refused: false, settings: false }, null])
  })

  it('keeps the face it is, and asks nothing of the server on the way in or out', async () => {
    await page()
    const [holder, before] = [screen.getByRole('img'), requests.length]
    const [picture, strip] = [holder.querySelector('img'), screen.getByRole('region', { name: 'Voice session' })]
    press('Fill page')
    await settle()
    expect(screen.getByRole('img', { name: 'The assistant’s face' })).toBe(holder)
    expect(view()?.contains(holder)).toBe(true)
    press('Exit full screen')
    await settle()
    expect([screen.getByRole('img'), holder.querySelector('img')]).toEqual([holder, picture])
    expect(screen.getByRole('region', { name: 'Voice session' })).toBe(strip)
    expect(requests).toHaveLength(before)
    expect(stream).not.toBeNull()
  })

  it('has the shape of the picture to show all of it', async () => {
    const shown = await open()
    expect(within(shown).getByRole('img').closest<HTMLElement>('[style*="--ratio"]')?.style.getPropertyValue('--ratio')).toBe('0.75')
  })

  it('ends with the session, and with the page', async () => {
    await open()
    act(() => { close() })
    expect([view(), getFaceFull()]).toEqual([null, null])
    cleanup()
    await open()
    cleanup()
    expect(getFaceFull()).toBeNull()
  })
})

describe('the whole desktop', () => {
  it('says quietly why the face is not sharp for a while, and goes on', async () => {
    browser()
    const tell = async (header: object): Promise<void> => {
      const text = new TextEncoder().encode(JSON.stringify(header))
      const bytes = new Uint8Array(8 + text.length)
      new DataView(bytes.buffer).setUint32(0, text.length, true)
      bytes.set(text, 8)
      stream?.enqueue(bytes)
      await settle()
    }
    const why = 'The PC is busy, so the face is not sharp for now.'
    held = { ...held, faces: [{ ...FACE, hd: true }] }
    act(() => { pageFace.sharpen(true) })
    const shown = await open('Fill desktop')
    await moved()
    await tell({ type: 'hd', state: 'loading', why: '', message: '' })
    expect(within(shown).queryByText(why)).toBeNull()
    await tell({ type: 'hd', state: 'off', why: 'slow', message: why })
    const line = within(shown).getByText(why)
    expect([line.getAttribute('role'), line.title]).toEqual(['status', why])
    expect([within(shown).queryByRole('alert'), view()]).toEqual([null, shown])
    await tell({ type: 'hd', state: 'ready', why: '', message: '' })
    expect(within(shown).queryByText(why)).toBeNull()
    act(() => { pageFace.sharpen(false) })
  })

  it('shows the same view with the same face through the browser, and gives everything back on the way out', async () => {
    const { calls } = browser()
    await page()
    const [holder, before] = [screen.getByRole('img'), requests.length]
    button('Fill page').focus()
    press('Fill page')
    press('Fill desktop')
    await moved()
    const shown = view()
    expect(calls).toEqual(['request dialog'])
    expect(document.fullscreenElement).toBe(shown)
    expect(shown?.contains(holder)).toBe(true)
    expect(getFaceFull()).toMatchObject({ way: 'desktop', refused: false })
    press('Exit full screen')
    await moved()
    expect([view(), getFaceFull(), document.fullscreenElement]).toEqual([null, null, null])
    expect(calls).toEqual(['request dialog', 'exit'])
    expect(screen.getByRole('img')).toBe(holder)
    expect(requests).toHaveLength(before)
    expect(document.activeElement).toBe(button('Fill page'))
    expect(document.querySelectorAll('[inert]')).toHaveLength(0)
  })

  it('has the same buttons, captions and field as the page, and keeps the keyboard', async () => {
    browser()
    const shown = await open('Fill desktop')
    await moved()
    expect(document.activeElement).toBe(shown)
    expect(screen.getByLabelText('Terminal').hasAttribute('inert')).toBe(true)
    live({ caption: 'The tests are green.', state: 'speaking', canStop: true })
    expect(within(shown).getByRole('group', { name: 'Captions' }).textContent).toBe('The tests are green.')
    press('Stop talking')
    press('Type a message')
    fireEvent.change(screen.getByRole('textbox', { name: 'Message the voice' }), { target: { value: 'Go on' } })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message the voice' }), { key: 'Enter' })
    expect(voice.asked).toEqual([['stop talking'], ['say', 'Go on']])
  })

  it.each([
    ['Escape on the view', () => { fireEvent.keyDown(view() as HTMLElement, { key: 'Escape' }) }, ['request dialog', 'exit']],
    ['F11 or Escape in the browser', (self: Browser) => { self.leave() }, ['request dialog']],
    ['the end of the session', () => { act(() => { close() }) }, ['request dialog', 'exit']],
    ['the page being put away', () => { act(() => { closeFaceFull() }) }, ['request dialog', 'exit']],
  ])('is left for good by %s', async (_name, leave, calls) => {
    const self = browser()
    await open('Fill desktop')
    await moved()
    leave(self)
    await moved()
    expect([view(), getFaceFull(), document.fullscreenElement]).toEqual([null, null, null])
    expect(self.calls).toEqual(calls)
    // Nothing is left that would open or close it later.
    act(() => { document.dispatchEvent(new Event('fullscreenchange')) })
    expect(getFaceFull()).toBeNull()
  })

  it('is left for good, too, where the page had been filled before', async () => {
    const self = browser()
    await open()
    press('Fill desktop')
    await moved()
    self.leave()
    await moved()
    expect([view(), getFaceFull()]).toEqual([null, null])
    // The button that was pressed on the box.
    expect(document.activeElement).toBe(button('Fill page'))
  })

  it('and the page are changed over directly, with one view all the way', async () => {
    const self = browser()
    const shown = await open()
    const opened = vi.fn()
    const off = subscribeFaceFull(() => { opened(getFaceFull()?.way) })
    expect(screen.queryByRole('button', { name: 'Fill page' })).toBeNull()
    press('Fill desktop')
    await moved()
    expect([view(), document.fullscreenElement]).toEqual([shown, shown])
    expect(screen.queryByRole('button', { name: 'Fill desktop' })).toBeNull()
    press('Fill page')
    await moved()
    expect([view(), document.fullscreenElement]).toEqual([shown, null])
    press('Fill desktop')
    await moved()
    expect([view(), document.fullscreenElement]).toEqual([shown, shown])
    press('Fill page')
    await moved()
    press('Exit full screen')
    expect(view()).toBeNull()
    off()
    expect(opened.mock.calls.flat()).toEqual(['desktop', 'page', 'desktop', 'page', undefined])
    expect(self.calls).toEqual(['request dialog', 'exit', 'request dialog', 'exit'])
  })

  it('is given back when the view was closed while the browser was still on its way there', async () => {
    const self = browser()
    await open('Fill desktop')
    press('Exit full screen')
    await moved()
    expect([view(), getFaceFull(), document.fullscreenElement]).toEqual([null, null, null])
    expect(self.calls).toEqual(['request dialog', 'exit'])
  })

  it('falls back to the page when the browser refuses it, and says so for a moment', async () => {
    const { calls } = browser(true)
    await page()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const pass = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
      press('Fill page')
      press('Fill desktop')
      await pass(5)
      expect(getFaceFull()).toMatchObject({ way: 'page', refused: true })
      expect(view()?.textContent).toContain('The browser did not give the desktop, so the face fills the page.')
      expect(calls).toEqual(['request dialog'])
      // It can be tried again from there.
      press('Fill desktop')
      expect(view()?.textContent).not.toContain('The browser did not give the desktop')
      await pass(5)
      expect([calls.length, getFaceFull()?.refused]).toEqual([2, true])
      await pass(8_000)
      expect(getFaceFull()).toMatchObject({ way: 'page', refused: false })
      expect(view()?.textContent).not.toContain('The browser did not give the desktop')
      press('Exit full screen')
      expect(view()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('is not offered by a browser that cannot do it', async () => {
    const shown = await open()
    expect(within(shown).queryByRole('button', { name: 'Fill desktop' })).toBeNull()
  })

  it('is offered in the view and not on the box, which has the one way there', async () => {
    browser()
    const shown = await open()
    expect(within(shown).getByRole('button', { name: 'Fill desktop' })).toBeTruthy()
    press('Exit full screen')
    expect([screen.queryByRole('button', { name: 'Fill desktop' }), button('Fill page').title]).toEqual([null, FULL_WAYS.page.title])
  })

  it('is not asked for by the page view', async () => {
    const { calls } = browser()
    await open()
    await moved()
    press('Exit full screen')
    // At once: the page never changed its size.
    expect(view()).toBeNull()
    await moved()
    expect(calls).toEqual([])
  })

  it('closes only when the page has its size again, so that nothing under it is drawn anew', async () => {
    const small = window.innerWidth
    const self = browser()
    await open('Fill desktop')
    await moved()
    const widths: number[] = []
    const off = subscribeFaceFull(() => { if (getFaceFull() === null) widths.push(window.innerWidth) })
    self.leave()
    expect([window.innerWidth, getFaceFull()?.way]).toEqual([1920, 'page'])
    await moved()
    off()
    expect(widths).toEqual([small])
  })
})

describe('the keyboard in full screen', () => {
  it('goes into the view, reaches nothing outside it, and is back on the button after Escape', async () => {
    const shown = await open()
    expect(document.activeElement).toBe(shown)
    const outside = [button('New chat'), screen.getByRole('region', { name: 'Voice session' }), screen.getByLabelText('Terminal')]
    expect(outside.map(one => one.hasAttribute('inert'))).toEqual([true, true, true])
    expect(shown.closest('[inert]')).toBeNull()
    act(() => { screen.getByLabelText('Terminal').focus() })
    expect(document.activeElement).toBe(shown)

    const reached = vi.fn()
    document.addEventListener('keydown', reached)
    fireEvent.keyDown(shown, { key: 'Escape' })
    document.removeEventListener('keydown', reached)
    expect(reached).not.toHaveBeenCalled()
    expect(view()).toBeNull()
    expect(document.activeElement).toBe(button('Fill page'))
    expect(document.querySelectorAll('[inert]')).toHaveLength(0)
  })

  it('is on Show face afterwards where the face was hidden meanwhile', async () => {
    await open()
    await act(async () => { await pageFace.show(false) })
    press('Exit full screen')
    expect(document.activeElement).toBe(button('Show face'))
  })

  it('leaves what was out of reach before as it was', async () => {
    await page()
    screen.getByLabelText('Terminal').setAttribute('inert', '')
    press('Fill page')
    press('Exit full screen')
    expect([...document.querySelectorAll('[inert]')]).toEqual([screen.getByLabelText('Terminal')])
  })
})

describe('a face that is not there', () => {
  it('can be hidden, load or fail, and be brought back, without leaving the view', async () => {
    const shown = await open()
    const says = (): string | null | undefined => within(shown).queryAllByRole('status').map(one => one.textContent).find(text => text !== 'Listening')
    await face('loading')
    expect(says()).toBe('The face is loading…')
    await face('failed', 'The face service stopped.')
    expect(says()).toContain('The face service stopped.')
    fireEvent.click(within(shown).getByRole('button', { name: 'Try again' }))
    await settle()
    expect(requests.at(-1)).toBe('GET /voice-face/stream')

    await act(async () => { await pageFace.show(false) })
    expect(says()).toContain('The face is hidden.')
    expect(within(shown).queryByRole('img')).toBeNull()
    expect(within(shown).getByRole('button', { name: 'Mute mic' })).toBeTruthy()
    fireEvent.click(within(shown).getByRole('button', { name: 'Show face' }))
    await settle()
    expect(held['shown']).toBe(true)
    expect(within(shown).getByRole('img')).toBeTruthy()
    expect(view()).toBe(shown)
  })

  it('gives way to the settings where one has to be added', async () => {
    const { setUps } = await page()
    held = { ...held, selected: '', faces: [] }
    press('Fill page')
    await act(async () => { await pageFace.retry() })
    await settle()
    press('Add a face')
    expect([view(), setUps()]).toEqual([null, 1])
  })
})

describe('what the view offers', () => {
  const bar = (): string[] => within(screen.getByRole('group', { name: 'Voice controls' })).getAllByRole('button')
    .map(one => one.getAttribute('aria-label') ?? one.textContent ?? '')

  it('has every button of the talk, and Chat only where the server has it', async () => {
    const shown = await open()
    const rest = ['Random avatar', 'Voice settings', 'Exit full screen']
    expect(bar()).toEqual(['Mute mic', 'Stop talking', 'Type a message', ...rest])
    expect(button('Stop talking').disabled).toBe(true)
    live({ chatOnly: false, canStop: true, state: 'speaking' })
    expect(bar()).toEqual(['Mute mic', 'Stop talking', 'Type a message', 'Chat only', ...rest])
    for (const name of ['Mute mic', 'Stop talking', 'Chat only']) press(name)
    expect(voice.asked).toEqual([['mute'], ['stop talking'], ['chat only']])
    live({ chatOnly: true, muted: true, state: 'listening' })
    expect(bar()[0]).toBe('Unmute mic')
    expect(within(shown).getAllByRole('status')[0]?.textContent).toBe('Muted')
    expect(shown.textContent).toContain('Claude Code hears nothing')
  })

  it('has the same on the desktop, both new ones as icons with their names, and End voice on neither', async () => {
    browser()
    live({ chatOnly: false })
    const shown = await open('Fill desktop')
    await moved()
    expect(bar()).toEqual([
      'Mute mic', 'Stop talking', 'Type a message', 'Chat only', 'Random avatar', 'Voice settings', 'Fill page', 'Exit full screen',
    ])
    expect(within(shown).queryByRole('button', { name: 'End voice' })).toBeNull()
    for (const [name, title] of [
      ['Random avatar', 'Switch to another avatar by chance, with its voice'], ['Voice settings', 'Voice settings'],
    ] as const) {
      const one = within(shown).getByRole('button', { name })
      expect([one.textContent, one.title, one.querySelector('svg') !== null]).toEqual(['', title, true])
    }
  })

  it('changes the avatar by chance, in the view and with the talk going on, and says there why it cannot', async () => {
    held = { ...held, faces: [FACE, { ...FACE, id: 'bbbbbbbbbbbb' }] }
    const shown = await open()
    live({ caption: 'The tests are green.', state: 'speaking', canStop: true })
    const random = within(shown).getByRole('button', { name: 'Random avatar' })
    fireEvent.click(random)
    await settle()
    expect([held['selected'], pageFace.view().face?.id]).toEqual(['bbbbbbbbbbbb', 'bbbbbbbbbbbb'])
    expect(shown.querySelector('img')?.getAttribute('src')).toContain('bbbbbbbbbbbb')
    expect([view(), voice.asked]).toEqual([shown, []])
    held = { ...held, preparing: 20 }
    fireEvent.click(random)
    await settle()
    expect(within(shown).getByText(/being prepared/).getAttribute('role')).toBe('status')
  })

  it('has the requests of the worker with their buttons, and stops its work', async () => {
    const shown = await open()
    const worker = { state: 'asking' as const, task: 'Fix the build', activity: '', sessionId: '', cwd: '' }
    live({
      worker,
      asks: [
        { askId: 'p', kind: 'permission', title: 'Run a command', detail: 'git push', options: [] },
        { askId: 'q', kind: 'question', title: 'Colour', detail: 'Which one?', options: ['Red', 'Blue'] },
      ],
    })
    expect(shown.textContent).toContain('Claude waiting')
    expect(within(shown).getByRole('group', { name: 'Run a command' }).textContent).toContain('git push')
    // They have only just come, so a press was not meant for them.
    press('Allow')
    expect(voice.asked).toEqual([])
    passMoment()
    press('Allow')
    press('Blue')
    press('Stop work')
    await settle()
    expect(voice.asked).toEqual([['answer', 'p', { allow: true }], ['answer', 'q', { answers: 'Blue' }], ['stop work']])
    live({ worker: { ...worker, state: 'idle' }, asks: [] })
    expect(screen.queryByRole('button', { name: 'Stop work' })).toBeNull()
    expect(shown.textContent).toContain('Claude ready')
  })

  it('says what is wrong with the sound and the microphone', async () => {
    const shown = await open()
    live({ notice: 'The reply could not be read out.' }, { soundBlocked: true, micLost: true })
    for (const text of ['The browser plays no sound here yet', 'No microphone is connected', 'could not be read out']) {
      expect(shown.textContent).toContain(text)
    }
    expect(within(shown).getAllByRole('status')[0]?.textContent).toBe('No microphone')
  })

  it('shows the sentence being spoken and the user’s words, and those until the reply begins', async () => {
    await open()
    const captions = (): (string | null)[] => [...screen.getByRole('group', { name: 'Captions' }).children].map(one => one.textContent)
    expect(captions()).toEqual([])
    live({ caption: 'The tests are green.', state: 'speaking' })
    expect(captions()).toEqual(['The tests are green.'])
    live({ transcript: 'And the' })
    expect(captions()).toEqual(['And the', 'The tests are green.'])
    live({ transcript: '', caption: '', state: 'thinking', lines: [{ id: 1, who: 'you', text: 'And the build?' }] })
    expect(captions()).toEqual(['And the build?'])
    live({ caption: 'It passes.', state: 'speaking', lines: [{ id: 1, who: 'you', text: 'And the build?' }, { id: 2, who: 'voice', text: 'It passes.' }] })
    expect(captions()).toEqual(['It passes.'])
  })

  it('has the field for a message, in which Escape closes the field and not the view', async () => {
    await open()
    press('Type a message')
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the voice' })
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'How are the tests?' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(voice.asked).toEqual([['say', 'How are the tests?']])
    expect(field.value).toBe('')
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: 'Message the voice' })).toBeNull()
    expect(view()).not.toBeNull()
    expect(document.activeElement).toBe(button('Type a message'))
  })
})

describe('the settings in full screen', () => {
  const gear = (): HTMLElement => within(view() as HTMLElement).getByRole('button', { name: 'Voice settings' })
  const panels = (): HTMLElement[] => screen.queryAllByRole('dialog', { name: 'Voice settings' })
  const escape = (): void => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) }
  /** Open them, and wait for what they ask. */
  async function setUp(): Promise<HTMLElement> {
    fireEvent.pointerDown(gear())
    fireEvent.click(gear())
    await settle()
    const [panel, ...more] = panels()
    if (panel === undefined || more.length > 0) throw new Error(`${String(more.length)} panels too many`)
    return panel
  }

  it.each(['Fill page', 'Fill desktop'] as const)('open within the view after %s, with the keyboard in them, and without the choice of a full screen', async (way) => {
    const { calls } = browser()
    const shown = await open(way)
    await moved()
    const before = calls.length
    const panel = await setUp()
    expect(shown.contains(panel)).toBe(true)
    expect(panel.closest('[inert]')).toBeNull()
    expect(document.activeElement).toBe(panel)
    expect(gear().getAttribute('aria-expanded')).toBe('true')
    expect(within(panel).getByRole('group', { name: 'Avatar' })).toBeTruthy()
    expect(within(panel).queryByRole('group', { name: 'Full screen' })).toBeNull()
    within(panel).getByRole('combobox', { name: 'Microphone' }).focus()
    expect(panel.contains(document.activeElement)).toBe(true)
    expect([view(), calls.length]).toEqual([shown, before])
  })

  it.each(['Fill page', 'Fill desktop'] as const)('close first with Escape after %s, and the second one leaves the view', async (way) => {
    browser()
    const shown = await open(way)
    await moved()
    const wayBefore = getFaceFull()?.way
    const panel = await setUp()
    within(panel).getByRole('combobox', { name: 'Microphone' }).focus()
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    escape()
    expect([panels(), view(), getFaceFull()?.way]).toEqual([[], shown, wayBefore])
    expect(document.activeElement).toBe(gear())
    escape()
    document.removeEventListener('keydown', heard)
    await moved()
    expect([view(), heard.mock.calls]).toEqual([null, []])
    expect(document.activeElement).toBe(button('Fill page'))
  })

  it('close with the gear and with a press beside them, and the view stays', async () => {
    const shown = await open()
    await setUp()
    fireEvent.pointerDown(gear())
    fireEvent.click(gear())
    expect([panels(), view()]).toEqual([[], shown])
    expect(document.activeElement).toBe(gear())
    await setUp()
    fireEvent.pointerDown(within(shown).getByRole('img', { name: 'The assistant’s face' }))
    expect([panels(), view()]).toEqual([[], shown])
  })

  it.each([
    ['Exit full screen', () => { press('Exit full screen') }],
    ['the end of the session', () => { act(() => { close() }) }],
  ])('go with the view on %s, and are not there when it opens again', async (_name, leave) => {
    for (const way of ['Fill page', 'Fill desktop'] as const) {
      browser()
      await open(way)
      await moved()
      await setUp()
      leave()
      expect(panels()).toEqual([])
      await moved()
      expect([view(), getFaceFull()]).toEqual([null, null])
      act(() => { openFaceFull('face') })
      expect(getFaceFull()?.settings).toBe(false)
      act(() => { closeFaceFull() })
      cleanup()
    }
  })

  it('are what a browser closes that keeps Escape to itself on the desktop; the view goes on, on the page', async () => {
    const self = browser()
    const shown = await open('Fill desktop')
    await moved()
    await setUp()
    self.leave()
    await moved()
    expect([panels(), view(), getFaceFull()?.way]).toEqual([[], shown, 'page'])
    expect(document.activeElement).toBe(gear())
    escape()
    expect(view()).toBeNull()
  })

  it.each([['granted', ['lock Escape', 'unlock']], ['prompt', ['unlock']]])('have Escape from the browser on the desktop where that is %s', async (state, expected) => {
    browser()
    const asked: string[] = []
    const stand = { keyboard: { lock: (keys: string[]) => { asked.push(`lock ${keys.join()}`); return Promise.resolve() }, unlock: () => { asked.push('unlock') } }, permissions: { query: () => Promise.resolve({ state }) } }
    for (const [name, value] of Object.entries(stand)) Object.defineProperty(navigator, name, { configurable: true, value })
    try {
      await open()
      await setUp()
      escape()
      expect(asked).toEqual([])
      press('Fill desktop')
      await moved()
      await setUp()
      escape()
      expect(asked).toEqual(expected)
    } finally {
      for (const name of Object.keys(stand)) Reflect.deleteProperty(navigator, name)
    }
  })

  it('give the desktop back before a picture is asked for, which would end the view and them with it', async () => {
    browser()
    const shown = await open('Fill desktop')
    await moved()
    const panel = await setUp()
    fireEvent.click(within(panel).getByRole('button', { name: /^Add an avatar/ }))
    const file = within(panel).getByLabelText<HTMLInputElement>('Picture or clip of the face')
    const asked = vi.spyOn(file, 'click').mockImplementation(() => undefined)
    fireEvent.click(within(panel).getByRole('checkbox', { name: /computer-generated or drawn/ }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Add a face…' }))
    await moved()
    expect(asked).toHaveBeenCalledTimes(1)
    expect([view(), getFaceFull()?.way, panels(), document.contains(file)]).toEqual([shown, 'page', [panel], true])
  })
})

describe('full screen from the settings', () => {
  /** The two buttons are folded away. */
  const unfold = (): void => { fireEvent.click(button('Lip pictures, full screen')) }
  const reason = (): string => {
    const id = button('Fill page').getAttribute('aria-describedby')
    return id === null ? '' : document.getElementById(id)?.textContent ?? 'nowhere'
  }

  it('is off with the reason while there is no session or no face', async () => {
    render(<VoiceFaceSettings engines={null} />)
    await settle()
    unfold()
    expect(screen.getByRole('combobox', { name: 'Lip pictures' })).not.toBeNull()
    expect([button('Fill page').disabled, reason()]).toEqual([true, 'Full screen is there while voice is on. Start voice first.'])
    held = { ...held, selected: '', faces: [] }
    act(() => { close = openFace() })
    await settle()
    expect([button('Fill page').disabled, reason()]).toEqual([true, 'Full screen needs a face. Add one first.'])
  })

  it.each([['Fill page', 'page'], ['Fill desktop', 'desktop']])('opens the same view with %s, and the gear has the keyboard afterwards', async (name, way) => {
    browser()
    await page()
    const settings = render(<VoiceFaceSettings engines={null} />)
    await settle()
    unfold()
    const mine = within(settings.container)
    const both = within(mine.getByRole('group', { name: 'Full screen' })).getAllByRole('button')
    expect(both.map(one => one.textContent)).toEqual(['Fill page', 'Fill desktop'])
    expect(both.every(one => one.title !== '')).toBe(true)
    fireEvent.click(mine.getByRole('button', { name }))
    await moved()
    expect(getFaceFull()?.way).toBe(way)
    expect(view()).not.toBeNull()
    settings.unmount()
    press('Exit full screen')
    await moved()
    expect(document.activeElement).toBe(button('Voice settings'))
  })
})

describe('what keeps its size under the view', () => {
  /** An element of 800 by 600, and what it is held at. */
  function box(width = 800): { element: HTMLElement; at: () => string } {
    const element = document.createElement('div')
    element.getBoundingClientRect = () => ({ width, height: 600 }) as DOMRect
    return { element, at: () => `${element.style.width} ${element.style.height} ${element.style.flex}`.trim() }
  }
  const HELD = '800px 600px 0 0 auto'

  it('is held at once and let go of at once where the page never changed', () => {
    const { element, at } = box()
    const release = holdSize(element)
    expect(at()).toBe(HELD)
    release()
    expect(at()).toBe('')
  })

  it('is let go of at once on closing, also where the page has another size by then', () => {
    const { element, at } = box()
    act(() => { openFaceFull('face', 'page') })
    const release = holdSize(element)
    vi.stubGlobal('innerWidth', window.innerWidth + 300)
    window.dispatchEvent(new Event('resize'))
    expect(at()).toBe(HELD)
    act(() => { closeFaceFull() })
    release()
    expect(at()).toBe('')
  })

  it('is left alone where it is not laid out', () => {
    const { element, at } = box(0)
    holdSize(element)()
    expect(at()).toBe('')
  })

  it('is opened by the one press only', () => {
    act(() => {
      openFaceFull('face', 'page')
      openFaceFull('settings', 'page')
    })
    expect(getFaceFull()?.from).toBe('face')
  })
})

describe('the name of the face', () => {
  const named = (): (string | null)[] => screen.queryAllByRole('status').filter(one => one.hasAttribute('data-face-name')).map(one => one.textContent)
  const status = (faces: object[], shown = true): Parameters<typeof pageFace.adopt>[0] => parseFaceStatus({ ...held, shown, state: 'ready', faces })

  it('is over the face in full screen, once, also for the desktop and while the face is hidden', async () => {
    const shown = await open()
    expect(named()).toEqual([])
    act(() => { pageFace.adopt(status([{ ...FACE, name: 'Nova', colour: '#ff8f45' }])) })
    expect(named()).toEqual(['Nova'])
    expect(within(shown).getByText('Nova')).toBeTruthy()
    act(() => { pageFace.adopt(status([{ ...FACE, name: 'Nova', colour: '#ff8f45' }], false)) })
    expect([within(shown).queryByRole('img'), named()]).toEqual([null, ['Nova']])
    press('Exit full screen')
    expect(named()).toEqual([])
  })

  it('changes in the open view, and the face is not loaded anew for it', async () => {
    await open()
    act(() => { pageFace.adopt(status([{ ...FACE, name: 'Nova', colour: '#ff8f45' }])) })
    await settle()
    const [holder, before] = [screen.getByRole('img'), requests.length]
    const picture = holder.querySelector('img')
    act(() => { pageFace.adopt(status([{ ...FACE, name: 'Ada', colour: '#ff8f45', persona: 'A captain.' }])) })
    await settle()
    expect(named()).toEqual(['Ada'])
    expect([screen.getByRole('img'), holder.querySelector('img'), requests.length]).toEqual([holder, picture, before])
  })
})
