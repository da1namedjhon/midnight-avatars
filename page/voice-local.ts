/**
 * Pure audio building blocks for the local voice engines: a 16-bit PCM WAV
 * encoder, an energy endpointer, the utterance buffer that keeps the audio the
 * endpointer accepted, the loudness of a frame, and the calls of the server's
 * `/voice/*` routes. No React, no DOM globals — `fetch` arrives as an argument —
 * so that a test needs no browser. The microphone is in `voice-capture.ts`.
 *
 * In Light mode (`voice-settings.ts`) the calls spare a slow line, where the server can do that: a
 * recording goes up at a quarter of its size (`voice-adpcm.ts`), speech comes as MP3 (`voice-mp3.ts`)
 * or in that same form, and what the line loses in either direction is asked for again (`voice-line.ts`).
 * Callers see none of it: they give and get plain WAVs. Without Light mode the requests are plain ones.
 */

import { ADPCM_MEDIA_TYPE, compressWav, expandWav } from './voice-adpcm.ts'
import { fetchWhole, persevere } from './voice-line.ts'
import { decodeMp3, MP3_MEDIA_TYPE, readsMp3, SAMPLES_HEADER, SPEECH_RATE } from './voice-mp3.ts'
import { isLightMode } from './voice-settings.ts'

export interface VoiceStatus {
  stt: boolean
  tts: boolean
  voices: string[]
  ttsVoice: string
  /** Whether asking {@link scoreTurn} makes sense; absent from an older host, which has no such route. */
  turn?: boolean
  /** Whether `/voice/stt` takes a recording in the small form; absent from an older host, which does not. */
  adpcm?: boolean
}

export type Fetch = typeof fetch

const WAV_HEADER_BYTES = 44
const BYTES_PER_SAMPLE = 2
const BITS_PER_SAMPLE = 16
const FMT_CHUNK_BYTES = 16
const PCM_FORMAT_CODE = 1
const MONO_CHANNELS = 1
const INT16_PEAK = 0x7fff

/**
 * Write an ASCII chunk tag (`RIFF`, `WAVE`, `fmt `, `data`) byte by byte.
 * @param view - the header being filled.
 * @param offset - byte position of the tag's first character.
 * @param tag - an ASCII-only tag.
 */
function writeTag(view: DataView, offset: number, tag: string): void {
  for (let index = 0; index < tag.length; index += 1) {
    view.setUint8(offset + index, tag.charCodeAt(index))
  }
}

/**
 * Write float samples as 16-bit little-endian ones.
 * @param view - where they go.
 * @param offset - byte position of the first.
 * @param samples - samples in [-1, 1]; anything beyond is clamped.
 */
function writeSamples(view: DataView, offset: number, samples: Float32Array): void {
  let at = offset
  for (const sample of samples) {
    const clamped = Math.max(-1, Math.min(1, sample))
    view.setInt16(at, Math.round(clamped * INT16_PEAK), true)
    at += BYTES_PER_SAMPLE
  }
}

/**
 * The samples alone, as `/voice/turn` takes them.
 * @param samples - mono float samples in [-1, 1].
 * @returns them as 16-bit little-endian PCM without a header.
 */
export function encodePcm(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * BYTES_PER_SAMPLE)
  writeSamples(new DataView(buffer), 0, samples)
  return buffer
}

/** 16-bit PCM mono RIFF/WAVE from float samples in [-1, 1] (clamped). */
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const dataBytes = samples.length * BYTES_PER_SAMPLE
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes)
  const view = new DataView(buffer)
  writeTag(view, 0, 'RIFF')
  view.setUint32(4, WAV_HEADER_BYTES - 8 + dataBytes, true)
  writeTag(view, 8, 'WAVE')
  writeTag(view, 12, 'fmt ')
  view.setUint32(16, FMT_CHUNK_BYTES, true)
  view.setUint16(20, PCM_FORMAT_CODE, true)
  view.setUint16(22, MONO_CHANNELS, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * MONO_CHANNELS * BYTES_PER_SAMPLE, true)
  view.setUint16(32, MONO_CHANNELS * BYTES_PER_SAMPLE, true)
  view.setUint16(34, BITS_PER_SAMPLE, true)
  writeTag(view, 36, 'data')
  view.setUint32(40, dataBytes, true)
  writeSamples(view, WAV_HEADER_BYTES, samples)
  return buffer
}

