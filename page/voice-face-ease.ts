/**
 * What the page leaves out around the faces while the computer does not keep up with drawing them, so that the mouth still moves
 * with the voice.
 *
 * On a laptop the browser draws on the small graphics chip in the processor as a rule, however large its other card is, and that chip has
 * little left while the processor is busy with the voice. When a picture of the screen takes too long, those of the mouth that are due
 * meanwhile are never seen.
 *
 * What counts is the time from one picture of the screen to the next while faces are drawn. That grows with everything that is too
 * much. Where it is over {@link SLOW_MS} for two looks in a row, one more step is taken ({@link FaceStep}): what is missed least goes
 * first, and the mouth of whoever speaks is always drawn. After a while the page tries to do without the last step again, and waits
 * twice as long each time that this was too early.
 *
 * HD is one of the things that go first. The mouth in time with the voice always comes before it.
 *
 * The setting has the last word ({@link LipPictures}): with `all` nothing is ever left out, and with `fewer` the first step is always
 * taken, but for HD. That stays until it is measured to be too much, goes before anything else then, and does not come back by itself. A phone's page
 * leaves out nothing.
 *
 * The clock and the setting arrive as arguments; no DOM. The page has the one built at the end of this file.
 */

import { useSyncExternalStore } from 'react'
import { isRemotePage } from './remote-page.ts'
import { pageStorage } from './shell.tsx'
import { faceReport } from './voice-face-report.ts'
import { lipPicturesOf, loadVoiceSettings, subscribeVoiceSettings } from './voice-settings.ts'
import type { LipPictures } from './voice-settings.ts'

/** How much is left out. Each step has what the one before it has as well. */
export type FaceStep = 0 | 1 | 2
/**
 * Nothing drifts over the faces, the glow around whoever talks does not follow the voice, and a face is drawn no more often than there are
 * pictures of it. Where this was measured to be needed, HD goes as well ({@link FaceEase.hd}).
 */
export const PLAIN = 1
/** The heads are not moved live either: a face is its clip, with the mouth. */
export const CALM = 2

/** What each step is, for the log. */
const WORDS: Readonly<Record<FaceStep, string>> = {
  0: 'nothing is left out', 1: 'no effects, no more pictures of a face than there are', 2: 'no live movement either',
}

/** Over how long the time between two pictures of the screen is averaged. */
export const LOOK_MS = 2_000
/** Fewer than 22 pictures a second, and those of the mouth, of which there are 25, are not all seen. */
export const SLOW_MS = 45
/** More is only tried where they come at least this fast. A browser that saves energy shows thirty a second. */
const EASY_MS = 36
/** How often in a row it has to be too slow. */
const SLOW_LOOKS = 2
/** How long to wait before one step less is tried: at first, and at most. */
export const REST_MS = 60_000
const MOST_REST_MS = 960_000
/** After a longer gap no face was drawn meanwhile, or the page was away. */
const AWAY_MS = 1_500

/** How it went during the last look. */
export interface FrameTimes {
  /** From one picture of the screen to the next, on average and at most, in milliseconds. */
  readonly mean: number
  readonly longest: number
}

export interface FaceEaseDeps {
  now(): number
  /** What the user has chosen; undefined on a page that leaves nothing out. */
  wish(): LipPictures | undefined
  /** Told of each change: the step, how it went before it, and a line for the log. */
  onStep(step: FaceStep, times: FrameTimes | null, line: string): void
}

export interface FaceEase {
  /** How much is left out right now. */
  readonly step: () => FaceStep
  /** Whether a face may be drawn in HD. */
  readonly hd: () => boolean
  /** Told of another step, and when HD may be drawn or not any more. */
  readonly subscribe: (listener: () => void) => () => void
  /**
   * A face is drawn in HD from now on, or not any more.
   * @param isOn - whether it is.
   */
  inHd(isOn: boolean): void
  /**
   * The browser is about to draw a picture of the screen, and a face is in it. Said for every face that is drawn, it counts once.
   * @param at - the time that the browser gives for it.
   */
  frame(at: number): void
  /** How it went lately; null while that is not known. */
  readonly times: () => FrameTimes | null
  /** Look again what the user has chosen. */
  refresh(): void
}

/**
 * Build it.
 * @param deps - the clock, the setting and the log.
 * @returns it, with nothing left out but what the setting says.
 */
