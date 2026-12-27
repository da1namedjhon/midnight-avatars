/**
 * Speech at a quarter of its size, for a slow line: a WAV with 4 bits a sample (IMA ADPCM, which is format 17 of a WAV),
 * made from one with 16 bits, or with 32 as Kokoro writes it, and turned back into one with 16. Nothing is added at the
 * start or the end and no sample is left out, so what is heard is as long as it was and begins when it did, which the
 * lips of the talking face go by. No dependencies, because the page runs this too.
 *
 * It is there twice, as `server/voice/adpcm.ts` and as `page/voice-adpcm.ts`. The two files are the same, and
 * `tests/server/verify-voice.mjs` sees to it that they stay so.
 */

/** What sound in this form is announced as. */
export const ADPCM_MEDIA_TYPE = 'audio/x-ima-adpcm'

/** The formats a WAV can say it has, as far as they are read here. */
const PCM = 1
const FLOAT = 3
const IMA_ADPCM = 17

const PCM_HEADER_BYTES = 44
const ADPCM_HEADER_BYTES = 60
/** Each block begins with its first sample and the place in {@link STEPS}, so it can be read by itself. */
const BLOCK_HEADER_BYTES = 4
const BLOCK_BYTES = 1024
/** The first one stands in the header, and every byte after that holds two. */
const samplesIn = (blockBytes: number): number => (blockBytes - BLOCK_HEADER_BYTES) * 2 + 1
/** The samples of a block that is not full come in groups of eight, as readers of the format expect. */
const GROUP_BYTES = 4

/** How far apart neighbouring values are, from the quietest sound to the loudest. */
const STEPS = Int16Array.of(
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132,
  7845, 8630, 9493, 10_442, 11_487, 12_635, 13_899, 15_289, 16_818, 18_500, 20_350, 22_385, 24_623, 27_086, 29_794, 32_767,
)
/** Where to go in {@link STEPS} after a difference of so many steps. */
const MOVES = Int8Array.of(-1, -1, -1, -1, 2, 4, 6, 8)

/** What both ends know after every sample: its value as the reader has it, and the place in {@link STEPS}. */
interface Trace {
  value: number
  place: number
}

/**
 * Go one sample on.
 * @param trace - where it stands, which is changed.
 * @param code - the 4 bits of the sample.
 */
function follow(trace: Trace, code: number): void {
  // Quarters of a step, and the middle of the one it is in.
  const by = ((code & 7) * 2 + 1) * (STEPS[trace.place] ?? 0) >> 3
  trace.value = Math.max(-32_768, Math.min(32_767, (code & 8) === 0 ? trace.value + by : trace.value - by))
  trace.place = Math.max(0, Math.min(STEPS.length - 1, trace.place + (MOVES[code & 7] ?? 0)))
}

/**
 * The 4 bits that come nearest to a sample.
 * @param trace - where the reader stands before it.
 * @param sample - the sample.
 * @returns the bits.
 */
function codeFor({ value, place }: Trace, sample: number): number {
  const quarters = Math.min(7, Math.floor(Math.abs(sample - value) * 4 / (STEPS[place] ?? 1)))
  return sample < value ? quarters | 8 : quarters
}

/** What a WAV says about itself, as far as it is needed here. */
interface Sound {
  readonly format: number
  readonly channels: number
  readonly rate: number
  readonly bits: number
  readonly blockBytes: number
  /** How many samples it has, where it says so apart from their bytes. */
  readonly count: number | undefined
  readonly from: number
  readonly length: number
}

const FMT = 0x666d7420
const FACT = 0x66616374
const DATA = 0x64617461

/** Find the sound in a WAV; null when it is none. */
function read(view: DataView): Sound | null {
  if (view.byteLength < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return null
  let about: Pick<Sound, 'format' | 'channels' | 'rate' | 'blockBytes' | 'bits'> | undefined
  let count: number | undefined
  // Chunks of a four-letter name, a length and that many bytes, padded to an even count.
  for (let at = 12; at + 8 <= view.byteLength;) {
    const [name, length] = [view.getUint32(at), view.getUint32(at + 4, true)]
    if (name === FMT && at + 24 <= view.byteLength) {
      about = {
        format: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true),
        blockBytes: view.getUint16(at + 20, true), bits: view.getUint16(at + 22, true),
      }
    } else if (name === FACT && at + 12 <= view.byteLength) {
      count = view.getUint32(at + 8, true)
    } else if (name === DATA) {
      return about === undefined ? null : { ...about, count, from: at + 8, length: Math.min(length, view.byteLength - at - 8) }
    }
    at += 8 + length + length % 2
  }
  return null
}

/** The samples of a WAV with one channel, as numbers of 16 bits; null for one in another form. */
function samplesOf(view: DataView): { readonly samples: Int16Array; readonly rate: number } | null {
  const sound = read(view)
  if (sound === null || sound.channels !== 1) return null
  const { format, bits, rate, from, length } = sound
  if (format === PCM && bits === 16) {
    return { samples: Int16Array.from({ length: length >> 1 }, (_, at) => view.getInt16(from + at * 2, true)), rate }
  }
  if (format !== FLOAT || bits !== 32) return null
  // One that is no number becomes silence.
  return {
    samples: Int16Array.from({ length: length >> 2 }, (_, at) =>
      Math.round(Math.max(-1, Math.min(1, view.getFloat32(from + at * 4, true))) * 32_767)),
    rate,
  }
}

