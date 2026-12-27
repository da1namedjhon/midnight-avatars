// @vitest-environment jsdom
// The page as a whole, on a session that the test plays: what stands there while voice is off, the two tabs while it is on and
// the keys that go through them, how the tab of Claude Code says what that does, and where the settings open from. That voice
// comes with the page, and a page that takes over from another one, are in `voice-live-keep.client.spec.tsx`.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeskTab } from '../../page/voice-desk-tab.ts'
import type { LiveVoice } from '../../page/voice-live.ts'

const voice = vi.hoisted(() => ({ state: {} as object, listeners: new Set<() => void>(), started: 0 }))
vi.mock('../../page/voice-live.ts', async original => ({
  ...await original<object>(),
  getLiveVoice: () => voice.state as LiveVoice,
  subscribeLiveVoice: (listener: () => void) => {
    voice.listeners.add(listener)
    return () => { voice.listeners.delete(listener) }
  },
  keepLiveVoice: () => () => undefined,
  startByItself: () => Promise.resolve(),
  startLiveVoice: () => {
    voice.started += 1
    return Promise.resolve()
  },
}))

const VIEW = { state: 'listening', transcript: '', caption: '', canStop: false, lines: [], worker: null, asks: [], notice: '', muted: false, chatOnly: false }
const OFF = {
  phase: 'off', noBargeIn: '', micLost: false, noWhisper: false, typesOnly: false, soundBlocked: false, problem: '', fate: 'ended', engines: null, view: VIEW,
}

/** Change the session. */
function session(change: object): void {
  act(() => {
    voice.state = { ...voice.state, ...change }
    for (const listener of [...voice.listeners]) listener()
  })
}

/** The two tabs, and which one is chosen. */
const tabs = (): HTMLElement[] => screen.queryAllByRole('tab')
const chosen = (): string | undefined => tabs().find(tab => tab.getAttribute('aria-selected') === 'true')?.id
const onShow = (tab: DeskTab): boolean => document.getElementById(`cc-desk-${tab}`)?.style.display !== 'none'

beforeEach(async () => {
  vi.resetModules()
  voice.state = OFF
  voice.listeners.clear()
  voice.started = 0
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
  const { VoicePage } = await import('../../page/VoicePage.tsx')
  await act(async () => { render(<VoicePage />) })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  localStorage.clear()
})

describe('while voice is off', () => {
  it('has the name of the app, the button that starts voice, the settings and a word on that, and no tabs', () => {
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Midnight Avatars')
    expect(tabs()).toEqual([])
    expect(screen.getByText('Voice is off. The headset button at the top starts it.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Voice settings' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start voice session' }))
    expect(voice.started).toBe(1)
  })

  it('says that one talks to an AI, before a talk and during it', () => {
    expect(screen.getByText('You talk to an AI. It can be wrong.')).toBeTruthy()
    session({ phase: 'on' })
    expect(screen.getByText('You talk to an AI. It can be wrong.')).toBeTruthy()
  })

  it('says why it went off', () => {
    session({ problem: 'Claude needs a login.' })
    expect(screen.getByRole('alert').textContent).toContain('Voice session ended: Claude needs a login.')
  })
})

describe('while voice is on', () => {
  beforeEach(() => { session({ phase: 'on' }) })

  it('has the chat on show, and the button to start and the word about it are gone', () => {
    expect(tabs().map(tab => tab.getAttribute('aria-label'))).toEqual(['Chat, on', 'Claude Code, ready'])
    expect([chosen(), onShow('chat'), onShow('claude')]).toEqual(['cc-desk-tab-chat', true, false])
    expect(screen.queryByRole('button', { name: 'Start voice session' })).toBeNull()
    expect(screen.queryByText(/^Voice is off/)).toBeNull()
  })

  it('goes over to the other view with a press, and with the keys that tabs have', () => {
    const [chat, claude] = tabs()
    if (chat === undefined || claude === undefined) throw new Error('no tabs')
    fireEvent.click(claude)
    expect([chosen(), onShow('claude')]).toEqual([claude.id, true])
    const press = (key: string): (string | undefined)[] => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key })
      return [chosen(), document.activeElement?.id]
    }
    claude.focus()
    expect(press('ArrowRight')).toEqual([chat.id, chat.id])
    expect(press('ArrowLeft')).toEqual([claude.id, claude.id])
    expect(press('Home')).toEqual([chat.id, chat.id])
    expect(press('End')).toEqual([claude.id, claude.id])
    expect(press('a')).toEqual([claude.id, claude.id])
    // Only the chosen one is a stop for the Tab key.
    expect(tabs().map(tab => tab.tabIndex)).toEqual([-1, 0])
  })

  it.each([
    ['idle', 'Claude Code, ready', 'Claude Code'],
    ['working', 'Claude Code, working', 'Claude Codeworking'],
    ['asking', 'Claude Code, waiting for you', 'Claude Codewaiting'],
    ['failed', 'Claude Code, failed', 'Claude Codefailed'],
  ])('says on the tab that Claude Code is %s', (state, name, text) => {
    session({ view: { ...VIEW, worker: { state, task: '', activity: '', helpers: [] } } })
    expect(screen.getByRole('tab', { name }).textContent).toBe(text)
  })

  it('opens the settings from the gear in the chat, and puts them away with it', () => {
    fireEvent.click(screen.getByRole('button', { name: 'Voice settings' }))
    const settings = screen.getByRole('dialog', { name: 'Voice settings' })
    expect(within(settings).getByRole('group', { name: 'Avatar' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /^Claude Code/ }))
    expect(screen.queryByRole('dialog', { name: 'Voice settings' })).toBeNull()
  })
})
