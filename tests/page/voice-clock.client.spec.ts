// What is measured of a piece of speech: the pitch it was made with, how far the page's sound clock
// ran against real time although both clocks move in coarse steps, and what is said of a piece that was cut.
// Time stands still here but for `Room.pass`, so nothing plays and nothing waits.
import { describe, expect, it } from 'vitest'
import { pitchOf, watchPieces, wavRate } from '../../page/voice-clock.ts'
import type { PieceAudio, PieceClock, StartedPiece } from '../../page/voice-clock.ts'

/** A made-up voice: a pulse with overtones that fade, sped up as a wrong clock would. */
function voice(pitch: number, seconds: number, hz: number, speed = 1): Float32Array {
  return Float32Array.from({ length: Math.round(seconds * hz / speed) }, (_, at) => {
    const phase = 2 * Math.PI * pitch * speed * at / hz
    return 0.2 * (Math.sin(phase) + 0.8 * Math.sin(2 * phase + 1) + 0.6 * Math.sin(3 * phase + 2) + 0.3 * Math.sin(5 * phase))
  })
}

/** Hiss, the same on every run. */
function hiss(length: number): Float32Array {
  let seed = 1
  return Float32Array.from({ length }, () => {
    seed = seed * 16_807 % 2_147_483_647
    return seed / 2_147_483_647 - 0.5
  })
}

function bufferOf(samples: Float32Array, sampleRate: number): StartedPiece['buffer'] {
  return {
    duration: samples.length / sampleRate, length: samples.length, sampleRate,
    copyFromChannel: (into, _channel, from = 0) => { into.set(samples.subarray(from, from + into.length)) },
  }
}

interface RoomOptions {
  /** How fast the context's clock goes, 1 for right. */
  rate?: number
  /** The steps of both clocks, in ms. */
  step?: number
  /** Real time as the test begins, in ms. */
  at?: number
  output?: PieceAudio['getOutputTimestamp']
  outputLatency?: number
}

/** A page with one speaker, whose clocks go only when told to. */
class Room {
  readonly told: PieceClock[] = []
  /** Real time, in ms. */
  real: number
  readonly audio: PieceAudio
  readonly watch
  timers: { id: number; at: number; run: () => void }[] = []
  private ids = 0
  private readonly step: number

  constructor({ rate = 1, step = 0.001, at = 1_000, output, outputLatency }: RoomOptions = {}) {
    this.real = at
    this.step = step
    const currentTime = (): number => this.stepped((this.real - at) * rate + 7_000) / 1_000
    this.audio = {
      get currentTime() { return currentTime() },
      sampleRate: 44_100,
      ...output === undefined ? {} : { getOutputTimestamp: output },
      ...outputLatency === undefined ? {} : { outputLatency },
    }
    this.watch = watchPieces((piece) => { this.told.push(piece) }, {
      now: () => this.stepped(this.real),
      setTimer: (run, ms) => {
        this.ids += 1
        this.timers.push({ id: this.ids, at: this.real + ms, run })
        return this.ids
      },
      clearTimer: (id) => { this.timers = this.timers.filter(timer => timer.id !== id) },
    })
  }

  /** Start a piece on the speaker. */
  begin(piece: Partial<StartedPiece> = {}): void {
    this.watch.begin({
      audio: this.audio, buffer: bufferOf(voice(200, 1, 44_100), 44_100), startsAt: this.audio.currentTime,
      text: undefined, source: undefined, ...piece,
    })
  }

  /** Let real time go on, with the timers that fall due in it. */
  pass(ms: number): void {
    const until = this.real + ms
    for (;;) {
      const [next] = this.timers.filter(timer => timer.at <= until).sort((one, other) => one.at - other.at)
      if (next === undefined) break
      this.timers = this.timers.filter(timer => timer !== next)
      this.real = next.at
      next.run()
    }
    this.real = until
  }

  private stepped(ms: number): number {
    return Math.floor(ms / this.step) * this.step
  }
}

describe('the pitch', () => {
  it.each([24_000, 44_100, 48_000])('is found in a made-up voice at %d Hz', (hz) => {
    const pitch = pitchOf(voice(200, 0.055, hz), hz)
    expect(Math.abs(pitch - 200)).toBeLessThan(5)
    expect(Math.abs(pitchOf(voice(200, 0.06, hz, 1.088), hz) - 217.6)).toBeLessThan(3)
  })

  it('is found from low to high, and not an octave off', () => {
    for (const pitch of [75, 90, 120, 160, 260, 330, 420, 490]) {
      expect(Math.abs(pitchOf(voice(pitch, 0.055, 44_100), 44_100) / pitch - 1)).toBeLessThan(0.025)
    }
  })

  it('is 0 for silence, for hiss, for a voice too soft to count and for too short a stretch', () => {
    expect(pitchOf(new Float32Array(2_426), 44_100)).toBe(0)
    expect(pitchOf(hiss(2_426), 44_100)).toBe(0)
    expect(pitchOf(voice(200, 0.055, 44_100).map(sample => sample / 100), 44_100)).toBe(0)
    expect(pitchOf(voice(200, 0.02, 44_100), 44_100)).toBe(0)
    expect(pitchOf(new Float32Array(0), 44_100)).toBe(0)
  })
})

