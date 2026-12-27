// When an utterance goes out by how finished it sounds: the times and the endings of a
// text by themselves, and then the live session under a fake clock, with the real speech
// detector and output queue. The host's two answers, how finished somebody sounds and what
// they said, are scripted with the time each takes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageLine, Speech } from '../../page/voice-live-host.ts'
import { createLiveOutput } from '../../page/voice-live-output.ts'
import type { SentenceCue, SentenceVoice } from '../../page/voice-live-output.ts'
import { createTranscriptTracker } from '../../page/voice-live-recognizer.ts'
import { INITIAL_VIEW, MOST_NODS, MURMUR_AFTER_MS, MURMUR_EVERY_MS, NOD_EVERY_MS, startLiveSession } from '../../page/voice-live-session.ts'
import type { LiveEar, LiveSession, LiveView } from '../../page/voice-live-session.ts'
import { attention, nextStep, textEnding, turnTimes } from '../../page/voice-live-turn.ts'
import type { TextEnding } from '../../page/voice-live-turn.ts'
import { MAX_UTTERANCE_MS, PAUSE_MS } from '../../page/voice-settings.ts'
import { createSpeechDetector, VAD_FRAME_SAMPLES } from '../../page/voice-vad.ts'

const FRAME_MS = 32
const { patient, normal, snappy } = PAUSE_MS

describe('turnTimes', () => {
  it.each([
    ['patient', patient, [600, 1_000], 1_600, 1_500, 3_000],
    ['normal', normal, [400, 600], 960, 1_000, 1_800],
    ['snappy', snappy, [200, 400], 480, 600, 900],
  ])('has the moments of the %s setting', (_name, pause, asks, read, short, limit) => {
    expect(turnTimes(pause)).toEqual({ asks, read, short, pause, limit })
  })

  it('never waits longer than any pause may last', () => {
    expect(turnTimes(3_000)).toMatchObject({ short: 2_250, limit: 3_500 })
  })
})

describe('textEnding', () => {
  it.each<[string, TextEnding]>([
    ['Run the tests.', 'whole'],
    ['Is it done?', 'whole'],
    ['Stop!', 'whole'],
    ['Really?!', 'whole'],
    ['Run the tests. ', 'whole'],
    // Short answers are whole sentences.
    ['Yes.', 'whole'],
    ['No.', 'whole'],
    ['OK.', 'whole'],
    // What closes after the mark does not hide it.
    ['He said "stop."', 'whole'],
    ['He said “stop.”', 'whole'],
    ['It failed (again).', 'whole'],
    ['(It failed again.)', 'whole'],
    // It trails off, or its recognizer saw no end.
    ['I was thinking...', 'open'],
    ['I was thinking…', 'open'],
    ['I was thinking..', 'open'],
    ['He said "well..."', 'open'],
    ['First the tests,', 'open'],
    ['Two things:', 'open'],
    ['The build -', 'open'],
    ['Open the settings', 'open'],
    ['He called it "done"', 'open'],
    // Something has to follow these, although there is a full stop.
    ['Open the settings and.', 'open'],
    ['Change the.', 'open'],
    ['I want to.', 'open'],
    ['Um.', 'open'],
    ['It has a.', 'open'],
    // These end many sentences, and a question or a call has said what it wanted.
    ['Go with plan A.', 'whole'],
    ['I think so.', 'whole'],
    ['Do that.', 'whole'],
    ['Thank you.', 'whole'],
    ['Turn it on.', 'whole'],
    ['What is it for?', 'whole'],
    // More digits may follow.
    ['The port is 8080.', 'figure'],
    ['It costs 3.50.', 'figure'],
    ['About 20%.', 'figure'],
    ['The ticket is MT-456.', 'figure'],
    ['Is it 7?', 'figure'],
    ['He said "42."', 'figure'],
    ['It is twenty-five.', 'figure'],
    ['Five five zero.', 'figure'],
    ['One hundred.', 'figure'],
    ['The port is 8080', 'open'],
    ['One, two,', 'open'],
    ['It is 5 percent.', 'whole'],
    // Nothing was said.
    ['', 'empty'],
    ['  ', 'empty'],
    ['...', 'empty'],
  ])('%j is %s', (text, ending) => { expect(textEnding(text)).toBe(ending) })
})

