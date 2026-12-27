// @vitest-environment jsdom
// How much the PC is to do, on the setup page: what is proposed and when that holds, what a choice changes, that it is the same as the lip pictures of
// the voice settings, and that whoever had the face before keeps what they have.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { BoundFunctions, queries } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Part, ProfileId, SetupState } from '../../page/setup-host.ts'
import { SetupPage } from '../../page/setup/SetupPage.tsx'
import { loadVoiceSettings, saveVoiceSettings } from '../../page/voice-settings.ts'
import type { LipPictures } from '../../page/voice-settings.ts'
import { part, ready, setupRig } from './setup-rig.ts'

const page = vi.hoisted(() => ({ phone: false }))
vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => page.phone, isRemoteHostname: () => page.phone }))
vi.mock('../../page/voice-live.ts', () => ({ getLiveVoice: () => ({ phase: 'off' }), subscribeLiveVoice: () => () => undefined }))

const settle = async (run: () => void = () => undefined): Promise<void> => {
  await act(async () => {
    run()
    await vi.advanceTimersByTimeAsync(0)
  })
}
/** A PC on which this is proposed: the talk is there, and the face only if so said. */
const pc = (best: ProfileId, face: Partial<Part> = {}, more: Partial<SetupState> = {}): SetupState => (
  ready({ parts: [part('talk', { state: 'there' }), part('face', face)], profile: { best, says: `It is ${best}.` }, ...more })
)
/** The same before anything was installed, with all of it ticked. */
const fresh = (best: ProfileId): SetupState => pc(best, {}, { parts: [part('talk'), part('face')] })
const show = async (state: SetupState): Promise<void> => {
  cleanup()
  setupRig(state)
  await settle(() => { render(<SetupPage first={state} isAgain={false} onLeave={() => undefined} />) })
}
const QUESTION = { name: 'How much should your PC do?' }
const question = (): BoundFunctions<typeof queries> => within(screen.getByRole('group', QUESTION))
const answer = (name: string): HTMLInputElement => question().getByRole('radio', { name })
/** The one that stands there. */
const chosen = (): string[] => ['Balanced', 'Full'].filter(name => answer(name).checked)
const press = async (name: RegExp | string): Promise<void> => { await settle(() => { fireEvent.click(screen.getByRole('button', { name })) }) }
/** What this browser has kept; undefined when nothing was chosen. */
const kept = (): LipPictures | undefined => loadVoiceSettings(localStorage).lipPictures
/** Change something as the voice settings do. */
const elsewhere = async (change: { lipPictures?: LipPictures; volume?: number }): Promise<void> => {
  await settle(() => { saveVoiceSettings(localStorage, { ...loadVoiceSettings(localStorage), ...change }) })
}

beforeEach(() => {
  vi.useFakeTimers()
  page.phone = false
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('the question', () => {
  it('comes first among the parts, with what speaks for and against each, and is answered with what fits', async () => {
    await show(pc('balanced'))
    expect(screen.getAllByRole('group')[0]).toBe(screen.getByRole('group', QUESTION))
    expect(chosen()).toEqual(['Balanced'])
    expect(question().getByText('It is balanced.')).toBeTruthy()
    expect(question().getAllByText('Best for this PC').map(one => one.closest('li')?.querySelector('strong')?.textContent)).toEqual(['Balanced'])
    const says = (name: string): string => (answer(name).getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent).join(' ')
    expect(says('Balanced')).toBe('+Pro: The lips keep up with the voice+Pro: Leaves room for a game or other programs−Con: Lips a bit less smooth For laptops and smaller PCs. One or two avatars at once run best.')
    expect(says('Full')).toBe('+Pro: All pictures of the lips+Pro: Up to three avatars at once−Con: Needs a strong graphics card and processor For strong PCs.')
    // One group for the arrow keys.
    expect(answer('Full').name).toBe(answer('Balanced').name)
    cleanup()
    await show(pc('full'))
    expect(chosen()).toEqual(['Full'])
  })

  it('is not there where this PC cannot have the face, or on the phone, and nothing is kept then', async () => {
    const { profile: _, ...without } = pc('balanced', { state: 'impossible', why: 'There is no card.' })
    await show(without)
    expect(screen.queryByRole('group', QUESTION)).toBeNull()
    await press('Start talking')
    expect(kept()).toBeUndefined()
    page.phone = true
    await show(pc('balanced'))
    expect(screen.queryByRole('group', QUESTION)).toBeNull()
  })
})

describe('what holds', () => {
  it.each([['balanced', 'fewer'], ['full', 'auto']] as const)('is the proposal for whoever clicks through: %s', async (best, pictures) => {
    await show(fresh(best))
    expect(kept()).toBeUndefined()
    await press(/^Install/)
    expect(kept()).toBe(pictures)
    localStorage.clear()
    // The face was there already, so there was nothing to install.
    await show(pc(best, { state: 'there' }))
    await press('Start talking')
    expect(kept()).toBe(pictures)
  })

  it('is still the proposal when something else was kept meanwhile', async () => {
    await show(pc('balanced'))
    await elsewhere({ volume: .5 })
    expect([chosen(), kept()]).toEqual([['Balanced'], undefined])
    await press('Start talking')
    expect([kept(), loadVoiceSettings(localStorage).volume]).toEqual(['fewer', .5])
  })

  it('is what the user chooses, at once, and no proposal changes it any more', async () => {
    await show(fresh('balanced'))
    await settle(() => { fireEvent.click(answer('Full')) })
    expect([chosen(), kept()]).toEqual([['Full'], 'auto'])
    await press(/^Install/)
    expect(kept()).toBe('auto')
    await show(pc('balanced', { state: 'there' }))
    await press('Start talking')
    expect(kept()).toBe('auto')
    await show(pc('balanced', { state: 'there' }, { isDone: true }))
    expect(chosen()).toEqual(['Full'])
    await settle(() => { fireEvent.click(answer('Balanced')) })
    expect(kept()).toBe('fewer')
  })

  it('follows the voice settings, also with all pictures, which stay as they are', async () => {
    await show(pc('balanced'))
    await elsewhere({ lipPictures: 'all' })
    expect(chosen()).toEqual(['Full'])
    await press('Start talking')
    expect(kept()).toBe('all')
    await elsewhere({ lipPictures: 'fewer' })
    expect(chosen()).toEqual(['Balanced'])
    await elsewhere({ lipPictures: 'auto' })
    expect(chosen()).toEqual(['Full'])
  })

  it('stays as it was for whoever had the face before there was the question, until they choose', async () => {
    for (const state of ['there', 'installing'] as const) {
      await show(pc('balanced', { state }, { isDone: true }))
      expect(chosen()).toEqual(['Full'])
      expect(question().getByText('Best for this PC').closest('li')?.textContent).toContain('Balanced')
      await press('Start talking')
      expect(kept()).toBeUndefined()
    }
    // Without the face there was nothing to keep.
    await show(pc('balanced', {}, { isDone: true }))
    expect(chosen()).toEqual(['Balanced'])
    await settle(() => { fireEvent.click(screen.getByRole('checkbox', { name: 'Face' })) })
    await press(/^Install/)
    expect(kept()).toBe('fewer')
  })
})
