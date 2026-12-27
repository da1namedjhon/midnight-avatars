// @vitest-environment jsdom
/**
 * The live voice session as the page wires it: what the voice column and the
 * worker's pane draw, what their buttons do, and that every way a session can end gives
 * the microphone back.
 * The microphone, the speech sensor, the recognizer, the synthesizer and the
 * host are fakes; the store, the controller, the queue and what is drawn are real.
 * The session is module state, so each case imports a fresh module graph.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechEvent } from '../../page/voice-vad.ts'
import { passMoment } from './requests-settled.ts'

/** Everything the fakes recorded and everything a case can make them do. */
const rig = vi.hoisted(() => ({
  mic: {
    opens: [] as (string | undefined)[], stops: 0, muted: [] as boolean[], fellBack: false, deny: false,
    /** What the next ones wait for before they are open. */
    held: undefined as Promise<void> | undefined,
  },
  onFrame: (_frame: Float32Array): void => undefined,
  onEnded: (): void => undefined,
  vadFails: '',
  events: [] as unknown[],
  recognizer: { stopped: 0, supported: true, hear: (_text: string): void => undefined },
}))

vi.mock('../../page/voice-capture.ts', () => ({
  startPcmCapture: () => Promise.reject(new Error('unused')),
  openLiveMic: (deviceId: string | undefined, onFrame: (frame: Float32Array) => void, onEnded: () => void) => {
    rig.mic.opens.push(deviceId)
    if (rig.mic.deny) return Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    rig.onFrame = onFrame
    rig.onEnded = onEnded
    return Promise.resolve(rig.mic.held).then(() => ({
      track: { id: 'track', label: 'Default - Headset' },
      fellBack: rig.mic.fellBack,
      setMuted: (on: boolean) => { rig.mic.muted.push(on) },
      health: () => ({ muted: false, running: true }),
      resume: () => undefined,
      stop: () => { rig.mic.stops += 1 },
    }))
  },
}))

vi.mock('../../page/voice-vad.ts', async original => ({
  ...await original<typeof import('../../page/voice-vad.ts')>(),
  openSpeechSensor: (_load: unknown, onFallback: (reason: string) => void) => {
    if (rig.vadFails !== '') onFallback(rig.vadFails)
    return Promise.resolve({
      bargeIn: rig.vadFails === '',
      push: () => Promise.resolve((rig.events.shift() ?? null) as SpeechEvent | null),
      reset: () => undefined,
    })
  },
}))

// The terminal itself needs more of a browser than there is here.
vi.mock('../../page/VoiceTerminal.tsx', async original => ({ ...await original<typeof import('../../page/VoiceTerminal.tsx')>(), VoiceTerminal: () => null }))
vi.mock('../../page/voice-browser-recognizer.ts', () => ({
  browserRecognizerConstructor: () => rig.recognizer.supported
    ? class {
      onresult: ((event: unknown) => void) | null = null
      start(): void {
        rig.recognizer.hear = (text) => {
          this.onresult?.({ results: { length: 1, item: () => ({ isFinal: true, item: () => ({ transcript: text }) }) } })
        }
      }

      stop(): void { /* only a muted recognizer is stopped */ }
      abort(): void { rig.recognizer.stopped += 1 }
    }
    : undefined,
}))

/** The host's event stream. */
class FakeEventSource {
  static last: FakeEventSource | undefined
  readyState = 1
  closed = false
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()
  constructor(readonly url: string) { FakeEventSource.last = this }
  addEventListener(kind: string, handler: (event: Event) => void): void {
    this.listeners.set(kind, [...this.listeners.get(kind) ?? [], handler])
  }

  close(): void { this.closed = true }
  emit(kind: string, data?: unknown): void {
    const event = (data === undefined ? {} : { data: JSON.stringify(data) }) as Event
    for (const handler of this.listeners.get(kind) ?? []) handler(event)
  }
}

let posts: { route: string; body: Record<string, unknown> }[] = []
/** Routes that answer an error; `absent` ones answer as a server without the route does. */
let refuse: Record<string, { status: number; error: string } | 'absent'> = {}
let spoken: string[] = []
/** What the host has of each agent, by id; an agent it does not have answers 404. */
let agentLogs: Record<string, { state: string; entries: { id: number; kind: string; text: string; detail?: string }[] }> = {}
/** The agent requests the page made, as `id>after`. */
let agentReads: string[] = []
/** How the host answers them instead: with nothing yet, an error, or as a server without the route does. */
let agentFault: 'silent' | 'broken' | 'absent' | '' = ''

/**
 * Answer a request for what an agent did.
 * @param query - the request's query.
 * @param signal - gives the request up.
 */
function agentAnswer(query: URLSearchParams, signal: AbortSignal | undefined): Promise<Response> {
  const [id, after] = [query.get('id') ?? '', Number(query.get('after'))]
  agentReads.push(`${id}>${after}`)
  if (agentFault === 'silent') {
    return new Promise((_, reject) => {
      signal?.addEventListener('abort', () => {
        agentReads.push(`${id} given up`)
        reject(new Error('aborted'))
      })
    })
  }
  if (agentFault === 'broken') return Promise.reject(new Error('refused'))
  if (agentFault === 'absent') return Promise.resolve(new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }))
  const log = agentLogs[id]
  const body = log === undefined
    ? { error: 'voice-agent: no such agent' }
    : { state: log.state, entries: log.entries.filter(entry => entry.id > after) }
  return Promise.resolve(new Response(JSON.stringify(body), {
    status: log === undefined ? 404 : 200, headers: { 'content-type': 'application/json' },
  }))
}

/** Let the promises behind an action settle, inside React's act. */
async function settle(run: () => void = () => undefined): Promise<void> {
  await act(async () => {
    run()
    await new Promise((resolve) => { setTimeout(resolve, 0) })
  })
}

type Live = typeof import('../../page/voice-live.ts')

/** The voice column as the page draws it. */
type Dock = typeof import('../../page/VoiceDock.tsx')
/** The worker's pane as the page draws it. */
type WorkerPane = typeof import('../../page/VoiceWorkerPane.tsx')

/**
 * Draw the voice column and the worker's pane on a fresh module graph.
 * @returns the session module, and what shows and hides the pane, as its tab does.
 */
async function mount(): Promise<{ live: Live; showPane: (on: boolean) => void }> {
  vi.resetModules()
  const live = await import('../../page/voice-live.ts')
  const { VoiceDock }: Dock = await import('../../page/VoiceDock.tsx')
  const { VoiceWorkerPane }: WorkerPane = await import('../../page/VoiceWorkerPane.tsx')
  const both = (on: boolean) => (
    <>
      <VoiceDock />
      <VoiceWorkerPane off={!on} />
    </>
  )
  const { rerender } = render(both(true))
  return { live, showPane: (on) => { rerender(both(on)) } }
}

/** Draw them with a session running. */
async function running() {
  const mounted = await mount()
  await settle(() => { void mounted.live.startLiveVoice() })
  const stream = FakeEventSource.last
  if (stream === undefined) throw new Error('no stream was opened')
  await settle(() => { stream.emit('open') })
  return { ...mounted, stream }
}

/** What the page posted to one route. */
function bodies(route: string): Record<string, unknown>[] {
  return posts.filter(one => one.route === `/voice-agent/${route}`).map(one => one.body)
}

// The first load of the module graph can outlast a case's own time limit on a busy machine.
beforeAll(async () => { await import('../../page/VoiceDock.tsx') }, 60_000)

beforeEach(() => {
  Object.assign(rig.mic, { opens: [], stops: 0, muted: [], fellBack: false, deny: false, held: undefined })
  Object.assign(rig.recognizer, { stopped: 0, supported: true })
  rig.vadFails = ''
  rig.events = []
  posts = []
  refuse = {}
  spoken = []
  agentLogs = {}
  agentReads = []
  agentFault = ''
  FakeEventSource.last = undefined
  window.localStorage.clear()
  // These cases speak through the browser's voice; the default engine is the local one.
  window.localStorage.setItem('voice.settings', JSON.stringify({ tts: 'browser' }))
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('AudioContext', class {
    resume(): Promise<void> { return Promise.resolve() }
    close(): Promise<void> { return Promise.resolve() }
  })
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    constructor(readonly text: string) {}
    addEventListener(): void { /* the music duck listens here */ }
  })
  vi.stubGlobal('speechSynthesis', {
    speak: (utterance: SpeechSynthesisUtterance) => {
      spoken.push(utterance.text)
      utterance.onstart?.({} as SpeechSynthesisEvent)
    },
    cancel: () => undefined, pause: () => undefined, resume: () => undefined, getVoices: () => [],
  })
  vi.stubGlobal('fetch', (input: string, init?: { body?: string; signal?: AbortSignal }) => {
    const [path, query] = input.split('?')
    if (path === '/voice-agent/worker/agent') return agentAnswer(new URLSearchParams(query), init?.signal)
    posts.push({ route: input, body: init?.body === undefined ? {} : JSON.parse(init.body) as Record<string, unknown> })
    const refused = refuse[input]
    if (refused === 'absent') return Promise.resolve(new Response(null, { status: 405 }))
    return Promise.resolve(new Response(
      JSON.stringify(refused === undefined ? { session: 's1', turn: 1, ok: true } : { error: refused.error }),
      { status: refused?.status ?? 200, headers: { 'content-type': 'application/json' } },
    ))
  })
})

afterEach(async () => {
  vi.useRealTimers()
  const live = await import('../../page/voice-live.ts')
  await act(async () => { await live.stopLiveVoice() })
  cleanup()
  Reflect.deleteProperty(window.navigator, 'mediaDevices')
  vi.unstubAllGlobals()
})

