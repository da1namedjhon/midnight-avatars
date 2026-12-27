// Speech at a quarter of its size and back: that it is as long as it was and begins when it did, that hardly
// anything of it is lost, and that a file from elsewhere is refused or read no further than it goes.
import { describe, expect, it } from 'vitest'
import { compressWav, expandWav } from '../../page/voice-adpcm.ts'
import { encodeWav } from '../../page/voice-local.ts'

const RATE = 24_000
const wavOf = (samples: Float32Array, rate = RATE): Uint8Array => new Uint8Array(encodeWav(samples, rate))
/** The same with samples of 32 bits, as the host's voice writes them. */
function floatWav(samples: Float32Array, rate = RATE): Uint8Array {
  const wav = new Uint8Array(44 + samples.length * 4)
  wav.set(wavOf(new Float32Array(0), rate))
  const view = new DataView(wav.buffer)
  view.setUint32(4, wav.length - 8, true)
  view.setUint16(20, 3, true)
  view.setUint32(28, rate * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 32, true)
  view.setUint32(40, samples.length * 4, true)
  for (const [at, sample] of samples.entries()) view.setFloat32(44 + at * 4, sample, true)
  return wav
}
const samplesOf = (wav: Uint8Array): Int16Array => new Int16Array(wav.slice(44).buffer)
/** There and back. */
const again = (wav: Uint8Array): Uint8Array => expandWav(compressWav(wav) ?? new Uint8Array(0)) ?? new Uint8Array(0)

/** Something like a voice: overtones of a gliding pitch, in syllables with silence between them. */
const voice = (seconds: number, rate = RATE): Float32Array => {
  let phase = 0
  return Float32Array.from({ length: Math.round(seconds * rate) }, (_, at) => {
    const time = at / rate
    phase += 2 * Math.PI * (180 + 40 * Math.sin(3 * time)) / rate
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 2 * time)) ** 0.5
    let sum = 0
    for (let nth = 1; nth <= 16; nth += 1) sum += Math.sin(nth * phase) / nth
    return 0.25 * syllable * sum
  })
}

describe('a voice made small and turned back', () => {
  // One block holds 2041 samples: none, one, a full one, and those around it.
  it.each([0, 1, 2, 3, 9, 10, 2_040, 2_041, 2_042, 2_043, 4_082, 50_001])('has its %i samples again', (count) => {
    const wav = wavOf(voice(count / RATE).slice(0, count))
    const back = again(wav)
    expect(back.length).toBe(wav.length)
    expect(back.slice(0, 44)).toEqual(wav.slice(0, 44))
  })

  it.each([['16 bits', wavOf, RATE], ['32-bit numbers', floatWav, RATE], ['a microphone', wavOf, 16_000]] as const)('sounds the same, from %s', (_name, make, rate) => {
    const samples = voice(2, rate)
    const heard = samplesOf(again(make(samples, rate)))
    let [sound, lost] = [0, 0]
    for (const [at, sample] of samples.entries()) {
      sound += (sample * 32_767) ** 2
      lost += (sample * 32_767 - (heard[at] ?? 0)) ** 2
    }
    expect(10 * Math.log10(sound / lost)).toBeGreaterThan(24)
  })

  it('begins at the very sample it began at', () => {
    const samples = new Float32Array(6_000)
    samples.fill(0.5, 3_000)
    const heard = samplesOf(again(wavOf(samples)))
    expect(Math.max(...heard.slice(0, 3_000).map(Math.abs))).toBeLessThan(16)
    // A step from silence to loud is climbed within a millisecond.
    expect(heard.findIndex(sample => sample > 8_000) - 3_000).toBeLessThan(24)
  })

  it('takes a quarter of the bytes of 16 bits, and an eighth of 32', () => {
    const samples = voice(5)
    expect((compressWav(wavOf(samples))?.length ?? 0) / wavOf(samples).length).toBeCloseTo(0.251, 2)
    expect((compressWav(floatWav(samples))?.length ?? 0) / floatWav(samples).length).toBeCloseTo(0.126, 2)
  })

  it('holds what is too loud at the edge, and hears nothing in what is no number', () => {
    expect(samplesOf(again(floatWav(new Float32Array(200).fill(3)))).at(-1)).toBeGreaterThan(32_000)
    expect(samplesOf(again(floatWav(new Float32Array(200).fill(NaN)))).every(sample => sample === 0)).toBe(true)
  })

  it('is read where it lies inside a larger buffer', () => {
    const wav = wavOf(voice(0.1))
    const larger = new Uint8Array(wav.length + 7)
    larger.set(wav, 3)
    expect(compressWav(larger.subarray(3, 3 + wav.length))).toEqual(compressWav(wav))
  })
})

describe('any other file', () => {
  const small = compressWav(wavOf(voice(0.2))) ?? new Uint8Array(0)
  const changed = (change: (view: DataView) => void): Uint8Array => {
    const other = small.slice()
    change(new DataView(other.buffer))
    return other
  }

  it('is refused', () => {
    const stereo = wavOf(voice(0.1))
    new DataView(stereo.buffer).setUint16(22, 2, true)
    for (const other of [new Uint8Array(0), new TextEncoder().encode('<!doctype html>'.repeat(9)), stereo, small]) expect(compressWav(other)).toBeNull()
    for (const other of [
      new Uint8Array(0), wavOf(voice(0.1)), small.slice(0, 40),
      changed((view) => { view.setUint16(22, 2, true) }),
      changed((view) => { view.setUint16(32, 0, true) }),
      changed((view) => { view.setUint16(34, 8, true) }),
    ]) expect(expandWav(other)).toBeNull()
  })

  it('is read no further than it goes, whatever it says of its length', () => {
    const all = samplesOf(expandWav(small) ?? new Uint8Array(0))
    expect(samplesOf(expandWav(changed((view) => {
      view.setUint32(48, 0xffffffff, true)
      view.setUint32(56, 0xffffffff, true)
    })) ?? new Uint8Array(0)).length).toBeLessThan(all.length + 8)
    const cut = samplesOf(expandWav(small.slice(0, 60 + 1_024 + 100)) ?? new Uint8Array(0))
    expect(cut).toEqual(all.slice(0, 2_041 + 1 + 96 * 2))
    // Cut inside the four bytes that a block begins with.
    expect(samplesOf(expandWav(small.slice(0, 60 + 1_024 + 3)) ?? new Uint8Array(0))).toHaveLength(2_041)
  })

  it('does not lead it astray with a step there is not', () => {
    expect(expandWav(changed((view) => { view.setUint8(62, 255) }))).not.toBeNull()
  })
})
