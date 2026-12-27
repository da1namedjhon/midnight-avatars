/**
 * Speech detection for the live voice session: Silero VAD v5 run in the page by
 * onnxruntime-web, and the energy endpointer it falls back to when it cannot
 * load.
 *
 * Three layers. {@link createSpeechDetector} is the decision: a pure function
 * over a stream of speech probabilities that reports where a stretch of speech
 * starts, that it is still going, and where it ends. {@link loadSileroModel} is
 * the probability: one ONNX session, fed one 32 ms frame at a time.
 * {@link openSpeechSensor} puts the two together, and is what decides whether
 * the user may interrupt playback: only a detector that can tell a voice from
 * noise may stop a reply, so the energy fallback runs with
 * {@link SpeechSensor.bargeIn} off.
 *
 * The runtime is not built into the page. It is imported at run time
 * from {@link VAD_BASE}, where the host serves it, through a specifier the
 * bundler cannot see. No React and no DOM import, so the module loads
 * without a page.
 */

import { createEndpointer } from './voice-local.ts'
import { MAX_UTTERANCE_MS } from './voice-settings.ts'

/** Where the host serves the runtime, its wasm and the model. */
export const VAD_BASE = '/voice/vad/'
const RUNTIME_FILE = 'ort.wasm.min.mjs'
const MODEL_FILE = 'silero_vad.onnx'

/** The rate Silero is run at, and the only one the frame and context sizes below are right for. */
export const VAD_SAMPLE_RATE = 16_000
/** Samples in one frame: Silero v5 accepts exactly this many at 16 kHz. */
export const VAD_FRAME_SAMPLES = 512
/** Samples of the previous frame the model wants in front of each new one. */
const CONTEXT_SAMPLES = 64
/** The recurrent state's dimensions. */
const STATE_DIMS: readonly number[] = [2, 1, 128]
const STATE_SIZE = 256
const MS_PER_SECOND = 1_000

/** A frame at or above this opens a stretch of speech; Silero's own default. */
const START_THRESHOLD = 0.5
/**
 * A frame below this counts as silence once speech is open. Lower than
 * {@link START_THRESHOLD}, by the margin Silero's reference code uses, so a
 * probability hovering around one line does not cut a word in pieces.
 */
const END_THRESHOLD = 0.35
/** Silence that closes a stretch. Short: the pause window runs on top of it, measured from the same instant. */
const END_SILENCE_MS = 192
/** A stretch shorter than this is a click or a breath, not a word. */
const MIN_SPEECH_MS = 96

/**
 * What one frame told the detector. A stretch of speech is `start`, then
 * `speech` for every voiced frame once the stretch is long enough to count,
 * then `end`; a stretch that never got that long is `start` then `misfire`.
 */
export type SpeechEvent =
  | {
    readonly kind: 'start'
    /** How much voiced audio it took to say so: speech really began this far back. */
    readonly speechMs: number
  }
  | {
    readonly kind: 'speech'
    /** From the first voiced frame to this one, the short dips between them included. */
    readonly speechMs: number
  }
  | {
    readonly kind: 'end'
    readonly speechMs: number
    /** How long ago the last voiced frame was: speech really ended this far back. */
    readonly silenceMs: number
  }
  | { readonly kind: 'misfire' }

export interface SpeechDetectorOptions {
  startThreshold?: number
  endThreshold?: number
  endSilenceMs?: number
  minSpeechMs?: number
}

export interface SpeechDetector {
  /**
   * Take one frame's verdict.
   * @param probability - the model's speech probability, 0..1.
   * @param frameMs - how much audio the frame holds.
   * @returns what changed, or null when nothing did.
   */
  push(probability: number, frameMs: number): SpeechEvent | null
  /** Forget an open stretch without reporting its end. */
  reset(): void
}

/**
 * Build the decision half of the detector.
 * @param options - the four tunables; Silero's own defaults without them.
 * @returns a detector fed one probability at a time.
 */
export function createSpeechDetector(options: SpeechDetectorOptions = {}): SpeechDetector {
  const startThreshold = options.startThreshold ?? START_THRESHOLD
  const endThreshold = options.endThreshold ?? END_THRESHOLD
  const endSilenceMs = options.endSilenceMs ?? END_SILENCE_MS
  const minSpeechMs = options.minSpeechMs ?? MIN_SPEECH_MS
  let open = false
  let speechMs = 0
  let silenceMs = 0

  const reset = (): void => {
    open = false
    speechMs = 0
    silenceMs = 0
  }

  return {
    push(probability: number, frameMs: number): SpeechEvent | null {
      if (!open) {
        if (probability < startThreshold) return null
        open = true
        speechMs = frameMs
        return { kind: 'start', speechMs }
      }
      if (probability >= endThreshold) {
        // The dip that just ended was inside the stretch, so it counts as speech.
        speechMs += silenceMs + frameMs
        silenceMs = 0
        return speechMs >= minSpeechMs ? { kind: 'speech', speechMs } : null
      }
      silenceMs += frameMs
      if (silenceMs < endSilenceMs) return null
      const event: SpeechEvent = speechMs >= minSpeechMs
        ? { kind: 'end', speechMs, silenceMs }
        : { kind: 'misfire' }
      reset()
      return event
    },
    reset,
  }
}