describe('a running session', () => {
  it('draws nothing while there is none, and says it is listening once there is', async () => {
    const { live } = await mount()
    expect(document.body.textContent).toBe('')
    await settle(() => { void live.startLiveVoice() })
    expect(screen.getByRole('status').textContent).toBe('Listening')
    expect(FakeEventSource.last?.url).toBe('/voice-agent/stream?session=s1')
  })

  it('speaks a sentence as it arrives and shows it', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('sentence', { turn: 1, index: 0, text: 'On it.', source: 'reply' }) })
    expect(spoken).toEqual(['On it.'])
    expect(screen.getByRole('status').textContent).toBe('Speaking')
    expect(screen.getByRole('list', { name: 'Recent conversation' }).textContent).toContain('On it.')
  })

  it('opens the microphone the settings name, once', async () => {
    window.localStorage.setItem('voice.settings', JSON.stringify({ tts: 'browser', micDeviceId: 'desk-mic' }))
    const { live } = await running()
    await settle(() => { void live.startLiveVoice() })
    expect(rig.mic.opens).toEqual(['desk-mic'])
  })

  it('says so when the chosen microphone was not there', async () => {
    rig.mic.fellBack = true
    await running()
    expect(document.body.textContent).toContain('default one is in use')
  })

  it('says interrupting is off for as long as the speech detector is missing', async () => {
    rig.vadFails = '404'
    await running()
    expect(document.body.textContent).toContain('Interrupting by voice is off: speech detection did not load (404)')
  })

  it('mutes the microphone and says so', async () => {
    await running()
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Mute mic' })) })
    expect(rig.mic.muted).toEqual([true])
    expect(screen.getByRole('status').textContent).toBe('Muted')
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Unmute mic' })) })
    expect(rig.mic.muted).toEqual([true, false])
  })
})

describe('the worker', () => {
  const working = { state: 'working', task: 'Fix the build', activity: 'Bash: pnpm test', sessionId: 'abc-1' }

  it('shows the task and activity, and stops the work', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('worker', working) })
    expect(document.body.textContent).toContain('Fix the build')
    expect(document.body.textContent).toContain('Bash: pnpm test')
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Stop work' })) })
    expect(bodies('worker/stop')).toEqual([{ session: 's1' }])
  })

  it('allows and denies a permission', async () => {
    const { stream } = await running()
    await settle(() => {
      stream.emit('ask', { askId: 'a1', kind: 'permission', title: 'Run a command', detail: 'git push' })
      stream.emit('ask', { askId: 'a2', kind: 'permission', title: 'Edit a file', detail: 'x.ts' })
    })
    passMoment()
    await settle(() => { fireEvent.click(screen.getAllByRole('button', { name: 'Allow' })[0] ?? document.body) })
    passMoment()
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Deny' })) })
    expect(bodies('answer')).toEqual([
      { session: 's1', askId: 'a1', allow: true }, { session: 's1', askId: 'a2', allow: false },
    ])
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
  })

  it('answers a question with the option pressed, and one press at a time', async () => {
    const { stream } = await running()
    await settle(() => {
      stream.emit('ask', { askId: 'q', kind: 'question', title: 'Colour', detail: 'Which one?', options: ['Red', 'Blue'] })
    })
    const blue = screen.getByRole('button', { name: 'Blue' })
    passMoment()
    fireEvent.click(blue)
    fireEvent.click(blue)
    await settle()
    expect(bodies('answer')).toEqual([{ session: 's1', askId: 'q', answers: 'Blue' }])
  })

  it('keeps the session and the card when an answer is refused', async () => {
    const { stream } = await running()
    refuse['/voice-agent/answer'] = { status: 500, error: 'worker is gone' }
    await settle(() => { stream.emit('ask', { askId: 'a1', kind: 'permission', title: 'Run', detail: '' }) })
    passMoment()
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })) })
    expect(document.body.textContent).toContain('Couldn’t answer that: worker is gone')
    expect(rig.mic.stops).toBe(0)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Allow' }).disabled).toBe(false)
  })
})

describe('the effort of the work', () => {
  it('is shown with the task for as long as the host names it', async () => {
    const { stream } = await running()
    const row = (): string => document.querySelector('.cc-work .cc-term-bar')?.textContent ?? ''
    await settle(() => { stream.emit('worker', { state: 'working', task: 'Fix the build', effort: 'xhigh' }) })
    expect(row()).toContain('WorkingExtra high effortFix the build')
    await settle(() => { stream.emit('worker', { state: 'working', task: 'Fix the build', effort: 'medium' }) })
    expect(row()).toContain('Medium effort')
    await settle(() => { stream.emit('worker', { state: 'idle', task: 'Fix the build', sessionId: 'x' }) })
    expect(row()).toContain('ReadyFix the build')
  })
})

describe('Chat only', () => {
  const button = (): HTMLButtonElement | null => screen.queryByRole<HTMLButtonElement>('button', { name: 'Chat only' })
  const hint = 'Claude Code hears nothing'

  it('has no button on a server that does not report it', async () => {
    const { live, stream } = await running()
    await settle(() => { stream.emit('worker', { state: 'idle' }) })
    expect(button()).toBeNull()
    await settle(() => { void live.toggleLiveChatOnly() })
    expect(bodies('chat-only')).toEqual([])
  })

  it('is switched on the host, and shown as the host reports it', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('mode', { chatOnly: false }) })
    expect(button()?.getAttribute('aria-pressed')).toBe('false')
    expect(document.body.textContent).not.toContain(hint)
    await settle(() => { fireEvent.click(button() ?? document.body) })
    expect(bodies('chat-only')).toEqual([{ session: 's1', on: true }])
    expect(button()?.getAttribute('aria-pressed')).toBe('false')
    await settle(() => { stream.emit('mode', { chatOnly: true }) })
    expect([button()?.getAttribute('aria-pressed'), button()?.classList.contains('is-on')]).toEqual(['true', true])
    expect(document.body.textContent).toContain(hint)
    await settle(() => { fireEvent.click(button() ?? document.body) })
    await settle(() => { stream.emit('mode', { chatOnly: false }) })
    expect(bodies('chat-only')).toEqual([{ session: 's1', on: true }, { session: 's1', on: false }])
    expect([button()?.classList.contains('is-on'), document.body.textContent?.includes(hint)]).toEqual([false, false])
  })

  it('says so when it could not be switched, and stands as it was', async () => {
    const { live, stream } = await running()
    await settle(() => { stream.emit('mode', { chatOnly: true }) })
    refuse['/voice-agent/chat-only'] = { status: 500, error: 'no answer' }
    await settle(() => { fireEvent.click(button() ?? document.body) })
    expect(document.body.textContent).toContain('Couldn’t switch Chat only off: no answer')
    expect(button()?.getAttribute('aria-pressed')).toBe('true')
    expect(live.getLiveVoice().phase).toBe('on')
  })

  it('says that a question is not answered by voice, and leaves the buttons and Stop work', async () => {
    const { stream } = await running()
    await settle(() => {
      stream.emit('mode', { chatOnly: true })
      stream.emit('worker', { state: 'asking', task: 'Fix the build' })
      stream.emit('ask', { askId: 'q', kind: 'question', title: 'Name', detail: 'Which name?', options: [] })
      stream.emit('ask', { askId: 'p', kind: 'permission', title: 'Run', detail: 'ls' })
    })
    expect(document.body.textContent).toContain('Switch Chat only off to answer by voice')
    expect(document.body.textContent).not.toContain('Answer by voice')
    passMoment()
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })) })
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Stop work' })) })
    expect([bodies('answer'), bodies('worker/stop')]).toEqual([[{ session: 's1', askId: 'p', allow: true }], [{ session: 's1' }]])
    await settle(() => { stream.emit('mode', { chatOnly: false }) })
    expect(document.body.textContent).toContain('Answer by voice')
  })

  it('is off again with the next session', async () => {
    const { live, stream } = await running()
    await settle(() => { stream.emit('mode', { chatOnly: true }) })
    await settle(() => { void live.stopLiveVoice() })
    expect(live.getLiveVoice().view.chatOnly).toBeNull()
  })
})

describe('Stop talking', () => {
  const button = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: 'Stop talking', hidden: true })

  it('can be used only while there is something to silence, tells the host, and leaves the worker alone', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('worker', { state: 'working', task: 'Fix the build' }) })
    expect(button().disabled).toBe(true)
    await settle(() => { stream.emit('sentence', { turn: 4, index: 0, text: 'It is a long story.', source: 'reply' }) })
    expect(button().disabled).toBe(false)
    await settle(() => { fireEvent.click(button()) })
    expect(bodies('interrupt')).toEqual([{ session: 's1', turn: 4 }])
    expect(bodies('worker/stop')).toEqual([])
    expect(screen.getByRole('status').textContent).toBe('Listening')
    expect(button().disabled).toBe(true)
    await settle(() => { stream.emit('sentence', { turn: 4, index: 1, text: 'It began in May.', source: 'reply' }) })
    expect(spoken).toEqual(['It is a long story.'])
    expect(document.body.textContent).toContain('Fix the build')
  })
})

