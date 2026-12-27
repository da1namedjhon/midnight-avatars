// The WAV player's own decisions: the gain every chunk sounds through, the
// volume that moves it live, and the run edges the music duck rides on —
// exactly one `onIdle` per `onPlaybackStart`, whether the queue drained or a
// cancel cut it; and a chunk whose follower asks for a moment before its sound.
// It takes no page: Web Audio and the two `window` timer members
// arrive as stubs, so nothing here plays a sound.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PieceClock } from '../../page/voice-clock.ts'
import { createWavPlayer } from '../../page/voice-player.ts'

/** Let every queued microtask and timer-zero continuation run. */
function flush(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0) })
}

/** Any node the player connects something to; `outputs` is what it was wired into. */
class FakeNode {
  readonly outputs: unknown[] = []
  connect(target: unknown): void {
    this.outputs.push(target)
  }
}

class FakeGain extends FakeNode {
  readonly gain = { value: -1 }
}

class FakeAnalyser extends FakeNode {
  fftSize = 0
  getFloatTimeDomainData(samples: Float32Array): void {
    samples.fill(0)
  }
}

/** A source that, like Chrome's, reports `ended` when it is stopped. */
class FakeSource extends FakeNode {
  buffer: unknown = null
  onended: (() => void) | null = null
  started = 0
  stops = 0
  /** The time on the context's clock it was told to begin at. */
  startsAt: number | undefined
  start(when?: number): void {
    this.started += 1
    this.startsAt = when
  }

