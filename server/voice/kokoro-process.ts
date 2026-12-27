/**
 * Kokoro in a process of its own, as the server sees it. `kokoro-child.ts` is what runs there.
 *
 * `onnxruntime-node` computes on the JavaScript thread, although its `run` returns a promise. A
 * sentence therefore stops everything on the event loop it is made on for as long as it takes: 0.4 s
 * for 50 characters and 2.3 s for 300 on a fast processor. The next sentence is made while the one
 * before begins to sound, so in the server that held back the very pictures the talking face needed
 * then, and its lips began late or not at all.
 *
 * It is a process and not a worker thread because that runtime works on one thread of a process only,
 * and the turn model has it in the server.
 *
 * It is made just when the page and the face have the most to do, so it takes half of the processor at
 * most; see {@link speechThreads}.
 *
 * The process belongs to the server: {@link KokoroProcess.dispose} kills it, which loses nothing, and
 * it goes with a server that was killed.
 *
 * @module voice/kokoro-process
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'
import { scrubbedParentEnv } from '../host/platform.ts'

/** Weight precision Kokoro is loaded at. The smaller ones save space on the drive, not time: on a processor `fp32` speaks about three times as fast as `q8`. */
export type KokoroDtype = 'fp32' | 'fp16' | 'q8' | 'q4' | 'q4f16'

/** What to load. */
export interface KokoroSource {
  /** The Hugging Face repository of the weights. */
  modelId: string
  /** The cache directory they are in. Nothing is fetched into it from here; see `model-fetch.ts`. */
  modelDir: string
  dtype: KokoroDtype
}

/** A colouring of the voice. */
export interface KokoroTint {
  /** How fast it speaks, as a multiple of its own speed. */
  speed: number
  /** How much higher it sounds, in hundredths of a semitone; below 0 for lower. The length is that of `speed` alone. */
  cents: number
}

/** One sentence to make. */
export interface KokoroOrder {
  text: string
  voice: string
  /** Absent for the voice as it is. */
  tint?: KokoroTint
}

/** What the process says: `ready` or `error` once it has loaded, and `sound` or `error` to every order. */
export type KokoroAnswer =
  | { type: 'ready'; voices: string[] }
  | { type: 'sound'; wav: Uint8Array<ArrayBuffer> }
  | { type: 'error'; message: string }

/** A loaded synthesizer. */
export interface KokoroEngine {
  /** The ids of the voices it has. */
  readonly voices: readonly string[]
  /**
   * Make one sentence. The caller waits for one before it asks for the next.
   * @param text - the sentence.
   * @param voice - one of {@link voices}.
   * @param tint - how to colour the voice; as it is without one.
   * @returns a complete WAV file.
   */
  generate(text: string, voice: string, tint?: KokoroTint): Promise<Buffer>
  /**
   * End it, whatever it is doing; a sentence it was making is rejected.
   * @returns when it is gone.
   */
  dispose(): Promise<void>
}

/** The most threads a sentence is made on. 16 make it in three quarters of the time of 8, and more were not tried. */
const MOST_THREADS = 16

/**
 * On how many threads a sentence is made: half of what the processor can run at once, so that the other half is always left for the page
 * and the talking face.
 *
 * onnxruntime by itself takes one for each core, and they wait for each other without sleeping. When others need the processor too, all of
 * them wait at full load for one that does not get its turn. With 16 of them on 8 logical processors, and beside them as much work as a
 * page and a face have, a sentence of 9 s took 5.9 s to make and 35 s of processor time, and nearly every picture was late. With 4 that
 * sleep it took 1.6 s and 4.5 s, and one picture in a thousand was.
 *
 * The process keeps its usual priority: a lower one gains the page nothing, and doubles the time while a build takes the whole processor.
 * @param processors - how many logical processors there are.
 * @returns the number of threads.
 */
export function speechThreads(processors: number): number {
  return Math.max(2, Math.min(MOST_THREADS, Math.floor(processors / 2)))
}

/** How much of its stderr is kept for the log. */
const STDERR_TAIL = 2048

/** A running synthesizer. Construction starts it. */
export class KokoroProcess implements KokoroEngine {
  voices: readonly string[] = []
  /** Settles when the model is loaded, or could not be. */
  readonly ready: Promise<void>
  /** Resolves when the process is gone, with how that came, in words. */
  readonly gone: Promise<string>
  private readonly child: ChildProcess
  /** Whoever waits for an answer: there is one at most. */
  private waiting: { resolve: (answer: KokoroAnswer) => void; reject: (error: Error) => void } | undefined
  /** How it ended; undefined while it runs. */
  private end: string | undefined

  constructor({ modelId, modelDir, dtype }: KokoroSource) {
    // The flags of the server are not passed on: with some of them node would run the server's code again.
    const program = fileURLToPath(new URL('kokoro-child.ts', import.meta.url))
    this.child = spawn(process.execPath, [program, modelId, modelDir, dtype, String(speechThreads(availableParallelism()))], {
      env: scrubbedParentEnv(),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'advanced',
      windowsHide: true,
    })
    let detail = ''
    this.child.stderr?.on('data', (chunk: Buffer) => { detail = (detail + chunk.toString('utf8')).slice(-STDERR_TAIL) })
    this.gone = new Promise((resolve) => {
      const over = (how: string): void => {
        this.end ??= detail.trim() === '' ? how : `${how}: ${detail.trim()}`
        this.waiting?.reject(new Error(this.end))
        this.waiting = undefined
        resolve(this.end)
      }
      this.child.on('error', (error) => { if (this.child.pid === undefined) over(`the speech process did not start: ${String(error)}`) })
      this.child.on('close', (code, signal) => { over(`the speech process ended with ${String(code ?? signal)}`) })
    })
    this.child.on('message', (answer: KokoroAnswer) => {
      const { waiting } = this
      this.waiting = undefined
      if (answer.type === 'error') waiting?.reject(new Error(answer.message))
      else waiting?.resolve(answer)
    })
    this.ready = this.answer().then((answer) => { if (answer.type === 'ready') this.voices = answer.voices })
  }

  async generate(text: string, voice: string, tint?: KokoroTint): Promise<Buffer> {
    if (this.end !== undefined) throw new Error(this.end)
    const answer = this.answer()
    // A channel that does not take it is that of a process which ends, and that is what the answer says then.
    this.child.send({ text, voice, ...tint === undefined ? {} : { tint } } satisfies KokoroOrder, () => undefined)
    const { wav } = await answer as Extract<KokoroAnswer, { type: 'sound' }>
    return Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength)
  }

  async dispose(): Promise<void> {
    this.child.kill()
    await this.gone
  }

  private answer(): Promise<KokoroAnswer> {
    return new Promise((resolve, reject) => { this.waiting = { resolve, reject } })
  }
}
