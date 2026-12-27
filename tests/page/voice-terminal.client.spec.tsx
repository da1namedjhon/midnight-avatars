// @vitest-environment jsdom
/**
 * The voice worker's pane while Claude Code runs in a terminal of its own: the
 * screen it is drawn on, the peek at one agent over it, the box under it, and the
 * change between that view and the log.
 *
 * The pane and the voice column are drawn as they are, on their real stores;
 * the session in `voice-live.ts`, the emulator and the output stream are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { LiveVoice } from '../../page/voice-live.ts'
import type { WorkerAsk, WorkerStatus } from '../../page/voice-live-host.ts'
import { FakeSocket } from './terminal-socket.ts'

const liveVoice = vi.hoisted(() => {
  const off: LiveVoice = {
    phase: 'off',
    view: {
      state: 'listening', transcript: '', caption: '', canStop: false, lines: [], worker: null, asks: [], notice: '',
      muted: false, chatOnly: null,
    },
    noBargeIn: '', micLost: false, noWhisper: false, typesOnly: false, soundBlocked: false,
    problem: '', fate: 'ended',
    engines: null,
  }
  const sent: string[] = []
  return { off, state: off, listeners: new Set<() => void>(), sent, refusal: '' }
})

vi.mock('../../page/voice-live.ts', () => ({
  getLiveVoice: () => liveVoice.state,
  subscribeLiveVoice: (listener: () => void) => {
    liveVoice.listeners.add(listener)
    return () => { liveVoice.listeners.delete(listener) }
  },
  renewLiveVoice: () => Promise.resolve(),
  stopLiveVoice: () => Promise.resolve(),
  toggleLiveMute: () => undefined,
  answerLiveAsk: () => Promise.resolve(),
  stopLiveWork: () => Promise.resolve(),
  sendToLiveWorker: (text: string) => { liveVoice.sent.push(text); return Promise.resolve(liveVoice.refusal) },
  readLiveAgent: () => Promise.resolve({ state: 'running', entries: [{ id: 1, kind: 'tool', text: 'Searching the files', detail: '' }] }),
  dismissLiveProblem: () => undefined,
}))

type KeyHandler = (event: { type: string; ctrlKey: boolean; altKey: boolean; key: string; preventDefault: () => void }) => boolean

/** An emulator, with the text box a real one takes the keyboard in. */
interface FakeTerm {
  rows: number
  cols: number
  written: string[]
  resets: number
  disposed: boolean
  options: { disableStdin?: boolean }
  modes: { bracketedPasteMode: boolean }
  data: (chunk: string) => void
  keys: KeyHandler
}
let terms: FakeTerm[] = []

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options = {}
    unicode = { activeVersion: '6' }
    modes = { bracketedPasteMode: false }
    buffer = { active: { length: 0, viewportY: 0, baseY: 0, getLine: () => undefined } }
    rows = 40
    cols = 120
    written: string[] = []
    resets = 0
    disposed = false
    data: (chunk: string) => void = () => undefined
    keys: KeyHandler = () => true
    constructor() { terms.push(this) }
    loadAddon(): void { /* the addons are stubbed to nothing */ }
    open(host: HTMLElement): void { host.append(document.createElement('textarea')) }
    attachCustomKeyEventHandler(handler: KeyHandler): void { this.keys = handler }
    onData(handler: (chunk: string) => void): void { this.data = handler }
    onScroll(): { dispose: () => void } { return { dispose: () => undefined } }
    reset(): void { this.resets += 1 }
    getSelection(): string { return '' }
    write(chunk: string, done?: () => void): void { this.written.push(chunk); done?.() }
    dispose(): void { this.disposed = true }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void { /* the mock terminal is already sized */ } } }))
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class { activate(): void { /* unused */ } } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { activate(): void { /* unused */ } } }))

/** What the page asked of the host, in order: streams as they opened, and posts. */
let asked: string[] = []

/** A socket of this page's, which says when it is asked for and delivers inside `act`. */
class PageSocket extends FakeSocket {
  constructor(url: URL) {
    super(url)
    asked.push(this.url)
  }

  async say(...args: Parameters<FakeSocket['emit']>): Promise<void> {
    await act(async () => { this.emit(...args) })
  }
}

type Modules = {
  shell: typeof import('../../page/shell.tsx')
  log: typeof import('../../page/voice-live-log.ts')
  agents: typeof import('../../page/voice-live-agents.ts')
}
let modules: Modules
/** Shows the pane or takes it out of view, as its tab does. */
let showPane: (on: boolean) => void

