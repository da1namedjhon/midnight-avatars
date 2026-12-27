// @vitest-environment jsdom
// The sound of two avatars and the one face that is on the page, which is that of the first: each is said with its own voice, the
// server is asked for pictures of what the first says and of nothing else, and while the second speaks the face is as quiet as
// in silence. The queue, the player and the face are the real ones; the server and the loudspeaker are played.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelFace, openFace, pageFace } from '../../page/voice-face.ts'
import type { FaceDrawing } from '../../page/voice-face.ts'
import { CHANGE_MS, createKokoroVoice, createLiveOutput } from '../../page/voice-live-output.ts'
import type { LiveOutput, SpokenBy } from '../../page/voice-live-output.ts'
import { encodeWav } from '../../page/voice-local.ts'
import { loadVoiceSettings } from '../../page/voice-settings.ts'
import { sharedPlayer } from '../../page/voice-speak.ts'

const FACE = { id: 'eve', kind: 'image', width: 768, height: 1024, frames: 1, voice: 'bf_emma' }
const EVE: SpokenBy = { place: 1, avatar: 'eve', voice: 'bf_emma' }
const UNA: SpokenBy = { place: 2, avatar: 'una', voice: 'am_puck' }
const PLAIN: FaceDrawing = { clipAt: () => undefined, wake: () => undefined, moods: () => ['smile'], wears: () => 'neutral' }

/** The sentences that were made, with their voices. */
let made: string[]
/** The numbers under which sentences were sent for the face. */
let jobs: number[]
/** The voices the server has. */
let voices: string[]
/** What has begun to sound, by its text or its file. */
let heard: string[]
let endPiece: () => void
let texts: string[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
let output: LiveOutput
let release: () => void

const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const settle = async (): Promise<void> => { for (let turn = 0; turn < 12; turn += 1) await pass(0) }

/** Put one record on the face's stream. */
async function record(header: object, body = new Uint8Array()): Promise<void> {
  const text = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(8 + text.length + body.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, text.length, true)
  view.setUint32(4, body.length, true)
  bytes.set(text, 8)
  bytes.set(body, 8 + text.length)
  stream?.enqueue(bytes)
  await settle()
}
/** The first pictures of a sentence arrive, by its place among those that were sent. */
async function pictures(nth: number): Promise<void> {
  for (let n = 0; n < 4; n += 1) await record({ type: 'frame', job: jobs[nth - 1], n, base: 0 }, Uint8Array.of(1))
}

class Loudspeaker {
  currentTime = 0
  state = 'running'
  outputLatency = 0
  readonly destination = {}
  decodeAudioData = (wav: ArrayBuffer): Promise<{ duration: number }> => Promise.resolve({ duration: (wav.byteLength - 44) / 2 / 16_000 })
  resume = (): Promise<void> => Promise.resolve()
  close = (): Promise<void> => Promise.resolve()
  createGain = (): object => ({ gain: { value: 1 }, connect: () => undefined })
  createAnalyser = (): object => ({ fftSize: 0, connect: () => undefined, getFloatTimeDomainData: () => undefined })
  createBufferSource = (): object => {
    const node = {
      buffer: null as { duration: number } | null,
      onended: null as (() => void) | null,
      connect: () => undefined,
      start: (): void => {
        heard.push(texts[Math.round((node.buffer?.duration ?? 0) * 10) - 1] ?? '?')
        endPiece = () => { node.onended?.() }
      },
      stop: () => undefined,
    }
    return node
  }
}

function answer(url: string, init?: RequestInit): Response {
  const [path = '', query] = url.split('?')
  const sound = (text: string): Response => {
    texts.push(text)
    return new Response(encodeWav(new Float32Array(texts.length * 1_600), 16_000))
  }
  if (path === '/voice/tts') {
    const { text, voice = 'none' } = JSON.parse(init?.body as string) as { text: string; voice?: string }
    made.push(`${voice}: ${text}`)
    return voices.includes(voice) ? sound(text) : Response.json({ error: 'no such voice' }, { status: 400 })
  }
  if (path === '/voice-face/file') return sound(new URLSearchParams(query).get('name') ?? '')
  if (path === '/voice-face/stream') {
    return new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } }))
  }
  if (path === '/voice-face/speak') jobs.push(Number(new URLSearchParams(query).get('job')))
  return Response.json({ shown: true, state: 'ready', message: '', selected: FACE.id, faces: [FACE], preparing: null, problem: '' })
}

