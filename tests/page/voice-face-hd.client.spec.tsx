// @vitest-environment jsdom
// The HD version of an avatar in the voice settings, against a server the test plays: what it takes, making it, stopping, going on, a failure and deleting
// it; and the way from there to the avatars that come with the app.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { BoundFunctions, queries } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => false, isRemoteHostname: () => false }))

const NOVA = {
  id: 'nova', kind: 'video', width: 768, height: 768, frames: 132, voice: '', effect: '', persona: '', name: 'Nova', colour: '#ff8f45', moods: ['smile', 'thinking'], hd: false,
  sharpen: { bytes: 420e6, seconds: 198, isBegun: false },
}
const EVE = { ...NOVA, id: 'eve', name: 'Eve' }
const ANN = { ...NOVA, id: 'ann', name: 'Ann', kind: 'image', frames: 1, moods: [], sharpen: undefined }

let faces: object[]
/** What is being made, as the server says it. */
let work: object | null
let sent: string[]
let onSetup: ReturnType<typeof vi.fn>

const settle = async (run: () => void = () => undefined, ms = 0): Promise<void> => {
  await act(async () => {
    run()
    await vi.advanceTimersByTimeAsync(ms)
  })
}
const press = async (button: HTMLElement): Promise<void> => { await settle(() => { fireEvent.click(button) }) }
/** The settings, with what is set for one avatar open. */
const open = async (name = 'Nova'): Promise<BoundFunctions<typeof queries>> => {
  await settle(() => { render(<VoiceFaceSettings engines={null} onSetup={onSetup as unknown as (isForAvatars: boolean) => void} />) })
  await press(screen.getByRole('button', { name: /^Edit avatars/ }))
  return edit(name)
}
const edit = async (name: string): Promise<BoundFunctions<typeof queries>> => {
  const button = within(screen.getByRole('list', { name: 'What is set for each avatar' })).getByRole('button', { name: new RegExp(`^${name}`) })
  await press(button)
  return within(button.closest('li') as HTMLElement)
}
const add = async (): Promise<void> => { await press(screen.getByRole('button', { name: /^Add an avatar/ })) }

