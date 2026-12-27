// @vitest-environment jsdom
// The pictures of the avatars in the voice settings, against a server the test plays: that each has
// its name under it, also where no picture is loaded, that a press uses the avatar, and that deleting
// one is away from them, in its own fold, and as strict as ever.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'

const page = vi.hoisted(() => ({ phone: false }))
vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => page.phone, isRemoteHostname: () => page.phone }))

const NOVA = { id: 'nova', kind: 'image', width: 640, height: 640, frames: 1, voice: '', effect: '', persona: '', name: 'Nova', colour: '#ff8f45', light: '0123456789ab' }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', colour: '#b5e0ff', light: undefined }
const OLD = { ...EVE, id: 'old', name: undefined, colour: undefined }

let faces: { id: string }[]
let selected: string
let sent: string[]

const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) }) }
const open = async (): Promise<void> => {
  render(<VoiceFaceSettings engines={null} />)
  await settle()
}
const pictures = (): HTMLElement => screen.getByRole('list', { name: 'Faces' })
const press = async (button: HTMLElement): Promise<void> => {
  fireEvent.click(button)
  await settle()
}
/** Open what is set for one avatar. */
const edit = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name: /^Edit avatars/ }))
  fireEvent.click(within(screen.getByRole('list', { name: 'What is set for each avatar' })).getByRole('button', { name: new RegExp(`^${name}`) }))
}

beforeEach(() => {
  page.phone = false
  faces = [NOVA, EVE, OLD]
  selected = NOVA.id
  sent = []
  vi.stubGlobal('fetch', vi.fn((address: string, init?: RequestInit) => {
    const url = address.replace(/[?&]double=1&triple=1$/, '')
    if (init?.method === 'POST') {
      sent.push(`${url} ${init.body as string}`)
      const { id } = JSON.parse(init.body as string) as { id: string }
      if (url.endsWith('/select')) selected = id
      else faces = faces.filter(one => one.id !== id)
    }
    return Promise.resolve(Response.json({ shown: true, state: 'off', message: '', selected, faces, preparing: null, problem: '' }))
  }))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('have a name under each of them, and a press on either uses the avatar', async () => {
  await open()
  const buttons = within(pictures()).getAllByRole('button')
  expect(buttons.map(one => [one.textContent, one.querySelector('img') !== null, one.getAttribute('aria-pressed')]))
    .toEqual([['Nova', true, 'true'], ['Eve', true, 'false'], ['Face 3', true, 'false']])
  await press(within(pictures()).getByText('Eve'))
  expect(sent).toEqual(['/voice-face/select {"id":"eve"}'])
  expect(screen.getByRole('button', { name: 'Eve' }).getAttribute('aria-pressed')).toBe('true')
})

it('are told by name and first letter in Light mode where there is no small picture', async () => {
  page.phone = true
  localStorage.setItem('voice.settings', JSON.stringify({ lightMode: true }))
  await open()
  expect([...document.querySelectorAll('img')].map(one => one.getAttribute('src'))).toEqual(['/voice-face/file?id=nova&name=picture&light=0123456789ab'])
  expect(within(pictures()).getAllByRole('button').map(one => one.textContent)).toEqual(['Nova', 'EEve', 'FFace 3'])
  // A reader is told the name alone.
  expect(within(pictures()).getByRole('button', { name: 'Eve' })).toBeTruthy()
})

it('have nothing beside them that deletes one: that is in the fold of the avatar, at its end, and takes two presses', async () => {
  await open()
  expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull()
  edit('Eve')
  const line = screen.getByRole('button', { name: 'Delete Eve' })
  expect(pictures().contains(line)).toBe(false)
  const all = within(line.closest('li') as HTMLElement)
  expect([...all.getAllByRole('button'), ...all.getAllByRole('combobox'), ...all.getAllByRole('textbox')]
    .every(one => one === line || (one.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)).toBe(true)
  await press(line)
  expect([sent, line.textContent]).toEqual([[], 'Delete for good'])
  // Leaving it takes the first press back.
  fireEvent.blur(line)
  expect(line.textContent).toBe('Delete face')
  await press(line)
  await press(screen.getByRole('button', { name: 'Delete Eve for good' }))
  expect(sent).toEqual(['/voice-face/delete {"id":"eve"}'])
  expect(within(pictures()).getAllByRole('button').map(one => one.textContent)).toEqual(['Nova', 'Face 2'])
})
