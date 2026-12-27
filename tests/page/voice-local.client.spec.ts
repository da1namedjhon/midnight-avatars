// The pieces the local voice engines are built from: the WAV encoder for what
// Whisper is sent, the endpointer that decides by loudness when an utterance
// ended, the buffer that keeps the sound worth sending, how loud a frame is, and
// the requests to /voice/*. Nothing here touches the page, and fetch is always a stub.
import { describe, expect, it } from 'vitest'
import type { Fetch } from '../../page/voice-local.ts'
import {
  createEndpointer,
  createUtteranceBuffer,
  encodePcm,
  encodeWav,
  fetchVoiceStatus,
  frameLevel,
  scoreTurn,
  synthesize,
  transcribeWav,
} from '../../page/voice-local.ts'

interface Call {
  url: string
  init: RequestInit | undefined
}

function stubFetch(respond: () => Response): { fetchFn: Fetch; calls: Call[] } {
  const calls: Call[] = []
  const fetchFn = async (input: unknown, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), init })
    return respond()
  }
  return { fetchFn, calls }
}

function tagAt(wav: ArrayBuffer, offset: number): string {
  return new TextDecoder().decode(new Uint8Array(wav, offset, 4))
}

const SAMPLES_PER_100MS = 1600

function loud(samples: number): Float32Array {
  return new Float32Array(samples).fill(0.5)
}

function quiet(samples: number): Float32Array {
  return new Float32Array(samples)
}

describe('encodeWav writes a 16-bit PCM mono RIFF/WAVE header', () => {
  it('fills every header field for the given sample rate and length', () => {
    const wav = encodeWav(new Float32Array([0, 0.5, -0.25]), 16000)
    const view = new DataView(wav)
    expect(wav.byteLength).toBe(44 + 6)
    expect(tagAt(wav, 0)).toBe('RIFF')
    expect(view.getUint32(4, true)).toBe(36 + 6)
    expect(tagAt(wav, 8)).toBe('WAVE')
    expect(tagAt(wav, 12)).toBe('fmt ')
    expect(view.getUint32(16, true)).toBe(16)
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16000)
    expect(view.getUint32(28, true)).toBe(32000)
    expect(view.getUint16(32, true)).toBe(2)
    expect(view.getUint16(34, true)).toBe(16)
    expect(tagAt(wav, 36)).toBe('data')
    expect(view.getUint32(40, true)).toBe(6)
  })

  it('tracks a different sample rate in the rate and byte-rate fields', () => {
    const view = new DataView(encodeWav(new Float32Array(4), 8000))
    expect(view.getUint32(24, true)).toBe(8000)
    expect(view.getUint32(28, true)).toBe(16000)
    expect(view.getUint32(40, true)).toBe(8)
  })

  it('emits a bare header for an empty capture', () => {
    const wav = encodeWav(new Float32Array(0), 16000)
    expect(wav.byteLength).toBe(44)
    expect(new DataView(wav).getUint32(40, true)).toBe(0)
  })

  it('clamps samples outside [-1, 1] instead of wrapping them', () => {
    const view = new DataView(encodeWav(new Float32Array([2, -2, 1, -1, 0]), 16000))
    expect(view.getInt16(44, true)).toBe(32767)
    expect(view.getInt16(46, true)).toBe(-32767)
    expect(view.getInt16(48, true)).toBe(32767)
    expect(view.getInt16(50, true)).toBe(-32767)
    expect(view.getInt16(52, true)).toBe(0)
  })
})

describe('encodePcm writes the samples alone', () => {
  it('as 16-bit little-endian ones, clamped', () => {
    const pcm = encodePcm(new Float32Array([0, 0.5, -1, 2]))
    const view = new DataView(pcm)
    expect([0, 2, 4, 6].map(at => view.getInt16(at, true))).toEqual([0, 16384, -32767, 32767])
    expect(pcm.byteLength).toBe(8)
    expect(encodePcm(new Float32Array(0)).byteLength).toBe(0)
  })
})

