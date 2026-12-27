// Speech detection for the live voice session: the probability-to-speech
// decision, the re-framer in front of it, the model's tensors, and what happens
// when the model cannot be had. The runtime is a fake; the real one is served
// by the host and never bundled.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createEnergySensor, createReframer, createSpeechDetector, loadSileroModel, openSpeechSensor, VAD_FRAME_SAMPLES,
} from '../../page/voice-vad.ts'
import type { OrtRuntime, SpeechEvent, VadModel } from '../../page/voice-vad.ts'

const FRAME_MS = 32

/**
 * Push one probability per frame.
 * @param probabilities - the model's answers in order.
 * @returns every event that came out, with the index of the frame it came from.
 */
function detect(probabilities: readonly number[]): { at: number; event: SpeechEvent }[] {
  const detector = createSpeechDetector()
  return probabilities.flatMap((probability, at) => {
    const event = detector.push(probability, FRAME_MS)
    return event === null ? [] : [{ at, event }]
  })
}

/** `count` frames of one probability. */
function run(probability: number, count: number): number[] {
  return Array.from({ length: count }, () => probability)
}

describe('createSpeechDetector', () => {
  it('opens on the first voiced frame and counts from it', () => {
    const events = detect([...run(0.1, 3), ...run(0.9, 4)])
    expect(events).toEqual([
      { at: 3, event: { kind: 'start', speechMs: 32 } },
      { at: 5, event: { kind: 'speech', speechMs: 96 } },
      { at: 6, event: { kind: 'speech', speechMs: 128 } },
    ])
  })

  it('needs the higher threshold to open and only the lower one to stay open', () => {
    expect(detect(run(0.45, 20))).toEqual([])
    const events = detect([0.9, ...run(0.4, 30)])
    expect(events.filter(one => one.event.kind === 'end')).toEqual([])
    expect(events.at(-1)?.event).toEqual({ kind: 'speech', speechMs: 31 * FRAME_MS })
  })

  it('bridges a dip shorter than the closing silence and counts it as speech', () => {
    const events = detect([...run(0.9, 5), ...run(0.05, 5), 0.9])
    expect(events.map(one => one.event.kind)).not.toContain('end')
    expect(events.at(-1)?.event).toEqual({ kind: 'speech', speechMs: 11 * FRAME_MS })
  })

  it('ends after the closing silence and says how long ago the voice really stopped', () => {
    const events = detect([...run(0.9, 10), ...run(0.05, 6)])
    expect(events.at(-1)).toEqual({ at: 15, event: { kind: 'end', speechMs: 320, silenceMs: 192 } })
  })

  it('calls a stretch under the minimum a misfire, and is ready for the next one', () => {
    const events = detect([0.9, 0.9, ...run(0.05, 6), 0.9])
    expect(events.map(one => one.event.kind)).toEqual(['start', 'misfire', 'start'])
  })

  it('forgets an open stretch on reset', () => {
    const detector = createSpeechDetector()
    detector.push(0.9, FRAME_MS)
    detector.reset()
    expect(detector.push(0.4, FRAME_MS)).toBeNull()
    expect(detector.push(0.9, FRAME_MS)).toEqual({ kind: 'start', speechMs: 32 })
  })
})

describe('createReframer', () => {
  it('cuts uneven captures into exact frames and loses no sample', () => {
    const reframer = createReframer(4)
    const out: number[][] = []
    for (const chunk of [[1, 2, 3], [4, 5, 6], [7, 8, 9, 10, 11, 12, 13]]) {
      out.push(...reframer.push(Float32Array.from(chunk)).map(frame => [...frame]))
    }
    expect(out).toEqual([[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]])
  })
})

/** What one fake inference was fed. */
interface Fed { audio: number[]; state: number; rate: bigint }

