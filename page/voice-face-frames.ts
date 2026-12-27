/**
 * Which picture of the talking face belongs to this moment.
 *
 * The sound is the master. A picture has a number within its sentence piece and is
 * due that many twenty-fifths of a second after the piece began, on the clock of
 * the AudioContext the piece sounds on. Every piece brings its own clock, because
 * the player replaces its context when an output device goes away; the time of one
 * says nothing about another, and a closed one is the end of its piece.
 *
 * Where speech begins, the mouth may open before the sound ({@link Opening.lead}):
 * the first picture is then due for that long before the sound is heard. From the
 * moment it is heard, the numbers follow the sound alone.
 *
 * A picture that comes late is dropped, never shown late. When none is there the
 * last one is held for a moment, and after that there is nothing to show, which
 * closes the mouth. The same happens when the clock stands still under a piece:
 * a face must not stay frozen in the middle of a word that nobody hears.
 *
 * In Light mode a picture is only the mouth, and there is every second one at most, fewer on a bad
 * line. The last one may stand in for longer then, and how far the sound is past it is said with it.
 *
 * On a computer that does not keep up the service draws every second to fourth picture. The numbers have gaps then, so one stands in
 * for longer as well, and one that comes a little late is still shown until the next is due.
 *
 * Pictures wait as JPEGs and are decoded only shortly before they are due, or a
 * long sentence would take gigabytes. That is sooner where the page looks seldom or the browser takes long to decode, as it does with
 * too much to draw: otherwise none would ever be ready at the moment somebody looks. The decoder arrives as an argument; no DOM.
 *
 * What became of the pictures of each piece is counted ({@link FaceTally}).
 */

import type { FacePatch, FaceFacts } from './voice-face-host.ts'

/** Pictures a second, as the service draws them. */
export const FACE_FPS = 25
/** How many pictures the last one may stand in for: 200 ms. */
const HOLD = 5
/** The same where one is only the mouth, or not every one is drawn: 320 ms, which is four of the first, and two of the rarest. */
const LONG_HOLD = 8
/** How many are decoded ahead of the one that is due, and how many at most where that is not soon enough. */
const AHEAD = 6
const MOST_AHEAD = 20
/** How long the clock may stand still under a piece. */
const STALL_MS = 200

/** The part of an `AudioContext` that tells what is heard at this moment. */
export interface SoundClock {
  readonly currentTime: number
  readonly state: string
  /** How long a sound takes from the clock to the ear, in seconds; a wireless headset makes it large. */
  readonly outputLatency?: number
}

/** A decoded picture. */
export interface FacePicture {
  close(): void
}

/** The picture to draw now. */
export interface DueFrame<P> {
  readonly picture: P
  readonly job: number
  readonly n: number
  /** The picture of the clip it was drawn on. */
  readonly base: number
  /** For a picture that is only the mouth: where it belongs, and how many pictures the sound is past it, also between two. */
  readonly mouth?: { readonly patch: FacePatch; readonly past: number }
  /** What else came with it. Nothing here reads that. */
  readonly facts?: FaceFacts
}

interface Frame<P> {
  readonly base: number
  readonly patch: FacePatch | undefined
  readonly facts: FaceFacts | undefined
  jpeg: Uint8Array<ArrayBuffer> | null
  picture: P | null
  /** Whether it has been shown. */
  seen: boolean
}

/** What became of the pictures of a piece that was heard. */
export interface FaceTally {
  readonly job: number
  /** When the first one arrived, on the page's clock; undefined when none has. */
  readonly cameAt: number | undefined
  /** How many arrived, how many of them were decoded while they could still be shown, and how many were shown. */
  readonly came: number
  readonly decoded: number
  readonly shown: number
  /** How many were let go of unseen, because their moment had passed. */
  readonly late: number
  /** How often the page looked while it was heard, and how often there was nothing to show then. */
  readonly looks: number
  readonly blank: number
}

/** What is different for a piece that begins with the mouth at rest. */
export interface Opening {
  /** For how long before the sound is heard the first picture is due, in seconds. */
  readonly lead: number
  /**
   * Called once: when a picture is due for the first time, or when the piece is let go before that.
   * @param heard - how long the sound had been heard by then, in seconds, below 0 before
   *   it is; null when no picture was due.
   * @param cameAt - when the piece's first picture arrived, on the page's clock; undefined when none has.
   */
  onMouth(heard: number | null, cameAt: number | undefined): void
}