describe('Type a message', () => {
  const field = (): HTMLTextAreaElement | null => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Message the voice' })
  const opener = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: 'Type a message' })
  /** Open the field and put a text in it. */
  async function type(text: string): Promise<HTMLTextAreaElement> {
    if (field() === null) await settle(() => { fireEvent.click(opener()) })
    const box = field()
    if (box === null) throw new Error('no field')
    fireEvent.change(box, { target: { value: text } })
    return box
  }

  it('opens a field that has the keyboard, sends with Enter as if it had been said, and stays open', async () => {
    await running()
    expect([field(), opener().getAttribute('aria-expanded')]).toEqual([null, 'false'])
    const box = await type('How are the tests?')
    expect([document.activeElement === box, opener().getAttribute('aria-expanded')]).toEqual([true, 'true'])
    expect(box.placeholder).toContain('Type to the voice')
    await settle(() => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(bodies('say').map(one => one['text'])).toEqual(['How are the tests?'])
    expect(screen.getByRole('list', { name: 'Recent conversation' }).textContent).toContain('YouHow are the tests?')
    expect([field(), box.value]).toEqual([box, ''])
    // It is no message to the worker.
    expect(posts.some(one => one.route.includes('worker'))).toBe(false)
  })

  it('interrupts what is being said', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('sentence', { turn: 4, index: 0, text: 'It is a long story.', source: 'reply' }) })
    const box = await type('Never mind.')
    expect(bodies('interrupt')).toEqual([])
    await settle(() => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(bodies('say').map(one => one['text'])).toEqual(['Never mind.'])
    await settle(() => { stream.emit('sentence', { turn: 4, index: 1, text: 'It began in May.', source: 'reply' }) })
    expect(spoken).toEqual(['It is a long story.'])
  })

  it('sends nothing with Shift+Enter, a key held down, an input method’s Enter, or no text', async () => {
    await running()
    const box = await type('One line')
    for (const how of [{ shiftKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
      await settle(() => { fireEvent.keyDown(box, { key: 'Enter', ...how }) })
    }
    expect([bodies('say'), box.value]).toEqual([[], 'One line'])
    await type('  \n ')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send to the voice' }).disabled).toBe(true)
    await settle(() => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(bodies('say')).toEqual([])
  })

  it('closes with Escape, gives the keyboard back to its button, and keeps what was typed', async () => {
    await running()
    const box = await type('Half a tho')
    await settle(() => { fireEvent.keyDown(box, { key: 'Escape' }) })
    expect([field(), document.activeElement]).toEqual([null, opener()])
    await settle(() => { fireEvent.click(opener()) })
    expect(field()?.value).toBe('Half a tho')
  })

  it('has a button of its own, which leaves the keyboard in the field', async () => {
    await running()
    const box = await type('How are the tests?')
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Send to the voice' })) })
    expect(bodies('say').map(one => one['text'])).toEqual(['How are the tests?'])
    expect(document.activeElement).toBe(box)
  })

  it('works with the microphone muted, and with none', async () => {
    const devices = Object.assign(new EventTarget(), { enumerateDevices: () => Promise.resolve([]) })
    Object.defineProperty(window.navigator, 'mediaDevices', { configurable: true, value: devices })
    await running()
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Mute mic' })) })
    let box = await type('One.')
    await settle(() => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await settle(() => { rig.onEnded() })
    expect(document.body.textContent).toContain('No microphone is connected')
    box = await type('Two.')
    await settle(() => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(bodies('say').map(one => one['text'])).toEqual(['One.', 'Two.'])
  })

  it('keeps its keys to itself', async () => {
    await running()
    const box = await type('x')
    const reached = vi.fn()
    document.addEventListener('keydown', reached)
    for (const key of ['F6', 'Escape', 'Enter', 'c']) fireEvent.keyDown(box, { key, ctrlKey: key === 'c' })
    document.removeEventListener('keydown', reached)
    expect(reached).not.toHaveBeenCalled()
  })

  it('is told to be chat only while it is', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('mode', { chatOnly: true }) })
    const box = await type('')
    expect(box.placeholder).toContain('chat only')
  })

  it('is closed for the next session, with its text kept', async () => {
    const { live } = await running()
    await type('Half a tho')
    await settle(() => { void live.stopLiveVoice() })
    await settle(() => { void live.startLiveVoice() })
    expect(field()).toBeNull()
    await settle(() => { fireEvent.click(opener()) })
    expect(field()?.value).toBe('Half a tho')
  })
})

describe('the rarer controls', () => {
  const menu = (): string[] | null => {
    const shown = screen.queryByRole('group', { name: 'More voice controls' })
    return shown === null ? null : [...shown.children].map(one => one.textContent ?? '')
  }
  const more = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: 'More' })

  it('are in a menu', async () => {
    await running()
    expect(menu()).toBeNull()
    fireEvent.click(more())
    expect(menu()).toEqual(['New session'])
  })

  it('close with Escape or a press elsewhere, and give the keyboard back', async () => {
    await running()
    fireEvent.click(more())
    expect(document.activeElement?.textContent).toBe('New session')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect([menu(), document.activeElement]).toEqual([null, more()])

    fireEvent.click(more())
    fireEvent.pointerDown(screen.getByRole('button', { name: 'New session' }))
    expect(menu()).not.toBeNull()
    fireEvent.pointerDown(document.body)
    expect(menu()).toBeNull()
  })

  it('ask once more before a new session ends work under way', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('worker', { state: 'working', task: 'Fix the build' }) })
    fireEvent.click(more())
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'New session' })) })
    expect(bodies('stop')).toEqual([])
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Confirm new session' })) })
    expect(bodies('stop')).toEqual([{ session: 's1' }])
  })
})

describe('the voice column', () => {
  /** What each entry of the conversation says. */
  const said = (): (string | null)[] => [...screen.getByRole('list', { name: 'Recent conversation' }).children].map(one => one.textContent)
  const line = (who: string, text: string) => ({ who, text })

  it('has its parts in one order for the eye and the keyboard: the state, the session, the talk, the rest, the requests', async () => {
    const { stream } = await running()
    await settle(() => {
      stream.emit('mode', { chatOnly: false })
      stream.emit('ask', { askId: 'p', kind: 'permission', title: 'Run', detail: 'ls' })
    })
    const column = screen.getByRole('region', { name: 'Voice session' })
    const stops = [...column.querySelectorAll<HTMLElement>('button, [tabindex="0"]')].filter(one => !one.hasAttribute('disabled'))
    expect(stops.map(one => one.getAttribute('aria-label') ?? one.textContent)).toEqual([
      'Mute mic', 'End voice', 'Random avatar', 'Recent conversation', 'Type a message', 'Chat only', 'More', 'Request detail', 'Allow', 'Deny',
    ])
  })

  it('says where the talk will be, and puts what one of the two says in a row under one name', async () => {
    const { stream } = await running()
    expect(said()).toEqual(['What you and the voice say appears here.'])
    await settle(() => {
      stream.emit('conversation', { lines: [line('you', 'Hi.'), line('voice', 'Hello.'), line('voice', 'What is it?'), line('you', 'The build.')] })
    })
    expect(said()).toEqual(['YouHi.', 'VoiceHello. What is it?', 'YouThe build.'])
  })

  it('keeps enough of the talk to fill a high window', async () => {
    const { stream } = await running()
    const lines = Array.from({ length: 80 }, (_, at) => line(at % 2 === 0 ? 'you' : 'voice', `Line ${String(at + 1)}.`))
    await settle(() => { stream.emit('conversation', { lines }) })
    expect(said()).toHaveLength(60)
    expect(said().at(-1)).toBe('VoiceLine 80.')
  })

  it('stays at the newest line until the user scrolls up, and has a way back', async () => {
    const { stream } = await running()
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    const list = screen.getByRole('list', { name: 'Recent conversation' })
    await settle(() => { stream.emit('conversation', { lines: [line('you', 'One.')] }) })
    expect(list.scrollTop).toBe(900)
    list.scrollTop = 100
    fireEvent.scroll(list)
    await settle(() => { stream.emit('sentence', { turn: 2, index: 0, text: 'Two.', source: 'reply' }) })
    expect(list.scrollTop).toBe(100)
    fireEvent.click(screen.getByRole('button', { name: /Newest/ }))
    expect(list.scrollTop).toBe(900)
    height.mockRestore()
  })

  it('goes on with the keyboard at the next request, on none of its buttons, and at the talk after the last', async () => {
    const { stream } = await running()
    await settle(() => {
      stream.emit('ask', { askId: 'a', kind: 'permission', title: 'Run', detail: 'one' })
      stream.emit('ask', { askId: 'b', kind: 'permission', title: 'Run', detail: 'two' })
    })
    const allow = async (): Promise<void> => {
      const button = screen.getAllByRole('button', { name: 'Allow' })[0]
      if (button === undefined) throw new Error('nothing to allow')
      act(() => { button.focus() })
      passMoment()
      await settle(() => { fireEvent.click(button) })
    }
    await allow()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Request detail' }))
    expect(document.activeElement?.textContent).toBe('two')
    await allow()
    expect(document.activeElement).toBe(screen.getByRole('list', { name: 'Recent conversation' }))
  })
})

