/**
 * Speech on this PC: a proxy to a local whisper.cpp server, which turns speech into
 * text, a Kokoro synthesizer in a process of its own, an in-process model that hears
 * when a speaker has finished, and one status route from which the page knows which of
 * them it can use. Audio never leaves this PC and nothing here is billed.
 *
 * ## Five routes, three engines, one contract
 *
 * - `GET /voice/status` → `{ stt, tts, voices, ttsVoice, turn, adpcm, missing }`. `stt` is whether
 *   whisper-server answered a probe; `tts` is whether the Kokoro model is
 *   loaded; `turn` is whether asking `/voice/turn` makes sense; `adpcm` is always true
 *   and tells a page that `/voice/stt` takes the small form below, which an older server
 *   does not; `missing` names the models that are not on this PC. THIS ROUTE STARTS
 *   THE KOKORO LOAD and reports `tts: false` while it runs, so the page polls it
 *   and speaks with Kokoro when it flips. It starts the turn model as well,
 *   and waits up to {@link TURN_LOAD_WAIT_MS} for it, so already the first answer is
 *   right about it as a rule. With `?loaded=1` it waits up to {@link KOKORO_LOAD_WAIT_MS} for
 *   Kokoro too, for a talk that is to begin at once. Nothing here ever fetches a model: a missing one stays
 *   missing until the user has the setup fetch it (`setup/routes.ts`), and is loaded by the first
 *   status after that.
 * - `POST /voice/stt`, body `audio/wav` (16 kHz mono 16-bit PCM), optional
 *   `?lang=en` → `200 { text }`; `502 { error }` when whisper-server is
 *   unreachable or answers anything but a `{ text }` JSON envelope; `413` over
 *   {@link Config.maxAudioBytes}.
 * - `POST /voice/tts`, body `application/json { text, voice?, mood? }` → `200`
 *   `audio/wav`; `503 { error }` while the model loads, failed, or the package
 *   is absent; `413` over {@link Config.maxTextChars}; `400 { error }` for a
 *   missing text field or a voice outside the loaded roster. `mood` colours the voice
 *   as {@link MOOD_TINTS} says; one that is not in there changes nothing.
 * - `POST /voice/turn`, body `application/octet-stream`: the latest speech with the
 *   silence after it, at most 8 s of mono 16 kHz 16-bit little-endian samples without
 *   a header → `200 { p, ms }`, `p` being how likely it is that the speaker has
 *   finished, 0 to 1, and `ms` how long that took; `400 { error }` for a body that is
 *   empty, odd or over {@link TURN_MAX_BYTES}; `503 { error }` while there is no
 *   model; `409 { error }` for a question whose place a newer one took before its
 *   turn came; `500 { error }` when the model failed on it. See `voice/turn-model.ts`.
 * - `GET /voice/stats?from=&to=` → `200 { generatedAt, range, days, totals }`,
 *   the per-day TTS/STT/turn rollup for an inclusive local-day window, the last
 *   {@link Config.historyDays} days when neither is given; `400 { error }` for a
 *   malformed, inverted, or over-wide window (`days.ts`). The rollup is kept in a
 *   JSON file ({@link Config.statsPath}), which is the only record of it and is
 *   pruned to {@link Config.retentionDays}. It counts, and holds nothing of what was said.
 *
 * All of them answer `403 { error }` to a request that does not come from a page of this
 * app on this PC; see `../host/local-request.ts`.
 *
 * ## Small forms, for a slow line
 *
 * A page that names them in the `Accept` header of `/voice/tts` gets its sentence as `audio/mpeg`, with the number of
 * its samples in {@link SAMPLES_HEADER} (`voice/mp3.ts`), or, without that name or without a working
 * {@link Config.ffmpeg}, as {@link ADPCM_MEDIA_TYPE}, a WAV with 4 bits a sample (`voice/adpcm.ts`).
 * `/voice/stt` takes a body of that last type too, and answers `400` to one it cannot read; Whisper is given a
 * plain WAV either way. Each request decides this for itself alone. A page that does not ask gets and sends what
 * it always did, whatever another one does.
 *
 * ## Why whisper and Kokoro are processes
 *
 * whisper.cpp is a native binary with no Node binding worth carrying, so whoever
 * starts this app starts `whisper-server.exe` as well, and here it is only forwarded
 * to — an absent or dead server is `stt: false` and a 502, never a load failure.
 * Kokoro ships as `kokoro-js` over onnxruntime and computes on the CPU. It would
 * hold up the server's event loop for as long as it makes a sentence, so it gets a
 * process of its own; see `kokoro-process.ts`.
 *
 * ## Loading is lazy, shared, and never at import
 *
 * `kokoro-js` pulls in onnxruntime's native binding and reads some 300 MB of weights,
 * so {@link KokoroVoice.load} starts the
 * process for both, and a missing package costs one 503 instead of the whole
 * server. The load promise is cached, so concurrent first calls share ONE load
 * and there is at most one such process. A FAILED load clears that
 * cached promise, so a failure that was transient
 * is retried by the next call, and so is a process that ended by itself. While its files
 * are not here no process is started at all.
 *
 * `env.cacheDir` from `@huggingface/transformers` is process-global and points
 * the Hugging Face cache at {@link Config.kokoroModelDir}. The model is loaded
 * with that package and handed to `kokoro-js`, because `KokoroTTS.from_pretrained`
 * forwards only `dtype`, `device`, and `progress_callback`, and not on how many
 * threads to compute. That package therefore has to be a direct dependency of
 * this app at the same range `kokoro-js` declares, so that both are one physical
 * copy and one module instance. It is told to fetch nothing. Voice `.bin`
 * files ship inside the `kokoro-js` tarball and are read from disk, so only the
 * ONNX weights and tokenizer have to be there.
 *
 * The turn model is one file on disk ({@link Config.turnModelPath}). It loads with the first status request too: a page asks for that when it
 * opens and before it listens, so the model is there before the first question, and a
 * server that nobody talks to never loads it. A failed load is logged once and not retried.
 *
 * @module voice/voice
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import fs from 'node:fs'
import { dirname } from 'node:path'
import { dayOf } from '../avatar/day.ts'
import { isLocalRequest } from '../host/local-request.ts'
import { KOKORO_DIR, TURN_MODEL_PATH, VAD_MODEL_PATH, VOICE_STATS_PATH } from '../host/places.ts'
import type { Context, WebRoute } from '../host/platform.ts'
import z from '../host/schema.ts'
import { DAY_PATTERN, dayRange, parseWindow } from './days.ts'
import type { DayRange } from './days.ts'
import { KokoroProcess } from './kokoro-process.ts'
import type { KokoroDtype, KokoroEngine, KokoroTint } from './kokoro-process.ts'
import { ADPCM_MEDIA_TYPE, compressWav, expandWav } from './adpcm.ts'
import { isModelThere, KOKORO_MODEL_ID, talkModels, VOICE_DEFAULT_DTYPE } from './models.ts'
import type { Model, TalkModelId } from './models.ts'
import { MP3_MEDIA_TYPE, mp3Of, SAMPLES_HEADER } from './mp3.ts'
import { TURN_MAX_BYTES, TurnModel } from './turn-model.ts'

export const name = 'voice'

/** Required service: the HTTP carrier the voice routes are registered on. */
export const inject = ['webServer']

