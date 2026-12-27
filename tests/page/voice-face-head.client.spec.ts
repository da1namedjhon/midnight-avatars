// The live movement of the head: that it never jumps, stays small, does not repeat, goes
// with the loudness of the voice and, by a third and never too far, with how that would turn
// it, and nods once when asked, in another way each time; and how loud a WAV is, as the voices
// write it and as the recorded sounds are.
import { describe, expect, it } from 'vitest'
import { createLiveHead } from '../../page/voice-face-head.ts'
import type { HeadAngles, HeadPose, LiveHead } from '../../page/voice-face-head.ts'
import { loudnessOf, wavSeconds } from '../../page/voice-face-loudness.ts'
import { encodeWav } from '../../page/voice-local.ts'

/** A repeatable source of numbers from 0 to 1. */
function numbers(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
}
const DEGREE = Math.PI / 180
const turned = ({ yaw, pitch, roll }: HeadPose): number => Math.hypot(yaw, pitch, roll) / DEGREE
/** How one pose differs from another. */
const apart = (one: HeadPose, other: HeadPose): HeadPose =>
  ({ yaw: one.yaw - other.yaw, pitch: one.pitch - other.pitch, roll: one.roll - other.roll, breath: 0 })

interface Seen extends HeadPose { readonly at: number }
/** Let time pass with a drawing every `every` milliseconds. */
function run(head: LiveHead, from: number, ms: number, loud: (at: number) => number | null = () => null, every = 30): Seen[] {
  const seen: Seen[] = []
  for (let at = from; at < from + ms; at += every) seen.push({ ...head.at(at, loud(at - from)), at })
  return seen
}
/** The quickest turn between two drawings, in degrees a second. */
const quickest = (seen: readonly Seen[]): number => Math.max(...seen.slice(1).map((now, index) => {
  const before = seen[index] ?? now
  return turned(apart(now, before)) * 1_000 / (now.at - before.at)
}))
/** A voice of four syllables a second with a pause after each two seconds. */
const talking = (at: number): number => at % 2_400 > 2_000 ? 0 : 0.5 + 0.5 * Math.sin(at / 1_000 * 2 * Math.PI * 4)

describe('the head at rest', () => {
  it('begins as the clip has it, and moves a little and slowly', () => {
    const head = createLiveHead(numbers(3))
    expect(head.at(1_000, null)).toEqual({ yaw: 0, pitch: 0, roll: 0, breath: 0 })
    const seen = run(head, 1_000, 180_000)
    expect(Math.max(...seen.map(turned))).toBeLessThan(1.5)
    expect(Math.max(...seen.map(turned))).toBeGreaterThan(0.5)
    expect(quickest(seen)).toBeLessThan(1.5)
  })

  it('never does the same again', () => {
    const seen = run(createLiveHead(numbers(5)), 0, 120_000)
    const at = (ms: number): Seen => seen[Math.round(ms / 30)] ?? { yaw: 0, pitch: 0, roll: 0, breath: 0, at: 0 }
    for (const period of [5_000, 10_560, 13_700, 20_000]) {
      const apart = Array.from({ length: 80 }, (_, step) => Math.abs(at(step * 500).yaw - at(step * 500 + period).yaw) / DEGREE)
      expect(Math.max(...apart)).toBeGreaterThan(0.3)
    }
  })

  it('breathes twelve to seventeen times a minute, in and all the way out again', () => {
    const breaths = run(createLiveHead(numbers(7)), 0, 60_000).map(({ breath }) => breath)
    const lowest = breaths.filter((breath, index) => index > 0 && breath < 0.02 && (breaths[index - 1] ?? 0) >= 0.02).length
    expect(lowest).toBeGreaterThanOrEqual(11)
    expect(lowest).toBeLessThanOrEqual(17)
    expect(Math.max(...breaths)).toBeLessThanOrEqual(1)
    expect(Math.max(...breaths)).toBeGreaterThan(0.7)
  })

  it('goes on from where it was after a tab was away', () => {
    const head = createLiveHead(numbers(9))
    const before = run(head, 0, 20_000).at(-1)
    const after = head.at(3_600_000, null)
    expect(before === undefined ? 9 : turned(apart(after, before))).toBeLessThan(0.2)
  })
})

