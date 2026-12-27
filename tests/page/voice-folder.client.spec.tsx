// @vitest-environment jsdom
// The question for the folder Claude Code works in, which comes where the message of a failed start would be.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceFolder } from '../../page/VoiceFolder.tsx'

const { startLiveVoice } = vi.hoisted(() => ({ startLiveVoice: vi.fn(() => Promise.resolve()) }))
vi.mock('../../page/voice-live.ts', () => ({ startLiveVoice }))

/** What the server answers next, and what it was sent. */
let answer: () => Promise<Response>
let sent: unknown[]
/** What comes of the window of Windows, and in which folders it was opened. */
let browsed: () => Promise<Response>
let began: string[]
const json = (body: unknown, status = 200) => () => Promise.resolve(new Response(JSON.stringify(body), { status }))

beforeEach(() => {
  sent = []
  began = []
  startLiveVoice.mockClear()
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url === '/app/folder') {
      began.push((JSON.parse(String(init?.body)) as { from: string }).from)
      return browsed()
    }
    expect(url).toBe('/app/settings')
    if (init !== undefined) sent.push(JSON.parse(String(init.body)))
    return answer()
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const settle = async (run: () => void = () => undefined): Promise<void> => {
  await act(async () => {
    run()
    await new Promise((resolve) => { setTimeout(resolve, 0) })
  })
}
const show = async (): Promise<void> => {
  await settle(() => { render(<VoiceFolder><p>the message</p></VoiceFolder>) })
}
const field = (): HTMLInputElement => screen.getByLabelText('Which folder may Claude Code work in?')
const button = (): HTMLButtonElement => screen.getByRole('button', { name: /Save|Starting/ })
const browse = (): HTMLButtonElement => screen.getByRole('button', { name: /Browse/ })
const hint = (): string | null | undefined => document.querySelector('[aria-live]')?.textContent
const box = (): HTMLInputElement => screen.getByRole('checkbox')

describe('the question for the work folder', () => {
  it('leaves the message alone while there is a folder, or no answer', async () => {
    for (const next of [json({ workFolder: 'C:\\a' }), json({ error: 'no' }, 403), () => Promise.reject(new Error('refused'))]) {
      answer = next
      await show()
      expect(screen.getByText('the message')).toBeTruthy()
      expect(screen.queryByRole('textbox')).toBeNull()
      cleanup()
    }
  })

  it('takes its place while there is none, and has the keyboard', async () => {
    answer = json({ workFolder: '', workFolderProblem: 'No folder has been chosen yet.' })
    await show()
    expect(screen.queryByText('the message')).toBeNull()
    expect(document.activeElement).toBe(field())
    expect(button().disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toBe('')
  })

  it('has the folder saved, and then starts voice', async () => {
    answer = json({ workFolder: '', workFolderProblem: 'x' })
    await show()
    fireEvent.change(field(), { target: { value: '"C:\\Users\\me\\my game"' } })
    answer = json({ workFolder: 'C:\\Users\\me\\my game' })
    await settle(() => { fireEvent.click(button()) })
    expect(sent).toEqual([{ workFolder: '"C:\\Users\\me\\my game"', trustedFolder: '' }])
    expect(startLiveVoice).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('lets them choose it in a window of Windows, which only fills the field', async () => {
    answer = json({ workFolder: 'C:\\old', workFolderProblem: 'x', trustedFolder: 'C:\\old' })
    await show()
    const { promise, resolve } = Promise.withResolvers<Response>()
    browsed = () => promise
    await settle(() => { fireEvent.click(browse()) })
    expect([began, button().disabled, hint()]).toEqual([['C:\\old'], true, 'Choose the folder in the window that Windows has opened, and press OK there.'])
    await settle(() => { fireEvent.click(browse()) })
    expect(began).toHaveLength(1)
    await settle(() => { resolve(new Response(JSON.stringify({ folder: 'D:\\Spiele & [mehr]' }))) })
    expect([field().value, button().disabled, hint(), box().checked, sent]).toEqual(['D:\\Spiele & [mehr]', false, '', false, []])
  })

  it('keeps what is in the field when that window is closed or cannot be opened', async () => {
    answer = json({ workFolder: '', workFolderProblem: 'x' })
    await show()
    fireEvent.change(field(), { target: { value: 'C:\\typed' } })
    browsed = json({ folder: '' })
    await settle(() => { fireEvent.click(browse()) })
    expect([field().value, screen.getByRole('alert').textContent]).toEqual(['C:\\typed', ''])
    browsed = json({ error: 'The window is open already.' }, 409)
    await settle(() => { fireEvent.click(browse()) })
    expect([field().value, screen.getByRole('alert').textContent, button().disabled]).toEqual(['C:\\typed', 'The window is open already.', false])
  })

  it('has a box to say that they trust it, which nobody but them ticks and nothing depends on', async () => {
    answer = json({ workFolder: '', workFolderProblem: 'x' })
    await show()
    expect(box().closest('label')?.textContent).toBe('I trust what is in this folder. Claude Code follows instructions and settings it finds there.')
    expect(document.getElementById(box().getAttribute('aria-describedby') ?? '')?.textContent).toContain('only where there is no terminal')
    fireEvent.change(field(), { target: { value: 'C:\\work' } })
    expect([box().checked, button().disabled]).toEqual([false, false])
    fireEvent.click(box())
    // Said of this path, and not of the next one.
    fireEvent.change(field(), { target: { value: 'C:\\work2' } })
    expect(box().checked).toBe(false)
    fireEvent.click(box())
    answer = json({ workFolder: 'C:\\work2', trustedFolder: 'C:\\work2' })
    await settle(() => { fireEvent.click(button()) })
    expect(sent).toEqual([{ workFolder: 'C:\\work2', trustedFolder: 'C:\\work2' }])
  })

  it('shows what they have said of the folder before, as long as it is that one, and lets them take it back', async () => {
    answer = json({ workFolder: 'D:\\gone', workFolderProblem: 'There is no folder D:\\gone.', trustedFolder: 'D:\\gone' })
    await show()
    expect(box().checked).toBe(true)
    fireEvent.change(field(), { target: { value: 'D:\\other' } })
    expect(box().checked).toBe(false)
    fireEvent.change(field(), { target: { value: 'D:\\gone' } })
    expect(box().checked).toBe(true)
    fireEvent.click(box())
    expect(box().checked).toBe(false)
    answer = json({ workFolder: 'D:\\gone', trustedFolder: '' })
    await settle(() => { fireEvent.click(button()) })
    expect(sent).toEqual([{ workFolder: 'D:\\gone', trustedFolder: '' }])
  })

  it('says what is wrong with a folder, keeps what was typed, and starts nothing', async () => {
    answer = json({ workFolder: 'D:\\gone', workFolderProblem: 'There is no folder D:\\gone.' })
    await show()
    expect(field().value).toBe('D:\\gone')
    expect(screen.getByRole('alert').textContent).toContain('D:\\gone')
    answer = json({ error: 'There is no folder D:\\gone.' }, 400)
    await settle(() => { fireEvent.click(button()) })
    expect(screen.getByRole('alert').textContent).toBe('There is no folder D:\\gone.')
    expect([field().value, button().disabled, startLiveVoice.mock.calls.length]).toEqual(['D:\\gone', false, 0])
    answer = () => Promise.reject(new TypeError('Failed to fetch'))
    await settle(() => { fireEvent.click(button()) })
    expect(screen.getByRole('alert').textContent).toContain('does not answer')
  })
})
