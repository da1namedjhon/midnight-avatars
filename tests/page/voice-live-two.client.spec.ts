// A talk with two avatars on the page: which of them is heard when, and what the host is told of it. It goes
// on by itself there, so the page says when a turn sounds, that the user has spoken, and with what they say
// next, which lines they never heard. Microphone frames, the recognizer's text and the host's events are
// played; the turn-taking and the queue of speech are the real ones, on one clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceHostError } from '../../page/voice-live-host.ts'
import type { ConversationEvent, SayFacts } from '../../page/voice-live-host.ts'
import { CHANGE_MS, createLiveOutput } from '../../page/voice-live-output.ts'
import type { SentenceAudio, SentenceCue, SentenceVoice, SpokenBy } from '../../page/voice-live-output.ts'
import { createTranscriptTracker } from '../../page/voice-live-recognizer.ts'
import { INITIAL_VIEW, startLiveSession } from '../../page/voice-live-session.ts'
import type { LiveSession, LiveView } from '../../page/voice-live-session.ts'
import { createTwoVoices } from '../../page/voice-live-two.ts'
import { createSpeechDetector, VAD_FRAME_SAMPLES } from '../../page/voice-vad.ts'

const FRAME_MS = 32
const EVE: SpokenBy = { place: 1, avatar: 'eve', voice: 'af_heart' }
const UNA: SpokenBy = { place: 2, avatar: 'una', voice: 'am_puck' }
const NAMES = { eve: { id: 'eve', name: 'Eve', colour: '#b5e0ff' }, una: { id: 'una', name: 'Una', colour: '#ffe08a' } }

interface Options {
  say?: (text: string) => Promise<number>
  /** Texts whose sound never arrives. */
  slow?: string
}