describe('the head in speech', () => {
  it('moves more than at rest, and never jumps as speech begins or ends', () => {
    const head = createLiveHead(numbers(11))
    const rest = run(head, 0, 20_000)
    const speech = run(head, 20_000, 20_000, talking, 16)
    const after = run(head, 40_000, 5_000)
    const travelled = (seen: readonly Seen[]): number =>
      seen.slice(1).reduce((sum, now, index) => sum + Math.abs(now.pitch - (seen[index]?.pitch ?? 0)), 0)
    expect(travelled(speech)).toBeGreaterThan(3 * travelled(rest))
    expect(Math.max(...speech.map(turned))).toBeLessThan(4)
    const seams = [[...rest.slice(-1), ...speech.slice(0, 1)], [...speech.slice(-1), ...after.slice(0, 1)]]
    for (const seen of [speech, after, ...seams]) expect(quickest(seen)).toBeLessThan(15)
  })

  it('goes down with a syllable that stands out, and not with an even noise', () => {
    const swing = (loud: (at: number) => number): number => {
      const pitches = run(createLiveHead(() => 0.5), 0, 6_000, loud, 16).slice(180).map(({ pitch }) => pitch / DEGREE)
      return Math.max(...pitches) - Math.min(...pitches)
    }
    expect(swing(at => at % 1_000 < 200 ? 1 : 0.1)).toBeGreaterThan(0.5)
    expect(swing(at => at % 1_000 < 200 ? 1 : 0.3)).toBeGreaterThan(1.5)
    expect(swing(() => 0.8)).toBeLessThan(0.1)
  })

  it('does not go down only because the voice sets in again after a pause', () => {
    const PHRASE = 2_600
    // As loud after the pause as before it, so that nothing in it is stressed.
    const seen = run(createLiveHead(() => 0.5), 0, 6 * PHRASE, at => at % PHRASE < 1_800 ? 0.8 : 0, 16)
    for (let phrase = 1; phrase < 6; phrase += 1) {
      const begins = seen.filter(({ at }) => at >= phrase * PHRASE && at < phrase * PHRASE + 600)
      expect(Math.max(...begins.map(({ pitch }) => pitch / DEGREE)), `phrase ${phrase}`).toBeLessThan(0.1)
    }
    // Nor does the pause take it up as far as a stressed syllable takes it down.
    expect(Math.min(...seen.map(({ pitch }) => pitch / DEGREE))).toBeGreaterThan(-0.8)
  })

  it('leaves the head where the drift has it once nothing is said', () => {
    const head = createLiveHead(() => 0.5)
    run(head, 0, 5_000, talking, 16)
    for (const { pitch } of run(head, 5_000, 5_000).slice(40)) expect(Math.abs(pitch / DEGREE)).toBeLessThan(0.05)
  })
})

