/**
 * What the Smart Turn model hears: 80 log-mel bands over 800 frames of 10 ms, the
 * last 8 s of speech at 16 kHz with the missing part in front filled up.
 *
 * The numbers are those of `WhisperFeatureExtractor(chunk_length=8)` with
 * `do_normalize`, which the model was trained on: the 8 s are filled up with zeros
 * and brought to mean 0 and variance 1 as a whole, so the filling counts too; the
 * window is a Hann of 400 samples every 160, mirrored at both ends; the bands are
 * Slaney's; and nothing lies more than 8 decades below the loudest.
 *
 * It computes on the calling thread, about 10 ms for the 8 s.
 *
 * @module voice/log-mel
 */

/** Samples in a second of the speech this reads. */
export const SPEECH_RATE = 16_000
/** The most samples that count, 8 s. */
export const SPEECH_SAMPLES = 8 * SPEECH_RATE
/** Bands of a frame. */
export const MEL_BANDS = 80
/** Frames in the 8 s. */
export const MEL_FRAMES = 800

const WINDOW = 400
const HALF_WINDOW = WINDOW / 2
const HOP = 160
const BINS = HALF_WINDOW + 1
/** Where halving 400 ends; that many points are summed directly. */
const DIRECT_POINTS = 25

const cos = Float64Array.from({ length: WINDOW }, (_, at) => Math.cos(2 * Math.PI * at / WINDOW))
const sin = Float64Array.from({ length: WINDOW }, (_, at) => Math.sin(2 * Math.PI * at / WINDOW))
const hann = cos.map(value => 0.5 - 0.5 * value)

/** One band: the first bin it takes in, and the weights from there on. */
interface Band {
  first: number
  weights: Float64Array
}

/** Slaney's scale: even up to 1000 Hz, logarithmic above. */
const toMel = (hz: number): number => hz < 1000 ? hz * 3 / 200 : 15 + Math.log(hz / 1000) * 27 / Math.log(6.4)
const toHz = (mel: number): number => mel < 15 ? mel * 200 / 3 : 1000 * Math.exp((mel - 15) * Math.log(6.4) / 27)

const bands: readonly Band[] = Array.from({ length: MEL_BANDS }, (_, band) => {
  const top = toMel(SPEECH_RATE / 2)
  const edge = (at: number): number => toHz(top * at / (MEL_BANDS + 1))
  const [low, middle, high] = [edge(band), edge(band + 1), edge(band + 2)]
  const all = Array.from({ length: BINS }, (_, bin) => {
    const hz = bin * SPEECH_RATE / WINDOW
    return Math.max(0, Math.min((hz - low) / (middle - low), (high - hz) / (high - middle))) * 2 / (high - low)
  })
  const first = Math.max(0, all.findIndex(weight => weight > 0))
  return { first, weights: Float64Array.from(all.slice(first).filter(weight => weight > 0)) }
})

/** Complex numbers, as two lists. */
interface Complex {
  re: Float64Array
  im: Float64Array
}

const complex = (length: number): Complex => ({ re: new Float64Array(length), im: new Float64Array(length) })

/** Room for the halves of each depth of {@link transform}. */
const halves: readonly Complex[] = [400, 200, 100, 50].map(complex)

/**
 * Fourier transform by halving down to {@link DIRECT_POINTS}.
 * @param from - the input, read from `at` on, every `step`.
 * @param points - how many are read.
 * @param to - takes the result, from `out` on.
 * @param depth - how often it was halved so far.
 */
function transform(from: Complex, at: number, step: number, points: number, to: Complex, out: number, depth: number): void {
  const turn = WINDOW / points
  const half = halves[depth]
  if (points === DIRECT_POINTS || half === undefined) {
    for (let k = 0; k < points; k++) {
      let re = 0
      let im = 0
      for (let j = 0, p = at; j < points; j++, p += step) {
        const c = cos[(j * k % points) * turn]!
        const s = sin[(j * k % points) * turn]!
        re += from.re[p]! * c + from.im[p]! * s
        im += from.im[p]! * c - from.re[p]! * s
      }
      to.re[out + k] = re
      to.im[out + k] = im
    }
    return
  }
  const n = points / 2
  transform(from, at, step * 2, n, half, 0, depth + 1)
  transform(from, at + step, step * 2, n, half, n, depth + 1)
  for (let k = 0; k < n; k++) {
    const c = cos[k * turn]!
    const s = sin[k * turn]!
    const re = half.re[n + k]! * c + half.im[n + k]! * s
    const im = half.im[n + k]! * c - half.re[n + k]! * s
    to.re[out + k] = half.re[k]! + re
    to.im[out + k] = half.im[k]! + im
    to.re[out + n + k] = half.re[k]! - re
    to.im[out + n + k] = half.im[k]! - im
  }
}

