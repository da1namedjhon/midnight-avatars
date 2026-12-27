// @vitest-environment jsdom
// The face box, the button that brings it back, and the settings, against a server
// the test plays. What is drawn on the canvas has its own spec; there is no WebGL
// here, so what shows is the plain picture, which is what a browser without it gets.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSetup, offerSetup, useSetupView } from '../../page/setup/setup-view.ts'
import { setPanel } from '../../page/shell.tsx'
import { deskRoom } from '../../page/voice-desk-room.ts'
import { followPiece, openFace, pageFace } from '../../page/voice-face.ts'
import type { FacePiece } from '../../page/voice-face.ts'
import { VoiceFacePlace } from '../../page/VoiceFace.tsx'
import { VoiceFaceSettings } from '../../page/VoiceFaceSettings.tsx'
import { encodeWav } from '../../page/voice-local.ts'

const FACE = { id: 'aaaaaaaaaaaa', kind: 'image', width: 768, height: 768, frames: 1 }
const OTHER = { ...FACE, id: 'bbbbbbbbbbbb' }

/** What the server holds, and what it was asked. */
let held: Record<string, unknown>
let asked: { readonly line: string; readonly body: unknown }[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
let refusal: string
let close: () => void

const record = (header: object): Uint8Array<ArrayBuffer> => {
  const text = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(8 + text.length)
  new DataView(bytes.buffer).setUint32(0, text.length, true)
  bytes.set(text, 8)
  return bytes
}
const say = async (state: string, message = ''): Promise<void> => {
  await act(async () => {
    const face = (held['faces'] as { id: string }[]).find(one => one.id === held['selected']) ?? null
    stream?.enqueue(record({ type: 'state', shown: held['shown'], state, message, setup: held['setup'], face }))
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  })
}
const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }) }
const lines = (): string[] => asked.map(one => one.line)

function answer(url: string, init?: RequestInit): Response {
  asked.push({ line: `${init?.method ?? 'GET'} ${url}`, body: init?.body })
  if (url === '/voice-face/stream') {
    const body = new ReadableStream<Uint8Array>({ start: (to) => { stream = to } })
    init?.signal?.addEventListener('abort', () => { stream = null })
    return new Response(body)
  }
  if (refusal !== '' && init?.method === 'POST') return Response.json({ error: refusal }, { status: 409 })
  const sent = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
  if (url === '/voice-face/show') held = { ...held, shown: sent['shown'] }
  if (url === '/voice-face/select') held = { ...held, selected: sent['id'] }
  if (url === '/voice-face/delete') held = { ...held, faces: (held['faces'] as { id: string }[]).filter(one => one.id !== sent['id']) }
  if (url.startsWith('/voice-face/faces')) held = { ...held, preparing: 0 }
  return Response.json(held)
}

beforeEach(() => {
  setPanel('voice')
  held = { shown: true, state: 'off', message: '', selected: FACE.id, faces: [FACE, OTHER], preparing: null, problem: '' }
  asked = []
  stream = null
  refusal = ''
  close = () => undefined
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => Promise.resolve(answer(url.replace(/[?&]double=1&triple=1$/, ''), init))))
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
})

afterEach(async () => {
  cleanup()
  close()
  // The page's face is one for the whole file: leave it as it began.
  held = { ...held, shown: true, selected: FACE.id, faces: [FACE, OTHER] }
  refusal = ''
  await pageFace.show(true)
  vi.unstubAllGlobals()
  localStorage.clear()
})

const start = async (): Promise<void> => {
  act(() => { close = openFace() })
  await settle()
}
/** The place of the face, as the voice column has it. */
const place = (caption = ''): ReturnType<typeof render> => render(
  <VoiceFacePlace onSetUp={() => { asked.push({ line: 'set up', body: null }) }} status={<span>Listening</span>} caption={caption} />,
)

