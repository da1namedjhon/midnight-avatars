/**
 * The lip report: what became of the pictures of the last sentences, and what the page left out, as text for whoever looks into lips
 * that do not move. It is all numbers. There is no word of what was said in it, and no name.
 *
 * It is kept in the page's memory alone and gone with the page. It goes nowhere: the user copies it, and decides who gets it
 * (`VoiceFaceLips.tsx`).
 */

import type { FaceStep, FrameTimes } from './voice-face-ease.ts'
import type { FaceView, SentenceRecord } from './voice-face.ts'
import type { LipPictures } from './voice-settings.ts'

/** How many sentences are kept, and how many changes of the page's step. */
const SENTENCES = 30
const STEPS = 20

/** What the report says of the page as it is now. */
export interface ReportHead {
  /** What is chosen for the pictures of the lips. */
  readonly pictures: LipPictures
  /** The name of the graphics chip, or '' when the browser does not say. */
  readonly chip: string
  readonly view: Pick<FaceView, 'state' | 'facts' | 'second' | 'third'>
  /** Whether the faces have the page or the desktop to themselves. */
  readonly full: 'page' | 'desktop' | undefined
  /** How much the page leaves out, and how long a picture of the screen takes. */
  readonly step: FaceStep
  readonly times: FrameTimes | null
}

export interface FaceReport {
  /** Note a sentence that was heard. */
  sentence(record: SentenceRecord): void
  /** Note that the page leaves out more or less from now on. */
  step(step: FaceStep, times: FrameTimes | null): void
  /** All of it as text. */
  text(head: ReportHead): string
}

/**
 * Build it.
 * @param now - the time of the day.
 * @returns it, with nothing noted.
 */
export function createFaceReport(now: () => Date): FaceReport {
  const sentences: string[] = []
  const steps: string[] = []
  const clock = (): string => now().toTimeString().slice(0, 8)
  const ms = (value: number | undefined): string => value === undefined ? 'none' : `${Math.round(value)} ms`
  const frames = (times: FrameTimes | null): string => times === null ? 'not measured' : `${ms(times.mean)}, at most ${ms(times.longest)}`
  /** Add a line, and let go of the oldest when there are too many. */
  const add = (lines: string[], line: string, most: number): void => {
    lines.push(`${clock()} ${line}`)
    if (lines.length > most) lines.shift()
  }

  return {
    sentence({ place, state, lengthMs, heldMs, capMs, firstMs, startMs, tally }: SentenceRecord): void {
      const pictures = tally === undefined
        ? 'without the face'
        : `pictures ${tally.came} came, ${tally.decoded} ready, ${tally.shown} shown, ${tally.late} too late, `
          + `nothing to show in ${tally.blank} of ${tally.looks} looks`
      add(sentences, `avatar ${place ?? 'gone'}, ${state}: ${ms(lengthMs)} long, held ${ms(heldMs)} of ${ms(capMs)}, `
        + `first picture after ${ms(firstMs)}, sound after ${ms(startMs)}, ${pictures}`, SENTENCES)
    },
    step(step: FaceStep, times: FrameTimes | null): void {
      add(steps, `step ${step}, a picture of the screen takes ${frames(times)}`, STEPS)
    },
    text({ pictures, chip, view, full, step, times }: ReportHead): string {
      const { every, perSecond } = view.facts ?? {}
      const pace = typeof every === 'number' ? `one of ${every} pictures is drawn` : 'every picture is drawn'
      return [
        'Midnight Avatars, lip report. Numbers only, no words and no names.',
        `${now().toISOString().slice(0, 10)} ${clock()}`,
        `lip pictures: ${pictures}`,
        `face engine: ${view.state}, ${pace}${typeof perSecond === 'number' ? `, it manages about ${perSecond} a second` : ''}`,
        `avatars: ${[view.second, view.third].filter(one => one !== null).length + 1}, full screen: ${full ?? 'no'}`,
        `graphics chip of the page: ${chip === '' ? 'not known' : chip}`,
        `page: step ${step}, a picture of the screen takes ${frames(times)}`,
        '', 'Steps of the page:', ...steps.length === 0 ? ['none'] : steps,
        '', 'Sentences, the last one at the end. The times count from when it was sent to the face engine:',
        ...sentences.length === 0 ? ['none'] : sentences, '',
      ].join('\n')
    },
  }
}

/** The one of this page. */
export const faceReport: FaceReport = createFaceReport(() => new Date())
