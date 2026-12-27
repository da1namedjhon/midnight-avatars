// @vitest-environment jsdom
/**
 * How a terminal's screen follows its session: over a WebSocket, from the byte it had
 * last, for as long as it takes, and over the event stream on a host that has nothing
 * else. The emulator, the sockets and the host's answers are stubs; that the host
 * sends what these cases have it send is checked in `tests/server/`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { TERM_AGAIN_MS, TerminalScreen, termKeyBytes, useTerminalSession } from '../../page/terminal-session.tsx'
import type { TerminalSession } from '../../page/terminal-session.tsx'
import { FakeSocket } from './terminal-socket.ts'
import type { SocketEvent } from './terminal-socket.ts'

/** What the one emulator shows. */
const screen = vi.hoisted(() => ({ text: '', type: (_: string): void => undefined, dead: false, modes: {}, rows: 40, scrolled: 0 }))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options = { get disableStdin() { return screen.dead }, set disableStdin(value: boolean) { screen.dead = value } }
    unicode = {}
    modes = screen.modes
    buffer = { active: { type: 'normal', viewportY: 0, baseY: 0 } }
    element: HTMLElement | undefined
    rows = screen.rows
    cols = 120
    loadAddon(): void { /* unused */ }
    open(host: HTMLElement): void {
      this.element = host.appendChild(document.createElement('div'))
      const lines = this.element.appendChild(document.createElement('div'))
      lines.className = 'xterm-screen'
      Object.defineProperty(lines, 'clientHeight', { value: 15 * screen.rows })
    }
    scrollLines(lines: number): void { screen.scrolled += lines }
    attachCustomKeyEventHandler(): void { /* no keys are pressed */ }
    onData(handler: (chunk: string) => void): void { screen.type = handler }
    onScroll(): { dispose: () => void } { return { dispose: () => undefined } }
    input(data: string): void { screen.type(data) }
    reset(): void { screen.text = '' }
    write(chunk: string, done?: () => void): void { screen.text += chunk; done?.() }
    dispose(): void { /* nothing is held */ }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void { /* it has its size */ } } }))
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class { activate(): void { /* unused */ } } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { activate(): void { /* unused */ } } }))

/** A stream of server-sent events, which a host from before the WebSocket has. */
class FakeEventSource {
  static readonly CLOSED = 2
  static all: FakeEventSource[] = []
  readyState = 1
  closed = false
  private readonly listeners = new Map<string, (event: unknown) => void>()
  constructor(readonly url: string) { FakeEventSource.all.push(this) }
  addEventListener(kind: string, handler: (event: unknown) => void): void { this.listeners.set(kind, handler) }
  close(): void { this.closed = true }
  emit(kind: string, data?: unknown, lastEventId = ''): void { this.listeners.get(kind)?.({ data: JSON.stringify(data), lastEventId }) }
}

const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
/** What the host says to `/terminal/sessions`; it is down while this rejects. */
let listing: () => Promise<Response>
/** What was typed and got to the host. */
let typed: unknown[] = []
/** The sizes it was told. */
let sizes: unknown[] = []

let session: TerminalSession
const answers = vi.fn()

function Screen({ hidden }: { hidden: boolean }): ReactElement {
  session = useTerminalSession({ hidden, report: () => undefined, onAnswer: answers })
  return <TerminalScreen session={session} />
}

const last = (): FakeSocket => {
  const socket = FakeSocket.all.at(-1)
  if (socket === undefined) throw new Error('no socket')
  return socket
}
/** Have the host do something on the newest socket, or on another. */
async function host(kind: SocketEvent, data?: unknown, offset?: string, socket = last()): Promise<void> {
  await act(async () => { socket.emit(kind, data, offset); await vi.advanceTimersByTimeAsync(0) })
}
const wait = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** The addresses asked for, without what they have in common. */
const asked = (): string[] => FakeSocket.all.map(socket => socket.url.replace('/terminal/stream?session=', ''))