describe('the badges', () => {
  /** What the badges say, in order. */
  const badges = (): string[] => [...screen.getByRole('group', { name: 'State of Claude Code' }).children].map(badge => badge.textContent ?? '')
  const agents = [
    { id: 'a', description: 'Look for the callers', type: 'Explore', model: 'claude-haiku-5-5' },
    { id: 'b', description: 'Fix the build', type: 'general-purpose' },
  ]

  it('say how the work stands, from before the first task on, in words', async () => {
    const { stream } = await running()
    expect(badges()).toEqual(['Ready'])
    for (const [state, words] of [['working', 'Working'], ['asking', 'Waiting for you'], ['failed', 'Failed'], ['idle', 'Ready']]) {
      await settle(() => { stream.emit('worker', { state }) })
      expect(badges()).toEqual([words])
    }
  })

  it('are gone with the session', async () => {
    const { live } = await running()
    await settle(() => { void live.stopLiveVoice() })
    expect(screen.queryByRole('group', { name: 'State of Claude Code' })).toBeNull()
  })

  it('name the model that was reported, and follow it', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('worker', { state: 'working', model: 'claude-opus-5-6[1m]' }) })
    expect(badges()).toEqual(['Working', 'Opus 5.6'])
    expect(screen.getByText('Opus 5.6').title).toBe('claude-opus-5-6[1m]')
    await settle(() => { stream.emit('worker', { state: 'working', model: 'some-other-model' }) })
    expect(badges()).toEqual(['Working', 'some-other-model'])
    await settle(() => { stream.emit('worker', { state: 'failed' }) })
    expect(badges()).toEqual(['Failed'])
  })

  it('count the agents that run, the ones the host did not list included, and then those that are over', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('worker', { state: 'working', helpers: agents, endedHelpers: [{ ...agents[0], id: 'z', state: 'done' }] }) })
    expect(badges()).toEqual(['Working', '2 agents'])
    await settle(() => { stream.emit('worker', { state: 'working', helpers: agents, moreHelpers: 3 }) })
    expect(badges()).toEqual(['Working', '5 agents'])
    await settle(() => { stream.emit('worker', { state: 'working', helpers: agents.slice(1) }) })
    expect(badges()).toEqual(['Working', '1 agent'])
    await settle(() => { stream.emit('worker', { state: 'idle', endedHelpers: [{ ...agents[0], state: 'failed' }] }) })
    expect(badges()).toEqual(['Ready', '1 agent done'])
    await settle(() => { stream.emit('worker', { state: 'idle', endedHelpers: agents.map(agent => ({ ...agent, state: 'done' })), moreEndedHelpers: 2 }) })
    expect(badges()).toEqual(['Ready', '4 agents done'])
  })

  it('drop the agents of an older server when they end, because it does not say what became of them', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('worker', { state: 'working', helpers: agents }) })
    await settle(() => { stream.emit('worker', { state: 'working' }) })
    expect(badges()).toEqual(['Working'])
  })

  /** The voice column with a session on, on the page on show, on a clock the case moves. */
  async function timed() {
    const session = await running()
    const { setPanel } = await import('../../page/shell.tsx')
    act(() => { setPanel('voice') })
    vi.useFakeTimers({ now: T0 })
    const report = (worker: object): Promise<void> => act(async () => {
      session.stream.emit('worker', worker)
      await vi.advanceTimersByTimeAsync(0)
    })
    return { ...session, report, pass: (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
  }
  const T0 = Date.UTC(2026, 11, 22, 17)

  it('count the time of the agent that has run longest, and stand still at the batch’s once all are done', async () => {
    const { report, pass } = await timed()
    const [a, b] = [{ ...agents[0], startedAt: T0 - 83_000 }, { ...agents[1], startedAt: T0 - 5_000 }]
    await report({ state: 'working', helpers: [a, b], batch: { count: 2, startedAt: T0 - 83_000 }, now: T0 })
    expect(badges()).toEqual(['Working', '2 agents · 1m 23s'])
    await pass(1_000)
    expect(badges()).toEqual(['Working', '2 agents · 1m 24s'])

    // The older one ends: the other is the longest-running now.
    const endedA = { ...a, state: 'done', endedAt: T0 + 1_000 }
    await report({ state: 'working', helpers: [b], endedHelpers: [endedA], batch: { count: 2, startedAt: T0 - 83_000 }, now: T0 + 1_000 })
    expect(badges()).toEqual(['Working', '1 agent · 6s'])

    await pass(46_000)
    await report({
      state: 'idle', endedHelpers: [{ ...b, state: 'failed', endedAt: T0 + 47_000 }, endedA],
      batch: { count: 2, startedAt: T0 - 83_000, endedAt: T0 + 47_000 }, now: T0 + 47_000,
    })
    expect(badges()).toEqual(['Ready', '2 agents done · 2m 10s'])
    await pass(30_000)
    expect(badges()).toEqual(['Ready', '2 agents done · 2m 10s'])

    // One is given more work: a time of its own, from zero, beside no other.
    await report({
      state: 'working', helpers: [{ ...a, startedAt: T0 + 77_000 }], endedHelpers: [{ ...b, state: 'failed', endedAt: T0 + 47_000 }],
      batch: { count: 1, startedAt: T0 + 77_000 }, now: T0 + 77_000,
    })
    await pass(2_000)
    expect(badges()).toEqual(['Working', '1 agent · 2s'])
  })

  it('count only the last batch as done, not all the agents there have been', async () => {
    const { report } = await timed()
    const over = agents.map(agent => ({ ...agent, state: 'done', startedAt: T0 - 60_000, endedAt: T0 - 50_000 }))
    await report({ state: 'idle', endedHelpers: over, moreEndedHelpers: 5, batch: { count: 1, startedAt: T0 - 58_000, endedAt: T0 - 50_000 }, now: T0 })
    expect(badges()).toEqual(['Ready', '1 agent done · 8s'])
  })

  it('are right on a page whose clock is off, and whose stream opened late', async () => {
    const { report, pass } = await timed()
    const host = T0 + 3_600_000
    await report({ state: 'working', helpers: [{ ...agents[0], startedAt: host - 240_000 }], batch: { count: 1, startedAt: host - 240_000 }, now: host })
    expect(badges()).toEqual(['Working', '1 agent · 4m 0s'])
    await pass(3_000)
    expect(badges()).toEqual(['Working', '1 agent · 4m 3s'])
  })

  it('show no time from an older server, and count nothing for it', async () => {
    const { report, pass } = await timed()
    const timers = vi.getTimerCount()
    await report({ state: 'working', helpers: agents })
    expect(badges()).toEqual(['Working', '2 agents'])
    expect(vi.getTimerCount()).toBe(timers)
    await pass(5_000)
    await report({ state: 'idle', endedHelpers: agents.map(agent => ({ ...agent, state: 'done' })) })
    expect(badges()).toEqual(['Ready', '2 agents done'])
  })

  it('change nothing but the time as it counts, and keep it from the badge’s name until it stands still', async () => {
    const { report, pass } = await timed()
    const a = { ...agents[0], startedAt: T0 - 1_000 }
    await report({ state: 'working', helpers: [a], batch: { count: 1, startedAt: T0 - 1_000 }, now: T0 })
    expect(screen.getByRole('button', { name: '1 agent' })).toBeTruthy()
    const touched: string[] = []
    const watch = new MutationObserver((records) => {
      for (const { target } of records) touched.push((target instanceof Element ? target : target.parentElement)?.closest('.cc-live-elapsed') ? 'time' : target.nodeName)
    })
    watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
    const sent = posts.length
    await pass(4_000)
    watch.disconnect()
    expect(new Set(touched)).toEqual(new Set(['time']))
    expect(posts).toHaveLength(sent)
    await report({ state: 'idle', endedHelpers: [{ ...a, state: 'done', endedAt: T0 + 4_000 }], batch: { count: 1, startedAt: T0 - 1_000, endedAt: T0 + 4_000 }, now: T0 + 4_000 })
    expect(screen.getByRole('button', { name: /^1 agent done\s*· 5s$/ })).toBeTruthy()
  })
})

