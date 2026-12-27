// @vitest-environment jsdom
// The button that changes to another avatar by chance, in the row of the voice column: which
// one it takes, what it does while it is under way and when it cannot, and that settings that
// are open follow it. The server's side is played here. The same button in full screen is in
// voice-face-full.client.spec.tsx.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pageFace } from '../../page/voice-face.ts'
import { VoiceConfigGear } from '../../page/VoiceConfig.tsx'
import { VoiceButtons } from '../../page/VoiceDock.tsx'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'

const FACE = { id: 'aaaaaaaaaaaa', kind: 'image', width: 768, height: 768, frames: 1 }
const FACES = [FACE, { ...FACE, id: 'bbbbbbbbbbbb' }, { ...FACE, id: 'cccccccccccc' }]

let held: Record<string, unknown>
let asked: string[]
/** Refuses the next requests: with these words, or '' for a server that is not there. */
let refusal: string | null
/** What an answer waits for. */
let gate: Promise<void>

const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }) }

beforeEach(() => {
  held = { shown: false, state: 'off', message: '', selected: FACE.id, faces: FACES, preparing: null, problem: '' }
  asked = []
  refusal = null
  gate = Promise.resolve()
  vi.stubGlobal('fetch', vi.fn(async (address: string, init?: RequestInit) => {
    const url = address.replace(/[?&]double=1&triple=1$/, '')
    const sent = typeof init?.body === 'string' ? JSON.parse(init.body) as { id: string } : null
    asked.push(sent === null ? url : `${url} ${sent.id}`)
    await gate
    if (refusal === '') throw new TypeError('Failed to fetch')
    if (refusal !== null) return Response.json({ error: refusal }, { status: 500 })
    if (url === '/voice-face/select' && sent !== null) held = { ...held, selected: sent.id }
    return Response.json(held)
  }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const row = (): ReturnType<typeof render> =>
  render(<VoiceButtons gear={<VoiceConfigGear open={false} onToggle={() => undefined} anchor={createRef()} />} />)
const random = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: 'Random avatar' })
const press = async (): Promise<void> => {
  fireEvent.click(random())
  await settle()
}
const says = (): string | undefined => screen.queryByRole('status')?.textContent ?? undefined
const chosen = (): string[] => asked.filter(one => one.startsWith('/voice-face/select'))

describe('the random avatar', () => {
  it('is an icon with a name, directly to the left of the settings', () => {
    row()
    expect(screen.getAllByRole('button').map(one => one.getAttribute('aria-label') ?? one.textContent))
      .toEqual(['Mute mic', 'End voice', 'Random avatar', 'Voice settings'])
    expect([random().textContent, random().title]).toEqual(['', 'Switch to another avatar by chance, with its voice'])
    expect(random().querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  it.each([
    [0, 'aaaaaaaaaaaa', 'bbbbbbbbbbbb'], [0.999, 'aaaaaaaaaaaa', 'cccccccccccc'],
    [0, 'bbbbbbbbbbbb', 'aaaaaaaaaaaa'], [0.999, 'cccccccccccc', 'bbbbbbbbbbbb'],
  ])('is never the one in use: chance %d, with %s in use, gives %s', async (chance, selected, expected) => {
    vi.spyOn(Math, 'random').mockReturnValue(chance)
    held = { ...held, selected }
    row()
    await press()
    // What is there is asked for with the press, and nothing else is.
    expect(asked).toEqual(['/voice-face/status', `/voice-face/select ${expected}`])
    expect(pageFace.view().face?.id).toBe(expected)
    expect(says()).toBeUndefined()
  })

  it('leaves a hidden avatar hidden', async () => {
    row()
    await press()
    expect(chosen()).toHaveLength(1)
    expect(pageFace.view().shown).toBe(false)
  })

  it('takes no second press while one is under way, and keeps the keyboard', async () => {
    let answer = (): void => undefined
    gate = new Promise((resolve) => { answer = resolve })
    row()
    random().focus()
    fireEvent.click(random())
    fireEvent.click(random())
    await settle()
    expect(asked).toEqual(['/voice-face/status'])
    expect([document.activeElement, random().disabled]).toEqual([random(), false])
    answer()
    await settle()
    expect(chosen()).toHaveLength(1)
    await press()
    expect(chosen()).toHaveLength(2)
  })

  it.each([
    ['there is no other', () => { held = { ...held, faces: [FACE] } }, 'There is no other avatar yet. Add one in the settings.'],
    ['there is none in use and one in all', () => { held = { ...held, selected: '', faces: [FACE] } }, 'There is no other avatar yet. Add one in the settings.'],
    ['one is being prepared', () => { held = { ...held, preparing: 0 } }, 'A new avatar is being prepared. Try again when it is ready.'],
    ['the server says no', () => { refusal = 'The disk is full.' }, 'The disk is full.'],
    ['the server is not there', () => { refusal = '' }, 'The app’s server did not answer'],
  ])('says so when %s, until a press works', async (_name, spoil, words) => {
    const before = held
    row()
    spoil()
    await press()
    expect([says(), chosen()]).toEqual([words, []])
    held = before
    refusal = null
    await press()
    expect([says(), chosen().length]).toEqual([undefined, 1])
  })

  it('still changes when its button is gone before the answer', async () => {
    const complaints = vi.spyOn(console, 'error')
    let answer = (): void => undefined
    gate = new Promise((resolve) => { answer = resolve })
    const { unmount } = row()
    fireEvent.click(random())
    unmount()
    answer()
    await settle()
    expect(pageFace.view().face?.id).toBe(held['selected'])
    expect([chosen().length, complaints.mock.calls]).toEqual([1, []])
  })

  it('is shown as the chosen one in settings that are open', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    row()
    render(<VoiceFaceSettings engines={null} />)
    await settle()
    const pressed = (): (string | null)[] => screen.getAllByRole('button', { name: /^Face \d$/ }).map(one => one.getAttribute('aria-pressed'))
    expect(pressed()).toEqual(['true', 'false', 'false'])
    await press()
    expect(pressed()).toEqual(['false', 'false', 'true'])
  })
})