function start(options: Options = {}) {
  const tracker = createTranscriptTracker()
  const detector = createSpeechDetector()
  const clock = {
    now: () => Date.now(),
    setTimer: (handler: () => void, delayMs: number) => setTimeout(handler, delayMs) as unknown as number,
    clearTimer: (id: number) => { clearTimeout(id) },
  }
  /** On the speaker; the first of them sounds. */
  let queue: { text: string; cue: SentenceCue }[] = []
  /** Everything that sounded, with the voice it was said in and when. */
  const heard: { text: string; voice: string | undefined; at: number }[] = []
  const begin = (): void => { queue[0]?.cue.onStart() }
  const piece = (text: string, by: SpokenBy | undefined): SentenceAudio => ({
    ready: text === options.slow ? new Promise(() => undefined) : Promise.resolve(),
    play: (cue) => {
      queue.push({ text, cue: { ...cue, onStart: () => {
        heard.push({ text, voice: by?.voice, at: Date.now() })
        cue.onStart()
      } } })
      if (queue.length === 1) begin()
    },
    drop: () => undefined,
  })
  const voice: SentenceVoice = {
    chunks: text => [text],
    prepare: (text, _said, by) => piece(text, by),
    record: (sound, _place, by) => piece(sound.file, by),
    duck: () => undefined,
    cancel: () => { queue = [] },
  }
  /** What the host was told, in this order. */
  const told: string[] = []
  const interrupts: (AbortSignal | undefined)[] = []
  const said: { text: string; heard: string | undefined; facts: Pick<SayFacts, 'cut' | 'dropped'> }[] = []
  let view: LiveView = INITIAL_VIEW
  let turn = 0
  const output = createLiveOutput(voice, {
    onSentence: (sentence, audible) => { session.sounded(sentence, audible) },
    onSound: () => { session.soundPlays() },
    onError: () => undefined,
    onRefused: () => true,
    onChange: () => { session.outputChanged() },
  }, clock)
  const session: LiveSession = startLiveSession({
    ...clock,
    ear: { kind: 'text', transcript: { ...tracker, listeningSince: () => -Infinity } },
    output,
    muted: false,
    canInterrupt: () => true,
    pauseMs: () => 600,
    say: async (text, heardOf, _chat, { cut, dropped }) => {
      told.push(`say ${text}`)
      said.push({ text, heard: heardOf, facts: { ...cut === undefined ? {} : { cut }, ...dropped === undefined ? {} : { dropped } } })
      if (options.say !== undefined) return options.say(text)
      turn = Math.max(turn, 100) + 1
      return turn
    },
    interrupt: (...[cut, until]) => {
      told.push(`interrupt ${cut}`)
      interrupts.push(until)
    },
    sounding: (sounds) => { told.push(`sounding ${sounds}`) },
    speaker: avatar => avatar === undefined ? undefined : NAMES[avatar as keyof typeof NAMES],
    publish: (next) => { view = next },
    fatal: () => undefined,
    log: () => undefined,
    record: () => undefined,
  })
  const mic = async (probability: number, ms: number): Promise<void> => {
    for (let elapsed = 0; elapsed < ms; elapsed += FRAME_MS) {
      await vi.advanceTimersByTimeAsync(FRAME_MS)
      session.frame(new Float32Array(VAD_FRAME_SAMPLES).fill(probability), detector.push(probability, FRAME_MS))
    }
  }
  const host = async (event: ConversationEvent): Promise<void> => {
    session.host(event)
    await vi.advanceTimersByTimeAsync(0)
  }
  let index = 0
  /** All that was recognized; the list repeats it with every utterance. */
  const words: string[] = []
  const hear = (text: string): void => {
    words.push(text)
    tracker.update(words.map((one, at) => ({ text: one, final: at < words.length - 1 })))
    session.heardText()
  }
  return {
    session, told, said, interrupts, heard, host, hear,
    view: () => view,
    texts: () => heard.map(one => one.text),
    playing: () => queue[0]?.text ?? '',
    voiced: (ms: number) => mic(0.9, ms),
    quiet: (ms: number) => mic(0.02, ms),
    /** A sentence of one of the two, or without one, of a host that knows of one avatar. */
    line: (of: number, text: string, by?: SpokenBy, follows?: number, source: 'reply' | 'news' = 'reply') => {
      index += 1
      return host({ type: 'sentence', turn: of, index, text, source, mood: 'neutral', ...by === undefined ? {} : { by }, ...follows === undefined ? {} : { follows } })
    },
    sound: (of: number, file: string, by: SpokenBy, follows?: number) => {
      index += 1
      return host({ type: 'sound', turn: of, index, source: 'reply', sound: { avatar: by.avatar, file, thinking: false }, by, ...follows === undefined ? {} : { follows } })
    },
    end: (of: number, follows?: number) => host({ type: 'turn-end', turn: of, ...follows === undefined ? {} : { follows } }),
    /** The sounding piece ends, and the time between two voices goes by. */
    finish: async (wait = CHANGE_MS): Promise<void> => {
      const done = queue.shift()
      begin()
      done?.cue.onEnd()
      await vi.advanceTimersByTimeAsync(wait)
    },
    /** Say something from the first frame to the end of the pause. */
    speak: async (text: string): Promise<void> => {
      await mic(0.9, 320)
      hear(text)
      await mic(0.02, 800)
    },
  }
}
type Live = ReturnType<typeof start>

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The first says something, and what the second says to that is here as well. */
async function exchange(options: Options = {}): Promise<Live> {
  const live = start(options)
  await live.line(1, 'The lake is quiet.', EVE)
  await live.end(1)
  await live.line(2, 'It is not.', UNA, 1)
  await live.line(2, 'Listen to it.', UNA, 1)
  await live.end(2, 1)
  return live
}