describe('what the worker is asking', () => {
  it('shows the exact command whole, in monospace, beside the buttons', async () => {
    const { stream } = await running()
    const detail = `git push --force origin main\n${'x'.repeat(4_000)} && rm -rf dist`
    await settle(() => { stream.emit('ask', { askId: 'a1', kind: 'permission', title: 'Run a command', detail }) })
    const shown = screen.getByRole('region', { name: 'Request detail' })
    expect(shown.textContent).toBe(detail)
    expect(shown.classList.contains('cc-mono')).toBe(true)
    expect(shown.closest('[role="group"]')?.contains(screen.getByRole('button', { name: 'Allow' }))).toBe(true)
  })

  it('takes down an ask the host has already closed', async () => {
    const { stream } = await running()
    refuse['/voice-agent/answer'] = { status: 409, error: 'no longer open' }
    await settle(() => { stream.emit('ask', { askId: 'a1', kind: 'permission', title: 'Run', detail: '' }) })
    passMoment()
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })) })
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
    expect(document.body.textContent).toContain('already closed')
    expect(rig.mic.stops).toBe(0)
  })

  /** A permission, as the host sends one. */
  const permission = (askId: string, detail: string): object => ({ askId, kind: 'permission', title: 'Run a command', detail, options: [] })
  const allows = (): HTMLElement[] => screen.getAllByRole('button', { name: 'Allow' })

  it('takes a double click for the first request only, although the next one has come up under it', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('ask', permission('a', 'npm test')); stream.emit('ask', permission('b', 'rm -rf build')) })
    passMoment()
    await settle(() => { fireEvent.click(allows()[0] as HTMLElement) })
    // The second request stands where the first one was. The second click comes 140 ms after the first.
    expect(allows()).toHaveLength(1)
    passMoment(140)
    await settle(() => { fireEvent.click(allows()[0] as HTMLElement, { detail: 2 }) })
    expect(bodies('answer')).toEqual([{ session: 's1', askId: 'a', allow: true }])
    passMoment()
    await settle(() => { fireEvent.click(allows()[0] as HTMLElement) })
    expect(bodies('answer')).toEqual([{ session: 's1', askId: 'a', allow: true }, { session: 's1', askId: 'b', allow: true }])
  })

  it('takes no press for a moment after a request has come, gone or changed its place, and shows nothing of that', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('ask', permission('a', 'one')); stream.emit('ask', permission('b', 'two')) })
    const changes: (() => void)[] = [
      () => { stream.emit('ask', permission('c', 'three')) },
      // Sent again, it goes to the end.
      () => { stream.emit('ask', permission('a', 'one')) },
      () => { stream.emit('ask-closed', { askId: 'b' }) },
    ]
    for (const change of changes) {
      passMoment()
      await settle(change)
      const button = allows()[0] as HTMLButtonElement
      act(() => { button.focus() })
      const before = document.body.innerHTML
      for (const wait of [0, 300, 300]) {
        passMoment(wait)
        await settle(() => { fireEvent.click(button) })
      }
      // Neither switched off nor said to be, and the keyboard is where it was.
      expect([document.body.innerHTML === before, button.disabled, document.activeElement === button]).toEqual([true, false, true])
      expect(bodies('answer')).toEqual([])
    }
    passMoment()
    await settle(() => { fireEvent.click(allows()[0] as HTMLElement) })
    expect(bodies('answer')).toEqual([{ session: 's1', askId: 'c', allow: true }])
  })

  it('answers one that has been there alone at once, whatever else has changed meanwhile', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('ask', permission('a', 'npm test')) })
    passMoment()
    await settle(() => {
      stream.emit('worker', { state: 'asking', task: 'Fix the build' })
      // The same one again is no change.
      stream.emit('ask', permission('a', 'npm test'))
    })
    await settle(() => { fireEvent.click(allows()[0] as HTMLElement) })
    expect(bodies('answer')).toEqual([{ session: 's1', askId: 'a', allow: true }])
  })

  it('says to use a button for one that cannot be answered by voice, as long as what is said gets there', async () => {
    const { stream } = await running()
    const words = 'Use a button for this one'
    const card = (detail: string): string => screen.getByText(detail).closest('.cc-live-ask')?.textContent ?? ''
    await settle(() => {
      stream.emit('ask', { ...permission('a', 'npm test; reboot'), byVoice: false })
      stream.emit('ask', { ...permission('b', 'npm test'), byVoice: true })
      // An older host does not say.
      stream.emit('ask', permission('c', 'npm start'))
      stream.emit('ask', { askId: 'q', kind: 'question', title: 'Name', detail: 'Which name?', options: [], byVoice: false })
    })
    expect(['npm test; reboot', 'npm test', 'npm start'].map(detail => card(detail).includes(words))).toEqual([true, false, false])
    // There is no button for this one.
    expect(card('Which name?')).toContain('Answer by voice')
    await settle(() => { stream.emit('mode', { chatOnly: true }) })
    expect(document.body.textContent).not.toContain(words)
  })

  it('says on the card of a file that is written or changed that the content is not there, and where it is', async () => {
    const { stream } = await running()
    const card = (detail: string): string => screen.getByText(detail).closest('.cc-live-ask')?.textContent ?? ''
    const words = 'The content is not shown here.'
    await settle(() => {
      stream.emit('worker', { state: 'asking', task: 'Fix the build' })
      stream.emit('ask', { ...permission('a', 'src/one.ts'), title: 'Write a file' })
      stream.emit('ask', { ...permission('b', 'src/two.ts'), title: 'Edit a file' })
      stream.emit('ask', { ...permission('c', 'src/three.ts'), title: 'Read a file' })
      stream.emit('ask', permission('d', 'npm test'))
    })
    const cards = (): boolean[] => ['src/one.ts', 'src/two.ts', 'src/three.ts', 'npm test'].map(detail => card(detail).includes(words))
    expect(cards()).toEqual([true, true, false, false])
    expect(document.body.textContent).not.toContain('The terminal shows it.')
    await settle(() => { stream.emit('worker', { state: 'asking', task: 'Fix the build', terminal: { id: 't1' } }) })
    expect(cards()).toEqual([true, true, false, false])
    expect(card('src/one.ts')).toContain(`${words} The terminal shows it.`)
  })

  it('answers each question of one request by itself', async () => {
    const { stream } = await running()
    await settle(() => {
      stream.emit('ask', { askId: 'r.0', kind: 'question', title: 'Colour', detail: 'Which?', options: ['Red'] })
      stream.emit('ask', { askId: 'r.1', kind: 'question', title: 'Size', detail: 'How big?', options: ['Large'] })
    })
    passMoment()
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Large' })) })
    expect(screen.getByRole('button', { name: 'Red' })).toBeTruthy()
    passMoment()
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'Red' })) })
    expect(bodies('answer')).toEqual([
      { session: 's1', askId: 'r.1', answers: 'Large' }, { session: 's1', askId: 'r.0', answers: 'Red' },
    ])
  })
})

