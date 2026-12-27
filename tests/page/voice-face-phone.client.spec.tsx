// @vitest-environment jsdom
// The face on the page of a phone, against a server that the test plays: that a failure is tried again
// with one request, and what the box and the settings have in Light mode.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FacePiece } from '../../page/voice-face.ts'
import { encodeWav } from '../../page/voice-local.ts'

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => true, isRemoteHostname: () => true }))

const FACE = { id: 'aaaaaaaaaaaa', kind: 'image', width: 768, height: 768, frames: 1 }
const NO_LIGHT = 'This face has no small version for Light mode yet.'
/** What names the small files of the face, where it has some. */
const NAME = '0123456789abcdef'

/** What the server holds, and what it was asked. */
let held: Record<string, unknown>
let asked: string[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
/** Whether the server has a face for Light mode. */
let knowsLight: boolean
/** Resolves when the server answers what is not the stream. */
let answers: Promise<void>
let close: () => void

const record = (header: object): Uint8Array<ArrayBuffer> => {
  const text = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(8 + text.length)
  new DataView(bytes.buffer).setUint32(0, text.length, true)
  bytes.set(text, 8)
  return bytes
}
const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }) }
/** Report a state on the open stream. */
const say = async (state: string, message = '', face: object = FACE): Promise<void> => {
  stream?.enqueue(record({ type: 'state', shown: held['shown'], state, message, face }))
  await settle()
}
const shows = (): string[] => asked.filter(line => line.startsWith('POST /voice-face/show'))
const streams = (light = false): number => asked.filter(line => line === `GET /voice-face/stream${light ? '?light=1' : ''}`).length
const says = (): string => screen.queryByRole('status')?.textContent ?? ''

async function answer(url: string, init?: RequestInit): Promise<Response> {
  asked.push(`${init?.method ?? 'GET'} ${url}${typeof init?.body === 'string' ? ` ${init.body}` : ''}`)
  if (url.startsWith('/voice-face/stream')) {
    const body = new ReadableStream<Uint8Array>({
      start: (to) => {
        stream = to
        to.enqueue(record({ type: 'hello', stream: 's', ...knowsLight && url.endsWith('?light=1') ? { light: true } : {} }))
      },
    })
    init?.signal?.addEventListener('abort', () => { stream = null })
    return new Response(body)
  }
  await answers
  if (url.startsWith('/voice-face/show')) held = { ...held, ...JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as object }
  return Response.json(held)
}

/** The page's modules, loaded anew. */
const page = async (): Promise<{ start: () => Promise<void>; place: ReactElement; settings: ReactElement; follow: () => FacePiece }> => {
  const { followPiece, openFace } = await import('../../page/voice-face.ts')
  const { VoiceFacePlace } = await import('../../page/VoiceFace.tsx')
  const { VoiceFaceSettings } = await import('../../page/VoiceFaceSettings.tsx')
  const { setPanel } = await import('../../page/shell.tsx')
  act(() => { setPanel('voice') })
  return {
    start: async () => {
      act(() => { close = openFace() })
      await settle()
    },
    place: <VoiceFacePlace onSetUp={() => undefined} status={<span>Listening</span>} />,
    settings: <VoiceFaceSettings engines={null} />,
    follow: () => followPiece(Promise.resolve(encodeWav(new Float32Array(8_000), 16_000))),
  }
}

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  held = { shown: true, state: 'off', message: '', selected: FACE.id, faces: [FACE], preparing: null, problem: '' }
  asked = []
  stream = null
  knowsLight = true
  answers = Promise.resolve()
  close = () => undefined
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => answer(url.replace(/[?&]double=1&triple=1$/, ''), init)))
})