describe('two avatars', () => {
  it('speak one after the other, each with its voice, name and colour, a moment apart and never at once', async () => {
    const live = await exchange()
    expect([live.texts(), live.view().talking, live.view().caption]).toEqual([['The lake is quiet.'], 'eve', 'The lake is quiet.'])
    const over = Date.now()
    await live.finish(CHANGE_MS - 1)
    // Nobody is heard now, and it is still their talk.
    expect([live.texts(), live.view().state, live.view().talking, live.view().caption]).toEqual([['The lake is quiet.'], 'speaking', 'eve', 'The lake is quiet.'])
    await vi.advanceTimersByTimeAsync(1)
    expect(live.heard.at(-1)).toEqual({ text: 'It is not.', voice: 'am_puck', at: over + CHANGE_MS })
    expect([live.view().talking, live.view().caption]).toEqual(['una', 'It is not.'])
    const next = Date.now()
    await live.finish(0)
    // The same voice goes on at once.
    expect(live.heard.at(-1)).toEqual({ text: 'Listen to it.', voice: 'am_puck', at: next })
    await live.finish()
    expect([live.view().state, live.view().talking, live.view().caption]).toEqual(['listening', undefined, ''])
    expect(live.view().lines.map(({ who, text, avatar, by }) => [who, text, avatar, by?.name])).toEqual([
      ['voice', 'The lake is quiet.', 'eve', 'Eve'], ['voice', 'It is not.', 'una', 'Una'], ['voice', 'Listen to it.', 'una', 'Una'],
    ])
  })

  it('has every turn told once, when its first sentence sounds, and says nothing on the user’s behalf', async () => {
    const live = await exchange()
    expect(live.told).toEqual(['sounding 1'])
    await live.finish()
    expect(live.told).toEqual(['sounding 1', 'sounding 2'])
    await live.finish()
    await live.finish()
    expect([live.told, live.said]).toEqual([['sounding 1', 'sounding 2'], []])
  })

  it('go on when the next line comes only after the one before is over', async () => {
    const live = start()
    await live.line(1, 'One.', EVE)
    await live.end(1)
    await live.finish(1_000)
    expect(live.view().state).toBe('listening')
    const at = Date.now()
    await live.line(2, 'Two.', UNA, 1)
    // The silence is long over.
    expect(live.heard.at(-1)).toEqual({ text: 'Two.', voice: 'am_puck', at })
  })

  it('go on over a turn in which the other had nothing to say', async () => {
    const live = start()
    await live.line(1, 'One.', EVE)
    await live.end(1)
    await live.end(2, 1)
    await live.finish()
    expect([live.view().state, live.told]).toEqual(['listening', ['sounding 1']])
    await live.speak('go on')
    expect(live.said.at(-1)).toMatchObject({ text: 'go on', facts: {} })
  })

  it('are both heard before the news, which is told as sounding as well', async () => {
    const live = start()
    await live.line(1, 'One.', EVE)
    await live.line(3, 'The build is done.', EVE, undefined, 'news')
    await live.end(3)
    await live.end(1)
    await live.line(2, 'Two.', UNA, 1)
    await live.end(2, 1)
    for (let n = 0; n < 3; n += 1) await live.finish()
    expect(live.texts()).toEqual(['One.', 'Two.', 'The build is done.'])
    expect(live.told).toEqual(['sounding 1', 'sounding 2', 'sounding 3'])
  })

  it('make their recorded sounds with the queue, and a turn sounds with its first sentence', async () => {
    const live = start()
    await live.sound(1, 'laugh-1.wav', UNA)
    await live.line(1, 'One.', UNA)
    expect([live.texts(), live.told]).toEqual([['laugh-1.wav'], []])
    await live.finish(0)
    expect([live.texts(), live.told]).toEqual([['laugh-1.wav', 'One.'], ['sounding 1']])
  })

  it('are told as sounding when their words are only shown, because nothing can play them', async () => {
    const live = start()
    await live.line(1, '```', EVE)
    await live.end(1)
    expect(live.told).toEqual(['sounding 1'])
  })
})