describe('what the voice does with the head', () => {
  const angles = (yaw: number, pitch = 0, roll = 0): HeadAngles => ({ yaw, pitch, roll })
  /** Let time pass while it speaks evenly, turned like this. */
  const said = (head: LiveHead, from: number, ms: number, voice: (at: number) => HeadAngles, loud: number | null = 0.5): Seen[] => {
    const seen: Seen[] = []
    for (let at = from; at < from + ms; at += 16) seen.push({ ...head.at(at, loud, { voice: voice(at) }), at })
    return seen
  }

  it('is followed by a third, to every side, and is gone when the voice stops', () => {
    for (const [yaw, pitch, roll] of [[3, -1.5, 1.5], [-3, 1.5, -1.5]] as const) {
      const head = createLiveHead(() => 0.5)
      const now = said(head, 0, 3_000, () => angles(yaw, pitch, roll)).at(-1)
      if (now === undefined) throw new Error('nothing was drawn')
      for (const [is, asked] of [[now.yaw, yaw], [now.pitch, pitch], [now.roll, roll]] as const) {
        expect(is / DEGREE / asked).toBeGreaterThan(0.27)
        expect(is / DEGREE / asked).toBeLessThan(0.34)
      }
      // The last thing it said does not hold it there.
      const after = said(head, 3_000, 4_000, () => angles(yaw, pitch, roll), null)
      expect(quickest([now, ...after.slice(1)])).toBeLessThan(15)
      expect(turned(after.at(-1) ?? now)).toBeLessThan(0.05)
    }
  })

  it('takes it no further than its own drift can, however far that is, and never in a jump', () => {
    const head = createLiveHead(numbers(21))
    // From one side to the other, in one picture.
    const across = (far: number) => (at: number): HeadAngles => at % 1_600 < 800 ? angles(far, far, far) : angles(-far, -far, -far)
    const seen = said(head, 0, 60_000, across(20))
    expect(Math.max(...seen.map(({ yaw }) => Math.abs(yaw) / DEGREE))).toBeLessThanOrEqual(2.4)
    expect(Math.max(...seen.map(({ roll }) => Math.abs(roll) / DEGREE))).toBeLessThanOrEqual(1.2)
    expect(Math.max(...seen.map(({ yaw }) => Math.abs(yaw) / DEGREE))).toBeGreaterThan(2)
    // As far as a voice ever turns it.
    expect(quickest(said(createLiveHead(numbers(21)), 0, 60_000, across(7)))).toBeLessThan(35)
  })

  it('is nothing with a service that does not say it: the head moves as it always did', () => {
    const [plain, asked] = [createLiveHead(numbers(23)), createLiveHead(numbers(23))]
    for (let at = 0; at < 30_000; at += 16) {
      const loud = at % 10_000 < 6_000 ? talking(at) : null
      expect(asked.at(at, loud, { voice: undefined, held: undefined })).toEqual(plain.at(at, loud))
    }
  })

  it('does not count while nothing is heard, and to somebody who speaks the head is turned slowly', () => {
    const head = createLiveHead(() => 0.5)
    expect(Math.max(...said(head, 0, 1_000, () => angles(6), null).map(turned))).toBe(0)
    const seen: Seen[] = []
    for (let at = 1_000; at < 4_000; at += 16) seen.push({ ...head.at(at, null, { held: angles(1.5, 0, -1) }), at })
    expect(quickest(seen)).toBeLessThan(2.5)
    expect((seen.at(-1)?.yaw ?? 0) / DEGREE).toBeGreaterThan(1.1)
    expect((seen.at(-1)?.roll ?? 0) / DEGREE).toBeLessThan(-0.6)
  })
})

