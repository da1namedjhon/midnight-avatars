// @vitest-environment jsdom
// The story and the diary of each face and the text about the user in the voice settings, against a
// server the test plays: that they are fetched only when they are opened, saved with the button and
// when the settings are closed, cleared only after a second press, and what happens to what was typed
// when the file was changed meanwhile or nothing answers.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'

const RED = { id: 'red', kind: 'image', width: 640, height: 640, frames: 1, voice: '', effect: '', persona: '', name: 'Ann', colour: '#aabbcc' }
const FACES = [RED, { ...RED, id: 'blue', name: 'Bo' }]
const CHANGED = /The file was changed since you opened this\./

let remembers: boolean | undefined
/** The files of the server, by what a request calls them. */
let files: Record<string, string>
let sent: string[]
/** What the server refuses the next requests about a text with; undefined for nothing. */
let refusal: { status: number; error: string } | undefined
let gone: boolean

const fileOf = (id: unknown, name: string): string => typeof id === 'string' ? `${id}/${name}` : name
const versionOf = (key: string): string => `v:${files[key] ?? ''}`

function answer(url: string, init?: RequestInit): Response {
  const { pathname, searchParams } = new URL(url, 'http://x')
  if (pathname === '/voice-face/file') {
    if (gone) throw new TypeError('fetch failed')
    sent.push(`GET ${searchParams.toString()}`)
    const key = fileOf(searchParams.get('id') ?? undefined, searchParams.get('name') ?? '')
    return Response.json({ text: files[key] ?? '', version: versionOf(key) })
  }
  if (init?.method === 'POST') {
    if (gone) throw new TypeError('fetch failed')
    sent.push(`POST ${init.body as string}`)
    if (refusal !== undefined) return Response.json({ error: refusal.error }, { status: refusal.status })
    const { id, clear, version, ...texts } = JSON.parse(init.body as string) as Record<string, string>
    if (clear !== undefined) files[fileOf(id, clear)] = ''
    for (const [name, text] of Object.entries(texts)) {
      const key = fileOf(id, name)
      if (version !== versionOf(key)) return Response.json({ error: 'changed' }, { status: 409 })
      files[key] = text
    }
  }
  return Response.json({ shown: true, remembers, state: 'off', message: '', selected: RED.id, faces: FACES, preparing: null, problem: '' })
}

beforeEach(() => {
  remembers = true
  files = { 'red/story': '## Habits\nCounts gulls.', 'user': 'Builds kites.' }
  sent = []
  refusal = undefined
  gone = false
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => answer(url, init)))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }) }
const show = async (): Promise<ReturnType<typeof render>> => {
  const page = render(<VoiceFaceSettings engines={null} />)
  await settle()
  // Everything about an avatar is in a fold of its own, and all of them in one.
  fireEvent.click(screen.getByRole('button', { name: /^Edit avatars/ }))
  for (const one of within(screen.getByRole('list', { name: 'What is set for each avatar' })).getAllByRole('button')) fireEvent.click(one)
  return page
}
const title = (label: string): HTMLElement => screen.getByLabelText(label, { selector: 'summary' })
/** Open or close one of the texts. */
const fold = async (label: string): Promise<void> => {
  fireEvent.click(title(label))
  await settle()
}
const field = (label: string): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>('textbox', { name: label })
const type = (label: string, value: string): void => { fireEvent.change(field(label), { target: { value } }) }
const button = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name })
const press = async (name: string): Promise<void> => {
  fireEvent.click(button(name))
  await settle()
}