describe('nextStep', () => {
  const times = turnTimes(patient)
  const known = (scores: (number | undefined)[], text?: string | null): Parameters<typeof nextStep>[1] =>
    ({ asked: 2, scores, early: text === undefined ? null : { text } })

  it('asks twice, whatever has been answered', () => {
    expect(nextStep(times, { asked: 0, scores: [], early: null })).toEqual({ kind: 'ask', at: 600 })
    expect(nextStep(times, { asked: 1, scores: [], early: null })).toEqual({ kind: 'ask', at: 1_000 })
    expect(nextStep(times, { asked: 1, scores: [0.1], early: null })).toEqual({ kind: 'ask', at: 1_000 })
  })

  it('leaves the pause as it is until both answers are there', () => {
    const atPause = { kind: 'send', at: 2_000, why: 'pause' }
    expect(nextStep(times, known([]))).toEqual(atPause)
    expect(nextStep(times, known([0.9]))).toEqual(atPause)
    expect(nextStep(times, known([undefined, 0.1]))).toEqual(atPause)
  })

  it('takes only two scores of 0.8 or more for finished', () => {
    expect(nextStep(times, known([0.8, 0.8]))).toEqual({ kind: 'read', at: 0 })
    expect(nextStep(times, known([0.79, 1]))).toEqual({ kind: 'read', at: 1_600 })
    expect(nextStep(times, known([1, 0.79]))).toEqual({ kind: 'read', at: 1_600 })
  })

  it.each<[string, string | null | undefined, number, number]>([
    // What it says, when it goes out if it sounded finished, and if it did not.
    ['whole words', 'Run the tests.', 1_500, 2_000],
    ['words that end openly', 'Run the...', 3_000, 3_000],
    ['words that end in a figure', 'Port 8080.', 2_000, 2_000],
    ['no words', '', 2_000, 2_000],
    ['words that could not be read', null, 2_000, 2_000],
  ])('sends %s in time', (_name, text, finished, unfinished) => {
    expect(nextStep(times, known([1, 1], text)).at).toBe(finished)
    expect(nextStep(times, known([0, 0], text)).at).toBe(unfinished)
  })

  it('leaves it open until the words are there, and no longer than anything is waited for', () => {
    const early = { text: undefined }
    for (const scores of [[1, 1], [1, 0]]) {
      expect(nextStep(times, { asked: 2, scores, early })).toEqual({ kind: 'send', at: 3_000, why: 'open' })
    }
  })
})

/** An answer the host gives after a while; `hang` never comes. */
type Answer<T> = T | Error | 'hang' | { readonly value: T | Error; readonly after: number }

describe('attention', () => {
  it.each<[number, number[], ReturnType<typeof attention>]>([
    [599, [0.1], undefined],
    [600, [], undefined],
    [600, [0.1], 'murmur'],
    [600, [0.1, 0.49], 'murmur'],
    [600, [0.1, 0.5], 'nod'],
    [600, [0.9, 0.7], 'nod'],
    [600, [0.8], undefined],
    [900, [0.8, 0.9], undefined],
  ])('after %s ms with the scores %j is %s', (passed, scores, shown) => {
    expect(attention(passed, scores)).toBe(shown)
  })
})

/** How long the host takes to score, and to read words, unless a case says otherwise. */
const SCORE_MS = 40
const READ_MS = 330

interface Options {
  pause?: number
  /** What the host answers to each question in turn; the last one for every one after it. */
  scores?: Answer<number | null>[]
  /** What it reads in each piece of audio in turn. */
  texts?: Answer<string>[]
  /** Whether it can be asked how finished somebody sounds; `none` for an ear that has nobody to ask. */
  ready?: boolean | 'none'
  /** Recognize through Chrome's live text. */
  chrome?: boolean
}

function start({ pause = patient, scores = [1], texts = ['Run the tests.'], ready = true, chrome = false }: Options = {}) {
  const detector = createSpeechDetector()
  const tracker = createTranscriptTracker()
  const queue: { cue: SentenceCue }[] = []
  const voice: SentenceVoice = {
    chunks: text => [text],
    prepare: () => ({ ready: Promise.resolve(), play: (cue) => { queue.push({ cue }); cue.onStart() }, drop: () => undefined }),
    duck: () => undefined,
    cancel: () => { queue.length = 0 },
  }
  const state = { pause, ready, endedAt: 0, view: INITIAL_VIEW, chance: 0, hasMurmur: true, bargeIn: true }
  /** When something happened, in ms from when the voice last stopped. */
  const now = (): number => Date.now() - state.endedAt
  const asks: { at: number; speech: Float32Array; signal: AbortSignal }[] = []
  const reads: { at: number; audio: Float32Array }[] = []
  const sent: { text: string; at: number; heard: string | undefined; speech: Speech }[] = []
  const timers: number[] = []
  const views: LiveView[] = []
  const fatals: string[] = []
  const recorded: PageLine[] = []
  /** When the face nodded and the avatar murmured, in ms from when the voice last stopped, and how often it was hushed. */
  const listener = { nods: [] as number[], murmurs: [] as number[], hushed: 0 }

  const answer = <T>(one: Answer<T>, usual: number): Promise<T> => {
    if (one === 'hang') return new Promise(() => undefined)
    const { value, after } = typeof one === 'object' && one !== null && 'after' in one ? one : { value: one, after: usual }
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (value instanceof Error) reject(value)
        else resolve(value)
      }, after)
    })
  }
  const nth = <T>(list: readonly T[], index: number): T => list[Math.min(index, list.length - 1)] as T
  const transcribe = (audio: Float32Array): Promise<string> => {
    reads.push({ at: now(), audio })
    return answer(nth(texts, reads.length - 1), READ_MS)
  }
  const ear: LiveEar = chrome
    ? { kind: 'text', transcript: { ...tracker, listeningSince: () => -Infinity } }
    : ready === 'none' ? { kind: 'audio', transcribe } : {
      kind: 'audio',
      transcribe,
      turn: {
        ready: () => state.ready === true,
        ask: (speech, signal) => {
          asks.push({ at: now(), speech, signal })
          return answer(nth(scores, asks.length - 1), SCORE_MS)
        },
      },
    }

  const output = createLiveOutput(voice, {
    onSentence: (sentence, audible) => { session.sounded(sentence, audible) },
    onError: (message) => { session.notice(message) },
    onRefused: () => true,
    onChange: () => { session.outputChanged() },
  })
  let turn = 0
  const session: LiveSession = startLiveSession({
    ear,
    output,
    muted: false,
    canInterrupt: () => state.bargeIn,
    pauseMs: () => state.pause,
    say: (text, heard, _chat, { speech }) => {
      sent.push({ text, at: now(), heard, speech: speech ?? { began: 0, ended: 0 } })
      turn += 1
      return Promise.resolve(turn)
    },
    interrupt: () => undefined,
    publish: (view) => {
      state.view = view
      views.push(view)
    },
    fatal: (message) => { fatals.push(message) },
    log: () => undefined,
    record: (line) => { recorded.push(line) },
    listener: {
      nod: () => { listener.nods.push(now()) },
      murmur: () => {
        if (state.hasMurmur) listener.murmurs.push(now())
        return state.hasMurmur
      },
      hush: () => { listener.hushed += 1 },
      random: () => state.chance,
    },
    now: () => Date.now(),
    setTimer: (handler, delayMs) => {
      timers.push(delayMs)
      return setTimeout(handler, delayMs) as unknown as number
    },
    clearTimer: (id) => { clearTimeout(id) },
  })

  /** Feed the microphone until so much time has passed since the voice stopped, or since now. */
  const mic = async (probability: number, ms: number): Promise<void> => {
    for (let elapsed = 0; elapsed + FRAME_MS <= ms; elapsed += FRAME_MS) {
      await vi.advanceTimersByTimeAsync(FRAME_MS)
      session.frame(new Float32Array(VAD_FRAME_SAMPLES).fill(probability), detector.push(probability, FRAME_MS))
    }
  }
  return {
    session, asks, reads, sent, timers, views, fatals, state, recorded, listener,
    voiced: async (ms: number): Promise<void> => {
      await mic(0.9, ms)
      state.endedAt = Date.now()
    },
    /** Silence until `at` ms after the voice stopped, to the last whole frame. */
    quietUntil: (at: number): Promise<void> => mic(0.02, at - now()),
    /** A sound too short for a word. */
    noise: () => mic(0.9, 2 * FRAME_MS),
    hear: (text: string): void => {
      tracker.update([{ text, final: true }])
      session.heardText()
    },
    reply: async (ofTurn: number, text: string, source: 'reply' | 'news' = 'reply'): Promise<void> => {
      session.host({ type: 'sentence', turn: ofTurn, index: 0, text, source, mood: 'neutral' })
      await vi.advanceTimersByTimeAsync(0)
    },
    /** The sounding piece ends. */
    finish: (): void => { queue.shift()?.cue.onEnd() },
    askPermission: (): void => {
      session.host({ type: 'ask', ask: { askId: 'p1', kind: 'permission', title: 'Run it?', detail: '', options: [] } })
    },
  }
}

