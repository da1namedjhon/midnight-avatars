/**
 * What the page can measure of each piece of speech it plays, to tell afterwards where a voice that
 * was heard too high and too fast went wrong: the sound was made that way (`pitch`), the sound clock of
 * the page ran too fast (`rate`, and `took` against `made`), or both were right and the fault lies behind the page.
 *
 * **The rate.** Both clocks may move in coarse steps, so two readings alone could be wrong by a step of each: 1 % of
 * a second at steps of 5 ms. Instead both are read together some 60 times in the first second, and the rate is the slope
 * of the straight line that fits all readings best, in which the steps cancel out. The readings come at
 * uneven intervals ({@link READ_AFTER_MS}), because even ones could keep in step with a clock. At 5 ms steps that
 * leaves an error of 0.3 % at most for a piece of a second. `getOutputTimestamp()` gives a pair that belongs together
 * and is followed beside `currentTime`; its line counts when it moved.
 *
 * **The pitch** is looked for in a few short windows of the decoded samples, one with each reading, so
 * that no moment of the page has more than a millisecond or two of it, and only once the piece is on the speaker.
 *
 * Nothing here touches the sound, and a failure only ends the measurement of that piece.
 * Clock and timers arrive as arguments, so the module loads without a page.
 */

/** What was measured of one piece; what could not be told is left out. */
export interface PieceClock {
  /** How far the audio context's clock went against real time while the piece sounded, in ten-thousandths: 10000 is right. */
  readonly rate?: number
  /** The length of the sound as decoded, in ms. */
  readonly made: number
  /** From its beginning to its `ended` in real time, in ms; absent when it was cut or its output given up. */
  readonly took?: number
  /** The context's sampling rate. */
  readonly hz: number
  /** The sampling rate of the sound as it arrived. */
  readonly source?: number
  /** The median pitch of the voice in the decoded samples, in Hz; 0 when none was found. */
  readonly pitch: number
  /** How many characters it says. */
  readonly letters?: number
  /** How long the player had been silent before it, in ms, an hour at most; absent for its first piece. */
  readonly quiet?: number
  /** How long the browser says the sound takes from the context to the ear, in ms. */
  readonly waits?: number
}

/** What is read of an `AudioContext`. Not every browser has the last two. */
export interface PieceAudio {
  readonly currentTime: number
  readonly sampleRate: number
  readonly outputLatency?: number
  getOutputTimestamp?(): AudioTimestamp
}

/** One piece that has just been given to the speaker. */
export interface StartedPiece {
  readonly audio: PieceAudio
  readonly buffer: Pick<AudioBuffer, 'copyFromChannel' | 'duration' | 'length' | 'sampleRate'>
  /** When its sound begins, on the context's clock. */
  readonly startsAt: number
  readonly text: string | undefined
  /** See {@link wavRate}. */
  readonly source: number | undefined
}

/** The page's clock in ms, on which `getOutputTimestamp()` tells the time too, and its timers. */
export interface PieceWatchDeps {
  now(): number
  setTimer(run: () => void, ms: number): number
  clearTimer(id: number): void
}

/** Follows the pieces of one player, which sound one after the other. Its methods never throw. */
export interface PieceWatch {
  /** A piece is on the speaker. */
  begin(started: StartedPiece): void
  /**
   * The piece is over; without one, nothing happens.
   * @param isWhole - it was heard to its end, and not cut or given up.
   */
  over(isWhole: boolean): void
}

/** The waits between readings, in turn: uneven, so that they do not keep in step with a clock. */
const READ_AFTER_MS = [13, 17, 11, 19, 16, 14] as const
/** After this many readings the line is good, and they come {@link SPARSE} times as far apart. */
const DENSE_READINGS = 100
const SPARSE = 8
/** A line through fewer readings, or over a shorter time, says nothing. */
const MIN_READINGS = 5
const MIN_SPAN_MS = 300
/** A piece that was cut sooner is not told of. */
const MIN_CUT_MS = 500
const MAX_QUIET_MS = 3_600_000

/** Places in a piece where a voice is looked for; it is silent or without a pitch at some of them. */
const PITCH_WINDOWS = 12
/** Long enough for the longest period and as much again of the voice to compare. */
const PITCH_WINDOW_S = 0.055
const MIN_PITCH = 70
const MAX_PITCH = 500
/** The samples are thinned out to about this rate, which is plenty for a pitch and saves most of the work. */
const PITCH_HZ = 8_000
/** Loudness (RMS) under which a window counts as silent. */
const MIN_RMS = 0.01
/** How alike the voice and itself one period later have to be, 1 for the same. */
const MIN_LIKENESS = 0.6
/** Two periods are as alike as one, so the first peak that comes this near to the best is the period. */
const NEAR_BEST = 0.9