/** The 8 s with the mirrored ends the windows reach into, brought to mean 0 and variance 1. */
function normalized(said: Int16Array): Float64Array {
  const missing = SPEECH_SAMPLES - said.length
  let sum = 0
  for (const sample of said) sum += sample / 32768
  const mean = sum / SPEECH_SAMPLES
  let squares = missing * mean * mean
  for (const sample of said) squares += (sample / 32768 - mean) ** 2
  const scale = 1 / Math.sqrt(squares / SPEECH_SAMPLES + 1e-7)

  const samples = new Float64Array(SPEECH_SAMPLES + WINDOW)
  samples.fill(-mean * scale, 0, HALF_WINDOW + missing)
  for (let at = 0; at < said.length; at++) samples[HALF_WINDOW + missing + at] = (said[at]! / 32768 - mean) * scale
  const end = HALF_WINDOW + SPEECH_SAMPLES
  for (let at = 0; at < HALF_WINDOW; at++) {
    samples[HALF_WINDOW - 1 - at] = samples[HALF_WINDOW + 1 + at]!
    samples[end + at] = samples[end - 2 - at]!
  }
  return samples
}

/**
 * Turn speech into what the model is given.
 * @param speech - mono 16-bit samples at {@link SPEECH_RATE}; of more than {@link SPEECH_SAMPLES} the last count.
 * @returns {@link MEL_BANDS} rows of {@link MEL_FRAMES} values each, one after the other.
 */
export function logMel(speech: Int16Array): Float32Array {
  const said = speech.subarray(Math.max(0, speech.length - SPEECH_SAMPLES))
  const samples = normalized(said)
  const result = new Float32Array(MEL_BANDS * MEL_FRAMES)
  let loudest = -Infinity
  const put = (frame: number, power: Float64Array): void => {
    for (const [row, { first, weights }] of bands.entries()) {
      let sum = 0
      for (let at = 0; at < weights.length; at++) sum += weights[at]! * power[first + at]!
      const value = Math.log10(Math.max(sum, 1e-10))
      result[row * MEL_FRAMES + frame] = value
      if (value > loudest) loudest = value
    }
  }

  // Two frames go through one transform, as its real and its imaginary part.
  const pair = complex(WINDOW)
  const spectrum = complex(WINDOW)
  const powers = [new Float64Array(BINS), new Float64Array(BINS)] as const
  /** Frames up to here lie wholly in the filling, and but for the first two are the same. */
  const filling = Math.floor((SPEECH_SAMPLES - said.length - HALF_WINDOW) / HOP)
  for (let frame = 0; frame < MEL_FRAMES; frame += 2) {
    if (frame > 2 && frame + 1 < filling) {
      for (let row = 0; row < MEL_BANDS; row++) result.fill(result[row * MEL_FRAMES + 2]!, row * MEL_FRAMES + frame, row * MEL_FRAMES + frame + 2)
      continue
    }
    const start = frame * HOP
    for (let at = 0; at < WINDOW; at++) {
      pair.re[at] = samples[start + at]! * hann[at]!
      pair.im[at] = samples[start + HOP + at]! * hann[at]!
    }
    transform(pair, 0, 1, WINDOW, spectrum, 0, 0)
    for (let bin = 0; bin < BINS; bin++) {
      const mirror = (WINDOW - bin) % WINDOW
      const [re, im, mirrorRe, mirrorIm] = [spectrum.re[bin]!, spectrum.im[bin]!, spectrum.re[mirror]!, spectrum.im[mirror]!]
      powers[0][bin] = ((re + mirrorRe) ** 2 + (im - mirrorIm) ** 2) / 4
      powers[1][bin] = ((im + mirrorIm) ** 2 + (mirrorRe - re) ** 2) / 4
    }
    put(frame, powers[0])
    put(frame + 1, powers[1])
  }
  for (let at = 0; at < result.length; at++) result[at] = (Math.max(result[at]!, loudest - 8) + 4) / 4
  return result
}
