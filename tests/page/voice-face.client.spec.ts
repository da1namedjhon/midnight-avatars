// @vitest-environment jsdom
// The talking face against a server the test plays: that speech begins together with a
// face that is asleep or loading, but never waits for one that is hidden, unseen or gone,
// nor too long for any, and only briefly for a slow one; that a face
// which becomes ready later, after a switch too, still speaks every sentence that has
// not been played, and only with its own pictures; that the mouth opens a moment
// before the sound where speech begins, and nowhere else; that hiding ends it at once
// and only Show brings it back; that the mouth never outlives the sound, whichever
// way the sound or its audio context ends; that a sentence is drawn from where the clip
// will be when it begins, whatever recorded sounds are heard before it, and whatever
// becomes of those; which mood a face with moods wears, in
// speech and around it, and what the service is told of that; and that every stream is
// asked for HD pictures while they are wanted, with nothing depending on the answer; and
// that the voice of the chosen face is known to the first sentence and follows every
// change, hidden or not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceHost, FaceHostState, FaceInfo, FaceMood, FaceStatus, FaceStreamEvents } from '../../page/voice-face-host.ts'
import { createFaceHost, faceFile, parseFaceStatus } from '../../page/voice-face-host.ts'
import { createFace, LINGER_MS, LOAD_CAP_MS, MOST_CAP_MS, SLOW_CAP_MS, START_CAP_MS, THINK_MS, VOICE_CAP_MS } from '../../page/voice-face.ts'
import type { Face, FaceDrawing, FacePiece, FaceStart, PieceMood } from '../../page/voice-face.ts'
import { wavSeconds } from '../../page/voice-face-loudness.ts'
import { encodeWav } from '../../page/voice-local.ts'
import { createWavPlayer } from '../../page/voice-player.ts'

const FACE: FaceInfo = { id: 'aaaaaaaaaaaa', kind: 'image', width: 768, height: 768, frames: 1, head: undefined, lids: undefined, moods: [], version: 0, hd: false, hdLids: undefined, voice: '', effect: '', persona: '', named: null }
const OTHER: FaceInfo = { ...FACE, id: 'bbbbbbbbbbbb' }

/** A drawing of a face that has no moods, or has none of their clips yet. */
const PLAIN: FaceDrawing = { wake: () => undefined, clipAt: () => undefined, moods: () => [], wears: () => 'neutral' }

class Picture {
  closed = false
  close(): void { this.closed = true }
}

class Clock {
  currentTime = 0
  state = 'running'
  outputLatency = 0
}

/** Half a second of sound, unless told otherwise. */
const wav = (seconds = 0.5): ArrayBuffer => encodeWav(new Float32Array(Math.round(seconds * 16_000)), 16_000)

interface Rig {
  readonly face: Face<Picture>
  /** What the server was asked, in order. */
  readonly asked: string[]
  /** The sentences it was sent, in order: the number of each, and how long its sound is. */
  readonly sent: { readonly job: number; readonly seconds: number }[]
  /** The timing records, oldest first. */
  readonly lines: string[]
  /** The open streams, oldest first; a closed one is taken out. */
  readonly streams: FaceStreamEvents[]
  readonly host: FaceHost
  status: FaceStatus
  visible: boolean
  sound: boolean
  decode: () => Promise<Picture>
  /** What the server was told of how far a piece is heard. */
  readonly told: string[]
  /** What becomes of a wish for HD, and of taking it back. */
  sharpened: (on: boolean) => Promise<void>
  /** Report a state on the open stream. */
  say(state: Partial<FaceHostState>): void
  frames(job: number, from: number, to: number): Promise<void>
}

const flush = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }
const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }

function rig(shown = true): Rig {
  const asked: string[] = []
  const sent: { job: number; seconds: number }[] = []
  const lines: string[] = []
  const streams: FaceStreamEvents[] = []
  const answer = (patch: Partial<FaceStatus>): Promise<FaceStatus> => {
    self.status = { ...self.status, ...patch }
    return Promise.resolve(self.status)
  }
  const host: FaceHost = {
    status: () => { asked.push('status'); return Promise.resolve(self.status) },
    show: (next) => { asked.push(`show ${String(next)}`); return answer({ shown: next }) },
    select: selected => answer({ selected }),
    look: () => answer({}),
    memory: () => Promise.resolve({ text: '', version: '' }),
    keepMemory: () => Promise.resolve(),
    clearMemory: () => Promise.resolve(),
    remove: () => answer({}),
    upload: () => answer({}),
    removeMood: () => answer({}),
    stream(events) {
      asked.push('stream')
      streams.push(events)
      return () => { streams.splice(streams.indexOf(events), 1) }
    },
    speak: (job, sound, base, expression) => {
      asked.push(`speak ${job}${base === undefined ? '' : ` from ${base}`}${expression === undefined ? '' : `, ${expression.from} to ${expression.mood}`}`)
      sent.push({ job, seconds: wavSeconds(sound) })
      return Promise.resolve(true)
    },
    speakSmall: () => Promise.reject(new Error('not outside of Light mode')),
    heard: () => Promise.reject(new Error('not outside of Light mode')),
    piece: () => Promise.reject(new Error('not outside of Light mode')),
    sounds: (job, at) => { self.told.push(at === null ? `${job} is over` : `${job} at ${at.toFixed(2)}`); return Promise.resolve() },
    cancel: () => { asked.push('cancel'); return Promise.resolve() },
    wake: () => { asked.push('wake'); return Promise.resolve() },
    hd: (on) => { asked.push(`hd ${String(on)}`); return self.sharpened(on) },
  }
  const self: Rig = {
    asked, sent, lines, streams, host, told: [],
    status: { shown, remembers: false, state: 'off', message: '', selected: FACE.id, faces: [FACE], preparing: null, problem: '' },
    sharpened: () => Promise.resolve(),
    visible: true, sound: true,
    decode: () => Promise.resolve(new Picture()),
    face: createFace<Picture>({
      host,
      decode: () => self.decode(),
      now: () => Date.now(),
      setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
      clearTimer: (id) => { clearTimeout(id) },
      visible: () => self.visible,
      hasSound: () => self.sound,
      log: (line) => { lines.push(line) },
    }),
    say: (state) => { streams.at(-1)?.onState({ shown: true, state: 'ready', message: '', face: FACE, ...state }) },
    frames: async (job, from, to) => {
      for (let n = from; n < to; n += 1) streams.at(-1)?.onFrame(job, n, n, new Uint8Array([n]))
      await flush()
    },
  }
  return self
}

/** A rig with a session running, and the face up and drawn where it can be seen. */
async function ready(): Promise<Rig & { close: () => void; leave: () => void }> {
  const self = rig()
  const close = self.face.open()
  await flush()
  self.say({ state: 'ready' })
  self.face.attach(PLAIN)
  const leave = self.face.stand()
  self.asked.length = 0
  return Object.assign(self, { close, leave })
}

/** How a sentence is meant that stands behind another one. */
const BEHIND: PieceMood = { mood: 'neutral', before: () => 'neutral' }

interface Playing {
  readonly heard: () => boolean
  /** Put it on the speaker; returns how much later than now its sound begins, in seconds. */
  readonly start: (clock: Clock) => number
  readonly end: () => void
  readonly edges: string[]
}

/** Follow the sound of a piece the way the player does. */
function play(piece: FacePiece): Playing {
  let heard = false
  void piece.wav.then(() => { heard = true }, () => undefined)
  const edges: string[] = []
  const cue = piece.cue({ onStart: () => { edges.push('start') }, onEnd: () => { edges.push('end') } })
  return {
    heard: () => heard,
    start: (clock) => {
      const lead = cue.lead?.(clock) ?? 0
      cue.onStart(clock, clock.currentTime + lead)
      return lead
    },
    end: () => { cue.onEnd() },
    edges,
  }
}

/** Let the page's clock and the sound's go on together. */
async function go(clock: Clock, ms: number): Promise<void> {
  clock.currentTime += ms / 1_000
  await pass(ms)
}

beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }) })
afterEach(() => { vi.useRealTimers() })

describe('a piece of speech', () => {
  it('begins with its first picture, and the mouth is closed when it ends', async () => {
    const self = await ready()
    const clock = new Clock()
    const heard = play(self.face.follow(Promise.resolve(wav())))
    await pass(200)
    expect(self.asked).toEqual(['speak 1'])
    expect(heard.heard()).toBe(false)
    await self.frames(1, 0, 8)
    expect(heard.heard()).toBe(true)
    heard.start(clock)
    clock.currentTime = 0.19
    expect(self.face.due()).toMatchObject({ job: 1, n: 2 })
    heard.end()
    expect(self.face.due()).toBeNull()
    expect(self.face.busy()).toBe(false)
    expect(heard.edges).toEqual(['start', 'end'])
  })

  it('waits no longer than the cap, and the next ones for as long as the pictures took, until the face keeps pace again', async () => {
    const self = await ready()
    const first = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS - 1)
    expect(first.heard()).toBe(false)
    await pass(1)
    expect(first.heard()).toBe(true)
    first.end()

    // Again too slow, and nobody knows how slow: it waits only briefly.
    const second = play(self.face.follow(Promise.resolve(wav())))
    await pass(SLOW_CAP_MS - 1)
    expect(second.heard()).toBe(false)
    await pass(1)
    expect(second.heard()).toBe(true)
    await pass(START_CAP_MS)
    await self.frames(2, 0, 4)
    second.end()

    // They took 1,050 ms, so the next one waits for longer than ever, and has its mouth from the start when they do so again.
    const third = play(self.face.follow(Promise.resolve(wav())))
    await pass(SLOW_CAP_MS + START_CAP_MS)
    expect(third.heard()).toBe(false)
    await self.frames(3, 0, 4)
    expect(third.heard()).toBe(true)
    third.end()

    // Never for longer than this, though.
    const fourth = play(self.face.follow(Promise.resolve(wav())))
    await pass(MOST_CAP_MS - 1)
    expect(fourth.heard()).toBe(false)
    await pass(1)
    expect(fourth.heard()).toBe(true)
    fourth.end()

    // These were quick enough for the first cap, which is that of the next one again.
    const fifth = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS - 50)
    await self.frames(5, 0, 4)
    fifth.end()
    const sixth = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS - 1)
    expect(sixth.heard()).toBe(false)
    await pass(1)
    expect(sixth.heard()).toBe(true)
  })

  it('begins with its first picture after a slow one, too, when that comes sooner', async () => {
    const self = await ready()
    const first = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS)
    first.end()
    const second = play(self.face.follow(Promise.resolve(wav())))
    await pass(120)
    expect(second.heard()).toBe(false)
    await self.frames(2, 0, 1)
    expect(second.heard()).toBe(true)
  })

  it.each([
    ['hidden', (self: Rig) => { void self.face.show(false) }],
    ['broken, or without the memory it needs', (self: Rig) => { self.say({ state: 'failed', message: 'It stopped.' }) }],
    ['gone', (self: Rig) => { self.streams.at(-1)?.onEnd(false) }],
    ['on another page', (self: Rig) => { self.streams.at(-1)?.onEnd(true) }],
    ['not chosen', (self: Rig) => { self.say({ state: 'off', face: null }) }],
    ['not coming, because something else has its place', (self: Rig) => { self.say({ state: 'off' }) }],
    ['not needed, because the browser speaks', (self: Rig) => { self.sound = false }],
    ['loading on a page nobody sees', (self: Rig) => { self.say({ state: 'loading' }); self.visible = false }],
    ['asleep on a page that is not on show', (self: Rig & { leave: () => void }) => { self.say({ state: 'asleep' }); self.leave() }],
    ['loading without a session', (self: Rig & { close: () => void }) => { self.say({ state: 'loading' }); self.close() }],
  ])('goes its own way at once while the face is %s', async (_name, set) => {
    const self = await ready()
    set(self)
    const sound = wav()
    const piece = self.face.follow(Promise.resolve(sound))
    const heard = play(piece)
    // No time passes.
    await flush()
    expect(heard.heard()).toBe(true)
    expect(await piece.wav).toBe(sound)
    expect(self.sent).toEqual([])
    expect(heard.start(new Clock())).toBe(0)
    expect(self.face.due()).toBeNull()
    expect(self.lines).toEqual([])
  })

  it('is let go when its sound cannot be made, and says so as before', async () => {
    const self = await ready()
    const piece = self.face.follow(Promise.reject(new Error('no voice')))
    await expect(piece.wav).rejects.toThrow('no voice')
    expect(self.face.busy()).toBe(false)
  })

  it('is let go when the server does not take it', async () => {
    const self = await ready()
    self.host.speak = () => Promise.reject(new Error('gone'))
    const heard = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    expect(heard.heard()).toBe(true)
    expect(self.face.busy()).toBe(false)
  })

  it('hands on a sound the player can still take apart', async () => {
    const self = await ready()
    let sent: ArrayBuffer | undefined
    self.host.speak = (_job, bytes) => { sent = bytes; return Promise.resolve(true) }
    const sound = wav()
    const piece = self.face.follow(Promise.resolve(sound))
    await pass(START_CAP_MS)
    expect(await piece.wav).toBe(sound)
    expect(sent).not.toBe(sound)
    expect(sent?.byteLength).toBe(sound.byteLength)
  })

})

