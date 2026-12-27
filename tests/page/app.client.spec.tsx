// @vitest-environment jsdom
// Whether the window shows the setup or the talk: neither before the server has said which, the setup until it was finished once,
// the talk where the server has no setup, and the way from the voice settings to the setup and back.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SetupState } from '../../page/setup-host.ts'
import type { LiveVoice } from '../../page/voice-live.ts'
import { avatar, json, part, ready, setup, setupRig } from './setup-rig.ts'
import type { SetupRig } from './setup-rig.ts'

const voice = vi.hoisted(() => ({ calls: [] as string[] }))
const VIEW = { state: 'listening', transcript: '', caption: '', canStop: false, lines: [], worker: null, asks: [], notice: '', muted: false, chatOnly: false }
const OFF = { phase: 'off', noBargeIn: '', micLost: false, noWhisper: false, typesOnly: false, soundBlocked: false, problem: '', fate: 'ended', engines: null, view: VIEW }
vi.mock('../../page/voice-live.ts', async original => ({
  ...await original<object>(),
  getLiveVoice: () => OFF as unknown as LiveVoice,
  subscribeLiveVoice: () => () => undefined,
  keepLiveVoice: () => {
    voice.calls.push('kept')
    return () => { voice.calls.push('left') }
  },
  startByItself: () => Promise.resolve(),
  startLiveVoice: () => {
    voice.calls.push('started')
    return Promise.resolve()
  },
}))

const settle = async (run: () => void = () => undefined, ms = 0): Promise<void> => {
  await act(async () => {
    run()
    await new Promise((resolve) => { setTimeout(resolve, ms) })
  })
}
const open = async (): Promise<void> => {
  const { App } = await import('../../page/App.tsx')
  await settle(() => { render(<App />) })
}
const press = async (name: string): Promise<void> => { await settle(() => { fireEvent.click(screen.getByRole('button', { name })) }) }
const isSetup = (): boolean => screen.queryByRole('main', { name: 'Setup' }) !== null
const isTalk = (): boolean => screen.queryByText('You talk to an AI. It can be wrong.') !== null
let rig: SetupRig

beforeEach(() => {
  vi.resetModules()
  voice.calls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  localStorage.clear()
})

it('shows neither before the server has answered, and says so only after a while', async () => {
  rig = setupRig(setup())
  const { promise, resolve } = Promise.withResolvers<Response>()
  rig.answers.set('/setup/state', () => promise)
  await open()
  expect(document.body.textContent).toBe('')
  await settle(undefined, 1300)
  expect(screen.getByRole('status').textContent).toBe('Looking at this PC…')
  expect([isSetup(), isTalk()]).toEqual([false, false])
  await settle(() => { resolve(json(setup())) })
  expect([isSetup(), isTalk(), voice.calls]).toEqual([true, false, []])
})

it('shows the talk once the setup is over, with voice on its way before the talk is there', async () => {
  rig = setupRig(ready())
  await open()
  expect([isSetup(), isTalk()]).toEqual([true, false])
  await press('Start talking')
  expect([isSetup(), isTalk(), voice.calls]).toEqual([false, true, ['started', 'kept']])
})

it('shows the talk at once when the setup was finished before', async () => {
  rig = setupRig(ready({ isDone: true }))
  await open()
  expect([isSetup(), isTalk(), voice.calls]).toEqual([false, true, ['kept']])
})

it.each([
  ['has no such route', () => Promise.resolve(json({ error: 'nothing here' }, 404))],
  ['fails', () => Promise.resolve(new Response('no', { status: 500 }))],
  ['does not answer', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['answers something else', () => Promise.resolve(new Response('<!doctype html>'))],
])('shows the talk, without a way to the setup, when the server %s', async (_what, answer) => {
  rig = setupRig(ready())
  rig.answers.set('/setup/state', answer)
  await open()
  expect([isSetup(), isTalk()]).toEqual([false, true])
  await press('Voice settings')
  expect(screen.queryByRole('button', { name: 'Open the setup' })).toBeNull()
})

it('opens the setup from the settings over the talk, which goes on, and goes back', async () => {
  rig = setupRig(ready({ isDone: true }))
  await open()
  const gear = screen.getByRole('button', { name: 'Voice settings' })
  await press('Voice settings')
  await press('Open the setup')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect([isSetup(), isTalk(), rig.looks]).toEqual([true, true, 2])
  // Under the setup the talk can be reached by nobody.
  expect(gear.closest('[inert]')).not.toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('main', { name: 'Setup' }))
  await press('Back to the talk')
  expect([isSetup(), gear.closest('[inert]'), document.activeElement === gear]).toEqual([false, null, true])
  // The talk was never taken down, and nothing was started.
  expect([voice.calls, rig.sent]).toEqual([['kept'], []])
})

it('leads from the voice settings to the avatars that come with the app, and hears in the talk when one has come after the setup was closed', async () => {
  Element.prototype.scrollIntoView = () => undefined
  const having = (state: 'fetching' | 'there'): SetupState => ready({ isDone: true, parts: [part('talk', { state: 'there' }), part('face', { state: 'there' })], avatars: { why: '', list: [avatar('ada', { state })] } })
  rig = setupRig(having('fetching'))
  /** How often the talk has asked how its avatars stand. */
  const faceLooks = (): number => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/voice-face/status')).length
  rig.answers.set('/voice-face/status?double=1&triple=1', () => Promise.resolve(json({ shown: false, state: 'off', faces: [], selected: '' })))
  await open()
  rig.answers.set('/voice-face/status?double=1&triple=1', () => Promise.resolve(json({ shown: false, state: 'off', faces: [], selected: '' })))
  await press('Voice settings')
  await press('Choose an avatar…')
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Avatars' }))
  await press('Back to the talk')
  const [looks, before] = [rig.looks, faceLooks()]
  rig.state = having('there')
  await settle(undefined, 5_300)
  expect([rig.looks, faceLooks()]).toEqual([looks + 1, before + 1])
  await settle(undefined, 5_300)
  expect(rig.looks).toBe(looks + 1)
}, 20_000)
