/**
 * The talking face on a slow line, which is what a phone in Light mode is taken to have.
 *
 * The face as it is otherwise takes 15 to 20 Mbit/s while it speaks, and 20 to 60 MB before that. A mobile line may
 * carry 0.3 Mbit/s and stand still for seconds, and the voice needs it as well. So in Light mode the face is
 * another one, of about a hundredth of that, and all of it gives way to the sound:
 *
 * - It has its calm clip alone, with fewer pixels, which the page fetches piece by piece ({@link loadInPieces}) and never
 *   while a sentence is on its way. The browser keeps it for the next time.
 * - While it speaks only the mouth is sent, twelve times a second and small, and the page lays it over the clip, which
 *   has to be at the very picture that the mouth was drawn on ({@link createLightClip}). Where it is not, the mouth stays
 *   closed rather than beside its place.
 * - No sound is held back for a picture. A sentence goes up to be drawn as it arrives, at an eighth of its size
 *   ({@link packSound}), so on a bad line the first one of a reply is heard for a moment before the mouth moves.
 * - The server sends a picture only when the page has said that those before it have arrived, and where the sound is
 *   ({@link createReceipts}). So none can pile up in front of the next sentence, and none comes that is too late. With
 *   {@link STOCK} of them in hand it says so only once the sentences that are on their way have arrived.
 * - Of several faces each one fetches nothing before those in the places ahead of it have all of their own ({@link createFileOrder}),
 *   so that the first is there as soon as one alone would be. Only the one who talks is sent a mouth; the others play their clips.
 * - What is needed to move the head and the eyes on the page is fetched last of all, once ({@link FileOrder.rest}). The face is
 *   there without it.
 *
 * The clocks, the requests and the clip arrive as arguments; no DOM.
 */

import { compressWav } from './voice-adpcm.ts'
import { FACE_FPS } from './voice-face-frames.ts'
import { NoSuchFile } from './voice-face-host.ts'
import type { FaceInfo, FaceReceipt } from './voice-face-host.ts'
import { samplesOf } from './voice-face-loudness.ts'
import type { MoodClip } from './voice-face-moods.ts'
import { encodeWav } from './voice-local.ts'

/** A sound with at least so many samples a second goes up with half of them: the lips are drawn alike from either. */
const HALVED_FROM = 22_050
/** How many samples the filter reaches to either side, which keeps what half the rate cannot carry from turning into something else. */
const REACH = 15

/** The filter: what each sample counts at that distance. All at an even distance count nothing, except the one in the middle. */
const FILTER = Float32Array.from({ length: REACH + 1 }, (_, off) => {
  if (off % 2 === 0) return off === 0 ? 0.5 : 0
  return Math.sin(Math.PI * off / 2) / (Math.PI * off) * (0.54 + 0.46 * Math.cos(Math.PI * off / (REACH + 1)))
})

/**
 * Make the sound of a sentence small, for the server to draw the mouth from. Nobody hears it.
 * @param wav - the sound.
 * @returns a WAV of 48 kbit/s where it had 384; null for a file that is no such sound.
 */
export function packSound(wav: ArrayBuffer): Uint8Array<ArrayBuffer> | null {
  const sound = samplesOf(wav)
  if (sound === null) return null
  const { samples, rate } = sound
  if (rate < HALVED_FROM) return compressWav(new Uint8Array(encodeWav(samples, rate)))
  const half = Float32Array.from({ length: Math.ceil(samples.length / 2) }, (_, at) => {
    let sum = (samples[at * 2] ?? 0) * (FILTER[0] ?? 0)
    for (let off = 1; off <= REACH; off += 2) sum += ((samples[at * 2 - off] ?? 0) + (samples[at * 2 + off] ?? 0)) * (FILTER[off] ?? 0)
    return sum
  })
  return compressWav(new Uint8Array(encodeWav(half, rate / 2)))
}

/** With so many pictures in hand the mouth can do without more while a sentence is on its way: a second of them. */
export const STOCK = 12
/** After so many new bytes the page says at once what it has. */
const TELL_BYTES = 3_000
/** Fewer are told after this long. */
const TELL_MS = 200

export interface ReceiptsDeps {
  /** What there is to say besides how much has arrived; null while no more pictures are to come. */
  read(): Omit<FaceReceipt, 'got'> | null
  /** Say it. Whether it got there makes no difference here: when it does not, the stream ends. */
  send(receipt: FaceReceipt): Promise<void>
  setTimer(handler: () => void, delayMs: number): number
  clearTimer(id: number): void
}

export interface Receipts {
  /** So many bytes of pictures have arrived. */
  arrived(bytes: number): void
  /** Say how it stands, also when nothing has arrived: a sentence has begun to sound. */
  tell(): void
  /** Another stream begins, or none. */
  reset(): void
}

/**
 * Say to the server what has arrived, one request after the other.
 * @param deps - what there is to say, how it is said, and the timers.
 * @returns the receipts, at the beginning of a stream.
 */