describe('speech that begins while the face is not up', () => {
  const LOADING = [['loading', [] as string[]], ['asleep', ['wake']]] as const

  it.each(LOADING)('is held while the face is %s, and begins together with the mouth', async (state, asked) => {
    const self = await ready()
    self.say({ state })
    const starts: FaceStart[] = []
    const piece = play(self.face.follow(Promise.resolve(wav()), { mood: 'neutral', before: () => undefined, onBegun: (start) => { starts.push(start) } }))
    await flush()
    expect(self.asked).toEqual(asked)
    expect([piece.heard(), self.face.view().holding]).toEqual([false, true])
    self.say({ state: 'loading' })
    await pass(12_000)
    expect(piece.heard()).toBe(false)

    self.say({ state: 'ready' })
    await pass(1_500)
    // Up, but it has not drawn anything yet.
    expect(self.asked).toEqual([...asked, 'speak 1'])
    expect(piece.heard()).toBe(false)
    await self.frames(1, 0, 13)
    expect([piece.heard(), self.face.view().holding]).toEqual([true, false])
    const clock = new Clock()
    expect(piece.start(clock)).toBeCloseTo(0.1, 6)
    await go(clock, 1)
    expect(self.face.due()).toMatchObject({ job: 1, n: 0 })
    await go(clock, 199)
    expect(self.face.due()).toMatchObject({ job: 1, n: 2 })
    expect(self.lines).toEqual([
      `voice face 1: first picture 1500 ms after sending, sound held 13500 ms for a face that was ${state} (cap 30000 ms, not hit), `
      + 'begun with the picture, lead 100 ms, output latency 0 ms, mouth 99 ms before the sound',
    ])
    expect(starts).toEqual([{ held: 13_500, why: state === 'loading' ? 2 : 3, picture: 1, mouth: expect.closeTo(-99, 6) as number }])
  })

  it('is let go of after half a minute, and nothing more is held until something is heard of the face', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const starts: FaceStart[] = []
    const first = play(self.face.follow(Promise.resolve(wav()), { mood: 'neutral', before: () => undefined, onBegun: (start) => { starts.push(start) } }))
    await pass(LOAD_CAP_MS - 1)
    expect(first.heard()).toBe(false)
    await pass(1)
    expect([first.heard(), self.face.view()]).toMatchObject([true, { state: 'loading', holding: false }])
    const clock = new Clock()
    expect(first.start(clock)).toBe(0)
    expect(self.lines).toEqual([
      'voice face not sent: no first picture, sound held 30000 ms for a face that was loading (cap 30000 ms, hit), '
      + 'begun without a picture, lead 0 ms, output latency 0 ms, mouth never moved',
    ])
    expect(starts).toEqual([{ held: 30_000, why: 2, picture: 0 }])
    first.end()
    await pass(5_000)
    const second = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    expect(second.heard()).toBe(true)
    second.end()

    self.say({ state: 'asleep' })
    self.say({ state: 'loading' })
    const third = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    expect(third.heard()).toBe(false)
  })

  it('is let go of after half a minute, too, when the face is up but draws nothing', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await pass(20_000)
    self.say({ state: 'ready' })
    await pass(LOAD_CAP_MS - 20_001)
    expect(piece.heard()).toBe(false)
    await pass(1)
    expect(piece.heard()).toBe(true)
  })

  it.each([
    ['is hidden', (self: Rig) => { void self.face.show(false) }],
    ['is hidden on another page', (self: Rig) => { self.say({ shown: false, state: 'off' }) }],
    ['fails, or has not enough memory', (self: Rig) => { self.say({ state: 'failed', message: 'There is not enough free memory.' }) }],
    ['is taken by another page', (self: Rig) => { self.streams.at(-1)?.onEnd(true) }],
    ['cannot be reached any more', (self: Rig) => { self.streams.at(-1)?.onEnd(false) }],
    ['is deleted', (self: Rig) => { self.say({ state: 'off', face: null }) }],
    ['gives its place to something else', (self: Rig) => { self.say({ state: 'off' }) }],
    ['is not needed any more, because the browser speaks', (self: Rig) => { self.sound = false; self.face.refresh() }],
    ['is on a page nobody sees any more', (self: Rig) => { self.visible = false; self.face.refresh() }],
    ['is on a page that was put away', (self: Rig & { leave: () => void }) => { self.leave() }],
    ['has no session any more', (self: Rig & { close: () => void }) => { self.close() }],
  ])('goes its own way at once when the face %s meanwhile', async (_name, turn) => {
    for (const up of [false, true]) {
      const self = await ready()
      self.say({ state: 'loading' })
      const [piece, other] = [play(self.face.follow(Promise.resolve(wav()))), play(self.face.follow(Promise.resolve(wav())))]
      await pass(3_000)
      // Also in the moment between a face that is up and its first picture.
      if (up) self.say({ state: 'ready' })
      await flush()
      expect([piece.heard(), other.heard()]).toEqual([false, false])
      turn(self)
      await flush()
      expect([piece.heard(), other.heard(), self.face.view().holding]).toEqual([true, true, false])
      expect(piece.start(new Clock())).toBe(0)
    }
  })

  it('goes on waiting for a face that goes away again before it has drawn anything', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await pass(8_000)
    self.say({ state: 'ready' })
    await pass(100)
    self.say({ state: 'loading' })
    await pass(8_000)
    expect(piece.heard()).toBe(false)
    self.say({ state: 'ready' })
    await flush()
    await self.frames(1, 0, 4)
    expect(piece.heard()).toBe(false)
    await self.frames(2, 0, 4)
    expect(piece.heard()).toBe(true)
  })

  it('waits as well when a face that was up goes away just as it was asked to draw', async () => {
    const self = await ready()
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await pass(100)
    self.say({ state: 'loading' })
    await pass(5_000)
    expect([piece.heard(), self.face.view().holding]).toEqual([false, true])
    self.say({ state: 'ready' })
    await flush()
    await self.frames(2, 0, 4)
    expect(piece.heard()).toBe(true)
  })

  it.each([
    ['given up', (_self: Rig, piece: FacePiece) => { piece.drop() }],
    ['cancelled', (self: Rig) => { self.face.cancel() }],
  ])('is let go of at once when it is %s, and is never drawn', async (_name, end) => {
    const self = await ready()
    self.say({ state: 'asleep' })
    const piece = self.face.follow(Promise.resolve(wav()))
    const heard = play(piece)
    await pass(2_000)
    expect(heard.heard()).toBe(false)
    end(self, piece)
    await flush()
    // Whoever waits for its sound is not kept waiting.
    expect([heard.heard(), self.face.view().holding, self.face.busy()]).toEqual([true, false, false])
    self.say({ state: 'loading' })
    self.say({ state: 'ready' })
    await pass(LOAD_CAP_MS)
    expect(self.sent).toEqual([])
  })

  it('is only the first piece of a reply: those behind it are ready before it, and all are drawn in their order', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const [first, second, third] = [0.5, 0.6, 0.7].map((seconds, at) =>
      play(self.face.follow(Promise.resolve(wav(seconds)), at === 0 ? undefined : BEHIND))) as [Playing, Playing, Playing]
    await flush()
    expect([first, second, third].map(one => one.heard())).toEqual([false, true, true])
    self.say({ state: 'ready' })
    await flush()
    expect(self.sent.map(one => one.seconds)).toEqual([0.5, 0.6, 0.7])
    await self.frames(1, 0, 4)
    expect(first.heard()).toBe(true)
  })

  it('is drawn before news that was there sooner, when it is a reply that is heard first', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const ahead: { of: FaceMood | undefined } = { of: undefined }
    const news = play(self.face.follow(Promise.resolve(wav(0.5)), { mood: 'neutral', before: () => ahead.of, place: () => 1 }))
    await pass(1_000)
    const reply = play(self.face.follow(Promise.resolve(wav(0.6)), { mood: 'neutral', before: () => undefined, place: () => 0 }))
    ahead.of = 'neutral'
    await flush()
    expect([news.heard(), reply.heard()]).toEqual([false, false])
    self.say({ state: 'ready' })
    await flush()
    expect(self.sent.map(one => one.seconds)).toEqual([0.6, 0.5])
  })

  it.each([
    ['while something sounds', undefined],
    ['when something of the same reply has been heard already', () => true],
  ])('is not what a piece is %s: that is not held', async (_name, begun) => {
    const self = await ready()
    const clock = new Clock()
    const first = play(self.face.follow(Promise.resolve(wav())))
    await self.frames(1, 0, 4)
    first.start(clock)
    if (begun !== undefined) first.end()
    // Another face was chosen in the middle of the reply.
    self.say({ state: 'loading', face: OTHER })
    const second = play(self.face.follow(Promise.resolve(wav()), { mood: 'neutral', before: () => undefined, ...begun === undefined ? {} : { begun } }))
    await flush()
    expect([second.heard(), self.face.view().holding]).toEqual([true, false])
  })

  it('leaves a face that is up its short waits', async () => {
    const self = await ready()
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS)
    expect([piece.heard(), self.face.view().holding]).toEqual([true, false])
  })
})

describe('something to say that is expected', () => {
  it('wakes a face that sleeps, once', async () => {
    const self = await ready()
    self.face.expect()
    expect(self.asked).toEqual([])
    await pass(600_000)
    self.say({ state: 'asleep' })
    // Nothing was said for that long.
    expect(self.asked).toEqual([])
    self.face.expect()
    self.face.expect()
    await pass(500)
    self.face.expect()
    expect(self.asked).toEqual(['wake'])
    self.say({ state: 'loading' })
    self.face.expect()
    expect(self.asked).toEqual(['wake'])
    // It is up before the reply is there, which waits for its first picture only.
    await pass(9_000)
    self.say({ state: 'ready' })
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await pass(200)
    await self.frames(1, 0, 4)
    expect(piece.heard()).toBe(true)
    piece.start(new Clock())
    self.face.due()
    expect(self.lines[0]).toContain('sound held 200 ms for the picture (cap 600 ms, not hit)')
  })

  it('wakes a face that falls asleep while the user is still speaking', async () => {
    const self = await ready()
    self.face.expect()
    await pass(4_000)
    self.say({ state: 'asleep' })
    expect(self.asked).toEqual(['wake'])
  })

  it('leaves a hidden face and one on another page alone', async () => {
    const self = await ready()
    await self.face.show(false)
    self.face.expect()
    expect(self.asked).toEqual(['show false'])
    const other = await ready()
    other.streams.at(-1)?.onEnd(true)
    other.face.expect()
    expect(other.asked).toEqual([])
  })

  it('holds nothing for a face that cannot be woken, and asks again the next time', async () => {
    const self = await ready()
    self.say({ state: 'asleep' })
    const wakes = self.host.wake.bind(self.host)
    self.host.wake = async () => { await wakes(); throw new Error('no such stream') }
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    expect([piece.heard(), self.face.view().holding]).toEqual([true, false])
    piece.end()
    self.host.wake = wakes
    self.face.expect()
    expect(self.asked).toEqual(['wake', 'wake'])
  })
})