describe('createEndpointer opens on sustained speech', () => {
  it('stays idle until the default 250 ms of speech is reached, then closes on 900 ms of quiet', () => {
    const endpointer = createEndpointer({ sampleRate: 16000 })
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('idle')
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('idle')
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('speech')
    for (let frame = 0; frame < 8; frame += 1) {
      expect(endpointer.push(quiet(SAMPLES_PER_100MS))).toBe('speech')
    }
    expect(endpointer.push(quiet(SAMPLES_PER_100MS))).toBe('end')
  })

  it('ignores a noise burst shorter than minSpeechMs', () => {
    const endpointer = createEndpointer({ sampleRate: 16000, minSpeechMs: 250 })
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('idle')
    expect(endpointer.push(quiet(SAMPLES_PER_100MS))).toBe('idle')
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('idle')
    expect(endpointer.push(quiet(SAMPLES_PER_100MS))).toBe('idle')
  })

  it('counts a frame as speech only above the given threshold', () => {
    const endpointer = createEndpointer({ sampleRate: 16000, threshold: 0.6, minSpeechMs: 100 })
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('idle')
    expect(endpointer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.7))).toBe('speech')
  })

  it('cuts an unbroken utterance at maxMs and stays ended until reset', () => {
    const endpointer = createEndpointer({ sampleRate: 16000, minSpeechMs: 100, silenceMs: 5000, maxMs: 300 })
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('speech')
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('speech')
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('end')
    expect(endpointer.push(loud(SAMPLES_PER_100MS))).toBe('end')
    endpointer.reset()
    expect(endpointer.push(quiet(SAMPLES_PER_100MS))).toBe('idle')
  })
})

describe('frameLevel reads how loud one frame is', () => {
  it('reads silence as zero', () => {
    expect(frameLevel(quiet(SAMPLES_PER_100MS))).toBe(0)
  })

  it('lifts a speech-level frame into the readable middle', () => {
    const level = frameLevel(new Float32Array(SAMPLES_PER_100MS).fill(0.05))
    expect(level).toBeCloseTo(0.4, 5)
    expect(level).toBeGreaterThan(0.3)
    expect(level).toBeLessThan(0.8)
  })

  it('clamps a frame louder than the scale at one', () => {
    expect(frameLevel(loud(SAMPLES_PER_100MS))).toBe(1)
  })

  it('reads a frame with no samples as silence rather than NaN', () => {
    expect(frameLevel(new Float32Array(0))).toBe(0)
  })
})

describe('createUtteranceBuffer keeps the audio around the speech', () => {
  it('rolls the idle frames down to the default 300 ms and keeps every speech frame', () => {
    const buffer = createUtteranceBuffer({ sampleRate: 16000 })
    for (const level of [0.1, 0.2, 0.3, 0.4, 0.5]) {
      buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(level), 'idle')
    }
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.8), 'speech')
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.9), 'end')
    const taken = buffer.take()
    expect(taken.length).toBe(SAMPLES_PER_100MS * 5)
    expect(taken[0]).toBeCloseTo(0.3)
    expect(taken[SAMPLES_PER_100MS]).toBeCloseTo(0.4)
    expect(taken[SAMPLES_PER_100MS * 2]).toBeCloseTo(0.5)
    expect(taken[SAMPLES_PER_100MS * 3]).toBeCloseTo(0.8)
    expect(taken[SAMPLES_PER_100MS * 4]).toBeCloseTo(0.9)
  })

  it('honors a shorter pre-roll', () => {
    const buffer = createUtteranceBuffer({ sampleRate: 16000, prerollMs: 100 })
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.2), 'idle')
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.3), 'idle')
    const taken = buffer.take()
    expect(taken.length).toBe(SAMPLES_PER_100MS)
    expect(taken[0]).toBeCloseTo(0.3)
  })

  it('keeps only the tail of a frame longer than the whole pre-roll', () => {
    const buffer = createUtteranceBuffer({ sampleRate: 16000, prerollMs: 50 })
    const frame = new Float32Array(SAMPLES_PER_100MS).fill(0.3)
    frame.fill(0.7, SAMPLES_PER_100MS / 2)
    buffer.push(frame, 'idle')
    const taken = buffer.take()
    expect(taken.length).toBe(SAMPLES_PER_100MS / 2)
    expect(taken[0]).toBeCloseTo(0.7)
  })

  it('keeps no pre-roll at all when none was asked for', () => {
    const buffer = createUtteranceBuffer({ sampleRate: 16000, prerollMs: 0 })
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.4), 'idle')
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.6), 'speech')
    const taken = buffer.take()
    expect(taken.length).toBe(SAMPLES_PER_100MS)
    expect(taken[0]).toBeCloseTo(0.6)
  })

  it('returns an empty capture when nothing was ever pushed', () => {
    expect(createUtteranceBuffer({ sampleRate: 16000 }).take().length).toBe(0)
  })

  it('clears itself so the next utterance starts empty', () => {
    const buffer = createUtteranceBuffer({ sampleRate: 16000 })
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.2), 'idle')
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.8), 'speech')
    expect(buffer.take().length).toBe(SAMPLES_PER_100MS * 2)
    expect(buffer.take().length).toBe(0)
    buffer.push(new Float32Array(SAMPLES_PER_100MS).fill(0.9), 'speech')
    const second = buffer.take()
    expect(second.length).toBe(SAMPLES_PER_100MS)
    expect(second[0]).toBeCloseTo(0.9)
  })
})