describe('speech over two avatars', () => {
  it('during the first line stops both: the first was cut off, and the second never heard', async () => {
    const live = await exchange()
    await live.voiced(320)
    live.hear('wait a moment')
    expect([live.told, live.playing()]).toEqual([['sounding 1', 'interrupt 1'], ''])
    await live.quiet(800)
    expect(live.said).toEqual([{ text: 'wait a moment', heard: 'The lake is quiet.', facts: { cut: 1, dropped: [2] } }])
    expect(live.texts()).toEqual(['The lake is quiet.'])
  })

  it('between two lines leaves the first whole, and the second never heard', async () => {
    const live = await exchange()
    await live.finish(100)
    await live.voiced(320)
    // Held until it is clear that somebody speaks, and not only listens.
    live.hear('wait a moment')
    await live.quiet(800)
    expect([live.told, live.texts()]).toEqual([['sounding 1', 'interrupt 1', 'say wait a moment'], ['The lake is quiet.']])
    expect(live.said).toEqual([{ text: 'wait a moment', heard: undefined, facts: { dropped: [2] } }])
  })

  it('while nothing sounds and the next line is still to come ends the exchange, and that line is not played', async () => {
    const live = start()
    await live.line(1, 'One.', EVE)
    await live.end(1)
    await live.finish(1_000)
    await live.voiced(320)
    live.hear('wait a moment')
    expect(live.told).toEqual(['sounding 1', 'interrupt 1'])
    // The host had begun it before it was told.
    await live.line(2, 'Two.', UNA, 1)
    await live.end(2, 1)
    await live.quiet(800)
    expect([live.texts(), live.said]).toEqual([['One.'], [{ text: 'wait a moment', heard: undefined, facts: { dropped: [2] } }]])
    expect(live.told.filter(one => one.startsWith('interrupt'))).toEqual(['interrupt 1'])
  })

  it('during the second line names that one, with the words that were heard, and the one that came after it', async () => {
    const live = await exchange()
    await live.finish()
    await live.line(3, 'I do listen.', EVE, 2)
    await live.finish(0)
    expect(live.playing()).toBe('Listen to it.')
    await live.voiced(320)
    live.hear('stop that please')
    await live.quiet(800)
    expect(live.told).toEqual(['sounding 1', 'sounding 2', 'interrupt 2', 'say stop that please'])
    expect(live.said).toEqual([{ text: 'stop that please', heard: 'It is not. Listen to it.', facts: { cut: 2, dropped: [3] } }])
  })

  it('names a line that arrives between the speech and the message as well, and plays none that goes on from it', async () => {
    const live = await exchange()
    await live.finish()
    await live.voiced(320)
    live.hear('stop that please')
    await live.line(3, 'Late.', EVE, 2)
    await live.end(3, 2)
    await live.line(4, 'Later.', UNA, 3)
    await live.quiet(800)
    expect(live.said[0]?.facts).toEqual({ cut: 2, dropped: [3, 4] })
    await live.line(5, 'Latest.', EVE, 4)
    await live.quiet(1_000)
    expect(live.texts()).toEqual(['The lake is quiet.', 'It is not.'])
  })

  it('over a line whose sound has not arrived names it as never heard', async () => {
    const live = start({ slow: 'Two.' })
    await live.line(1, 'One.', EVE)
    await live.end(1)
    await live.line(2, 'Two.', UNA, 1)
    await live.finish(2_000)
    expect(live.view().state).toBe('thinking')
    await live.speak('wait a moment')
    expect(live.told).toEqual(['sounding 1', 'interrupt 1', 'say wait a moment'])
    expect(live.said[0]).toMatchObject({ heard: undefined, facts: { dropped: [2] } })
  })

  it('over a recorded sound alone cuts a turn of which no word was heard', async () => {
    const live = start()
    await live.line(1, 'One.', EVE)
    await live.end(1)
    await live.sound(2, 'laugh-1.wav', UNA, 1)
    await live.line(2, 'Two.', UNA, 1)
    await live.finish()
    expect(live.playing()).toBe('laugh-1.wav')
    await live.voiced(320)
    live.hear('stop that please')
    await live.quiet(800)
    expect([live.told, live.said[0]]).toEqual([
      ['sounding 1', 'interrupt 2', 'say stop that please'], { text: 'stop that please', heard: '', facts: { cut: 2 } },
    ])
  })

  it('is followed by a new exchange, of which every line is played again', async () => {
    const live = await exchange()
    await live.speak('wait a moment')
    await live.line(101, 'Yes?', UNA)
    await live.end(101)
    await live.line(102, 'We wait.', EVE, 101)
    await live.end(102, 101)
    await live.finish()
    expect(live.texts()).toEqual(['The lake is quiet.', 'Yes?', 'We wait.'])
    await live.finish()
    await live.speak('go on then')
    // What was told is not told again.
    expect(live.said.at(-1)).toEqual({ text: 'go on then', heard: undefined, facts: {} })
  })

  it('keeps news that has not sounded: it is told later, and is not named', async () => {
    const live = await exchange()
    await live.line(3, 'The build is done.', EVE, undefined, 'news')
    await live.end(3)
    await live.speak('wait a moment')
    expect(live.said[0]?.facts).toEqual({ cut: 1, dropped: [2] })
    await live.line(101, 'Yes?', UNA)
    await live.end(101)
    await live.finish()
    expect(live.texts()).toEqual(['The lake is quiet.', 'Yes?', 'The build is done.'])
  })

  it('after news alone has nothing to end', async () => {
    const live = start()
    await live.line(1, 'The build is done.', EVE, undefined, 'news')
    await live.end(1)
    await live.finish()
    await live.speak('thank you very much')
    expect(live.told).toEqual(['sounding 1', 'say thank you very much'])
  })

  it('is told once, however long it lasts', async () => {
    const live = start()
    await live.line(1, 'One.', EVE)
    await live.end(1)
    await live.finish()
    await live.voiced(1_500)
    live.hear('well I have been thinking about that')
    await live.voiced(1_500)
    await live.quiet(2_500)
    expect(live.told).toEqual(['sounding 1', 'interrupt 1', 'say well I have been thinking about that'])
  })

  it('gives the word up once the message is sent, so that it cannot arrive behind it', async () => {
    const live = await exchange()
    await live.voiced(320)
    live.hear('wait a moment')
    expect(live.interrupts.map(one => one?.aborted)).toEqual([false])
    await live.quiet(800)
    expect([live.said.length, live.interrupts.map(one => one?.aborted)]).toEqual([1, [true]])
  })
})

