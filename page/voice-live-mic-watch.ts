/**
 * Noticing that the microphone of a live session has gone dead without a word, and
 * bringing it back.
 *
 * A device that goes away ends its track, which is `voice-live-mic-return.ts`'s to see
 * to. This is for the other case, which the iPhone knows: the track is still there, but
 * the browser has muted it, or has stopped the audio context that reads it. Of the four
 * signs, three say for certain that nobody is heard: the track is muted, the context does
 * not run, or no frames arrive. The fourth is that every sample is exactly 0, as a muted
 * track reads on the iPhone. A microphone in a quiet room is never that quiet, but one that shuts
 * itself off between words is, so this counts for {@link SUSPECT_MS} after another face was
 * chosen only, which is when the user's microphone was lost, and never for a microphone
 * that has been that quiet before and gone on by itself.
 *
 * What helps is tried from the mildest on: resuming the context, muting and unmuting the
 * track, and opening the device again. The device is opened {@link MAX_OPENS} times at
 * most for one death, and {@link MAX_RECENT_OPENS} times in {@link RECENT_MS}; then the
 * user is told, and it is only watched. Nothing is done while nobody sees the page or
 * while the user has it muted, which begins the count anew.
 *
 * A sign has to last before it counts as a death, because the browser often gives the microphone back
 * in a moment. But the phone does this in the middle of a talk, and what is said meanwhile is lost. So there
 * ({@link MicWatchDeps.quick}) the context is resumed as soon as the browser says that the track is muted or the
 * context stopped. That is harmless: it does not ask, makes no sound, stops no other one and does not undo a
 * mute of the user's, and nothing is shown of it. The phone may refuse as long as something else needs its sound, so it
 * is done again every {@link RESUME_EVERY_MS}. Everything else can be heard or seen, and waits as it does on the PC.
 *
 * Safari has a microphone button of its own, and a track that was muted with that looks like
 * one that iOS has muted. Opening the device would undo the user's choice there, so for a muted track
 * it is opened only in the {@link SUSPECT_MS} after another face was chosen, or after the user
 * unmuted the microphone here or came back to the page ({@link MicWatch.again}), which says that
 * they want to be heard.
 *
 * The browser and the clock arrive as arguments, so the module loads without a page.
 */

/** How often to look. */
export const MIC_LOOK_MS = 500
/** The same where a moment without it matters ({@link MicWatchDeps.quick}). */
export const MIC_QUICK_LOOK_MS = 100
/** After a look that comes this late the page itself has stood still, and with it the frames. */
const LATE_LOOK_MS = 1_500
/** No frames for this long is a sign; they come every 32 ms. */
const NO_FRAMES_MS = 1_000
/** Nothing but zeros for this long is one. */
const ZEROS_MS = 2_500
/** How long a sign has to last before it is a death. */
const LASTING_MS = 1_000
/** At the soonest, how long after one quick resume the next one comes, also when the microphone was back in between. */
const RESUME_EVERY_MS = 500
/** Shorter than this, it is as if it had never been gone. */
export const MOMENT_MS = 300
/**
 * For how long after another face was chosen zeros are a sign, and a muted track an accident.
 * Its clips load one after the other, and a phone takes a while for them.
 */
export const SUSPECT_MS = 60_000
/** Zeros for this long that end by themselves are this microphone's way of being quiet. */
const GATED_MS = 1_000
/** How long a mild step has to show that it helped. */
const STEP_MS = 1_000
/** The same for a device that has just been opened again. */
const OPENED_MS = 4_000
export const MAX_OPENS = 2
export const MAX_RECENT_OPENS = 3
export const RECENT_MS = 300_000

/**
 * The signs, by the numbers they have in the host's record. The last two are not seen here, because the
 * microphone is well then: working on a frame failed, and the page could not keep up with the frames.
 */
export const MIC_WHY = { muted: 1, context: 2, frames: 3, zeros: 4, fault: 5, behind: 6 } as const
/** The last thing done before it came back, likewise. `not` says that it had not when it was given up. */
export const MIC_HOW = { not: 0, itself: 1, resumed: 2, flipped: 3, opened: 4 } as const

/** What shows that a microphone is dead. */
export type MicSign = Exclude<keyof typeof MIC_WHY, 'fault' | 'behind'>
type Step = Exclude<keyof typeof MIC_HOW, 'not'>

/** One death of the microphone in numbers, for the host's record. */
export interface MicDeath {
  /** One of {@link MIC_WHY}. */
  readonly why: number
  /** One of {@link MIC_HOW}. */
  readonly how: number
  /** How long it was dead, in ms. */
  readonly dead: number
  /** How long before that another face was chosen, in ms, below 0 when it was after; absent when none was. */
  readonly face?: number
}