afterEach(() => {
  cleanup()
  act(() => { close() })
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('the box on the phone', () => {
  it('asks the server once to try again after a failure, and then listens anew', async () => {
    const { place, start } = await page()
    render(place)
    await start()
    await say('failed', 'The face service stopped.')
    expect(says()).toContain('The face service stopped.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect([shows(), streams()]).toEqual([['POST /voice-face/show {"shown":true}'], 2])
    await say('ready')
    expect([screen.queryByRole('img') !== null, says()]).toEqual([true, ''])
  })
})

describe('Light mode', () => {
  /** Turn it on or off, as its checkbox does. */
  const turn = async (lightMode: boolean): Promise<void> => {
    const { loadVoiceSettings, saveVoiceSettings } = await import('../../page/voice-settings.ts')
    act(() => { saveVoiceSettings(localStorage, { ...loadVoiceSettings(localStorage), lightMode }) })
    await settle()
  }
  const small = { ...FACE, light: NAME }
  /** The files of the face that were asked for, by script or by a picture in the page. */
  const files = (): string[] => [
    ...asked.filter(line => line.includes('/voice-face/file')).map(line => line.slice(4)), ...[...document.querySelectorAll('img')].map(one => one.getAttribute('src') ?? ''),
  ]
  const isSmall = (address: string): boolean => address.includes(`&light=${NAME}`)
  const hasFace = (): boolean => screen.queryByRole('img', { name: 'The assistant’s face' }) !== null

  it.each([true, false])('keeps the face, the small one, when it was on from the start: %s', async (fromStart) => {
    held = { ...held, faces: [small] }
    if (fromStart) await turn(true)
    const { place, start } = await page()
    render(place)
    await start()
    await say('ready', '', small)
    if (!fromStart) {
      expect([hasFace(), streams(), streams(true), files().some(isSmall)]).toEqual([true, 1, 0, false])
      asked = []
      await turn(true)
      await say('ready', '', small)
    }
    expect([hasFace(), says(), stream !== null, streams(), streams(true)]).toEqual([true, '', true, 0, 1])
    expect([files().length > 0, files().every(isSmall)]).toEqual([true, true])
    expect(screen.queryByRole('button', { name: 'Hide face' })).not.toBeNull()
    asked = []
    await turn(false)
    await say('ready', '', small)
    expect([hasFace(), streams(), streams(true), files().length > 0, files().some(isSmall)]).toEqual([true, 1, 0, true, false])
    expect(shows()).toEqual([])
  })

  it('hides and shows the face with one tap as always, and stays as it is itself', async () => {
    held = { ...held, faces: [small] }
    await turn(true)
    const { place, start } = await page()
    render(place)
    await start()
    await say('ready', '', small)
    fireEvent.click(screen.getByRole('button', { name: 'Hide face' }))
    await settle()
    expect([hasFace(), stream]).toEqual([false, null])
    asked = []
    await turn(false)
    await turn(true)
    expect([hasFace(), asked]).toEqual([false, []])
    fireEvent.click(screen.getByRole('button', { name: 'Show face' }))
    await settle()
    expect([hasFace(), stream !== null, streams(true)]).toEqual([true, true, 1])
  })

  it('leaves a face hidden that was hidden before', async () => {
    held = { ...held, shown: false }
    const { place, start } = await page()
    render(place)
    await start()
    await turn(true)
    expect([hasFace(), streams(), streams(true), files()]).toEqual([false, 0, 0, []])
    await turn(false)
    expect([streams(), screen.queryByRole('button', { name: 'Show face' }) !== null]).toEqual([0, true])
  })

  it('says that a face has no small version yet, fetches nothing large in its place, and has it once there is one', async () => {
    await turn(true)
    const { place, start, follow } = await page()
    render(place)
    await start()
    await say('ready')
    expect([says(), files(), hasFace()]).toEqual([NO_LIGHT, [], true])
    const piece = follow()
    await settle()
    expect(asked.filter(line => line.includes('/speak'))).toEqual([])
    piece.drop()
    await say('ready', '', small)
    expect([says(), files().length > 0, files().every(isSmall)]).toEqual(['', true, true])
  })

  it('follows another face that is chosen', async () => {
    held = { ...held, faces: [small] }
    await turn(true)
    const { place, start } = await page()
    render(place)
    await start()
    await say('ready', '', small)
    const other = { ...FACE, id: 'bbbbbbbbbbbb' }
    asked = []
    await say('loading', '', other)
    expect([says(), files()]).toEqual(['The face is loading…', []])
    await say('ready', '', other)
    expect([says(), files()]).toEqual([NO_LIGHT, []])
    await say('ready', '', { ...other, light: NAME })
    expect([says(), files().length > 0, files().every(one => isSmall(one) && one.includes(other.id))]).toEqual(['', true, true])
  })

  it('says what to do about a server that has none, and speaks without the face', async () => {
    knowsLight = false
    await turn(true)
    const { place, start, follow } = await page()
    render(place)
    await start()
    expect([says(), stream, files()]).toEqual(['Restart the app for the face in Light mode.Try again', null, []])
    const piece = follow()
    await expect(piece.wav).resolves.toBeInstanceOf(ArrayBuffer)
    piece.drop()
    await turn(false)
    await say('ready')
    expect([says(), hasFace(), streams()]).toEqual(['', true, 1])
  })

  it('shows the small pictures of the faces in the settings, and none in place of one that is not there', async () => {
    const other = { ...FACE, id: 'bbbbbbbbbbbb', kind: 'video', frames: 10, life: true }
    held = { ...held, faces: [{ ...FACE, light: '0123456789ab' }, other] }
    const { settings } = await page()
    const { container } = render(settings)
    await settle()
    // They are folded away at first.
    fireEvent.click(screen.getByRole('button', { name: /^(Movement|Full screen)/ }))
    const pictures = (): (string | null)[] => [...container.querySelectorAll('img')].map(one => one.getAttribute('src'))
    const moving = (): boolean => screen.queryByRole('checkbox', { name: 'Live movement' }) !== null
    const large = [FACE, other].map(({ id }) => `/voice-face/file?id=${id}&name=picture`)
    expect([pictures(), moving()]).toEqual([large, true])
    await turn(true)
    expect([pictures(), moving()]).toEqual([[`/voice-face/file?id=${FACE.id}&name=picture&light=0123456789ab`], false])
    expect(screen.getAllByRole('button', { name: /^Face \d$/ })).toHaveLength(2)
    await turn(false)
    expect([pictures(), moving()]).toEqual([large, true])
  })
})