export function createReceipts(deps: ReceiptsDeps): Receipts {
  const begin = (): { got: number; told: number; busy: boolean; again: boolean; timer: number | undefined } =>
    ({ got: 0, told: 0, busy: false, again: false, timer: undefined })
  let stream = begin()

  const tell = async (): Promise<void> => {
    const mine = stream
    if (mine.timer !== undefined) deps.clearTimer(mine.timer)
    mine.timer = undefined
    // What is said next has all of it.
    mine.again = mine.busy
    if (mine.busy) return
    const about = deps.read()
    if (about === null) {
      wait()
      return
    }
    mine.busy = true
    mine.told = mine.got
    await deps.send({ got: mine.got, ...about }).catch(() => undefined)
    mine.busy = false
    if (mine !== stream) return
    if (mine.again) void tell()
    else arrived(0)
  }
  const arrived = (bytes: number): void => {
    stream.got += bytes
    const more = stream.got - stream.told
    if (more >= TELL_BYTES) void tell()
    else if (more > 0 && !stream.busy) wait()
  }
  const wait = (): void => { stream.timer ??= deps.setTimer(() => { void tell() }, TELL_MS) }

  return {
    arrived,
    tell: () => { void tell() },
    reset(): void {
      if (stream.timer !== undefined) deps.clearTimer(stream.timer)
      stream = begin()
    },
  }
}

/** How large the pieces of a clip are. They stay the same, because the browser keeps each under its own address. */
export const PIECE_BYTES = 8_192
/** The most pieces at once, on a line that carries them. */
const MOST_AT_ONCE = 8
/** When pieces take no longer than this, more of them are fetched at once. */
const QUICK_MS = 150
/** The pauses after pieces that did not arrive; the last one after all further ones. */
const PAUSES_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000]

export interface PiecesDeps {
  /** Fetch so many bytes from that one on; fewer come where the file ends. Rejects with {@link NoSuchFile} when there is none. */
  fetch(from: number, bytes: number): Promise<ArrayBuffer>
  /** Resolves when nothing that is more urgent is on the line. */
  free(): Promise<void>
  /** Whether it is wanted no more. */
  gone(): boolean
  pause(ms: number): Promise<void>
  /** Milliseconds on any steady clock. */
  now(): number
}

/**
 * Fetch a file piece by piece, so that whatever is more urgent never waits behind more than one of them. On a quick line there are
 * several at once. A piece that does not arrive is asked for again until it does.
 * @param deps - the requests and the clock.
 * @returns the file, in pieces.
 * @throws when there is no such file, or it is not wanted any more.
 */
export async function loadInPieces(deps: PiecesDeps): Promise<ArrayBuffer[]> {
  const pieces: ArrayBuffer[] = []
  let many = 1
  let failed = 0
  for (;;) {
    await deps.free()
    if (deps.gone()) throw new Error('it is not wanted any more')
    const began = deps.now()
    let some: ArrayBuffer[]
    try {
      some = await Promise.all(Array.from({ length: many }, async (_, at) => deps.fetch((pieces.length + at) * PIECE_BYTES, PIECE_BYTES)))
    } catch (error) {
      if (error instanceof NoSuchFile || deps.gone()) throw error
      many = 1
      await deps.pause(PAUSES_MS[Math.min(failed, PAUSES_MS.length - 1)] ?? 0)
      failed += 1
      continue
    }
    failed = 0
    many = deps.now() - began <= QUICK_MS ? Math.min(MOST_AT_ONCE, many * 2) : 1
    pieces.push(...some)
    if (some.some(({ byteLength }) => byteLength < PIECE_BYTES)) return pieces
  }
}

/** A face, as far as its small files go. */
type LightFace = Pick<FaceInfo, 'id' | 'light'>

export interface FileOrderDeps {
  /** The faces that have files to fetch, by their ids, in the order of their places. */
  readonly faces: () => readonly string[]
  /** How many of them may do that at the same time. Every other one waits for all that are ahead of it. */
  readonly atOnce: number
  /** Calls whenever they are others, or in other places; gives what ends that. */
  readonly subscribe: (listener: () => void) => () => void
}

export interface FileOrder {
  /** Whether a face may fetch something now, which one that has to wait may once those ahead of it have their files, or get none. */
  readonly mayLoad: (id: string) => boolean
  /**
   * Whether the still picture of a face may be shown, which fetches it. What was let through once stays so, whoever loads after
   * that: the browser has it by then.
   */
  readonly mayShow: (face: LightFace) => boolean
  /**
   * Wait until a face may fetch something.
   * @param id - the face.
   * @param signal - ends the wait as well, when the face goes.
   */
  turn(id: string, signal: AbortSignal): Promise<void>
  /**
   * Wait until every face there is has its files, or gets none, for something that can come after them.
   * @param signal - as above.
   */
  rest(signal: AbortSignal): Promise<void>
  /**
   * A face has its files, or gets none.
   * @param id - the face.
   * @returns takes that back, when it is drawn no more.
   */
  served(id: string): () => void
  /** Calls whenever somebody may that could not before, and at other times; gives what ends that. */
  readonly subscribe: (listener: () => void) => () => void
}

