/**
 * Whisper, the speech recognition on this PC, when it is installed: whisper.cpp's server as a program of the app's own, on a port
 * that nobody else has, ended with the app.
 *
 * It is installed when its program and a model lie in the data folder, put there by the setup or by the user. Nothing is fetched here.
 * That it is not there is no fault: the browser can listen instead. But that sends the sound of the user's voice to the maker of the browser,
 * so it is theirs to choose. When Whisper does not start or goes away, nobody listens in its place; the page says so, and hears again once
 * Whisper runs.
 *
 * whisper.cpp's server answers everybody who can reach its port, also every website that is open in a browser on this PC, and it takes orders
 * to load another file as its model, from anywhere. So all its addresses begin with a secret that is new at each start (`--request-path`), and to
 * a request without it there is nothing there. The app alone knows it; it is kept out of the log.
 *
 * There are two programs, one that computes on the processor and one for an NVIDIA card. The second is taken as soon as it is there with the
 * large model, which would be too slow for a processor; see {@link installedWhisper}.
 *
 * A model takes some seconds to load, and the first sentence after that takes longer than the others. So it hears a second of
 * silence first, and only then is the app told where it is.
 * @module app/whisper
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { availableParallelism } from 'node:os'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { WHISPER_MODELS_DIR, WHISPER_PATH, WHISPER_WORDS_PATH } from '../host/places.ts'
import type { Logger, SubprocessHandle, SubprocessRuntime } from '../host/platform.ts'
import z from '../host/schema.ts'
import { WHISPER_CUDA_PATH } from '../setup/places.ts'
import { installedWhisper } from '../setup/whisper-there.ts'
import type { WhisperPair } from '../setup/whisper-there.ts'
import { transcribe, whisperInferenceUrl } from '../voice/voice.ts'
import { HOST } from './web-server.ts'

/** Where it is, and which model it takes. */
export interface Config {
  /** whisper.cpp's `whisper-server.exe`, as it computes on the processor. */
  program: string
  /** The one that computes on an NVIDIA card. */
  cudaProgram: string
  /** The folder of its models, files that end in `.bin`. */
  modelsDir: string
  /** The model to take, a file name in that folder; empty takes the large one of the setup on a card, and otherwise its small one or the first by name. */
  model: string
  /** A file with names and words it should know. */
  wordsPath: string
}

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  program: z.string().min(1).default(WHISPER_PATH)
    .description('The whisper-server.exe of whisper.cpp that computes on the processor.'),
  cudaProgram: z.string().min(1).default(WHISPER_CUDA_PATH)
    .description('The whisper-server.exe of whisper.cpp that computes on an NVIDIA card. It is taken when it and its model are there.'),
  modelsDir: z.string().min(1).default(WHISPER_MODELS_DIR)
    .description('Folder of the models for it, files that end in .bin.'),
  model: z.string().default('')
    .description('File name of the model to take; empty has the app choose.'),
  wordsPath: z.string().default(WHISPER_WORDS_PATH)
    .description('File with names and words Whisper should know, one to a line.'),
})

export type WhisperState = 'missing' | 'off' | 'starting' | 'running' | 'failed'

/** How long loading a model may take. A large one from a slow drive takes a minute. */
const START_MS = 180_000
const LOOK_MS = 300
/** How long hearing that second of near silence may take. */
const WARM_MS = 60_000
/** Whisper keeps about 220 tokens of the words; what is over that would push out the first ones. */
const WORDS_CHARS = 600
const STDERR_BYTES = 4096
const GRACE_MS = 1000
/** Bytes of chance in the secret of its addresses. */
const SECRET_BYTES = 16

/**
 * Put the words of the file into the one sentence that Whisper takes as what was said before.
 * @param text - one word or name to a line; `#` begins a line that does not count.
 * @returns the sentence; empty when there are none.
 */