beforeEach(async () => {
  vi.useFakeTimers()
  made = []
  jobs = []
  voices = ['af_heart', 'bf_emma', 'am_puck']
  heard = []
  texts = []
  stream = null
  endPiece = () => undefined
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.stubGlobal('AudioContext', Loudspeaker)
  vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 1, height: 1, close: () => undefined }))
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => Promise.resolve(answer(url, init))))
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local', localVoice: 'af_heart' }))
  const nothing = (): void => undefined
  output = createLiveOutput(
    createKokoroVoice((url, init) => fetch(url, init), () => loadVoiceSettings(localStorage)),
    { onSentence: nothing, onError: nothing, onRefused: () => true, onChange: nothing },
  )
  const closeFace = openFace()
  const [stand, attach] = [pageFace.stand(), pageFace.attach(PLAIN)]
  release = () => { for (const one of [stand, attach, closeFace]) one() }
  await settle()
  await record({ type: 'state', shown: true, state: 'ready', message: '', face: FACE })
})
afterEach(async () => {
  output.close()
  release()
  cancelFace()
  sharedPlayer().release()
  await settle()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

let index = 0
const say = async (turn: number, text: string, by: SpokenBy, mood: 'neutral' | 'smile' = 'neutral'): Promise<void> => {
  index += 1
  output.add({ turn, index, text, source: 'reply', mood, by })
  await settle()
}
/** The sounding piece is over, and the time between two voices goes by. */
const finish = async (): Promise<void> => {
  endPiece()
  await settle()
  await pass(CHANGE_MS)
  await settle()
}

describe('the voices of two avatars', () => {
  it('are those the server names for this talk, whatever voice is saved for the face in use', async () => {
    await say(1, 'One.', { ...EVE, voice: 'af_heart' })
    await say(2, 'Two.', UNA)
    expect(made).toEqual(['af_heart: One.', 'am_puck: Two.'])
  })

  it('are the default one where none is named, or the server no longer has it', async () => {
    voices = ['af_heart']
    await say(1, 'One.', { ...UNA, voice: '' })
    await say(1, 'Two.', UNA)
    expect(made).toEqual(['af_heart: One.', 'am_puck: Two.', 'af_heart: Two.'])
  })
})

describe('the face of the first', () => {
  it('is sent what the first says and nothing of the second, who is heard all the same', async () => {
    await say(1, 'One.', EVE)
    await say(2, 'Two.', UNA)
    await say(3, 'Three.', EVE)
    expect(jobs).toHaveLength(2)
    await pictures(1)
    expect(heard).toEqual(['One.'])
    await finish()
    expect(heard).toEqual(['One.', 'Two.'])
    await pictures(2)
    await finish()
    expect(heard).toEqual(['One.', 'Two.', 'Three.'])
  })

  it('rests while the second speaks, with a quiet mouth and a neutral look, and speaks again after that', async () => {
    await say(1, 'One.', EVE)
    await say(2, 'Two.', UNA, 'smile')
    await say(3, 'Three.', EVE)
    await pictures(1)
    expect(pageFace.doing()).toBe('speaking')
    await finish()
    expect([heard.at(-1), pageFace.doing(), pageFace.loud(), pageFace.mood()]).toEqual(['Two.', 'rest', null, 'neutral'])
    await pictures(2)
    await finish()
    expect([heard.at(-1), pageFace.doing()]).toEqual(['Three.', 'speaking'])
  })

  it('is not waited for by the second, who begins while it still loads', async () => {
    await record({ type: 'state', shown: true, state: 'loading', message: '', face: FACE })
    await say(1, 'Two.', UNA)
    expect([heard, jobs]).toEqual([['Two.'], []])
  })

  it('has nothing to do with a recorded sound of the second either', async () => {
    output.add({ turn: 1, index: 0, source: 'reply', sound: { avatar: 'una', file: 'laugh-1.wav', thinking: false }, by: UNA })
    await settle()
    expect([heard, jobs, pageFace.doing(), pageFace.mood()]).toEqual([['laugh-1.wav'], [], 'rest', 'neutral'])
    await say(1, 'Two.', UNA)
    await finish()
    expect(heard).toEqual(['laugh-1.wav', 'Two.'])
  })
})