describe('a face that becomes ready while there is something to say', () => {
  /** What the stream says when the user chooses another face, up to where that one is loading. */
  const change = (self: Rig, face: FaceInfo): void => {
    self.say({ state: 'off', face })
    self.say({ state: 'loading', face })
  }
  /** Follow sentences of these lengths, their sound known at once. */
  const speech = (self: Rig, ...seconds: number[]): FacePiece[] => seconds.map(one => self.face.follow(Promise.resolve(wav(one))))
  const lengths = (self: Rig): number[] => self.sent.map(one => one.seconds)
  /** The number the sentence of this length was last sent under. */
  const jobOf = (self: Rig, seconds: number): number => self.sent.findLast(one => one.seconds === seconds)?.job ?? 0

  it('speaks every sentence that was prepared while it loaded and has not been played', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const clock = new Clock()
    // Nobody sees it, so that speech does not wait for it.
    self.leave()
    const [first, second, third] = speech(self, 0.5, 0.6, 0.7).map(play) as [Playing, Playing, Playing]
    await flush()
    expect([first, second, third].map(one => one.heard())).toEqual([true, true, true])
    first.start(clock)
    expect(self.asked).toEqual([])

    self.say({ state: 'ready' })
    await flush()
    // The one that already sounds goes on as it began.
    expect(lengths(self)).toEqual([0.6, 0.7])
    expect(self.face.due()).toBeNull()
    for (const seconds of [0.6, 0.7]) await self.frames(jobOf(self, seconds), 0, 10)
    await go(clock, 500)
    first.end()
    second.start(clock)
    await go(clock, 90)
    expect(self.face.due()).toMatchObject({ job: jobOf(self, 0.6), n: 2 })
    second.end()
    third.start(clock)
    await go(clock, 50)
    expect(self.face.due()).toMatchObject({ job: jobOf(self, 0.7), n: 1 })
    third.end()
    expect(self.face.busy()).toBe(false)
  })

  it('takes over in the middle of a reply, and shows nothing that was drawn for the face before it', async () => {
    const self = await ready()
    const clock = new Clock()
    const [first, second, third] = speech(self, 0.5, 0.6, 0.7).map(play) as [Playing, Playing, Playing]
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6, 0.7])
    const before = jobOf(self, 0.6)
    await self.frames(1, 0, 13)
    await self.frames(before, 0, 5)
    first.start(clock)
    await go(clock, 50)
    expect(self.face.due()).not.toBeNull()

    change(self, OTHER)
    expect(self.face.due()).toBeNull()
    self.say({ state: 'ready', face: OTHER })
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6, 0.7, 0.6, 0.7])
    // Late pictures of the face before.
    await self.frames(1, 13, 15)
    await self.frames(before, 5, 15)
    expect(self.face.due()).toBeNull()
    await go(clock, 450)
    first.end()
    second.start(clock)
    await go(clock, 50)
    expect(self.face.due()).toBeNull()

    const after = jobOf(self, 0.6)
    expect(after).not.toBe(before)
    await self.frames(after, 0, 15)
    await self.frames(jobOf(self, 0.7), 0, 15)
    self.face.due()
    await flush()
    expect(self.face.due()).toMatchObject({ job: after, n: 1 })
    second.end()
    third.start(clock)
    expect(self.face.due()).toMatchObject({ job: jobOf(self, 0.7), n: 0 })
  })

  it('shows no picture of the face before it that was still being decoded', async () => {
    const self = await ready()
    const late: { picture: Picture; done: (picture: Picture) => void }[] = []
    self.decode = () => new Promise((resolve) => { late.push({ picture: new Picture(), done: resolve }) })
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(1, 0, 4)
    expect(late).toHaveLength(4)
    change(self, OTHER)
    self.say({ state: 'ready', face: OTHER })
    for (const { picture, done } of late) done(picture)
    await flush()
    expect(late.every(({ picture }) => picture.closed)).toBe(true)
    const clock = new Clock()
    piece.start(clock)
    await go(clock, 10)
    expect(self.face.due()).toBeNull()
  })

  it('closes the mouth as soon as the settings name another face, before the stream does', async () => {
    const self = await ready()
    const clock = new Clock()
    const [first] = speech(self, 0.5, 0.6).map(play) as [Playing, Playing]
    await flush()
    await self.frames(1, 0, 13)
    first.start(clock)
    await go(clock, 50)
    expect(self.face.due()).not.toBeNull()
    self.status = { ...self.status, selected: OTHER.id, faces: [FACE, OTHER] }
    self.face.adopt(self.status)
    expect(self.face.view().face?.id).toBe(OTHER.id)
    expect(self.face.due()).toBeNull()
    await self.frames(1, 2, 13)
    expect(self.face.due()).toBeNull()
    // Neither is anything sent to a service that still has the other one.
    speech(self, 0.7)
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6])
    change(self, OTHER)
    self.say({ state: 'ready', face: OTHER })
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6, 0.6, 0.7])
  })

  it('is sent what waits once, when two switches follow quickly on each other', async () => {
    const self = await ready()
    speech(self, 0.5, 0.6)
    await flush()
    change(self, OTHER)
    change(self, FACE)
    self.say({ state: 'ready' })
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6, 0.5, 0.6])

    // The second one while the first is only just up: what is not on its way yet is not sent to it.
    let answer: () => void = () => undefined
    const speak = self.host.speak.bind(self.host)
    self.host.speak = async (...given) => {
      const taken = await speak(...given)
      await new Promise<void>((resolve) => { answer = resolve })
      return taken
    }
    change(self, OTHER)
    self.say({ state: 'ready', face: OTHER })
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6, 0.5, 0.6, 0.5])
    change(self, FACE)
    self.say({ state: 'ready' })
    self.host.speak = speak
    answer()
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6, 0.5, 0.6, 0.5, 0.5, 0.6])
    expect(new Set(self.sent.map(one => one.job)).size).toBe(7)
    expect(self.asked.filter(line => line === 'cancel')).toEqual([])
  })

  it('speaks a sentence whose sound is made only after that like any other', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const piece = play(self.face.follow(new Promise<ArrayBuffer>((resolve) => { setTimeout(() => { resolve(wav()) }, 400) })))
    await pass(100)
    self.say({ state: 'ready' })
    await pass(299)
    expect(self.asked).toEqual([])
    await pass(1)
    expect(self.asked).toHaveLength(1)
    // It is held for its first picture, and the mouth leads.
    await pass(200)
    expect(piece.heard()).toBe(false)
    await self.frames(jobOf(self, 0.5), 0, 13)
    expect(piece.heard()).toBe(true)
    expect(piece.start(new Clock())).toBeCloseTo(0.1, 6)
    expect(self.face.due()).toMatchObject({ n: 0 })
  })

  it('is sent nothing that was cancelled or given up while it loaded', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    speech(self, 0.5)
    const unmade = self.face.follow(new Promise<ArrayBuffer>((resolve) => { setTimeout(() => { resolve(wav(0.6)) }, 300) }))
    await flush()
    self.face.cancel()
    const [, dropped] = speech(self, 0.7, 0.8, 0.9)
    const failing = self.face.follow(Promise.reject(new Error('no voice')))
    await expect(failing.wav).rejects.toThrow('no voice')
    dropped?.drop()
    self.say({ state: 'ready' })
    await pass(1_000)
    expect((await unmade.wav).byteLength).toBeGreaterThan(0)
    expect(lengths(self)).toEqual([0.7, 0.9])
    expect(self.asked).not.toContain('cancel')
  })

  it('is sent nothing that has been played, however often it is loaded', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const clock = new Clock()
    const [first, second] = speech(self, 0.5, 0.6).map(play) as [Playing, Playing]
    await flush()
    first.start(clock)
    first.end()
    // Bytes the decoder refused: over without having begun.
    second.end()
    self.say({ state: 'ready' })
    change(self, OTHER)
    self.say({ state: 'ready', face: OTHER })
    await flush()
    expect(self.asked).toEqual([])
  })

  it('speaks what waits after it was woken', async () => {
    const self = await ready()
    self.say({ state: 'asleep' })
    speech(self, 0.5, 0.6)
    await flush()
    expect(self.asked.filter(line => line !== 'wake')).toEqual([])
    self.say({ state: 'off' })
    self.say({ state: 'loading' })
    self.say({ state: 'ready' })
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6])
  })

  it('speaks what waits after its stream was lost and opened again', async () => {
    const self = await ready()
    speech(self, 0.5)
    await flush()
    self.streams.at(-1)?.onEnd(false)
    self.streams.length = 0
    speech(self, 0.6)
    await pass(1_000)
    expect(self.streams).toHaveLength(1)
    self.say({ state: 'ready' })
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.5, 0.6])
  })

  it('is sent again what it did not take while it was being changed', async () => {
    const self = await ready()
    const speak = self.host.speak.bind(self.host)
    self.host.speak = async (...given) => { await speak(...given); return false }
    const [piece] = speech(self, 0.5).map(play)
    await flush()
    expect(piece?.heard()).toBe(true)
    self.host.speak = speak
    change(self, OTHER)
    self.say({ state: 'ready', face: OTHER })
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.5])
  })

  it('is asked to draw nothing while nobody sees the page, and catches up when somebody does', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    speech(self, 0.5)
    self.visible = false
    self.say({ state: 'ready' })
    speech(self, 0.6)
    await flush()
    expect(self.sent).toEqual([])
    self.visible = true
    await self.face.look()
    await flush()
    expect(lengths(self)).toEqual([0.5, 0.6])
    await self.face.look()
    await flush()
    expect(self.sent).toHaveLength(2)
  })

  it.each([
    ['failed', (self: Rig) => { self.say({ state: 'failed', message: 'It stopped.' }) }],
    ['is hidden', (self: Rig) => { void self.face.show(false) }],
    ['is on another page', (self: Rig) => { self.streams.at(-1)?.onEnd(true) }],
    ['is not there at all', (self: Rig) => { self.say({ state: 'off', face: null }) }],
    ['has no use, because the browser speaks', (self: Rig) => { self.sound = false; self.face.refresh() }],
    ['has no session any more', (self: Rig & { close: () => void }) => { self.close() }],
  ])('keeps no copy of a sound once it %s, and speaks nothing of before in a new session', async (_name, set) => {
    const self = await ready()
    self.say({ state: 'loading' })
    speech(self, 0.5)
    await flush()
    set(self)
    const sound = wav(0.6)
    const copied = vi.spyOn(sound, 'slice')
    const promised = Promise.resolve(sound)
    expect(self.face.follow(promised).wav).toBe(promised)
    await flush()
    expect(copied).not.toHaveBeenCalled()

    self.sound = true
    self.streams.length = 0
    self.face.open()
    await self.face.retry()
    await flush()
    expect(self.streams).toHaveLength(1)
    self.say({ state: 'ready' })
    await flush()
    expect(self.sent).toEqual([])
    speech(self, 0.7)
    await flush()
    expect(lengths(self)).toEqual([0.7])
  })

  it('is not taken for slow because much was sent to it at once', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const waiting = speech(self, 0.5, 0.6, 0.7)
    await flush()
    self.say({ state: 'ready' })
    await pass(START_CAP_MS + 500)
    for (const { job } of self.sent) await self.frames(job, 0, 2)
    // Given up, though the service is still at work on them.
    for (const piece of waiting) piece.drop()
    const next = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS)
    expect(next.heard()).toBe(true)
    next.end()
    for (const { job } of self.sent) self.streams.at(-1)?.onDone(job)

    const last = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS - 1)
    expect(last.heard()).toBe(false)
    // This one had the service to itself.
    await pass(1)
    last.end()
    const after = play(self.face.follow(Promise.resolve(wav())))
    await pass(SLOW_CAP_MS)
    expect(after.heard()).toBe(true)
  })

  it.each([
    ['cancelled', (self: Rig) => { self.face.cancel() }, true],
    ['refused', () => undefined, false],
  ])('is measured again once what was sent to it at once was %s', async (_name, end, taken) => {
    const self = await ready()
    self.say({ state: 'loading' })
    const waiting = speech(self, 0.5, 0.6)
    await flush()
    const speak = self.host.speak.bind(self.host)
    self.host.speak = async (...given) => await speak(...given) && taken
    self.say({ state: 'ready' })
    await flush()
    end(self)
    for (const piece of waiting) piece.drop()
    self.host.speak = speak
    const next = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS)
    next.end()
    const after = play(self.face.follow(Promise.resolve(wav())))
    await pass(SLOW_CAP_MS)
    expect(after.heard()).toBe(true)
  })

  it('goes on in its clip where that will be when the sentence begins', async () => {
    const self = await ready()
    self.face.attach({ ...PLAIN, clipAt: inMs => Math.round(inMs / 40) })
    self.say({ state: 'loading' })
    const clock = new Clock()
    const first = play(self.face.follow(Promise.resolve(wav(2))))
    for (const seconds of [0.6, 0.7]) self.face.follow(Promise.resolve(wav(seconds)), BEHIND)
    await flush()
    first.start(clock)
    await go(clock, 800)
    self.say({ state: 'ready' })
    await flush()
    expect(self.asked).toEqual(['speak 1 from 30', 'speak 2'])
  })
})