describe('a nod', () => {
  /** How far the head is down in the time after it is asked to nod, every 10 ms. */
  const nods = (head: LiveHead, from: number): number[] => {
    head.nod()
    return run(head, from, 1_400, undefined, 10).map(({ pitch }) => pitch / DEGREE)
  }

  it('is small and slow, once down and back or once more behind that, and never the same twice in a row', () => {
    const kinds: string[] = []
    for (let time = 0; time < 24; time += 1) {
      const head = createLiveHead(() => (time % 8) / 8)
      run(head, 0, 100, undefined, 10)
      const seen = nods(head, 100)
      const deepest = Math.max(...seen)
      expect(deepest).toBeGreaterThan(2)
      expect(deepest).toBeLessThan(3.6)
      expect(seen.indexOf(deepest) * 10).toBeGreaterThanOrEqual(260)
    }
    for (let time = 0; time < 40; time += 1) {
      const head = createLiveHead(() => 0.5)
      run(head, 0, 100, undefined, 10)
      for (let before = 0; before <= time % 5; before += 1) {
        const seen = nods(head, 100 + before * 1_400)
        const dips = seen.filter((now, index) => now > 0.5 && now > (seen[index - 1] ?? 0) && now >= (seen[index + 1] ?? 0)).length
        const over = seen.findLastIndex(now => now > 0.02) * 10
        expect(Math.abs(seen.at(-1) ?? 9)).toBeLessThan(0.05)
        expect(dips).toBeLessThanOrEqual(2)
        kinds.push(before === 0 ? '' : `${dips} ${Math.round(over / 100)}`)
      }
    }
    expect(new Set(kinds.filter(kind => kind !== '')).size).toBeGreaterThan(1)
    expect(kinds.every((kind, index) => kind === '' || kind !== kinds[index - 1])).toBe(true)
  })

  it('is not done while it speaks or nods already', () => {
    const deepest = (seen: readonly HeadPose[]): number => Math.max(...seen.map(({ pitch }) => pitch / DEGREE))
    const speaking = createLiveHead(() => 0.5)
    run(speaking, 0, 500, () => 0)
    speaking.nod()
    expect(deepest(run(speaking, 500, 1_000, () => 0))).toBeLessThan(0.1)
    const twice = createLiveHead(() => 0.5)
    run(twice, 0, 100)
    twice.nod()
    run(twice, 100, 460, undefined, 10)
    twice.nod()
    // The first one is over then, and no other follows it.
    expect(deepest(run(twice, 560, 2_000, undefined, 10).slice(75))).toBeLessThan(0.1)
  })

  it('that nobody could see is not made up for later', () => {
    const deepest = (seen: readonly HeadPose[]): number => Math.max(...seen.map(({ pitch }) => pitch / DEGREE))
    const away = createLiveHead(() => 0.5)
    run(away, 0, 500)
    away.nod()
    expect(deepest(run(away, 3_600_000, 1_000))).toBeLessThan(0.1)
    // Nor one that was asked for before the face was ever drawn.
    const unseen = createLiveHead(() => 0.5)
    unseen.nod()
    expect(deepest(run(unseen, 0, 1_000))).toBeLessThan(0.1)
    // The next one is done, and so is one after a short hitch.
    for (const [head, from] of [[away, 3_601_000], [unseen, 1_000]] as const) {
      head.nod()
      expect(deepest(run(head, from + 600, 1_000))).toBeGreaterThan(2)
    }
  })
})

/** A quarter of a second for each part, as loud as it says. */
const sounding = (parts: readonly number[], rate: number): Float32Array => Float32Array.from(
  { length: parts.length * rate / 4 }, (_, index) => (parts[Math.floor(index / (rate / 4))] ?? 0) * Math.sin(index * 0.3),
)

/**
 * A WAV of numbers of 32 bits, as the library writes it that the voices are made with (`RawAudio.toWav`).
 * With several channels their samples follow one another; `says` is the length that it gives for them.
 */
function floatWav(samples: ArrayLike<number>, { channels = 1, says = samples.length * 4, format = 3, bits = 32 } = {}): ArrayBuffer {
  const rate = 24_000
  const wav = new ArrayBuffer(44 + samples.length * 4)
  const view = new DataView(wav)
  for (const [at, name] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']] as const) {
    new Uint8Array(wav).set(new TextEncoder().encode(name), at)
  }
  view.setUint32(4, 36 + samples.length * 4, true)
  view.setUint32(16, 16, true)
  view.setUint16(20, format, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * channels * bits / 8, true)
  view.setUint16(32, channels * bits / 8, true)
  view.setUint16(34, bits, true)
  view.setUint32(40, says, true)
  for (let at = 0; at < samples.length; at += 1) view.setFloat32(44 + at * 4, samples[at] ?? 0, true)
  return wav
}

