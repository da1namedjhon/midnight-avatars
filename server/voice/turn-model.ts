/**
 * Smart Turn: how likely it is that the speaker has finished, judged by the sound of
 * the last seconds and not by the words. The model runs on this PC's processor.
 *
 * One question takes some 35 ms, and holds up the server's event loop twice: about
 * 10 ms for the features, then about 20 ms for the model, with everything that waits
 * let through between them. It has no thread of its own because `onnxruntime-node`
 * works on one thread of a process only: Kokoro uses it on this one, and a second
 * thread that did would abort the whole server.
 *
 * Without the model the live voice session only waits the full pause, as it does when
 * an answer is late. So a load that failed is not tried again: it is logged once, and
 * every question is refused until the server starts again. A file that is not there is
 * another matter: it may be fetched meanwhile, so it is looked for each time.
 *
 * Speech is held in memory for as long as its question takes, and is neither kept,
 * logged nor written.
 *
 * @module voice/turn-model
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { logMel, MEL_BANDS, MEL_FRAMES, SPEECH_SAMPLES } from './log-mel.ts'

/** The most bytes of one question: 8 s of 16-bit samples. */
export const TURN_MAX_BYTES = SPEECH_SAMPLES * 2

/** Threads one run computes on, the calling one included. */
const THREADS = 2

/** Runs on silence before the first question, which would otherwise take longer than the others. */
const WARM_RUNS = 3

/** A question that was scored. */
export interface TurnScore {
  ok: true
  /** 0 for certainly not finished, 1 for certainly finished. */
  p: number
  /** How long it took, the wait for the one before included, in whole ms. */
  ms: number
}

/** A question that was not, with the status and body the route answers with. */
export interface TurnRefusal {
  ok: false
  /** 503 without a model, 409 when a newer question took its place, 500 when the model failed on it. */
  status: number
  /** Message for the `{ error }` body. */
  error: string
}

export type TurnAnswer = TurnScore | TurnRefusal

/** A loaded model. */
export interface TurnScorer {
  /**
   * @param speech - mono samples at 16 kHz.
   * @returns how likely it is that the speaker has finished, 0 to 1.
   */
  score: (speech: Int16Array) => Promise<number>
  /** Give its memory back. */
  release: () => Promise<void>
}

/** Where the model is, and who hears of it. */
export interface TurnModelOptions {
  /** The ONNX file; '' switches the model off. */
  modelPath: string
  /** Takes the line that says it is ready. */
  info: (message: string) => void
  /** Takes the one line that says why there is none. */
  warn: (message: string) => void
  /** Loads the file; {@link loadSmartTurn} unless a check puts a stand-in here. */
  load?: (modelPath: string) => Promise<TurnScorer>
}

/** The file of the model is not there. */
export class MissingModelError extends Error {}

/** The part of `onnxruntime-node` used here. */
interface Runtime {
  InferenceSession: {
    create: (path: string, options: { intraOpNumThreads: number; interOpNumThreads: number }) => Promise<{
      inputNames: readonly string[]
      outputNames: readonly string[]
      run: (feeds: Record<string, object>) => Promise<Record<string, { data: ArrayLike<number> }>>
      release: () => Promise<void>
    }>
  }
  Tensor: new (type: 'float32', data: Float32Array, dims: readonly number[]) => object
}

/**
 * Load Smart Turn with the runtime `@huggingface/transformers` installs for Kokoro, found
 * through that package's own dependency chain, so no version is named here.
 * @param modelPath - the ONNX file.
 * @returns the model, which has run on silence and is as fast as it gets.
 * @throws {MissingModelError} when there is no such file.
 */
export async function loadSmartTurn(modelPath: string): Promise<TurnScorer> {
  if (!existsSync(modelPath)) throw new MissingModelError('the file is not there')
  const transformers = createRequire(import.meta.url).resolve('@huggingface/transformers')
  const { InferenceSession, Tensor } = createRequire(transformers)('onnxruntime-node') as Runtime
  const session = await InferenceSession.create(modelPath, { intraOpNumThreads: THREADS, interOpNumThreads: 1 })
  const [input = '', output = ''] = [session.inputNames[0], session.outputNames[0]]
  const score = async (speech: Int16Array): Promise<number> => {
    const result = await session.run({ [input]: new Tensor('float32', logMel(speech), [1, MEL_BANDS, MEL_FRAMES]) })
    return result[output]?.data[0] ?? NaN
  }
  for (let run = 0; run < WARM_RUNS; run++) await score(new Int16Array(SPEECH_SAMPLES))
  return { score, release: () => session.release() }
}