/** The straight line that fits the readings of two clocks best, kept up reading by reading. */
interface ClockLine {
  add(real: number, clock: number): void
  /** Its slope, or undefined when there are too few readings or the clock stood still. */
  slope(): number | undefined
}

function clockLine(): ClockLine {
  let count = 0
  let [meanReal, meanClock, spread, together] = [0, 0, 0, 0]
  let [firstReal, lastReal, firstClock, lastClock] = [0, 0, 0, 0]
  return {
    add(real, clock) {
      if (count === 0) [firstReal, firstClock] = [real, clock]
      ;[lastReal, lastClock] = [real, clock]
      count += 1
      const off = real - meanReal
      meanReal += off / count
      meanClock += (clock - meanClock) / count
      spread += off * (real - meanReal)
      together += off * (clock - meanClock)
    },
    slope: () => count < MIN_READINGS || lastReal - firstReal < MIN_SPAN_MS || lastClock === firstClock ? undefined : together / spread,
  }
}

/** Average groups of samples down to about {@link PITCH_HZ}, without what is constant in them. */
function thinned(samples: Float32Array, group: number): Float32Array {
  const thin = new Float32Array(Math.floor(samples.length / group))
  let mean = 0
  for (let at = 0; at < thin.length; at += 1) {
    let sum = 0
    for (let one = 0; one < group; one += 1) sum += samples[at * group + one] ?? 0
    thin[at] = sum / group
    mean += sum / group / thin.length
  }
  return thin.map(sample => sample - mean)
}

/**
 * The pitch of the voice in a short stretch of sound, by comparing it with itself a little later (autocorrelation).
 * @param samples - the stretch, about {@link PITCH_WINDOW_S} long.
 * @param hz - its sampling rate.
 * @returns the pitch in Hz, between 70 and 500, or 0 for silence and for what has none.
 */
export function pitchOf(samples: Float32Array, hz: number): number {
  const group = Math.max(1, Math.round(hz / PITCH_HZ))
  const thin = thinned(samples, group)
  const rate = hz / group
  const [shortest, longest] = [Math.floor(rate / MAX_PITCH), Math.ceil(rate / MIN_PITCH)]
  const compared = thin.length - longest - 1
  if (compared < longest) return 0
  let own = 0
  for (let at = 0; at < compared; at += 1) own += (thin[at] ?? 0) ** 2
  if (Math.sqrt(own / compared) < MIN_RMS) return 0

  /** How alike the stretch is to itself, by lag. */
  const alike = new Float32Array(longest + 2)
  for (let lag = shortest - 1; lag < alike.length; lag += 1) {
    let [product, later] = [0, 0]
    for (let at = 0; at < compared; at += 1) {
      const sample = thin[at + lag] ?? 0
      product += (thin[at] ?? 0) * sample
      later += sample * sample
    }
    alike[lag] = later === 0 ? 0 : product / Math.sqrt(own * later)
  }
  const peaks: { readonly lag: number; readonly height: number }[] = []
  for (let lag = shortest; lag <= longest; lag += 1) {
    const [before, height, after] = [alike[lag - 1] ?? 0, alike[lag] ?? 0, alike[lag + 1] ?? 0]
    // The top lies between the lags; a parabola through the three finds it.
    if (height >= before && height > after) peaks.push({ lag: lag + (before - after) / (2 * (before - 2 * height + after)), height })
  }
  const best = Math.max(0, ...peaks.map(peak => peak.height))
  const period = best < MIN_LIKENESS ? undefined : peaks.find(peak => peak.height >= best * NEAR_BEST)
  return period === undefined ? 0 : rate / period.lag
}

/**
 * The sampling rate a WAV says it has. It has to be asked before the bytes are decoded, which takes them away.
 * @param wav - the bytes as they arrived.
 * @returns the rate in Hz, or undefined for anything that does not begin as a plain WAV does.
 */
export function wavRate(wav: ArrayBuffer): number | undefined {
  if (wav.byteLength < 28) return undefined
  const view = new DataView(wav)
  const isPlain = view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645 && view.getUint32(12) === 0x666d7420
  return isPlain ? view.getUint32(24, true) : undefined
}

/** One piece while it sounds. */
interface Sounding extends StartedPiece {
  /** When its sound begins, on the page's clock. */
  readonly from: number
  readonly quiet: number | undefined
  /** The context's clock, and the one of its output, against the page's. */
  readonly context: ClockLine
  readonly output: ClockLine
  /** When the output last told its time, so that no reading counts twice. */
  toldAt: number
  /** Turns of the timer so far. */
  turns: number
  /** The pitch of each window that has one. */
  readonly pitches: number[]
  timer: number | undefined
}