describe('the face box', () => {
  it('is not there without a session, and says while it loads that it does', async () => {
    place()
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    await start()
    await say('loading')
    expect(screen.getByRole('img', { name: 'The assistant’s face' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('The face is loading…')
    await say('ready')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each(['asleep', 'loading'])('says that the answer comes with the face when one waits for it, while it is %s', async (state) => {
    place()
    await start()
    await say(state)
    const says = (): string => screen.queryByRole('status')?.textContent ?? ''
    // One that sleeps is no news while there is nothing to say.
    expect(says()).toBe(state === 'asleep' ? '' : 'The face is loading…')
    let piece: FacePiece | undefined
    let heard = false
    await act(async () => {
      piece = followPiece(Promise.resolve(encodeWav(new Float32Array(8_000), 16_000)))
      void piece.wav.then(() => { heard = true })
      await Promise.resolve()
    })
    await settle()
    expect([says(), heard]).toEqual(['The face is loading. The answer comes with it.', false])
    act(() => { piece?.drop() })
    await settle()
    expect([says(), heard]).toEqual([state === 'asleep' ? '' : 'The face is loading…', true])
  })

  it('keeps nothing waiting while the page is not on show, which hides it', async () => {
    place()
    await start()
    await say('loading')
    let heard = 0
    const follow = async (): Promise<FacePiece> => {
      const piece = followPiece(Promise.resolve(encodeWav(new Float32Array(8_000), 16_000)))
      void piece.wav.then(() => { heard += 1 })
      await settle()
      return piece
    }
    const first = await follow()
    expect(heard).toBe(0)
    act(() => { setPanel('none') })
    await settle()
    expect(heard).toBe(1)
    const second = await follow()
    expect(heard).toBe(2)
    act(() => { setPanel('voice') })
    const third = await follow()
    expect(heard).toBe(2)
    act(() => { for (const piece of [first, second, third]) piece.drop() })
  })

  it('goes at once with Hide face, and comes back with Show face', async () => {
    place()
    await start()
    await say('ready')
    fireEvent.click(screen.getByRole('button', { name: 'Hide face' }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(stream).toBeNull()
    await settle()
    expect(lines().at(-1)).toBe('POST /voice-face/show')

    fireEvent.click(screen.getByRole('button', { name: 'Show face' }))
    expect(screen.getByRole('status').textContent).toBe('The face is loading…')
    await settle()
    expect(stream).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Show face' })).toBeNull()
  })

  it('leaves one line with the state while it is hidden, and where no face was ever added', async () => {
    const { container } = place()
    expect(container.textContent).toBe('Listening')
    await start()
    for (const state of ['loading', 'ready', 'failed']) {
      await say(state)
      expect(screen.getByRole('img')).toBeTruthy()
      expect(container.textContent).toContain('Listening')
    }
    await act(() => pageFace.show(false))
    expect(container.textContent).toBe('ListeningShow face')
    await act(() => pageFace.show(true))
    expect(screen.getByRole('img')).toBeTruthy()
    act(() => { close() })
    expect(container.textContent).toBe('Listening')

    held = { ...held, shown: false, selected: '', faces: [] }
    await start()
    expect(container.textContent).toBe('Listening')
  })

  it('moves the keyboard between Hide face and Show face, which take each other’s place', async () => {
    place()
    await start()
    await say('ready')
    for (const [from, to] of [['Hide face', 'Show face'], ['Show face', 'Hide face']] as const) {
      const button = screen.getByRole('button', { name: from })
      button.focus()
      fireEvent.click(button)
      await settle()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: to }))
    }
  })

  it('has the sentence being spoken on it, and none while it is hidden', async () => {
    const { container } = place('The tests are green.')
    await start()
    await say('ready')
    expect(container.querySelector('p')?.textContent).toBe('The tests are green.')
    await act(() => pageFace.show(false))
    expect(container.textContent).toBe('ListeningShow face')
  })

  it('says why it is not there, and tries again when asked', async () => {
    place()
    await start()
    await say('failed', 'The face service stopped.')
    expect(screen.getByRole('status').textContent).toContain('The face service stopped.')
    const before = lines().filter(line => line.endsWith('/stream')).length
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect(lines().filter(line => line === 'POST /voice-face/show')).toHaveLength(1)
    expect(lines().filter(line => line.endsWith('/stream'))).toHaveLength(before + 1)
  })

  it('asks for a computer-generated or drawn face while there is none', async () => {
    held = { ...held, selected: '', faces: [] }
    place()
    await start()
    await say('off')
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('There is no face yet. Add a computer-generated or drawn picture.')
    fireEvent.click(screen.getByRole('button', { name: 'Add a face' }))
    expect(lines()).toContain('set up')
  })
})

describe('before the setup has installed the face', () => {
  const LACKING = 'The face is not installed yet. The setup does that.'
  let isOpen = false
  function Watch(): null {
    isOpen = useSetupView().isOpen
    return null
  }
  const toSetup = (): HTMLElement | null => screen.queryByRole('button', { name: 'Open the setup' })

  // First, because a server that has shown its setup once has one from then on.
  it('has nothing to open where the server has no setup', async () => {
    held = { ...held, setup: LACKING }
    place()
    await start()
    await say('failed', LACKING)
    expect([screen.getByRole('status').textContent, toSetup()]).toEqual([LACKING, null])
  })

  it.each([['with an avatar', {}], ['without one', { selected: '', faces: [] }]])('says so in the place of the face, %s, and leads there', async (_, more) => {
    held = { ...held, ...more, setup: LACKING }
    place()
    render(<Watch />)
    await start()
    await say('failed', LACKING)
    act(offerSetup)
    expect(screen.getByRole('status').textContent).toBe(`${LACKING}Open the setup`)
    expect(screen.queryByRole('button', { name: /Try again|Add a face/ })).toBeNull()
    fireEvent.click(toSetup() as HTMLElement)
    expect(isOpen).toBe(true)
    act(closeSetup)
    held = { ...held, setup: '' }
    await say('loading')
    expect([screen.getByRole('status').textContent?.includes(LACKING), toSetup()]).toEqual([false, null])
  })

  it('says so in the line that stands on the PC for whoever has no avatar yet', async () => {
    held = { ...held, selected: '', faces: [], setup: LACKING }
    render(<VoiceFacePlace desk={deskRoom(900, 700, 0)} onSetUp={() => undefined} status={null} />)
    render(<Watch />)
    await start()
    await say('off')
    act(offerSetup)
    expect([screen.getByRole('status').textContent, screen.queryByRole('button', { name: 'Add a face' })]).toEqual([LACKING, null])
    fireEvent.click(toSetup() as HTMLElement)
    expect(isOpen).toBe(true)
    act(closeSetup)
    held = { ...held, setup: '' }
    await say('off')
    expect([toSetup(), screen.queryByText('There is no face yet.') === null, screen.queryByRole('button', { name: 'Add a face' }) === null]).toEqual([null, false, false])
  })

  it('says nothing of it while the face is hidden, and no more once the connection is lost', async () => {
    held = { ...held, setup: LACKING }
    place()
    await start()
    await say('failed', LACKING)
    act(() => { stream?.close() })
    await settle()
    expect(screen.getByRole('status').textContent).toBe('The face lost its connection.Try again')
    held = { ...held, shown: false }
    await act(() => pageFace.show(false))
    expect(screen.queryByText(LACKING)).toBeNull()
  })

  it('offers no way to add an avatar in the settings, but the way to the setup', async () => {
    held = { ...held, setup: LACKING }
    const onSetup = vi.fn()
    render(<VoiceFaceSettings engines={null} onSetup={onSetup} />)
    await settle()
    expect(screen.getByText(`${LACKING} No avatar can be added or drawn without it.`)).toBeTruthy()
    expect([screen.queryByRole('button', { name: /^Add an avatar/ }), screen.queryByLabelText('Picture or clip of the face')]).toEqual([null, null])
    fireEvent.click(toSetup() as HTMLElement)
    expect(onSetup).toHaveBeenCalledTimes(1)
  })
})

describe('the settings', () => {
  /** Open what is folded away, by how its line begins. */
  const unfold = (...lines: RegExp[]): void => { for (const name of lines) fireEvent.click(screen.getByRole('button', { name })) }

  it('offers nothing but a hint where the server has no faces', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }))))
    render(<VoiceFaceSettings engines={null} />)
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('The talking face is not loaded. Restart the app.')
    expect(screen.queryByRole('checkbox')).toBeNull()
    unfold(/^Full screen$/)
    expect(screen.getAllByRole<HTMLButtonElement>('button').map(one => [one.textContent, one.disabled]))
      .toEqual([['Full screen', false], ['Fill page', true]])
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => Promise.resolve(answer(url.replace(/[?&]double=1&triple=1$/, ''), init))))
  })

  it('have no switch for the face, which has its buttons', async () => {
    render(<VoiceFaceSettings engines={null} />)
    await settle()
    expect(screen.queryByRole('checkbox', { name: /talking face/ })).toBeNull()
  })

  it('take a picture only after the user said it is no real person, and ask that each time', async () => {
    render(<VoiceFaceSettings engines={null} />)
    await settle()
    unfold(/^Add an avatar/)
    const add = screen.getByRole<HTMLButtonElement>('button', { name: 'Add a face…' })
    const word = screen.getByRole<HTMLInputElement>('checkbox', { name: /computer-generated or drawn, not a real person/ })
    const input = screen.getByLabelText<HTMLInputElement>('Picture or clip of the face')
    const picture = new File(['x'], 'my holiday.png', { type: 'image/png' })
    expect(add.disabled).toBe(true)
    fireEvent.change(input, { target: { files: [picture] } })
    await settle()
    expect(lines().some(line => line.includes('/faces'))).toBe(false)

    fireEvent.click(word)
    expect(add.disabled).toBe(false)
    fireEvent.change(input, { target: { files: [picture] } })
    await settle()
    const upload = asked.find(one => one.line.includes('/faces'))
    expect(upload).toEqual({ line: 'POST /voice-face/faces?generated=yes', body: picture })
    // Its name goes nowhere.
    expect(lines().join()).not.toContain('holiday')
    expect(screen.getByRole('progressbar', { name: 'Preparing the face' })).toBeTruthy()

    held = { ...held, preparing: null }
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 1_050) }) })
    expect(screen.queryByRole('progressbar')).toBeNull()
    unfold(/^Add an avatar/)
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /not a real person/ }).checked).toBe(false)
  })

  it('say why a face could not be prepared, and why a request was refused', async () => {
    held = { ...held, problem: 'No face was found in the picture.' }
    render(<VoiceFaceSettings engines={null} />)
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('No face was found in the picture.')
    refusal = 'Another face is still being prepared.'
    fireEvent.click(screen.getByRole('button', { name: 'Face 2' }))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('Another face is still being prepared.')
  })

  it('change the face in the middle of a reply, and the new one is sent what has not been heard yet', async () => {
    const spoken = (): string[] => lines().filter(line => line.startsWith('POST /voice-face/speak'))
    place()
    await start()
    await say('ready')
    render(<VoiceFaceSettings engines={null} />)
    await settle()
    const piece = followPiece(Promise.resolve(encodeWav(new Float32Array(8_000), 16_000)))
    await settle()
    expect(spoken()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Face 2' }))
    await settle()
    expect(pageFace.view().face?.id).toBe(OTHER.id)
    await say('off')
    await say('loading')
    expect(spoken()).toHaveLength(1)
    await say('ready')
    expect(spoken()).toHaveLength(2)
    expect(new Set(spoken()).size).toBe(2)
    piece.drop()
  })

  it('change the face, and delete one only on the second press', async () => {
    render(<VoiceFaceSettings engines={null} />)
    await settle()
    expect(screen.getByRole('button', { name: 'Face 1' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Face 2' }))
    await settle()
    expect(screen.getByRole('button', { name: 'Face 2' }).getAttribute('aria-pressed')).toBe('true')

    unfold(/^Edit avatars/)
    fireEvent.click(within(screen.getByRole('list', { name: 'What is set for each avatar' })).getByRole('button', { name: /^Face 1/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete face 1' }))
    await settle()
    expect(held['faces']).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Delete face 1 for good' }))
    await settle()
    expect(held['faces']).toEqual([OTHER])
  })
})