describe('how loud a WAV is', () => {
  const tone = (parts: readonly number[], rate = 16_000): ArrayBuffer => encodeWav(sounding(parts, rate), rate)

  it('follows the sound, with its loud parts at 1', () => {
    const loud = loudnessOf(tone([0, 0.4, 0.1, 0.4, 0]))
    expect(loud?.(0.1)).toBe(0)
    expect(loud?.(0.375)).toBeGreaterThan(0.9)
    expect(loud?.(0.6)).toBeCloseTo(0.25, 1)
    expect(loud?.(9)).toBe(0)
    expect(loud?.(-1)).toBe(0)
  })

  it('is the same for a soft voice, and nothing for silence', () => {
    expect(loudnessOf(tone([0.02, 0.05]))?.(0.3)).toBeGreaterThan(0.9)
    expect(loudnessOf(tone([0, 0]))?.(0.3)).toBe(0)
  })

  it('knows how long one sounds, and says nothing about anything else', () => {
    expect(wavSeconds(tone([1, 1, 1, 1, 1]))).toBeCloseTo(1.25, 3)
    for (const other of [new ArrayBuffer(4), new TextEncoder().encode('RIFF....WAVEjunkjunkjunk').buffer]) {
      expect(wavSeconds(other)).toBe(0)
      expect(loudnessOf(other)).toBeNull()
    }
  })

  describe('from a voice, in numbers of 32 bits', () => {
    const PARTS = [0, 0.4, 0.1, 0.4, 0] as const
    const samples = sounding(PARTS, 24_000)
    /** How loud it is in the middle of each part. */
    const heard = (wav: ArrayBuffer): number[] => {
      const loud = loudnessOf(wav)
      if (loud === null) throw new Error('not measured')
      return PARTS.map((_, part) => loud(part / 4 + 0.125))
    }

    it('is what it is in 16 bits', () => {
      const [first, ...others] = heard(floatWav(samples))
      expect(first).toBe(0)
      for (const [index, other] of heard(encodeWav(samples, 24_000)).slice(1).entries()) expect(others[index]).toBeCloseTo(other, 2)
      expect(others[0]).toBeGreaterThan(0.9)
      expect(others[1]).toBeCloseTo(0.25, 1)
      expect(wavSeconds(floatWav(samples))).toBeCloseTo(1.25, 3)
    })

    it('goes to the end of the file where that gives no length', () => {
      const wav = floatWav(samples, { says: 0xFFFFFFFF })
      expect(wavSeconds(wav)).toBeCloseTo(1.25, 3)
      expect(heard(wav)).toEqual(heard(floatWav(samples)))
    })

    it('goes by the first of two channels, and takes as long as both together', () => {
      const both = Float32Array.from({ length: samples.length * 2 }, (_, at) => at % 2 === 0 ? samples[at / 2] ?? 0 : 0.9)
      const wav = floatWav(both, { channels: 2 })
      expect(wavSeconds(wav)).toBeCloseTo(1.25, 3)
      expect(heard(wav)).toEqual(heard(floatWav(samples)))
    })

    it('is never more than 1, also where the numbers are', () => {
      const loud = heard(floatWav(samples.map(one => one * 6)))
      expect(loud).toEqual(heard(floatWav(samples)).map(one => expect.closeTo(one, 3) as number))
      expect(Math.max(...loud)).toBeLessThanOrEqual(1)
    })

    it('is a number even where the sound has something that is none, and the head goes on', () => {
      const broken = samples.map((one, at) => at === 7_000 ? NaN : at === 20_000 ? Infinity : one)
      const loud = loudnessOf(floatWav(broken))
      const head = createLiveHead(numbers(17))
      for (const { pitch } of run(head, 0, 1_500, at => loud?.(at / 1_000) ?? NaN, 16)) expect(pitch).not.toBeNaN()
      expect(loudnessOf(floatWav(samples.map(() => NaN)))?.(0.3)).toBe(0)
    })

    it('moves the head as it speaks', () => {
      const syllables = loudnessOf(floatWav(sounding([0.4, 0.02, 0.4, 0.02, 0.4, 0.02, 0.4, 0.02], 24_000)))
      const pitches = run(createLiveHead(() => 0.5), 0, 2_000, at => syllables?.(at / 1_000) ?? 0, 16).map(({ pitch }) => pitch / DEGREE)
      expect(Math.max(...pitches) - Math.min(...pitches)).toBeGreaterThan(0.5)
    })

    it('says nothing about a kind of samples that it does not know, but how long they are', () => {
      for (const other of [{ format: 1 }, { format: 3, bits: 64 }, { format: 6, bits: 8 }]) {
        expect(loudnessOf(floatWav(samples, other))).toBeNull()
        expect(wavSeconds(floatWav(samples, other))).toBeGreaterThan(0)
      }
    })
  })
})
