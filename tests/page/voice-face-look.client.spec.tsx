// @vitest-environment jsdom
// The name, the voice, the effect and the persona of each face in the voice settings,
// against a server the test plays: what the lists hold and are called,
// that a choice is saved at once and only as far as it was made, that a text is saved when its
// field is left and is not lost, and what is said while the voice of a face does not count.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pageFace } from '../../page/voice-face.ts'
import type { VoiceStatus } from '../../page/voice-local.ts'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'

const RED = { id: 'red', kind: 'image', width: 640, height: 640, frames: 1, voice: '', effect: '', persona: '' }
const BLUE = { ...RED, id: 'blue', voice: 'bf_emma', effect: 'snow' }
const ENGINES: VoiceStatus = { stt: true, tts: true, voices: ['af_heart', 'bf_emma'], ttsVoice: 'af_heart' }
const ONLY_LOCAL = /own voice is for the local voice only/

let faces: Record<string, unknown>[]
let sent: string[]
let refusal: string
/** The answer to a choice comes when this resolves. */
let answers: Promise<void>

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (init?.method === 'POST') {
    sent.push(`${url} ${init.body as string}`)
    await answers
    if (refusal !== '') return Response.json({ error: refusal }, { status: 500 })
    const { id, ...look } = JSON.parse(init.body as string) as Record<string, unknown>
    faces = faces.map(face => face['id'] === id ? { ...face, ...look } : face)
  }
  return Response.json({ shown: true, state: 'off', message: '', selected: RED.id, faces, preparing: null, problem: '' })
}

beforeEach(() => {
  faces = [RED, BLUE]
  sent = []
  refusal = ''
  answers = Promise.resolve()
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => answer(url.replace(/[?&]double=1&triple=1$/, ''), init)))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) }) }
const open = async (engines: VoiceStatus | null = ENGINES): Promise<void> => {
  render(<VoiceFaceSettings engines={engines} />)
  await settle()
  if (faces.length === 0) return
  // Everything about an avatar is in a fold of its own, and all of them in one.
  fireEvent.click(screen.getByRole('button', { name: /^Edit avatars/ }))
  for (const one of within(screen.getByRole('list', { name: 'What is set for each avatar' })).getAllByRole('button')) fireEvent.click(one)
}
const list = (name: string): HTMLSelectElement => screen.getByRole<HTMLSelectElement>('combobox', { name })
const choices = (name: string): (string | null)[] => [...list(name).options].map(option => option.textContent)
const pick = (name: string, value: string): void => { fireEvent.change(list(name), { target: { value } }) }

describe('the lists of a face', () => {
  it('name the face, and offer the default and the voices of the host, and no effect and each effect', async () => {
    await open()
    expect(choices('Voice of face 1')).toEqual(['Default', 'af_heart', 'bf_emma'])
    expect(choices('Effect of face 2')).toEqual(['None', 'Embers', 'Rain', 'Snow', 'Gold dust'])
    expect(['Voice of face 1', 'Effect of face 1', 'Voice of face 2', 'Effect of face 2'].map(name => list(name).value))
      .toEqual(['', '', 'bf_emma', 'snow'])
    expect(screen.queryByText(ONLY_LOCAL)).toBeNull()
  })

  it('save a choice at once, for a face that need not be the one in use, and nothing else of it', async () => {
    await open()
    pick('Voice of face 2', 'af_heart')
    await settle()
    pick('Effect of face 1', 'gold')
    await settle()
    pick('Voice of face 2', '')
    await settle()
    expect(sent).toEqual([
      '/voice-face/look {"id":"blue","voice":"af_heart"}',
      '/voice-face/look {"id":"red","effect":"gold"}',
      '/voice-face/look {"id":"blue","voice":""}',
    ])
    expect(['Voice of face 1', 'Effect of face 1', 'Voice of face 2', 'Effect of face 2'].map(name => list(name).value))
      .toEqual(['', 'gold', '', 'snow'])
  })

  it('have the voice of the face in use spoken with from then on', async () => {
    await open()
    pick('Voice of face 1', 'bf_emma')
    await settle()
    expect(await pageFace.voice()).toBe('bf_emma')
  })

  it('save one choice after the other, and stay as they are to be used meanwhile', async () => {
    const held = Promise.withResolvers<undefined>()
    answers = held.promise
    await open()
    pick('Voice of face 1', 'af_heart')
    await settle()
    expect(list('Voice of face 1').disabled).toBe(false)
    pick('Voice of face 1', 'bf_emma')
    await settle()
    expect(sent).toHaveLength(1)
    held.resolve(undefined)
    await settle()
    expect(sent).toHaveLength(2)
    expect(list('Voice of face 1').value).toBe('bf_emma')
  })

  it('go back to what is saved, with the reason, when a choice could not be, and take the next one', async () => {
    await open()
    refusal = 'The disk is full.'
    pick('Effect of face 2', 'rain')
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('The disk is full.')
    expect(list('Effect of face 2').value).toBe('snow')
    refusal = ''
    pick('Effect of face 2', 'rain')
    await settle()
    expect([screen.queryByRole('alert'), list('Effect of face 2').value]).toEqual([null, 'rain'])
  })
})

