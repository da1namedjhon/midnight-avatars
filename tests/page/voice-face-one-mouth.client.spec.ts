// One mouth at a time, over a whole talk. Two pictures of a face laid over each other have two mouths wherever their moods differ,
// so what is checked is all that is drawn from moment to moment, with the real face, the real changes between clips and the real
// stage put together as `VoiceFace.tsx` does it, against clips, a server and a queue that the test plays: that a face at rest, one
// that listens, one that speaks and one that has just spoken shows one picture and never a part of a second; that every change is
// over soon; that the clip under a sentence is in its mood when the mouth closes; and that the service is asked for no mood in part.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FACE_FPS } from '../../page/voice-face-frames.ts'
import type { FaceExpression, FaceHost, FaceInfo, FaceMood, FaceStreamEvents } from '../../page/voice-face-host.ts'
import { CHANGE_MS, createMoodClips } from '../../page/voice-face-moods.ts'
import type { MoodClip } from '../../page/voice-face-moods.ts'
import { startFaceStage } from '../../page/voice-face-stage.ts'
import { createFace, LINGER_MS, THINK_MS } from '../../page/voice-face.ts'
import type { Face, PieceMood } from '../../page/voice-face.ts'
import { encodeWav } from '../../page/voice-local.ts'

const LENGTH = 500
const FRAME_MS = 16
/** The silence between two voices, as the queue has it, and what the service takes for the first picture of a sentence. */
const SILENCE_MS = 300
const DRAWS_MS = 240
const MOODS: readonly FaceMood[] = ['smile', 'thinking', 'concerned', 'surprised', 'amused']

const faceOf = (id: string): FaceInfo => ({
  id, kind: 'video', width: 640, height: 640, frames: LENGTH / 2, head: undefined, lids: undefined, moods: MOODS, version: 0,
  hd: false, hdLids: undefined, voice: '', effect: '', persona: '', named: null, light: '',
})

class Picture { close = (): void => undefined }

/** A clip that plays by the clock of the test, and takes a moment to be sought. */
class Clip implements MoodClip<FaceMood> {
  private place = 0
  private rate = 0
  private since = Date.now()
  private soughtAt = -Infinity
  constructor(readonly mood: FaceMood) {}
  at(): number { return (this.place + (Date.now() - this.since) * FACE_FPS / 1_000 * this.rate) % LENGTH }
  seeking(): boolean { return Date.now() - this.soughtAt < 60 }
  seek(to: number): void { [this.place, this.since, this.soughtAt] = [to, Date.now(), Date.now()] }
  play(rate: number): void { [this.place, this.since, this.rate] = [this.at(), Date.now(), rate] }
  pause(): void { this.play(0) }
  grab(): ReturnType<MoodClip<FaceMood>['grab']> {
    return this.seeking() ? null : { n: Math.floor(this.at()), image: this.mood, close: () => undefined }
  }
}

/** What is seen of a face at one moment. */
interface Seen {
  readonly at: number
  /** How much of the speaking picture shows, and in which mood that is drawn. */
  readonly speaking: number
  readonly said: FaceMood | null
  /** How much shows of each clip under it. */
  readonly clips: Partial<Record<FaceMood, number>>
}

let face: Face<Picture>
/** The page's end of the stream; it is open all along. */
let events: FaceStreamEvents | undefined
let asked: { readonly avatar: string; readonly expression: FaceExpression }[]
let seen: Record<string, Seen[]>
let clock: { currentTime: number; state: string }
let ends: (() => void)[]

const go = async (ms: number): Promise<void> => {
  for (let left = ms; left > 0; left -= FRAME_MS) {
    clock.currentTime += FRAME_MS / 1_000
    await vi.advanceTimersByTimeAsync(FRAME_MS)
  }
}

/** Draw a face as `VoiceFace.tsx` does. */
function draw(id: string): void {
  const acts = face.of(id)
  const neutral = new Clip('neutral')
  neutral.play(1)
  const places: [FaceMood | null, FaceMood | null] = [null, null]
  const moods = createMoodClips<FaceMood>({
    neutral, length: LENGTH, now: () => Date.now(),
    put: (place, image) => { places[place] = image }, empty: (place) => { places[place] = null },
  })
  for (const mood of MOODS) moods.add(mood, new Clip(mood))
  const list: Seen[] = seen[id] = []
  let said: FaceMood | null = null
  const stage = startFaceStage<Picture>({
    due: () => acts.due(),
    busy: () => true,
    changing: () => moods.changing(),
    late: () => moods.late(acts.mood()),
    speech: ({ job }) => { said = asked[job - 1]?.expression.mood ?? null },
    draw: ({ base, speaking }) => {
      moods.step({ mood: acts.mood(), next: acts.next(), speech: base, covered: speaking === 1 })
      const share = moods.share()
      const clips: Partial<Record<FaceMood, number>> = {}
      for (const [mood, much] of [[places[0], 1 - share], [places[1], share]] as const) {
        if (mood !== null && much > 0) clips[mood] = (clips[mood] ?? 0) + much
      }
      list.push({ at: Date.now(), speaking, said: speaking > 0 ? said : null, clips })
    },
    onRest: () => undefined,
    still: () => false,
    now: () => Date.now(),
    random: () => 0.5,
    requestFrame: handler => setTimeout(handler, FRAME_MS) as unknown as number,
    cancelFrame: (handle) => { clearTimeout(handle) },
  })
  ends.push(() => { stage.stop() }, acts.attach({
    wake: () => { stage.wake() }, moods: () => moods.moods(), wears: () => moods.wears(), ready: mood => moods.ready(mood),
    clipAt: inMs => (Math.round(moods.at() + inMs / 1_000 * FACE_FPS) % LENGTH + LENGTH) % LENGTH,
  }))
}