export function createFaceEase(deps: FaceEaseDeps): FaceEase {
  const listeners = new Set<() => void>()
  /** The step that was measured. The setting can have it be another one. */
  let measured: FaceStep = 0
  let last: number | undefined
  let look = { from: 0, frames: 0, longest: 0 }
  let times: FrameTimes | null = null
  /** How many looks in a row were too slow. The first one after a change says nothing: it has what the change itself took. */
  let slow = 0
  let isFresh = false
  let changedAt = -Infinity
  /** When one step less was tried last, and how long the next try has to wait. */
  let triedAt = -Infinity
  let restMs = REST_MS
  /** Whether a face is drawn in HD, and whether that was too much where fewer pictures are chosen. */
  let isInHd = false
  let wasTooMuch = false

  const wanted = (): FaceStep => {
    const wish = deps.wish()
    if (wish === undefined || wish === 'all') return 0
    return wish === 'fewer' && measured < PLAIN ? PLAIN : measured
  }
  const mayHaveHd = (): boolean => {
    const wish = deps.wish()
    return wish === undefined || wish === 'all' || (measured < PLAIN && !(wish === 'fewer' && wasTooMuch))
  }
  let step = wanted()
  let hd = mayHaveHd()

  /** Have the others hear of another step, and of HD. */
  const tell = (): void => {
    const [next, nextHd] = [wanted(), mayHaveHd()]
    if (next === step && nextHd === hd) return
    step = next
    hd = nextHd
    isFresh = true
    slow = 0
    changedAt = deps.now()
    const speed = times === null ? '' : `, after ${times.mean.toFixed(0)} ms from one picture of the screen to the next (at most ${times.longest.toFixed(0)})`
    deps.onStep(step, times, `voice face: step ${step} of ${CALM}, ${WORDS[step]}${step === PLAIN && !hd ? ', no HD' : ''}${speed}`)
    for (const listener of [...listeners]) listener()
  }

  /** What follows from a look. */
  const judge = ({ mean }: FrameTimes): void => {
    const now = deps.now()
    if (isFresh) {
      isFresh = false
      return
    }
    slow = mean > SLOW_MS ? slow + 1 : 0
    if (slow >= SLOW_LOOKS && step < CALM) {
      restMs = now - triedAt < REST_MS ? Math.min(2 * restMs, MOST_REST_MS) : REST_MS
      // With fewer pictures the first step is taken already, and only HD is left to go. Where that is not drawn, nothing would be won by it.
      const isHdNext = step === PLAIN && hd && isInHd
      if (isHdNext) wasTooMuch = true
      measured = step === 0 || isHdNext ? PLAIN : CALM
      tell()
    } else if (mean < EASY_MS && measured > 0 && now - changedAt >= restMs) {
      triedAt = now
      measured = measured === CALM ? PLAIN : 0
      tell()
    }
  }

  return {
    step: () => step,
    hd: () => hd,
    inHd(isOn: boolean): void {
      if (isOn && !isInHd) isFresh = true
      isInHd = isOn
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    frame(at: number): void {
      if (at === last) return
      const gap = last === undefined ? Infinity : at - last
      last = at
      if (gap > AWAY_MS || gap < 0) {
        look = { from: at, frames: 0, longest: 0 }
        return
      }
      look = { ...look, frames: look.frames + 1, longest: Math.max(look.longest, gap) }
      if (at - look.from < LOOK_MS) return
      times = { mean: (at - look.from) / look.frames, longest: look.longest }
      look = { from: at, frames: 0, longest: 0 }
      const wish = deps.wish()
      if (wish !== undefined && wish !== 'all') judge(times)
    },
    times: () => times,
    refresh(): void {
      // What was too much under one choice is measured anew under the next one.
      if (deps.wish() === 'all') {
        measured = 0
        wasTooMuch = false
      }
      tell()
    },
  }
}

/** What this page leaves out. */
export const faceEase: FaceEase = createFaceEase({
  now: () => performance.now(),
  wish: () => isRemotePage() ? undefined : lipPicturesOf(loadVoiceSettings(pageStorage)),
  onStep: (step, times, line) => {
    console.debug(line)
    faceReport.step(step, times)
  },
})
subscribeVoiceSettings(() => { faceEase.refresh() })

/**
 * Follow what this page leaves out.
 * @returns the step.
 */
export function useFaceEase(): FaceStep {
  return useSyncExternalStore(faceEase.subscribe, faceEase.step)
}