describe('the work log', () => {
  /** What puts the page on show and away, of the module graph the pane was drawn from; it is on show. */
  let panel: typeof import('../../page/shell.tsx')

  /** Shows the pane or takes it out of view, as its tab does. */
  let showPane: (on: boolean) => void

  /** The two of them on the page on show. */
  async function mountOpen(): Promise<{ live: Live }> {
    const { live, showPane: show } = await mount()
    showPane = show
    panel = await import('../../page/shell.tsx')
    act(() => { panel.setPanel('voice') })
    return { live }
  }

  /** Start a session and open its stream. */
  async function begin(live: Live): Promise<FakeEventSource> {
    await settle(() => { void live.startLiveVoice() })
    const stream = FakeEventSource.last
    if (stream === undefined) throw new Error('no stream was opened')
    await settle(() => { stream.emit('open') })
    return stream
  }

  async function logging(): Promise<{ live: Live; stream: FakeEventSource }> {
    const { live } = await mountOpen()
    return { live, stream: await begin(live) }
  }

  const pane = (): HTMLElement | null => screen.queryByRole('region', { name: 'Claude Code work log' })
  /** The text of every entry on show, in order. */
  const rows = (): string[] => [...document.querySelectorAll('[data-kind]')].map(row => row.textContent ?? '')
  const press = (name: string): Promise<void> => settle(() => { fireEvent.click(screen.getByRole('button', { name })) })

  it('opens with the session and says it is waiting for the first task', async () => {
    const { live } = await mountOpen()
    expect(pane()).toBeNull()
    await begin(live)
    expect(pane()?.textContent).toContain('Waiting for the first task')
    expect(pane()?.textContent).toContain('Ready')
  })

  it('shows each kind of entry as it arrives, as text and never as markup', async () => {
    const { stream } = await logging()
    await settle(() => {
      stream.emit('worker-log', { id: 1, kind: 'task', text: 'Fix the build' })
      stream.emit('worker-log', { id: 2, kind: 'text', text: 'Looking <img src=x onerror=alert(1)>' })
      stream.emit('worker-log', { id: 3, kind: 'tool', text: 'Run the tests', detail: 'pnpm test' })
      stream.emit('worker-log', { id: 4, kind: 'output', text: '2 failed\n1 passed' })
      stream.emit('worker-log', { id: 5, kind: 'error', text: 'no such file' })
      stream.emit('worker-log', { id: 6, kind: 'done', text: 'Finished' })
    })
    expect(rows()).toEqual([
      'TaskFix the build', 'Looking <img src=x onerror=alert(1)>', 'Run the testspnpm test', '2 failed\n1 passed', 'no such file', 'Finished',
    ])
    expect(pane()?.querySelector('img')).toBeNull()
    expect(pane()?.textContent).not.toContain('Waiting')
  })

  it('goes on past a frame it cannot read', async () => {
    const { stream } = await logging()
    await settle(() => {
      stream.emit('worker-log', { id: 1, kind: 'thinking', text: 'hm' })
      stream.emit('worker-log', 'nonsense')
      stream.emit('worker-log', { id: 2, kind: 'text', text: 'Hello' })
    })
    expect(rows()).toEqual(['Hello'])
    expect(rig.mic.stops).toBe(0)
  })

  it('takes the entries a reconnect repeats only once', async () => {
    const { stream } = await logging()
    const entries = ['one', 'two', 'three'].map((text, at) => ({ id: at + 1, kind: 'text', text }))
    await settle(() => { for (const entry of entries.slice(0, 2)) stream.emit('worker-log', entry) })
    await settle(() => {
      stream.emit('error')
      stream.emit('open')
      for (const entry of entries) stream.emit('worker-log', entry)
    })
    expect(rows()).toEqual(['one', 'two', 'three'])
  })

  it('says how many entries it never got', async () => {
    const { stream } = await logging()
    await settle(() => {
      stream.emit('worker-log', { id: 1, kind: 'text', text: 'one' })
      stream.emit('worker-log', { id: 2, kind: 'text', text: 'two' })
      stream.emit('worker-log', { id: 5, kind: 'text', text: 'five' })
    })
    expect([...document.querySelectorAll('.cc-work-gap')].map(gap => gap.textContent)).toEqual(['2 entries not shown'])
  })

  it('goes on while its tab is off, and loses nothing', async () => {
    const { stream } = await logging()
    await settle(() => { stream.emit('worker-log', { id: 1, kind: 'text', text: 'one' }) })
    showPane(false)
    expect(pane()).toBeNull()
    await settle(() => { stream.emit('worker-log', { id: 2, kind: 'text', text: 'two' }) })
    expect(pane()).toBeNull()
    showPane(true)
    expect(rows()).toEqual(['one', 'two'])
  })

  it('stays readable after voice ends, marked as ended, until it is closed', async () => {
    const { live, stream } = await logging()
    await settle(() => { stream.emit('worker-log', { id: 1, kind: 'text', text: 'one' }) })
    await settle(() => { void live.stopLiveVoice() })
    expect(rows()).toEqual(['one'])
    expect(pane()?.textContent).toContain('voice ended')
    await press('Close the work log')
    expect(pane()).toBeNull()
  })

  it('is replaced by the next session’s, whose ids start over', async () => {
    const { live, stream } = await logging()
    await settle(() => { for (const id of [1, 2, 3]) stream.emit('worker-log', { id, kind: 'text', text: `old ${id}` }) })
    await settle(() => { void live.stopLiveVoice() })
    await press('Close the work log')
    const next = await begin(live)
    expect(pane()?.textContent).toContain('Waiting for the first task')
    await settle(() => { next.emit('worker-log', { id: 1, kind: 'text', text: 'new 1' }) })
    expect(rows()).toEqual(['new 1'])
  })

  it('leaves the last log alone when a session cannot start', async () => {
    const { live, stream } = await logging()
    await settle(() => { stream.emit('worker-log', { id: 1, kind: 'text', text: 'one' }) })
    await settle(() => { void live.stopLiveVoice() })
    rig.mic.deny = true
    await settle(() => { void live.startLiveVoice() })
    expect(rows()).toEqual(['one'])
  })

  it('draws what Claude wrote as markdown, and what a tool printed as it is', async () => {
    const { stream } = await logging()
    await settle(() => {
      stream.emit('worker-log', { id: 1, kind: 'text', text: '**Done.** See `a.ts`:\n\n- one\n- two' })
      stream.emit('worker-log', { id: 2, kind: 'output', text: '**not bold**' })
      stream.emit('worker-log', { id: 3, kind: 'text', text: '[x](javascript:alert(1)) <script>alert(1)</script>' })
    })
    expect(pane()?.querySelector('strong')?.textContent).toBe('Done.')
    expect(pane()?.querySelectorAll('li')).toHaveLength(2)
    expect(rows()[1]).toBe('**not bold**')
    expect(pane()?.querySelector('script, a')).toBeNull()
  })

  it('tells an answer that was typed from a task', async () => {
    const { stream } = await logging()
    await settle(() => {
      stream.emit('worker-log', { id: 1, kind: 'task', text: 'Fix it' })
      stream.emit('worker-log', { id: 2, kind: 'task', text: 'Blue', detail: 'Red or blue?' })
    })
    expect(rows()).toEqual(['TaskFix it', 'AnswerRed or blue?Blue'])
  })

  describe('and its message box', () => {
    const box = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Message Claude Code' })
    const write = (text: string): void => { fireEvent.change(box(), { target: { value: text } }) }
    const key = (init: Parameters<typeof fireEvent.keyDown>[1]): Promise<void> => settle(() => { fireEvent.keyDown(box(), init) })

    it('sends on Enter, without cutting off the voice, and empties', async () => {
      await logging()
      write('  fix the build  ')
      await key({ key: 'Enter' })
      expect(bodies('worker/send')).toEqual([{ session: 's1', text: 'fix the build' }])
      expect(box().value).toBe('')
      expect([bodies('say'), bodies('interrupt')]).toEqual([[], []])
      expect(screen.getByRole('status').textContent).toBe('Listening')
    })

    it('sends from its button, which keeps the caret in the box', async () => {
      await logging()
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true)
      write('go')
      await press('Send')
      expect(bodies('worker/send')).toHaveLength(1)
      expect(document.activeElement).toBe(box())
    })

    it('leaves Shift+Enter, a composing input method, a held key and a blank message alone', async () => {
      await logging()
      write('one')
      expect(fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })).toBe(true)
      await key({ key: 'Enter', isComposing: true })
      await key({ key: 'Enter', keyCode: 229 })
      await key({ key: 'Enter', repeat: true })
      expect(box().value).toBe('one')
      write(' \n ')
      await key({ key: 'Enter' })
      expect(bodies('worker/send')).toEqual([])
    })

    it('keeps the text and gives the reason when a message is refused, and ends nothing', async () => {
      await logging()
      refuse['/voice-agent/worker/send'] = { status: 404, error: 'voice-agent: no such session' }
      write('fix it')
      await key({ key: 'Enter' })
      expect(box().value).toBe('fix it')
      expect(screen.getByRole('alert').textContent).toBe('Not sent: voice-agent: no such session')
      expect(rig.mic.stops).toBe(0)
      refuse = {}
      await key({ key: 'Enter' })
      expect(box().value).toBe('')
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('says a restart is needed on an older server, and goes on without it', async () => {
      await logging()
      refuse['/voice-agent/worker/send'] = 'absent'
      write('fix it')
      await key({ key: 'Enter' })
      expect(screen.getByRole('alert').textContent).toContain('Restart the app')
      expect(box().value).toBe('fix it')
      expect(rig.mic.stops).toBe(0)
    })

    it('sends one message at a time and keeps what is typed meanwhile', async () => {
      await logging()
      write('first')
      fireEvent.keyDown(box(), { key: 'Enter' })
      write('first, second')
      fireEvent.keyDown(box(), { key: 'Enter' })
      await settle()
      expect(bodies('worker/send').map(body => body.text)).toEqual(['first'])
      expect(box().value).toBe(', second')
    })

    it('is off once voice has ended, says so, and keeps its text for the next session', async () => {
      const { live, stream } = await logging()
      await settle(() => { stream.emit('worker-log', { id: 1, kind: 'text', text: 'one' }) })
      write('half a thou')
      await settle(() => { void live.stopLiveVoice() })
      expect(box().disabled).toBe(true)
      expect(box().value).toBe('half a thou')
      expect(pane()?.textContent).toContain('Voice has ended. Start a voice session to type')
      await begin(live)
      expect(box().disabled).toBe(false)
      expect(box().value).toBe('half a thou')
    })

    it('keeps its text while the pane is hidden', async () => {
      await logging()
      write('half a thou')
      showPane(false)
      showPane(true)
      expect(box().value).toBe('half a thou')
    })

    it('says what a message does to a pending question or permission', async () => {
      const { stream } = await logging()
      await settle(() => { stream.emit('ask', { askId: 'p', kind: 'permission', title: 'Bash', detail: 'rm x', options: [] }) })
      expect(pane()?.textContent).toContain('A message goes in as a task and does not decide it')
      await settle(() => {
        stream.emit('ask', { askId: 'q1', kind: 'question', title: 'Colour', detail: 'Red or blue?', options: [] })
        stream.emit('ask', { askId: 'q2', kind: 'question', title: 'Size', detail: 'How big?', options: [] })
      })
      expect(pane()?.textContent).toContain('Your message answers: Red or blue?')
      expect(pane()?.textContent).toContain('The permission waits for Allow or Deny')
      expect(pane()?.textContent).not.toContain('How big?')
      expect(screen.getAllByText('Answer by voice')).toHaveLength(2)
      write('yes')
      await key({ key: 'Enter' })
      expect([bodies('worker/send').length, bodies('answer')]).toEqual([1, []])
    })

    it('has a stop button for as long as Claude Code works', async () => {
      const { stream } = await logging()
      const stop = (): HTMLElement | null => screen.queryByRole('button', { name: 'Stop work' })
      expect(stop()).toBeNull()
      await settle(() => { stream.emit('worker', { state: 'working', task: 'tests' }) })
      await press('Stop work')
      expect(bodies('worker/stop')).toEqual([{ session: 's1' }])
      await settle(() => { stream.emit('worker', { state: 'idle', task: 'tests' }) })
      expect(stop()).toBeNull()
    })

    it('keeps its keys from the page’s shortcuts, and its text on Escape', async () => {
      await logging()
      write('half a thou')
      const heard = vi.fn()
      window.addEventListener('keydown', heard)
      for (const name of ['Escape', 'a', 'Enter', 'Tab', 'ArrowUp']) fireEvent.keyDown(box(), { key: name, shiftKey: name === 'Enter' })
      window.removeEventListener('keydown', heard)
      expect(heard).not.toHaveBeenCalled()
      expect(box().value).toBe('half a thou')
    })
  })

  it('names an older server, whose worker works without logging, rather than wait forever', async () => {
    const { stream } = await logging()
    await settle(() => { stream.emit('worker', { state: 'working', task: 'Fix the build' }) })
    expect(pane()?.textContent).toContain('sends no work log')
    expect(document.body.textContent).toContain('Fix the build')
    expect(rig.mic.stops).toBe(0)
  })

  describe('and the agents', () => {
    const callers = { id: 'a', description: 'Look for the callers', type: 'Explore', model: 'claude-haiku-5-5' }
    const build = { id: 'b', description: 'Fix the build', type: 'general-purpose' }
    const task = (text: string) => ({ id: 1, kind: 'task', text })

    const list = (): HTMLElement | null => screen.queryByRole('navigation', { name: 'Claude Code and its agents' })
    /** What the list says of each, in order. */
    const listed = (): string[] => [...list()?.querySelectorAll('li') ?? []].map((row) => {
      const parts = [...row.querySelectorAll('span')].map(part => part.textContent).filter(part => part !== '')
      return parts.length === 0 ? row.textContent ?? '' : parts.join(' | ')
    })
    /** The name of the log on show, which is also the one the list marks. */
    const onShow = (): string => {
      const marked = list()?.querySelectorAll('[aria-current="true"]') ?? []
      expect(marked).toHaveLength(1)
      const label = screen.getByRole('log').getAttribute('aria-label') ?? ''
      expect(label).toBe(marked[0]?.textContent === 'Main' ? 'Work log' : `Work log of the agent: ${marked[0]?.getAttribute('title') ?? ''}`)
      return label.replace('Work log of the agent: ', '')
    }
    const choose = (name: RegExp): Promise<void> => settle(() => {
      const button = [...list()?.querySelectorAll('button') ?? []].find(one => name.test(one.textContent ?? ''))
      if (button === undefined) throw new Error(`no ${String(name)} in the list`)
      fireEvent.click(button)
    })
    /** Let time pass on the fake clock, and React with it. */
    const pass = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

    /** A session whose worker has logged a line and runs two agents, each with a log on the host. */
    async function helped(): Promise<{ live: Live; stream: FakeEventSource }> {
      const session = await logging()
      agentLogs = {
        a: { state: 'running', entries: [task('Find who calls parse()'), { id: 2, kind: 'tool', text: 'Grep', detail: 'parse\\(' }] },
        b: { state: 'running', entries: [task('Make it compile')] },
      }
      await settle(() => {
        session.stream.emit('worker-log', { id: 1, kind: 'text', text: 'Starting two agents' })
        session.stream.emit('worker', { state: 'working', task: 'x', helpers: [callers, build] })
      })
      return session
    }

    it('lists none until there is one, then the worker, the running ones and those that are over, in words', async () => {
      const { stream } = await logging()
      await settle(() => { stream.emit('worker', { state: 'working', task: 'x' }) })
      expect(list()).toBeNull()
      await settle(() => {
        stream.emit('worker', {
          state: 'working', task: 'x', helpers: [callers, build], moreHelpers: 2, moreEndedHelpers: 1,
          endedHelpers: [
            { id: 'c', description: 'Third', state: 'failed' }, { id: 'd', description: 'Second', state: 'stopped' },
            { id: 'e', description: 'First', type: 'Plan', state: 'done' },
          ],
        })
      })
      expect(listed()).toEqual([
        'Main', 'Running | Look for the callers | Explore · Haiku 5.5', 'Running | Fix the build | general-purpose',
        'Failed | Third', 'Stopped | Second', 'Done | First | Plan', 'and 2 more running', '1 earlier one not kept',
      ])
      expect(onShow()).toBe('Work log')
      expect(agentReads).toEqual([])
    })

    it('has each one’s own time, which counts while it runs and is fixed once it is over', async () => {
      const { live, stream } = await logging()
      await settle(() => { stream.emit('worker-log', { id: 1, kind: 'text', text: 'one' }) })
      const T0 = Date.UTC(2026, 11, 22, 17)
      vi.useFakeTimers({ now: T0 })
      await act(async () => {
        stream.emit('worker', {
          state: 'working', task: 'x', now: T0,
          helpers: [{ ...callers, startedAt: T0 - 84_000 }, { ...build, startedAt: T0 - 3_000 }],
          endedHelpers: [
            { id: 'c', description: 'Third', state: 'stopped', startedAt: T0 - 3_725_000, endedAt: T0 - 5_000 }, { id: 'd', description: 'Old', state: 'done' },
          ],
        })
        await vi.advanceTimersByTimeAsync(0)
      })
      const times = (): (string | undefined)[] => [...list()?.querySelectorAll('li') ?? []].slice(1)
        .map(row => row.querySelector('.cc-live-elapsed')?.textContent ?? undefined)
      expect(times()).toEqual(['1m 24s', '3s', '1h 2m', undefined])
      await pass(2_000)
      expect(times()).toEqual(['1m 26s', '5s', '1h 2m', undefined])
      expect(agentReads).toEqual([])
      // The process goes with the session, and every time stands still with it.
      await act(async () => { void live.stopLiveVoice(); await vi.advanceTimersByTimeAsync(0) })
      await pass(9_000)
      expect(times()).toEqual(['1m 26s', '5s', '1h 2m', undefined])
    })

    it('shows what the chosen one did in place of the worker’s log, and goes back', async () => {
      await helped()
      expect(rows()).toEqual(['Starting two agents'])
      await choose(/callers/)
      expect(onShow()).toBe('Look for the callers')
      expect(rows()).toEqual(['TaskFind who calls parse()', 'Grepparse\\('])
      await choose(/build/)
      expect(onShow()).toBe('Fix the build')
      expect(rows()).toEqual(['TaskMake it compile'])
      expect(pane()?.textContent).toContain('No steps from this agent yet.')
      await choose(/Main/)
      expect(rows()).toEqual(['Starting two agents'])
    })

    it('draws an agent’s text like the worker’s: markdown for what it wrote, never markup', async () => {
      await helped()
      agentLogs.a = {
        state: 'running',
        entries: [
          { id: 4, kind: 'text', text: '**Found** <img src=x onerror=alert(1)>' },
          { id: 5, kind: 'output', text: '<b>raw</b>' },
          { id: 8, kind: 'error', text: 'no' },
        ],
      }
      await choose(/callers/)
      expect(pane()?.querySelector('strong')?.textContent).toBe('Found')
      expect(pane()?.querySelector('img, .cc-work-text b')).toBeNull()
      expect([...document.querySelectorAll('.cc-work-gap')].map(gap => gap.textContent)).toEqual(['3 entries not shown', '2 entries not shown'])
    })

    it('opens each log at its end', async () => {
      await helped()
      const heights = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
      await choose(/callers/)
      const first = screen.getByRole('log')
      expect(first.scrollTop).toBe(900)
      first.scrollTop = 100
      fireEvent.scroll(first)
      expect(screen.getByRole('button', { name: /Newest/ })).toBeTruthy()
      await choose(/build/)
      expect(screen.getByRole('log').scrollTop).toBe(900)
      expect(screen.queryByRole('button', { name: /Newest/ })).toBeNull()
      heights.mockRestore()
    })

    it('asks for what is new about once a second while the agent runs, and once more when it ends', async () => {
      const { stream } = await helped()
      vi.useFakeTimers()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2 agents' })); await vi.advanceTimersByTimeAsync(0) })
      expect(agentReads).toEqual(['b>0'])
      await pass(900)
      expect(agentReads).toHaveLength(1)
      agentLogs.b?.entries.push({ id: 2, kind: 'text', text: 'Compiling' })
      await pass(200)
      expect(agentReads).toEqual(['b>0', 'b>1'])
      expect(rows()).toEqual(['TaskMake it compile', 'Compiling'])

      agentLogs.b = { state: 'done', entries: [...agentLogs.b?.entries ?? [], { id: 3, kind: 'done', text: 'Finished' }] }
      await act(async () => {
        stream.emit('worker', { state: 'working', task: 'x', helpers: [callers], endedHelpers: [{ ...build, state: 'done' }] })
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(rows()).toEqual(['TaskMake it compile', 'Compiling', 'Finished'])
      expect(agentReads).toEqual(['b>0', 'b>1', 'b>2'])
      await pass(5_000)
      expect(agentReads).toHaveLength(3)
    })

    it('never has two requests under way, and gives one up when its view goes', async () => {
      await helped()
      agentFault = 'silent'
      vi.useFakeTimers()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2 agents' })); await vi.advanceTimersByTimeAsync(5_000) })
      expect(agentReads).toEqual(['b>0'])
      expect(pane()?.textContent).toContain('Reading what this agent did')
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Main' })); await vi.advanceTimersByTimeAsync(5_000) })
      expect(agentReads).toEqual(['b>0', 'b given up'])
      expect(onShow()).toBe('Work log')
    })

    it('stops asking while the pane or the page is hidden, and when voice ends', async () => {
      const { live } = await helped()
      vi.useFakeTimers()
      /** How many requests three seconds bring, after a change. */
      const asked = async (change: () => void): Promise<number> => {
        await act(async () => { change(); await vi.advanceTimersByTimeAsync(0) })
        const before = agentReads.length
        await pass(3_100)
        return agentReads.length - before
      }
      const click = (name: string) => (): void => { fireEvent.click(screen.getByRole('button', { name })) }
      expect(await asked(click('2 agents'))).toBe(3)
      expect(await asked(() => { showPane(false) })).toBe(0)
      expect(await asked(() => { showPane(true) })).toBe(3)
      expect(onShow()).toBe('Fix the build')
      expect(await asked(() => { panel.setPanel('none') })).toBe(0)
      expect(await asked(() => { panel.setPanel('voice') })).toBe(3)
      expect(await asked(() => { void live.stopLiveVoice() })).toBe(0)
    })

    it('says why a request failed, keeps what it has, and recovers', async () => {
      await helped()
      vi.useFakeTimers()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2 agents' })); await vi.advanceTimersByTimeAsync(0) })
      agentFault = 'broken'
      await pass(1_000)
      expect(pane()?.textContent).toContain('The app’s server does not answer')
      expect(rows()).toEqual(['TaskMake it compile'])
      agentFault = ''
      await pass(1_000)
      expect(pane()?.textContent).not.toContain('does not answer')
      expect(rig.mic.stops).toBe(0)
    })

    it('says a restart is needed on an older server, asks it once, and goes on without it', async () => {
      const { stream } = await helped()
      agentFault = 'absent'
      vi.useFakeTimers()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2 agents' })); await vi.advanceTimersByTimeAsync(5_000) })
      expect(pane()?.textContent).toContain('Restart the app to follow them here')
      expect(agentReads).toEqual(['b>0'])
      // It names no agent that is over, so the one on show is what is left of them.
      await act(async () => { stream.emit('worker', { state: 'idle', task: 'x' }); await vi.advanceTimersByTimeAsync(0) })
      expect(listed()).toEqual(['Main', 'Done | Fix the build | general-purpose'])
      expect(rig.mic.stops).toBe(0)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Main' })); await vi.advanceTimersByTimeAsync(0) })
      expect(rows()).toEqual(['Starting two agents'])
    })

    it('says so when the server has dropped the log, or never got a step to put in it', async () => {
      const { stream } = await helped()
      agentLogs = { b: { state: 'done', entries: [task('Make it compile'), { id: 2, kind: 'done', text: 'Finished' }] } }
      await settle(() => {
        stream.emit('worker', { state: 'idle', task: 'x', endedHelpers: [{ ...build, state: 'done' }, { ...callers, state: 'done' }] })
      })
      await choose(/callers/)
      expect(pane()?.textContent).toContain('no longer keeps what this agent did')
      await choose(/build/)
      expect(pane()?.textContent).toContain('Claude Code passed on no steps from this agent.')
    })

    it('keeps the message box on the main Claude Code, and says so', async () => {
      await helped()
      expect(pane()?.textContent).not.toContain('goes to the main Claude Code')
      await choose(/callers/)
      expect(pane()?.textContent).toContain('A message goes to the main Claude Code, not this agent.')
      const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Claude Code' })
      expect(box.placeholder).toContain('the main Claude Code')
      fireEvent.change(box, { target: { value: 'hurry up' } })
      await settle(() => { fireEvent.keyDown(box, { key: 'Enter' }) })
      expect(bodies('worker/send')).toEqual([{ session: 's1', text: 'hurry up' }])
    })

    it('keeps what was read once voice has ended, and does not say of agents that go on that they stopped', async () => {
      const { live } = await helped()
      await choose(/callers/)
      await settle(() => { void live.stopLiveVoice() })
      expect(listed()).toEqual([
        'Main', 'Was running | Look for the callers | Explore · Haiku 5.5', 'Was running | Fix the build | general-purpose',
      ])
      expect(rows()).toEqual(['TaskFind who calls parse()', 'Grepparse\\('])
      await choose(/build/)
      expect(pane()?.textContent).toContain('Voice ended before this agent’s steps were read.')
      await choose(/Main/)
      expect(rows()).toEqual(['Starting two agents'])
      await begin(live)
      expect(list()).toBeNull()
    })

    it('opens from the badge: the newest running agent, or the last one that ended', async () => {
      const { stream } = await helped()
      await press('2 agents')
      expect(onShow()).toBe('Fix the build')
      await choose(/Main/)
      expect(onShow()).toBe('Work log')
      await settle(() => {
        stream.emit('worker', { state: 'idle', task: 'x', endedHelpers: [{ ...callers, state: 'done' }, { ...build, state: 'done' }] })
      })
      await press('2 agents done')
      expect(onShow()).toBe('Look for the callers')
    })
  })

  it('follows the newest entry only while the reader is at the end', async () => {
    const { stream } = await logging()
    const list = screen.getByRole('log')
    let height = 1_000
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => height })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 })
    const arrive = (id: number): Promise<void> => settle(() => {
      height += 100
      stream.emit('worker-log', { id, kind: 'text', text: `entry ${id}` })
    })
    const scrollTo = (top: number): void => {
      list.scrollTop = top
      fireEvent.scroll(list)
    }
    await arrive(1)
    expect(list.scrollTop).toBe(1_100)
    expect(screen.queryByRole('button', { name: /Newest/ })).toBeNull()

    scrollTo(300)
    await arrive(2)
    expect(list.scrollTop).toBe(300)
    fireEvent.click(screen.getByRole('button', { name: /Newest/ }))
    expect(list.scrollTop).toBe(1_200)

    scrollTo(1_000)
    expect(screen.queryByRole('button', { name: /Newest/ })).toBeNull()
    await arrive(3)
    expect(list.scrollTop).toBe(1_300)

    // The list beside it appears, and the same text takes more lines, before the scroll event of that arrives.
    height += 400
    fireEvent.scroll(list)
    expect(list.scrollTop).toBe(1_700)
    expect(screen.queryByRole('button', { name: /Newest/ })).toBeNull()
  })
})

