// @vitest-environment jsdom
// The local voice of the live conversation, against a server the test plays: each sentence
// is made with the voice of the chosen face, whichever that is by then, else with the default
// one, and a voice the server does not have never leaves a sentence unsaid. Each is asked for
// in its mood.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceInfo, FaceStatus } from '../../page/voice-face-host.ts'
import { openFace, pageFace } from '../../page/voice-face.ts'
import { createKokoroVoice, createLiveOutput } from '../../page/voice-live-output.ts'
import { encodeWav } from '../../page/voice-local.ts'
import { DEFAULT_VOICE_SETTINGS } from '../../page/voice-settings.ts'

const FACE: FaceInfo = {
  id: 'red', kind: 'image', width: 640, height: 640, frames: 1, head: undefined, lids: undefined, moods: [], version: 0,
  hd: false, hdLids: undefined, voice: 'bf_emma', effect: '', persona: '', named: null,
}
const FACES: readonly FaceInfo[] = [FACE, { ...FACE, id: 'blue', voice: 'am_adam' }, { ...FACE, id: 'plain', voice: '' }]

/** The voices the server has. */
let voices: string[]
/** What it was asked to say, and with which voice. */
let asked: string[]
/** The moods it was asked for. */
let moods: unknown[]
/** The answer to the next request comes when this resolves. */
let answers: Promise<void>
let localVoice: string | undefined
let close: () => void

const status = (selected: string): FaceStatus => ({
  shown: false, remembers: false, state: 'off', message: '', selected, faces: FACES, preparing: null, problem: '',
})
const answer = async (url: string, init?: RequestInit): Promise<Response> => {
  if (url === '/voice-face/status') return Response.json(status('red'))
  init?.signal?.throwIfAborted()
  const { text, voice, mood } = JSON.parse(init?.body as string) as { text: string; voice?: string; mood?: unknown }
  moods.push(mood)
  asked.push(`${voice ?? 'none'}: ${text}`)
  await answers
  if (voice !== undefined && !voices.includes(voice)) return Response.json({ error: `voice: unknown Kokoro voice "${voice}"` }, { status: 400 })
  return new Response(encodeWav(new Float32Array(1_600), 16_000))
}
const engine = createKokoroVoice((input, init) => fetch(input, init), () => (
  { ...DEFAULT_VOICE_SETTINGS, ...localVoice === undefined ? {} : { localVoice } }
))
/** Have a sentence made; how it ends is what the caller waits for. */
const make = (text: string): ReturnType<typeof engine.prepare> => engine.prepare(text, { mood: 'neutral', before: () => undefined })

beforeEach(() => {
  voices = ['af_heart', 'bf_emma', 'am_adam']
  asked = []
  moods = []
  answers = Promise.resolve()
  localVoice = 'af_heart'
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => answer(url.replace(/[?&]double=1&triple=1$/, ''), init)))
  close = openFace()
})
afterEach(() => {
  close()
  vi.unstubAllGlobals()
})

describe('a sentence of the live conversation', () => {
  it('is made with the voice of the chosen face, though that is hidden, from the first one on', async () => {
    await make('Good morning.').ready
    expect(pageFace.view().shown).toBe(false)
    expect(asked).toEqual(['bf_emma: Good morning.'])
  })

  it('follows a switch of the face, and has the default voice where the face has none', async () => {
    await make('One.').ready
    pageFace.adopt(status('blue'))
    await make('Two.').ready
    pageFace.adopt(status('plain'))
    await make('Three.').ready
    localVoice = undefined
    await make('Four.').ready
    pageFace.adopt(status('red'))
    await make('Five.').ready
    expect(asked).toEqual(['bf_emma: One.', 'am_adam: Two.', 'af_heart: Three.', 'none: Four.', 'bf_emma: Five.'])
  })

  it('is said with the default voice when the server no longer has that of the face', async () => {
    voices = ['af_heart']
    await make('Still here.').ready
    expect(asked).toEqual(['bf_emma: Still here.', 'af_heart: Still here.'])
  })

  it('is asked for in its own mood, also when the default voice has to say it', async () => {
    voices = ['af_heart']
    const nothing = (): void => undefined
    const output = createLiveOutput(engine, { onSentence: nothing, onError: nothing, onRefused: () => true, onChange: nothing })
    // Made ahead, and not put on the speaker.
    output.hold(true)
    output.add({ turn: 1, index: 0, text: 'It worked!', source: 'reply', mood: 'smile' })
    await vi.waitFor(() => { expect(asked).toHaveLength(2) })
    output.add({ turn: 1, index: 1, text: 'One test failed.', source: 'reply', mood: 'concerned' })
    await vi.waitFor(() => { expect(asked).toHaveLength(4) })
    output.close()
    expect(asked.map((line, at) => `${line} ${String(moods[at])}`)).toEqual([
      'bf_emma: It worked! smile', 'af_heart: It worked! smile',
      'bf_emma: One test failed. concerned', 'af_heart: One test failed. concerned',
    ])
  })

  it('fails with the reason of the default voice when that cannot say it either', async () => {
    voices = []
    await expect(make('Nobody.').ready).rejects.toThrow('af_heart')
    expect(asked).toHaveLength(2)
  })

  it('is not asked for again once it was given up', async () => {
    const held = Promise.withResolvers<undefined>()
    answers = held.promise
    voices = []
    const sentence = make('Never mind.')
    const failed = expect(sentence.ready).rejects.toThrow()
    await vi.waitFor(() => { expect(asked).toHaveLength(1) })
    sentence.drop()
    held.resolve(undefined)
    await failed
    expect(asked).toEqual(['bf_emma: Never mind.'])
  })
})