beforeEach(() => {
  vi.useFakeTimers()
  faces = [NOVA, EVE, ANN]
  work = null
  sent = []
  onSetup = vi.fn()
  vi.stubGlobal('fetch', vi.fn((address: string, init?: RequestInit) => {
    const url = address.replace(/[?&]double=1&triple=1$/, '')
    if (init?.method === 'POST') sent.push(`${url} ${init.body as string}`)
    return Promise.resolve(Response.json({ shown: true, state: 'off', message: '', selected: 'nova', faces, preparing: null, problem: '', sharp: work }))
  }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('says what it takes for this avatar, and a press has it made, followed until it is there', async () => {
  const nova = await open()
  expect(nova.getByText('HD is a sharp picture in full screen on the PC. Making it takes about 3 minutes on the graphics card and about 420 MB on the drive.')).toBeTruthy()
  work = { id: 'nova', percent: 0, problem: '' }
  await press(nova.getByRole('button', { name: 'Make HD, Nova' }))
  expect(sent).toEqual(['/voice-face/sharp {"id":"nova"}'])
  const bar = nova.getByRole<HTMLProgressElement>('progressbar', { name: 'Making HD, Nova' })
  expect(nova.getByRole('status').textContent).toBe('HD is being made. No avatar is drawn until that is done.')
  work = { id: 'nova', percent: 55, problem: '' }
  await settle(undefined, 1_000)
  expect([bar.value, nova.getByRole<HTMLButtonElement>('button', { name: 'Delete smile, Nova' }).disabled]).toEqual([55, true])
  // Another one cannot be made at the same time, and none added.
  const eve = await edit('Eve')
  expect([eve.getByRole<HTMLButtonElement>('button', { name: 'Make HD, Eve' }).disabled, eve.queryByText('HD is being made for another avatar now.') !== null]).toEqual([true, true])
  await add()
  fireEvent.click(screen.getByRole('checkbox', { name: /computer-generated/ }))
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add a face…' }).disabled).toBe(true)

  work = null
  faces = [{ ...NOVA, hd: true, sharpen: undefined }, EVE, ANN]
  await settle(undefined, 1_000)
  expect(nova.getByText('HD is there, a sharp picture in full screen on the PC.')).toBeTruthy()
  const calls = vi.mocked(fetch).mock.calls.length
  await settle(undefined, 5_000)
  expect(vi.mocked(fetch).mock.calls.length).toBe(calls)
})

it('stops with a press, goes on where it was, and what is there of it can be deleted', async () => {
  work = { id: 'nova', percent: 40, problem: '' }
  const nova = await open()
  work = null
  faces = [{ ...NOVA, sharpen: { bytes: 70e6, seconds: 33, isBegun: true } }, EVE, ANN]
  await press(nova.getByRole('button', { name: 'Stop making HD, Nova' }))
  expect(nova.getByText(/A part of it is made\. The rest takes under a minute on the graphics card and about 70 MB/)).toBeTruthy()
  await press(nova.getByRole('button', { name: 'Go on with HD, Nova' }))
  await press(nova.getByRole('button', { name: 'Delete HD, Nova' }))
  expect(sent).toEqual(['/voice-face/sharp {"stop":true}', '/voice-face/sharp {"id":"nova"}'])
  await press(nova.getByRole('button', { name: 'Delete HD for good, Nova' }))
  expect(sent.at(-1)).toBe('/voice-face/sharp/delete {"id":"nova"}')
})

it('says at the avatar why it failed, and can be tried again', async () => {
  work = { id: 'nova', percent: null, problem: 'There is not enough memory.' }
  const nova = await open()
  expect(nova.getByRole('alert').textContent).toBe('There is not enough memory.')
  expect(nova.getByRole<HTMLButtonElement>('button', { name: 'Make HD, Nova' }).disabled).toBe(false)
  expect((await edit('Eve')).queryByRole('alert')).toBeNull()
})

it('comes by itself for an avatar that came with the app: how far it is stands there, and nothing is to be made or deleted', async () => {
  const ready = (hd: object, more: object = {}): object[] => [{ ...NOVA, sharpen: undefined, ready: hd, ...more }, EVE]
  faces = ready({ state: 'waiting' })
  const nova = await open()
  const says = (): string | undefined => nova.getByText(/\bHD\b/).textContent ?? undefined
  expect(says()).toBe('HD is unpacked by itself when it is its turn. You can talk meanwhile.')
  faces = ready({ state: 'waiting', why: 'HD waits until there is enough free memory, and goes on by itself.' })
  await settle(undefined, 1_000)
  expect(says()).toBe('HD waits until there is enough free memory, and goes on by itself.')
  faces = ready({ state: 'installing', percent: 40 })
  await settle(undefined, 1_000)
  expect([nova.getByRole<HTMLProgressElement>('progressbar', { name: 'Unpacking HD, Nova' }).value, nova.getByRole('status').textContent]).toEqual([40, 'HD is being unpacked, 40 %. You can talk meanwhile.'])
  // Its moods are written to right now. One can be talked with, and another be made.
  expect(nova.getByRole<HTMLButtonElement>('button', { name: 'Delete smile, Nova' }).disabled).toBe(true)
  expect(nova.queryAllByRole('button', { name: /HD/ })).toEqual([])
  faces = ready({ state: 'there' }, { hd: true })
  await settle(undefined, 1_000)
  expect([nova.queryByText(/\bHD\b/), nova.queryAllByRole('button', { name: /HD/ }), nova.getByRole<HTMLButtonElement>('button', { name: 'Delete smile, Nova' }).disabled]).toEqual([null, [], false])
  const calls = vi.mocked(fetch).mock.calls.length
  await settle(undefined, 5_000)
  expect(vi.mocked(fetch).mock.calls.length).toBe(calls)
  expect((await edit('Eve')).getByRole('button', { name: 'Make HD, Eve' })).toBeTruthy()
})

it('says once why the HD that came with the app could not be unpacked, and unpacks it again with a press', async () => {
  faces = [{ ...NOVA, sharpen: undefined, ready: { state: 'failed', error: 'The file is damaged.' } }]
  const nova = await open()
  expect(nova.getAllByRole('alert').map(one => one.textContent)).toEqual(['The file is damaged.'])
  faces = [{ ...NOVA, sharpen: undefined, ready: { state: 'installing', percent: 0 } }]
  await press(nova.getByRole('button', { name: 'Try HD again, Nova' }))
  expect(sent).toEqual(['/voice-face/sharp {"id":"nova"}'])
  expect([nova.queryByRole('alert'), nova.getByRole('status').textContent]).toEqual([null, 'HD is being unpacked, 0 %. You can talk meanwhile.'])
})

it('is not offered for a picture, which has it from the beginning or never', async () => {
  expect((await open('Ann')).queryByText(/HD/)).toBeNull()
})

it('leads from adding an avatar to those that come with the app, also when there is none yet', async () => {
  await open()
  await add()
  await press(screen.getByRole('button', { name: 'Choose an avatar…' }))
  cleanup()
  faces = []
  await settle(() => { render(<VoiceFaceSettings engines={null} onSetup={onSetup as unknown as (isForAvatars: boolean) => void} />) })
  await press(screen.getByRole('button', { name: 'Choose an avatar…' }))
  expect(onSetup.mock.calls).toEqual([[true], [true]])
  cleanup()
  // A server without a setup has none to choose from.
  await settle(() => { render(<VoiceFaceSettings engines={null} />) })
  expect(screen.queryByRole('button', { name: 'Choose an avatar…' })).toBeNull()
})