interface Line { readonly by: string; readonly mood: FaceMood; readonly seconds: number }

/**
 * Have lines said one after the other, all of them asked for at once, as the queue does it.
 * @returns when each was heard, from its first sound to its last.
 */
async function talk(lines: readonly Line[]): Promise<{ readonly from: number; readonly to: number }[]> {
  const left = [...lines]
  let last: string | null = null
  const pieces = lines.map((line) => {
    const before = (): Line | undefined => left[left.indexOf(line) - 1]
    const said: PieceMood = {
      mood: line.mood, before: () => before()?.mood, place: () => left.indexOf(line),
      silence: () => { const by = before()?.by ?? last; return by === null || by === line.by ? 0 : SILENCE_MS },
    }
    const piece = face.follow(Promise.resolve(encodeWav(new Float32Array(line.seconds * 16_000).fill(0.3), 16_000)), said, line.by)
    let heard = false
    void piece.wav.then(() => { heard = true })
    return { line, piece, isThere: () => heard }
  })
  const times: { from: number; to: number }[] = []
  for (const { line, piece, isThere } of pieces) {
    if (last !== null && last !== line.by) await go(SILENCE_MS)
    piece.soon?.()
    while (!isThere()) await go(FRAME_MS)
    const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
    left.shift()
    const lead = cue.lead?.(clock) ?? 0
    cue.onStart(clock, clock.currentTime + lead)
    last = line.by
    const from = Date.now() + lead * 1_000
    await go((lead + line.seconds) * 1_000)
    cue.onEnd()
    times.push({ from, to: Date.now() })
  }
  return times
}

/** Whether more than one picture is seen at once under a mouth that does not cover them. */
const isDouble = ({ speaking, clips }: Seen): boolean => speaking < 1 && Object.keys(clips).length > 1
/** For how long each time two pictures were seen at once, in milliseconds. */
function changes(list: readonly Seen[]): number[] {
  const took: number[] = []
  let from: number | null = null
  for (const one of list) {
    if (isDouble(one)) from ??= one.at
    else if (from !== null) {
      took.push(one.at - from)
      from = null
    }
  }
  expect(from, 'a change that never ends').toBeNull()
  return took
}
const when = (id: string, at: number): Seen => seen[id]?.findLast(one => one.at <= at) ?? expect.fail(`nothing drawn of ${id}`)
const only = (mood: FaceMood): Seen['clips'] => ({ [mood]: 1 })

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  events = undefined
  asked = []
  seen = {}
  ends = []
  clock = { currentTime: 0, state: 'running' }
  const host: Partial<FaceHost> = {
    status: () => Promise.resolve({
      shown: true, remembers: false, state: 'ready', message: '', selected: 'eve', faces: [faceOf('eve'), faceOf('una')], preparing: null, problem: '',
    }),
    stream: (sink) => { events = sink; return () => { events = undefined } },
    speak: (job, wav, base = 0, expression = { mood: 'neutral', from: 'neutral' }, avatar = '') => {
      asked.push({ avatar, expression })
      const count = Math.ceil((wav.byteLength - 44) / 2 / 16_000 * FACE_FPS)
      setTimeout(() => {
        const facts = { brow: 0, pose: [0, 0, 0], level: 1 }
        for (let n = 0; n < count; n += 1) events?.onFrame(job, n, (base + n) % LENGTH, new Uint8Array([0]), undefined, facts)
        events?.onDone(job)
      }, DRAWS_MS)
      return Promise.resolve(true)
    },
    cancel: () => Promise.resolve(),
    wake: () => Promise.resolve(),
    hd: () => Promise.resolve(),
  }
  face = createFace<Picture>({
    host: host as FaceHost,
    decode: () => Promise.resolve(new Picture()),
    now: () => Date.now(),
    setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
    clearTimer: (id) => { clearTimeout(id) },
    visible: () => true,
    hasSound: () => true,
      random: () => 0.99,
    log: () => undefined,
  })
  ends.push(face.open(), face.stand(), face.stand(2))
  await go(FRAME_MS)
  const page = events as FaceStreamEvents | undefined ?? expect.fail('no stream')
  page.onOpen()
  page.onState({ shown: true, state: 'ready', message: '', face: faceOf('eve'), second: { face: faceOf('una'), state: 'ready', message: '' } })
  draw('eve')
  draw('una')
  await go(500)
})
afterEach(() => {
  for (const end of ends.reverse()) end()
  vi.useRealTimers()
})