const WORKER: WorkerStatus = { state: 'working', task: 'Fix the parser', activity: '', sessionId: 'abc', cwd: '/work' }
const HELPERS = [
  { id: 'a', description: 'Look for the callers', type: 'Explore', model: '' },
  { id: 'b', description: 'Fix the build', type: '', model: '' },
]
const PERMISSION: WorkerAsk = { askId: 'p', kind: 'permission', title: 'Run a command', detail: 'rm -rf build', options: [] }
const DIALOG = 'Claude Code is asking something first.'

/** The host names no terminal any more, and none in the time the page waits for the next. */
async function goes(patch: Partial<WorkerStatus> = {}): Promise<void> {
  vi.useFakeTimers()
  await worker(patch)
  await act(async () => { vi.advanceTimersByTime(5_000) })
  vi.useRealTimers()
}

/** What the host says about the worker, and what it waits on. */
async function worker(patch: Partial<WorkerStatus>, asks: readonly WorkerAsk[] = []): Promise<void> {
  await act(async () => {
    const status = { ...WORKER, ...patch }
    modules.agents.noteLiveAgents(status)
    liveVoice.state = { ...liveVoice.off, phase: 'on', view: { ...liveVoice.off.view, worker: status, asks } }
    for (const listener of [...liveVoice.listeners]) listener()
  })
}

const V1 = { terminal: { id: 'v1' } }

/** Draw the voice column and the pane with a session running. */
async function mount(patch: Partial<WorkerStatus> = V1): Promise<void> {
  vi.resetModules()
  modules = {
    shell: await import('../../page/shell.tsx'),
    log: await import('../../page/voice-live-log.ts'),
    agents: await import('../../page/voice-live-agents.ts'),
  }
  const { VoiceDock } = await import('../../page/VoiceDock.tsx')
  const { VoiceWorkerPane } = await import('../../page/VoiceWorkerPane.tsx')
  modules.shell.setPanel('voice')
  modules.log.beginWorkerLog()
  modules.agents.beginLiveAgents()
  await worker(patch)
  const both = (on: boolean) => <><VoiceDock /><VoiceWorkerPane off={!on} /></>
  const { rerender } = render(both(true))
  showPane = (on) => { rerender(both(on)) }
  await act(async () => undefined)
}

const terminalPane = (): HTMLElement => screen.getByRole('region', { name: 'Claude Code terminal' })
const logPane = (): HTMLElement => screen.getByRole('region', { name: 'Claude Code work log' })
const box = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Message Claude Code' })
const peek = (): HTMLElement | null => screen.queryByRole('region', { name: /^Agent: / })
const agentsBadge = (): HTMLElement => screen.getByRole('button', { name: /agents/ })
/** Where the emulator takes the keyboard. */
const keyboard = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('.cc-term-screen textarea')
  if (found === null) throw new Error('no emulator')
  return found
}
const stream = (): PageSocket => {
  const last = FakeSocket.all.at(-1) as PageSocket | undefined
  if (last === undefined) throw new Error('no stream')
  return last
}
const term = (): FakeTerm => {
  const last = terms.at(-1)
  if (last === undefined) throw new Error('no emulator')
  return last
}
/** Give the key to the emulator's handler. @returns whether the emulator keeps it. */
const press = (key: string, ctrlKey = false): boolean => {
  let kept = false
  act(() => { kept = term().keys({ type: 'keydown', key, ctrlKey, altKey: false, preventDefault: () => undefined }) })
  return kept
}
const chip = (): string => terminalPane().querySelector('.cc-term-bar .cc-term-chip')?.textContent ?? ''

