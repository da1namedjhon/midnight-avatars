/**
 * Higher or lower speech from finished samples. They are read faster or slower than they were made,
 * which moves the pitch and changes the length with it; `kokoro-child.ts` has the sentence spoken that
 * much slower or faster to begin with, so only the pitch is left of it.
 *
 * Reading between the samples is done with a windowed sinc. A straight line between them would dull
 * the consonants and put tones into the speech that are not in it.
 *
 * @module voice/kokoro-pitch
 */

/** How many zero crossings of the sinc are used on either side. */
const HALF_WIDTH = 32
/** Table entries from one zero crossing to the next; a straight line between them is off by -100 dB. */
const TABLE_STEPS = 512
/** The Kaiser window's shape: what is folded back from beyond the top end is 80 dB down. */
const KAISER_BETA = 8
/** Where the top end is cut, as a share of what the samples can hold: the filter needs room to fall off. */
const ROLLOFF = 0.94

/** The modified Bessel function of order zero, which the Kaiser window is made of. */
function besselI0(x: number): number {
  let sum = 1
  let term = 1
  for (let k = 1; term > sum * 1e-12; k += 1) {
    term *= (x / (2 * k)) ** 2
    sum += term
  }
  return sum
}

/** One side of the windowed sinc, from its middle to its last zero crossing and one entry of nothing. */
function kernelTable(): Float64Array {
  const last = HALF_WIDTH * TABLE_STEPS
  const table = new Float64Array(last + 2)
  table[0] = 1
  for (let at = 1; at < last; at += 1) {
    const x = Math.PI * at / TABLE_STEPS
    table[at] = Math.sin(x) / x * besselI0(KAISER_BETA * Math.sqrt(1 - (at / last) ** 2)) / besselI0(KAISER_BETA)
  }
  return table
}

/** Made with the first tinted sentence. */
let kernel: Float64Array | undefined

/**
 * By how much a tone is multiplied when it moves by so many cents.
 * @param cents - hundredths of a semitone, below 0 for lower.
 * @returns the factor for {@link resample}.
 */
export function pitchFactor(cents: number): number {
  return 2 ** (cents / 1200)
}

/**
 * Read samples `factor` times as fast, at the same sampling rate.
 * @param samples - mono samples.
 * @param factor - above 1 for higher and shorter, below 1 for lower and longer.
 * @returns `samples.length / factor` samples, rounded.
 */
export function resample(samples: Float32Array, factor: number): Float32Array {
  const table = kernel ??= kernelTable()
  // Read faster, the highest tones would go beyond what the result can hold, so they are cut first.
  const cutoff = ROLLOFF * Math.min(1, 1 / factor)
  const reach = HALF_WIDTH / cutoff
  const result = new Float32Array(Math.round(samples.length / factor))
  for (let at = 0; at < result.length; at += 1) {
    const middle = at * factor
    const end = Math.min(samples.length - 1, Math.floor(middle + reach))
    let sum = 0
    for (let from = Math.max(0, Math.ceil(middle - reach)); from <= end; from += 1) {
      const place = Math.abs(from - middle) * cutoff * TABLE_STEPS
      const step = Math.floor(place)
      const below = table[step] ?? 0
      sum += (samples[from] ?? 0) * (below + ((table[step + 1] ?? 0) - below) * (place - step))
    }
    result[at] = sum * cutoff
  }
  return result
}