/**
 * A runtime whose model answers with the frame's first sample and counts its
 * runs in the state it hands back.
 * @param inputs - the session's input names, as an exporter might have picked them.
 * @param outputs - its output names.
 * @returns the runtime and everything it was asked.
 */
function fakeRuntime(inputs: string[], outputs: string[]) {
  const fed: Fed[] = []
  const urls: string[] = []
  class Tensor {
    constructor(
      readonly type: string,
      readonly data: ArrayLike<number | bigint>,
      readonly dims: readonly number[],
    ) {}
  }
  const wasm: { numThreads?: number; wasmPaths?: string } = {}
  const runtime: OrtRuntime = {
    env: { wasm },
    Tensor,
    InferenceSession: {
      create: (url) => {
        urls.push(url)
        return Promise.resolve({
          inputNames: inputs,
          outputNames: outputs,
          run: (feeds) => {
            const audio = feeds[inputs[0] ?? '']?.data ?? []
            const state = Number(feeds[inputs[1] ?? '']?.data[0] ?? -1)
            fed.push({ audio: Array.from(audio, Number), state, rate: BigInt(feeds[inputs[2] ?? '']?.data[0] ?? 0) })
            return Promise.resolve({
              [outputs[0] ?? '']: new Tensor('float32', Float32Array.from([Number(audio[64] ?? 0)]), [1, 1]),
              [outputs[1] ?? '']: new Tensor('float32', new Float32Array(256).fill(state + 1), [2, 1, 128]),
            })
          },
        })
      },
    },
  }
  return { runtime, wasm, fed, urls }
}

describe('loadSileroModel', () => {
  it('loads from the host with absolute wasm paths and one thread', async () => {
    const { runtime, wasm, urls } = fakeRuntime(['input', 'state', 'sr'], ['output', 'stateN'])
    const imported: string[] = []
    await loadSileroModel('http://127.0.0.1:4000', (url) => { imported.push(url); return Promise.resolve(runtime) })
    expect(imported).toEqual(['http://127.0.0.1:4000/voice/vad/ort.wasm.min.mjs'])
    expect(urls).toEqual(['http://127.0.0.1:4000/voice/vad/silero_vad.onnx'])
    expect(wasm).toEqual({ numThreads: 1, wasmPaths: 'http://127.0.0.1:4000/voice/vad/' })
  })

  it('prepends the last 64 samples of the frame before, and carries the state', async () => {
    const { runtime, fed } = fakeRuntime(['input', 'state', 'sr'], ['output', 'stateN'])
    const model = await loadSileroModel('http://h', () => Promise.resolve(runtime))
    const first = Float32Array.from({ length: VAD_FRAME_SAMPLES }, (_value, index) => index)
    expect(await model.probability(first)).toBe(0)
    await model.probability(new Float32Array(VAD_FRAME_SAMPLES).fill(7))
    expect(fed.map(one => one.audio.length)).toEqual([576, 576])
    expect(fed[0]?.audio.slice(0, 64)).toEqual(Array.from({ length: 64 }, () => 0))
    expect(fed[1]?.audio.slice(0, 65)).toEqual([...Array.from({ length: 64 }, (_value, index) => 448 + index), 7])
    expect(fed.map(one => one.state)).toEqual([0, 1])
    expect(fed[0]?.rate).toBe(16_000n)
  })

  it('starts over on reset', async () => {
    const { runtime, fed } = fakeRuntime(['input', 'state', 'sr'], ['output', 'stateN'])
    const model = await loadSileroModel('http://h', () => Promise.resolve(runtime))
    await model.probability(new Float32Array(VAD_FRAME_SAMPLES).fill(3))
    model.reset()
    await model.probability(new Float32Array(VAD_FRAME_SAMPLES).fill(3))
    expect(fed[1]?.state).toBe(0)
    expect(fed[1]?.audio.slice(0, 64)).toEqual(Array.from({ length: 64 }, () => 0))
  })

  it('takes the tensor names from the session', async () => {
    const { runtime, fed } = fakeRuntime(['x', 'state_in', 'sample_rate'], ['prob', 'state_out'])
    const model = await loadSileroModel('http://h', () => Promise.resolve(runtime))
    await model.probability(new Float32Array(VAD_FRAME_SAMPLES).fill(0.5))
    expect(await model.probability(new Float32Array(VAD_FRAME_SAMPLES).fill(0.5))).toBe(0.5)
    expect(fed.map(one => one.state)).toEqual([0, 1])
  })

  it('refuses a model with other tensors', async () => {
    const { runtime } = fakeRuntime(['input', 'h', 'c'], ['output', 'hn'])
    await expect(loadSileroModel('http://h', () => Promise.resolve(runtime))).rejects.toThrow('state input')
  })
})

