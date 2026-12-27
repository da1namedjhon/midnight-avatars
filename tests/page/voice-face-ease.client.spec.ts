// What the page leaves out while the computer does not keep up with drawing the faces, on a screen that the test plays: that a fast PC
// never leaves out anything, also when it is busy for a moment; that a slow one gets there in a few seconds, one step after the other,
// and does not go to and fro; and that the setting has the last word.
import { describe, expect, it } from 'vitest'
import { CALM, createFaceEase, LOOK_MS, PLAIN, REST_MS } from '../../page/voice-face-ease.ts'
import type { FaceEase, FaceStep } from '../../page/voice-face-ease.ts'
import type { LipPictures } from '../../page/voice-settings.ts'

interface Rig {
  readonly ease: FaceEase
  /** The steps that were taken, with the time of each in seconds. */
  readonly steps: (readonly [number, FaceStep])[]
  readonly lines: string[]
  wish: LipPictures | undefined
  /** Let time go by, with a picture of the screen every so many milliseconds, as that depends on what is left out. */
  run(seconds: number, frameMs: number | ((step: FaceStep) => number)): void
}

function rig(wish: LipPictures = 'auto'): Rig {
  let now = 0
  const self: Omit<Rig, 'ease'> & { ease?: FaceEase } = {
    steps: [], lines: [], wish,
    run(seconds, frameMs) {
      const { ease } = self as Rig
      for (const end = now + seconds * 1_000; now < end;) {
        now += typeof frameMs === 'number' ? frameMs : frameMs(ease.step())
        // Three faces are drawn with the same picture of the screen.
        for (let face = 0; face < 3; face += 1) ease.frame(now)
      }
    },
  }
  self.ease = createFaceEase({
    now: () => now, wish: () => self.wish,
    onStep: (step, _times, line) => {
      self.steps.push([Math.round(now / 1_000), step])
      self.lines.push(line)
    },
  })
  return self as Rig
}

describe('what the page leaves out', () => {
  it.each([1_000 / 240, 1_000 / 60, 1_000 / 30])('is nothing where a picture of the screen takes %d ms', (frameMs) => {
    const self = rig()
    self.run(120, frameMs)
    expect([self.ease.step(), self.steps]).toEqual([0, []])
    expect(self.ease.times()?.mean).toBeCloseTo(frameMs, 0)
  })

  it('is nothing after a moment that was too much, or a page that was away', () => {
    const self = rig()
    self.run(10, 16)
    self.run(1.5, 90)
    self.run(20, 16)
    self.run(60, 60_000)
    self.run(20, 16)
    expect(self.steps).toEqual([])
  })

  it('is one thing after the other within a few seconds, and no more than is needed', () => {
    const some = rig()
    some.run(40, step => step >= PLAIN ? 40 : 90)
    expect(some.steps).toEqual([[expect.any(Number), PLAIN]])
    expect(some.steps[0]?.[0]).toBeLessThanOrEqual(3 * LOOK_MS / 1_000)
    const all = rig()
    all.run(40, 90)
    expect(all.steps.map(([, step]) => step)).toEqual([PLAIN, CALM])
    expect(all.steps[1]?.[0]).toBeLessThanOrEqual(7 * LOOK_MS / 1_000)
    expect(all.lines[0]).toBe('voice face: step 1 of 2, no effects, no more pictures of a face than there are, no HD, after 90 ms from one picture of the screen to the next (at most 90)')
  })

  it('comes back when there is room, is tried again more and more seldom where there is not, and never swings', () => {
    const self = rig()
    // Fast enough with less, and too slow with all of it: for an hour.
    self.run(3_600, step => step >= PLAIN ? 20 : 80)
    expect(self.steps[0]?.[1]).toBe(PLAIN)
    expect(self.steps.length).toBeLessThan(16)
    const tries = self.steps.filter(([, step]) => step === 0).map(([at]) => at)
    expect(tries[0]).toBeGreaterThanOrEqual(REST_MS / 1_000)
    // After one minute, two more, four, and so on; at the end every sixteen.
    const gaps = tries.map((at, index) => at - (tries[index - 1] ?? 0))
    expect(gaps[3]).toBeGreaterThan(400)
    expect(gaps.every((gap, index) => gap >= (gaps[index - 1] ?? 0) - 2)).toBe(true)

    // What was too much has gone: everything is there again, and stays.
    self.run(2_000, 16)
    expect(self.ease.step()).toBe(0)
    const { length } = self.steps
    self.run(2_000, 16)
    expect(self.steps).toHaveLength(length)
  })
})

describe('the setting', () => {
  it('never has anything left out with all pictures, and at once has something left out with fewer', () => {
    const self = rig('all')
    self.run(60, 120)
    expect(self.ease.step()).toBe(0)
    let told = 0
    const forget = self.ease.subscribe(() => { told += 1 })
    self.wish = 'fewer'
    self.ease.refresh()
    expect([self.ease.step(), told]).toEqual([PLAIN, 1])
    // However fast it is.
    self.run(300, 10)
    expect(self.ease.step()).toBe(PLAIN)
    self.run(30, 90)
    expect(self.ease.step()).toBe(CALM)
    self.wish = 'all'
    self.ease.refresh()
    expect([self.ease.step(), told]).toEqual([0, 3])
    forget()
    self.wish = 'auto'
    self.ease.refresh()
    expect([self.ease.step(), told]).toEqual([0, 3])
  })

  it('leaves HD on with fewer pictures, until that is measured to be too much: it goes first then, and does not come back by itself', () => {
    const self = rig('fewer')
    self.ease.inHd(true)
    self.run(300, 16)
    expect([self.ease.step(), self.ease.hd(), self.steps]).toEqual([PLAIN, true, []])
    self.run(60, () => self.ease.hd() ? 90 : 30)
    expect([self.ease.step(), self.ease.hd()]).toEqual([PLAIN, false])
    expect(self.lines).toEqual([expect.stringMatching(/^voice face: step 1 of 2, no effects, no more pictures of a face than there are, no HD, after 90 ms/)])
    self.ease.inHd(false)
    // However fast it is afterwards.
    self.run(3_600, 16)
    expect([self.ease.step(), self.ease.hd()]).toEqual([PLAIN, false])
    // Where that was not enough, the movement goes as well.
    self.run(60, 90)
    expect(self.ease.step()).toBe(CALM)
    self.wish = 'all'
    self.ease.refresh()
    expect([self.ease.step(), self.ease.hd()]).toEqual([0, true])
  })

  it('leaves out the movement at once with fewer pictures where no HD is drawn, and HD with it', () => {
    const self = rig('fewer')
    self.run(60, 90)
    expect([self.steps, self.ease.hd()]).toEqual([[[expect.any(Number), CALM]], false])
  })

  it('gives HD up with the first step where it is automatic, and tries it again when there is room', () => {
    const self = rig()
    self.ease.inHd(true)
    let heard = 0
    self.ease.subscribe(() => { heard += 1 })
    self.run(20, () => self.ease.hd() ? 90 : 16)
    expect([self.ease.step(), self.ease.hd(), heard]).toEqual([PLAIN, false, 1])
    self.run(2 * REST_MS / 1_000, 16)
    expect([self.ease.step(), self.ease.hd()]).toEqual([0, true])
  })

  it('is none of the phone’s, which leaves out nothing', () => {
    const self = rig()
    self.wish = undefined
    self.run(60, 120)
    self.ease.refresh()
    expect([self.ease.step(), self.steps]).toEqual([0, []])
  })
})
