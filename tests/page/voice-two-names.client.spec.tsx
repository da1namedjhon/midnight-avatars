// @vitest-environment jsdom
// Who is speaking while two avatars talk, or three: their names over the face, the name before the caption and over each passage of the
// conversation, in the column and in full screen, with the faces shown and hidden. And that Chat only is said to hold for all.
// The session is played; the voice column, the face's box and the view are real. How it looks takes a browser.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeFaceFull, openFaceFull } from '../../page/voice-face-full.ts'
import { parseFaceStatus } from '../../page/voice-face-host.ts'
import { noteAvatars } from '../../page/voice-face-pair.ts'
import { openFace, pageFace } from '../../page/voice-face.ts'
import type { LiveLine } from '../../page/voice-live-session.ts'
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

const NOVA = { id: 'nova', kind: 'image', width: 768, height: 768, frames: 1, name: 'Nova', colour: '#ff8f45' }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', colour: '#b5e0ff' }
const IDA = { ...NOVA, id: 'ida', name: 'Ida', colour: '#ffe08a' }
const [ORANGE, BLUE, YELLOW] = ['rgb(255, 143, 69)', 'rgb(181, 224, 255)', 'rgb(255, 224, 138)']

/** Change the session's view. */
function live(view: Partial<LiveVoice['view']>): void {
  act(() => {
    const now = voice.state as LiveVoice
    voice.state = { ...now, view: { ...now.view, ...view } }
    for (const listener of [...voice.listeners]) listener()
  })
}
/** The server says who talks. */
function use({ on = true, first = 'nova', second = 'eve', third, shown = false, faces = [NOVA, EVE, IDA] }: { on?: boolean; first?: string; second?: string; third?: string; shown?: boolean; faces?: object[] } = {}): void {
  act(() => {
    const status = parseFaceStatus({ shown, state: 'ready', selected: first, faces, double: { on, second, voice: '', possible: true }, triple: { on: third !== undefined, third: third ?? '', voice: '', possible: true } })
    noteAvatars(status)
    pageFace.adopt(status)
  })
}
const says = (talking: string, caption: string): void => { live({ state: 'speaking', talking, caption }) }
const lines = (...said: Omit<LiveLine, 'id'>[]): void => { live({ lines: said.map((line, id) => ({ ...line, id })) }) }
const dock = (): void => { render(<VoiceDock />) }
const full = (): HTMLElement => screen.getByRole('dialog')

/** The names over the face, and which of them is lit. */
const names = (): string[] => [...document.querySelectorAll('[data-face-name] > div, [data-face-name][class*="row"]')]
  .map(one => `${one.textContent ?? ''}${one.hasAttribute('data-quiet') ? '' : ' *'}`)
/** Who is over the passages of the conversation, in what colour, and what they said. */
const passages = (): (string | null | undefined)[][] => within(screen.getByRole('list', { name: 'Recent conversation' })).getAllByRole('listitem')
  .map((one) => {
    const name = one.firstElementChild as HTMLElement | null
    return [name?.textContent, name?.style.color, one.textContent?.slice(name?.textContent?.length)]
  })

let close: () => void
beforeEach(() => {
  voice.state = voice.on
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)))
  act(() => { close = openFace() })
})
afterEach(() => {
  act(() => { closeFaceFull() })
  cleanup()
  act(() => { close() })
  vi.unstubAllGlobals()
})

describe('the names over the face', () => {
  it('are both, the first at the left, and the one who is talking is lit', () => {
    use()
    dock()
    expect(names()).toEqual(['Nova', 'Eve'])
    says('nova', 'The lake is quiet.')
    expect(names()).toEqual(['Nova *', 'Eve'])
    says('eve', 'It is not.')
    expect(names()).toEqual(['Nova', 'Eve *'])
    live({ state: 'listening', talking: undefined, caption: '' })
    expect(names()).toEqual(['Nova', 'Eve'])
  })

  it('are announced to nobody, who would hear them over the voices', () => {
    use()
    dock()
    expect(screen.queryAllByRole('status').some(one => one.hasAttribute('data-face-name') || one.closest('[data-face-name]') !== null)).toBe(false)
  })

  it.each([['one is chosen', { on: false }], ['the second place is empty', { second: '' }]])('are the one name as before while %s', (_name, how) => {
    use(how)
    dock()
    const row = screen.getAllByRole('status').find(one => one.hasAttribute('data-face-name'))
    expect(row?.textContent).toBe('Nova')
  })
})

describe('the conversation', () => {
  it('has a passage for each of them, under the name and in the colour of who said it', () => {
    use()
    dock()
    lines(
      { who: 'voice', text: 'One.', avatar: 'nova' }, { who: 'voice', text: 'Two.', avatar: 'nova' }, { who: 'voice', text: 'Three.', avatar: 'eve' },
      { who: 'you', text: 'Hi.' }, { who: 'voice', text: 'Four.', avatar: 'eve' },
    )
    expect(passages()).toEqual([['Nova', ORANGE, 'One. Two.'], ['Eve', BLUE, 'Three.'], ['You', '', 'Hi.'], ['Eve', BLUE, 'Four.']])
  })

  it('keeps who said what when others talk by now, or one alone', () => {
    use()
    dock()
    lines({ who: 'voice', text: 'One.', avatar: 'nova' }, { who: 'voice', text: 'Two.', avatar: 'eve' }, { who: 'voice', text: 'Three.', avatar: 'ida' })
    const was = [['Nova', ORANGE, 'One.'], ['Eve', BLUE, 'Two.'], ['Ida', YELLOW, 'Three.']]
    expect(passages()).toEqual(was)
    use({ first: 'ida', second: 'nova' })
    expect(passages()).toEqual(was)
    use({ on: false })
    expect(passages()).toEqual(was)
    // One of them has another name now.
    use({ faces: [NOVA, { ...EVE, name: 'Hela' }, IDA] })
    expect(passages()[1]).toEqual(['Hela', BLUE, 'Two.'])
  })

  it('keeps two apart of whom no names are known', () => {
    use()
    dock()
    lines({ who: 'voice', text: 'One.', avatar: 'x' }, { who: 'voice', text: 'Two.', avatar: 'y' })
    expect(passages()).toHaveLength(2)
  })
})