// A floor of 1 leaves the cutter's boundary rules on their own — every
// non-empty cut is emitted — which is what these first cases are about. The
// default floor of 24 has its own cases at the end.
describe('createUtteranceBuffer shows what it holds without giving it away', () => {
  /** A buffer with 4 samples from before the speech and two frames of 4 after that. */
  const filled = (): ReturnType<typeof createUtteranceBuffer> => {
    const buffer = createUtteranceBuffer({ sampleRate: 1000, prerollMs: 4 })
    buffer.push(new Float32Array([9, 1, 2, 3, 4]), 'idle')
    buffer.push(new Float32Array([5, 6, 7, 8]), 'speech')
    buffer.push(new Float32Array([9, 10, 11, 12]), 'speech')
    return buffer
  }

  it('gives a copy of everything, and has it still', () => {
    const buffer = filled()
    const copy = buffer.peek()
    expect([...copy]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    copy.fill(0)
    buffer.push(new Float32Array([13]), 'speech')
    expect([...buffer.take()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    expect(buffer.peek()).toHaveLength(0)
  })

  it.each([
    [2, [11, 12]],
    [4, [9, 10, 11, 12]],
    [6, [7, 8, 9, 10, 11, 12]],
    [9, [4, 5, 6, 7, 8, 9, 10, 11, 12]],
    [100, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]],
  ])('gives the latest %i samples when no more are wanted', (most, samples) => {
    expect([...filled().peek(most)]).toEqual(samples)
  })
})

describe('fetchVoiceStatus reads engine readiness', () => {
  it('returns the parsed status', async () => {
    const status = { stt: true, tts: false, voices: ['af_heart'], ttsVoice: 'af_heart' }
    const { fetchFn, calls } = stubFetch(() => new Response(JSON.stringify(status), { status: 200 }))
    await expect(fetchVoiceStatus(fetchFn)).resolves.toEqual(status)
    expect(calls[0]?.url).toBe('/voice/status')
  })

  it('throws the status line when the route is missing', async () => {
    const { fetchFn } = stubFetch(() => new Response('<html>', { status: 404, statusText: 'Not Found' }))
    await expect(fetchVoiceStatus(fetchFn)).rejects.toThrow('404 Not Found')
  })
})

describe('transcribeWav posts the capture to whisper', () => {
  it('sends the WAV body and returns the transcript', async () => {
    const wav = encodeWav(new Float32Array([0.1, 0.2]), 16000)
    const { fetchFn, calls } = stubFetch(() => new Response(JSON.stringify({ text: 'hello there' }), { status: 200 }))
    await expect(transcribeWav(fetchFn, wav)).resolves.toBe('hello there')
    expect(calls[0]?.url).toBe('/voice/stt')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(calls[0]?.init?.body).toBe(wav)
  })

  it('encodes the language hint into the query', async () => {
    const { fetchFn, calls } = stubFetch(() => new Response(JSON.stringify({ text: '' }), { status: 200 }))
    await transcribeWav(fetchFn, new ArrayBuffer(0), 'zh Hans')
    expect(calls[0]?.url).toBe('/voice/stt?lang=zh%20Hans')
  })

  it('throws the server error text on a non-2xx response', async () => {
    const { fetchFn } = stubFetch(() => new Response(
      JSON.stringify({ error: 'whisper unreachable' }),
      { status: 502, statusText: 'Bad Gateway' },
    ))
    await expect(transcribeWav(fetchFn, new ArrayBuffer(0))).rejects.toThrow('whisper unreachable')
  })

  it('falls back to the status line when the error body carries no error text', async () => {
    const { fetchFn } = stubFetch(() => new Response(
      JSON.stringify({ limit: 100 }),
      { status: 413, statusText: 'Payload Too Large' },
    ))
    await expect(transcribeWav(fetchFn, new ArrayBuffer(0))).rejects.toThrow('413 Payload Too Large')
  })

  it('falls back to the status line when the error body is not JSON', async () => {
    const { fetchFn } = stubFetch(() => new Response('gateway down', { status: 502, statusText: 'Bad Gateway' }))
    await expect(transcribeWav(fetchFn, new ArrayBuffer(0))).rejects.toThrow('502 Bad Gateway')
  })
})

describe('scoreTurn asks how finished somebody sounds', () => {
  const pcm = encodePcm(loud(16))
  const json = (body: unknown, status = 200) => (): Response => new Response(JSON.stringify(body), { status })

  it('posts the samples and returns the score', async () => {
    const { fetchFn, calls } = stubFetch(json({ p: 0.93, ms: 35 }))
    const { signal } = new AbortController()
    await expect(scoreTurn(fetchFn, pcm, signal)).resolves.toBe(0.93)
    expect(calls).toEqual([{
      url: '/voice/turn',
      init: { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: pcm, signal },
    }])
  })

  it.each([
    ['a newer question that took its place', json({ error: 'newer' }, 409)],
    ['a model that failed', json({ error: 'failed' }, 500)],
    ['no model', json({ error: 'loading' }, 503)],
    ['any other success', json({ p: 1 }, 201)],
    ['a page in place of an answer', () => new Response('<!doctype html>')],
    ['no score', json({ ms: 35 })],
    ['a score that is none', json({ p: 1.2 })],
    ['a score in words', json({ p: '1' })],
    ['nothing', json(null)],
  ])('has no answer for %s', async (_name, respond) => {
    await expect(scoreTurn(stubFetch(respond).fetchFn, pcm, new AbortController().signal)).resolves.toBeNull()
  })

  it('has none for a request that failed or was given up', async () => {
    const over = new AbortController()
    const hanging: Fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { reject(new DOMException('over', 'AbortError')) })
    })
    const asked = scoreTurn(hanging, pcm, over.signal)
    over.abort()
    await expect(asked).resolves.toBeNull()
  })
})