interface Piece<P> {
  readonly job: number
  readonly frames: Map<number, Frame<P>>
  /** How many pictures its last one may stand in for. */
  hold: number
  /** Whether not every picture of it is drawn. */
  sparse: boolean
  /** The number of the last one that arrived. */
  newest: number
  /** Which picture was due when the page last looked, and how many go by from one look to the next. */
  at: number | undefined
  stride: number
  readonly tally: { came: number; decoded: number; shown: number; late: number; looks: number; blank: number }
  /** Called once, when the first picture can be drawn or the piece is let go. */
  onReady: (() => void) | null
  sound: { readonly clock: SoundClock; readonly startsAt: number; readonly seconds: number; readonly lead: number } | null
  /** When its first picture arrived. */
  cameAt: number | undefined
  /** The picture of the clip that its very first one was drawn on, once that has arrived. */
  from: number | undefined
  /** Null once {@link Opening.onMouth} was called, and for a piece that follows another directly. */
  opening: Opening | null
}

export interface FaceFramesDeps<P> {
  /** Decode one JPEG. */
  decode(jpeg: Uint8Array<ArrayBuffer>): Promise<P>
  /** Milliseconds on any steady clock, for how long the sound's own clock stands still and when pictures arrive. */
  now(): number
  /** Told once of each piece that was on the speaker, when it is let go. */
  onOver?(tally: FaceTally): void
}

export interface FaceFrames<P> {
  /**
   * Expect the pictures of a piece.
   * @param job - its number.
   * @param onReady - called once: when its first picture can be drawn, or when it is let go before that.
   */
  open(job: number, onReady: () => void): void
  /** Take a picture; one of a piece that is not expected is dropped. */
  add(job: number, n: number, base: number, jpeg: Uint8Array<ArrayBuffer>, patch?: FacePatch, facts?: FaceFacts): void
  /** Whether the very first picture of a piece can be drawn. */
  canOpen(job: number): boolean
  /** The picture of the clip that the very first one of a piece was drawn on; undefined until that has arrived. */
  drawnFrom(job: number): number | undefined
  /**
   * A piece is on the speaker.
   * @param job - its number.
   * @param clock - the clock it sounds on.
   * @param seconds - how long it is.
   * @param startsAt - when its sound begins on that clock; now, when left out.
   * @param opening - given when the mouth is at rest.
   */
  start(job: number, clock: SoundClock, seconds: number, startsAt?: number, opening?: Opening): void
  /** Let one piece go, whatever became of it. */
  drop(job: number): void
  /** Let everything go. */
  clear(): void
  /** Whether any piece is expected or sounding. */
  busy(): boolean
  /** Whether this piece is, which it no longer is once it was dropped. */
  expects(job: number): boolean
  /** How many pictures are here whose time has not passed. */
  stock(): number
  /** The piece that sounds, and which of its pictures belongs to this moment, below 0 before it is heard; null while none does. */
  sounds(): { readonly job: number; readonly n: number } | null
  /**
   * The picture for this moment, or null when the face is not speaking. The
   * picture is owned here and stays valid until the next call.
   */
  due(): DueFrame<P> | null
}

/**
 * Build the schedule.
 * @param deps - the decoder and a clock.
 * @returns the schedule, empty.
 */