export type { KokoroDtype } from './kokoro-process.ts'
export { KOKORO_MODEL_ID, VOICE_DEFAULT_DTYPE } from './models.ts'

/** The settings: where whisper listens, and how Kokoro is loaded and bounded. */
export interface Config {
  /**
   * Origin of the whisper.cpp server; `/inference` and the probe hang off it. Empty means that there is none. Read anew for every
   * request, because it may be started and ended while the app runs.
   */
  whisperUrl: string
  /** Directory the Hugging Face cache is pointed at, where the ONNX weights lie or are fetched to. */
  kokoroModelDir: string
  /** Voice used when a `/voice/tts` body names none; reported as `ttsVoice` by the status route. */
  kokoroVoice: string
  /** Weight precision passed to `from_pretrained`. */
  kokoroDtype: KokoroDtype
  /** Byte ceiling on one `/voice/stt` body; a larger upload is refused with 413. */
  maxAudioBytes: number
  /** Character ceiling on one `/voice/tts` text; a longer one is refused with 413. */
  maxTextChars: number
  /** The Smart Turn ONNX file; empty switches `/voice/turn` off. */
  turnModelPath: string
  /** The Silero VAD file. It is only fetched here; `talk/vad-files.ts` gives it to the page. */
  vadModelPath: string
  /** The ffmpeg executable that makes MP3s for a page on a slow line; empty has it do without. */
  ffmpeg: string
  /** File the per-day `/voice/stats` rollup is persisted to; created on first write. */
  statsPath: string
  /** How many local days of voice stats to keep on disk; older day cells are pruned. */
  retentionDays: number
  /** Default `/voice/stats` window depth when a request names no `?from=&to=`. */
  historyDays: number
}

/** Origin of whisper-server when the settings name none. */
export const VOICE_DEFAULT_WHISPER_URL = 'http://127.0.0.1:8178'

/** Kokoro voice used when neither the settings nor the request name one. */
export const VOICE_DEFAULT_VOICE = 'af_heart'

/** Default `/voice/stt` body ceiling: 8 MiB, about four minutes of 16 kHz mono 16-bit PCM. */
export const VOICE_DEFAULT_MAX_AUDIO_BYTES = 8 * 1024 * 1024

/** Default `/voice/tts` text ceiling. */
export const VOICE_DEFAULT_MAX_TEXT_CHARS = 2000

/** Local days of voice stats kept when the settings name no number; covers the widest window that can be asked for. */
export const VOICE_DEFAULT_RETENTION_DAYS = 366

/** Default `/voice/stats` window depth when the settings name none. */
export const VOICE_DEFAULT_HISTORY_DAYS = 7

/** How long a `/voice/stats` save waits after the last fold before hitting disk. */
export const STATS_SAVE_DEBOUNCE_MS = 1500

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  whisperUrl: z.string().default(VOICE_DEFAULT_WHISPER_URL)
    .description('Origin of the local whisper.cpp server; empty when there is none.'),
  kokoroModelDir: z.string().default(KOKORO_DIR)
    .description('Directory the files of Kokoro lie in, laid out as a Hugging Face model cache.'),
  kokoroVoice: z.string().default(VOICE_DEFAULT_VOICE)
    .description('Kokoro voice used when a request names none.'),
  kokoroDtype: z.union(['fp32', 'fp16', 'q8', 'q4', 'q4f16'] as const).default(VOICE_DEFAULT_DTYPE)
    .description('Weight precision Kokoro is loaded at.'),
  maxAudioBytes: z.natural().min(1).default(VOICE_DEFAULT_MAX_AUDIO_BYTES)
    .description('Byte ceiling on one /voice/stt body.'),
  maxTextChars: z.natural().min(1).default(VOICE_DEFAULT_MAX_TEXT_CHARS)
    .description('Character ceiling on one /voice/tts text.'),
  turnModelPath: z.string().default(TURN_MODEL_PATH)
    .description('The Smart Turn ONNX file; empty switches /voice/turn off.'),
  vadModelPath: z.string().min(1).default(VAD_MODEL_PATH)
    .description('Where the Silero VAD file is fetched to; the same path as in the settings of the talk.'),
  ffmpeg: z.string().default('')
    .description('The ffmpeg executable that makes MP3s for a page on a slow line; empty has it do without.'),
  statsPath: z.string().min(1).default(VOICE_STATS_PATH)
    .description('File the per-day /voice/stats rollup is persisted to.'),
  retentionDays: z.natural().min(1).max(3660).default(VOICE_DEFAULT_RETENTION_DAYS)
    .description('How many local days of voice stats to keep on disk.'),
  historyDays: z.natural().min(1).default(VOICE_DEFAULT_HISTORY_DAYS)
    .description('Default /voice/stats window depth when a request names no range.'),
})

/**
 * Budget for the whisper liveness probe. It measures reachability, not work, so
 * it must stay far below the page's status poll interval; transcription
 * itself is never bounded here.
 */
export const WHISPER_PROBE_TIMEOUT_MS = 1000

/**
 * How long a status answer may wait for the turn model, which loads in a fraction of
 * that. No more than the whisper probe may take, so the answer is never later for it.
 */
export const TURN_LOAD_WAIT_MS = WHISPER_PROBE_TIMEOUT_MS

/** How long a status with `?loaded=1` waits for Kokoro. It loads in some seconds, and on a slow drive for the first time in many more. */
const KOKORO_LOAD_WAIT_MS = 40_000