export function wordsPrompt(text: string): string {
  // What a command line would read as something else is taken out.
  const words = text.split(/\r?\n/).map(line => line.replace(/["\\\p{Cc}]/gu, '').trim()).filter(line => line !== '' && !line.startsWith('#'))
  let prompt = ''
  for (const word of words) {
    const longer = prompt === '' ? word : `${prompt}, ${word}`
    if (longer.length > WORDS_CHARS) break
    prompt = longer
  }
  return prompt === '' ? '' : `${prompt}.`
}

/** @returns a port that nobody has at this moment. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, HOST, () => {
      const address = server.address()
      server.close(() => { resolve(address !== null && typeof address === 'object' ? address.port : 0) })
    })
  })
}

/** One second of very quiet noise as a WAV file: 16 kHz, mono, 16 bits. */
function almostSilence(): Buffer {
  const wav = Buffer.alloc(44 + 32_000)
  wav.write('RIFF', 0, 'latin1')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8, 'latin1')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16_000, 24)
  wav.writeUInt32LE(32_000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'latin1')
  wav.writeUInt32LE(wav.length - 44, 40)
  for (let at = 0; at < 16_000; at += 1) wav.writeInt16LE((at * 7919) % 41 - 20, 44 + 2 * at)
  return wav
}

/** The program, started and ended as the user chooses. */
export class Whisper {
  private readonly config: Config
  private readonly programs: SubprocessRuntime
  private readonly logger: Logger
  private readonly onAddress: (url: string) => void
  /** What it is to run with; undefined when it is not to run. */
  private wanted: WhisperPair | undefined
  private running: SubprocessHandle | undefined
  private now: Exclude<WhisperState, 'missing'> = 'off'
  /** What its addresses begin with now. */
  private secret = ''

  /**
   * @param config - where it is.
   * @param programs - starts it.
   * @param logger - hears how it goes.
   * @param onAddress - told its address once it can hear, and '' when it cannot any more.
   */
  constructor(config: Config, programs: SubprocessRuntime, logger: Logger, onAddress: (url: string) => void) {
    this.config = config
    this.programs = programs
    this.logger = logger
    this.onAddress = onAddress
  }

  /** How it stands. */
  get state(): WhisperState {
    return this.now === 'off' && this.pair === undefined ? 'missing' : this.now
  }

  /** Whether it computes on the graphics card, now or when it is started. */
  get isOnCard(): boolean {
    return (this.wanted ?? this.pair)?.program === this.config.cudaProgram
  }

  /** What it would take now; undefined when it is not installed. */
  private get pair(): WhisperPair | undefined {
    const { large, small } = installedWhisper(this.config)
    return large ?? small
  }

  /**
   * Start it, if it is installed and does not run. One that runs is ended and started anew when something better has come.
   * @returns when it can hear, or will not; never rejects.
   */
  async start(): Promise<void> {
    const { pair } = this
    if (pair === undefined || this.wanted?.program === pair.program && this.wanted.model === pair.model) return
    if (this.wanted !== undefined) void this.stop()
    this.wanted = pair
    this.now = 'starting'
    // Whisper reads it as a pattern, in which these letters and digits stand for themselves.
    this.secret = randomBytes(SECRET_BYTES).toString('hex')
    let program: SubprocessHandle | undefined
    try {
      const port = await freePort()
      if (this.wanted !== pair) return
      const threads = Math.max(4, Math.min(8, Math.floor(availableParallelism() / 2)))
      const prompt = existsSync(this.config.wordsPath) ? wordsPrompt(readFileSync(this.config.wordsPath, 'utf8')) : ''
      program = this.programs.spawn({
        argv: [
          pair.program, '-m', pair.model, '--host', HOST, '--port', String(port), '--request-path', `/${this.secret}`, '-t', String(threads),
          ...prompt === '' ? [] : ['--prompt', prompt],
        ],
        // Its libraries lie beside it.
        cwd: dirname(pair.program),
        stdio: { stdin: 'ignore', stdout: { maxBytes: 0 }, stderr: { maxBytes: STDERR_BYTES } },
        graceMs: GRACE_MS,
      })
      this.running = program
      const ended = this.follow(program)
      const url = `http://${HOST}:${port}/${this.secret}`
      await Promise.race([this.untilItHears(url, () => this.running === program), ended])
      if (this.running !== program) return
      this.now = 'running'
      this.onAddress(url)
      this.logger.info(`Whisper listens on this PC, with ${pair.model}`)
    } catch (error) {
      if (this.wanted !== pair) return
      this.fail(String(error))
      program?.terminate()
    }
  }

  /**
   * End it.
   * @returns when its program is gone and its files can be removed; never rejects.
   */
  async stop(): Promise<void> {
    const program = this.running
    this.wanted = undefined
    this.running = undefined
    this.now = 'off'
    this.onAddress('')
    program?.terminate()
    await program?.done.catch(() => undefined)
  }

  /**
   * End it when it runs with a program that is to be removed.
   * @param program - the path of that.
   * @returns as {@link stop}.
   */
  async letGo(program: string): Promise<void> {
    if (this.wanted?.program === program) await this.stop()
  }

  /** @returns when it has ended, whatever the reason. */
  private async follow(program: SubprocessHandle): Promise<void> {
    let how: string
    try {
      const { exitCode } = await program.done
      how = `it ended with ${String(exitCode)}: ${program.collected.stderr?.readFrom(0).text.trim() ?? ''}`
    } catch (error) {
      how = String(error)
    }
    if (this.running === program) this.fail(how)
  }

  private fail(why: string): void {
    this.wanted = undefined
    this.running = undefined
    this.now = 'failed'
    this.onAddress('')
    this.logger.warn(`Whisper does not run, so voice hears nothing until it does or the browser is chosen to listen: ${why.replaceAll(this.secret, '…')}`)
  }

  private async untilItHears(url: string, isWanted: () => boolean): Promise<void> {
    const until = Date.now() + START_MS
    while (isWanted()) {
      try {
        await (await fetch(url, { signal: AbortSignal.timeout(START_MS) })).arrayBuffer()
        break
      } catch {
        // It loads its model before it answers anybody.
        if (Date.now() > until) throw new Error(`it has not answered for ${START_MS / 1000} s`)
        await sleep(LOOK_MS)
      }
    }
    if (!isWanted()) return
    const heard = await Promise.race([
      transcribe({ inferenceUrl: whisperInferenceUrl(url), audio: almostSilence(), lang: 'en' }),
      sleep(WARM_MS, { ok: false, error: `it has not heard a second of silence within ${WARM_MS / 1000} s` } as const, { ref: false }),
    ])
    if (!heard.ok) throw new Error(heard.error)
  }
}