describe('the voice of a face', () => {
  it('stays in the list when the host no longer has it', async () => {
    faces = [{ ...RED, voice: 'xx_gone' }]
    await open()
    expect([list('Voice of face 1').value, choices('Voice of face 1')]).toEqual(['xx_gone', ['Default', 'af_heart', 'bf_emma', 'xx_gone (not available)']])
  })

  it.each([
    ['the browser speaks', ENGINES, 'browser', 'the browser’s voice is in use'],
    ['the host has none ready', { ...ENGINES, tts: false, voices: [] }, 'local', 'that is not ready'],
  ])('is said to be for the local voice when %s', async (_when, engines, tts, why) => {
    localStorage.setItem('voice.settings', JSON.stringify({ tts }))
    await open(engines)
    const hint = screen.getByText(ONLY_LOCAL)
    expect(hint.textContent).toContain(why)
    expect(list('Voice of face 2').getAttribute('aria-describedby')).toBe(hint.id)
    expect(list('Effect of face 2').getAttribute('aria-describedby')).toBeNull()
    // It can be chosen all the same, and shows what is saved.
    expect([list('Voice of face 2').value, list('Voice of face 2').disabled]).toEqual(['bf_emma', false])
  })

  it('is shown without a word of that before the host has answered', async () => {
    await open(null)
    expect(choices('Voice of face 2')).toEqual(['Default', 'bf_emma'])
    expect(screen.queryByText(ONLY_LOCAL)).toBeNull()
  })
})

describe('the persona of a face', () => {
  const field = (name = 'Persona of face 1'): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>('textbox', { name })
  const type = (value: string, name?: string): void => { fireEvent.change(field(name), { target: { value } }) }
  const leave = (name?: string): void => { fireEvent.blur(field(name)) }

  it('is shown for each face, with a word on what belongs there and no room for more than counts', async () => {
    faces = [RED, { ...BLUE, persona: 'An old sea captain.\nSlow and dry.' }]
    await open()
    expect([field().value, field('Persona of face 2').value]).toEqual(['', 'An old sea captain.\nSlow and dry.'])
    expect([field().placeholder, field().maxLength]).toEqual(['Who they are, how they talk, one quirk', 600])
  })

  it('is not there with a server that knows of none', async () => {
    faces = [{ ...RED, persona: undefined }]
    await open()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(list('Voice of face 1').value).toBe('')
  })

  it('is saved once, when the field is left, and nothing else with it', async () => {
    await open()
    type('A desert')
    type('A desert nomad.')
    await settle()
    expect(sent).toEqual([])
    leave()
    // Closed with Escape, the field is left and gone right after.
    cleanup()
    await settle()
    expect(sent).toEqual(['/voice-face/look {"id":"red","persona":"A desert nomad."}'])
  })

  it('is saved when the settings are closed without the field being left, and not when nothing was typed', async () => {
    await open()
    cleanup()
    expect(sent).toEqual([])
    await open()
    type('A jungle queen.', 'Persona of face 2')
    cleanup()
    await settle()
    expect(sent).toEqual(['/voice-face/look {"id":"blue","persona":"A jungle queen."}'])
  })

  it('sends nothing for a field that is left as it was', async () => {
    faces = [{ ...RED, persona: 'A captain.' }]
    await open()
    leave()
    type('A captain!')
    type('A captain.')
    leave()
    await settle()
    expect([sent, field().value]).toEqual([[], 'A captain.'])
  })

  it('shows what the server has made of it, and can be emptied', async () => {
    await open()
    type('  A captain.  ')
    faces = [{ ...RED, persona: 'A captain.' }]
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      if (init?.body !== undefined) sent.push(init.body as string)
      return Promise.resolve(Response.json({ faces, selected: RED.id }))
    }))
    leave()
    await settle()
    expect(field().value).toBe('A captain.')
    faces = [{ ...RED, persona: '' }]
    type('')
    leave()
    await settle()
    expect([field().value, sent.at(-1)]).toEqual(['', '{"id":"red","persona":""}'])
  })

  it('stays in the field when it could not be saved, with the reason, and is sent again the next time', async () => {
    await open()
    refusal = 'The disk is full.'
    type('A captain.')
    leave()
    await settle()
    expect([screen.getByRole('alert').textContent, field().value]).toEqual(['The disk is full.', 'A captain.'])
    refusal = ''
    leave()
    await settle()
    expect([screen.queryByRole('alert'), field().value, sent.length]).toEqual([null, 'A captain.', 2])
  })

  it('keeps what is typed while the text before it is on its way', async () => {
    const held = Promise.withResolvers<undefined>()
    answers = held.promise
    await open()
    type('One.')
    leave()
    await settle()
    type('One. Two.')
    leave()
    type('One. Two. Three.')
    held.resolve(undefined)
    await settle()
    expect([field().value, sent]).toEqual(['One. Two. Three.', [
      '/voice-face/look {"id":"red","persona":"One."}', '/voice-face/look {"id":"red","persona":"One. Two."}',
    ]])
    leave()
    await settle()
    expect(sent.at(-1)).toBe('/voice-face/look {"id":"red","persona":"One. Two. Three."}')
    expect(field().value).toBe('One. Two. Three.')
  })
})