describe('the rate of the sound clock', () => {
  /** The rate told of a piece that lasts so long, on clocks that move in steps. */
  const rateOf = (rate: number, ms: number, step: number, at: number): number => {
    const room = new Room({ rate, step, at })
    room.begin()
    room.pass(ms)
    room.watch.over(true)
    return room.told[0]?.rate ?? 0
  }

  it.each([1, 1.001, 1.005, 0.995, 0.92, 1.088])('is right to 0.5 %% after a second when both clocks move in steps of 5 ms: %d', (rate) => {
    const off = Array.from({ length: 200 }, (_, turn) => Math.abs(rateOf(rate, 1_000, 5, 1_000 + turn * 0.37) - rate * 10_000))
    expect(Math.max(...off)).toBeLessThanOrEqual(50)
  })

  it('is much closer for a longer piece', () => {
    expect(Math.abs(rateOf(1.088, 8_000, 5, 1_001.3) - 10_880)).toBeLessThanOrEqual(10)
  })

  it('is taken from the output when that tells its time, and from the context when it stands still', () => {
    const moving: Room = new Room({
      rate: 1, output: () => ({ performanceTime: moving.real - 3, contextTime: 7 + (moving.real - 1_003) * 1.088 / 1_000 }),
    })
    const still: Room = new Room({ rate: 1, output: () => ({ performanceTime: still.real, contextTime: 7.5 }) })
    const mute = new Room({ rate: 1, output: () => ({}) })
    for (const room of [moving, still, mute]) {
      room.begin()
      room.pass(1_000)
      room.watch.over(true)
    }
    expect([moving, still, mute].map(room => room.told[0]?.rate)).toEqual([10_880, 10_000, 10_000])
  })

  it('is left out for a piece too short to tell', () => {
    const room = new Room()
    room.begin()
    room.pass(200)
    room.watch.over(true)
    expect(room.told).toHaveLength(1)
    expect(room.told[0]).not.toHaveProperty('rate')
  })
})

describe('a piece', () => {
  it('that was heard to its end is told of with everything there is, and never with a word', () => {
    const room = new Room({ rate: 1.088, outputLatency: 0.2126 })
    room.begin({ buffer: bufferOf(voice(200, 2, 44_100, 1.088), 44_100), text: 'Hello there.', source: 24_000 })
    room.pass(1_690)
    room.watch.over(true)
    const [piece] = room.told
    expect(piece).toEqual({
      rate: 10_880, made: 1_838, took: 1_690, hz: 44_100, source: 24_000, pitch: expect.any(Number) as number, letters: 12, waits: 213,
    })
    expect(Math.abs((piece?.pitch ?? 0) - 217.6)).toBeLessThan(3)
    expect(room.timers).toEqual([])
  })

  it('that was cut is told of without how long it took, once it had sounded for half a second', () => {
    const room = new Room()
    room.begin()
    room.pass(499)
    room.watch.over(false)
    expect(room.told).toEqual([])
    room.begin()
    room.pass(600)
    room.watch.over(false)
    expect(room.told).toHaveLength(1)
    expect(room.told[0]).toMatchObject({ rate: 10_000, made: 1_000, pitch: 200, quiet: 0 })
    expect(room.told[0]).not.toHaveProperty('took')
    expect(room.timers).toEqual([])
  })

  it('says how long it had been quiet before it, an hour at most, and nothing of that for the first', () => {
    const room = new Room()
    for (const quiet of [115_000, 20, 9_000_000]) {
      room.begin()
      room.pass(1_000)
      room.watch.over(true)
      room.pass(quiet)
    }
    room.begin()
    room.pass(1_000)
    room.watch.over(true)
    expect(room.told.map(piece => piece.quiet)).toEqual([undefined, 115_000, 20, 3_600_000])
  })

  it('counts from when its sound begins, and was not heard when it is cut before that', () => {
    const room = new Room()
    room.begin({ startsAt: room.audio.currentTime + 0.1 })
    room.pass(50)
    room.watch.over(false)
    room.begin({ startsAt: room.audio.currentTime + 0.1 })
    room.pass(1_100)
    room.watch.over(true)
    expect(room.told).toHaveLength(1)
    expect(room.told[0]?.took).toBe(1_000)
    expect(room.told[0]).not.toHaveProperty('quiet')
  })

  it('without a voice has the pitch 0', () => {
    const room = new Room()
    room.begin({ buffer: bufferOf(new Float32Array(44_100), 44_100) })
    room.pass(1_000)
    room.watch.over(true)
    room.begin({ buffer: bufferOf(new Float32Array(100), 44_100) })
    room.pass(1_000)
    room.watch.over(true)
    expect(room.told.map(piece => piece.pitch)).toEqual([0, 0])
  })

  it('is no one’s trouble when measuring it fails, and the next one is measured', () => {
    const room = new Room()
    room.begin({ buffer: { ...bufferOf(voice(200, 1, 44_100), 44_100), copyFromChannel: () => { throw new Error('no samples') } } })
    room.pass(1_000)
    room.watch.over(true)
    room.watch.over(true)
    expect(room.told).toEqual([])
    room.begin()
    room.pass(1_000)
    room.watch.over(true)
    expect(room.told).toHaveLength(1)
  })
})

describe('the rate a WAV says it has', () => {
  it('is read from its header, and from nothing else', () => {
    const header = new DataView(new ArrayBuffer(44))
    header.setUint32(0, 0x52494646)
    header.setUint32(8, 0x57415645)
    header.setUint32(12, 0x666d7420)
    header.setUint32(24, 24_000, true)
    expect(wavRate(header.buffer)).toBe(24_000)
    expect(wavRate(new ArrayBuffer(44))).toBeUndefined()
    expect(wavRate(new ArrayBuffer(8))).toBeUndefined()
  })
})
