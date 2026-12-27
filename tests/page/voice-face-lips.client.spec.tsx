// @vitest-environment jsdom
// The choice of how many pictures of the lips are drawn, in the voice settings: that it is there on the PC wherever there is a face, and
// not on the phone, that it is kept, and what it takes away at once. And the lip report beside it: that it says in numbers what became
// of the last sentences, without a word or a name, and that it goes to the clipboard and nowhere else.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { faceEase } from '../../page/voice-face-ease.ts'
import type { FaceInfo } from '../../page/voice-face-host.ts'
import { createFaceReport, faceReport } from '../../page/voice-face-report.ts'
import type { ReportHead } from '../../page/voice-face-report.ts'
import type { SentenceRecord } from '../../page/voice-face.ts'
import { FaceEffects } from '../../page/VoiceFaceEffects.tsx'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'

const page = vi.hoisted(() => ({ phone: false }))
vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => page.phone, isRemoteHostname: () => page.phone }))

const NOVA = { id: 'nova', kind: 'image', width: 640, height: 640, frames: 1, voice: '', effect: '', persona: '', name: 'Nova', colour: '#ff8f45' }

let faces: object[]
let asked: string[]
let copied: string[]

const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) }) }
const open = async (): Promise<void> => {
  render(<VoiceFaceSettings engines={null} />)
  await settle()
}
const unfold = (title: string): void => { fireEvent.click(screen.getByRole('button', { name: title })) }
const choice = (): HTMLSelectElement | null => screen.queryByRole<HTMLSelectElement>('combobox', { name: 'Lip pictures' })
const stored = (): unknown => (JSON.parse(localStorage.getItem('voice.settings') ?? '{}') as { lipPictures?: unknown }).lipPictures

beforeEach(() => {
  page.phone = false
  faces = [NOVA]
  asked = []
  copied = []
  localStorage.clear()
  faceEase.refresh()
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    asked.push(url)
    return Promise.resolve(Response.json({
      shown: true, state: 'ready', message: '', selected: 'nova', faces, preparing: null, problem: '',
    }))
  }))
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text: string) => { copied.push(text); return Promise.resolve() } } })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'clipboard')
})

describe('how many pictures of the lips', () => {
  it('is chosen where the full screen is, automatic at first, and kept in this browser', async () => {
    await open()
    unfold('Lip pictures, full screen')
    expect(choice()?.value).toBe('auto')
    expect([...choice()?.options ?? []].map(option => option.text)).toEqual(['Automatic', 'All, for a fast graphics card', 'Fewer, for a slower one'])
    fireEvent.change(choice()!, { target: { value: 'fewer' } })
    expect([choice()?.value, stored(), faceEase.step()]).toEqual(['fewer', 'fewer', 1])
    fireEvent.change(choice()!, { target: { value: 'all' } })
    expect([choice()?.value, stored(), faceEase.step()]).toEqual(['all', 'all', 0])
  })

  it('is explained in plain words, and takes nothing away from an avatar in HD', async () => {
    faces = [{ ...NOVA, hd: true }]
    await open()
    unfold('Lip pictures, full screen')
    fireEvent.click(screen.getByRole('button', { name: 'About Lip pictures' }))
    expect(screen.getByText(/draws fewer pictures of the lips when the graphics card is too slow/).textContent).not.toContain('HD')
  })

  it('is not there without a face, or on the phone', async () => {
    faces = []
    await open()
    expect(screen.queryByRole('button', { name: /lip pictures/i })).toBeNull()
    cleanup()
    faces = [NOVA]
    page.phone = true
    await open()
    expect(screen.queryByRole('button', { name: /lip pictures/i })).toBeNull()
  })

  it('takes away at once what drifts over a face when it is fewer, and gives it back', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
    const face = { ...NOVA, moods: [], version: 0, hd: false, hdLids: undefined, head: undefined, lids: undefined, named: null, effect: 'snow' } as FaceInfo
    localStorage.setItem('voice.settings', JSON.stringify({ lipPictures: 'fewer' }))
    faceEase.refresh()
    render(<FaceEffects face={face} seen />)
    expect(document.querySelector('canvas')).toBeNull()
    localStorage.clear()
    act(() => { faceEase.refresh() })
    expect(document.querySelector('canvas')).not.toBeNull()
  })
})