  stop(): void {
    this.stops += 1
    this.onended?.()
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = []
  readonly destination = new FakeNode()
  readonly gains: FakeGain[] = []
  readonly analysers: FakeAnalyser[] = []
  readonly sources: FakeSource[] = []
  currentTime = 0
  resumes = 0
  closes = 0

  constructor() {
    FakeAudioContext.instances.push(this)
  }

  decodeAudioData(_wav: ArrayBuffer): Promise<unknown> {
    return Promise.resolve({ duration: 1 })
  }

  resume(): Promise<void> {
    this.resumes += 1
    return Promise.resolve()
  }

  close(): Promise<void> {
    this.closes += 1
    return Promise.resolve()
  }

  createGain(): FakeGain {
    const node = new FakeGain()
    this.gains.push(node)
    return node
  }

  createAnalyser(): FakeAnalyser {
    const node = new FakeAnalyser()
    this.analysers.push(node)
    return node
  }

  createBufferSource(): FakeSource {
    const node = new FakeSource()
    this.sources.push(node)
    return node
  }
}

/** The context the player built; every test drives exactly one. */
function audio(): FakeAudioContext {
  const context = FakeAudioContext.instances[0]
  if (context === undefined) throw new Error('no AudioContext was built')
  return context
}

/** One WAV's worth of bytes; the decoder stub never looks at them. */
function wav(): Promise<ArrayBuffer> {
  return Promise.resolve(new ArrayBuffer(8))
}

let intervals: Map<number, () => void>
let nextInterval: number

beforeEach(() => {
  FakeAudioContext.instances.length = 0
  intervals = new Map<number, () => void>()
  nextInterval = 0
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('window', {
    setInterval: (run: () => void): number => {
      nextInterval += 1
      intervals.set(nextInterval, run)
      return nextInterval
    },
    clearInterval: (handle: number): void => { intervals.delete(handle) },
    setTimeout: (run: () => void, ms: number): number => setTimeout(run, ms) as unknown as number,
    clearTimeout: (handle: number): void => { clearTimeout(handle) },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('an output that has gone away', () => {
  it('gives up on the chunk after its length and a grace, and plays the next on a new output', async () => {
    vi.useFakeTimers()
    try {
      const player = createWavPlayer()
      const onEnd = vi.fn()
      player.enqueue(wav(), 'lost', { onStart: () => undefined, onEnd })
      player.enqueue(wav(), 'next')
      await vi.advanceTimersByTimeAsync(3_900)
      expect(onEnd).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(onEnd).toHaveBeenCalledTimes(1)
      expect(FakeAudioContext.instances).toHaveLength(2)
      expect(audio().closes).toBe(1)
      expect(FakeAudioContext.instances[1]?.sources[0]?.started).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a chunk that ends in time alone', async () => {
    vi.useFakeTimers()
    try {
      const player = createWavPlayer()
      player.enqueue(wav())
      await vi.advanceTimersByTimeAsync(1_000)
      audio().sources[0]?.onended?.()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(audio().closes).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a chunk whose follower asks for a lead', () => {
  /** A player with one such chunk scheduled, on an output that has been running for a while. */
  async function scheduled(onStart: () => void = () => undefined, options: Parameters<typeof createWavPlayer>[0] = {}) {
    const player = createWavPlayer(options)
    void player.unlock()
    audio().currentTime = 7
    const edges: string[] = []
    player.enqueue(wav(), 'one', {
      lead: (context) => {
        edges.push(`lead at ${context.currentTime}`)
        return 0.1
      },
      onStart: (context, startsAt) => {
        edges.push(`start ${startsAt.toFixed(1)}, sources started ${audio().sources.length}`)
        expect(context).toBe(audio())
        onStart()
      },
      onEnd: () => { edges.push('end') },
    })
    // Not `flush`: the clock may be the test's own here.
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    return { player, edges, source: audio().sources[0] }
  }

  it('begins that much later, and says when that is once it is scheduled', async () => {
    const { edges, source } = await scheduled()
    expect(source?.startsAt).toBeCloseTo(7.1, 6)
    expect(edges).toEqual(['lead at 7', 'start 7.1, sources started 1'])
  })

  it('begins at once without one', async () => {
    const player = createWavPlayer()
    void player.unlock()
    audio().currentTime = 7
    const starts: number[] = []
    player.enqueue(wav(), 'one', { onStart: (_context, startsAt) => { starts.push(startsAt) }, onEnd: () => undefined })
    player.enqueue(wav(), 'two', { lead: () => 0, onStart: (_context, startsAt) => { starts.push(startsAt) }, onEnd: () => undefined })
    await flush()
    audio().sources[0]?.onended?.()
    await flush()
    expect(audio().sources.map(source => source.startsAt)).toEqual([7, 7])
    expect(starts).toEqual([7, 7])
  })

  it('is never heard once it was cancelled before its time', async () => {
    const runs: string[] = []
    const { player, edges, source } = await scheduled(undefined, {
      onPlaybackStart: () => { runs.push('start') }, onIdle: () => { runs.push('idle') },
    })
    audio().currentTime = 7.05
    player.cancel()
    await flush()
    expect(source?.stops).toBe(1)
    expect(audio().sources).toHaveLength(1)
    expect(edges.at(-1)).toMatch(/^start/)
    expect(runs).toEqual(['start', 'idle'])
    await expect(player.idle()).resolves.toBeUndefined()
  })

  it('is never heard when its follower cancels as it is told of it', async () => {
    let silence: () => void = () => undefined
    const { player, source } = await scheduled(() => { silence() })
    expect(source?.stops).toBe(0)
    silence = () => { player.cancel() }
    player.enqueue(wav(), 'two', { lead: () => 0.1, onStart: () => { silence() }, onEnd: () => undefined })
    source?.onended?.()
    await flush()
    expect(audio().sources[1]).toMatchObject({ started: 1, stops: 1 })
  })

  it('has the lead on top of its length before the output is given up on', async () => {
    vi.useFakeTimers()
    try {
      const { edges } = await scheduled()
      await vi.advanceTimersByTimeAsync(4_050)
      expect(edges).not.toContain('end')
      await vi.advanceTimersByTimeAsync(100)
      expect(edges).toContain('end')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the playback gain', () => {
  it('sits between the source and the destination', async () => {
    const player = createWavPlayer()
    player.enqueue(wav())
    await flush()
    const context = audio()
    const gain = context.gains[0]
    expect(context.gains).toHaveLength(1)
    expect(context.sources[0]?.outputs).toEqual([gain])
    expect(gain?.outputs).toEqual([context.destination])
  })

  it('sits between the source and the meter when somebody wants the level', async () => {
    const player = createWavPlayer({ onLevel: () => undefined })
    player.enqueue(wav())
    await flush()
    const context = audio()
    const analyser = context.analysers[0]
    expect(context.sources[0]?.outputs).toEqual([context.gains[0]])
    expect(context.gains[0]?.outputs).toEqual([analyser])
    expect(analyser?.outputs).toEqual([context.destination])
  })

  it('opens at full volume, and at the volume it was built with', async () => {
    createWavPlayer().enqueue(wav())
    await flush()
    expect(audio().gains[0]?.gain.value).toBe(1)

    FakeAudioContext.instances.length = 0
    createWavPlayer({ volume: 0.4 }).enqueue(wav())
    await flush()
    expect(audio().gains[0]?.gain.value).toBe(0.4)
  })

  it('is built once and stays connected across chunks', async () => {
    const player = createWavPlayer()
    player.enqueue(wav())
    await flush()
    audio().sources[0]?.onended?.()
    player.enqueue(wav())
    await flush()
    const context = audio()
    expect(context.sources).toHaveLength(2)
    expect(context.gains).toHaveLength(1)
    expect(context.gains[0]?.outputs).toEqual([context.destination])
  })

  it('takes a volume set before anything has played', async () => {
    const player = createWavPlayer()
    player.setVolume(0.25)
    player.enqueue(wav())
    await flush()
    expect(audio().gains[0]?.gain.value).toBe(0.25)
  })

  it('moves the gain live, on the chunk already sounding', async () => {
    const player = createWavPlayer({ volume: 0.8 })
    player.enqueue(wav())
    await flush()
    player.setVolume(0.3)
    expect(audio().gains[0]?.gain.value).toBe(0.3)
  })

  it('clamps anything outside 0..1, and reads a non-number as silence', async () => {
    const player = createWavPlayer()
    player.enqueue(wav())
    await flush()
    const gain = audio().gains[0]
    player.setVolume(4)
    expect(gain?.gain.value).toBe(1)
    player.setVolume(-2)
    expect(gain?.gain.value).toBe(0)
    player.setVolume(Number.NaN)
    expect(gain?.gain.value).toBe(0)
  })

  it('clamps the volume it was built with too', async () => {
    createWavPlayer({ volume: 9 }).enqueue(wav())
    await flush()
    expect(audio().gains[0]?.gain.value).toBe(1)
  })
})

describe('the playback run edges', () => {
  let edges: string[]

  /**
   * A player reporting its run edges into {@link edges}.
   * @returns the player.
   */
  const watched = (): ReturnType<typeof createWavPlayer> => createWavPlayer({
    onPlaybackStart: () => edges.push('start'),
    onIdle: () => edges.push('idle'),
  })

  beforeEach(() => { edges = [] })

  it('reports one start and one idle for a run of several chunks', async () => {
    const player = watched()
    player.enqueue(wav())
    player.enqueue(wav())
    await flush()
    expect(edges).toEqual(['start'])
    audio().sources[0]?.onended?.()
    await flush()
    expect(edges).toEqual(['start'])
    audio().sources[1]?.onended?.()
    await flush()
    expect(edges).toEqual(['start', 'idle'])
  })

  it('reports the idle when a cancel cuts the run short', async () => {
    const player = watched()
    player.enqueue(wav())
    await flush()
    expect(edges).toEqual(['start'])
    player.cancel()
    expect(edges).toEqual(['start', 'idle'])
    await flush()
    expect(edges).toEqual(['start', 'idle'])
  })

  it('reports nothing for a cancel before the first chunk ever sounded', () => {
    const player = watched()
    player.enqueue(wav())
    player.cancel()
    expect(edges).toEqual([])
  })

  it('reports nothing at all for a player nothing was ever queued into', () => {
    watched().cancel()
    expect(edges).toEqual([])
  })

  it('starts a fresh pair for the next run', async () => {
    const player = watched()
    player.enqueue(wav())
    await flush()
    audio().sources[0]?.onended?.()
    await flush()
    expect(edges).toEqual(['start', 'idle'])
    player.enqueue(wav())
    await flush()
    audio().sources[1]?.onended?.()
    await flush()
    expect(edges).toEqual(['start', 'idle', 'start', 'idle'])
  })

  it('reports no start for a chunk the decoder refused, and no idle either', async () => {
    const player = watched()
    player.enqueue(Promise.reject(new Error('bad bytes')))
    await flush()
    await flush()
    expect(edges).toEqual([])
  })

  it('leaves a player built without the edges working exactly as before', async () => {
    const player = createWavPlayer()
    player.enqueue(wav())
    await flush()
    audio().sources[0]?.onended?.()
    await expect(player.idle()).resolves.toBeUndefined()
  })
})

describe('one chunk’s own edges', () => {
  /** A cue that writes both edges down. */
  function cue(log: string[], name: string): { onStart: () => void; onEnd: () => void } {
    return { onStart: () => { log.push(`${name} starts`) }, onEnd: () => { log.push(`${name} ends`) } }
  }

  it('reports each chunk as it sounds and as it finishes', async () => {
    const log: string[] = []
    const player = createWavPlayer()
    player.enqueue(wav(), 'one', cue(log, 'one'))
    player.enqueue(wav(), 'two', cue(log, 'two'))
    await flush()
    expect(log).toEqual(['one starts'])
    audio().sources[0]?.onended?.()
    await flush()
    expect(log).toEqual(['one starts', 'one ends', 'two starts'])
  })

  it('ends a chunk that could not be fetched without ever starting it', async () => {
    const log: string[] = []
    const player = createWavPlayer()
    player.enqueue(Promise.reject(new Error('503')), 'one', cue(log, 'one'))
    player.enqueue(wav(), 'two', cue(log, 'two'))
    await flush()
    expect(log).toEqual(['one ends', 'two starts'])
  })

  it('says nothing about chunks a cancel cut or dropped', async () => {
    const log: string[] = []
    const player = createWavPlayer()
    player.enqueue(wav(), 'one', cue(log, 'one'))
    player.enqueue(wav(), 'two', cue(log, 'two'))
    await flush()
    player.cancel()
    await flush()
    expect(log).toEqual(['one starts'])
  })
})

describe('the audio output', () => {
  it('opens on unlock, and the first chunk plays through that same one', async () => {
    const player = createWavPlayer()
    void player.unlock()
    expect(audio().resumes).toBe(1)
    player.enqueue(wav())
    await flush()
    expect(FakeAudioContext.instances).toHaveLength(1)
    expect(audio().sources).toHaveLength(1)
  })

  it('is asked for again by every unlock, and each says when it is open', async () => {
    const player = createWavPlayer()
    const opened: string[] = []
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const resume = vi.spyOn(FakeAudioContext.prototype, 'resume').mockReturnValue(promise)
    void player.unlock().then(() => { opened.push('first') })
    await flush()
    expect(opened).toEqual([])
    resume.mockResolvedValue(undefined)
    void player.unlock().then(() => { opened.push('second') })
    await flush()
    expect([opened, FakeAudioContext.instances.length]).toEqual([['second'], 1])
    resolve(undefined)
    await flush()
    expect(opened).toEqual(['second', 'first'])
    resume.mockRestore()
  })

  it('is given back on release and opened afresh by the next chunk', async () => {
    const player = createWavPlayer({ volume: 0.4 })
    player.enqueue(wav())
    await flush()
    player.release()
    expect(audio().closes).toBe(1)
    player.enqueue(wav())
    await flush()
    expect(FakeAudioContext.instances).toHaveLength(2)
    expect(FakeAudioContext.instances[1]?.gains[0]?.gain.value).toBe(0.4)
  })

  it('plays again after a release mid-chunk whose source never reports `ended`', async () => {
    const player = createWavPlayer()
    player.enqueue(wav())
    await flush()
    const cut = audio().sources[0]
    if (cut === undefined) throw new Error('nothing was sounding')
    // Chrome drops the event when the context closes right after the stop.
    cut.stop = (): void => undefined
    player.release()
    await player.idle()
    player.enqueue(wav())
    await flush()
    expect(FakeAudioContext.instances[1]?.sources[0]?.started).toBe(1)
  })
})

describe('what is measured of each chunk', () => {
  let now: number
  let pieces: PieceClock[]

  beforeEach(() => {
    now = 1_000
    pieces = []
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    // The timers of the measurement are not run here; `voice-clock.client.spec.ts` does that.
    vi.spyOn(FakeAudioContext.prototype, 'decodeAudioData').mockImplementation(() => Promise.resolve({
      duration: 1, length: 44_100, sampleRate: 44_100, copyFromChannel: () => undefined,
    }))
  })

  afterEach(() => { vi.restoreAllMocks() })

  const measured = (options: Parameters<typeof createWavPlayer>[0] = {}): ReturnType<typeof createWavPlayer> =>
    createWavPlayer({ onPiece: (piece) => { pieces.push(piece) }, ...options })

  it('is told as each ends, before the next begins', async () => {
    const order: string[] = []
    const player = measured({
      onPiece: (piece) => {
        order.push('measured')
        pieces.push(piece)
      },
    })
    player.enqueue(wav(), 'one', { onStart: () => { order.push('one') }, onEnd: () => undefined })
    player.enqueue(wav(), 'three', { onStart: () => { order.push('three') }, onEnd: () => undefined })
    await flush()
    now += 990
    audio().sources[0]?.onended?.()
    await flush()
    now += 1_010
    audio().sources[1]?.onended?.()
    await flush()
    expect(order).toEqual(['one', 'measured', 'three', 'measured'])
    expect(pieces).toMatchObject([{ made: 1_000, took: 990, letters: 3 }, { made: 1_000, took: 1_010, letters: 5, quiet: 0 }])
    expect(pieces[0]).not.toHaveProperty('quiet')
  })

  it('is told once of a chunk that was cut, and not of one cut at once', async () => {
    const player = measured()
    player.enqueue(wav(), 'one')
    await flush()
    now += 700
    player.cancel()
    player.release()
    await flush()
    expect(pieces).toHaveLength(1)
    expect(pieces[0]).not.toHaveProperty('took')
    player.enqueue(wav(), 'two')
    await flush()
    now += 100
    player.cancel()
    await flush()
    expect(pieces).toHaveLength(1)
  })

  it('stands in nobody’s way when it fails', async () => {
    const player = measured({ onPiece: () => { throw new Error('no record') } })
    const onEnd = vi.fn()
    player.enqueue(wav(), 'one', { onStart: () => undefined, onEnd })
    await flush()
    now += 1_000
    audio().sources[0]?.onended?.()
    await expect(player.idle()).resolves.toBeUndefined()
    expect(onEnd).toHaveBeenCalledTimes(1)
  })
})