export interface Reframer {
  /**
   * Take one captured frame of any length.
   * @param samples - mono samples at the model's rate.
   * @returns every whole frame that is now complete, oldest first.
   */
  push(samples: Float32Array): Float32Array[]
}

/**
 * Cut a stream of arbitrary frames into frames of one exact size. A capture
 * whose context runs at another rate resamples to a length that is off by a
 * sample, and the model refuses anything but its own size.
 * @param size - samples per emitted frame.
 * @returns the reframer.
 */
export function createReframer(size: number): Reframer {
  let pending = new Float32Array(size)
  let filled = 0
  return {
    push(samples: Float32Array): Float32Array[] {
      const frames: Float32Array[] = []
      let offset = 0
      while (offset < samples.length) {
        const taken = Math.min(size - filled, samples.length - offset)
        pending.set(samples.subarray(offset, offset + taken), filled)
        filled += taken
        offset += taken
        if (filled < size) continue
        frames.push(pending)
        pending = new Float32Array(size)
        filled = 0
      }
      return frames
    },
  }
}

/** The members of an ort tensor this module reads. */
interface OrtTensor {
  readonly data: ArrayLike<number | bigint>
}

/** The slice of onnxruntime-web this module drives; the package is served, never bundled. */
export interface OrtRuntime {
  env: { wasm: { numThreads?: number; wasmPaths?: string } }
  Tensor: new (
    type: 'float32' | 'int64',
    data: Float32Array | BigInt64Array,
    dims: readonly number[],
  ) => OrtTensor
  InferenceSession: {
    create(url: string): Promise<OrtSession>
  }
}

interface OrtSession {
  readonly inputNames: readonly string[]
  readonly outputNames: readonly string[]
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>
}

/** One loaded model and the recurrent state it carries between frames. */
export interface VadModel {
  /**
   * Score one frame. Calls must not overlap: each one reads the state the last
   * one wrote.
   * @param frame - exactly {@link VAD_FRAME_SAMPLES} samples at 16 kHz.
   * @returns the speech probability, 0..1.
   */
  probability(frame: Float32Array): Promise<number>
  /** Forget everything heard so far, for the start of a session. */
  reset(): void
}

/** How the runtime module is fetched; a test passes its own. */
export type ImportRuntime = (url: string) => Promise<OrtRuntime>

/**
 * Import the runtime from the host. The specifier is a parameter, so the
 * bundler has nothing to resolve and leaves the import for the browser.
 * @param url - the module's absolute URL.
 * @returns the runtime's namespace.
 */
const importFromHost: ImportRuntime = async url => await import(/* @vite-ignore */ url) as OrtRuntime

/**
 * The one name in a list that a pattern picks, for a model whose tensors are
 * named by whoever exported it.
 * @param names - the session's input or output names.
 * @param matches - what the wanted name satisfies.
 * @param role - what the tensor is, for the error.
 * @returns the name.
 * @throws Error when no name matches: the file is not a model this module can run.
 */
function tensorName(names: readonly string[], matches: (name: string) => boolean, role: string): string {
  const name = names.find(matches)
  if (name === undefined) throw new Error(`voice activity model has no ${role} tensor (${names.join(', ')})`)
  return name
}

/**
 * Load the runtime and the model, single-threaded: the page is not
 * cross-origin isolated, so there is no shared memory for wasm threads.
 * @param origin - the page's origin; the runtime resolves its wasm against an absolute URL only.
 * @param importRuntime - how the runtime module is fetched.
 * @returns the model, its state cleared.
 */