beforeEach(() => {
  Object.assign(liveVoice, { state: liveVoice.off, sent: [], refusal: '' })
  terms = []
  asked = []
  FakeSocket.all = []
  window.localStorage.clear()
  vi.stubGlobal('WebSocket', PageSocket)
  vi.stubGlobal('fetch', (path: string, init: { body: string }) => {
    asked.push(`${path} ${init.body}`)
    return Promise.resolve(new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }))
  })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 600 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 400 })
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  modules.shell.setPanel('none')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the screen', () => {
  it('is attached to the session the host names, which hears the size before it is asked for its output', async () => {
    await mount()
    expect(terminalPane()).toBeTruthy()
    expect(asked).toEqual(['/terminal/resize {"session":"v1","rows":40,"cols":120}', '/terminal/stream?session=v1'])
    await stream().say('open')
    await stream().say('message', 'hello')
    expect(term().written).toEqual(['hello'])
  })

  it('takes keys, Escape with them, and hands them to that session', async () => {
    vi.useFakeTimers()
    await mount()
    expect(press('Escape')).toBe(true)
    expect(press('f', true)).toBe(true)
    term().data('\u001b')
    term().data('x')
    await act(async () => { vi.advanceTimersByTime(20) })
    expect(asked.at(-1)).toBe('/terminal/input {"session":"v1","data":"\\u001bx"}')
    expect(terminalPane()).toBeTruthy()
  })

  it('has no control over the session but the one that stops the work', async () => {
    await mount({ ...V1, helpers: HELPERS })
    const names = within(terminalPane()).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent)
    expect(names).toEqual(['2 agents', 'Stop work', 'Send'])
    expect(terminalPane().querySelector('select, nav')).toBeNull()
  })

  it('is the log on a host that names none', async () => {
    await mount({ helpers: HELPERS })
    expect(logPane()).toBeTruthy()
    expect(screen.getByRole('navigation', { name: 'Claude Code and its agents' })).toBeTruthy()
    expect(terms).toHaveLength(0)
    expect(asked).toEqual([])
  })

  it('goes over to another session under another id, with nothing left of the first', async () => {
    vi.useFakeTimers()
    await mount()
    const first = stream()
    await first.say('open')
    await first.say('message', 'old', '9')
    term().data('for the old one')
    const resets = term().resets
    await worker({ terminal: { id: 'v2' } })
    await act(async () => { vi.advanceTimersByTime(20) })
    expect(first.closed).toBe(true)
    expect(asked.slice(2)).toEqual(['/terminal/resize {"session":"v2","rows":40,"cols":120}', '/terminal/stream?session=v2'])
    expect(terms).toHaveLength(1)
    expect(term().resets).toBe(resets + 1)
  })

  it('waits for the next session when the host starts Claude Code anew', async () => {
    vi.useFakeTimers()
    await mount({ ...V1, helpers: HELPERS })
    await stream().say('open')
    keyboard().focus()
    await stream().say('exit', { exitCode: 0 })
    await worker({ helpers: HELPERS })
    await act(async () => { vi.advanceTimersByTime(4_900) })
    expect(chip()).toBe('restarting\u2026')
    await worker({ terminal: { id: 'v2' } })
    await act(async () => { vi.advanceTimersByTime(5_000) })
    expect(chip()).toBe('Working')
    expect(terms).toHaveLength(1)
    expect(document.activeElement).toBe(keyboard())
  })

  it('goes at once with the voice session', async () => {
    await mount()
    await act(async () => {
      modules.log.addWorkerLog({ id: 1, kind: 'text', text: 'one', detail: '' })
      modules.log.endWorkerLog()
      liveVoice.state = liveVoice.off
      for (const listener of [...liveVoice.listeners]) listener()
    })
    expect(logPane()).toBeTruthy()
  })

  it('closes its stream with the page, and picks it up where it was with the same emulator', async () => {
    await mount()
    await stream().say('open')
    await stream().say('message', 'so far', '42')
    await act(async () => { modules.shell.setPanel('none') })
    expect(stream().closed).toBe(true)
    await act(async () => { modules.shell.setPanel('voice') })
    expect(asked.at(-1)).toBe('/terminal/stream?session=v1&offset=42')
    expect(terms).toHaveLength(1)
  })

  it('says when its stream drops, when it is back, and when the session has ended', async () => {
    await mount()
    expect(chip()).toBe('Working')
    await stream().say('open')
    vi.useFakeTimers()
    await stream().say('error')
    expect(chip()).toBe('reconnecting\u2026')
    await act(async () => { vi.advanceTimersByTime(1000) })
    await stream().say('open')
    expect(chip()).toBe('Working')
    await stream().say('exit', { exitCode: 1, exitedAt: 5 })
    expect(chip()).toBe('ended 1')
    expect(term().options.disableStdin).toBe(true)
    await worker({ terminal: { id: 'v2' } })
    expect(chip()).toBe('Working')
    expect(term().options.disableStdin).toBe(false)
  })

  it('gives way to the log when the host does not serve the session it names, until it names another', async () => {
    await mount()
    await stream().say('error', 4404)
    expect(logPane()).toBeTruthy()
    await worker({ terminal: { id: 'v2' } })
    expect(terminalPane()).toBeTruthy()
    expect(asked.at(-1)).toBe('/terminal/stream?session=v2')
  })

  it('lays an error over itself, to be dismissed', async () => {
    vi.useFakeTimers()
    await mount()
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    term().data('x')
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    const note = within(terminalPane()).getByRole('alert')
    expect(note.textContent).toContain('The app’s server does not answer')
    expect(note.closest('.cc-work-body')).not.toBeNull()
    fireEvent.click(within(note).getByRole('button', { name: 'Dismiss' }))
    expect(within(terminalPane()).queryByRole('alert')).toBeNull()
  })

  it('asks about a paste of several lines only where each would run by itself', async () => {
    await mount()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const paste = (): void => { fireEvent.paste(keyboard(), { clipboardData: { getData: () => 'one\ntwo' } }) }
    term().modes.bracketedPasteMode = true
    paste()
    expect(confirm).not.toHaveBeenCalled()
    term().modes.bracketedPasteMode = false
    paste()
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})