export interface EndpointerOptions {
  sampleRate: number
  /** RMS above which a frame counts as speech (default 0.015). */
  threshold?: number
  /** Trailing silence that closes an utterance (default 900 ms). */
  silenceMs?: number
  /** Speech shorter than this is ignored as noise (default 250 ms). */
  minSpeechMs?: number
  /** Hard cap on one utterance (default 30000 ms). */
  maxMs?: number
}

export type EndpointState = 'idle' | 'speech' | 'end'

export interface Endpointer {
  push(frame: Float32Array): EndpointState
  reset(): void
}

const DEFAULT_THRESHOLD = 0.015
const DEFAULT_SILENCE_MS = 900
const DEFAULT_MIN_SPEECH_MS = 250
const DEFAULT_MAX_MS = 30000
const MS_PER_SECOND = 1000

/**
 * Loudness of one frame. An empty frame yields NaN, which compares false
 * against the threshold and so reads as silence.
 * @param frame - mono float samples.
 * @returns the frame's root-mean-square amplitude.
 */
function rootMeanSquare(frame: Float32Array): number {
  let sum = 0
  for (const sample of frame) sum += sample * sample
  return Math.sqrt(sum / frame.length)
}

/** Speech sits near an RMS of 0.05, which this lifts into the middle of the meter. */
const LEVEL_GAIN = 8

/**
 * One frame's loudness as a meter reading for the dot that shows it: the same
 * RMS the endpointer thresholds, scaled so ordinary speech lands around
 * 0.3-0.8 and clamped at 1. A frame with no samples reads as silence rather
 * than as the NaN its RMS is.
 * @param frame - mono float samples, from the microphone capture or an analyser node.
 * @returns the level in [0, 1].
 */
export function frameLevel(frame: Float32Array): number {
  const rms = rootMeanSquare(frame)
  return Number.isFinite(rms) ? Math.min(1, rms * LEVEL_GAIN) : 0
}

/**
 * Energy endpointer: idle until speech ≥ minSpeechMs, then 'speech' until
 * silenceMs of quiet (or maxMs total) -> one 'end', then idle again after
 * reset(). Every frame after that 'end' keeps reporting 'end', so only
 * reset() reopens the endpointer.
 * @param options - sample rate plus the four tunables above.
 * @returns an endpointer fed one captured frame at a time.
 */
export function createEndpointer(options: EndpointerOptions): Endpointer {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD
  const silenceMs = options.silenceMs ?? DEFAULT_SILENCE_MS
  const minSpeechMs = options.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS
  const maxMs = options.maxMs ?? DEFAULT_MAX_MS
  let state: EndpointState = 'idle'
  let voicedMs = 0
  let quietMs = 0
  let elapsedMs = 0
  return {
    push(frame: Float32Array): EndpointState {
      if (state === 'end') return state
      const frameMs = (frame.length / options.sampleRate) * MS_PER_SECOND
      const voiced = rootMeanSquare(frame) >= threshold
      if (state === 'idle') {
        voicedMs = voiced ? voicedMs + frameMs : 0
        if (voicedMs >= minSpeechMs) {
          state = 'speech'
          elapsedMs = voicedMs
        }
        return state
      }
      elapsedMs += frameMs
      quietMs = voiced ? 0 : quietMs + frameMs
      if (quietMs >= silenceMs || elapsedMs >= maxMs) state = 'end'
      return state
    },
    reset(): void {
      state = 'idle'
      voicedMs = 0
      quietMs = 0
      elapsedMs = 0
    },
  }
}

export interface UtteranceBufferOptions {
  sampleRate: number
  /** Audio kept ahead of the first speech frame (default 300 ms). */
  prerollMs?: number
}

export interface UtteranceBuffer {
  /** Feed one frame with the endpointer's verdict for it; idle frames only refresh the pre-roll. */
  push(frame: Float32Array, state: EndpointState): void
  /**
   * A copy of what {@link take} would give now; the buffer stays as it is.
   * @param most - the most samples wanted, of which the latest are given; all of them without it.
   */
  peek(most?: number): Float32Array
  /** The buffered speech (pre-roll + every frame since speech began) as one array; clears the buffer. */
  take(): Float32Array
}

const DEFAULT_PREROLL_MS = 300