/**
 * Have the files of several faces come one after the other. Who is ahead of whom is asked each time, so when two change places in
 * the middle of it, the one that is ahead from then on goes on, and the other one after it from where it was.
 * @param deps - who is in which place.
 * @returns the order.
 */
export function createFileOrder(deps: FileOrderDeps): FileOrder {
  /** The faces that have their files, or get none, once for each time they are drawn. */
  const done = new Set<{ readonly id: string }>()
  const shown = new Set<string>()
  const listeners = new Set<() => void>()
  const tell = (): void => { for (const listener of [...listeners]) listener() }

  const isServed = (id: string): boolean => [...done].some(one => one.id === id)
  const mayLoad = (id: string): boolean => {
    const faces = deps.faces()
    const at = faces.indexOf(id)
    return at < deps.atOnce || faces.slice(0, at).every(isServed)
  }
  const subscribe = (listener: () => void): (() => void) => {
    const stop = deps.subscribe(listener)
    listeners.add(listener)
    return () => {
      stop()
      listeners.delete(listener)
    }
  }

  /** Wait until something holds, or it is not wanted any more. */
  const until = (holds: () => boolean, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
    const look = (): void => {
      if (!signal.aborted && !holds()) return
      stop()
      signal.removeEventListener('abort', look)
      resolve()
    }
    const stop = subscribe(look)
    signal.addEventListener('abort', look)
    look()
  })

  return {
    mayLoad,
    subscribe,
    mayShow: ({ id, light = '' }) => {
      const file = `${id} ${light}`
      if (!shown.has(file) && mayLoad(id)) shown.add(file)
      return shown.has(file)
    },
    turn: (id, signal) => until(() => mayLoad(id), signal),
    rest: signal => until(() => deps.faces().every(isServed), signal),
    served(id: string): () => void {
      const drawn = { id }
      done.add(drawn)
      tell()
      return () => {
        done.delete(drawn)
        tell()
      }
    },
  }
}

/** How far the clip may be from the picture that a mouth was drawn on, in pictures; further away the head is somewhere else. */
const IN_PLACE = 2
/** From how far away the clip is brought there by a leap, which is seen; from less it plays a little faster or slower. */
const LEAP = 30
/** What a leap takes, in pictures, at first; afterwards that is known from the last one. */
const FIRST_LEAP_TAKES = 5
const LONGEST_LEAP_TAKES = 50
/** How long the mouth takes to come or go where the clip gets to its place, or leaves it. */
const TURN_MS = 100
/** A longer time between two steps is a page that was away. */
const LONGEST_STEP_MS = 100

export interface LightClipDeps<I> {
  /** The clip, which plays already. */
  readonly clip: MoodClip<I>
  /** How many pictures it has. */
  readonly length: number
  /** Take the next picture of it to draw from, with its number. */
  readonly put: (image: I, n: number) => void
  readonly now: () => number
}

/**
 * Keep the calm clip in line with the mouth that is laid over it. Unlike under whole pictures, everything the clip does is seen.
 * @param deps - the clip, what draws it, and a clock.
 * @returns goes on to this moment, given the picture of the clip that the speech is at, also between two, and null in silence;
 *   says how much may be seen of the mouth, 0 to 1.
 */
export function createLightClip<I>({ clip, length, put, now }: LightClipDeps<I>): (speech: number | null) => number {
  let shown: number | null = null
  let seen = 0
  let last = now()
  let sentAt: number | null = null
  let takes = FIRST_LEAP_TAKES

  /** How far one place in the clip is ahead of another, the short way round. */
  const ahead = (one: number, other: number): number => {
    const around = ((one - other) % length + length) % length
    return around > length / 2 ? around - length : around
  }

  /** Have it play so that it comes to be where the speech is. */
  const steer = (speech: number): void => {
    if (clip.seeking()) return
    if (sentAt !== null) takes = Math.min(LONGEST_LEAP_TAKES, (now() - sentAt) * FACE_FPS / 1_000)
    sentAt = null
    const off = ahead(clip.at(), speech)
    const far = Math.abs(off)
    if (far > LEAP) {
      sentAt = now()
      clip.play(1)
      clip.seek((speech + takes) % length)
      return
    }
    const by = far > 5 ? 0.5 : far > 1 ? 0.25 : far > 0.3 ? 0.1 : 0
    clip.play(off > 0 ? 1 - by : 1 + by)
  }

  return (speech: number | null): number => {
    const passed = Math.min(now() - last, LONGEST_STEP_MS)
    last = now()
    if (speech === null) clip.play(1)
    else steer(speech)
    const picture = clip.grab()
    if (picture !== null) {
      if (picture.n !== shown) put(picture.image, picture.n)
      shown = picture.n
      picture.close()
    }
    // In silence it stays as it was: the mouth closes by itself.
    if (speech === null) return seen
    const there = shown !== null && Math.abs(ahead(shown, speech)) <= IN_PLACE + 0.5
    seen = Math.max(0, Math.min(1, seen + (there ? passed : -passed) / TURN_MS))
    return seen
  }
}
