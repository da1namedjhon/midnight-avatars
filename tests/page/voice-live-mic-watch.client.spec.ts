// When a microphone that is still there counts as dead, what is tried to bring it back
// and how often, and what is written down about it. The cases of the first block are the PC's,
// where nothing is done before a sign has lasted; those of the second are what the phone does besides.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_OPENS, MAX_RECENT_OPENS, MIC_HOW, MIC_LOOK_MS, MIC_QUICK_LOOK_MS, MIC_WHY, MOMENT_MS, RECENT_MS, SUSPECT_MS, watchMic,
} from '../../page/voice-live-mic-watch.ts'
import type { MicDeath } from '../../page/voice-live-mic-watch.ts'

const FRAME_MS = 50
const QUIET = new Float32Array(8)
const ROOM = new Float32Array(8).fill(1e-4)

/** A watched microphone. A case says how the browser has it, and what helps. */
function watched(quick = false) {
  const mic = {
    muted: false,
    running: true,
    /** What the frames hold, or null while none come. */
    sound: ROOM as Float32Array | null,
    user: { muted: false },
    /** The page sees to it. */
    reachable: true,
  }
  /** What was done, in order. */
  const done: string[] = []
  const lines: MicDeath[] = []
  /** How long it was gone each time that it is said to be back. */
  const gone: number[] = []
  /** What each step does to the microphone. */
  const helps = { resume: (): void => undefined, flip: (): void => undefined, open: (): Promise<boolean> => Promise.resolve(false) }
  const watch = watchMic({
    quick,
    mutedByUser: () => mic.user.muted,
    health: () => mic.reachable ? { muted: mic.muted, running: mic.running } : null,
    resume: () => { done.push('resume'); helps.resume() },
    flip: () => { done.push('flip'); helps.flip() },
    open: (why) => { done.push(`open for ${why}`); return helps.open() },
    onDead: () => { done.push('dead') },
    onBack: (from, until) => { gone.push(until - from) },
    onHelpless: (on) => { done.push(on ? 'helpless' : 'no longer helpless') },
    record: (line) => { lines.push(line) },
    now: () => Date.now(),
    setTimer: (handler, everyMs) => setInterval(handler, everyMs) as unknown as number,
    clearTimer: (id) => { clearInterval(id) },
  })
  /** Let time pass, with the frames that come in it. */
  const pass = async (ms: number): Promise<void> => {
    for (let at = 0; at < ms; at += FRAME_MS) {
      await vi.advanceTimersByTimeAsync(FRAME_MS)
      if (mic.running && mic.sound !== null) watch.frame(mic.muted ? QUIET : mic.sound)
    }
  }
  const opens = (): number => done.filter(one => one.startsWith('open')).length
  /** The browser mutes the track or unmutes it, and says so with an event. */
  const turn = (muted: boolean): void => {
    mic.muted = muted
    watch.changed()
  }
  return { mic, done, lines, gone, helps, watch, pass, opens, turn }
}