export async function loadSileroModel(
  origin: string,
  importRuntime: ImportRuntime = importFromHost,
): Promise<VadModel> {
  const base = new URL(VAD_BASE, origin).href
  const ort = await importRuntime(base + RUNTIME_FILE)
  ort.env.wasm.numThreads = 1
  ort.env.wasm.wasmPaths = base
  const session = await ort.InferenceSession.create(base + MODEL_FILE)

  const stateIn = tensorName(session.inputNames, name => /state/i.test(name), 'state input')
  const rateIn = tensorName(session.inputNames, name => /^(?:sr|sample_?rate)$/i.test(name), 'sample-rate input')
  const audioIn = tensorName(session.inputNames, name => name !== stateIn && name !== rateIn, 'audio input')
  const stateOut = tensorName(session.outputNames, name => /state/i.test(name), 'state output')
  const scoreOut = tensorName(session.outputNames, name => name !== stateOut, 'probability output')

  const rate = new ort.Tensor('int64', BigInt64Array.from([BigInt(VAD_SAMPLE_RATE)]), [])
  const blankState = (): OrtTensor => new ort.Tensor('float32', new Float32Array(STATE_SIZE), STATE_DIMS)
  /** The previous frame's tail, then the frame being scored. */
  const window = new Float32Array(CONTEXT_SAMPLES + VAD_FRAME_SAMPLES)
  let state = blankState()

  return {
    async probability(frame: Float32Array): Promise<number> {
      window.copyWithin(0, VAD_FRAME_SAMPLES)
      window.set(frame, CONTEXT_SAMPLES)
      const result = await session.run({
        [audioIn]: new ort.Tensor('float32', window, [1, window.length]),
        [stateIn]: state,
        [rateIn]: rate,
      })
      state = result[stateOut] ?? state
      return Number(result[scoreOut]?.data[0] ?? 0)
    },
    reset(): void {
      window.fill(0)
      state = blankState()
    },
  }
}

/** What the live session feeds its microphone frames to. */
export interface SpeechSensor {
  /** Whether this sensor tells a voice from noise well enough to interrupt playback on. */
  readonly bargeIn: boolean
  /**
   * Take one frame. Calls must not overlap.
   * @param frame - {@link VAD_FRAME_SAMPLES} samples at 16 kHz.
   * @returns what the frame changed, or null.
   */
  push(frame: Float32Array): Promise<SpeechEvent | null>
  /** Forget an open stretch of speech, for a microphone that was muted or ignored for a while. */
  reset(): void
}

/**
 * The energy endpointer behind the detector's own events. It needs 250 ms of
 * loudness before it calls anything speech, so `start` and the first `speech`
 * are one frame apart rather than a whole minimum apart.
 * @returns the fallback sensor, with barge-in off.
 */
export function createEnergySensor(): SpeechSensor {
  const minSpeechMs = 250
  const endpointer = createEndpointer({
    sampleRate: VAD_SAMPLE_RATE,
    silenceMs: END_SILENCE_MS,
    minSpeechMs,
    maxMs: MAX_UTTERANCE_MS,
  })
  let open = false
  let speechMs = 0
  const push = (frame: Float32Array): SpeechEvent | null => {
    const state = endpointer.push(frame)
    if (state === 'idle') return null
    if (state === 'end') {
      endpointer.reset()
      open = false
      return { kind: 'end', speechMs, silenceMs: END_SILENCE_MS }
    }
    if (!open) {
      open = true
      speechMs = minSpeechMs
      return { kind: 'start', speechMs }
    }
    speechMs += (frame.length / VAD_SAMPLE_RATE) * MS_PER_SECOND
    return { kind: 'speech', speechMs }
  }
  return {
    bargeIn: false,
    push: frame => Promise.resolve(push(frame)),
    reset(): void {
      endpointer.reset()
      open = false
      speechMs = 0
    },
  }
}

/** How long the model may take to arrive before the session starts without it. */
const LOAD_TIMEOUT_MS = 10_000

/**
 * The sensor a session listens with: Silero when it loads, the energy
 * endpointer when it does not. A model that loaded and then failed on a frame
 * hands over the same way, so a session never goes deaf.
 * @param load - fetches the model; memoized by the caller so a second session pays nothing.
 * @param onFallback - called once with the reason when the energy endpointer takes over.
 * @returns the sensor; it never rejects.
 */
export async function openSpeechSensor(
  load: () => Promise<VadModel>,
  onFallback: (reason: string) => void,
): Promise<SpeechSensor> {
  const energy = createEnergySensor()
  const reasonOf = (error: unknown): string => error instanceof Error ? error.message : 'unknown error'
  let model: VadModel
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    model = await Promise.race([
      load(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new Error('the voice activity model took too long to load')) }, LOAD_TIMEOUT_MS)
      }),
    ])
  } catch (error) {
    onFallback(reasonOf(error))
    return energy
  } finally {
    clearTimeout(timer)
  }
  model.reset()
  const detector = createSpeechDetector()
  let failed = false
  return {
    get bargeIn(): boolean { return !failed },
    async push(frame: Float32Array): Promise<SpeechEvent | null> {
      if (failed) return await energy.push(frame)
      try {
        const probability = await model.probability(frame)
        return detector.push(probability, (frame.length / VAD_SAMPLE_RATE) * MS_PER_SECOND)
      } catch (error) {
        failed = true
        onFallback(reasonOf(error))
        // An open stretch must not be left open by a detector nobody feeds any more.
        return { kind: 'misfire' }
      }
    },
    reset(): void {
      model.reset()
      detector.reset()
      energy.reset()
    },
  }
}