export function createFaceFrames<P extends FacePicture>(deps: FaceFramesDeps<P>): FaceFrames<P> {
  const pieces = new Map<number, Piece<P>>()
  /** The piece that sounds, if any. */
  let sounding: Piece<P> | null = null
  /** The sound's clock when it last moved, and when that was. */
  let moved = { time: 0, at: 0 }
  /** How long the browser takes to decode one, in milliseconds: the longest of late. */
  let decodeMs = 0

  const forget = (piece: Piece<P>, n: number): void => {
    piece.frames.get(n)?.picture?.close()
    piece.frames.delete(n)
  }

  /** How long a piece has been heard, in seconds, below 0 before it is. */
  const heardOf = ({ clock, startsAt }: NonNullable<Piece<P>['sound']>): number => clock.currentTime - startsAt - (clock.outputLatency ?? 0)

  const ready = (piece: Piece<P>): void => {
    piece.onReady?.()
    piece.onReady = null
  }

  const mouth = (piece: Piece<P>, heard: number | null): void => {
    piece.opening?.onMouth(heard, piece.cameAt)
    piece.opening = null
  }

  const drop = (job: number): void => {
    const piece = pieces.get(job)
    if (piece === undefined) return
    pieces.delete(job)
    if (sounding === piece) sounding = null
    for (const n of [...piece.frames.keys()]) forget(piece, n)
    ready(piece)
    mouth(piece, null)
    if (piece.sound !== null) deps.onOver?.({ job, cameAt: piece.cameAt, ...piece.tally })
  }

  /** How many are decoded ahead: what goes by until the next look, and while one is decoded, on top of what it is where both are quick. */
  const aheadOf = ({ stride }: Piece<P>): number =>
    Math.min(MOST_AHEAD, AHEAD + Math.max(0, stride - 1) + Math.max(0, Math.ceil(decodeMs * FACE_FPS / 1_000) - 1))

  /** Decode what is due soon. */
  const prepare = (piece: Piece<P>, from: number, to = from + aheadOf(piece)): void => {
    for (let n = from; n < to; n += 1) {
      const frame = piece.frames.get(n)
      const jpeg = frame?.jpeg
      if (frame === undefined || jpeg == null) continue
      frame.jpeg = null
      const askedAt = deps.now()
      deps.decode(jpeg).then((picture) => {
        decodeMs = Math.max(deps.now() - askedAt, decodeMs * 0.9)
        // Let go, or passed over, while it was decoded.
        if (pieces.get(piece.job) !== piece || piece.frames.get(n) !== frame) {
          picture.close()
          return
        }
        frame.picture = picture
        piece.tally.decoded += 1
        ready(piece)
      }, () => { piece.frames.delete(n) })
    }
  }

  return {
    open(job: number, onReady: () => void): void {
      pieces.set(job, {
        job, frames: new Map(), hold: HOLD, sparse: false, newest: -1, at: undefined, stride: 0, onReady, sound: null, cameAt: undefined,
        from: undefined, opening: null, tally: { came: 0, decoded: 0, shown: 0, late: 0, looks: 0, blank: 0 },
      })
    },
    add(job: number, n: number, base: number, jpeg: Uint8Array<ArrayBuffer>, patch?: FacePatch, facts?: FaceFacts): void {
      const piece = pieces.get(job)
      if (piece === undefined) return
      piece.cameAt ??= deps.now()
      if (n === 0) piece.from = base
      if (patch === undefined && n > piece.newest + 1) piece.sparse = true
      if (patch !== undefined || piece.sparse) piece.hold = LONG_HOLD
      piece.newest = n
      piece.tally.came += 1
      piece.frames.set(n, { base, patch, facts, jpeg, picture: null, seen: false })
      if (piece.sound === null) prepare(piece, 0)
    },
    canOpen: job => pieces.get(job)?.frames.get(0)?.picture != null,
    drawnFrom: job => pieces.get(job)?.from,
    start(job: number, clock: SoundClock, seconds: number, startsAt = clock.currentTime, opening?: Opening): void {
      const piece = pieces.get(job)
      if (piece === undefined) {
        opening?.onMouth(null, undefined)
        return
      }
      piece.sound = { clock, startsAt, seconds, lead: opening?.lead ?? 0 }
      piece.opening = opening ?? null
      sounding = piece
      moved = { time: clock.currentTime, at: deps.now() }
    },
    drop,
    clear(): void {
      for (const job of [...pieces.keys()]) drop(job)
    },
    busy: () => pieces.size > 0,
    expects: job => pieces.has(job),
    stock: () => [...pieces.values()].reduce((sum, { frames }) => sum + frames.size, 0),
    sounds: () => sounding?.sound == null ? null : { job: sounding.job, n: Math.floor(heardOf(sounding.sound) * FACE_FPS) },
    due(): DueFrame<P> | null {
      const piece = sounding
      if (piece?.sound == null) return null
      const { hold } = piece
      const { clock, seconds, lead } = piece.sound
      const heard = heardOf(piece.sound)
      // Its output died, or it has been heard to its end though nobody has said so.
      if (clock.state === 'closed' || heard >= seconds) {
        drop(piece.job)
        return null
      }
      if (clock.currentTime !== moved.time) moved = { time: clock.currentTime, at: deps.now() }
      const stalled = deps.now() - moved.at > STALL_MS
      const at = heard < 0 && heard >= -lead ? 0 : Math.floor(heard * FACE_FPS)
      piece.stride = Math.max(at - (piece.at ?? at), piece.stride - 1)
      piece.at = at
      let found: DueFrame<P> | null = null
      /** The last one there is whose moment has come, decoded or not. */
      let last: number | undefined
      // The numbers are in order of arrival, which is their own.
      for (const [n, { picture, base, patch, facts }] of piece.frames) {
        if (n > at) break
        if (n >= at - hold) last = n
        if (picture === null || n < at - hold) continue
        found = {
          picture, job: piece.job, n, base,
          ...patch === undefined ? {} : { mouth: { patch, past: Math.max(0, heard * FACE_FPS - n) } },
          ...facts === undefined ? {} : { facts },
        }
      }
      const { tally } = piece
      if (heard >= 0) {
        tally.looks += 1
        if (found === null) tally.blank += 1
      }
      const shown = found === null ? undefined : piece.frames.get(found.n)
      if (shown?.seen === false) {
        shown.seen = true
        tally.shown += 1
      }
      for (const [n, { seen }] of [...piece.frames]) {
        if (n >= (found?.n ?? at - hold)) break
        if (!seen) tally.late += 1
        forget(piece, n)
      }
      const from = Math.max(0, at)
      prepare(piece, piece.sparse && last !== undefined ? Math.min(last, from) : from, from + aheadOf(piece))
      if (stalled) return null
      if (found !== null) mouth(piece, heard)
      return found
    },
  }
}