/** Media type of the WAV bodies taken and given here, unless a page wants them small. */
export const WAV_MEDIA_TYPE = 'audio/wav'

/** Language tags accepted on `/voice/stt`: an ISO-639 code with an optional subtag. */
const LANGUAGE_TAG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/

/** Bytes of a whisper-server error body echoed into the 502 message. */
const WHISPER_ERROR_EXCERPT = 200

/**
 * Normalize the configured whisper origin into a base with a trailing slash.
 * @param whisperUrl - the configured origin, with or without a trailing slash.
 * @returns the base URL every whisper path is resolved against.
 * @throws when the value does not parse or does not use an http scheme.
 */
export function whisperBaseUrl(whisperUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(whisperUrl.endsWith('/') ? whisperUrl : `${whisperUrl}/`)
  } catch {
    throw new Error(`voice: config.whisperUrl must be an http:// URL, got ${JSON.stringify(whisperUrl)}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`voice: config.whisperUrl must use an http scheme, got ${JSON.stringify(whisperUrl)}`)
  }
  return parsed.href
}

/**
 * The whisper-server transcription endpoint.
 * @param whisperUrl - the configured origin.
 * @returns the absolute `/inference` URL, keeping any path prefix the origin carries.
 */
export function whisperInferenceUrl(whisperUrl: string): string {
  return new URL('inference', whisperBaseUrl(whisperUrl)).href
}

/**
 * The multipart body whisper-server's `/inference` expects.
 * @param audio - the WAV bytes exactly as the client posted them.
 * @param lang - an accepted language tag, or undefined to let whisper detect.
 * @returns form fields `file` (as `audio.wav`), `response_format`, `temperature`, and `language`.
 *
 * `BlobPart` excludes views over a `SharedArrayBuffer`; a body read off a
 * request socket is never one, which is what the cast restates.
 */
export function buildWhisperForm(audio: Uint8Array, lang?: string): FormData {
  const form = new FormData()
  form.append('file', new Blob([audio as Uint8Array<ArrayBuffer>], { type: WAV_MEDIA_TYPE }), 'audio.wav')
  // Not `json`, which leaves out how sure whisper is of each segment; see `isPhantom`.
  form.append('response_format', 'verbose_json')
  form.append('temperature', '0.0')
  if (lang !== undefined) form.append('language', lang)
  return form
}

/**
 * The `lang` query parameter of a `/voice/stt` request.
 * @param url - the request URL as node reports it, path and query only.
 * @returns the tag when it is a plain ISO-639 code, otherwise undefined so whisper auto-detects.
 */
export function requestLanguage(url: string | undefined): string | undefined {
  const value = url ?? ''
  const query = value.indexOf('?')
  if (query < 0) return undefined
  const raw = new URLSearchParams(value.slice(query + 1)).get('lang')?.trim() ?? ''
  return LANGUAGE_TAG.test(raw) ? raw : undefined
}

/** How whisper writes a sound that is not speech, such as `*gunshot*` or `[BLANK_AUDIO]`. */
const SOUND_NOTE = /\*[^*\s][^*]*\*|\[[^\]]*\]/g
/** The same in parentheses, which can also be part of a sentence, so it counts only on its own. */
const ONLY_SOUND_NOTES = /^(?:\s*\([^)]*\)[\s.]*)+$/
/** A letter or a digit; a text with none has no word in it. */
const WORD_CHARACTER = /[\p{L}\p{N}]/u
/** What whisper makes of silence and of noise. Somebody may also really say it. */
const STOCK_PHRASE = /^(?:thank you|thanks|thank you for watching|thanks for watching|you|bye|z{2,})[.!]*$/i
/**
 * The mean log probability below which a stock phrase is taken for noise. large-v3-turbo gave
 * silence -0.28 and a hum -0.19, and short spoken answers -0.02 to -0.07 when it was measured.
 * `no_speech_prob` is no help: it was 0 for all of them.
 */
const STOCK_PHRASE_MIN_LOGPROB = -0.15

/**
 * Whether a transcript is only what whisper makes of a sound that was not speech.
 * @param text - the transcript without its sound notes.
 * @param segments - the answer's `segments`; without them a stock phrase is believed.
 * @returns true when nothing was said.
 */
function isPhantom(text: string, segments: unknown): boolean {
  if (!WORD_CHARACTER.test(text) || ONLY_SOUND_NOTES.test(text)) return true
  if (!STOCK_PHRASE.test(text) || !Array.isArray(segments)) return false
  return segments.some((segment: { avg_logprob?: unknown } | null) =>
    typeof segment?.avg_logprob === 'number' && segment.avg_logprob < STOCK_PHRASE_MIN_LOGPROB)
}

/**
 * The transcript inside a whisper-server answer. Whisper puts something into words for every
 * sound it is given, and the live voice session would send that as if the user had said it.
 * @param payload - the parsed JSON body.
 * @returns the text on one line, '' when nothing was said, or undefined when the envelope carries no string `text`.
 */
export function whisperText(payload: unknown): string | undefined {
  if (payload === null || typeof payload !== 'object') return undefined
  const { text, segments } = payload as Record<string, unknown>
  if (typeof text !== 'string') return undefined
  // The server ends each segment with a line break, also inside a word; a new word brings its own space.
  const said = text.replaceAll('\n', '').replace(SOUND_NOTE, ' ').replace(/\s+/g, ' ').trim()
  return isPhantom(said, segments) ? '' : said
}

/** A transcription that produced text. */
export interface TranscriptionSuccess {
  ok: true
  /** The transcript as {@link whisperText} gives it; '' when nothing was said. */
  text: string
}

/** A transcription that did not, carrying the status and body the route answers with. */
export interface TranscriptionFailure {
  ok: false
  /** HTTP status for the route to answer; always 502 — every failure here is upstream. */
  status: number
  /** Message for the `{ error }` body. */
  error: string
}

export type TranscriptionResult = TranscriptionSuccess | TranscriptionFailure

/** One transcription request against a whisper-server endpoint. */
export interface TranscriptionRequest {
  /** Absolute `/inference` URL from {@link whisperInferenceUrl}. */
  inferenceUrl: string
  /** The WAV bytes to transcribe. */
  audio: Uint8Array
  /** An accepted language tag, or undefined to let whisper detect the language. */
  lang: string | undefined
}

/**
 * Forward one WAV body to whisper-server and read its transcript.
 * Never throws: an unreachable server, a non-2xx answer, an unparsable body and
 * a missing `text` field all become a 502 failure naming what went wrong.
 * @param request - the endpoint, the audio, and the optional language tag.
 * @returns the transcript, or the failure the route answers with.
 */
export async function transcribe(request: TranscriptionRequest): Promise<TranscriptionResult> {
  let response: Response
  try {
    response = await fetch(request.inferenceUrl, {
      method: 'POST',
      body: buildWhisperForm(request.audio, request.lang),
    })
  } catch (error: unknown) {
    return { ok: false, status: 502, error: `voice: whisper-server unreachable — ${String(error)}` }
  }
  if (!response.ok) {
    const excerpt = (await response.text().catch(() => '')).slice(0, WHISPER_ERROR_EXCERPT)
    return { ok: false, status: 502, error: `voice: whisper-server answered HTTP ${response.status}${excerpt === '' ? '' : ` — ${excerpt}`}` }
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch (error: unknown) {
    return { ok: false, status: 502, error: `voice: whisper-server answered unparsable JSON — ${String(error)}` }
  }
  const text = whisperText(payload)
  if (text === undefined) {
    return { ok: false, status: 502, error: `voice: whisper-server answered without a text field — ${JSON.stringify(payload).slice(0, WHISPER_ERROR_EXCERPT)}` }
  }
  return { ok: true, text }
}

/**
 * Whether whisper-server is answering at all.
 * @param whisperUrl - the configured origin; the probe hits its root.
 * @param timeoutMs - budget for the probe.
 * @returns true for ANY HTTP answer including 404, false for a connect error, a DNS failure, or the timeout.
 */
export async function probeWhisper(whisperUrl: string, timeoutMs: number): Promise<boolean> {
  try {
    await fetch(whisperBaseUrl(whisperUrl), { signal: AbortSignal.timeout(timeoutMs) })
    return true
  } catch {
    return false
  }
}

/** Where the Kokoro load has got to. */
export type KokoroState = 'idle' | 'missing' | 'loading' | 'ready' | 'failed'

/** What the status route needs to know about the synthesizer, without touching it. */
export interface KokoroSnapshot {
  /** Load progress; only `ready` means a request can be served. */
  state: KokoroState
  /** Voice ids the loaded instance offers; empty until it is ready. */
  voices: string[]
  /** Why the last load failed, when it did. */
  error?: string
}

/** The status body `GET /voice/status` answers with. */
export interface VoiceStatus {
  /** Whether whisper-server answered the probe. */
  stt: boolean
  /** Whether Kokoro is loaded and can synthesize now. */
  tts: boolean
  /** The loaded voice roster; empty while `tts` is false. */
  voices: string[]
  /** The configured default voice, whether or not the model is loaded. */
  ttsVoice: string
  /** Whether asking `/voice/turn` makes sense: its model is loaded. */
  turn: boolean
  /** Whether `/voice/stt` takes a body of {@link ADPCM_MEDIA_TYPE}. */
  adpcm: true
  /** The models that are not on this PC and have to be fetched first; empty when all are here. */
  missing: TalkModelId[]
}

/**
 * Shape the status body from the engines' current state.
 * @param sttReachable - the whisper probe result.
 * @param kokoro - the synthesizer's snapshot.
 * @param ttsVoice - the configured default voice.
 * @param turn - whether the turn model is loaded.
 * @param missing - the models that are not here.
 * @returns the status body.
 */
export function voiceStatus(sttReachable: boolean, kokoro: KokoroSnapshot, ttsVoice: string, turn: boolean, missing: TalkModelId[] = []): VoiceStatus {
  return {
    stt: sttReachable,
    tts: kokoro.state === 'ready',
    voices: kokoro.state === 'ready' ? [...kokoro.voices] : [],
    ttsVoice,
    turn,
    adpcm: true,
    missing,
  }
}

/** A synthesis that produced audio. */
export interface SynthesisSuccess {
  ok: true
  /** A complete RIFF/WAVE file, 24 kHz mono. */
  wav: Buffer
}

/** A synthesis that did not, carrying the status and body the route answers with. */
export interface SynthesisFailure {
  ok: false
  /** 503 when the model is not loaded, 400 for an unknown voice, 500 when generation itself threw. */
  status: number
  /** Message for the `{ error }` body. */
  error: string
}

export type SynthesisResult = SynthesisSuccess | SynthesisFailure

/**
 * How a mood colours the voice; every other mood, neutral included, leaves it as it is. It is a tint
 * and no acting: more than this sounds like another person.
 */
export const MOOD_TINTS: ReadonlyMap<string, KokoroTint> = new Map([
  ['smile', { speed: 1.05, cents: 40 }],
  ['concerned', { speed: 0.93, cents: -50 }],
  ['surprised', { speed: 1.04, cents: 50 }],
  ['amused', { speed: 1.02, cents: 25 }],
])

/** How the synthesizer is loaded and what it falls back to. */
export interface KokoroVoiceOptions {
  /** Directory `env.cacheDir` is pointed at before the first `from_pretrained`. */
  modelDir: string
  /** Weight precision passed to `from_pretrained`. */
  dtype: KokoroDtype
  /** Voice used when a synthesis request names none. */
  defaultVoice: string
  /** Its files: while one is not there nothing is loaded. Left out by a check that knows them to be there. */
  model?: Pick<Model, 'files'>
  /** Sink for load progress, load failure, and a process that ended by itself. */
  warn: (message: string) => void
}

/**
 * The Kokoro synthesizer: one lazily started process, shared by every
 * concurrent caller.
 *
 * {@link load} is idempotent and never rejects — it records the reason and
 * leaves the object in `failed`. {@link synthesize} refuses rather than waits
 * when the instance is not ready, because a load takes seconds and
 * the page is expected to poll `/voice/status` until `tts` flips. Once it is
 * ready, concurrent syntheses queue: one generation runs at a time.
 */
export class KokoroVoice {
  private readonly options: KokoroVoiceOptions
  /** The loaded synthesizer. */
  private instance: KokoroEngine | undefined
  /** The one that loads. */
  private starting: KokoroEngine | undefined
  private loading: Promise<void> | undefined
  private failure: string | undefined
  private disposed = false
  private generateQueue: Promise<void> = Promise.resolve()

  constructor(options: KokoroVoiceOptions) {
    this.options = options
  }

  /** Current load progress and voice roster, safe to read at any time. */
  snapshot(): KokoroSnapshot {
    return {
      state: this.state(),
      voices: this.instance === undefined ? [] : [...this.instance.voices],
      ...(this.failure === undefined ? {} : { error: this.failure }),
    }
  }

  /** Begin the load without waiting for it; a load already running or finished is left alone. */
  start(): void {
    void this.load()
  }

  /**
   * Load the model, sharing one in-flight load between concurrent callers. Does nothing while its files are not there.
   * @returns when the instance is ready or the attempt has failed; never rejects.
   */
  load(): Promise<void> {
    if (this.instance !== undefined || this.disposed || this.isMissing) return Promise.resolve()
    this.loading ??= this.run().finally(() => { this.loading = undefined })
    return this.loading
  }

  /**
   * Synthesize one utterance, waiting for any synthesis already queued.
   * @param text - the sentence to speak; already trimmed and length-checked by the caller.
   * @param voice - a voice id from the loaded roster, or undefined for the configured default.
   * @param mood - how it is meant; see {@link MOOD_TINTS}.
   * @returns the WAV bytes, or the status and message the route answers with.
   */
  async synthesize(text: string, voice?: string, mood?: string): Promise<SynthesisResult> {
    const instance = this.instance
    if (instance === undefined) {
      this.start()
      return { ok: false, status: 503, error: this.notReadyMessage() }
    }
    const requested = voice ?? this.options.defaultVoice
    if (!instance.voices.includes(requested)) {
      return { ok: false, status: 400, error: `voice: unknown Kokoro voice ${JSON.stringify(requested)}` }
    }
    const tint = mood === undefined ? undefined : MOOD_TINTS.get(mood)
    try {
      return { ok: true, wav: await this.queueGenerate(() => instance.generate(text, requested, tint)) }
    } catch (error: unknown) {
      return { ok: false, status: 500, error: `voice: Kokoro synthesis failed — ${String(error)}` }
    }
  }

  /** End the process, also one that still loads, and refuse any later load. */
  async dispose(): Promise<void> {
    this.disposed = true
    const engine = this.instance ?? this.starting
    this.instance = undefined
    await engine?.dispose()
  }

  private get isMissing(): boolean {
    return this.options.model !== undefined && !isModelThere(this.options.model)
  }

  private state(): KokoroState {
    if (this.instance !== undefined) return 'ready'
    if (this.loading !== undefined) return 'loading'
    if (this.isMissing) return 'missing'
    return this.failure === undefined ? 'idle' : 'failed'
  }

  private notReadyMessage(): string {
    const state = this.state()
    if (state === 'failed') return `voice: Kokoro is unavailable — ${this.failure}`
    if (state === 'missing') return 'voice: the voice Kokoro is not on this PC yet. The setup of the app fetches it.'
    return `voice: Kokoro is still loading ${KOKORO_MODEL_ID} from ${this.options.modelDir}`
  }

  /**
   * Start one generation once every generation already queued has finished.
   * The process takes one sentence at a time: transformers.js does not serialize
   * `session.run` on its ONNX session, so overlapping calls are unsafe. The
   * page keeps two syntheses in flight by design, so a second caller waits
   * here rather than being refused. Only generation queues — a model that is
   * not loaded and a voice outside the roster are both answered before this.
   * @param generate - the generation to start when the instance is free.
   * @returns what `generate` settled with; a rejection is absorbed by the queue
   * so it neither blocks nor fails the caller behind it.
   */
  private queueGenerate<T>(generate: () => Promise<T>): Promise<T> {
    const result = this.generateQueue.then(generate)
    this.generateQueue = result.then(() => undefined, () => undefined)
    return result
  }

  private async run(): Promise<void> {
    const started = Date.now()
    try {
      const engine = new KokoroProcess({ modelId: KOKORO_MODEL_ID, modelDir: this.options.modelDir, dtype: this.options.dtype })
      this.starting = engine
      await engine.ready
      if (this.disposed) return
      this.instance = engine
      this.failure = undefined
      this.options.warn(`Kokoro ready in ${Date.now() - started}ms, ${engine.voices.length} voices`)
      void engine.gone.then((how) => {
        // Ended by dispose() otherwise.
        if (this.instance !== engine) return
        this.instance = undefined
        this.failure = how
        this.options.warn(`Kokoro is gone and is started again when it is next needed: ${how}`)
      })
    } catch (error: unknown) {
      if (this.disposed) return
      void this.starting?.dispose()
      this.failure = String(error)
      this.options.warn(`Kokoro load failed after ${Date.now() - started}ms — ${this.failure}`)
    } finally {
      this.starting = undefined
    }
  }
}

/**
 * Byte ceiling on a `/voice/tts` body.
 * @param maxTextChars - the configured character ceiling.
 * @returns the character ceiling at worst-case UTF-8 width plus room for the JSON envelope.
 */
export function ttsBodyCap(maxTextChars: number): number {
  return maxTextChars * 4 + 1024
}

/** A body read to completion, or one that ran past its cap. */
type BodyRead = { ok: true; body: Buffer } | { ok: false }

/**
 * Read a request body, stopping the buffering — not the stream — at `cap`.
 * The rest is drained so the 413 still reaches the client on a live connection.
 */
function readBody(req: IncomingMessage, cap: number): Promise<BodyRead> {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    let oversized = false
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > cap) {
        oversized = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => { resolvePromise(oversized ? { ok: false } : { ok: true, body: Buffer.concat(chunks) }) })
    req.on('error', reject)
  })
}

/** Wait for `work`, but no longer than `ms`. */
async function within(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([work, new Promise<void>((resolvePromise) => { timer = setTimeout(resolvePromise, ms) })])
  clearTimeout(timer)
}

/** Parse a JSON object body; an empty or non-object body is `{}`. */
function jsonBody(raw: string): Record<string, unknown> {
  if (raw === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** Read a string field off a parsed body, or undefined when it is absent or another type. */
function strField(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key]
  return typeof value === 'string' ? value : undefined
}

/** Write a JSON response body and end the request. */
function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

// --- Daily voice stats: rollup, persistence, and the windowed response ---

/** Per-day speech (Kokoro) counters. */
export interface TtsDayStats {
  /** Successful syntheses. */
  requests: number
  /** Input characters handed to the synthesizer. */
  textChars: number
  /** WAV bytes produced. */
  wavBytes: number
  /** Syntheses that failed (model not ready, outside-roster voice, synthesis error). */
  errors: number
}

/** Per-day transcription (whisper) counters. */
export interface SttDayStats {
  /** Successful transcriptions. */
  requests: number
  /** Audio bytes uploaded. */
  audioBytes: number
  /** Transcript characters returned. */
  transcriptChars: number
  /** Transcriptions that failed (whisper unreachable or a non-2xx answer). */
  errors: number
}

/** Per-day counters of the questions whether the speaker has finished. */
export interface TurnDayStats {
  /** Questions that got a score. */
  requests: number
  /** How long those took together, in ms. */
  ms: number
  /** Questions that got none (no model, a newer one took its place, the model failed). */
  errors: number
}

/** One local day's voice counters. */
export interface VoiceDayStats {
  /** LOCAL calendar day, `YYYY-MM-DD`. */
  day: string
  tts: TtsDayStats
  stt: SttDayStats
  turn: TurnDayStats
}

/** The in-memory rollup: one cell per local day, keyed `YYYY-MM-DD`. */
export type VoiceStatsRollup = Record<string, VoiceDayStats>

/** The `GET /voice/stats` body for a window. */
export interface VoiceStatsResponse {
  /** Epoch ms the response was computed. */
  generatedAt: number
  range: DayRange
  /** Zero-filled day cells, ascending. */
  days: VoiceDayStats[]
  /** The window's totals, summed over {@link VoiceStatsResponse.days}. */
  totals: { tts: TtsDayStats; stt: SttDayStats; turn: TurnDayStats }
}

function emptyTtsDay(): TtsDayStats {
  return { requests: 0, textChars: 0, wavBytes: 0, errors: 0 }
}

function emptySttDay(): SttDayStats {
  return { requests: 0, audioBytes: 0, transcriptChars: 0, errors: 0 }
}

function emptyTurnDay(): TurnDayStats {
  return { requests: 0, ms: 0, errors: 0 }
}

function emptyVoiceDay(day: string): VoiceDayStats {
  return { day, tts: emptyTtsDay(), stt: emptySttDay(), turn: emptyTurnDay() }
}

/** The outcome of one synthesis, folded into the day's TTS counters. */
export interface TtsOutcome {
  ok: boolean
  /** Input text length; counted only when `ok` is true. */
  textChars: number
  /** Output WAV bytes; counted only when `ok` is true. */
  wavBytes: number
}

/**
 * Fold one synthesis outcome into `rollup[day]`. A success adds its counters;
 * a failure adds one to the error count. Mutates and returns `rollup` for chaining.
 * @param rollup - the rollup to fold into.
 * @param day - the local day key.
 * @param outcome - whether the synthesis succeeded and its byte/char counts.
 * @returns `rollup`.
 */
export function recordTts(rollup: VoiceStatsRollup, day: string, outcome: TtsOutcome): VoiceStatsRollup {
  let cell = rollup[day]
  if (cell === undefined) {
    cell = emptyVoiceDay(day)
    rollup[day] = cell
  }
  if (outcome.ok) {
    cell.tts.requests += 1
    cell.tts.textChars += outcome.textChars
    cell.tts.wavBytes += outcome.wavBytes
  } else {
    cell.tts.errors += 1
  }
  return rollup
}

/** The outcome of one transcription, folded into the day's STT counters. */
export interface SttOutcome {
  ok: boolean
  /** Audio bytes uploaded; counted only when `ok` is true. */
  audioBytes: number
  /** Transcript characters returned; counted only when `ok` is true. */
  transcriptChars: number
}

/**
 * Fold one transcription outcome into `rollup[day]`. A success adds its
 * counters; a failure adds one to the error count. Mutates and returns
 * `rollup` for chaining.
 * @param rollup - the rollup to fold into.
 * @param day - the local day key.
 * @param outcome - whether the transcription succeeded and its byte/char counts.
 * @returns `rollup`.
 */
export function recordStt(rollup: VoiceStatsRollup, day: string, outcome: SttOutcome): VoiceStatsRollup {
  let cell = rollup[day]
  if (cell === undefined) {
    cell = emptyVoiceDay(day)
    rollup[day] = cell
  }
  if (outcome.ok) {
    cell.stt.requests += 1
    cell.stt.audioBytes += outcome.audioBytes
    cell.stt.transcriptChars += outcome.transcriptChars
  } else {
    cell.stt.errors += 1
  }
  return rollup
}

/** The outcome of one question to the turn model, folded into the day's counters. */
export interface TurnOutcome {
  ok: boolean
  /** How long it took; counted only when `ok` is true. */
  ms: number
}

/**
 * Fold one question's outcome into `rollup[day]`. A score adds its counters; a
 * question without one adds one to the error count. Mutates and returns `rollup`
 * for chaining.
 * @param rollup - the rollup to fold into.
 * @param day - the local day key.
 * @param outcome - whether the question got a score, and how long that took.
 * @returns `rollup`.
 */
export function recordTurn(rollup: VoiceStatsRollup, day: string, outcome: TurnOutcome): VoiceStatsRollup {
  let cell = rollup[day]
  if (cell === undefined) {
    cell = emptyVoiceDay(day)
    rollup[day] = cell
  }
  if (outcome.ok) {
    cell.turn.requests += 1
    cell.turn.ms += outcome.ms
  } else {
    cell.turn.errors += 1
  }
  return rollup
}

/**
 * Zero-fill the window's day list from `rollup`, ascending, then sum the window's
 * TTS, STT and turn counters. Days the rollup has never seen read as empty rather than
 * being dropped, so the page's bar strip and totals stay aligned to the window.
 * @param rollup - the accumulated rollup.
 * @param range - the resolved window.
 * @param now - epoch ms, stamped into `generatedAt`.
 * @returns the windowed response.
 */
export function buildVoiceStatsResponse(
  rollup: VoiceStatsRollup,
  range: DayRange,
  now: number,
): VoiceStatsResponse {
  const days = dayRange(range.from, range.to).map(day => rollup[day] ?? emptyVoiceDay(day))
  const totals = { tts: emptyTtsDay(), stt: emptySttDay(), turn: emptyTurnDay() }
  for (const day of days) {
    totals.tts.requests += day.tts.requests
    totals.tts.textChars += day.tts.textChars
    totals.tts.wavBytes += day.tts.wavBytes
    totals.tts.errors += day.tts.errors
    totals.stt.requests += day.stt.requests
    totals.stt.audioBytes += day.stt.audioBytes
    totals.stt.transcriptChars += day.stt.transcriptChars
    totals.stt.errors += day.stt.errors
    totals.turn.requests += day.turn.requests
    totals.turn.ms += day.turn.ms
    totals.turn.errors += day.turn.errors
  }
  return { generatedAt: now, range, days, totals }
}

/**
 * Drop day cells strictly older than `retentionDays` local days before `now`,
 * so the persisted file never grows past the widest window a page can ask for.
 * @param rollup - the rollup to prune.
 * @param retentionDays - how many local days to keep.
 * @param now - epoch ms.
 * @returns `rollup`.
 */
export function pruneRollup(rollup: VoiceStatsRollup, retentionDays: number, now: number): VoiceStatsRollup {
  const ref = new Date(now)
  const cutoff = dayOf(new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - retentionDays).getTime())
  for (const day of Object.keys(rollup)) {
    if (day < cutoff) delete rollup[day]
  }
  return rollup
}

/** A non-negative finite number, or 0 when the value is absent or malformed. */
function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** Coerce an unknown persisted cell into a well-formed {@link VoiceDayStats}. */
function normalizeDayCell(day: string, cell: unknown): VoiceDayStats {
  const c = asRecord(cell)
  const tts = asRecord(c.tts)
  const stt = asRecord(c.stt)
  const turn = asRecord(c.turn)
  return {
    day,
    tts: { requests: num(tts.requests), textChars: num(tts.textChars), wavBytes: num(tts.wavBytes), errors: num(tts.errors) },
    stt: { requests: num(stt.requests), audioBytes: num(stt.audioBytes), transcriptChars: num(stt.transcriptChars), errors: num(stt.errors) },
    turn: { requests: num(turn.requests), ms: num(turn.ms), errors: num(turn.errors) },
  }
}

/**
 * The rollup persisted at `path`. Absent, empty, or unparseable files read as
 * `{}` rather than throwing: the stats file is a convenience, not an authority
 * anything depends on, and a corrupt one must not break the voice routes.
 * @param file - the stats file.
 * @returns the loaded rollup, or `{}`.
 */
export function loadRollup(file: string): VoiceStatsRollup {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  const source = asRecord(parsed)
  const rollup: VoiceStatsRollup = {}
  for (const [day, cell] of Object.entries(source)) {
    if (!DAY_PATTERN.test(day)) continue
    rollup[day] = normalizeDayCell(day, cell)
  }
  return rollup
}

/**
 * Persist the rollup to `file`, creating its parent directory when needed.
 * @param file - the stats file.
 * @param rollup - the rollup to write.
 */
export function writeRollup(file: string, rollup: VoiceStatsRollup): void {
  fs.mkdirSync(dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(rollup, null, 2))
}

/**
 * The handler of `POST /voice/turn`. It keeps and logs nothing of the speech.
 * @param model - what scores it.
 * @param note - hears of every question that reached the model, for the stats.
 * @returns the handler.
 */
export function turnHandler(model: Pick<TurnModel, 'ask'>, note: (outcome: TurnOutcome) => void): WebRoute['handler'] {
  return async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'voice: use POST /voice/turn' })
      return
    }
    const read = await readBody(req, TURN_MAX_BYTES)
    if (!read.ok) {
      sendJson(res, 400, { error: `voice: speech over ${TURN_MAX_BYTES} bytes, 8 s` })
      return
    }
    if (read.body.length === 0 || read.body.length % 2 !== 0) {
      sendJson(res, 400, { error: 'voice: expected 16-bit samples, mono at 16 kHz' })
      return
    }
    const answer = await model.ask(read.body)
    if (!answer.ok) {
      note({ ok: false, ms: 0 })
      sendJson(res, answer.status, { error: answer.error })
      return
    }
    note({ ok: true, ms: answer.ms })
    sendJson(res, 200, { p: answer.p, ms: answer.ms })
  }
}

/**
 * Install the status, transcription, speech, turn, and stats routes.
 * @param ctx - context carrying the web server service.
 * @param config - the validated whisper endpoint, model settings and caps.
 */
export function apply(ctx: Context, config: Config): void {
  // A wrong one is refused at the start, and not only when somebody speaks.
  if (config.whisperUrl !== '') whisperBaseUrl(config.whisperUrl)
  const models = talkModels(config)
  const kokoroModel = models.find(({ id }) => id === 'kokoro')
  const kokoro = new KokoroVoice({
    modelDir: config.kokoroModelDir,
    dtype: config.kokoroDtype,
    defaultVoice: config.kokoroVoice,
    ...kokoroModel === undefined ? {} : { model: kokoroModel },
    warn: message => ctx.logger.info(`voice: ${message}`),
  })
  const turn = new TurnModel({
    modelPath: config.turnModelPath,
    info: message => ctx.logger.info(`voice: ${message}`),
    warn: message => ctx.logger.warn(`voice: ${message}`),
  })

  // The daily voice rollup, loaded once and written back on a debounce. The
  // file is its only durable home, so a dirty flag plus a single unref'd timer
  // batches the per-call writes and a synchronous flush on dispose guarantees a
  // shutdown does not drop the last batch.
  const rollup = loadRollup(config.statsPath)
  let statsDirty = false
  let statsTimer: ReturnType<typeof setTimeout> | undefined
  const flushStats = (): void => {
    if (statsTimer !== undefined) {
      clearTimeout(statsTimer)
      statsTimer = undefined
    }
    if (!statsDirty) return
    statsDirty = false
    pruneRollup(rollup, config.retentionDays, Date.now())
    try {
      writeRollup(config.statsPath, rollup)
    } catch (error: unknown) {
      ctx.logger.warn(`voice: stats save to ${config.statsPath} failed — ${String(error)}`)
    }
  }
  const markStatsDirty = (): void => {
    statsDirty = true
    if (statsTimer !== undefined) return
    statsTimer = setTimeout(flushStats, STATS_SAVE_DEBOUNCE_MS)
    statsTimer.unref?.()
  }

  let isFfmpegTold = false
  /** A sentence in the smallest of the forms a page can read, which is as it is for one that names none. */
  const inForm = async (wav: Buffer, accepted: string): Promise<{ type: string; bytes: Uint8Array; samples?: number }> => {
    if (config.ffmpeg !== '' && accepted.includes(MP3_MEDIA_TYPE)) {
      try {
        return { type: MP3_MEDIA_TYPE, ...await mp3Of(config.ffmpeg, wav) }
      } catch (error: unknown) {
        if (!isFfmpegTold) ctx.logger.warn(`voice: no MP3 from ${config.ffmpeg}, so pages get a larger form: ${String(error)}`)
        isFfmpegTold = true
      }
    }
    const small = accepted.includes(ADPCM_MEDIA_TYPE) ? compressWav(wav) : null
    return small === null ? { type: WAV_MEDIA_TYPE, bytes: wav } : { type: ADPCM_MEDIA_TYPE, bytes: small }
  }

  const statusHandler: WebRoute['handler'] = async (req, res) => {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'voice: use GET /voice/status' })
      return
    }
    // Begun first, because the answer waits for it. Kokoro takes longer to load, elsewhere, and is only waited for when that is asked for.
    const turnLoad = within(turn.start(), TURN_LOAD_WAIT_MS)
    const isPatient = new URL(req.url ?? '/', 'http://x').searchParams.get('loaded') === '1'
    const kokoroLoad = within(kokoro.load(), isPatient ? KOKORO_LOAD_WAIT_MS : 0)
    const probe = config.whisperUrl === '' ? Promise.resolve(false) : probeWhisper(config.whisperUrl, WHISPER_PROBE_TIMEOUT_MS)
    const [reachable] = await Promise.all([probe, turnLoad, kokoroLoad])
    sendJson(res, 200, voiceStatus(reachable, kokoro.snapshot(), config.kokoroVoice, turn.isReady, models.filter(model => !isModelThere(model)).map(({ id }) => id)))
  }

  const sttHandler: WebRoute['handler'] = async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'voice: use POST /voice/stt' })
      return
    }
    const read = await readBody(req, config.maxAudioBytes)
    if (!read.ok) {
      sendJson(res, 413, { error: `voice: audio body over ${config.maxAudioBytes} bytes` })
      return
    }
    if (config.whisperUrl === '') {
      sendJson(res, 502, { error: 'voice: there is no Whisper running on this PC' })
      return
    }
    const audio = req.headers['content-type'] === ADPCM_MEDIA_TYPE ? expandWav(read.body) : read.body
    if (audio === null) {
      sendJson(res, 400, { error: `voice: not a recording of ${ADPCM_MEDIA_TYPE}` })
      return
    }
    // The ceiling is about how much there is to transcribe, however small it was on the way.
    if (audio.length > config.maxAudioBytes) {
      sendJson(res, 413, { error: `voice: audio body over ${config.maxAudioBytes} bytes` })
      return
    }
    const result = await transcribe({ inferenceUrl: whisperInferenceUrl(config.whisperUrl), audio, lang: requestLanguage(req.url) })
    const day = dayOf(Date.now())
    if (!result.ok) {
      recordStt(rollup, day, { ok: false, audioBytes: read.body.length, transcriptChars: 0 })
      markStatsDirty()
      sendJson(res, result.status, { error: result.error })
      return
    }
    recordStt(rollup, day, { ok: true, audioBytes: read.body.length, transcriptChars: result.text.length })
    markStatsDirty()
    sendJson(res, 200, { text: result.text })
  }

  const ttsHandler: WebRoute['handler'] = async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'voice: use POST /voice/tts' })
      return
    }
    const read = await readBody(req, ttsBodyCap(config.maxTextChars))
    if (!read.ok) {
      sendJson(res, 413, { error: `voice: text over ${config.maxTextChars} characters` })
      return
    }
    const body = jsonBody(read.body.toString('utf8'))
    const text = strField(body, 'text')?.trim() ?? ''
    if (text === '') {
      sendJson(res, 400, { error: 'voice: expected { text: string, voice?: string, mood?: string }' })
      return
    }
    if (text.length > config.maxTextChars) {
      sendJson(res, 413, { error: `voice: text over ${config.maxTextChars} characters` })
      return
    }
    const result = await kokoro.synthesize(text, strField(body, 'voice'), strField(body, 'mood'))
    const day = dayOf(Date.now())
    if (!result.ok) {
      recordTts(rollup, day, { ok: false, textChars: text.length, wavBytes: 0 })
      markStatsDirty()
      sendJson(res, result.status, { error: result.error })
      return
    }
    recordTts(rollup, day, { ok: true, textChars: text.length, wavBytes: result.wav.length })
    markStatsDirty()
    const { type, bytes, samples } = await inForm(result.wav, req.headers.accept ?? '')
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': bytes.length,
      'Cache-Control': 'no-store',
      ...samples === undefined ? {} : { [SAMPLES_HEADER]: samples },
    })
    res.end(bytes)
  }

  const statsHandler: WebRoute['handler'] = async (req, res) => {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'voice: use GET /voice/stats' })
      return
    }
    const search = new URL(req.url ?? '/', 'http://x').searchParams
    const range = parseWindow(search, Date.now(), config.historyDays)
    if ('error' in range) {
      sendJson(res, 400, { error: range.error })
      return
    }
    sendJson(res, 200, buildVoiceStatsResponse(rollup, range, Date.now()))
  }

  ctx.effect(() => () => kokoro.dispose(), 'voice: Kokoro process')
  ctx.effect(() => () => turn.dispose(), 'voice: turn model')
  ctx.effect(() => () => { flushStats() }, 'voice: stats save flush')

  /** Offer a route to pages of this app on this PC, and to nobody else. */
  const route = (path: string, handler: WebRoute['handler']): void => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path,
      handler: (req, res) => {
        if (isLocalRequest(req)) return handler(req, res)
        sendJson(res, 403, { error: 'voice: only pages of this app on this PC can use this' })
      },
    }), `voice: ${path}`)
  }

  route('/voice/status', statusHandler)
  route('/voice/stt', sttHandler)
  route('/voice/tts', ttsHandler)
  route('/voice/turn', turnHandler(turn, (outcome) => {
    recordTurn(rollup, dayOf(Date.now()), outcome)
    markStatsDirty()
  }))
  route('/voice/stats', statsHandler)

  ctx.logger.info(`voice: ${config.whisperUrl === '' ? 'no whisper' : `whisper at ${config.whisperUrl}`}, Kokoro ${config.kokoroDtype} from ${config.kokoroModelDir}, stats at ${config.statsPath}`)
}