describe('ending', () => {
  /**
   * What must be true after every ending.
   * @param stream - the session's stream.
   * @param onHost - whether it ends on the host as well.
   */
  function released(stream: FakeEventSource, onHost = false): void {
    expect(rig.mic.stops).toBe(1)
    expect(rig.recognizer.stopped).toBe(1)
    expect(stream.closed).toBe(true)
    expect(bodies('stop')).toEqual(onHost ? [{ session: 's1' }] : [])
  }

  it('gives everything back when the user ends it, which leaves the work alone and says so', async () => {
    const { stream } = await running()
    const button = screen.getByRole('button', { name: 'End voice' })
    expect(button.title).toBe('End the talk. Claude Code goes on with its work, and starting voice takes it up again')
    await settle(() => { fireEvent.click(button) })
    released(stream)
    expect(screen.queryByRole('region', { name: 'Voice session' })).toBeNull()
  })

  it('gives everything back on a fatal error, and says why until dismissed', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('error', { message: 'Claude needs a login.', fatal: true }) })
    released(stream)
    expect(screen.getByRole('alert').textContent).toContain('Voice session ended: Claude needs a login.')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('stays on when the microphone is unplugged, says so, and still ends by its button', async () => {
    const devices = Object.assign(new EventTarget(), { enumerateDevices: () => Promise.resolve([]) })
    Object.defineProperty(window.navigator, 'mediaDevices', { configurable: true, value: devices })
    const { stream } = await running()
    await settle(() => { rig.onEnded() })
    expect(stream.closed).toBe(false)
    expect(screen.getAllByRole('status').map(one => one.textContent)).toEqual([
      'No microphone', 'No microphone is connected. You can type, and voice listens again when you connect it.',
    ])
    await settle(() => { fireEvent.click(screen.getByRole('button', { name: 'End voice' })) })
    released(stream)
  })

  it('gives everything back when the page goes away', async () => {
    const { stream } = await running()
    await settle(() => { window.dispatchEvent(new Event('pagehide')) })
    released(stream)
  })

  it('goes on through an ordinary error', async () => {
    const { stream } = await running()
    await settle(() => { stream.emit('error', { message: 'Say that again.', fatal: false }) })
    expect(document.body.textContent).toContain('Say that again.')
    expect(rig.mic.stops).toBe(0)
  })
})

