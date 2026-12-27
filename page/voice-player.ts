/**
 * Sequential playback for the local TTS engine: the reply is synthesized chunk
 * by chunk, and the WAVs must be heard in order however their requests
 * interleave. One lazily created AudioContext decodes and plays each chunk in
 * turn while later chunks are still in flight. Every line drives real Web
 * Audio objects, for which a test needs stand-ins. No React.
 *
 * The optional callbacks exist for two observers and change nothing about
 * playback: the page's state dot takes `onLevel` (how loud it is), while the
 * music duck takes `onPlaybackStart`/`onIdle` — the edges of a whole playback RUN, not of each
 * chunk, so the music does not bob back up between two sentences of the same
 * reply. Exactly one `onIdle` follows each `onPlaybackStart`, whether the
 * queue drained or a `cancel()` cut it short.
 *
 * A chunk's own follower may ask for a moment before its sound ({@link ChunkCue.lead}).
 * The chunk is then scheduled that far ahead on the context's clock, and every
 * edge is reported as it is scheduled. A cancel inside the lead means it is never heard.
 *
 * Every chunk sounds through one GainNode, so the agent's own volume is a
 * property of the player rather than something each caller has to bake into
 * the audio it hands over.
 *
 * How each chunk ran against the page's own clock can be asked for as well (`onPiece`,
 * measured in `voice-clock.ts`). That only watches: nothing waits for it.
 */

import { watchPieces, wavRate } from './voice-clock.ts'
import type { PieceClock } from './voice-clock.ts'
import { frameLevel } from './voice-local.ts'

/** How often the level is told: about as often as that of the microphone, which comes with each of its frames. */
const LEVEL_INTERVAL_MS = 33
const LEVEL_FFT_SIZE = 1024

export interface WavPlayerOptions {
  /** Called ~30 times a second while a chunk sounds, and once with 0 when it stops. */
  onLevel?: (level: number) => void
  /** 0..1; the gain every chunk sounds through. Full volume when omitted. */
  volume?: number
  /** Called as the first chunk of a playback run starts sounding. */
  onPlaybackStart?: () => void
  /** Called once per `onPlaybackStart`, when the queue drains or a cancel cuts it. */
  onIdle?: () => void
  /** Called with what was measured of each chunk that sounded, as it ends or is cut. Nothing is measured without it. */
  onPiece?: (piece: PieceClock) => void
}

/** One chunk's own edges, for a caller that has to know which chunk was heard. */
export interface ChunkCue {
  /**
   * How long the chunk's sound is to wait, asked when it could begin at once; without this it does.
   * @param audio - the context it will sound on.
   * @returns seconds, 0 for none.
   */
  lead?(audio: AudioContext): number
  /**
   * The chunk is on the speaker: audible from now on, or after the lead it asked for.
   * @param audio - the context it sounds on, which the next chunk may not share.
   * @param startsAt - when its sound begins, on that context's clock.
   */
  onStart(audio: AudioContext, startsAt: number): void
  /** The chunk is over, or its bytes could not be played. Never called for a chunk a cancel dropped or cut. */
  onEnd(): void
}

export interface WavPlayer {
  /**
   * Queue one WAV; playback is sequential, fetching may overlap playback.
   * @param wav - the chunk's bytes, still in flight.
   * @param text - what the chunk says, of which `onPiece` tells the length.
   * @param cue - this chunk's own edges, when the caller follows them.
   */
  enqueue(wav: Promise<ArrayBuffer>, text?: string, cue?: ChunkCue): void
  /** Stop the current sound and drop the queue. */
  cancel(): void
  /** Resolves when the queue drains. */
  idle(): Promise<void>
  /**
   * Move the playback gain, live: a slider dragged while a reply is being read
   * is heard on the sentence now sounding, not the one after it.
   * @param volume - 0..1; anything outside that, or not a number, is clamped.
   */
  setVolume(volume: number): void
  /**
   * Open the audio output now, from inside a user gesture, so a chunk that
   * arrives later plays without waiting on the browser's autoplay rules or on
   * the device waking up. Outside a gesture the browser may refuse, and does not
   * reconsider by itself: every call asks again.
   * @returns settles once the output is open, which is not before it is allowed to be.
   */
  unlock(): Promise<void>
  /** Cancel, and give the audio output back; the next chunk opens it again. */
  release(): void
}