/**
 * Holds the audio worth transcribing while the endpointer decides: a rolling
 * pre-roll window of at most `prerollMs` over the idle frames, then every
 * frame from the first non-idle one on. The pre-roll matters because the
 * endpointer only calls it speech after `minSpeechMs`, so the word that opened
 * the utterance is already past by then.
 * @param options - the capture's sample rate plus the pre-roll length.
 * @returns a buffer fed the same frames as the endpointer.
 */
export function createUtteranceBuffer(options: UtteranceBufferOptions): UtteranceBuffer {
  const prerollSamples = Math.round(
    ((options.prerollMs ?? DEFAULT_PREROLL_MS) / MS_PER_SECOND) * options.sampleRate,
  )
  const preroll = new Float32Array(prerollSamples)
  const speech: Float32Array[] = []
  let prerollFilled = 0
  let speechLength = 0
  const peek = (most = Infinity): Float32Array => {
    const held = prerollFilled + speechLength
    const samples = new Float32Array(Math.min(most, held))
    let skipped = held - samples.length
    let offset = 0
    for (const part of [preroll.subarray(0, prerollFilled), ...speech]) {
      const wanted = part.subarray(Math.min(skipped, part.length))
      skipped -= part.length - wanted.length
      samples.set(wanted, offset)
      offset += wanted.length
    }
    return samples
  }
  return {
    push(frame: Float32Array, state: EndpointState): void {
      if (state !== 'idle') {
        speech.push(frame)
        speechLength += frame.length
        return
      }
      // Slide the window: the tail of the new frame that fits, preceded by as
      // much of the previous content as the remaining room allows.
      const taken = Math.min(frame.length, prerollSamples)
      const kept = Math.min(prerollFilled, prerollSamples - taken)
      preroll.copyWithin(0, prerollFilled - kept, prerollFilled)
      preroll.set(frame.subarray(frame.length - taken), kept)
      prerollFilled = kept + taken
    },
    peek,
    take(): Float32Array {
      const samples = peek()
      speech.length = 0
      prerollFilled = 0
      speechLength = 0
      return samples
    },
  }
}

/**
 * The error a non-2xx `/voice/*` response should throw: the server's `error`
 * field when the body is JSON carrying one, otherwise the status line.
 * @param response - a response whose `ok` is false.
 * @returns the error to throw.
 */
async function failure(response: Response): Promise<Error> {
  const statusLine = `${response.status} ${response.statusText}`
  try {
    const body = await response.json() as { error?: unknown }
    return new Error(typeof body.error === 'string' ? body.error : statusLine)
  } catch {
    return new Error(statusLine)
  }
}

/** Whether the host said, when it was last asked, that it can read a small recording. Not before it was asked. */
let hostReadsSmall = false

/**
 * Ask the server which local engines are ready.
 * @param fetchFn - the page's fetch; the routes are same-origin and relative.
 * @param isPatient - whether it answers only once the voice is loaded, or cannot be. That can take many seconds the first time.
 * @returns engine readiness, the Kokoro voice list, and its default voice.
 * @throws Error carrying the server's `error` text on a non-2xx response.
 */
export async function fetchVoiceStatus(fetchFn: Fetch, isPatient = false): Promise<VoiceStatus> {
  const response = await fetchFn(isPatient ? '/voice/status?loaded=1' : '/voice/status')
  if (!response.ok) throw await failure(response)
  const status = await response.json() as VoiceStatus
  hostReadsSmall = status.adpcm === true
  return status
}

/** The recording that was asked about last, until it is settled either way. */
let lastRecording: Promise<unknown> = Promise.resolve()

/**
 * Have a recording transcribed over a line that may lose it, after the one before it: two at once would only take twice as long
 * each, and the words of the first are needed first. It may be read more than once, but its words come back once.
 * @param fetchFn - the page's fetch.
 * @param url - the route with its query.
 * @param init - the request.
 * @param bytes - how large the recording is.
 * @param signal - gives it up.
 * @returns the host's answer, all of it.
 */
function transcribeSurely(
  fetchFn: Fetch, url: string, init: RequestInit, bytes: number, signal: AbortSignal | undefined,
): Promise<Response> {
  const since = Date.now()
  const answer = lastRecording.then(() => persevere(how => fetchWhole(fetchFn, url, { ...init, ...how }), { bytes, signal, since }))
  lastRecording = answer.catch(() => undefined)
  return answer
}