/** A frame of constant loudness. */
function loud(level: number): Float32Array {
  return new Float32Array(VAD_FRAME_SAMPLES).fill(level)
}

/** A model that answers with the frame's first sample, or throws once told to. */
function levelModel(): VadModel & { broken: boolean; resets: number } {
  return {
    broken: false,
    resets: 0,
    probability(frame) {
      return this.broken ? Promise.reject(new Error('out of memory')) : Promise.resolve(frame[0] ?? 0)
    },
    reset() { this.resets += 1 },
  }
}

describe('openSpeechSensor', () => {
  afterEach(() => { vi.useRealTimers() })

  it('listens with the model, may interrupt, and starts it clean', async () => {
    const model = levelModel()
    const fallback = vi.fn()
    const sensor = await openSpeechSensor(() => Promise.resolve(model), fallback)
    expect(sensor.bargeIn).toBe(true)
    expect(model.resets).toBe(1)
    expect(await sensor.push(loud(0.9))).toEqual({ kind: 'start', speechMs: 32 })
    expect(fallback).not.toHaveBeenCalled()
  })

  it('falls back to the energy endpointer when the model does not load, with barge-in off', async () => {
    const reasons: string[] = []
    const sensor = await openSpeechSensor(() => Promise.reject(new Error('404')), (reason) => { reasons.push(reason) })
    expect(sensor.bargeIn).toBe(false)
    expect(reasons).toEqual(['404'])
    const kinds: string[] = []
    for (let index = 0; index < 20; index += 1) {
      const event = await sensor.push(loud(index < 12 ? 0.5 : 0))
      if (event !== null) kinds.push(event.kind)
    }
    expect(kinds[0]).toBe('start')
    expect(kinds.at(-1)).toBe('end')
  })

  it('does not wait forever for the model', async () => {
    vi.useFakeTimers()
    const reasons: string[] = []
    const opening = openSpeechSensor(() => new Promise(() => undefined), (reason) => { reasons.push(reason) })
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await opening).bargeIn).toBe(false)
    expect(reasons[0]).toContain('too long')
  })

  it('hands over once when the model fails mid-session, and closes the stretch it left open', async () => {
    const model = levelModel()
    const reasons: string[] = []
    const sensor = await openSpeechSensor(() => Promise.resolve(model), (reason) => { reasons.push(reason) })
    await sensor.push(loud(0.9))
    model.broken = true
    expect(await sensor.push(loud(0.9))).toEqual({ kind: 'misfire' })
    await sensor.push(loud(0.9))
    expect(sensor.bargeIn).toBe(false)
    expect(reasons).toEqual(['out of memory'])
  })
})

describe('createEnergySensor', () => {
  it('back-dates the start by the loudness it took to be sure', async () => {
    const sensor = createEnergySensor()
    const events: SpeechEvent[] = []
    for (let index = 0; index < 10; index += 1) {
      const event = await sensor.push(loud(0.5))
      if (event !== null) events.push(event)
    }
    expect(events[0]).toEqual({ kind: 'start', speechMs: 250 })
    expect(events[1]?.kind).toBe('speech')
  })
})