/** The model as the route uses it: loaded once by the first {@link start}, and asked one question at a time. */
export class TurnModel {
  private readonly options: TurnModelOptions
  private scorer: TurnScorer | undefined
  private loading: Promise<void> | undefined
  /** Why there is no model and will be none. */
  private ended: string | undefined
  /** Whether its file was not there when it was last looked for. */
  private isMissing = false
  private isBusy = false
  /** Lets the question go on that waits; false when it has lost its place. There is one at most, so none waits for longer than one run. */
  private next: ((hasPlace: boolean) => void) | undefined

  constructor(options: TurnModelOptions) {
    this.options = options
    if (options.modelPath === '') this.ended = 'turnModelPath is empty'
  }

  /** Whether a question would be scored now. */
  get isReady(): boolean {
    return this.scorer !== undefined && this.ended === undefined
  }

  /**
   * Begin to load, unless that has been done. While the file is not there, each call looks again.
   * @returns when the model is ready or there will be none; never rejects.
   */
  start(): Promise<void> {
    if (this.ended !== undefined && this.loading === undefined) return Promise.resolve()
    this.loading ??= this.load()
    return this.loading
  }

  /**
   * Score some speech. One question is computed at a time and one can wait; a newer one
   * takes the place of the one that waits, which is refused.
   * @param pcm - 16-bit little-endian samples, mono at 16 kHz: an even number of bytes, no more than {@link TURN_MAX_BYTES}.
   * @returns the score, or why there is none; never rejects.
   */
  async ask(pcm: Uint8Array): Promise<TurnAnswer> {
    if (!this.isReady) {
      void this.start()
      return this.noModel()
    }
    const asked = performance.now()
    if (!await this.place()) {
      return this.isReady ? { ok: false, status: 409, error: 'voice: a newer question took the place of this one' } : this.noModel()
    }
    try {
      if (this.scorer === undefined || !this.isReady) return this.noModel()
      // Copied, because samples have to begin at an even address.
      const p = await this.scorer.score(new Int16Array(new Uint8Array(pcm).buffer))
      if (!(p >= 0 && p <= 1)) throw new Error(`it answered ${String(p)}, not a number from 0 to 1`)
      return { ok: true, p, ms: Math.round(performance.now() - asked) }
    } catch (error: unknown) {
      return { ok: false, status: 500, error: `voice: the turn model failed: ${String(error)}` }
    } finally {
      this.leave()
    }
  }

  /**
   * Refuse what waits and what is still asked, and release the model.
   * @returns once the run it was at is over and its memory is given back; a load still going on releases on arrival.
   */
  async dispose(): Promise<void> {
    this.ended ??= 'the app is ending'
    await this.place()
    const { scorer } = this
    this.scorer = undefined
    await scorer?.release()
    this.leave()
  }

  private async load(): Promise<void> {
    const started = performance.now()
    try {
      const scorer = await (this.options.load ?? loadSmartTurn)(this.options.modelPath)
      if (this.ended !== undefined) {
        await scorer.release()
        return
      }
      this.scorer = scorer
      this.isMissing = false
      this.options.info(`turn model ready in ${Math.round(performance.now() - started)}ms`)
    } catch (error: unknown) {
      if (this.ended !== undefined) return
      const isFirst = !this.isMissing
      this.isMissing = error instanceof MissingModelError
      if (this.isMissing) this.loading = undefined
      else this.ended = String(error)
      if (isFirst || !this.isMissing) this.options.warn(`no turn model, so live voice waits the full pause: ${this.options.modelPath}: ${this.ended ?? 'the file is not there'}`)
    }
  }

  /** Wait until nothing is computed any more. */
  private place(): Promise<boolean> {
    if (!this.isBusy) {
      this.isBusy = true
      return Promise.resolve(true)
    }
    this.next?.(false)
    return new Promise((resolve) => { this.next = resolve })
  }

  private leave(): void {
    const { next } = this
    this.next = undefined
    if (next === undefined) this.isBusy = false
    else next(true)
  }

  private noModel(): TurnRefusal {
    const why = this.ended ?? (this.isMissing ? 'its file is not on this PC' : undefined)
    return { ok: false, status: 503, error: why === undefined ? 'voice: the turn model is still loading' : `voice: no turn model: ${why}` }
  }
}
