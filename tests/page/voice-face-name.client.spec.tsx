// @vitest-environment jsdom
// What a face is called on the page: the line with the name, the room that a name takes,
// and whose name is over the lines of the conversation, also after another face has come or
// the server is one without names. The session is played; the voice column is real. How it looks
// takes a browser.
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emsOf, speakerOf } from '../../page/voice-face-name.ts'
import { parseFaceStatus } from '../../page/voice-face-host.ts'
import { openFace, pageFace } from '../../page/voice-face.ts'
import type { LiveLine } from '../../page/voice-live-session.ts'
import type { LiveVoice } from '../../page/voice-live.ts'
import { VoiceDock } from '../../page/VoiceDock.tsx'

const voice = vi.hoisted(() => ({ lines: [] as unknown[] }))

vi.mock('../../page/voice-live.ts', async (original) => {
  const state = {
    phase: 'on', noBargeIn: '', micLost: false, noWhisper: false, typesOnly: false, soundBlocked: false, problem: '', fate: 'ended', engines: null,
    view: { state: 'listening', transcript: '', caption: '', canStop: false, lines: voice.lines, worker: null, asks: [], notice: '', muted: false, chatOnly: null },
  }
  return { ...await original<object>(), getLiveVoice: () => state as unknown as LiveVoice, subscribeLiveVoice: () => () => undefined }
})

const NOVA = { id: 'nova', kind: 'image', width: 768, height: 768, frames: 1, name: 'Nova', colour: '#ff8f45' }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', colour: '#b5e0ff' }

let close: () => void
/** The server has one face, which is the one in use. */
const use = (face: Partial<typeof NOVA> & { id: string }, shown = true): void => {
  act(() => { pageFace.adopt(parseFaceStatus({ shown, state: 'ready', selected: face.id, faces: [face] })) })
}
const said = (...lines: Omit<LiveLine, 'id'>[]): void => { voice.lines.splice(0, Infinity, ...lines.map((line, id) => ({ ...line, id }))) }
/** Who is over the passages of the conversation, and in what colour. */
const speakers = (): [string | null | undefined, string | undefined][] => within(screen.getByRole('list', { name: 'Recent conversation' })).getAllByRole('listitem')
  .map(one => one.firstElementChild as HTMLElement | null).map(one => [one?.textContent, one?.style.color])
const row = (): Element | undefined => screen.queryAllByRole('status').find(one => one.hasAttribute('data-face-name'))

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)))
  said({ who: 'voice', text: 'Hello.' }, { who: 'you', text: 'Hi.' })
  act(() => { close = openFace() })
})
afterEach(() => {
  cleanup()
  act(() => { close() })
  vi.unstubAllGlobals()
})
const dock = (): void => { render(<VoiceDock />) }

describe('the name in the column', () => {
  it('is before the face, and stays when that is hidden', () => {
    use(NOVA)
    dock()
    const image = screen.getByRole('img', { name: 'The assistant’s face' })
    expect(row()?.textContent).toBe('Nova')
    expect((row()?.compareDocumentPosition(image) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(row()?.contains(image)).toBe(false)
    use(NOVA, false)
    expect([row()?.textContent, screen.queryByRole('img')]).toEqual(['Nova', null])
  })

  it('changes with the name and with the face, and so does the conversation', () => {
    use(NOVA)
    dock()
    expect(speakers()).toEqual([['Nova', 'rgb(255, 143, 69)'], ['You', '']])
    use({ ...NOVA, name: 'Zo\u00eb' })
    expect([row()?.textContent, speakers()[0]?.[0]]).toEqual(['Zo\u00eb', 'Zo\u00eb'])
    use(EVE)
    expect([row()?.textContent, speakers()[0]?.[0]]).toEqual(['Eve', 'Eve'])
  })

  it('is not there with a server without names, where the voice is the voice', () => {
    use({ id: 'nova', kind: 'image', width: 768, height: 768, frames: 1 })
    dock()
    expect(row()).toBeUndefined()
    expect(speakers()).toEqual([['Voice', ''], ['You', '']])
  })
})

describe('who said something', () => {
  const nova = { id: 'nova', name: 'Nova', colour: '#ff8f45' }

  it('keeps the name it had when another face has come, in a passage of its own', () => {
    said({ who: 'voice', text: 'One.', by: nova }, { who: 'voice', text: 'Two.', by: nova }, { who: 'voice', text: 'Three.', by: { id: 'eve', name: 'Eve', colour: '#b5e0ff' } })
    use(EVE)
    dock()
    expect(speakers()).toEqual([['Nova', 'rgb(255, 143, 69)'], ['Eve', 'rgb(181, 224, 255)']])
  })

  it('has its new name over what it said before as well', () => {
    said({ who: 'voice', text: 'One.', by: nova }, { who: 'voice', text: 'Two.' })
    use({ ...NOVA, name: 'Ada' })
    dock()
    expect(speakers().map(([name]) => name)).toEqual(['Ada'])
  })

  it('is nobody without a face', () => {
    expect(speakerOf(null)).toBeUndefined()
  })
})

describe('the room a name takes', () => {
  it('grows with its letters, whatever accents they have, and is not too little for one that is not known', () => {
    expect(emsOf('Zo\u00eb')).toBe(emsOf('Zoe'))
    expect(emsOf('Lia')).toBeLessThan(emsOf('Wow'))
    expect(emsOf('\u0416')).toBeGreaterThanOrEqual(emsOf('W'))
    expect(emsOf('M'.repeat(20))).toBeGreaterThan(18)
  })
})