/** A sentence whose pictures came too late, as measured on a laptop. */
const LATE: SentenceRecord = {
  place: 2, state: 'ready', lengthMs: 3_600, heldMs: 451.2, capMs: 450, firstMs: 1_021.4, startMs: 460,
  tally: { job: 4, cameAt: 5_000, came: 45, decoded: 6, shown: 3, late: 42, looks: 200, blank: 180 },
}
const HEAD: ReportHead = {
  pictures: 'auto', chip: 'ANGLE (Intel, Intel(R) UHD Graphics)', full: 'page', step: 1, times: { mean: 52.4, longest: 130 },
  view: { state: 'ready', facts: { every: 3, perSecond: 12 }, second: null, third: null },
}

describe('the lip report', () => {
  it('has what became of each sentence and what the page left out, in numbers', () => {
    const report = createFaceReport(() => new Date(2026, 11, 27, 9, 5, 7))
    report.sentence(LATE)
    report.sentence({ ...LATE, place: undefined, state: 'failed', firstMs: undefined, startMs: undefined, tally: undefined })
    report.step(1, { mean: 61, longest: 140 })
    const text = report.text(HEAD)
    for (const line of [
      'lip pictures: auto', 'face engine: ready, one of 3 pictures is drawn, it manages about 12 a second', 'avatars: 1, full screen: page',
      'graphics chip of the page: ANGLE (Intel, Intel(R) UHD Graphics)', 'page: step 1, a picture of the screen takes 52 ms, at most 130 ms',
      '09:05:07 step 1, a picture of the screen takes 61 ms, at most 140 ms',
      '09:05:07 avatar 2, ready: 3600 ms long, held 451 ms of 450 ms, first picture after 1021 ms, sound after 460 ms, '
      + 'pictures 45 came, 6 ready, 3 shown, 42 too late, nothing to show in 180 of 200 looks',
      '09:05:07 avatar gone, failed: 3600 ms long, held 451 ms of 450 ms, first picture after none, sound after none, without the face',
    ]) expect(text.split('\n')).toContain(line)
  })

  it('keeps the last thirty sentences, and says so when there is nothing to say', () => {
    const report = createFaceReport(() => new Date())
    const empty = report.text({ ...HEAD, chip: '', full: undefined, times: null, view: { state: 'off', second: null, third: null } })
    expect(empty).toContain('face engine: off, every picture is drawn\n')
    expect(empty).toContain('chip of the page: not known\n')
    expect(empty).toContain('takes not measured\n')
    expect(empty.split('\n').filter(line => line === 'none')).toHaveLength(2)
    for (let at = 0; at < 100; at += 1) report.sentence({ ...LATE, lengthMs: at })
    const kept = report.text(HEAD).split('\n').filter(line => line.includes('avatar 2'))
    expect([kept.length, kept.at(0)?.includes(' 70 ms long'), kept.at(-1)?.includes(' 99 ms long')]).toEqual([30, true, true])
  })

  it('is copied with a press, holds no name, and is sent to nobody', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    await open()
    unfold('Lip pictures, full screen')
    faceReport.sentence(LATE)
    const before = asked.length
    fireEvent.click(screen.getByRole('button', { name: 'Copy lip report' }))
    await settle()
    expect(screen.getByRole('button', { name: 'Copied' })).not.toBeNull()
    expect(copied).toHaveLength(1)
    expect(copied[0]).toContain('avatar 2, ready: 3600 ms long')
    expect(copied[0]).not.toMatch(/nova/i)
    expect(asked).toHaveLength(before)
  })

  it('has no button where the page may not use the clipboard', async () => {
    Reflect.deleteProperty(navigator, 'clipboard')
    await open()
    unfold('Lip pictures, full screen')
    expect(choice()).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy lip report' })).toBeNull()
  })
})