/** Read the clocks, once the sound has begun. */
function readClocks(piece: Sounding, now: number): void {
  const { audio, startsAt } = piece
  const { currentTime } = audio
  if (currentTime <= startsAt) return
  piece.context.add(now, currentTime * 1_000)
  const { contextTime, performanceTime } = audio.getOutputTimestamp?.() ?? {}
  if (contextTime === undefined || performanceTime === undefined || contextTime <= startsAt || performanceTime <= piece.toldAt) return
  piece.toldAt = performanceTime
  piece.output.add(performanceTime, contextTime * 1_000)
}

/** Look for the voice in one of the windows, which are spread evenly over the piece. */
function readPitch({ buffer, pitches }: Sounding, window: number): void {
  const samples = new Float32Array(Math.ceil(buffer.sampleRate * PITCH_WINDOW_S))
  const room = buffer.length - samples.length
  if (room < 0) return
  buffer.copyFromChannel(samples, 0, Math.floor(room * (window + 0.5) / PITCH_WINDOWS))
  const pitch = pitchOf(samples, buffer.sampleRate)
  if (pitch > 0) pitches.push(pitch)
}

/** Everything that is known of a piece that is over. */
function measured(piece: Sounding, now: number, isWhole: boolean): PieceClock {
  const { audio, buffer, source, text, quiet, pitches } = piece
  const slope = piece.output.slope() ?? piece.context.slope()
  const waits = Math.round((audio.outputLatency ?? 0) * 1_000)
  const middle = [...pitches].sort((one, other) => one - other)[Math.floor(pitches.length / 2)]
  return {
    ...slope === undefined ? {} : { rate: Math.round(slope * 10_000) },
    made: Math.round(buffer.duration * 1_000),
    ...isWhole ? { took: Math.round(now - piece.from) } : {},
    hz: audio.sampleRate,
    ...source === undefined ? {} : { source },
    pitch: Math.round(middle ?? 0),
    ...text === undefined ? {} : { letters: text.length },
    ...quiet === undefined ? {} : { quiet: Math.round(quiet) },
    // A browser that cannot tell says 0.
    ...waits > 0 ? { waits } : {},
  }
}

/**
 * Follow the pieces of one player.
 * @param report - takes what was measured of each piece that was heard to its end, or for {@link MIN_CUT_MS} at least.
 * @param deps - the page's clock and timers.
 * @returns the handle the player tells of each piece.
 */
export function watchPieces(report: (piece: PieceClock) => void, deps: PieceWatchDeps): PieceWatch {
  let sounding: Sounding | undefined
  /** When the last sound of the player ended, on the page's clock. */
  let silentSince: number | undefined

  /** Do a part of the measuring; when it fails there is none for this piece. */
  const safely = (part: () => void): void => {
    try {
      part()
    } catch {
      // The sound is what matters: it goes on, and only its line in the record is missing.
      sounding = undefined
    }
  }

  const readSoon = (piece: Sounding): void => {
    const wait = READ_AFTER_MS[piece.turns % READ_AFTER_MS.length] ?? READ_AFTER_MS[0]
    piece.timer = deps.setTimer(() => {
      if (sounding !== piece) return
      safely(() => {
        readClocks(piece, deps.now())
        if (piece.turns < PITCH_WINDOWS) readPitch(piece, piece.turns)
        piece.turns += 1
        readSoon(piece)
      })
    }, piece.turns < DENSE_READINGS ? wait : wait * SPARSE)
  }

  return {
    begin(started) {
      safely(() => {
        const from = deps.now() + (started.startsAt - started.audio.currentTime) * 1_000
        const quiet = silentSince === undefined ? undefined : Math.min(MAX_QUIET_MS, Math.max(0, from - silentSince))
        sounding = {
          ...started, from, quiet, context: clockLine(), output: clockLine(), toldAt: 0, turns: 0, pitches: [], timer: undefined,
        }
        readSoon(sounding)
      })
    },
    over(isWhole) {
      safely(() => {
        const piece = sounding
        sounding = undefined
        if (piece === undefined) return
        if (piece.timer !== undefined) deps.clearTimer(piece.timer)
        const now = deps.now()
        // Cut before its time, it was never heard.
        if (now <= piece.from) return
        silentSince = now
        readClocks(piece, now)
        if (isWhole || now - piece.from >= MIN_CUT_MS) report(measured(piece, now, isWhole))
      })
    },
  }
}