/** What the browser says of the microphone. */
export interface MicHealth {
  /** The browser has muted the track, which the user's own mute does not do. */
  readonly muted: boolean
  /** The audio context that reads it runs. */
  readonly running: boolean
}

export interface MicWatchDeps {
  /** Whether the context is resumed as soon as the browser says that nobody is heard, and not only once that has lasted. */
  readonly quick: boolean
  /** Whether the user has muted it. It is left alone then. */
  mutedByUser(): boolean
  /**
   * Ask the browser.
   * @returns how the microphone stands, or null while it is not to be touched for another reason: there is none, or nobody sees the page.
   */
  health(): MicHealth | null
  /** Have the context go on. */
  resume(): void
  /** Mute the track and unmute it, as the user would. */
  flip(): void
  /**
   * Open the device again. Must settle, and must not reject.
   * @param why - what shows that it is dead.
   * @returns whether what was opened is in use now.
   */
  open(why: MicSign): Promise<boolean>
  /** Nobody is heard any more. */
  onDead(): void
  /**
   * The browser had taken it away for longer than {@link MOMENT_MS} and it is back. Told only where it is {@link MicWatchDeps.quick}.
   * @param from - since when it was gone.
   * @param until - when it was back.
   */
  onBack(from: number, until: number): void
  /**
   * Everything has been tried, or there is no need to say so any more.
   * @param on - true for the first.
   */
  onHelpless(on: boolean): void
  /** One line for the host's record. */
  record(line: MicDeath): void
  now(): number
  setTimer(handler: () => void, everyMs: number): number
  clearTimer(id: number): void
}

export interface MicWatch {
  /** The microphone has delivered a frame. */
  frame(samples: Float32Array): void
  /** The browser has muted the track or unmuted it: look now. */
  changed(): void
  /** Another face was chosen, after which a microphone without a sound may be a dead one. */
  suspect(): void
  /**
   * The user is there and wants to be heard: a muted track is an accident for {@link SUSPECT_MS},
   * and a microphone that was given up is tried again.
   */
  again(): void
  /** End the watch. A microphone that is dead right now is recorded as one that did not come back. */
  stop(): void
}

/** A sign that is there and has not lasted yet. */
interface Hole {
  readonly why: MicSign
  readonly since: number
}

/** A microphone that is dead right now. */
interface Death {
  readonly why: MicSign
  readonly since: number
  /** The last thing done, and when. */
  step: Step
  at: number
  /** When the next one is due. */
  next: number
  opens: number
  /** Everything has been tried. */
  helpless: boolean
}

/**
 * Watch the microphone of a session.
 * @param deps - the microphone, what can be done to it, and the clock.
 * @returns what it has to be told.
 */