/**
 * POST /voice/stt with the WAV body; throws Error(message) carrying the
 * server's `error` text on non-2xx. In Light mode it is smaller on the way, and goes again when the line loses it.
 * @param fetchFn - the page's fetch.
 * @param wav - 16 kHz mono 16-bit PCM, as produced by `encodeWav`.
 * @param lang - optional whisper language hint, e.g. 'en'.
 * @param signal - gives it up, where it would go again.
 * @returns the transcript.
 */
export async function transcribeWav(fetchFn: Fetch, wav: ArrayBuffer, lang?: string, signal?: AbortSignal): Promise<string> {
  const query = lang === undefined ? '' : `?lang=${encodeURIComponent(lang)}`
  const isLight = isLightMode()
  const small = isLight && hostReadsSmall ? compressWav(new Uint8Array(wav)) : null
  const url = `/voice/stt${query}`
  const body = small ?? wav
  const init: RequestInit = { method: 'POST', headers: { 'content-type': small === null ? 'audio/wav' : ADPCM_MEDIA_TYPE }, body }
  const response = isLight ? await transcribeSurely(fetchFn, url, init, body.byteLength, signal) : await fetchFn(url, init)
  if (!response.ok) throw await failure(response)
  const { text } = await response.json() as { text: string }
  return text
}

/**
 * POST /voice/turn: how likely it is that the speaker has finished, by the sound of
 * what they said last and the silence after it.
 * @param fetchFn - the page's fetch.
 * @param pcm - 16 kHz mono 16-bit little-endian PCM, 8 s of it at most, as produced by `encodePcm`.
 * @param signal - gives the question up.
 * @returns 0 for certainly not to 1 for certainly, or null for every answer that is no score, and for none.
 */
export async function scoreTurn(fetchFn: Fetch, pcm: ArrayBuffer, signal: AbortSignal): Promise<number | null> {
  try {
    const response = await fetchFn('/voice/turn', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: pcm,
      signal,
    })
    if (response.status !== 200) return null
    const { p } = await response.json() as { p?: unknown }
    return typeof p === 'number' && p >= 0 && p <= 1 ? p : null
  } catch {
    // Given up, unreachable, or a page where the answer should be.
    return null
  }
}

/** What speech weighs on the way in each small form, in bytes for a character of its text, of which 14 are said in a second. */
const MP3_BYTES = 5_000 / 14
const ADPCM_BYTES = 12_000 / 14

/**
 * POST /voice/tts -> WAV bytes; throws like transcribeWav on non-2xx. In Light mode it says which small
 * forms it can read, which an older host does not look at and answers with a plain WAV, and asks again when the line loses it.
 * @param fetchFn - the page's fetch.
 * @param text - the sentence to speak.
 * @param voice - optional Kokoro voice id; the host default applies without it.
 * @param mood - how the sentence is meant, which the host colours the voice by; as it is without one, and on an older host.
 * @param signal - gives it up, where it would be asked for again.
 * @returns the synthesized WAV bytes.
 */
export async function synthesize(fetchFn: Fetch, text: string, voice?: string, mood?: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const small = !isLightMode() ? '' : readsMp3() ? `${MP3_MEDIA_TYPE}, ${ADPCM_MEDIA_TYPE}` : ADPCM_MEDIA_TYPE
  const init: RequestInit = {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...small === '' ? {} : { accept: `${small}, audio/wav` } },
    body: JSON.stringify({ text, voice, mood }),
  }
  const response = small === ''
    ? await fetchFn('/voice/tts', init)
    : await persevere(how => fetchWhole(fetchFn, '/voice/tts', { ...init, ...how }), { bytes: text.length * (readsMp3() ? MP3_BYTES : ADPCM_BYTES), signal })
  if (!response.ok) throw await failure(response)
  const sound = await response.arrayBuffer()
  if (small === '') return sound
  const form = response.headers.get('content-type')
  if (form === ADPCM_MEDIA_TYPE) {
    const wav = expandWav(new Uint8Array(sound))
    if (wav === null) throw new Error('the sound from the PC cannot be read')
    return wav.buffer
  }
  if (form === MP3_MEDIA_TYPE) {
    const samples = await decodeMp3(sound, Number(response.headers.get(SAMPLES_HEADER)))
    // It is not asked for a second time by a browser that could not read it.
    return samples === null ? await synthesize(fetchFn, text, voice, mood, signal) : encodeWav(samples, SPEECH_RATE)
  }
  return sound
}