describe('watchMic', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it.each([
    ['muted', (mic: { muted: boolean }) => { mic.muted = true }],
    ['context', (mic: { running: boolean }) => { mic.running = false }],
    ['frames', (mic: { sound: unknown }) => { mic.sound = null }],
  ] as const)('tries the mildest thing first and opens the device last, for a microphone that is dead by %s', async (why, kill) => {
    const { mic, done, lines, helps, watch, pass } = watched()
    helps.open = () => {
      Object.assign(mic, { muted: false, running: true, sound: ROOM })
      return Promise.resolve(true)
    }
    await pass(5_000)
    expect(done).toEqual([])
    watch.suspect()
    kill(mic)
    await pass(6_000)
    expect(done).toEqual(['dead', 'resume', 'flip', `open for ${why}`])
    expect(lines).toEqual([
      { why: MIC_WHY[why], how: MIC_HOW.opened, dead: expect.any(Number) as number, face: expect.any(Number) as number },
    ])
    expect(lines[0]?.dead).toBeGreaterThanOrEqual(3_000)
    expect(lines[0]?.dead).toBeLessThanOrEqual(5_500)
    await pass(60_000)
    expect(done).toHaveLength(4)
  })

  it.each([
    ['resume', ['dead', 'resume'], MIC_HOW.resumed],
    ['flip', ['dead', 'resume', 'flip'], MIC_HOW.flipped],
  ] as const)('goes no further once %s has helped', async (step, all, how) => {
    const { mic, done, lines, helps, pass } = watched()
    helps[step] = () => { mic.muted = false }
    mic.muted = true
    await pass(20_000)
    expect(done).toEqual(all)
    expect(lines).toMatchObject([{ how }])
  })

  it('does nothing about a sign that does not last', async () => {
    const { mic, done, lines, gone, pass } = watched()
    for (let time = 0; time < 5; time += 1) {
      mic.muted = true
      await pass(700)
      mic.muted = false
      await pass(3_000)
    }
    expect([done, lines, gone]).toEqual([[], [], []])
  })

  it('opens the device a few times at most, says so, and only watches from then on', async () => {
    const { mic, done, lines, opens, watch, pass } = watched()
    watch.suspect()
    mic.muted = true
    await pass(RECENT_MS * 2)
    expect(opens()).toBe(MAX_OPENS)
    expect(done.at(-1)).toBe('helpless')
    expect(lines).toMatchObject([{ why: MIC_WHY.muted, how: MIC_HOW.not }])
    mic.muted = false
    await pass(1_000)
    expect(done.at(-1)).toBe('no longer helpless')
    expect(lines.at(-1)).toMatchObject({ why: MIC_WHY.muted, how: MIC_HOW.itself })
    expect(lines.at(-1)?.dead).toBeGreaterThanOrEqual(RECENT_MS * 2 - MIC_LOOK_MS)
  })

  it('does not open one again and again that dies again and again, until some time has passed', async () => {
    const { mic, helps, opens, watch, pass } = watched()
    helps.open = () => {
      mic.muted = false
      return Promise.resolve(true)
    }
    for (let death = 0; death < 10; death += 1) {
      watch.suspect()
      mic.muted = true
      await pass(8_000)
      mic.muted = false
      await pass(2_000)
    }
    expect(opens()).toBe(MAX_RECENT_OPENS)
    await pass(RECENT_MS)
    watch.suspect()
    mic.muted = true
    await pass(8_000)
    expect(opens()).toBe(MAX_RECENT_OPENS + 1)
  })

  it('does not open the device for a track that the user may have muted in the browser itself', async () => {
    const { mic, done, lines, watch, pass } = watched()
    watch.suspect()
    await pass(SUSPECT_MS)
    mic.muted = true
    await pass(60_000)
    expect(done).toEqual(['dead', 'resume', 'flip', 'helpless'])
    mic.muted = false
    await pass(1_000)
    expect(done.at(-1)).toBe('no longer helpless')
    expect(lines).toMatchObject([{ how: MIC_HOW.not }, { how: MIC_HOW.itself }])
  })

  it('opens the device for a muted track when the user is there again, and tries one anew that was given up', async () => {
    const { mic, done, helps, watch, pass, opens } = watched()
    mic.muted = true
    await pass(10_000)
    expect([opens(), done.at(-1)]).toEqual([0, 'helpless'])
    watch.again()
    expect(done.at(-1)).toBe('no longer helpless')
    await pass(30_000)
    expect([opens(), done.at(-1)]).toEqual([MAX_OPENS, 'helpless'])
    helps.open = () => {
      mic.muted = false
      return Promise.resolve(true)
    }
    watch.again()
    await pass(10_000)
    expect(opens()).toBe(MAX_OPENS + 1)
    watch.again()
    await pass(10_000)
    expect(done.at(-1)).toBe('open for muted')
  })

  it('leaves one alone that the user has muted, and begins the count anew when it is opened again', async () => {
    const { mic, done, lines, opens, pass } = watched()
    mic.user.muted = true
    mic.muted = true
    await pass(60_000)
    expect([done, lines]).toEqual([[], []])
    mic.user.muted = false
    await pass(60_000)
    expect(opens()).toBe(MAX_OPENS)
    mic.user.muted = true
    await pass(1_000)
    expect(done.at(-1)).toBe('no longer helpless')
    mic.user.muted = false
    await pass(60_000)
    expect(opens()).toBe(MAX_OPENS * 2)
  })

  it('gives up on one that is taken from it, and writes down that it had not come back', async () => {
    const { mic, done, lines, pass } = watched()
    mic.muted = true
    await pass(1_500)
    mic.reachable = false
    await pass(30_000)
    expect(done).toEqual(['dead', 'resume'])
    expect(lines).toMatchObject([{ why: MIC_WHY.muted, how: MIC_HOW.not }])
    mic.muted = false
    mic.reachable = true
    await pass(5_000)
    expect(done).toHaveLength(2)
  })

  it('does nothing while the device is being opened, however long that takes', async () => {
    const { mic, done, helps, watch, pass } = watched()
    let settle = (_open: boolean): void => undefined
    helps.open = () => new Promise((resolve) => { settle = resolve })
    watch.suspect()
    mic.muted = true
    await pass(30_000)
    expect(done).toEqual(['dead', 'resume', 'flip', 'open for muted'])
    settle(false)
    await pass(3_500)
    expect(done).toHaveLength(4)
    await pass(1_500)
    expect(done).toHaveLength(5)
  })

  it('does not take a page that stood still for a microphone without frames', async () => {
    const { done, pass, watch } = watched()
    await pass(1_000)
    // Nothing of the page runs in this time, its timers included.
    vi.setSystemTime(Date.now() + 8_000)
    await vi.advanceTimersByTimeAsync(MIC_LOOK_MS)
    watch.frame(ROOM)
    await pass(5_000)
    expect(done).toEqual([])
  })

  describe('that delivers nothing but zeros', () => {
    it('is opened again once after another face was chosen, and counts as back with its frames', async () => {
      const { mic, done, lines, helps, watch, pass } = watched()
      helps.open = () => Promise.resolve(true)
      await pass(5_000)
      watch.suspect()
      mic.sound = QUIET
      await pass(SUSPECT_MS * 2)
      expect(done).toEqual(['dead', 'resume', 'flip', 'open for zeros'])
      expect(lines).toEqual([
        { why: MIC_WHY.zeros, how: MIC_HOW.opened, dead: expect.any(Number) as number, face: expect.any(Number) as number },
      ])
      watch.suspect()
      await pass(SUSPECT_MS)
      expect(done).toHaveLength(8)
    })

    it('is brought back by a mild step only when it is heard, not by more zeros', async () => {
      const { mic, done, lines, helps, watch, pass } = watched()
      helps.flip = () => { mic.sound = ROOM }
      await pass(1_000)
      watch.suspect()
      mic.sound = QUIET
      await pass(20_000)
      expect(done).toEqual(['dead', 'resume', 'flip'])
      expect(lines).toMatchObject([{ why: MIC_WHY.zeros, how: MIC_HOW.flipped }])
    })

    it('is left alone when no other face was chosen, or long after that', async () => {
      const { mic, done, watch, pass } = watched()
      mic.sound = QUIET
      await pass(60_000)
      mic.sound = ROOM
      await pass(1_000)
      watch.suspect()
      await pass(SUSPECT_MS)
      mic.sound = QUIET
      await pass(60_000)
      expect(done).toEqual([])
    })

    it('is left alone when it has been like that before and gone on by itself', async () => {
      const { mic, done, watch, pass } = watched()
      mic.sound = QUIET
      await pass(3_000)
      mic.sound = ROOM
      await pass(1_000)
      watch.suspect()
      mic.sound = QUIET
      await pass(SUSPECT_MS * 2)
      expect(done).toEqual([])
    })
  })

  it('leaves a quiet microphone alone, also after another face was chosen', async () => {
    const { done, lines, watch, pass } = watched()
    watch.suspect()
    await pass(SUSPECT_MS * 2)
    expect([done, lines]).toEqual([[], []])
  })

  it.each([
    ['one that is dead then', 1_500, [{ why: MIC_WHY.muted, how: MIC_HOW.not }]],
    ['one that it has given up, which is written down already', 60_000, [{ why: MIC_WHY.muted, how: MIC_HOW.not }]],
  ])('stops when told to, once, and writes down %s', async (_what, after, expected) => {
    const { mic, done, lines, watch, pass } = watched()
    mic.muted = true
    await pass(after)
    const before = done.length
    watch.stop()
    watch.stop()
    await pass(60_000)
    expect(done).toHaveLength(before)
    expect(lines).toMatchObject(expected)
    expect(lines).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('watchMic on the phone', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('resumes at once for a moment without it, and that is all there is of that', async () => {
    const { done, lines, gone, pass, turn } = watched(true)
    await pass(5_000)
    expect(done).toEqual([])
    turn(true)
    expect(done).toEqual(['resume'])
    await pass(MOMENT_MS - FRAME_MS)
    turn(false)
    await pass(60_000)
    expect([done, lines, gone]).toEqual([['resume'], [], []])
  })

  it('has it back in well under a second when resuming is enough, which is written down', async () => {
    const { mic, done, lines, gone, helps, watch, pass, turn } = watched(true)
    // The phone takes a moment for it.
    helps.resume = () => { setTimeout(() => { turn(false) }, 400) }
    await pass(5_000)
    turn(true)
    await pass(10_000)
    expect([done, gone]).toEqual([['resume'], [400]])
    expect(lines).toEqual([{ why: MIC_WHY.muted, how: MIC_HOW.resumed, dead: 400 }])
    // Of a context that stops, no event tells.
    helps.resume = () => { setTimeout(() => { mic.running = true }, 400) }
    mic.running = false
    await pass(10_000)
    expect(done).toEqual(['resume', 'resume'])
    expect(lines[1]).toMatchObject({ why: MIC_WHY.context, how: MIC_HOW.resumed })
    expect(lines[1]?.dead).toBeLessThanOrEqual(400 + MIC_QUICK_LOOK_MS)
    watch.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resumes again while the phone does not let it, and no faster when it comes and goes', async () => {
    const { done, lines, helps, pass, turn } = watched(true)
    let refusals = 1
    helps.resume = () => {
      refusals -= 1
      if (refusals < 0) turn(false)
    }
    await pass(1_000)
    turn(true)
    await pass(10_000)
    expect(done).toEqual(['resume', 'resume'])
    expect(lines).toEqual([{ why: MIC_WHY.muted, how: MIC_HOW.resumed, dead: 500 }])
    done.length = 0
    helps.resume = () => undefined
    for (let time = 0; time < 10; time += 1) {
      turn(true)
      await pass(50)
      turn(false)
      await pass(50)
    }
    expect(done).toEqual(['resume', 'resume'])
    expect(lines).toHaveLength(1)
  })

  it('goes on as on the PC when resuming is not enough: the device is opened no sooner', async () => {
    const { done, lines, gone, helps, watch, pass, turn } = watched(true)
    helps.open = () => {
      turn(false)
      return Promise.resolve(true)
    }
    await pass(1_000)
    watch.suspect()
    turn(true)
    await pass(2_900)
    expect(done).toEqual(['resume', 'resume', 'dead', 'resume', 'flip'])
    await pass(10_000)
    expect(done).toEqual(['resume', 'resume', 'dead', 'resume', 'flip', 'open for muted'])
    expect(lines).toMatchObject([{ why: MIC_WHY.muted, how: MIC_HOW.opened }])
    expect(lines[0]?.dead).toBeGreaterThanOrEqual(3_000)
    expect(lines[0]?.dead).toBeLessThan(3_500)
    expect(gone).toEqual([lines[0]?.dead])
  })

  it('says so when it is gone for five seconds, does not open one the user may have muted, and takes it back at once', async () => {
    const { done, lines, gone, opens, pass, turn } = watched(true)
    await pass(1_000)
    turn(true)
    await pass(5_000)
    expect(done).toEqual(['resume', 'resume', 'dead', 'resume', 'flip', 'helpless'])
    turn(false)
    await pass(FRAME_MS * 3)
    expect(done.at(-1)).toBe('no longer helpless')
    await pass(60_000)
    expect(opens()).toBe(0)
    expect(lines).toMatchObject([{ how: MIC_HOW.not }, { why: MIC_WHY.muted, how: MIC_HOW.itself }])
    expect(gone).toHaveLength(1)
    expect(gone[0]).toBeGreaterThanOrEqual(5_000)
    expect(gone[0]).toBeLessThanOrEqual(5_000 + MIC_QUICK_LOOK_MS)
  })

  it('does nothing while nobody sees the page, while the user has it muted, and once it has been stopped', async () => {
    const { mic, done, lines, gone, watch, pass, turn } = watched(true)
    await pass(1_000)
    const flicker = async (): Promise<void> => {
      turn(true)
      await pass(5_000)
      turn(false)
      await pass(1_000)
    }
    mic.reachable = false
    await flicker()
    mic.reachable = true
    mic.user.muted = true
    await flicker()
    mic.user.muted = false
    watch.stop()
    await flicker()
    expect([done, lines, gone]).toEqual([[], [], []])
  })

  it('forgets a moment without it that ends out of view', async () => {
    const { mic, done, lines, gone, pass, turn } = watched(true)
    turn(true)
    await pass(400)
    mic.reachable = false
    await pass(5_000)
    turn(false)
    mic.reachable = true
    await pass(5_000)
    expect([done, lines, gone]).toEqual([['resume'], [], []])
  })

  it('does not hurry for what the browser says nothing of', async () => {
    const { mic, done, pass } = watched(true)
    await pass(1_000)
    // The page may just be busy.
    mic.sound = null
    await pass(1_900)
    expect(done).toEqual([])
    await pass(500)
    expect(done).toEqual(['dead', 'resume'])
  })
})