describe('where in its clip a sentence begins', () => {
  /** Has a moment that is so many milliseconds ahead named by its picture, counted from now. */
  const COUNTING: FaceDrawing = { ...PLAIN, clipAt: inMs => Math.round(inMs / 40) }
  /** What stands for "as soon as it is drawn", when nothing is heard before it. */
  const AT_ONCE = Math.round(START_CAP_MS / 2 / 40)
  /** How long the sound of the first sentence is put off, for the mouth to open. */
  const LEAD_MS = 100

  interface Speaking extends Rig {
    readonly clock: Clock
    /** Say something; the one behind it is told that it stands behind another one. */
    tell(seconds: number, sound?: Promise<ArrayBuffer>): Playing & { drop(): void }
    /** Play a recorded sound. */
    noise(seconds: number, sound?: Promise<ArrayBuffer>): Playing & { drop(): void }
  }
  async function speaking(): Promise<Speaking> {
    const self = await ready()
    self.face.attach(COUNTING)
    let said = 0
    return Object.assign(self, {
      clock: new Clock(),
      tell: (seconds: number, sound = Promise.resolve(wav(seconds))) => {
        const piece = self.face.follow(sound, said === 0 ? undefined : BEHIND)
        said += 1
        return { ...play(piece), drop: () => { piece.drop() } }
      },
      noise: (seconds: number, sound = Promise.resolve(wav(seconds))) => {
        const piece = self.face.sound(sound, 'smile')
        return { ...play(piece), drop: () => { piece.drop() } }
      },
    })
  }

  it('is where the clip will be after the recorded sound that is on the speaker', async () => {
    const self = await speaking()
    const sound = self.noise(0.8)
    await flush()
    sound.start(self.clock)
    await go(self.clock, 200)
    self.tell(1)
    self.tell(1)
    await flush()
    // The service goes on from the first of them to the second by itself.
    expect(self.asked).toEqual([`speak 1 from ${600 / 40}`, 'speak 2'])
  })

  it('counts the sounds that have not begun, one or two of them, with the sentence they stand behind', async () => {
    const self = await speaking()
    const first = self.tell(1)
    await self.frames(1, 0, 25)
    first.start(self.clock)
    await go(self.clock, LEAD_MS + 400)
    self.noise(0.8)
    self.tell(2)
    self.noise(0.4)
    self.noise(0.6)
    self.tell(1)
    self.tell(1)
    await flush()
    expect(self.asked).toEqual([
      `speak 1 from ${AT_ONCE}`,
      `speak 2 from ${(600 + 800) / 40}`,
      `speak 3 from ${(600 + 800 + 2_000 + 400 + 600) / 40}`,
      'speak 4',
    ])
  })

  it('is behind a sound that a reply begins with, whether that has begun or not', async () => {
    const self = await speaking()
    self.noise(0.8)
    self.tell(1)
    await flush()
    expect(self.asked).toEqual([`speak 1 from ${800 / 40}`])
    // Hardly longer than it takes to draw the first picture, and then it is that which counts.
    self.face.cancel()
    const short = self.noise(0.35)
    await flush()
    self.asked.length = 0
    short.start(self.clock)
    await go(self.clock, 250)
    self.tell(1)
    await flush()
    expect(self.asked).toEqual([`speak 2 from ${AT_ONCE}`])
  })

  type Noise = Playing & { drop(): void }
  it.each([
    ['does not load', () => undefined, () => Promise.reject(new Error('gone'))],
    ['is given up before it was played', (_self: Speaking, sound: Noise) => { sound.drop() }],
    ['is refused by the player', (_self: Speaking, sound: Noise) => { sound.end() }],
    ['is silenced with everything else', (self: Speaking) => { self.face.cancel() }],
    ['was the last thing of a reply', (self: Speaking, sound: Noise) => {
      sound.start(self.clock)
      sound.end()
    }],
    ['is stopped in the middle', (self: Speaking, sound: Noise) => {
      sound.start(self.clock)
      self.face.cancel()
    }],
  ] satisfies [string, (self: Speaking, sound: Noise) => void, (() => Promise<ArrayBuffer>)?][],
  )('has nothing to do with a sound that %s', async (_what, end, load = () => Promise.resolve(wav(0.8))) => {
    const self = await speaking()
    const sound = self.noise(0.8, load())
    await flush()
    end(self, sound)
    await flush()
    self.asked.length = 0
    self.tell(1)
    self.tell(1)
    await flush()
    expect(self.asked).toEqual([`speak 1 from ${AT_ONCE}`, 'speak 2'])
  })

  it('waits a moment for a sound that is still on its way to say how long it is, and then goes without', async () => {
    for (const [takes, from] of [[120, 800 / 40], [2_000, AT_ONCE]] as const) {
      const self = await speaking()
      self.noise(0.8, new Promise((resolve) => { setTimeout(() => { resolve(wav(0.8)) }, takes) }))
      self.tell(1)
      await pass(119)
      expect(self.asked).toEqual([])
      await pass(START_CAP_MS / 2 - 119)
      expect(self.asked).toEqual([`speak 1 from ${from}`])
    }
    // One that turns out not to be there is not waited for any longer.
    const self = await speaking()
    self.noise(0.8, new Promise((_resolve, reject) => { setTimeout(() => { reject(new Error('gone')) }, 50) }))
    self.tell(1)
    await pass(50)
    expect(self.asked).toEqual([`speak 1 from ${AT_ONCE}`])
  })

  it('is told to the next face as well, for which the sound of the one before is still heard', async () => {
    const self = await speaking()
    const first = self.tell(1)
    await self.frames(1, 0, 25)
    first.start(self.clock)
    self.noise(0.8)
    self.tell(1)
    self.tell(1)
    await flush()
    self.say({ state: 'loading', face: OTHER })
    await go(self.clock, LEAD_MS + 600)
    self.asked.length = 0
    self.say({ state: 'ready', face: OTHER })
    await flush()
    expect(self.asked).toEqual([`speak 4 from ${(400 + 800) / 40}`, 'speak 5'])
  })

  it('is no place of the service’s own when the sentence before it is over, was refused, or is not the one it drew last', async () => {
    const self = await speaking()
    const first = self.tell(1)
    await self.frames(1, 0, 25)
    // It is announced in time, but its sound comes late.
    self.tell(1, new Promise((resolve) => { setTimeout(() => { resolve(wav(1)) }, 1_400) }))
    first.start(self.clock)
    await go(self.clock, LEAD_MS + 1_000)
    first.end()
    await go(self.clock, 300)
    expect(self.asked).toEqual([`speak 1 from ${AT_ONCE}`, `speak 2 from ${AT_ONCE}`])

    self.face.cancel()
    await flush()
    self.asked.length = 0
    self.host.speak = (job, _sound, base) => { self.asked.push(`speak ${job} from ${base ?? 'there'}`); return Promise.resolve(job !== 4) }
    const begun = self.tell(1)
    await flush()
    begun.start(self.clock)
    self.tell(2)
    self.tell(1)
    await flush()
    expect(self.asked).toEqual([`speak 3 from ${AT_ONCE}`, 'speak 4 from there', `speak 5 from ${(1_000 + 2_000) / 40}`])
  })

  it('of a reply is not behind the news that was announced sooner and is heard after it', async () => {
    const self = await speaking()
    // News, which waits for the reply.
    for (const place of [4, 5]) self.face.follow(Promise.resolve(wav(3)), { ...BEHIND, place: () => place })
    await flush()
    self.asked.length = 0
    self.face.follow(Promise.resolve(wav(1)), { mood: 'neutral', before: () => undefined, place: () => 2 })
    self.face.follow(Promise.resolve(wav(1)), { ...BEHIND, place: () => 3 })
    await flush()
    expect(self.asked).toEqual([`speak 3 from ${AT_ONCE}`, 'speak 4'])
    // A sigh and the sentence behind it go in front of all that. It changes no mood, so it is not named as what is before that one.
    self.asked.length = 0
    self.face.sound(Promise.resolve(wav(0.8)), undefined, () => 0)
    self.face.follow(Promise.resolve(wav(1)), { mood: 'neutral', before: () => undefined, place: () => 1 })
    await flush()
    expect(self.asked).toEqual([`speak 5 from ${800 / 40}`])
  })

  it('of news that waited for the face is behind the reply that goes before it', async () => {
    const self = await speaking()
    self.say({ state: 'loading' })
    self.face.follow(Promise.resolve(wav(3)), { ...BEHIND, place: () => 1 })
    self.face.follow(Promise.resolve(wav(1)), { mood: 'neutral', before: () => undefined, place: () => 0 })
    await flush()
    self.asked.length = 0
    self.say({ state: 'ready' })
    await flush()
    // The reply is sent first, and the service goes on from its end by itself.
    expect([self.asked, self.sent.map(({ seconds }) => seconds)]).toEqual([[`speak 1 from ${AT_ONCE}`, 'speak 2'], [1, 3]])
  })

  it('of a reply that begins with a chuckle counts that alone, not the news that waits behind it all', async () => {
    const self = await speaking()
    self.face.follow(Promise.resolve(wav(3)), { mood: 'neutral', before: () => undefined, place: () => 2 })
    await flush()
    self.face.sound(Promise.resolve(wav(0.8)), 'smile', () => 0)
    self.face.follow(Promise.resolve(wav(1)), { mood: 'smile', before: () => 'smile', place: () => 1 })
    await flush()
    expect(self.asked).toEqual([`speak 1 from ${AT_ONCE}`, `speak 2 from ${800 / 40}`])
  })

  it('is where the clip was, for one whose pictures come after its sound has begun', async () => {
    const self = await speaking()
    let answer: (taken: boolean) => void = () => undefined
    const speak = self.host.speak.bind(self.host)
    self.host.speak = (...given) => { void speak(...given); return new Promise((resolve) => { answer = resolve }) }
    const first = self.tell(1)
    await flush()
    first.drop()
    // The server has not answered to that one yet, so nothing more is sent.
    const late = self.tell(1)
    await pass(START_CAP_MS)
    expect([late.heard(), self.asked.length]).toEqual([true, 1])
    late.start(self.clock)
    await go(self.clock, 400)
    answer(true)
    await flush()
    expect(self.asked.at(-1)).toBe(`speak 2 from ${-400 / 40}`)
  })
})

describe('the turn of a sentence that was drawn before', () => {
  /** The picture of a clip that goes on by itself, so long from now. */
  const clipAt = (inMs: number): number => Math.round((Date.now() - 1_000_000 + inMs) / 40)

  interface Drawn {
    readonly self: Rig
    readonly clock: Clock
    /** Say something that stands at this place in the order. */
    readonly tell: (seconds: number, place: number) => Playing & { readonly soon: () => void }
    /** Have the service draw what it was sent under a number, from this picture on, and finish it. */
    readonly draw: (job: number, from: number) => Promise<void>
  }
  async function drawing(): Promise<Drawn> {
    const self = await ready()
    self.face.attach({ ...PLAIN, clipAt })
    return {
      self, clock: new Clock(),
      tell: (seconds, place) => {
        const piece = self.face.follow(Promise.resolve(wav(seconds)), { mood: 'neutral', before: () => place === 0 ? undefined : 'neutral', place: () => place })
        return { ...play(piece), soon: () => { piece.soon?.() } }
      },
      draw: async (job, from) => {
        const stream = self.streams.at(-1)
        for (let n = 0; n < 5; n += 1) stream?.onFrame(job, n, from + n, new Uint8Array([n]))
        stream?.onDone(job)
        await flush()
      },
    }
  }

  it('has it drawn once more, on from the end of a reply that went in front of it, and what is behind it on from there', async () => {
    const { self, clock, tell, draw } = await drawing()
    const [news, more] = [tell(3, 1), tell(2, 2)]
    await flush()
    expect(self.asked).toEqual(['speak 1 from 8', 'speak 2'])
    await draw(1, 8)
    await draw(2, 83)
    await pass(4_000)
    const reply = tell(1, 0)
    await flush()
    await draw(3, 108)
    // Nothing is drawn again while it only waits.
    expect(self.asked.slice(2)).toEqual(['speak 3 from 108'])
    reply.start(clock)
    news.soon()
    news.soon()
    await flush()
    // The reply is what the service drew last, so it goes on from the end of that by itself.
    expect(self.asked.slice(3)).toEqual(['speak 4'])
    // Those of before are not shown any more, and those that belong there are.
    await draw(1, 13)
    await draw(4, 133)
    await go(clock, 1_100)
    reply.end()
    expect(news.start(clock)).toBe(0)
    expect(self.face.due()).toMatchObject({ job: 4, base: 133 })
    more.soon()
    more.soon()
    await flush()
    expect(self.asked.slice(4)).toEqual(['speak 5'])
  })

  it('names the place when a chuckle is heard right before it: that far on in the clip as the chuckle has still to go', async () => {
    const { self, clock, tell, draw } = await drawing()
    const news = tell(3, 1)
    await flush()
    await draw(1, 8)
    await pass(4_000)
    const chuckle = play(self.face.sound(Promise.resolve(wav(0.8)), 'smile', () => 0))
    await flush()
    chuckle.start(clock)
    await go(clock, 200)
    news.soon()
    await flush()
    expect(self.asked).toEqual(['speak 1 from 8', `speak 2 from ${(4_000 + 800) / 40}`])
  })

  it('leaves one as it is that has its place, though the one before it began a moment late', async () => {
    const { self, clock, tell, draw } = await drawing()
    const [first, second] = [tell(1, 0), tell(1, 1)]
    await flush()
    await draw(1, 8)
    await draw(2, 33)
    await pass(150)
    first.soon()
    first.start(clock)
    second.soon()
    await flush()
    expect(self.asked).toEqual(['speak 1 from 8', 'speak 2'])
  })

  it('leaves one as it is that begins right now, when the service still has something else to draw', async () => {
    const { self, tell, draw } = await drawing()
    const [news] = [tell(1, 0), tell(1, 1)]
    await flush()
    await draw(1, 8)
    await pass(4_000)
    news?.soon()
    await flush()
    expect(self.asked).toEqual(['speak 1 from 8', 'speak 2'])
    await draw(2, 33)
    news?.soon()
    await flush()
    // The mouth would have led, and the sound is put off for it as before.
    expect(self.asked.slice(2)).toEqual([`speak 3 from ${clipAt(100)}`])
    expect(news?.start(new Clock())).toBe(0.1)
  })

  it('has it drawn when it was silenced along with something else, and is heard after all', async () => {
    const { self, clock, tell, draw } = await drawing()
    const news = tell(1, 0)
    await flush()
    self.face.cancel()
    await flush()
    news.soon()
    await flush()
    expect(self.asked).toEqual(['speak 1 from 8', 'cancel', 'speak 2 from 3'])
    await draw(2, 3)
    news.start(clock)
    clock.currentTime = 0.1
    expect(self.face.due()).toMatchObject({ job: 2, n: 0 })
  })
})