describe('a session that cannot start', () => {
  it('names a refused microphone and lets the host session go', async () => {
    rig.mic.deny = true
    const { live } = await mount()
    await settle(() => { void live.startLiveVoice() })
    expect(screen.getByRole('alert').textContent).toContain('Microphone access denied')
    expect(bodies('stop')).toEqual([{ session: 's1' }])
  })

  it('says in the server’s own words why it refuses, and gives the microphone back', async () => {
    const error = 'Voice does not know yet which folder it may work in: the setting is empty.'
    refuse['/voice-agent/start'] = { status: 503, error }
    const { live } = await mount()
    await settle(() => { void live.startLiveVoice() })
    expect(live.getLiveVoice()).toMatchObject({ phase: 'off', problem: error })
    expect(screen.getByRole('alert').textContent).toContain(`Voice session ended: ${error}`)
    expect(rig.mic.stops).toBe(rig.mic.opens.length)
    // Nothing was started there, so there is nothing to end.
    expect(bodies('stop')).toEqual([])
    // The next press asks anew, and what was wrong is no longer said once it works.
    refuse = {}
    await settle(() => { void live.startLiveVoice() })
    expect(live.getLiveVoice().phase).toBe('on')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('names a browser without a recognizer, and opens no microphone for it', async () => {
    rig.recognizer.supported = false
    const { live } = await mount()
    await settle(() => { void live.startLiveVoice() })
    expect(screen.getByRole('alert').textContent).toContain('Speech recognition needs Chrome or Edge')
    expect(rig.mic.opens).toEqual([])
  })

  it('closes a microphone that is still opening when it is ended first', async () => {
    const opened = Promise.withResolvers<undefined>()
    rig.mic.held = opened.promise
    const { live } = await mount()
    await settle(() => { void live.startLiveVoice() })
    await settle(() => { void live.stopLiveVoice() })
    expect([rig.mic.opens.length, rig.mic.stops]).toEqual([1, 0])
    await settle(() => { opened.resolve(undefined) })
    expect(rig.mic.stops).toBe(1)
  })

  it('opens nothing when it is ended at once', async () => {
    const { live } = await mount()
    await settle(() => {
      void live.startLiveVoice()
      void live.stopLiveVoice()
    })
    expect(rig.mic.opens).toEqual([])
    expect([bodies('start'), bodies('stop')]).toEqual([[], []])
    expect(FakeEventSource.last).toBeUndefined()
    expect(document.body.textContent).toBe('')
  })
})

describe('one utterance through the page', () => {
  it('sends what the recognizer read once the voice has stopped', async () => {
    const { live } = await running()
    const frame = new Float32Array(512)
    rig.events = [{ kind: 'start', speechMs: 320 }, { kind: 'speech', speechMs: 352 }]
    await settle(() => { rig.onFrame(frame); rig.onFrame(frame) })
    await settle(() => { rig.recognizer.hear('run the tests') })
    expect(live.getLiveVoice().view).toMatchObject({ state: 'hearing', transcript: 'run the tests' })
    // Long enough ago that the pause window is already over.
    rig.events = [{ kind: 'end', speechMs: 352, silenceMs: 2_000 }]
    await settle(() => { rig.onFrame(frame) })
    await settle()
    expect(bodies('say')).toEqual([{ session: 's1', text: 'run the tests' }])
  })
})