describe('synthesize asks Kokoro for WAV bytes', () => {
  it('posts the text alone when no voice is chosen', async () => {
    const { fetchFn, calls } = stubFetch(() => new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    const wav = await synthesize(fetchFn, 'hello')
    expect(new Uint8Array(wav)).toEqual(new Uint8Array([1, 2, 3]))
    expect(calls[0]?.url).toBe('/voice/tts')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ text: 'hello' }))
  })

  it('posts the chosen voice alongside the text', async () => {
    const { fetchFn, calls } = stubFetch(() => new Response(new Uint8Array([0]), { status: 200 }))
    await synthesize(fetchFn, 'hello', 'af_bella')
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ text: 'hello', voice: 'af_bella' }))
  })

  it('posts the mood of a sentence that has one', async () => {
    const { fetchFn, calls } = stubFetch(() => new Response(new Uint8Array([0]), { status: 200 }))
    await synthesize(fetchFn, 'hello', 'af_bella', 'smile')
    await synthesize(fetchFn, 'hello', undefined, 'concerned')
    expect(calls.map(call => JSON.parse(call.init?.body as string) as unknown)).toEqual([
      { text: 'hello', voice: 'af_bella', mood: 'smile' }, { text: 'hello', mood: 'concerned' },
    ])
  })

  it('throws the server error text while the model is still loading', async () => {
    const { fetchFn } = stubFetch(() => new Response(
      JSON.stringify({ error: 'kokoro model loading' }),
      { status: 503, statusText: 'Service Unavailable' },
    ))
    await expect(synthesize(fetchFn, 'hello')).rejects.toThrow('kokoro model loading')
  })
})