/** Show session `t1`. @returns shows or hides its screen. */
async function show(): Promise<(hidden: boolean) => Promise<void>> {
  const { rerender } = render(<Screen hidden={false} />)
  await act(async () => { session.attach('t1') })
  return hidden => act(async () => { rerender(<Screen hidden={hidden} />) })
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.all = []
  FakeEventSource.all = []
  typed = []
  sizes = []
  screen.dead = false
  screen.scrolled = 0
  Object.assign(screen.modes, { mouseTrackingMode: 'none' })
  answers.mockClear()
  listing = () => Promise.resolve(json({ sessions: [], socket: true }))
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', (path: string, init?: { body: string }) => {
    if (path === '/terminal/sessions') return listing()
    if (path === '/terminal/input') typed.push(JSON.parse(init?.body ?? ''))
    if (path === '/terminal/resize') sizes.push(JSON.parse(init?.body ?? ''))
    return Promise.resolve(json({ ok: true }))
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('over a WebSocket', () => {
  it('opens one on the page’s own host, and is live once the host says that it serves the session', async () => {
    await show()
    expect(asked()).toEqual(['t1'])
    expect(last().protocol).toBe('ws:')
    expect(session.stream).toBe('idle')
    await host('open')
    expect(session.stream).toBe('open')
    expect(answers).toHaveBeenCalledTimes(1)
    await host('message', '\u001B[1mhello\r\n', '11')
    expect(screen.text).toBe('\u001B[1mhello\r\n')
    await act(async () => { last().send({ event: 'ping' }) })
    expect(session.stream).toBe('open')
    expect(FakeEventSource.all).toHaveLength(0)
  })

  it('goes on from the last byte after each drop, and has every piece of output once and in order', async () => {
    await show()
    let log = ''
    /** What the program prints. */
    const print = (text: string): string => { log += text; return text }
    for (let visit = 0; visit < 6; visit += 1) {
      const from = Number(/offset=(\d+)/.exec(last().url)?.[1] ?? 0)
      await host('open')
      if (log.length > from) await host('message', log.slice(from), String(log.length))
      await host('message', print(`line ${visit}\n`), String(log.length))
      await host('error')
      print(`missed ${visit}\n`)
      await wait(1000)
    }
    expect(FakeSocket.all).toHaveLength(7)
    await host('open')
    await host('message', log.slice(Number(/offset=(\d+)/.exec(last().url)?.[1])), String(log.length))
    expect(screen.text).toBe(log)
  })

  it('clears the screen when the host no longer keeps what it missed', async () => {
    await show()
    await host('open')
    await host('message', 'old', '3')
    await host('error')
    await wait(1000)
    await host('open')
    await host('reset')
    await host('message', 'the tail', '900000')
    expect(screen.text).toBe('the tail')
    await host('error')
    await wait(1000)
    expect(asked().at(-1)).toBe('t1&offset=900000')
  })

  it('waits longer each time, calls it lost at the fifth, and is live again whenever the host is', async () => {
    await show()
    await host('open')
    listing = () => Promise.reject(new TypeError('Failed to fetch'))
    const seen: string[] = []
    for (const pause of [1000, 2000, 4000, 5000, 5000, 5000]) {
      await host('error')
      seen.push(session.stream)
      const count = FakeSocket.all.length
      await wait(pause - 1)
      expect(FakeSocket.all).toHaveLength(count)
      await wait(1)
      expect(FakeSocket.all).toHaveLength(count + 1)
    }
    expect(seen).toEqual(['retry', 'retry', 'retry', 'retry', 'lost', 'lost'])
    await host('open')
    expect(session.stream).toBe('open')
    // And from the start again after the next one.
    await host('error')
    expect(session.stream).toBe('retry')
    await wait(1000)
    await host('open')
    expect(session.stream).toBe('open')
  })

  it('has no connection while its place on the page or the page itself is out of sight', async () => {
    const hide = await show()
    await host('open')
    await host('message', 'one', '3')
    await hide(true)
    expect(last().closed).toBe(true)
    // What was on its way comes again on the next one.
    await host('message', 'two', '6')
    await hide(false)
    expect(asked()).toEqual(['t1', 't1&offset=3'])
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(last().closed).toBe(true)
    // Nor does one that was waiting to try again open one.
    await wait(60_000)
    expect(FakeSocket.all).toHaveLength(2)
    hidden.mockReturnValue(false)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(asked()).toEqual(['t1', 't1&offset=3', 't1&offset=3'])
    expect(screen.text).toBe('one')
  })

  it('does not reconnect once the program has ended', async () => {
    await show()
    await host('open')
    await host('exit', { exitCode: 3, exitedAt: 1234 })
    expect([session.live, session.exitCode]).toEqual([false, 3])
    expect(screen.dead).toBe(true)
    expect(last().closed).toBe(true)
    await host('error')
    await wait(60_000)
    expect(FakeSocket.all).toHaveLength(1)
  })

  it('says that the host does not serve a session which it never had', async () => {
    await show()
    await host('error', 4404)
    expect(session.stream).toBe('absent')
    expect(answers).toHaveBeenCalledTimes(1)
    await wait(60_000)
    expect(FakeSocket.all).toHaveLength(1)
  })
})

describe('when the host is started anew', () => {
  /** Follow a session until its host goes. */
  async function followed(): Promise<void> {
    await show()
    await host('open', 100)
    await host('message', 'before', '6')
    await host('error')
  }

  it('is lost when the host has no such session any more', async () => {
    await followed()
    await wait(1000)
    await host('error', 4404)
    expect(session.stream).toBe('lost')
    await wait(60_000)
    expect(FakeSocket.all).toHaveLength(2)
    expect(screen.text).toBe('before')
  })

  it('takes nothing from another session under the same id, and gives it nothing that is typed', async () => {
    await followed()
    await wait(1000)
    const socket = last()
    await host('open', 200)
    expect(socket.closed).toBe(true)
    expect(session.stream).toBe('lost')
    await host('message', 'somebody else', '19', socket)
    expect(screen.text).toBe('before')
    act(() => { screen.type('rm -rf .\r') })
    await wait(100)
    expect(typed).toEqual([])
  })

  it('waits for the terminals of a host that answers before it has them', async () => {
    await followed()
    listing = () => Promise.resolve(new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }))
    await wait(1000)
    await host('error')
    expect(session.stream).toBe('retry')
    await wait(2000)
    expect(FakeSocket.all).toHaveLength(3)
  })
})