describe('a face that feels something', () => {
  it.each(MOODS)('has one mouth while it says it, before and after that, and so has the one who listens: %s', async (mood) => {
    await go(1_000)
    const [line] = await talk([{ by: 'eve', mood, seconds: 5 }])
    await go(4_000)
    const { from, to } = line ?? expect.fail('nothing was heard')
    // At rest; half a second into the sentence, in the middle and towards its end; and after it, for a moment and for good.
    expect(when('eve', from - 1_000).clips).toEqual(only('neutral'))
    for (const at of [from + 500, from + 2_000, from + 4_000, to - 100]) {
      expect(when('eve', at), `${at - from} ms into it`).toMatchObject({ speaking: 1, said: mood, clips: only(mood) })
    }
    expect(when('eve', to + LINGER_MS - 100)).toMatchObject({ speaking: 0, clips: only(mood) })
    expect(when('eve', to + LINGER_MS + CHANGE_MS + 200)).toMatchObject({ speaking: 0, clips: only('neutral') })
    // Whoever listens stays calm all along.
    expect(seen['una']?.every(({ clips }) => Object.keys(clips).join() === 'neutral')).toBe(true)
    // It comes, and it goes.
    const took = changes(seen['eve'] ?? [])
    expect(took.length).toBeLessThanOrEqual(2)
    expect(Math.max(...took)).toBeLessThanOrEqual(CHANGE_MS + 2 * FRAME_MS)
  })
})

describe('a talk of two', () => {
  const LINES: readonly Line[] = [
    { by: 'eve', mood: 'smile', seconds: 4 }, { by: 'una', mood: 'amused', seconds: 0.8 }, { by: 'eve', mood: 'neutral', seconds: 1 },
    { by: 'eve', mood: 'amused', seconds: 0.4 }, { by: 'eve', mood: 'concerned', seconds: 2.2 }, { by: 'una', mood: 'surprised', seconds: 2 },
    { by: 'una', mood: 'smile', seconds: 0.2 }, { by: 'eve', mood: 'smile', seconds: 1 },
  ]
  /** Everything there is of a talk: a thought, all of the lines, a chuckle, news that is cut off, and a while of nothing. */
  const all = async (): Promise<void> => {
    face.think(true, 'eve')
    await go(THINK_MS + 1_000)
    face.think(false)
    await talk(LINES)
    const sound = face.sound(Promise.resolve(encodeWav(new Float32Array(12_800), 16_000)), 'amused', () => 0, 'una')
      .cue({ onStart: () => undefined, onEnd: () => undefined })
    await go(100)
    sound.onStart(clock, clock.currentTime)
    await go(800)
    sound.onEnd()
    await go(300)
    face.follow(Promise.resolve(encodeWav(new Float32Array(16_000), 16_000)), { mood: 'concerned', before: () => undefined }, 'una')
    await go(350)
    face.cancel()
    await go(6_000)
  }

  it('has no moment with two mouths but the short changes, however the moods come', async () => {
    await all()
    for (const id of ['eve', 'una']) {
      const list = seen[id] ?? []
      const took = changes(list)
      // One can be wanted while another is under way, which is then finished first.
      expect(Math.max(...took), id).toBeLessThanOrEqual(2 * CHANGE_MS + 2 * FRAME_MS)
      expect(took.filter(ms => ms > CHANGE_MS + 2 * FRAME_MS).length, id).toBeLessThanOrEqual(1)
      expect(took.reduce((sum, ms) => sum + ms, 0) / ((list.at(-1)?.at ?? 0) - (list[0]?.at ?? 0)), id).toBeLessThan(0.1)
      expect(list.at(-1)).toMatchObject({ speaking: 0, clips: only('neutral') })
    }
  })

  it('has the clip in the mood of the sentence by the time the mouth closes over it', async () => {
    const times = await talk(LINES)
    for (const [at, { to }] of times.entries()) {
      const { by, mood, seconds } = LINES[at] ?? expect.fail()
      // The next sentence is the same one's, or the clip had no time to come.
      if (LINES[at + 1]?.by === by || seconds < 0.5) continue
      expect(when(by, to + 40).clips, `${by}, ${mood}`).toEqual(only(mood))
    }
  })

  it('asks the service for whole moods only, and to begin on what is seen', async () => {
    await all()
    expect(asked.length).toBeGreaterThan(LINES.length)
    for (const { expression } of asked) expect(Object.keys(expression).sort()).toEqual(['from', 'mood'])
    // Behind the other voice there is time to turn to it; behind a thought or its own voice the service leads over.
    expect(asked.slice(0, LINES.length).map(({ avatar, expression: { from, mood } }) => `${avatar} ${from} ${mood}`)).toEqual([
      'eve thinking smile', 'una amused amused', 'eve neutral neutral', 'eve neutral amused', 'eve amused concerned',
      'una surprised surprised', 'una surprised smile', 'eve smile smile',
    ])
  })
})