describe('the story, the diary and the text about the user', () => {
  it('are folded, each with its name, and nothing of them is fetched before one is opened', async () => {
    await show()
    expect([...document.querySelectorAll('details > summary')].map(one => one.getAttribute('aria-label')))
      .toEqual(['Story of Ann', 'Diary of Ann', 'Story of Bo', 'Diary of Bo', 'About you'])
    expect(sent).toEqual([])
    await fold('Story of Ann')
    await fold('About you')
    expect(sent).toEqual(['GET id=red&name=story', 'GET name=user'])
    expect([field('Story of Ann').value, field('About you').value]).toEqual(['## Habits\nCounts gulls.', 'Builds kites.'])
    expect([field('Story of Ann').maxLength, button('Save Story of Ann').disabled]).toEqual([8192, true])
    await fold('Diary of Bo')
    expect([field('Diary of Bo').value, field('Diary of Bo').maxLength]).toEqual(['', 65_536])
  })

  it('are absent with a server that does not know of them, and the deletion of a face says nothing of them', async () => {
    remembers = undefined
    await show()
    expect(document.querySelectorAll('details')).toHaveLength(0)
    await press('Delete Ann')
    expect(button('Delete Ann for good').textContent).toBe('Delete for good')
  })

  it('are saved with the button, with the version they were made from, and shown as the server has them then', async () => {
    await show()
    await fold('Story of Ann')
    type('Story of Ann', '## Habits\nCounts geese.')
    fireEvent.blur(field('Story of Ann'))
    await settle()
    expect(sent).toHaveLength(1)
    await press('Save Story of Ann')
    expect(sent.slice(1)).toEqual([
      'POST {"id":"red","story":"## Habits\\nCounts geese.","version":"v:## Habits\\nCounts gulls."}',
      'GET id=red&name=story',
    ])
    expect([field('Story of Ann').value, button('Save Story of Ann').disabled]).toEqual(['## Habits\nCounts geese.', true])
    expect(screen.getByText('Saved')).toBeTruthy()
    await fold('About you')
    type('About you', 'Sails.')
    expect(screen.queryAllByText('Saved')).toHaveLength(1)
    await press('Save About you')
    expect(sent.at(-2)).toBe('POST {"user":"Sails.","version":"v:Builds kites."}')
    type('About you', 'Sails and rows.')
    await press('Undo About you')
    expect([field('About you').value, screen.queryByRole('button', { name: 'Undo About you' })]).toEqual(['Sails.', null])
  })

  it('are saved when the settings are closed, and only when something was typed', async () => {
    const page = await show()
    await fold('Story of Ann')
    await fold('About you')
    type('Story of Ann', 'New.')
    type('About you', 'x')
    type('About you', 'Builds kites.')
    sent = []
    page.unmount()
    await settle()
    expect(sent).toEqual(['POST {"id":"red","story":"New.","version":"v:## Habits\\nCounts gulls."}'])
  })

  it('keep what is typed when one is folded, and read the file again when nothing is', async () => {
    await show()
    await fold('Diary of Ann')
    files['red/diary'] = '2024-05-01: The goat.'
    await fold('Diary of Ann')
    expect(screen.queryByRole('textbox', { name: 'Diary of Ann' })).toBeNull()
    await fold('Diary of Ann')
    expect(field('Diary of Ann').value).toBe('2024-05-01: The goat.')
    type('Diary of Ann', '2024-05-01: The camel.')
    await fold('Diary of Ann')
    await fold('Diary of Ann')
    expect([field('Diary of Ann').value, button('Save Diary of Ann').disabled]).toEqual(['2024-05-01: The camel.', false])
  })

  it('are not written over a file that was changed meanwhile without a word: then Save does it, and Undo shows the file', async () => {
    const page = await show()
    await fold('Story of Ann')
    for (const way of ['Undo', 'Save']) {
      type('Story of Ann', `Mine, ${way}.`)
      files['red/story'] = `By hand, ${way}.`
      await press('Save Story of Ann')
      expect(screen.getByRole('alert').textContent).toMatch(CHANGED)
      expect([files['red/story'], field('Story of Ann').value]).toEqual([`By hand, ${way}.`, `Mine, ${way}.`])
      await press(`${way} Story of Ann`)
      expect([screen.queryByRole('alert'), field('Story of Ann').value]).toEqual([null, way === 'Undo' ? 'By hand, Undo.' : 'Mine, Save.'])
    }
    expect(files['red/story']).toBe('Mine, Save.')
    // Closing the settings does not decide it.
    type('Story of Ann', 'Mine again.')
    files['red/story'] = 'By hand again.'
    await press('Save Story of Ann')
    page.unmount()
    await settle()
    expect(files['red/story']).toBe('By hand again.')
  })

  it('are cleared after a second press, and not when the button is left in between', async () => {
    await show()
    await fold('Story of Ann')
    await press('Clear Story of Ann')
    fireEvent.blur(button('Clear Story of Ann for good'))
    expect([button('Clear Story of Ann').textContent, files['red/story']]).toEqual(['Clear', '## Habits\nCounts gulls.'])
    type('Story of Ann', 'Typed.')
    await press('Clear Story of Ann')
    await press('Clear Story of Ann for good')
    expect(sent.at(-2)).toBe('POST {"id":"red","clear":"story"}')
    expect([field('Story of Ann').value, files['red/story']]).toEqual(['', ''])
    await fold('About you')
    await press('Clear About you')
    await press('Clear About you for good')
    expect(sent.at(-2)).toBe('POST {"clear":"user"}')
  })

  it('say why when one is refused or nothing answers, and keep what was typed', async () => {
    await show()
    await fold('Story of Ann')
    type('Story of Ann', 'Mine.')
    refusal = { status: 413, error: 'This text is too long.' }
    await press('Save Story of Ann')
    expect([screen.getByRole('alert').textContent, field('Story of Ann').value]).toEqual(['This text is too long.', 'Mine.'])
    refusal = undefined
    gone = true
    await press('Save Story of Ann')
    expect([screen.getByRole('alert').textContent, field('Story of Ann').value]).toEqual(['The app’s server did not answer', 'Mine.'])
    await fold('Diary of Ann')
    expect([screen.getAllByRole('alert').length, screen.queryByRole('textbox', { name: 'Diary of Ann' })]).toEqual([2, null])
    gone = false
    await fold('Diary of Ann')
    await fold('Diary of Ann')
    expect(field('Diary of Ann').value).toBe('')
    await press('Save Story of Ann')
    expect([screen.queryByRole('alert'), files['red/story']]).toEqual([null, 'Mine.'])
  })

  it('go with the face, which the last press says', async () => {
    await show()
    await press('Delete Bo')
    expect(button('Delete Bo for good, with its story and its diary').textContent).toBe('Delete for good, with its story and its diary')
    await press('Delete Bo for good, with its story and its diary')
    expect(sent.at(-1)).toBe('POST {"id":"blue"}')
  })
})