describe('on a host from before the WebSocket', () => {
  /** Ask it for the WebSocket, which it refuses. */
  async function refused(): Promise<FakeEventSource> {
    listing = () => Promise.resolve(json({ sessions: [] }))
    await show()
    await host('error')
    const [source] = FakeEventSource.all
    if (source === undefined) throw new Error('no event stream')
    return source
  }
  const say = (source: FakeEventSource, kind: string, data?: unknown, id?: string): void => { act(() => { source.emit(kind, data, id) }) }

  it('goes over to the event stream, which connects again by itself', async () => {
    const source = await refused()
    expect(source.url).toBe('/terminal/stream?session=t1')
    say(source, 'open')
    say(source, 'message', 'one', '3')
    expect([session.stream, screen.text]).toEqual(['open', 'one'])
    say(source, 'error')
    expect(session.stream).toBe('retry')
    say(source, 'open')
    say(source, 'message', ' two', '7')
    expect([session.stream, screen.text]).toEqual(['open', 'one two'])
    say(source, 'exit', { exitCode: 0, exitedAt: 5 })
    expect([session.live, source.closed]).toEqual([false, true])
    expect(FakeSocket.all).toHaveLength(1)
  })

  it('says that it does not serve a session which it never had', async () => {
    const source = await refused()
    source.readyState = FakeEventSource.CLOSED
    say(source, 'error')
    expect([session.stream, source.closed]).toEqual(['absent', true])
  })

  it('asks for the WebSocket again once another host has taken its place', async () => {
    const source = await refused()
    say(source, 'open')
    say(source, 'message', 'one', '3')
    listing = () => Promise.resolve(json({ sessions: [], socket: true }))
    source.readyState = FakeEventSource.CLOSED
    say(source, 'error')
    expect(session.stream).toBe('retry')
    await wait(1000)
    expect(asked()).toEqual(['t1', 't1&offset=3'])
    await host('open', 200)
    expect(session.stream).toBe('lost')
  })

  it('has no terminals at all when it answers with the page, or refuses this one', async () => {
    for (const answer of [new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }), new Response('{}', { status: 403 })]) {
      listing = () => Promise.resolve(answer)
      await show()
      await host('error')
      expect(session.stream).toBe('absent')
      cleanup()
    }
    expect(FakeEventSource.all).toHaveLength(0)
  })
})