describe('mm-hm to two avatars', () => {
  it('over a line lets both go on', async () => {
    const live = await exchange()
    await live.voiced(288)
    live.hear('mm-hm')
    await live.quiet(800)
    expect([live.playing(), live.told]).toEqual(['The lake is quiet.', ['sounding 1']])
    await live.finish()
    expect(live.texts()).toEqual(['The lake is quiet.', 'It is not.'])
    expect(live.said).toEqual([])
  })

  it('between two lines lets the second go on', async () => {
    const live = await exchange()
    await live.finish(100)
    await live.voiced(288)
    live.hear('mm-hm')
    await live.quiet(800)
    await live.finish()
    expect(live.texts()).toContain('It is not.')
    expect([live.said, live.told]).toEqual([[], ['sounding 1', 'sounding 2']])
  })
})

describe('Stop with two avatars', () => {
  it('during a line silences it and what follows, and the next words name both', async () => {
    const live = await exchange()
    live.session.stopTalking()
    await vi.advanceTimersByTimeAsync(1_000)
    expect([live.told, live.texts(), live.view().state]).toEqual([['sounding 1', 'interrupt 1'], ['The lake is quiet.'], 'listening'])
    await live.speak('now then listen')
    expect(live.said[0]).toEqual({ text: 'now then listen', heard: 'The lake is quiet.', facts: { cut: 1, dropped: [2] } })
  })

  it('between two lines keeps the second from beginning', async () => {
    const live = await exchange()
    await live.finish(100)
    live.session.stopTalking()
    await vi.advanceTimersByTimeAsync(1_000)
    expect([live.told, live.texts()]).toEqual([['sounding 1', 'interrupt 1'], ['The lake is quiet.']])
    await live.speak('now then listen')
    expect(live.said[0]).toEqual({ text: 'now then listen', heard: undefined, facts: { dropped: [2] } })
  })

  it('is over with the next message, whose answer is played', async () => {
    const live = await exchange()
    live.session.stopTalking()
    await live.speak('now then listen')
    await live.line(101, 'Yes.', EVE)
    expect(live.playing()).toBe('Yes.')
  })
})