/** Write the beginning that every WAV here has, up to the length of the `fmt ` chunk. */
function begin(view: DataView, { fmtBytes, format, rate, byteRate, blockBytes, bits }: {
  fmtBytes: number
  format: number
  rate: number
  byteRate: number
  blockBytes: number
  bits: number
}): void {
  view.setUint32(0, 0x52494646)
  view.setUint32(4, view.byteLength - 8, true)
  view.setUint32(8, 0x57415645)
  view.setUint32(12, FMT)
  view.setUint32(16, fmtBytes, true)
  view.setUint16(20, format, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockBytes, true)
  view.setUint16(34, bits, true)
}

/**
 * Make a WAV small.
 * @param wav - the file: one channel, with samples of 16 bits or of 32-bit numbers.
 * @returns the small one; null for any other file.
 */
export function compressWav(wav: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const sound = samplesOf(new DataView(wav.buffer, wav.byteOffset, wav.byteLength))
  if (sound === null) return null
  const { samples, rate } = sound
  const perBlock = samplesIn(BLOCK_BYTES)
  const left = samples.length % perBlock
  const lastBytes = left === 0 ? 0 : BLOCK_HEADER_BYTES + Math.ceil((left - 1) / (GROUP_BYTES * 2)) * GROUP_BYTES
  const dataBytes = Math.floor(samples.length / perBlock) * BLOCK_BYTES + lastBytes

  const small = new Uint8Array(ADPCM_HEADER_BYTES + dataBytes)
  const view = new DataView(small.buffer)
  const byteRate = Math.round(rate * BLOCK_BYTES / perBlock)
  begin(view, { fmtBytes: 20, format: IMA_ADPCM, rate, byteRate, blockBytes: BLOCK_BYTES, bits: 4 })
  view.setUint16(36, 2, true)
  view.setUint16(38, perBlock, true)
  view.setUint32(40, FACT)
  view.setUint32(44, 4, true)
  view.setUint32(48, samples.length, true)
  view.setUint32(52, DATA)
  view.setUint32(56, dataBytes, true)

  const trace: Trace = { value: 0, place: 0 }
  let at = ADPCM_HEADER_BYTES
  for (let start = 0; start < samples.length; start += perBlock) {
    trace.value = samples[start] ?? 0
    view.setInt16(at, trace.value, true)
    small[at + 2] = trace.place
    at += BLOCK_HEADER_BYTES
    const end = Math.min(samples.length, start + perBlock)
    for (let next = start + 1; next < end; next += 2) {
      const low = codeFor(trace, samples[next] ?? 0)
      follow(trace, low)
      // The very last byte may have room for one sample more than there is.
      const high = next + 1 < end ? codeFor(trace, samples[next + 1] ?? 0) : 0
      if (next + 1 < end) follow(trace, high)
      small[at] = low | high << 4
      at += 1
    }
  }
  return small
}

/**
 * Turn a small WAV back into one that everything can read.
 * @param small - the file, as {@link compressWav} makes it.
 * @returns a WAV with samples of 16 bits, as many as there were; null for any other file.
 */
export function expandWav(small: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const view = new DataView(small.buffer, small.byteOffset, small.byteLength)
  const sound = read(view)
  if (sound === null || sound.format !== IMA_ADPCM || sound.channels !== 1 || sound.bits !== 4) return null
  const { rate, blockBytes, from, length } = sound
  if (blockBytes <= BLOCK_HEADER_BYTES) return null
  const left = length % blockBytes
  const held = Math.floor(length / blockBytes) * samplesIn(blockBytes) + (left < BLOCK_HEADER_BYTES ? 0 : samplesIn(left))
  // It may come from anywhere, so it is not believed when it says that there is more than that.
  const count = Math.min(sound.count ?? held, held)

  const wav = new Uint8Array(PCM_HEADER_BYTES + count * 2)
  const out = new DataView(wav.buffer)
  begin(out, { fmtBytes: 16, format: PCM, rate, byteRate: rate * 2, blockBytes: 2, bits: 16 })
  out.setUint32(36, DATA)
  out.setUint32(40, count * 2, true)

  const trace: Trace = { value: 0, place: 0 }
  const perBlock = samplesIn(blockBytes)
  for (let done = 0; done < count; done += 1) {
    const inBlock = done % perBlock
    const block = from + (done - inBlock) / perBlock * blockBytes
    if (inBlock === 0) {
      trace.value = view.getInt16(block, true)
      trace.place = Math.min(STEPS.length - 1, view.getUint8(block + 2))
    } else {
      const pair = view.getUint8(block + BLOCK_HEADER_BYTES + (inBlock - 1 >> 1))
      follow(trace, inBlock % 2 === 1 ? pair & 15 : pair >> 4)
    }
    out.setInt16(PCM_HEADER_BYTES + done * 2, trace.value, true)
  }
  return wav
}