describe('the name of a face', () => {
  const NOVA = { ...RED, name: 'Nova', colour: '#ff8f45' }
  /** Its label has the name that is saved. */
  const field = (saved = 'Nova'): HTMLInputElement => screen.getByRole<HTMLInputElement>('textbox', { name: `Name of ${saved}` })
  const type = (value: string, saved?: string): void => { fireEvent.change(field(saved), { target: { value } }) }

  beforeEach(() => { faces = [NOVA, { ...BLUE, name: 'Eve', colour: '#b5e0ff' }] })

  it('is what the server has, under its label, in a line of at most 20 characters', async () => {
    await open()
    expect([field().value, field('Eve').value, field().maxLength, field().type]).toEqual(['Nova', 'Eve', 20, 'text'])
    expect(screen.getAllByText('Name')).toHaveLength(2)
  })

  it('is saved when the field is left and with Enter, once, and nothing else of the face', async () => {
    await open()
    type('Zoë de la Cruz')
    expect(sent).toEqual([])
    fireEvent.keyDown(field(), { key: 'Enter' })
    fireEvent.blur(field())
    await settle()
    type('Ada', 'Zoë de la Cruz')
    fireEvent.blur(field('Zoë de la Cruz'))
    await settle()
    expect(sent).toEqual(['/voice-face/look {"id":"red","name":"Zoë de la Cruz"}', '/voice-face/look {"id":"red","name":"Ada"}'])
    expect([field('Ada').value, list('Voice of Ada').value]).toEqual(['Ada', ''])
  })

  it('is the one it came with again once the field is emptied', async () => {
    await open()
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      if (init?.body !== undefined) sent.push(init.body as string)
      return Promise.resolve(Response.json({ faces: [{ ...NOVA, name: 'Bryn' }], selected: RED.id }))
    }))
    type('')
    fireEvent.blur(field())
    await settle()
    expect([sent, field('Bryn').value]).toEqual([['{"id":"red","name":""}'], 'Bryn'])
  })

  it('stays in the field with the reason when the server refuses it', async () => {
    await open()
    refusal = 'A name has at most 20 characters'
    type('<b>')
    fireEvent.blur(field())
    await settle()
    expect([screen.getByRole('alert').textContent, field().value]).toEqual(['A name has at most 20 characters', '<b>'])
  })

  it('is not asked for by a server that knows of none', async () => {
    faces = [RED]
    await open()
    expect(screen.queryByRole('textbox', { name: /^Name/ })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Persona of face 1' })).toBeTruthy()
  })
})