/** One queued chunk: the bytes in flight and, optionally, what they say and who is following it. */
interface QueuedChunk {
  wav: Promise<ArrayBuffer>
  text: string | undefined
  cue: ChunkCue | undefined
}

/** The analyser the level is read from, built once per context. */
interface Meter {
  analyser: AnalyserNode
  /** The analyser insists on a buffer over a plain ArrayBuffer, never a shared one. */
  samples: Float32Array<ArrayBuffer>
}

/**
 * A level held to 0..1; a non-number reads as silence, exactly as
 * `setVoiceLevel` treats an empty capture frame.
 * @param value - the raw level.
 * @returns the level to apply.
 */
function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/** How long past its own length a chunk may take before its output is given up on. */
const STALL_GRACE_MS = 3_000

/**
 * Build a player. Nothing is constructed until the first `enqueue`, so an
 * unused player costs no audio hardware.
 * @param options - the volume to begin with, and who is told of what.
 * @returns the queue handle.
 */
export function createWavPlayer(options: WavPlayerOptions = {}): WavPlayer {
  const queue: QueuedChunk[] = []
  const drained: (() => void)[] = []
  let context: AudioContext | null = null
  let sounding: AudioBufferSourceNode | null = null
  let meter: Meter | null = null
  let gain: GainNode | null = null
  let volume = clampVolume(options.volume ?? 1)
  // True from the first chunk that actually sounds until the run ends, so the
  // duck edges pair up however many chunks the run turns out to hold.
  let playing = false
  let levelTimer: number | undefined
  // Bumped by cancel(): the pump compares it against the era it started in, so
  // a chunk decoded just after a cancel is dropped instead of played late.
  let era = 0
  let pumping = false
  // Settled by cancel(), and set anew by each pump. The pump cannot wait for
  // the cut chunk itself: Chrome never fires `ended` on a source whose context
  // closes right after the stop, which is what release() does, and a pump left
  // waiting for it would keep every later chunk from playing.
  let abandon: () => void = () => undefined
  const watch = options.onPiece === undefined ? undefined : watchPieces(options.onPiece, {
    now: () => performance.now(),
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (id) => { window.clearTimeout(id) },
  })

  const resolveDrained = (): void => {
    for (const resolve of drained.splice(0)) resolve()
  }

  const stopMeter = (): void => {
    if (levelTimer === undefined) return
    window.clearInterval(levelTimer)
    levelTimer = undefined
    options.onLevel?.(0)
  }

  /**
   * The chain every source feeds — gain, then the analyser when somebody wants
   * the level, then the destination — built once per context and left
   * connected, so a chunk only ever attaches its own source to the head of it.
   * @param audio - the player's context.
   * @returns the gain node to connect the source to.
   */
  const openChain = (audio: AudioContext): GainNode => {
    if (gain !== null) return gain
    const node = audio.createGain()
    node.gain.value = volume
    if (options.onLevel === undefined) {
      node.connect(audio.destination)
    } else {
      const analyser = audio.createAnalyser()
      analyser.fftSize = LEVEL_FFT_SIZE
      analyser.connect(audio.destination)
      meter = { analyser, samples: new Float32Array(analyser.fftSize) }
      node.connect(analyser)
    }
    gain = node
    return node
  }

  /** Sample the analyser for as long as the chunk now starting sounds. */
  const startMeter = (): void => {
    const report = options.onLevel
    const open = meter
    if (report === undefined || open === null) return
    stopMeter()
    levelTimer = window.setInterval(() => {
      open.analyser.getFloatTimeDomainData(open.samples)
      report(frameLevel(open.samples))
    }, LEVEL_INTERVAL_MS)
  }

  /** End the playback run, once, for whichever of drain or cancel gets there first. */
  const endRun = (): void => {
    if (!playing) return
    playing = false
    options.onIdle?.()
  }

  /** Let go of the audio output; the next chunk opens one on whatever device is there then. */
  const closeOutput = (): void => {
    const open = context
    // The gain and the meter belong to the context they were built in.
    context = null
    gain = null
    meter = null
    void open?.close()
  }

  const play = async (chunk: QueuedChunk, wav: ArrayBuffer, started: number): Promise<void> => {
    const audio = context ??= new AudioContext()
    const source = watch === undefined ? undefined : wavRate(wav)
    const buffer = await audio.decodeAudioData(wav)
    // The context starts suspended when it was built outside a user gesture,
    // as for a reply that arrives on its own.
    await audio.resume()
    if (started !== era) return
    if (!playing) {
      playing = true
      options.onPlaybackStart?.()
    }
    const lead = chunk.cue?.lead?.(audio) ?? 0
    let overdue: number | undefined
    let isGivenUp = false
    await new Promise<void>((resolve) => {
      // An output whose device was unplugged may never say the chunk is over,
      // and everything queued behind it would then stay silent.
      overdue = window.setTimeout(() => {
        isGivenUp = true
        if (started === era) closeOutput()
        resolve()
      }, (lead + buffer.duration) * 1000 + STALL_GRACE_MS)
      const node = audio.createBufferSource()
      node.buffer = buffer
      node.connect(openChain(audio))
      startMeter()
      node.onended = (): void => { resolve() }
      const startsAt = audio.currentTime + lead
      node.start(startsAt)
      // From here on a cancel stops it, and a source stopped before its time never sounds.
      sounding = node
      watch?.begin({ audio, buffer, startsAt, text: chunk.text, source })
      // Last, so a follower that cancels from here stops this very chunk.
      chunk.cue?.onStart(audio, startsAt)
    })
    window.clearTimeout(overdue)
    // Cut: the meter and the source now belong to whatever plays next.
    if (started !== era) return
    stopMeter()
    sounding = null
    watch?.over(!isGivenUp)
  }

  const pump = async (): Promise<void> => {
    if (pumping) return
    pumping = true
    const started = era
    const cancelled = new Promise<void>((resolve) => { abandon = resolve })
    while (started === era) {
      const next = queue.shift()
      if (next === undefined) break
      try {
        await Promise.race([next.wav.then(wav => play(next, wav, started)), cancelled])
      } catch {
        // One chunk the host could not synthesize, or bytes the decoder
        // refused: skipped so the rest of the reply is still heard. The caller
        // owns the request and reports its failure.
      }
      if (started === era) next.cue?.onEnd()
    }
    pumping = false
    // A cancel during playback leaves the loop in a stale era while new chunks
    // may already be queued behind it; they are this call's to start.
    if (queue.length > 0) {
      void pump()
      return
    }
    stopMeter()
    endRun()
    resolveDrained()
  }

  const cancel = (): void => {
    era += 1
    abandon()
    queue.length = 0
    sounding?.stop()
    sounding = null
    watch?.over(false)
    stopMeter()
    // Ahead of the pump's own tail, which is still parked on the stopped
    // source: the duck must lift when the sound stops, not a tick later.
    endRun()
    if (!pumping) resolveDrained()
  }

  return {
    enqueue(wav: Promise<ArrayBuffer>, text?: string, cue?: ChunkCue): void {
      // Claim the rejection now: it would otherwise sit unhandled for as long
      // as the chunk waits its turn.
      void wav.catch(() => undefined)
      queue.push({ wav, text, cue })
      void pump()
    },
    cancel,
    idle(): Promise<void> {
      if (!pumping && queue.length === 0) return Promise.resolve()
      return new Promise<void>((resolve) => { drained.push(resolve) })
    },
    setVolume(next: number): void {
      volume = clampVolume(next)
      if (gain !== null) gain.gain.value = volume
    },
    unlock(): Promise<void> {
      context ??= new AudioContext()
      return context.resume()
    },
    release(): void {
      cancel()
      closeOutput()
    },
  }
}