describe('a message that does not arrive', () => {
  it('has the next one tell what it would have told', async () => {
    const answers = [() => Promise.reject(new VoiceHostError('busy', false)), () => Promise.resolve(101)]
    const live = await exchange({ say: () => answers.shift()?.() ?? Promise.resolve(102) })
    await live.speak('wait a moment')
    await live.speak('are you there')
    expect(live.said.map(one => [one.heard, one.facts])).toEqual([
      ['The lake is quiet.', { cut: 1, dropped: [2] }], ['The lake is quiet.', { cut: 1, dropped: [2] }],
    ])
    await live.line(101, 'Yes?', UNA)
    await live.end(101)
    await live.finish()
    await live.speak('tell me more please')
    expect(live.said.at(-1)?.facts).toEqual({})
  })
})

describe('a lost connection', () => {
  it('goes on with what two avatars said meanwhile, under their names', async () => {
    const live = await exchange()
    await live.finish()
    live.session.reconnected()
    await live.host({
      type: 'conversation',
      lines: [
        { who: 'voice', text: 'The lake is quiet.', avatar: 'eve' },
        { who: 'voice', text: 'It is not.', avatar: 'una' },
        { who: 'voice', text: 'I hear it.', avatar: 'eve' },
      ],
      reply: { turn: 3, begun: true, avatar: 'eve' },
    })
    expect(live.view().lines.map(one => [one.text, one.by?.name])).toEqual([['The lake is quiet.', 'Eve'], ['It is not.', 'Una'], ['I hear it.', 'Eve']])
    // The rest of the turn that began while there was no stream is spoken.
    await live.line(3, 'And you?', EVE, 2)
    for (let n = 0; n < 3; n += 1) await live.finish()
    expect(live.texts()).toContain('And you?')
    expect(live.told).toContain('sounding 3')
  })
})

describe('a talk with one avatar', () => {
  it('tells the host what it did before, and nothing more', async () => {
    const live = start()
    await live.line(1, 'One.')
    await live.line(1, 'Two.')
    await live.finish(0)
    expect(live.texts()).toEqual(['One.', 'Two.'])
    await live.voiced(320)
    live.hear('wait a moment')
    await live.quiet(800)
    expect(live.told).toEqual(['interrupt 1', 'say wait a moment'])
    expect([live.interrupts, live.said[0]]).toEqual([[undefined], { text: 'wait a moment', heard: 'One. Two.', facts: {} }])
    expect(live.view().lines[0]).toEqual({ id: 1, who: 'voice', text: 'One.' })
  })

  it('is one again as soon as the host says no more of two', async () => {
    const live = await exchange()
    for (let n = 0; n < 3; n += 1) await live.finish()
    await live.line(5, 'Alone now.')
    await live.end(5)
    await live.finish()
    const before = live.told.length
    await live.speak('that is fine with me')
    expect(live.told.slice(before)).toEqual(['say that is fine with me'])
  })
})

describe('what is kept for the host', () => {
  const by = EVE

  it('drops what goes on from a turn that is over, also at second hand', () => {
    const two = createTwoVoices()
    two.comes({ turn: 1, by, isNews: false })
    two.sounds(1)
    expect(two.breakIn()).toBe(1)
    expect(two.breakIn()).toBeUndefined()
    expect(two.comes({ turn: 2, by, follows: 1, isNews: false })).toBe(false)
    expect(two.comes({ turn: 3, by, follows: 2, isNews: false })).toBe(false)
    expect(two.comes({ turn: 4, by, isNews: false })).toBe(true)
    expect(two.comes({ turn: 5, by, follows: 4, isNews: false })).toBe(true)
  })

  it('takes a turn that sounded after all for heard', () => {
    const two = createTwoVoices()
    two.comes({ turn: 1, by, isNews: false })
    two.cuts(1, '')
    two.comes({ turn: 2, by, isNews: false })
    two.sounds(2)
    // The first of them was never heard, and is not the one that was cut off any more.
    expect(two.owed()).toEqual({ dropped: [1] })
    expect(two.owed()).toEqual({ dropped: [] })
  })

  it('says nothing while one avatar talks', () => {
    const two = createTwoVoices()
    expect(two.comes({ turn: 1, isNews: false })).toBe(true)
    expect([two.isOn(), two.sounds(1), two.breakIn(), two.owed()]).toEqual([false, false, undefined, { dropped: [] }])
  })
})