describe('the change between the screen and the log', () => {
  it('keeps what is typed in the box, and the caret, both ways', async () => {
    await mount({})
    const before = box()
    fireEvent.change(before, { target: { value: 'half a message' } })
    before.focus()
    before.setSelectionRange(4, 4)
    await worker(V1)
    expect(terminalPane()).toBeTruthy()
    expect(box()).toBe(before)
    expect([box().value, box().selectionStart, document.activeElement]).toEqual(['half a message', 4, before])
    await goes()
    expect(logPane()).toBeTruthy()
    expect(box()).toBe(before)
    expect([box().value, box().selectionStart, document.activeElement]).toEqual(['half a message', 4, before])
    expect(term().disposed).toBe(true)
  })

  it('moves the keyboard into the box when the screen it was in goes', async () => {
    await mount()
    keyboard().focus()
    await goes()
    expect(document.activeElement).toBe(box())
  })
})

describe('the keyboard', () => {
  it('goes from the screen to the box and back with F6', async () => {
    await mount()
    keyboard().focus()
    expect(press('F6')).toBe(false)
    expect(document.activeElement).toBe(box())
    fireEvent.keyDown(box(), { key: 'F6' })
    expect(document.activeElement).toBe(keyboard())
  })

  it('has F6 to itself in the log', async () => {
    await mount({})
    box().focus()
    expect(fireEvent.keyDown(box(), { key: 'F6' })).toBe(true)
    expect(document.activeElement).toBe(box())
  })
})

describe('the peek at an agent', () => {
  /** Open it from the badge. */
  async function open(): Promise<void> {
    await mount({ ...V1, helpers: HELPERS })
    await stream().say('open')
    // As a press of the mouse does.
    agentsBadge().focus()
    await act(async () => { fireEvent.click(agentsBadge()) })
  }

  /** That it is closed and the screen under it is as it was, with the keyboard in it. */
  function backOnTheScreen(): void {
    expect(peek()).toBeNull()
    expect(document.activeElement).toBe(keyboard())
    expect(terms).toHaveLength(1)
    expect(asked.filter(one => one.startsWith('/terminal/'))).toHaveLength(2)
    expect(FakeSocket.all.map(one => one.closed)).toEqual([false])
  }

  it('shows the newest agent’s steps over the screen, which stays', async () => {
    await open()
    expect(peek()?.getAttribute('aria-label')).toBe('Agent: Fix the build')
    expect(peek()?.textContent).toContain('Searching the files')
    expect(agentsBadge().getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement?.className).toBe('cc-work-list')
    expect(terms).toHaveLength(1)
    expect(term().disposed).toBe(false)
  })

  it('changes to another agent at its row, and lists no way back but the close button', async () => {
    await open()
    const rows = within(screen.getByRole('navigation', { name: 'Agents' })).getAllByRole('button')
    expect(rows.map(row => row.title)).toEqual(['Look for the callers', 'Fix the build'])
    const [first] = rows
    if (first === undefined) throw new Error('no row')
    await act(async () => { fireEvent.click(first) })
    expect(peek()?.getAttribute('aria-label')).toBe('Agent: Look for the callers')
  })

  it('closes with Escape', async () => {
    await open()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    backOnTheScreen()
  })

  it('closes with a press beside it', async () => {
    await open()
    act(() => { (document.activeElement as HTMLElement).blur() })
    const beside = document.querySelector('.cc-work-scrim')
    if (beside === null) throw new Error('nothing beside it')
    fireEvent.click(beside)
    backOnTheScreen()
  })

  it.each([
    ['its own button', () => screen.getByRole('button', { name: 'Back to the terminal' })],
    ['the agents’ badge', agentsBadge],
  ])('closes with %s', async (_, button) => {
    await open()
    button().focus()
    fireEvent.click(button())
    backOnTheScreen()
  })

  it('closes with Escape in the box, which keeps its text and the keyboard', async () => {
    await open()
    fireEvent.change(box(), { target: { value: 'half' } })
    box().focus()
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(peek()).toBeNull()
    expect([box().value, document.activeElement]).toEqual(['half', box()])
  })

  it('closes when the keyboard goes back to the screen', async () => {
    await open()
    box().focus()
    fireEvent.keyDown(box(), { key: 'F6' })
    backOnTheScreen()
  })

  it('leaves Escape alone while the page is away', async () => {
    await open()
    await act(async () => { modules.shell.setPanel('none') })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(modules.agents.getLiveAgents().chosen).toBe('b')
  })

  it('turns into the agent’s log when the screen goes', async () => {
    await open()
    await goes({ helpers: HELPERS })
    expect(peek()).toBeNull()
    expect(logPane().textContent).toContain('Searching the files')
  })
})