export function watchMic(deps: MicWatchDeps): MicWatch {
  let lookedAt = deps.now()
  /** Nothing before this counts as missing. */
  let from = lookedAt
  let frameAt = from
  let soundAt = from
  /** When another face was chosen last; null when none was. */
  let faceAt: number | null = null
  let suspectUntil = -Infinity
  /** Before this a muted track is not taken for the user's own doing in the browser. */
  let accidentUntil = -Infinity
  /** It has been without a sound before and gone on by itself. */
  let isGated = false
  let hole: Hole | null = null
  let death: Death | null = null
  /** When it was last resumed without waiting for a death. */
  let resumedAt = -Infinity
  /** When the device was opened again. */
  let opens: number[] = []
  let opening = false
  let stopped = false

  const signOf = ({ muted, running }: MicHealth, now: number): MicSign | null => {
    if (muted) return 'muted'
    if (!running) return 'context'
    if (now - Math.max(frameAt, from) >= NO_FRAMES_MS) return 'frames'
    const quietFrom = Math.max(soundAt, from, faceAt ?? 0)
    return now < suspectUntil && !isGated && now - quietFrom >= ZEROS_MS ? 'zeros' : null
  }

  /** Whether the browser itself says that nobody is heard. */
  const isTaken = (sign: MicSign): boolean => sign === 'muted' || sign === 'context'

  const report = ({ why, since }: Hole, how: keyof typeof MIC_HOW): void => {
    deps.record({
      why: MIC_WHY[why],
      how: MIC_HOW[how],
      dead: Math.round(deps.now() - since),
      ...faceAt === null ? {} : { face: Math.round(since - faceAt) },
    })
  }

  /** It is heard again. */
  const cameBack = (gone: Hole, how: Step, now: number): void => {
    report(gone, how)
    if (deps.quick && isTaken(gone.why)) deps.onBack(gone.since, now)
  }

  /** It is not to be touched now; whatever is found afterwards is found anew. */
  const rest = (now: number): void => {
    from = now
    hole = null
    if (death === null) return
    if (death.helpless) deps.onHelpless(false)
    else report(death, 'not')
    death = null
  }

  const openAgain = async (dead: Death): Promise<void> => {
    opening = true
    dead.opens += 1
    const isOpen = await deps.open(dead.why)
    opening = false
    const now = deps.now()
    from = now
    dead.at = now
    dead.next = now + OPENED_MS
    if (!isOpen) return
    dead.step = 'opened'
    isGated = false
  }

  /** Do the next thing that may help. */
  const help = (dead: Death, now: number): void => {
    dead.at = now
    dead.next = now + STEP_MS
    if (dead.step === 'itself') {
      dead.step = 'resumed'
      deps.resume()
      return
    }
    if (dead.step === 'resumed') {
      dead.step = 'flipped'
      deps.flip()
      return
    }
    opens = opens.filter(at => now - at < RECENT_MS)
    const mayOpen = dead.why !== 'muted' || dead.since < accidentUntil
    if (mayOpen && dead.opens < MAX_OPENS && opens.length < MAX_RECENT_OPENS) {
      opens.push(now)
      void openAgain(dead)
      return
    }
    dead.helpless = true
    // What brings it back from here on is not this.
    dead.step = 'itself'
    report(dead, 'not')
    deps.onHelpless(true)
  }

  /** Whether it is heard again since the last thing that was done. A device that has just been opened may be quiet. */
  const isBack = ({ why, step, at }: Death, sign: MicSign | null): boolean =>
    sign === null && (why === 'zeros' && step !== 'opened' ? soundAt : frameAt) > at

  const look = (): void => {
    const now = deps.now()
    const isLate = now - lookedAt >= LATE_LOOK_MS
    lookedAt = now
    if (opening) return
    const isMuted = deps.mutedByUser()
    if (isMuted) {
      opens = []
      accidentUntil = now + SUSPECT_MS
    }
    const health = isMuted ? null : deps.health()
    if (health === null) {
      rest(now)
      return
    }
    // The frames of that time are still on their way.
    if (isLate) from = now
    const sign = signOf(health, now)
    if (death !== null) {
      if (isBack(death, sign)) {
        cameBack(death, death.step, now)
        if (death.helpless) deps.onHelpless(false)
        death = null
        hole = null
      } else if (!death.helpless && now >= death.next) {
        help(death, now)
      }
      return
    }
    if (sign === null) {
      // On the PC nothing was done about it.
      if (deps.quick && hole !== null && isTaken(hole.why) && now - hole.since >= MOMENT_MS) {
        cameBack(hole, resumedAt >= hole.since ? 'resumed' : 'itself', now)
      }
      hole = null
      return
    }
    hole ??= { why: sign, since: now }
    if (now - hole.since < LASTING_MS) {
      if (deps.quick && isTaken(sign) && now - resumedAt >= RESUME_EVERY_MS) {
        resumedAt = now
        deps.resume()
      }
      return
    }
    const since = sign === 'frames' ? Math.max(frameAt, from) : sign === 'zeros' ? Math.max(soundAt, from) : hole.since
    death = { why: sign, since, step: 'itself', at: now, next: now, opens: 0, helpless: false }
    // Once for each face: what is still without a sound after that is quiet.
    if (sign === 'zeros') suspectUntil = -Infinity
    deps.onDead()
    help(death, now)
  }

  const timer = deps.setTimer(look, deps.quick ? MIC_QUICK_LOOK_MS : MIC_LOOK_MS)
  return {
    frame(samples: Float32Array): void {
      const now = deps.now()
      frameAt = now
      if (samples.every(one => one === 0)) return
      if (death === null && hole === null && now >= suspectUntil && now - Math.max(soundAt, from) >= GATED_MS) isGated = true
      soundAt = now
    },
    changed(): void {
      if (!stopped) look()
    },
    suspect(): void {
      faceAt = deps.now()
      suspectUntil = faceAt + SUSPECT_MS
      accidentUntil = suspectUntil
    },
    again(): void {
      const now = deps.now()
      accidentUntil = now + SUSPECT_MS
      if (death?.helpless !== true) return
      opens = []
      death.opens = 0
      death.next = now
      death.helpless = false
      deps.onHelpless(false)
    },
    stop(): void {
      if (stopped) return
      stopped = true
      deps.clearTimer(timer)
      // The page's part is over, and the line can still go with the word of that.
      if (death !== null && !death.helpless) report(death, 'not')
      death = null
    },
  }
}