describe('full screen', () => {
  it('with the faces hidden has the name of who talks, which stays while nobody does, and the name before the words', async () => {
    use()
    dock()
    act(() => { openFaceFull('face') })
    const title = (): string | null | undefined => full().querySelector('[data-face-name]')?.textContent
    expect(title()).toBe('Nova')
    says('eve', 'It is not.')
    expect(title()).toBe('Eve')
    expect(within(full()).getAllByText((_text, one) => one?.tagName === 'P' && one.textContent === 'Eve It is not.')).toHaveLength(1)
    live({ state: 'listening', talking: undefined, caption: '' })
    expect(title()).toBe('Eve')
    says('nova', 'I hear it.')
    expect(title()).toBe('Nova')
  })

  it('has no name before the words of one that talks alone', () => {
    use({ on: false })
    dock()
    act(() => { openFaceFull('face') })
    live({ state: 'speaking', caption: 'It is quiet.' })
    expect(within(full()).getAllByText('It is quiet.')).toHaveLength(1)
  })
})

describe('the faces of two', () => {
  it('are hidden and shown together, by the same button', () => {
    use()
    dock()
    expect(screen.getByRole('button', { name: 'Show faces' })).toBeTruthy()
    use({ on: false })
    expect(screen.getByRole('button', { name: 'Show face' })).toBeTruthy()
    use({ shown: true })
    expect(screen.getByRole('button', { name: 'Hide faces' })).toBeTruthy()
  })
})

describe('Chat only', () => {
  const button = (): HTMLElement => screen.getAllByRole('button', { name: 'Chat only' })[0] as HTMLElement

  it('is one switch that names both, and says for as long as it is on that it holds for both', () => {
    use()
    dock()
    expect(button().title).toBe('Just talk with Nova and Eve: nothing you say reaches Claude Code. Work under way goes on')
    live({ chatOnly: true })
    expect(button().title).toBe('Nothing you say to either of them reaches Claude Code. Press to hand work over again')
    expect(screen.getAllByText('Chat only for both. Claude Code hears nothing')).toHaveLength(1)
    act(() => { openFaceFull('face') })
    expect(within(full()).getAllByText('Chat only for both. Claude Code hears nothing')).toHaveLength(1)
  })

  it('says what it said before while one talks', () => {
    use({ on: false })
    dock()
    expect(button().title).toBe('Just talk: nothing you say reaches Claude Code. Work under way goes on')
    live({ chatOnly: true })
    expect(button().title).toBe('Nothing you say reaches Claude Code. Press to hand work over again')
    expect(screen.getAllByText('Claude Code hears nothing')).toHaveLength(1)
  })
})

describe('the button for other avatars', () => {
  it('says that it changes both', () => {
    use()
    dock()
    expect(screen.getByRole('button', { name: 'Random avatars' }).title).toBe('Switch to two other avatars by chance, with their voices')
    fireEvent.click(screen.getByRole('button', { name: 'Random avatars' }))
    use({ on: false })
    expect(screen.getByRole('button', { name: 'Random avatar' }).title).toBe('Switch to another avatar by chance, with its voice')
  })
})

describe('three', () => {
  it('have their names over the face in the order of their places, and the one who talks is lit', () => {
    use({ third: 'ida' })
    dock()
    expect(names()).toEqual(['Nova', 'Eve', 'Ida'])
    says('ida', 'It depends.')
    expect(names()).toEqual(['Nova', 'Eve', 'Ida *'])
    // Nobody has the third place yet.
    use({ third: '' })
    expect(names()).toEqual(['Nova', 'Eve'])
  })

  it('are all named by Chat only, which holds for all of them', () => {
    use({ third: 'ida' })
    dock()
    const button = (): HTMLElement => screen.getAllByRole('button', { name: 'Chat only' })[0] as HTMLElement
    expect(button().title).toBe('Just talk with Nova, Eve and Ida: nothing you say reaches Claude Code. Work under way goes on')
    live({ chatOnly: true })
    expect(button().title).toBe('Nothing you say to any of them reaches Claude Code. Press to hand work over again')
    expect(screen.getAllByText('Chat only for all three. Claude Code hears nothing')).toHaveLength(1)
  })

  it('have the name of whoever talks above in full screen while the faces are hidden', () => {
    use({ third: 'ida' })
    dock()
    act(() => { openFaceFull('face') })
    says('ida', 'It depends.')
    expect(full().querySelector('[data-face-name]')?.textContent).toBe('Ida')
  })
})