describe('what is said with the box', () => {
  /** What stands above it. */
  const said = (): string[] => [...document.querySelectorAll('.cc-work-hint, .cc-work-problem')].map(line => line.textContent)

  it('is in it while it is empty, so that nothing lies over the screen, and above it once it is not', async () => {
    const invitation = 'Type a task for Claude Code. F6 moves between this box and the terminal'
    const permission = 'The permission waits for Allow or Deny above, or for your answer in the terminal. '
      + 'A message goes in as a task and does not decide it.'
    await mount({ ...V1, helpers: HELPERS })
    expect([box().placeholder, said()]).toEqual([invitation, []])
    await act(async () => { fireEvent.click(agentsBadge()) })
    expect([box().placeholder, said()]).toEqual(['A message goes to the main Claude Code, not this agent.', []])
    await worker({ ...V1, helpers: HELPERS }, [PERMISSION])
    expect([box().placeholder, said()]).toEqual([permission, []])
    // It is read out with the box as well.
    expect(screen.getByRole('textbox', { name: 'Message Claude Code', description: permission })).toBe(box())
    fireEvent.change(box(), { target: { value: 'more' } })
    expect(said()).toEqual([permission])
  })

  it('is one line above it for what cannot wait, the most pressing one', async () => {
    await mount(V1)
    await worker({ ...V1, held: { reason: DIALOG } }, [PERMISSION])
    expect(said()).toEqual([DIALOG])
    expect(screen.getByText(DIALOG).getAttribute('role')).toBe('status')

    liveVoice.refusal = 'the task was not taken'
    fireEvent.change(box(), { target: { value: 'more' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })
    expect(liveVoice.sent).toEqual(['more'])
    expect(said()).toEqual(['Not sent: the task was not taken'])
    expect(box().value).toBe('more')
  })

  it('has a held task first in the log as well, and drops it once it is not held', async () => {
    await mount({ held: { reason: DIALOG } })
    expect(said()).toEqual([DIALOG])
    await worker({})
    expect(said()).toEqual([])
  })
})

describe('the voice column beside the screen', () => {
  it('asks for a permission beside it, and stops asking once it was answered on the screen', async () => {
    await mount()
    await worker(V1, [PERMISSION])
    expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy()
    expect(terminalPane()).toBeTruthy()
    await worker(V1)
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
    expect(terms).toHaveLength(1)
  })

  it('has the notices and then the requests at its end', async () => {
    await mount()
    await worker(V1, [PERMISSION, { ...PERMISSION, askId: 'q', title: 'Run another' }])
    await act(async () => {
      liveVoice.state = { ...liveVoice.state, micLost: true }
      for (const listener of [...liveVoice.listeners]) listener()
    })
    const notices = screen.getByRole('group', { name: 'Notices' })
    expect(notices.textContent).toContain('No microphone is connected')
    // It has no control to bring the keyboard to it.
    expect(notices.tabIndex).toBe(0)
    const requests = ['Run a command', 'Run another'].map(name => screen.getByRole('group', { name }))
    expect(screen.getByRole('region', { name: 'Voice session' }).lastElementChild).toBe(requests[0]?.parentElement)
    expect(notices.nextElementSibling).toBe(requests[1]?.parentElement)
  })

  it('leaves the screen its text, its size and its stream while its tab is off', async () => {
    await mount()
    await stream().say('open')
    await stream().say('message', 'so far', '42')
    const before = asked.length
    showPane(false)
    expect(screen.queryByRole('region', { name: 'Claude Code terminal' })).toBeNull()
    await stream().say('message', 'and on', '48')
    showPane(true)
    expect(terminalPane()).toBeTruthy()
    expect(term().written).toEqual(['so far', 'and on'])
    expect([terms.length, stream().closed, asked.length]).toEqual([1, false, before])
  })
})