/** When each of them was sent. */
const times = (live: ReturnType<typeof start>): number[] => live.sent.map(one => one.at)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('somebody who sounded finished', () => {
  it('is sent at the short wait, with the words that were read as soon as that was known', async () => {
    const live = start({ scores: [0.93, 0.97] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.asks.map(one => one.at)).toEqual([600, 1_000])
    expect(live.reads.map(one => one.at)).toEqual([1_040])
    expect(live.sent).toMatchObject([{ text: 'Run the tests.', at: 1_500 }])
    expect(live.sent[0]?.speech).toEqual({ began: 2_460, ended: 1_500, why: 'turn', pause: 1_500, turnP1: 0.93, turnP2: 0.97, turnMs: SCORE_MS })
  })

  it.each([
    ['patient', patient, [600, 1_000], 1_500, 2_330],
    ['normal', normal, [400, 600], 1_000, 1_530],
    // The short wait is the whole pause there, so only the reading is ahead.
    ['snappy', snappy, [200, 400], 770, 930],
  ])('is sent sooner on the %s setting than without the model', async (_name, pause, asks, at, without) => {
    const live = start({ pause })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect([live.asks.map(one => one.at), times(live)]).toEqual([asks, [at]])
    const plain = start({ pause, ready: false })
    await plain.voiced(960)
    await plain.quietUntil(4_000)
    expect([plain.asks, times(plain)]).toEqual([[], [without]])
  })

  it('is sent as soon as the words are there when those take longer than the short wait', async () => {
    const live = start({ texts: [{ value: 'Run the tests.', after: 700 }] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.sent).toMatchObject([{ at: 1_740, speech: { why: 'turn', pause: 1_500 } }])
  })

  it.each([
    ['goes out with them when they are whole', 'Run the tests.', 2_540, { why: 'turn', pause: 1_500 }],
    ['is still waited for when they end openly', 'Run the...', 3_000, { why: 'open', pause: 3_000 }],
  ])('may go on when the pause is over and the words are not there, and %s', async (_name, value, at, speech) => {
    const live = start({ texts: [{ value, after: 1_500 }] })
    await live.voiced(960)
    await live.quietUntil(2_048)
    expect(live.state.view.state).toBe('hearing')
    await live.quietUntil(4_000)
    expect(live.reads).toHaveLength(1)
    expect(live.sent).toMatchObject([{ text: value, at, speech }])
  })

  it.each([
    ['Run the...', 3_000, 'open'],
    ['Run the tests,', 3_000, 'open'],
    ['The port is 8080.', 2_000, 'pause'],
  ])('waits for more after %j', async (text, at, why) => {
    const live = start({ texts: [text] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.sent).toMatchObject([{ text, at, speech: { why, pause: at } }])
  })

  it('is nothing to send when no words were heard', async () => {
    const live = start({ texts: [''] })
    await live.voiced(960)
    await live.quietUntil(1_984)
    expect(live.state.view.state).toBe('hearing')
    await live.quietUntil(4_000)
    expect([live.sent, live.reads.length, live.state.view]).toMatchObject([[], 1, { state: 'listening', notice: '' }])
  })
})

describe('somebody who did not sound finished', () => {
  it.each([
    ['once', [0.95, 0.4]],
    ['the first time', [0.4, 0.95]],
    ['at all', [0.1, 0.2]],
  ])('is read shortly before the pause is over and sent then, when it is a whole sentence (%s)', async (_name, scores) => {
    const live = start({ scores })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.reads.map(one => one.at)).toEqual([1_600])
    expect(live.sent).toMatchObject([{ at: 2_000, speech: { why: 'pause', pause: 2_000, turnP1: scores[0], turnP2: scores[1] } }])
  })

  it.each([
    [patient, 3_000],
    [normal, 1_800],
    [snappy, 900],
  ])('is waited for longer than a pause of %i ms when the words end openly', async (pause, limit) => {
    const live = start({ pause, scores: [0.1], texts: ['And then I want'] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.sent).toMatchObject([{ at: limit, speech: { why: 'open', pause: limit } }])
  })

  it('is sent as soon as the words turn out to be whole after the pause', async () => {
    const live = start({ pause: snappy, scores: [0.1] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.reads.map(one => one.at)).toEqual([480])
    expect(live.sent).toMatchObject([{ at: 810, speech: { why: 'pause', pause: 600 } }])
  })

  it('goes out with whatever comes when the words are not there at the limit', async () => {
    const live = start({ scores: [0.1], texts: [{ value: 'Run it.', after: 1_900 }] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.reads).toHaveLength(1)
    expect(live.sent).toMatchObject([{ text: 'Run it.', at: 3_500, speech: { why: 'open' } }])
  })
})

describe('what the host is given', () => {
  it('is the latest 8 s with the silence so far to be scored, and all of the speech to be read', async () => {
    const live = start()
    await live.quietUntil(Date.now() + 320)
    await live.voiced(9_600)
    await live.quietUntil(1_600)
    const [first, second] = live.asks.map(one => one.speech)
    expect([first?.length, second?.length]).toEqual([128_000, 128_000])
    const silent = (samples: Float32Array | undefined): number => (samples ?? []).filter(sample => sample < 0.5).length / 16
    // The silence as far as the microphone had given it.
    expect([silent(first), silent(second)]).toEqual([576, 992])
    const [read] = live.reads
    // The 300 ms before the voice, the voice, and the silence up to then.
    expect(read?.audio.length).toBe((300 + 9_600 + 1_024) * 16)
    expect(read?.audio.filter(sample => sample > 0.5)).toHaveLength(9_600 * 16)
  })

  it('is no silence without speech, no cough, and no echo of what is being spoken', async () => {
    const live = start({ texts: ['Hm.'] })
    await live.quietUntil(Date.now() + 5_000)
    expect(live.asks).toEqual([])
    // Long enough for the sensor to call it speech, and too short to interrupt with.
    await live.voiced(224)
    await live.quietUntil(4_000)
    expect([live.asks, times(live)]).toEqual([[], [2_330]])

    const echo = start({ texts: ['All of the tests are green.'] })
    await echo.reply(1, 'All of the tests are green.', 'news')
    await echo.voiced(416)
    await echo.quietUntil(4_000)
    expect([echo.asks, echo.sent]).toEqual([[], []])
    expect(echo.state.view.notice).toContain('it repeats what was being said')
    // This one cuts the news off, and is over soon after that.
    const long = start({ texts: ['All of the tests are green.'] })
    await long.reply(1, 'All of the tests are green.', 'news')
    await long.voiced(960)
    await long.quietUntil(4_000)
    expect([long.asks, long.sent]).toEqual([[], []])
    expect(long.state.view.notice).toContain('it repeats what was being said')
  })

  it('is asked about words that began over a reply once they went on after it', async () => {
    const live = start()
    await live.reply(1, 'Let me see.', 'news')
    await live.voiced(1_300)
    await live.quietUntil(4_000)
    expect([live.asks.length, times(live)]).toEqual([2, [1_500]])
  })

  it.each([416, 960])('and about words of %i ms over a reply as soon as they have shown not to be its echo', async (ms) => {
    const live = start({ texts: ['No, stop that.'] })
    await live.reply(1, 'Let me see.', 'news')
    await live.voiced(ms)
    await live.quietUntil(4_000)
    expect([live.asks.length, live.reads.length, times(live)]).toEqual([2, 1, [1_500]])
  })
})

describe('speech that goes on', () => {
  it.each([
    ['while the first question is on its way', 576, 1, 0],
    ['after the first question', 736, 1, 0],
    ['while the second question is on its way', 992, 2, 0],
    ['while the words are being read early', 1_152, 2, 1],
    ['after they were read, just before they would have been sent', 1_440, 2, 1],
  ])('%s belongs to the same message, and nothing of the silence counts', async (_name, at, asks, reads) => {
    const live = start({ texts: [...reads === 1 ? ['Run the tests.'] : [], 'Run the tests on the laptop.'] })
    await live.voiced(960)
    await live.quietUntil(at)
    await live.voiced(960)
    expect([live.asks.length, live.reads.length, live.sent, live.asks.every(one => one.signal.aborted)]).toEqual([asks, reads, [], true])
    await live.quietUntil(4_000)
    expect(live.reads).toHaveLength(reads + 1)
    expect(live.sent).toMatchObject([{ text: 'Run the tests on the laptop.', at: 1_500 }])
    // All of it is read again, the silence between included.
    expect(live.reads.at(-1)?.audio.filter(sample => sample > 0.5)).toHaveLength(1_920 * 16)
    expect(live.views.some(view => view.transcript !== '' || view.lines.some(line => line.text === 'Run the tests.'))).toBe(false)
  })

  it('is told as pauses, with how many of them sounded finished', async () => {
    const live = start({ scores: [1, 1, 0.2, 1] })
    await live.voiced(960)
    await live.quietUntil(1_216)
    await live.voiced(960)
    // Too short to be counted.
    await live.quietUntil(480)
    await live.voiced(960)
    await live.quietUntil(800)
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.sent).toHaveLength(1)
    expect(live.sent[0]?.speech).toMatchObject({ pauses: 2, pauseMax: 1_216, pausesDone: 1 })
  })

  it('is told as pauses without that when nobody was asked, and with a 0 when none did', async () => {
    const unasked = start({ ready: false })
    await unasked.voiced(960)
    await unasked.quietUntil(800)
    await unasked.voiced(960)
    await unasked.quietUntil(4_000)
    expect(unasked.sent[0]?.speech).toEqual({ began: 5_050, ended: 2_330, why: 'pause', pause: 2_000, pauses: 1, pauseMax: 800 })
    const unfinished = start({ scores: [0.1] })
    await unfinished.voiced(960)
    await unfinished.quietUntil(800)
    await unfinished.voiced(960)
    await unfinished.quietUntil(4_000)
    expect(unfinished.sent[0]?.speech).toMatchObject({ pauses: 1, pauseMax: 800, pausesDone: 0 })
  })

})

describe('a noise too short for a word', () => {
  it.each([
    ['before the first question', 224, [1], 'Run the tests.', 1_500],
    ['while the words are being read', 1_056, [1], 'Run the tests.', 1_500],
    // It is over 256 ms after it began, and nothing goes out before that.
    ['shortly before the short wait is over', 1_440, [1], 'Run the tests.', 1_696],
    ['shortly before the pause is over', 1_952, [0.1], 'Run the tests.', 2_208],
    ['while more is waited for', 2_304, [0.1], 'And then', 3_000],
  ])('changes nothing %s', async (_name, at, scores, text, sentAt) => {
    const live = start({ scores, texts: [text] })
    await live.voiced(960)
    await live.quietUntil(at)
    await live.noise()
    await live.quietUntil(5_000)
    expect([live.asks.length, live.reads.length, live.sent.map(one => [one.text, one.at])]).toEqual([2, 1, [[text, sentAt]]])
    expect(live.sent[0]?.speech).not.toHaveProperty('pauses')
  })

  it.each([
    ['for the answer to come', 992],
    ['for a question to be asked', 896],
  ])('leaves the pause as it was when it was in the way %s', async (_name, at) => {
    const live = start({ scores: [1, null] })
    await live.voiced(960)
    await live.quietUntil(at)
    await live.noise()
    await live.quietUntil(4_000)
    expect(live.reads.map(one => one.at)).toEqual([2_000])
    expect(times(live)).toEqual([2_330])
  })

  it('is in the message when the microphone is muted right after it', async () => {
    const live = start()
    await live.voiced(960)
    await live.quietUntil(1_408)
    await live.noise()
    live.session.setMuted(true)
    await live.quietUntil(5_000)
    // From the press on, as for anybody who was speaking.
    expect(live.reads.map(one => one.at)).toEqual([1_040, 3_472])
    expect(live.reads[1]?.audio.filter(sample => sample > 0.5)).toHaveLength((960 + 64) * 16)
    expect(live.sent).toHaveLength(1)
  })
})

describe('without a verdict the pause is what it was', () => {
  it.each<[string, Answer<number | null>[]]>([
    // What `scoreTurn` makes of a 409, a 500, a 503 and a page in place of an answer.
    ['no answer to the first question', [null]],
    ['no answer to the second', [1, null]],
    ['a question that failed', [new Error('gone')]],
    ['a first question that hangs', ['hang', 1]],
    ['a second question that hangs', [1, 'hang']],
    ['an answer after the message has gone', [1, { value: 1, after: 1_500 }]],
    ['one that would have made it wait', [0.1, { value: 0.1, after: 1_500 }]],
  ])('for %s', async (_name, scores) => {
    const live = start({ scores })
    await live.voiced(960)
    await live.quietUntil(1_984)
    expect(live.reads).toEqual([])
    await live.quietUntil(6_000)
    expect(live.reads.map(one => one.at)).toEqual([2_000])
    expect(live.sent).toMatchObject([{ at: 2_330, speech: { why: 'pause', pause: 2_000 } }])
    expect(live.asks.every(one => one.signal.aborted)).toBe(true)
  })

  it('and the second question is not asked when the first had no answer', async () => {
    const live = start({ scores: [null] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.asks).toHaveLength(1)
    expect(live.sent[0]?.speech).toEqual({ began: 3_290, ended: 2_330, why: 'pause', pause: 2_000 })
  })

  it('and an answer that is late still counts before it is over', async () => {
    const yes = start({ scores: [1, { value: 1, after: 800 }] })
    await yes.voiced(960)
    await yes.quietUntil(4_000)
    expect([yes.reads.map(one => one.at), times(yes)]).toEqual([[1_800], [2_130]])
    const no = start({ scores: [0.1, { value: 0.1, after: 800 }], texts: ['And then'] })
    await no.voiced(960)
    await no.quietUntil(4_000)
    expect([no.reads.map(one => one.at), times(no)]).toEqual([[1_800], [3_000]])
  })

  it('and an early reading that failed is done again without a word about it', async () => {
    const live = start({ texts: [new Error('whisper is busy'), 'Run the tests.'] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(live.reads.map(one => one.at)).toEqual([1_040, 2_000])
    // The second time with the silence that has come since.
    expect(live.reads[1]?.audio.length).toBeGreaterThan(live.reads[0]?.audio.length ?? 0)
    expect(live.sent).toMatchObject([{ text: 'Run the tests.', at: 2_330 }])
    expect(live.views.every(view => view.notice === '')).toBe(true)
  })

  it.each([
    ['after the pause', 1_500, 2_540],
    ['after the message is over', 2_500, 3_540],
  ])('and one that fails %s is done again as well', async (_name, after, at) => {
    const live = start({ texts: [{ value: new Error('gone'), after }, 'Run the tests.'] })
    await live.voiced(960)
    await live.quietUntil(5_000)
    expect(live.reads.map(one => one.at)).toEqual([1_040, at])
    expect(live.reads[1]?.audio.filter(sample => sample > 0.5)).toHaveLength(960 * 16)
    expect(live.sent).toMatchObject([{ text: 'Run the tests.', at: at + READ_MS }])
  })

  it('and only a reading that fails twice is told', async () => {
    const live = start({ texts: [new Error('whisper is down')] })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect([live.sent, live.state.view.notice]).toEqual([[], 'Couldn’t transcribe that: whisper is down'])
  })

  it('and a question that comes too late is not asked', async () => {
    const live = start()
    await live.voiced(960)
    await live.quietUntil(480)
    // The page stood still for a while.
    vi.setSystemTime(Date.now() + 500)
    await live.quietUntil(4_000)
    expect([live.asks, times(live)]).toEqual([[], [2_330]])
  })
})

describe('being listened to', () => {
  /** A stretch of speech that is long enough for a murmur. */
  const LONG_MS = MURMUR_AFTER_MS + FRAME_MS

  it.each([
    ['at 0.6 s', normal, [0.1], [600]],
    // The patient pause is asked about later.
    ['once it is known how they sounded', patient, [0.1], [640]],
    ['once they do not sound finished any more', patient, [0.9, 0.2], [1_040]],
    ['never for somebody who sounded finished', normal, [0.95], []],
    ['never when nobody knows', normal, [null], []],
  ])('shows in a nod %s', async (_name, pause, scores, nods) => {
    const live = start({ pause, scores, texts: ['And then'] })
    await live.voiced(1_600)
    await live.quietUntil(5_000)
    expect(live.listener.nods).toEqual(nods)
    expect(live.listener.murmurs).toEqual([])
    expect(live.sent).toHaveLength(1)
  })

  it.each([
    ['and it goes out', 'Run the tests.', []],
    ['and more is waited for', 'And then', [600]],
  ])('is shown at the shortest pause only when that is over %s', async (_name, text, nods) => {
    const live = start({ pause: snappy, scores: [0.1], texts: [{ value: text, after: 40 }] })
    await live.voiced(1_600)
    await live.quietUntil(5_000)
    expect(live.listener.nods).toEqual(nods)
  })

  it('takes a while between two nods, and stops nodding', async () => {
    const live = start({ pause: normal, scores: [0.6], texts: ['And then'] })
    const at: number[] = []
    for (let pause = 0; pause < 12; pause += 1) {
      const before = live.listener.nods.length
      await live.voiced(1_600)
      await live.quietUntil(700)
      if (live.listener.nods.length > before) at.push(Date.now())
    }
    expect(at).toHaveLength(MOST_NODS)
    expect(at.slice(1).every((time, index) => time - (at[index] ?? time) >= NOD_EVERY_MS)).toBe(true)
    // What they tell next is another story.
    await live.quietUntil(5_000)
    await live.voiced(1_600)
    await live.quietUntil(700)
    expect(live.listener.nods).toHaveLength(MOST_NODS + 1)
  })

  it.each([
    ['with the nod', normal, [0.1], 600],
    // Not into the sound of the second question.
    ['after the last question', patient, [0.1], 1_000],
  ])('is heard %s, in what they have been telling for long', async (_name, pause, scores, at) => {
    const live = start({ pause, scores, texts: ['And then'] })
    await live.voiced(LONG_MS)
    await live.quietUntil(1_100)
    expect(live.listener.murmurs).toEqual([at])
    expect(live.recorded).toEqual([{ kind: 'murmured', turn: 0 }])
    // It is no reply, and the pause is what it was.
    expect(live.state.view).toMatchObject({ state: 'hearing', caption: '', lines: [] })
    await live.quietUntil(5_000)
    expect(times(live)).toEqual([turnTimes(pause).limit])
    expect(live.listener.murmurs).toHaveLength(1)
  })

  it.each<[string, number, number[], (live: ReturnType<typeof start>) => void]>([
    ['they have not been telling it for long', 4_000, [0.1], () => undefined],
    ['they might be finished', LONG_MS, [0.6], () => undefined],
    ['chance is against it', LONG_MS, [0.1], (live) => { live.state.chance = 0.5 }],
    ['the microphone hears the speaker', LONG_MS, [0.1], (live) => { live.state.bargeIn = false }],
  ])('is only a nod while %s', async (_name, spoken, scores, prepare) => {
    const live = start({ pause: normal, scores, texts: ['And then'] })
    prepare(live)
    await live.voiced(spoken)
    await live.quietUntil(5_000)
    expect([live.listener.nods.length, live.listener.murmurs, live.recorded]).toEqual([1, [], []])
  })

  it('is heard once in a while only', async () => {
    const live = start({ pause: normal, scores: [0.1], texts: ['And then'] })
    const at: number[] = []
    while (at.length < 2) {
      const before = live.listener.murmurs.length
      await live.voiced(LONG_MS)
      await live.quietUntil(700)
      if (live.listener.murmurs.length > before) at.push(Date.now())
    }
    expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(MURMUR_EVERY_MS)
  })

  it('is over as soon as they go on', async () => {
    const live = start({ pause: normal, scores: [0.1], texts: ['And then'] })
    await live.voiced(LONG_MS)
    await live.quietUntil(700)
    const { hushed } = live.listener
    await live.voiced(FRAME_MS * 3)
    expect(live.listener.hushed).toBeGreaterThan(hushed)
  })

  it('is in no words that are sent, and changes no pause when the microphone hears some of it', async () => {
    const text = 'Then we went up the hill. Mm-hmm. And it was dark.'
    const live = start({ pause: normal, scores: [0.1], texts: [text] })
    await live.voiced(LONG_MS)
    await live.quietUntil(640)
    await live.noise()
    await live.quietUntil(5_000)
    expect(live.sent.map(one => [one.text, one.at])).toEqual([['Then we went up the hill. And it was dark.', 1_290]])

    // Without a murmur they are the user's own.
    const plain = start({ pause: normal, scores: [0.1], texts: [text] })
    plain.state.hasMurmur = false
    await plain.voiced(LONG_MS)
    await plain.quietUntil(5_000)
    expect(plain.sent.map(one => one.text)).toEqual([text])
  })

  it('never makes an answer to a permission of what was said', async () => {
    const live = start({ pause: normal, scores: [0.1], texts: ['Mm-hmm. Yes.'] })
    await live.voiced(LONG_MS)
    await live.quietUntil(700)
    expect(live.listener.murmurs).toHaveLength(1)
    live.askPermission()
    await live.quietUntil(5_000)
    expect(live.sent).toMatchObject([{ text: 'Yes.', heard: '' }])
  })

  it('is not shown while a permission is being asked for', async () => {
    const live = start({ pause: normal, scores: [0.1], texts: ['And then'] })
    live.askPermission()
    await live.voiced(LONG_MS)
    await live.quietUntil(5_000)
    expect([live.listener.nods, live.listener.murmurs]).toEqual([[], []])
  })
})

describe('whether the host can be asked', () => {
  it('is looked at in every silence, and needs nothing at all while it cannot', async () => {
    const live = start({ ready: false })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect([live.asks, times(live), live.timers]).toEqual([[], [2_330], [2_000 - 192]])
    live.state.ready = true
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(times(live).at(-1)).toBe(1_500)
    live.state.ready = false
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect([live.asks.length, times(live).at(-1)]).toEqual([2, 2_330])
  })

  it('makes no difference to an ear that has nobody to ask', async () => {
    const live = start({ ready: 'none' })
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect([times(live), live.timers]).toEqual([[2_330], [2_000 - 192]])
  })

  it.each([
    ['before the second question', [1], 'Run the tests.', 800],
    ['after it sounded finished', [1], 'Run the tests.', 1_408],
    ['after it sounded unfinished', [0.1], 'And then', 1_984],
  ])('lets the pause count when it ends %s, as it does when the page goes out of view', async (_name, scores, text, at) => {
    const live = start({ scores, texts: [text] })
    await live.voiced(960)
    await live.quietUntil(at)
    live.state.ready = false
    await live.quietUntil(4_000)
    expect(live.reads.at(-1)?.at).toBe(2_000)
    expect(live.sent).toMatchObject([{ at: 2_330, speech: { why: 'pause' } }])
  })
})

describe('what ends the asking', () => {
  const changes: [string, (live: ReturnType<typeof start>) => void][] = [
    ['the microphone is muted', (live) => { live.session.setMuted(true) }],
    ['the microphone is lost', (live) => { live.session.micLost() }],
  ]
  it.each(changes.flatMap(([name, change]) => [
    // A question is on its way, the words are on their way, and they are there.
    [name, 608, change] as const, [name, 1_024, change] as const, [name, 1_152, change] as const, [name, 1_440, change] as const,
  ]))('is that %s after %i ms: what was said goes out at the pause', async (_name, at, change) => {
    const live = start({ texts: ['Run the tests.'] })
    await live.voiced(960)
    await live.quietUntil(at)
    change(live)
    await live.quietUntil(4_000)
    expect(live.reads.at(-1)?.at).toBe(2_000)
    expect(times(live)).toEqual([2_330])
    expect(live.asks.every(one => one.signal.aborted)).toBe(true)
  })

  it('is that the microphone is muted while they speak', async () => {
    const live = start()
    await live.voiced(960)
    live.session.setMuted(true)
    await live.quietUntil(4_000)
    expect([live.asks, times(live)]).toEqual([[], [2_330]])
  })

  it('is that it is muted while more is waited for: what was said goes out at once', async () => {
    const live = start({ scores: [0.1], texts: ['And then'] })
    await live.voiced(960)
    await live.quietUntil(2_496)
    live.session.setMuted(true)
    await live.quietUntil(4_000)
    expect(live.reads.map(one => one.at)).toEqual([1_600, 2_496])
    expect(times(live)).toEqual([2_826])
  })

  it.each([608, 1_152])('is that voice ends or moves to another page after %i ms: nothing is sent any more', async (at) => {
    const live = start()
    await live.voiced(960)
    await live.quietUntil(at)
    const reads = live.reads.length
    live.session.close()
    await live.quietUntil(6_000)
    expect([live.sent, live.reads.length, live.asks.every(one => one.signal.aborted)]).toEqual([[], reads, true])
  })

  it('is another ear, for which nothing of the silence counts', async () => {
    const live = start()
    await live.voiced(960)
    await live.quietUntil(608)
    live.session.setEar({ kind: 'audio', transcribe: () => Promise.resolve('Read by another.') })
    await live.quietUntil(4_000)
    expect([live.asks.length, live.reads, live.sent.map(one => [one.text, one.at])]).toEqual([1, [], [['Read by another.', 2_000]]])
    expect(live.asks[0]?.signal.aborted).toBe(true)
  })

  it('waits with another ear until the message is out', async () => {
    const live = start()
    await live.voiced(960)
    await live.quietUntil(608)
    const exchanged = vi.fn()
    live.session.whenAtRest(exchanged)
    await live.quietUntil(1_472)
    expect(exchanged).not.toHaveBeenCalled()
    await live.quietUntil(1_536)
    live.session.host({ type: 'turn-end', turn: 1 })
    expect([exchanged.mock.calls.length, times(live)]).toEqual([1, [1_500]])
  })

  it.each([
    [snappy, 1_000],
    [normal, 1_200],
  ])('is another setting, which counts from the next look on (%i ms)', async (pause, at) => {
    const live = start()
    await live.voiced(960)
    await live.quietUntil(704)
    live.state.pause = pause
    await live.quietUntil(4_000)
    expect(live.reads.map(one => one.at)).toEqual([at])
    expect(times(live)).toEqual([at + READ_MS])
  })

  it('is an utterance that has lasted as long as one may, which goes out with the words that are there', async () => {
    const live = start()
    await live.voiced(MAX_UTTERANCE_MS - 1_392)
    await live.quietUntil(4_000)
    expect(live.reads.map(one => one.at)).toEqual([1_040])
    expect(live.sent).toMatchObject([{ text: 'Run the tests.', at: 1_408, speech: { began: MAX_UTTERANCE_MS + 16, why: 'cap' } }])
  })

  it('is such an utterance also when something is just being said, which is read as well', async () => {
    const live = start()
    await live.voiced(MAX_UTTERANCE_MS - 1_408)
    await live.quietUntil(1_376)
    await live.noise()
    await live.quietUntil(4_000)
    // One frame less of voice than above, so the limit is reached one frame later, in the middle of the noise.
    expect(live.reads.map(one => one.at)).toEqual([1_040, 1_440])
    expect((live.reads[1]?.audio.length ?? 0) - (live.reads[0]?.audio.length ?? 0)).toBeGreaterThanOrEqual((1_440 - 1_040 - 32) * 16)
    expect(live.sent).toHaveLength(1)
  })
})

describe('a permission that is being asked for', () => {
  it('takes a yes no sooner and no later than without the model', async () => {
    const live = start({ texts: ['Yes.'] })
    live.askPermission()
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect([live.asks, times(live)]).toEqual([[], [2_330]])
    live.session.askAnswered('p1')
    await live.voiced(960)
    await live.quietUntil(4_000)
    expect(times(live).at(-1)).toBe(1_500)
  })

  it.each([
    ['before it is known how that sounded', 800, [1], 'Yes.', 2_000],
    ['before the short wait is over', 1_408, [1], 'Yes.', 2_000],
    ['while more is waited for', 2_496, [0.1], 'Yes, and', 2_496],
  ])('sends what was already said at the pause when it comes %s', async (_name, at, scores, text, readAt) => {
    const live = start({ scores, texts: [text] })
    await live.voiced(960)
    await live.quietUntil(at)
    live.askPermission()
    await live.quietUntil(4_000)
    expect(live.reads.at(-1)?.at).toBe(readAt)
    expect(times(live)).toEqual([readAt + READ_MS])
  })
})

describe('Chrome’s recognizer', () => {
  it('is asked nothing, and sets the timers it always did', async () => {
    const live = start({ chrome: true })
    await live.voiced(960)
    live.hear('run the tests')
    await live.quietUntil(256)
    live.hear('run the tests on the laptop')
    await live.quietUntil(1_216)
    await live.voiced(960)
    live.hear('run the tests on the laptop now')
    await live.quietUntil(4_000)
    live.session.setMuted(true)
    // One for each end of the voice, and one for the words that came after the first.
    expect(live.timers).toEqual([2_000 - 192, 2_000 - 256, 2_000 - 192])
    expect([live.asks, live.reads]).toEqual([[], []])
    expect(live.sent).toHaveLength(1)
    expect(live.sent[0]?.speech).not.toHaveProperty('pauses')
    expect(live.sent[0]?.speech).not.toHaveProperty('turnP1')
  })
})