describe('the size of a session, which is the last one that any page gave it', () => {
  const box = (): Element => {
    const found = document.querySelector('.cc-term-screen')
    if (found === null) throw new Error('no screen')
    return found
  }
  const SIZE = { session: 't1', rows: 40, cols: 120 }

  beforeEach(() => {
    // Without a size of its own nothing is laid out, and nothing is told.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
  })
  afterEach(() => { vi.restoreAllMocks() })

  /** Show it, with its size told, and leave it alone for a while. */
  async function left(): Promise<void> {
    await show()
    await act(async () => { session.sync() })
    await host('open')
    sizes = []
    await wait(TERM_AGAIN_MS + 1)
  }

  it.each(['keyDown', 'pointerDown'] as const)('is this page’s again with the first %s after a pause', async (kind) => {
    await left()
    await act(async () => { fireEvent[kind](box()) })
    expect(sizes).toEqual([SIZE])
    // Working on tells it nothing new.
    for (let press = 0; press < 5; press += 1) {
      await wait(TERM_AGAIN_MS - 100)
      await act(async () => { fireEvent.keyDown(box()) })
    }
    expect(sizes).toEqual([SIZE])
  })

  it('is left as it is by output, by the emulator’s own answers, and once the shell has ended', async () => {
    await left()
    await host('message', 'hello', '5')
    await act(async () => { screen.type('\u001B[?1;2c') })
    expect(sizes).toEqual([])
    await host('exit', { exitCode: 0 })
    await wait(TERM_AGAIN_MS + 1)
    await act(async () => { fireEvent.keyDown(box()) })
    expect(sizes).toEqual([])
  })

  it('is told on demand, although this page thinks it has it', async () => {
    await left()
    await act(async () => { session.sync() })
    expect(sizes).toEqual([])
    await act(async () => { session.sync(true) })
    expect(sizes).toEqual([SIZE])
  })
})

describe('a swipe over the screen', () => {
  it('scrolls it, for as long as it is there', async () => {
    await show()
    const lines = document.querySelector('.xterm-screen')
    if (lines === null) throw new Error('no emulator')
    const swipe = async (): Promise<void> => {
      fireEvent.touchStart(lines, { touches: [{ clientX: 50, clientY: 100 }] })
      fireEvent.touchMove(lines, { touches: [{ clientX: 50, clientY: 145 }] })
      await wait(200)
      fireEvent.touchEnd(lines, { touches: [] })
    }
    await swipe()
    expect(screen.scrolled).toBe(-3)
    cleanup()
    await swipe()
    expect(screen.scrolled).toBe(-3)
  })
})

describe('the keys a phone’s keyboard does not have', () => {
  it.each([
    ['escape', '\u001B'], ['tab', '\t'], ['backTab', '\u001B[Z'], ['interrupt', '\u0003'],
    ['up', '\u001B[A'], ['down', '\u001B[B'], ['right', '\u001B[C'], ['left', '\u001B[D'],
  ] as const)('%s', (key, bytes) => { expect(termKeyBytes(key, false)).toBe(bytes) })

  it('sends the arrows in the form a full-screen program has asked for, and nothing else in another one', () => {
    expect((['up', 'down', 'right', 'left'] as const).map(key => termKeyBytes(key, true)))
      .toEqual(['\u001BOA', '\u001BOB', '\u001BOC', '\u001BOD'])
    expect([termKeyBytes('escape', true), termKeyBytes('backTab', true)]).toEqual(['\u001B', '\u001B[Z'])
  })

  it('go the way that typing goes', async () => {
    await show()
    await host('open')
    await act(async () => { session.press('up') })
    Object.assign(screen.modes, { applicationCursorKeysMode: true })
    await act(async () => { session.press('up') })
    await wait(100)
    Object.assign(screen.modes, { applicationCursorKeysMode: false })
    expect(typed.map(one => (one as { data: string }).data).join('')).toBe('\u001B[A\u001BOA')
  })
})