describe('the mouth before the sound', () => {
  /** A piece with its first pictures there, on a rig of its own. */
  async function begun(): Promise<{ self: Rig; clock: Clock; piece: Playing }> {
    const self = await ready()
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(1, 0, 13)
    return { self, clock: new Clock(), piece }
  }

  it.each([[0, 0.1], [0.05, 0.05], [0.25, 0]])(
    'leads by a tenth of a second where speech begins, of which an output latency of %f s leaves %f to add',
    async (outputLatency, added) => {
      const { self, clock, piece } = await begun()
      clock.outputLatency = outputLatency
      const heardAt = added + outputLatency
      expect(piece.start(clock)).toBeCloseTo(added, 6)
      const early: number[] = []
      while (clock.currentTime < heardAt - 0.001) {
        await go(clock, 5)
        const due = self.face.due()
        if (due === null) continue
        if (clock.currentTime < heardAt) expect(due.n).toBe(0)
        early.push(heardAt - clock.currentTime)
      }
      expect(Math.max(...early)).toBeLessThanOrEqual(0.1 + 1e-9)
      expect(Math.max(...early)).toBeGreaterThanOrEqual(0.09)
      await go(clock, 81)
      expect(self.face.due()?.n).toBe(2)
    },
  )

  it('is not repeated for a piece that follows directly on another, but is after a pause', async () => {
    const { self, clock, piece } = await begun()
    const second = play(self.face.follow(Promise.resolve(wav())))
    const third = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(2, 0, 13)
    await self.frames(3, 0, 13)
    piece.start(clock)
    await go(clock, 600)
    piece.end()
    // The decoder takes a moment.
    await go(clock, 30)
    expect(second.start(clock)).toBe(0)
    expect(self.face.due()).toMatchObject({ job: 2, n: 0 })
    await go(clock, 500)
    second.end()
    await go(clock, 400)
    expect(third.start(clock)).toBeCloseTo(0.1, 6)
    expect(self.lines.map(line => line.split(':')[0])).toEqual(['voice face 1'])
  })

  it('is left out after a piece the face was not up for', async () => {
    const self = await ready()
    self.say({ state: 'loading' })
    const first = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    const clock = new Clock()
    expect(first.start(clock)).toBe(0)
    self.say({ state: 'ready' })
    const second = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(1, 0, 4)
    await go(clock, 500)
    first.end()
    expect(second.start(clock)).toBe(0)
    expect(second.edges).toEqual(['start'])
  })

  it.each([
    ['hidden', async (self: Rig) => { await self.face.show(false) }],
    ['asleep', async (self: Rig) => { self.say({ state: 'asleep' }); await flush() }],
    ['broken', async (self: Rig) => { self.say({ state: 'failed', message: 'It stopped.' }); await flush() }],
    ['on a page nobody sees', async (self: Rig) => { self.visible = false; await flush() }],
  ])('holds no sound back while the face is %s, neither for a new piece nor for one that waits', async (_name, set) => {
    const { self, clock, piece } = await begun()
    await set(self)
    expect(piece.start(clock)).toBe(0)
    piece.end()
    await pass(1_000)
    expect(play(self.face.follow(Promise.resolve(wav()))).start(clock)).toBe(0)
  })

  it('holds no sound back for a picture that has not come, nor for a face that is not drawn', async () => {
    const self = await ready()
    const clock = new Clock()
    const first = play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS)
    expect(first.start(clock)).toBe(0)
    first.end()
    await pass(1_000)
    // The box is gone, or could not draw.
    self.face.attach(PLAIN)()
    const second = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(2, 0, 4)
    expect(second.start(clock)).toBe(0)
  })

  it('closes at once when speech is cancelled before its sound', async () => {
    const { self, clock, piece } = await begun()
    piece.start(clock)
    await go(clock, 50)
    expect(self.face.due()).toMatchObject({ n: 0 })
    self.face.cancel()
    expect(self.face.due()).toBeNull()
    await go(clock, 200)
    expect(self.face.due()).toBeNull()
    expect(self.face.busy()).toBe(false)
  })

  it('and the player agree on when the sound begins, and on a cancel before it', async () => {
    const starts: (number | undefined)[] = []
    let stops = 0
    class Output extends Clock {
      readonly destination = {}
      decodeAudioData = (): Promise<{ duration: number }> => Promise.resolve({ duration: 0.5 })
      resume = (): Promise<void> => Promise.resolve()
      createGain = (): object => ({ gain: { value: 1 }, connect: () => undefined })
      createBufferSource = (): object => ({
        connect: () => undefined,
        start: (when?: number) => { starts.push(when) },
        stop: () => { stops += 1 },
      })
    }
    const output = new Output()
    output.currentTime = 3
    output.outputLatency = 0.04
    vi.stubGlobal('AudioContext', function () { return output })
    try {
      const self = await ready()
      const player = createWavPlayer()
      const piece = self.face.follow(Promise.resolve(wav()))
      player.enqueue(piece.wav, 'Hello.', piece.cue({ onStart: () => undefined, onEnd: () => undefined }))
      await flush()
      expect(starts).toEqual([])
      await self.frames(1, 0, 13)
      expect(starts).toHaveLength(1)
      expect(starts[0]).toBeCloseTo(3.06, 6)
      await go(output, 1)
      expect(self.face.due()).toMatchObject({ n: 0 })
      player.cancel()
      self.face.cancel()
      expect(stops).toBe(1)
      await go(output, 1_000)
      expect(starts).toHaveLength(1)
      expect(self.face.due()).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('the timing record of a start of speech', () => {
  it('tells of pictures in time, once', async () => {
    const self = await ready()
    const clock = new Clock()
    clock.outputLatency = 0.04
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await pass(240)
    await self.frames(1, 0, 13)
    piece.start(clock)
    expect(self.lines).toEqual([])
    await go(clock, 2)
    self.face.due()
    await go(clock, 40)
    self.face.due()
    piece.end()
    expect(self.lines).toEqual([
      'voice face 1: first picture 240 ms after sending, sound held 240 ms for the picture (cap 600 ms, not hit), '
      + 'begun with the picture, lead 60 ms, output latency 40 ms, mouth 98 ms before the sound',
    ])
  })

  it('tells how late a picture was that came after the sound had begun, once that is known', async () => {
    const self = await ready()
    const clock = new Clock()
    const piece = play(self.face.follow(Promise.resolve(wav(1))))
    await pass(START_CAP_MS)
    expect(piece.start(clock)).toBe(0)
    for (let looks = 0; looks < 29; looks += 1) {
      await go(clock, 10)
      expect(self.face.due()).toBeNull()
    }
    expect(self.lines).toEqual([])
    await self.frames(1, 0, 12)
    await go(clock, 10)
    self.face.due()
    await flush()
    await go(clock, 1)
    expect(self.face.due()).not.toBeNull()
    expect(self.lines).toHaveLength(1)
    expect(self.lines[0]).toMatch(new RegExp('^voice face 1: first picture 890 ms after sending, 290 ms after the sound started, '
      + 'sound held 600 ms for the picture \\(cap 600 ms, hit\\), begun without a picture, lead 0 ms, output latency 0 ms, mouth 30[01] ms after the sound$'))
    piece.end()
    expect(self.lines).toHaveLength(1)
  })

  it('is written at the end of a piece whose pictures never came, with the shorter cap', async () => {
    const self = await ready()
    const clock = new Clock()
    play(self.face.follow(Promise.resolve(wav())))
    await pass(START_CAP_MS)
    self.face.cancel()
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await pass(SLOW_CAP_MS)
    piece.start(clock)
    await go(clock, 100)
    self.face.due()
    expect(self.lines).toEqual([])
    piece.end()
    expect(self.lines).toEqual([
      'voice face 2: no first picture, sound held 450 ms for the picture (cap 450 ms, hit), begun without a picture, '
      + 'lead 0 ms, output latency 0 ms, mouth never moved',
    ])
  })
})

describe('an interruption', () => {
  it('closes the mouth at once, and drops what is still on its way', async () => {
    const self = await ready()
    const clock = new Clock()
    const first = play(self.face.follow(Promise.resolve(wav())))
    const second = play(self.face.follow(new Promise<ArrayBuffer>((resolve) => { setTimeout(() => { resolve(wav()) }, 500) })))
    await flush()
    await self.frames(1, 0, 12)
    first.start(clock)
    clock.currentTime = 0.1
    expect(self.face.due()).not.toBeNull()

    self.face.cancel()
    expect(self.face.due()).toBeNull()
    // Pictures of it that were on the way, and the piece behind it.
    await self.frames(1, 12, 20)
    await pass(600)
    await self.frames(2, 0, 8)
    expect(self.face.due()).toBeNull()
    expect(self.face.busy()).toBe(false)
    expect(second.heard()).toBe(true)
    expect(self.asked).toEqual(['speak 1', 'cancel'])
  })

  it('reaches the server after what it interrupts and before what comes next', async () => {
    const self = await ready()
    let taken: () => void = () => undefined
    const speak = self.host.speak.bind(self.host)
    self.host.speak = async (...sent) => {
      const answer = await speak(...sent)
      if (sent[0] === 1) await new Promise<void>((resolve) => { taken = resolve })
      return answer
    }
    self.face.follow(Promise.resolve(wav()))
    await flush()
    self.face.cancel()
    self.face.follow(Promise.resolve(wav()))
    await flush()
    expect(self.asked).toEqual(['speak 1'])
    taken()
    await flush()
    expect(self.asked).toEqual(['speak 1', 'cancel', 'speak 2'])
  })

  it('asks nothing of the server when nothing was being said', async () => {
    const self = await ready()
    self.face.cancel()
    await flush()
    expect(self.asked).toEqual([])
  })
})

describe('the audio output', () => {
  it('may be another one for the next piece', async () => {
    const self = await ready()
    const before = new Clock()
    before.currentTime = 500
    const first = play(self.face.follow(Promise.resolve(wav())))
    const second = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(1, 0, 8)
    await self.frames(2, 0, 8)
    first.start(before)
    before.currentTime = 500.15
    expect(self.face.due()).toMatchObject({ job: 1, n: 1 })
    first.end()
    before.state = 'closed'
    const after = new Clock()
    second.start(after)
    after.currentTime = 0.05
    expect(self.face.due()).toMatchObject({ job: 2, n: 1 })
  })

  it('takes its piece with it when it dies, and the next piece speaks on the new one', async () => {
    const self = await ready()
    const dead = new Clock()
    const first = play(self.face.follow(Promise.resolve(wav(2))))
    const second = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(1, 0, 8)
    await self.frames(2, 0, 8)
    first.start(dead)
    dead.currentTime = 0.1
    expect(self.face.due()).not.toBeNull()
    // The headset is unplugged: the clock stands still, long before the player gives up.
    await pass(201)
    expect(self.face.due()).toBeNull()
    await pass(4_000)
    dead.state = 'closed'
    first.end()
    expect(self.face.due()).toBeNull()

    const next = new Clock()
    second.start(next)
    next.currentTime = 0.01
    expect(self.face.due()).toMatchObject({ job: 2, n: 0 })
  })

  it('goes on when only the microphone is lost and comes back', async () => {
    const self = await ready()
    const clock = new Clock()
    const first = play(self.face.follow(Promise.resolve(wav(1))))
    await flush()
    await self.frames(1, 0, 25)
    const lead = first.start(clock)
    // Nothing of a lost microphone reaches the face: neither its session nor its stream ends.
    for (let n = 1; n < 24; n += 1) {
      clock.currentTime = lead + n / 25 + 0.001
      await pass(40)
      expect(self.face.due()).toMatchObject({ job: 1, n })
    }
    first.end()
    // The player then opens a new output for the next reply.
    const back = new Clock()
    const second = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(2, 0, 4)
    second.start(back)
    back.currentTime = 0.05
    expect(self.face.due()).toMatchObject({ job: 2, n: 1 })
    expect(self.streams).toHaveLength(1)
  })

  it('is told apart from a player that names none: then there is no mouth, only the sound', async () => {
    const self = await ready()
    const piece = self.face.follow(Promise.resolve(wav()))
    await flush()
    await self.frames(1, 0, 4)
    piece.cue({ onStart: () => undefined, onEnd: () => undefined }).onStart()
    expect(self.face.due()).toBeNull()
    expect(self.face.busy()).toBe(false)
  })
})

describe('the end of the voice session', () => {
  it('in the middle of a piece closes the mouth, the stream and every wait', async () => {
    const self = await ready()
    const clock = new Clock()
    const first = play(self.face.follow(Promise.resolve(wav(3))))
    const waiting = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(1, 0, 8)
    first.start(clock)
    clock.currentTime = 0.05
    expect(self.face.due()).not.toBeNull()
    self.close()
    expect(self.face.due()).toBeNull()
    expect(self.face.busy()).toBe(false)
    expect(self.streams).toHaveLength(0)
    expect(self.face.view()).toMatchObject({ live: false, state: 'off' })
    await flush()
    expect(waiting.heard()).toBe(true)
    // Nothing is opened again by itself.
    await pass(120_000)
    expect(self.streams).toHaveLength(0)
  })

  it('is not undone by the end of an older one', async () => {
    const self = await ready()
    self.close()
    const second = self.face.open()
    await flush()
    self.close()
    expect(self.face.view().live).toBe(true)
    expect(self.streams).toHaveLength(1)
    second()
    expect(self.streams).toHaveLength(0)
  })
})

describe('hiding', () => {
  it('ends the face at once and is told to the server', async () => {
    const self = await ready()
    const clock = new Clock()
    const first = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(1, 0, 8)
    first.start(clock)
    const hidden = self.face.show(false)
    // Before any answer.
    expect(self.streams).toHaveLength(0)
    expect(self.face.view()).toMatchObject({ shown: false, state: 'off' })
    expect(self.face.due()).toBeNull()
    await hidden
    expect(self.asked).toEqual(['speak 1', 'show false'])
    // The piece it was following runs on to its own end.
    first.end()
    expect(first.edges).toEqual(['start', 'end'])
  })

  it('holds: a reply, a new session and the passing of time start nothing', async () => {
    const self = await ready()
    await self.face.show(false)
    self.face.follow(Promise.resolve(wav()))
    self.close()
    const again = self.face.open()
    await pass(120_000)
    self.face.refresh()
    await self.face.look()
    self.face.follow(Promise.resolve(wav()))
    await flush()
    expect(self.streams).toHaveLength(0)
    expect(self.asked.filter(line => line === 'stream' || line === 'show true')).toEqual([])
    again()
  })

  it('is what a page finds that was opened later', async () => {
    const self = rig(false)
    self.face.open()
    await flush()
    expect(self.face.view()).toMatchObject({ live: true, shown: false })
    expect(self.streams).toHaveLength(0)
  })

  it('on another page hides it here', async () => {
    const self = await ready()
    self.say({ shown: false, state: 'off' })
    expect(self.streams).toHaveLength(0)
    expect(self.face.view()).toMatchObject({ shown: false, state: 'off' })
  })

  it('and showing in quick turns ends as last asked, with one stream', async () => {
    const self = await ready()
    self.host.show = async (next) => {
      self.asked.push(`show ${String(next)}`)
      await new Promise((resolve) => { setTimeout(resolve, 100) })
      self.status = { ...self.status, shown: next }
      return self.status
    }
    const presses = [false, true, false, true, false, true].map(next => self.face.show(next))
    expect(self.streams).toHaveLength(0)
    await pass(1_000)
    await Promise.all(presses)
    expect(self.asked[0]).toBe('show false')
    expect(self.asked.filter(line => line === 'stream')).toHaveLength(1)
    expect(self.streams).toHaveLength(1)
    expect(self.face.view().shown).toBe(true)

    const last = [true, false].map(next => self.face.show(next))
    await pass(1_000)
    await Promise.all(last)
    expect(self.streams).toHaveLength(0)
    expect(self.face.view().shown).toBe(false)
  })

  it('stays hidden when the server does not answer', async () => {
    const self = await ready()
    self.host.show = () => Promise.reject(new Error('The app’s server did not answer'))
    await self.face.show(false)
    expect(self.face.view()).toMatchObject({ shown: false, state: 'off', message: 'The app’s server did not answer' })
    expect(self.streams).toHaveLength(0)
  })
})

describe('the stream', () => {
  it('is opened only for an engine that hands its sound over', async () => {
    const self = rig()
    self.sound = false
    self.face.open()
    await flush()
    expect(self.streams).toHaveLength(0)
    self.sound = true
    self.face.refresh()
    expect(self.streams).toHaveLength(1)
  })

  it('is opened again after it broke, less and less often', async () => {
    const self = await ready()
    self.streams.at(-1)?.onEnd(false)
    expect(self.face.view().state).toBe('unreachable')
    const opened: number[] = []
    const from = Date.now()
    self.host.stream = (events) => {
      opened.push(Date.now() - from)
      setTimeout(() => { events.onEnd(false) }, 0)
      return () => undefined
    }
    await pass(20_000)
    expect(opened.map(ms => Math.round(ms / 1_000))).toEqual([1, 3, 7, 15])
  })

  it('is left to another page that took it, until it is asked for here', async () => {
    const self = await ready()
    self.streams.at(-1)?.onEnd(true)
    self.streams.length = 0
    await pass(120_000)
    await self.face.look()
    expect(self.streams).toHaveLength(0)
    expect(self.face.view().state).toBe('elsewhere')
    await self.face.retry()
    expect(self.streams).toHaveLength(1)
  })
})

describe('the moods', () => {
  const WITH: FaceInfo = { ...FACE, kind: 'video', frames: 300, moods: ['thinking', 'smile', 'concerned'] }

  interface MoodRig extends Rig {
    /** The clips that have loaded. */
    clips: FaceMood[]
    /** What the drawing has got to, where that is not what the face is to wear. */
    wears: FaceMood | null
    /** Say something in a mood; `before` is that of the piece in front of it, asked for when it is needed. */
    tell(mood: FaceMood, before?: () => FaceMood | undefined): Playing & { drop(): void }
    readonly clock: Clock
  }

  /** A rig with a session running, and a face up whose clips have loaded. */
  async function dressed(face = WITH): Promise<MoodRig> {
    const self = rig()
    self.status = { ...self.status, faces: [face], selected: face.id }
    self.face.open()
    await flush()
    self.say({ state: 'ready', face })
    const more = {
      clips: ['thinking', 'smile', 'concerned'] as FaceMood[], wears: null as FaceMood | null, clock: new Clock(),
      tell: (mood: FaceMood, before: () => FaceMood | undefined = () => undefined) => {
        const piece = self.face.follow(Promise.resolve(wav()), { mood, before })
        return { ...play(piece), drop: () => { piece.drop() } }
      },
    }
    const all = Object.assign(self, more)
    self.face.attach({ ...PLAIN, moods: () => all.clips, wears: () => all.wears ?? all.face.mood() })
    self.asked.length = 0
    return all
  }
  /** Have a piece sent and drawn as far as its first pictures. */
  const draw = async (self: Rig, job: number): Promise<void> => {
    await flush()
    await self.frames(job, 0, 4)
  }

  it('are read from the server: known ones only, none from an older one, and each has a clip of its own', () => {
    const faceWith = (moods: unknown): unknown => ({ id: 'a', kind: 'video', width: 640, height: 640, frames: 300, moods })
    const { faces } = parseFaceStatus({ faces: [faceWith(['smile', 'angry', 'thinking', 7]), faceWith(undefined), faceWith('smile')] })
    expect(faces.map(face => face.moods)).toEqual([['thinking', 'smile'], [], []])
    expect(faceFile('a', 'idle', 'smile')).toBe('/voice-face/file?id=a&name=idle&mood=smile')
    expect(faceFile('a', 'idle')).toBe('/voice-face/file?id=a&name=idle')
  })

  it('go into the request for a sentence, with what the face wears as it begins', async () => {
    const self = await dressed()
    const [one, two, three] = [self.tell('smile'), self.tell('neutral', () => 'smile'), self.tell('concerned', () => 'neutral')]
    await flush()
    expect(self.asked).toEqual(['speak 1, neutral to smile', 'speak 2, smile to neutral', 'speak 3, neutral to concerned'])
    const worn: FaceMood[] = [self.face.mood()]
    for (const piece of [one, two, three]) {
      piece.start(self.clock)
      worn.push(self.face.mood())
      piece.end()
      // In a pause the face keeps what the next sentence was told it begins in.
      worn.push(self.face.mood())
    }
    expect(worn).toEqual(['neutral', 'smile', 'smile', 'neutral', 'neutral', 'concerned', 'concerned'])
  })

  it('stay for a moment after the last sentence, and then the face is neutral again', async () => {
    const self = await dressed()
    const piece = self.tell('smile')
    await draw(self, 1)
    piece.start(self.clock)
    await go(self.clock, 400)
    piece.end()
    await pass(LINGER_MS - 1)
    expect(self.face.mood()).toBe('smile')
    await pass(1)
    expect(self.face.mood()).toBe('neutral')
  })

  it('go on into a sentence that comes in that moment, and stay until it begins, however long that takes', async () => {
    const self = await dressed()
    const piece = self.tell('smile')
    await draw(self, 1)
    piece.start(self.clock)
    piece.end()
    await pass(LINGER_MS - 200)
    const next = self.tell('concerned')
    await flush()
    expect(self.asked.at(-1)).toBe('speak 2, smile to concerned')
    await pass(10_000)
    expect(self.face.mood()).toBe('smile')
    next.start(self.clock)
    expect(self.face.mood()).toBe('concerned')
  })

  it('end at once when the voice is interrupted', async () => {
    const self = await dressed()
    const piece = self.tell('smile')
    self.tell('smile', () => 'smile')
    await draw(self, 1)
    piece.start(self.clock)
    expect(self.face.mood()).toBe('smile')
    self.face.cancel()
    expect(self.face.mood()).toBe('neutral')
    const next = self.tell('neutral')
    await flush()
    expect(self.asked.at(-1)).toBe('speak 3, neutral to neutral')
    next.end()
  })

  it('show that the voice thinks, but not for a thought that is over at once', async () => {
    const self = await dressed()
    self.face.think(true)
    await pass(THINK_MS - 1)
    expect(self.face.mood()).toBe('neutral')
    self.face.think(false)
    await pass(50)
    self.face.think(true)
    await pass(THINK_MS - 1)
    // Said again with every change of the session; it is the same thought.
    self.face.think(true)
    expect(self.face.mood()).toBe('neutral')
    await pass(1)
    expect(self.face.mood()).toBe('thinking')
    self.face.think(false)
    expect(self.face.mood()).toBe('neutral')
  })

  it('go from thinking into the answer: the face thinks until it begins', async () => {
    const self = await dressed()
    self.face.think(true)
    await pass(THINK_MS + 500)
    const piece = self.tell('smile')
    await flush()
    expect(self.asked).toEqual(['speak 1, thinking to smile'])
    self.face.think(false)
    expect(self.face.mood()).toBe('thinking')
    piece.start(self.clock)
    expect(self.face.mood()).toBe('smile')
  })

  it('do not begin to change any more once a sentence waits, and it is told what is really worn', async () => {
    const self = await dressed()
    self.wears = 'neutral'
    self.face.think(true)
    await pass(THINK_MS + 100)
    // Due, but the other clip is not there yet, so nobody has seen it.
    expect(self.face.mood()).toBe('thinking')
    self.tell('smile')
    expect(self.face.mood()).toBe('neutral')
    await flush()
    expect(self.asked).toEqual(['speak 1, neutral to smile'])
  })

  it('end with the thinking when the sentences that waited are given up', async () => {
    const self = await dressed()
    self.face.think(true)
    await pass(THINK_MS)
    const piece = self.tell('smile')
    self.face.think(false)
    expect(self.face.mood()).toBe('thinking')
    piece.drop()
    expect(self.face.mood()).toBe('neutral')
  })

  it('come with a recorded sound that has a look of its own, and stay with one that has none', async () => {
    const self = await dressed()
    const sound = (mood: FaceMood | undefined): Playing => play(self.face.sound(Promise.resolve(wav()), mood))
    const [laugh, sigh] = [sound('smile'), sound(undefined)]
    await flush()
    const seen = (): FaceMood => self.face.mood()
    expect(seen()).toBe('neutral')
    laugh.start(self.clock)
    expect(seen()).toBe('smile')
    laugh.end()
    expect(seen()).toBe('smile')
    sigh.start(self.clock)
    expect(seen()).toBe('smile')
    sigh.end()
    const piece = self.tell('concerned')
    await draw(self, 1)
    piece.start(self.clock)
    expect(seen()).toBe('concerned')
  })

  it('without a clip are neutral, in the request as on the page', async () => {
    const self = await dressed()
    self.clips = ['smile']
    self.face.think(true)
    await pass(THINK_MS + 100)
    expect(self.face.mood()).toBe('neutral')
    const [one, two] = [self.tell('concerned'), self.tell('smile', () => 'concerned')]
    await flush()
    expect(self.asked).toEqual(['speak 1, neutral to neutral', 'speak 2, neutral to smile'])
    one.start(self.clock)
    expect(self.face.mood()).toBe('neutral')
    one.end()
    two.start(self.clock)
    expect(self.face.mood()).toBe('smile')
  })

  it('whose clip loads while something is said count only afterwards', async () => {
    const self = await dressed()
    self.clips = []
    const one = self.tell('smile')
    self.clips = ['smile']
    const two = self.tell('smile', () => 'smile')
    await flush()
    expect(self.asked).toEqual(['speak 1, neutral to neutral', 'speak 2, neutral to neutral'])
    one.start(self.clock)
    expect(self.face.mood()).toBe('neutral')
    one.end()
    two.start(self.clock)
    two.end()
    self.tell('smile')
    await flush()
    expect(self.asked.at(-1)).toBe('speak 3, neutral to smile')
  })

  it('are told again as they are by then when a face that was not ready is sent what waits', async () => {
    const self = await dressed()
    self.face.think(true)
    await pass(THINK_MS)
    const ahead: { mood: FaceMood | undefined } = { mood: undefined }
    self.say({ state: 'loading', face: WITH })
    const one = self.tell('smile')
    const two = self.tell('concerned', () => ahead.mood)
    ahead.mood = 'smile'
    await flush()
    expect(self.asked).toEqual([])
    self.say({ state: 'ready', face: WITH })
    await flush()
    expect(self.asked).toEqual(['speak 1, thinking to smile', 'speak 2, smile to concerned'])
    // The service went away under them. By now the first has been heard, without a mouth.
    one.start(self.clock)
    self.say({ state: 'loading', face: WITH })
    one.end()
    ahead.mood = undefined
    self.say({ state: 'ready', face: WITH })
    await flush()
    expect(self.asked.at(-1)).toBe('speak 3, smile to concerned')
    expect(self.face.mood()).toBe('smile')
    two.start(self.clock)
    expect(self.face.mood()).toBe('concerned')
  })

  it('begin anew with another drawing, which has no clips yet', async () => {
    const self = await dressed()
    const one = self.tell('smile')
    self.tell('concerned', () => 'smile')
    await flush()
    one.start(self.clock)
    self.face.attach(PLAIN)
    expect(self.face.mood()).toBe('neutral')
    one.end()
    expect(self.face.mood()).toBe('neutral')
  })

  it('are nothing to a face that has none: it is asked for as before, and is always neutral', async () => {
    const self = await dressed({ ...WITH, moods: [] })
    self.clips = []
    self.face.think(true)
    await pass(THINK_MS + 100)
    expect(self.face.mood()).toBe('neutral')
    const piece = self.tell('smile')
    await flush()
    expect(self.asked).toEqual(['speak 1'])
    piece.start(self.clock)
    expect(self.face.mood()).toBe('neutral')
  })

  it('hold back no sound', async () => {
    const self = await dressed()
    const [plain, meant] = [play(self.face.follow(Promise.resolve(wav()))), self.tell('smile')]
    await flush()
    await self.frames(1, 0, 1)
    await self.frames(2, 0, 1)
    expect([plain.heard(), meant.heard()]).toEqual([true, true])
  })
})

describe('what moves the head and the eyes', () => {
  /** A quiet half and a loud half. */
  const swelling = (): ArrayBuffer =>
    encodeWav(Float32Array.from({ length: 16_000 }, (_, at) => Math.sin(at / 8) * (at < 8_000 ? 0.05 : 0.5)), 16_000)

  it('is told how loud its voice is, as the ear has it', async () => {
    const self = await ready()
    expect(self.face.loud()).toBeNull()
    const clock = new Clock()
    clock.outputLatency = 0.2
    const piece = play(self.face.follow(Promise.resolve(swelling())))
    await self.frames(1, 0, 25)
    await flush()
    piece.start(clock)
    const from = clock.currentTime
    const at = (seconds: number): number | null => { clock.currentTime = from + seconds; return self.face.loud() }
    // The sound is heard later than the clock says.
    expect(at(0.6)).toBeLessThan(0.2)
    expect(at(0.9)).toBeGreaterThan(0.9)
    piece.end()
    expect(self.face.loud()).toBeNull()
  })

  it('is told what the face does: a reply goes on in the pauses between its sentences', async () => {
    const self = await ready()
    expect(self.face.doing()).toBe('rest')
    self.face.think(true)
    expect(self.face.doing()).toBe('rest')
    await pass(THINK_MS)
    expect(self.face.doing()).toBe('thinking')
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await self.frames(1, 0, 12)
    piece.start(new Clock())
    self.face.think(false)
    expect(self.face.doing()).toBe('speaking')
    piece.end()
    await pass(400)
    expect(self.face.doing()).toBe('speaking')
    await pass(400)
    expect(self.face.doing()).toBe('rest')
  })

  it('winks for as long as the sentence is heard that it was asked for with, and not in the one after it or once it was cut off', async () => {
    const self = await ready()
    const asked: (() => boolean)[] = []
    self.face.attach({ ...PLAIN, wink: (stands) => { asked.push(stands) } })
    const holds = (): boolean[] => asked.map(stands => stands())
    const clock = new Clock()
    const [one, two] = [1, 1].map(seconds => play(self.face.follow(Promise.resolve(wav(seconds))))) as [Playing, Playing]
    await flush()
    one.start(clock)
    self.face.wink()
    expect(holds()).toEqual([true])
    one.end()
    expect(holds()).toEqual([false])
    two.start(clock)
    self.face.wink()
    expect(holds()).toEqual([false, true])
    self.face.cancel()
    expect(holds()).toEqual([false, false])
  })

  it('has a nod and a wink reach what draws it, and nothing where nothing does or it cannot', async () => {
    const self = await ready()
    const done: string[] = []
    self.face.nod()
    self.face.wink()
    const detach = self.face.attach({ ...PLAIN, nod: () => { done.push('nod') }, wink: () => { done.push('wink') } })
    self.face.nod()
    self.face.wink()
    detach()
    self.face.nod()
    expect(done).toEqual(['nod', 'wink'])
  })
})

describe('pictures in HD', () => {
  /** What was asked about them. */
  const wishes = (self: Rig): string[] => self.asked.filter(line => line.startsWith('hd'))
  /** A face that is up on a stream that can be asked. */
  const open = async (): Promise<Rig & { close: () => void; leave: () => void }> => {
    const self = await ready()
    self.streams.at(-1)?.onOpen()
    return self
  }

  it('are asked for once, and small ones again afterwards', async () => {
    const self = await open()
    expect(wishes(self)).toEqual([])
    self.face.sharpen(true)
    self.face.sharpen(true)
    await flush()
    expect(wishes(self)).toEqual(['hd true'])
    self.face.sharpen(false)
    await flush()
    expect(wishes(self)).toEqual(['hd true', 'hd false'])
  })

  it('are asked for on every new stream for as long as they are wanted, and on none after that', async () => {
    const self = await open()
    self.face.sharpen(true)
    await flush()
    for (let round = 0; round < 2; round += 1) {
      self.streams.pop()?.onEnd(false)
      await pass(10_000)
      expect(self.streams).toHaveLength(1)
      // Not before there is a stream that it could be for.
      expect(wishes(self)).toHaveLength(1 + round)
      self.streams.at(-1)?.onOpen()
      await flush()
      expect(wishes(self)).toHaveLength(2 + round)
    }
    self.face.sharpen(false)
    await flush()
    self.streams.pop()?.onEnd(false)
    await pass(10_000)
    self.streams.at(-1)?.onOpen()
    await flush()
    expect(wishes(self)).toEqual(['hd true', 'hd true', 'hd true', 'hd false'])
  })

  it('are asked for as soon as there is a stream, when they were wanted before', async () => {
    const self = rig()
    self.face.sharpen(true)
    self.face.open()
    await flush()
    self.face.attach(PLAIN)
    self.face.stand()
    expect(wishes(self)).toEqual([])
    self.streams.at(-1)?.onOpen()
    await flush()
    expect(wishes(self)).toEqual(['hd true'])
  })

  it('are asked for one request after the other, so that what is wanted last is what the service has', async () => {
    const self = await open()
    const answers: (() => void)[] = []
    self.sharpened = () => new Promise((resolve) => { answers.push(resolve) })
    self.face.sharpen(true)
    self.face.sharpen(false)
    self.face.sharpen(true)
    self.face.sharpen(false)
    await flush()
    expect(wishes(self)).toEqual(['hd true'])
    answers.shift()?.()
    await flush()
    expect(wishes(self)).toEqual(['hd true', 'hd false'])
    answers.shift()?.()
    await flush()
    expect(wishes(self)).toHaveLength(2)
  })

  it('are not asked for again when the server refuses them or does not know of them, and the speech goes on', async () => {
    const self = await open()
    self.sharpened = () => Promise.reject(new Error('not found'))
    self.face.sharpen(true)
    await flush()
    await pass(5_000)
    expect([wishes(self), self.face.view().noHd]).toEqual([['hd true'], ''])
    const piece = play(self.face.follow(Promise.resolve(wav())))
    await flush()
    await self.frames(1, 0, 1)
    expect(piece.heard()).toBe(true)
  })

  it('that do not come are spoken of only while they are wanted, and until they come', async () => {
    const self = await open()
    const why = 'The PC is busy, so the face is not sharp for now.'
    self.streams.at(-1)?.onHd(why)
    expect(self.face.view().noHd).toBe('')
    self.face.sharpen(true)
    self.streams.at(-1)?.onHd(why)
    expect(self.face.view().noHd).toBe(why)
    self.streams.at(-1)?.onHd('')
    expect(self.face.view().noHd).toBe('')
    self.streams.at(-1)?.onHd(why)
    self.face.sharpen(false)
    expect(self.face.view().noHd).toBe('')
    self.face.sharpen(true)
    self.streams.at(-1)?.onHd(why)
    self.streams.pop()?.onEnd(false)
    expect(self.face.view().noHd).toBe('')
  })
})

describe('the voice of a face', () => {
  const EMMA: FaceInfo = { ...FACE, voice: 'bf_emma' }
  const ADAM: FaceInfo = { ...OTHER, voice: 'am_adam' }

  /** A rig that has faces with voices, of which the first is chosen. */
  const voiced = (shown = true): Rig => {
    const self = rig(shown)
    self.status = { ...self.status, faces: [EMMA, ADAM], selected: EMMA.id }
    return self
  }
  /** Ask for the voice, and tell when it was known. */
  const wanted = (self: Rig): { voice: () => string | undefined } => {
    let voice: string | undefined
    void self.face.voice().then((name) => { voice = name })
    return { voice: () => voice }
  }

  it('is known to the first sentence, which waits for the server to say it', async () => {
    const self = voiced()
    let say = (): void => undefined
    self.host.status = () => new Promise((resolve) => { say = () => { resolve(self.status) } })
    self.face.open()
    const first = wanted(self)
    await pass(VOICE_CAP_MS - 1)
    expect(first.voice()).toBeUndefined()
    say()
    await flush()
    expect(first.voice()).toBe('bf_emma')
  })

  it('holds a sentence up no longer than for so long, and is right from the answer on', async () => {
    const self = voiced()
    let say = (): void => undefined
    self.host.status = () => new Promise((resolve) => { say = () => { resolve(self.status) } })
    self.face.open()
    const first = wanted(self)
    await pass(VOICE_CAP_MS)
    expect(first.voice()).toBe('')
    say()
    await flush()
    expect(await self.face.voice()).toBe('bf_emma')
  })

  it('is asked for once more by a sentence when the server was not there at first', async () => {
    const self = voiced()
    let there = false
    self.host.status = () => {
      self.asked.push('status')
      return there ? Promise.resolve(self.status) : Promise.reject(new Error('refused'))
    }
    self.face.open()
    await flush()
    there = true
    expect(await self.face.voice()).toBe('bf_emma')
    self.asked.length = 0
    expect(await self.face.voice()).toBe('bf_emma')
    expect(self.asked).toEqual([])
  })

  it('is the default one where the server has no faces, or none that is chosen', async () => {
    const bare = rig()
    bare.host.status = () => Promise.reject(new Error('The talking face is not loaded. Restart the app.'))
    bare.face.open()
    expect(await bare.face.voice()).toBe('')
    const none = voiced()
    none.status = { ...none.status, selected: '' }
    none.face.open()
    expect(await none.face.voice()).toBe('')
  })

  it('changes with the face, with what the settings are answered, and with the stream', async () => {
    const self = voiced()
    self.face.open()
    self.face.attach(PLAIN)
    self.face.stand()
    await flush()
    expect(await self.face.voice()).toBe('bf_emma')
    self.face.adopt({ ...self.status, selected: ADAM.id })
    expect(await self.face.voice()).toBe('am_adam')
    self.say({ face: { ...ADAM, voice: 'af_heart' } })
    expect(await self.face.voice()).toBe('af_heart')
    self.say({ face: { ...ADAM, voice: '' } })
    expect(await self.face.voice()).toBe('')
  })

  it('counts while the face is hidden, and is asked for again with each turn, without a stream', async () => {
    const self = voiced(false)
    self.face.open()
    expect(await self.face.voice()).toBe('bf_emma')
    // Another page chooses the other face.
    self.status = { ...self.status, selected: ADAM.id }
    self.asked.length = 0
    self.face.think(true)
    self.face.think(true)
    await flush()
    expect(await self.face.voice()).toBe('am_adam')
    self.face.think(false)
    expect(self.asked).toEqual(['status'])
  })

  it('is not asked for with each turn while the stream tells of it, nor without a session', async () => {
    const self = await ready()
    self.face.think(true)
    self.face.think(false)
    self.close()
    self.face.think(true)
    await flush()
    expect(self.asked).not.toContain('status')
  })

  it('is asked for anew in the next session', async () => {
    const self = voiced(false)
    const close = self.face.open()
    expect(await self.face.voice()).toBe('bf_emma')
    close()
    self.status = { ...self.status, selected: ADAM.id }
    self.face.open()
    expect(await self.face.voice()).toBe('am_adam')
  })
})

describe('what the server says', () => {
  it('is read field by field', () => {
    expect(parseFaceStatus(null)).toEqual({ shown: false, remembers: false, state: 'off', message: '', selected: '', faces: [], preparing: null, problem: '' })
    const status = parseFaceStatus({
      shown: true, state: 'nonsense', selected: 'a', preparing: 40,
      faces: [
        { id: 'a', kind: 'image', width: 768, height: 768, frames: 1, head: { x: 1, y: 2, width: 3, height: 4 }, lids: { x: 1, y: 2, width: 3, height: 4, count: 4 } },
        { id: 'b', width: 'wide' },
      ],
    })
    expect(status).toMatchObject({ shown: true, state: 'off', preparing: 40 })
    expect(status.faces).toHaveLength(1)
    expect(status.faces[0]?.lids?.count).toBe(4)
  })

  it('says of a face whether it can be moved live, and an older server says nothing', () => {
    const face = { id: 'a', kind: 'video', width: 640, height: 640, frames: 3 }
    const { faces } = parseFaceStatus({ faces: [{ ...face, life: true }, face, { ...face, life: 'yes' }] })
    expect(faces.map(one => one.life)).toEqual([true, undefined, undefined])
    expect(faces.map(one => 'life' in one)).toEqual([true, false, false])
  })

  it('is read the same way for HD', () => {
    const lids = { x: 600, y: 900, width: 600, height: 180, count: 4 }
    const { faces } = parseFaceStatus({
      faces: [
        { id: 'a', kind: 'image', width: 640, height: 640, frames: 1, hd: true, hdLids: lids },
        { id: 'b', kind: 'video', width: 640, height: 640, frames: 300, hd: 'yes', hdLids: { x: 1 } },
      ],
    })
    expect(faces.map(({ hd, hdLids }) => [hd, hdLids])).toEqual([[true, lids], [false, undefined]])
  })

  it('has the voice and the effect of each face, and neither from an older server', () => {
    const bare = { kind: 'image', width: 640, height: 640, frames: 1 }
    const { faces } = parseFaceStatus({ faces: [
      { ...bare, id: 'a', voice: 'bf_emma', effect: 'gold' },
      { ...bare, id: 'b' },
      { ...bare, id: 'c', voice: 7, effect: 'lasers' },
    ] })
    expect(faces.map(({ voice, effect }) => [voice, effect])).toEqual([['bf_emma', 'gold'], ['', ''], ['', '']])
  })

  it('is told of a voice or an effect, and only of what is chosen', async () => {
    const sent: string[] = []
    const host = createFaceHost((input, init) => {
      sent.push(`${init?.method ?? 'GET'} ${input as string} ${init?.body as string}`)
      return Promise.resolve(Response.json({ faces: [{ ...FACE, voice: 'bf_emma' }] }))
    })
    expect((await host.look('a', { voice: 'bf_emma' })).faces[0]?.voice).toBe('bf_emma')
    await host.look('a', { effect: '' })
    expect(sent).toEqual(['POST /voice-face/look?double=1&triple=1 {"id":"a","voice":"bf_emma"}', 'POST /voice-face/look?double=1&triple=1 {"id":"a","effect":""}'])
  })

  it('has who each face is, and not from an older server', async () => {
    const { faces } = parseFaceStatus({ faces: [{ ...FACE, persona: 'A captain.' }, { ...FACE, persona: '' }, { ...FACE, persona: undefined }, { ...FACE, persona: 7 }] })
    expect(faces.map(({ persona }) => persona)).toEqual(['A captain.', '', null, null])
    const sent: string[] = []
    const host = createFaceHost((input, init) => {
      sent.push(`${init?.method ?? 'GET'} ${input as string} ${init?.body as string}`)
      return Promise.resolve(Response.json({ faces: [] }))
    })
    await host.look('a', { persona: 'A captain.' })
    expect(sent).toEqual(['POST /voice-face/look?double=1&triple=1 {"id":"a","persona":"A captain."}'])
  })

  it('has what each face is called, with its colour, and neither unless it has both', () => {
    const { faces } = parseFaceStatus({ faces: [
      { ...FACE, name: 'Zoë', colour: '#FF8f45' }, FACE, { ...FACE, name: 'Zoë' }, { ...FACE, name: '', colour: '#ff8f45' }, { ...FACE, name: 'Zoë', colour: 'url(x)' },
    ] })
    expect(faces.map(({ named }) => named)).toEqual([{ name: 'Zoë', colour: '#FF8f45' }, null, null, null, null])
  })

  it('has the HD files under an address of their own, and the small ones where they were', () => {
    expect([faceFile('a', 'idle'), faceFile('a', 'idle', 'smile'), faceFile('a', 'idle', 'smile', true), faceFile('a', 'lids', 'neutral', true)]).toEqual([
      '/voice-face/file?id=a&name=idle', '/voice-face/file?id=a&name=idle&mood=smile',
      '/voice-face/file?id=a&name=idle&mood=smile&hd=1', '/voice-face/file?id=a&name=lids&hd=1',
    ])
  })

  it('comes on the stream: that it is open, how HD stands, and pictures of whichever size', async () => {
    const told: unknown[] = []
    const record = (header: object, body: readonly number[] = []): Uint8Array<ArrayBuffer> => {
      const text = new TextEncoder().encode(JSON.stringify(header))
      const bytes = new Uint8Array(8 + text.length + body.length)
      const lengths = new DataView(bytes.buffer)
      lengths.setUint32(0, text.length, true)
      lengths.setUint32(4, body.length, true)
      bytes.set(text, 8)
      bytes.set(body, 8 + text.length)
      return bytes
    }
    const sent: string[] = []
    let status = 200
    const host = createFaceHost((input, init) => {
      if ((input as string).endsWith('/stream?double=1&triple=1')) {
        return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
          start: (to) => {
            to.enqueue(record({ type: 'hello', stream: 'abc' }))
            to.enqueue(record({ type: 'hd', state: 'loading', message: 'on its way' }))
            to.enqueue(record({ type: 'hd', state: 'ready' }))
            to.enqueue(record({ type: 'frame', job: 1, n: 0, base: 4 }, [1]))
            to.enqueue(record({ type: 'frame', job: 1, n: 1, base: 5, side: 640 }, [2]))
            to.enqueue(record({ type: 'frame', job: 1, n: 2, base: 6, side: 1_920 }, [3]))
            to.enqueue(record({ type: 'frame', job: 1, n: 3, base: 7, side: 640 }, [4]))
            to.enqueue(record({ type: 'hd', state: 'off', why: 'slow', message: 'The PC is busy.' }))
            to.enqueue(record({ type: 'hd', state: 'off', why: '' }))
          },
        })))
      }
      sent.push(`${input as string} ${init?.body as string}`)
      return Promise.resolve(Response.json(status === 200 ? { ok: true } : { error: 'Not from here.' }, { status }))
    })
    const stop = host.stream({
      onOpen: () => { told.push('open') },
      onState: () => undefined,
      onFrame: (job, n, base, jpeg) => { told.push([job, n, base, jpeg[0]]) },
      onDone: () => undefined,
      onHd: (message) => { told.push(message) },
      onEnd: () => undefined,
    })
    await flush()
    expect(told).toEqual(['open', '', '', [1, 0, 4, 1], [1, 1, 5, 2], [1, 2, 6, 3], [1, 3, 7, 4], 'The PC is busy.', ''])
    await host.hd(true)
    expect(sent).toEqual(['/voice-face/hd {"stream":"abc","hd":true}'])
    for (status of [404, 403]) await expect(host.hd(false)).rejects.toThrow('Not from here.')
    stop()
  })

  it('makes the page fetch a clip anew that was put in the place of another', async () => {
    const self = rig()
    self.face.open()
    await flush()
    const face: FaceInfo = { ...FACE, kind: 'video', moods: ['smile'], version: 1 }
    self.say({ face })
    const before = self.face.view().face
    self.say({ face: { ...face } })
    expect(self.face.view().face).toBe(before)
    self.say({ face: { ...face, version: 2 } })
    expect(self.face.view().face).not.toBe(before)
  })

  it('names the stream it is for, and carries a refusal back in its own words', async () => {
    const calls: string[] = []
    const lengths = (header: object): Uint8Array<ArrayBuffer> => {
      const text = new TextEncoder().encode(JSON.stringify(header))
      const bytes = new Uint8Array(8 + text.length)
      new DataView(bytes.buffer).setUint32(0, text.length, true)
      bytes.set(text, 8)
      return bytes
    }
    const host = createFaceHost((input, init) => {
      const url = input as string
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/stream?double=1&triple=1')) {
        const body = new ReadableStream<Uint8Array>({ start: (to) => { to.enqueue(lengths({ type: 'hello', stream: 'abc' })) } })
        return Promise.resolve(new Response(body))
      }
      if (url.includes('faces?')) return Promise.resolve(Response.json({ error: 'This file is too large.' }, { status: 413 }))
      return Promise.resolve(Response.json({ ok: true }, { status: 202 }))
    })
    const nothing = (): void => undefined
    const stop = host.stream({ onOpen: nothing, onState: nothing, onFrame: nothing, onDone: nothing, onHd: nothing, onEnd: nothing })
    await flush()
    expect(await host.speak(4, wav(), undefined)).toBe(true)
    expect(calls.at(-1)).toBe('POST /voice-face/speak?stream=abc&job=4')
    await host.speak(5, wav(), 12, { mood: 'smile', from: 'thinking' })
    expect(calls.at(-1)).toBe('POST /voice-face/speak?stream=abc&job=5&base=12&mood=smile&from=thinking')
    await expect(host.upload(new Blob(['x']))).rejects.toThrow('This file is too large.')
    stop()
  })

  it('leaves no answer unread, which would keep a connection', async () => {
    const answers: Response[] = []
    const host = createFaceHost((input) => {
      const taken = !(input as string).includes('job=2')
      const answer = Response.json(taken ? { ok: true } : { error: 'not ready' }, { status: taken ? 202 : 409 })
      answers.push(answer)
      return Promise.resolve(answer)
    })
    expect(await host.speak(1, wav(), 0)).toBe(true)
    expect(await host.speak(2, wav(), 0)).toBe(false)
    await host.cancel()
    await host.wake()
    await host.status()
    await host.show(false)
    expect(answers.map(answer => answer.bodyUsed)).toEqual([true, true, true, true, true, true])
  })

  it('takes the page itself, which a server without faces answers with, for no face at all', async () => {
    const host = createFaceHost(() => Promise.resolve(new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })))
    await expect(host.status()).rejects.toThrow('The talking face is not loaded. Restart the app.')
  })

  it('tells how long a sound is, whatever stands before its samples', () => {
    expect(wavSeconds(wav(1.25))).toBeCloseTo(1.25, 3)
    expect(wavSeconds(new ArrayBuffer(4))).toBe(0)
    expect(wavSeconds(new TextEncoder().encode('RIFF....WAVEjunkjunkjunk').buffer)).toBe(0)
  })
})
