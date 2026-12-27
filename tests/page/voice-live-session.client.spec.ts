// The live session's turn-taking, driven the way the page drives it: 32 ms
// microphone frames through the real detector, the recognizer's result list
// through the real transcript tracker, and the host's events into the real
// output queue. Only the model, the speaker, the host and the clock are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechRecognizer } from '../../page/voice-browser-recognizer.ts'
import { VoiceHostError } from '../../page/voice-live-host.ts'
import type { PageLine, SayFacts } from '../../page/voice-live-host.ts'
import { createLiveOutput } from '../../page/voice-live-output.ts'
import type { SentenceAudio, SentenceCue, SentenceMood, SentenceVoice } from '../../page/voice-live-output.ts'
import { createTranscriptTracker, startLiveRecognizer } from '../../page/voice-live-recognizer.ts'
import { ANSWER_MS, INITIAL_VIEW, isEcho, LISTENING_MS, startLiveSession, TEXT_WAIT_MS } from '../../page/voice-live-session.ts'
import type { LiveEar, LiveSession, LiveView } from '../../page/voice-live-session.ts'
import type { Speaker } from '../../page/voice-face-name.ts'
import { MAX_UTTERANCE_MS } from '../../page/voice-settings.ts'
import { MAX_PAUSE_MS } from '../../page/voice-text.ts'
import { createSpeechDetector, VAD_FRAME_SAMPLES } from '../../page/voice-vad.ts'

const FRAME_MS = 32
/** The snappy preset. */
const PAUSE = 600

interface Options {
  bargeIn?: boolean
  /** Use the local recognizer, answering each utterance with the next of these. */
  transcripts?: (string | Error)[]
  /** With {@link transcripts}: recognizes in place of them. */
  transcribe?: () => Promise<string>
  /** Never finish synthesizing anything. */
  slowVoice?: boolean
  /** What `say` does instead of answering with the next turn number. */
  say?: (text: string) => Promise<number>
  /** Recognize through the real recognizer module, on this browser. */
  chrome?: ReturnType<typeof lateChrome>
  /** Begin with the microphone muted. */
  muted?: boolean
  /** Whose voice it is at the moment. */
  speaker?: () => Speaker | undefined
  /** The pieces that a sentence is spoken in; left out for one. */
  chunks?: (text: string) => string[]
}

/**
 * Chrome's recognizer in front of a speech service that takes its time: words
 * arrive `lagMs` after they were said, as another finished entry of the run they
 * were said into. An abort gives up on what is still on its way.
 */
function lateChrome(lagMs: number) {
  const chrome = { lagMs, starts: 0, aborts: 0, say: (_text: string): void => undefined }
  class Recognizer implements SpeechRecognizer {
    lang = ''
    continuous = false
    interimResults = false
    onresult: SpeechRecognizer['onresult'] = null
    onend: SpeechRecognizer['onend'] = null
    onerror: SpeechRecognizer['onerror'] = null
    private results: string[] = []
    private coming: NodeJS.Timeout[] = []
    constructor() {
      chrome.say = (text) => { this.coming.push(setTimeout(() => { this.answer(text) }, chrome.lagMs)) }
    }

    start(): void {
      chrome.starts += 1
      this.results = []
    }

    stop(): void { setTimeout(() => { this.onend?.() }, 40) }
    abort(): void {
      chrome.aborts += 1
      for (const timer of this.coming) clearTimeout(timer)
      setTimeout(() => {
        this.onerror?.({ error: 'aborted' } as Parameters<NonNullable<SpeechRecognizer['onerror']>>[0])
        this.onend?.()
      }, 40)
    }

    private answer(text: string): void {
      this.results.push(text)
      const list = this.results.map(one => ({ isFinal: true, item: () => ({ transcript: one }) }))
      this.onresult?.({ results: { length: list.length, item: (index: number) => list[index] } } as unknown as
        Parameters<NonNullable<SpeechRecognizer['onresult']>>[0])
    }
  }
  return Object.assign(chrome, { Recognizer })
}

/** A speaker that plays each piece until told it is over. */
function speaker(slow: boolean, chunks: (text: string) => string[]) {
  let queue: { text: string; cue: SentenceCue }[] = []
  const log: string[] = []
  /** What each piece was to be said in. */
  const moods: string[] = []
  const piece = (text: string): SentenceAudio => ({
    ready: slow ? new Promise(() => undefined) : Promise.resolve(),
    play: (cue) => {
      queue.push({ text, cue })
      if (queue.length === 1) cue.onStart()
    },
    drop: () => undefined,
  })
  const voice: SentenceVoice = {
    chunks,
    prepare: (text, { mood }) => {
      moods.push(mood)
      return piece(text)
    },
    record: sound => piece(sound.file),
    duck: (on) => { log.push(on ? 'duck' : 'restore') },
    cancel: () => {
      queue = []
      log.push('cancel')
    },
  }
  return {
    voice,
    log,
    moods,
    playing: () => queue[0]?.text ?? '',
    /** The sounding piece ends and the next begins. */
    finish: (): void => {
      const done = queue.shift()
      queue[0]?.cue.onStart()
      done?.cue.onEnd()
    },
  }
}

function start(options: Options = {}) {
  const tracker = createTranscriptTracker()
  const detector = createSpeechDetector()
  const speak = speaker(options.slowVoice === true, options.chunks ?? (text => [text]))
  const sent: { text: string; heard: string | undefined; at: number }[] = []
  /** Whether each of them was said while "Chat only" was on. */
  const chats: boolean[] = []
  /** What went with each of them. */
  const facts: SayFacts[] = []
  const recorded: PageLine[] = []
  const interrupts: number[] = []
  const fatals: string[] = []
  /** Whether each of them was another page's doing. */
  const moves: boolean[] = []
  const logs: string[] = []
  const audio: Float32Array[] = []
  const transcripts = [...options.transcripts ?? []]
  let view: LiveView = { ...INITIAL_VIEW, muted: options.muted === true }
  let turn = 0
  const output = createLiveOutput(speak.voice, {
    onSentence: (sentence, audible) => { session.sounded(sentence, audible) },
    onSound: () => { session.soundPlays() },
    onError: (message) => { session.notice(message) },
    onRefused: () => true,
    onChange: () => { session.outputChanged() },
  })
  const recognizer = options.chrome === undefined ? null : startLiveRecognizer({
    Recognizer: options.chrome.Recognizer,
    lang: 'en-US',
    track: {} as MediaStreamTrack,
    muted: false,
    now: () => Date.now(),
    setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
    clearTimer: (id) => { clearTimeout(id) },
  }, { onText: () => { session.heardText() }, onFatal: (message) => { fatals.push(message) } })
  /** When the run of the recognizer that is on began. */
  let running: number | null = -Infinity
  const ear: LiveEar = options.transcripts === undefined
    ? { kind: 'text', transcript: recognizer ?? { ...tracker, listeningSince: () => running } }
    : {
      kind: 'audio',
      transcribe: (samples) => {
        audio.push(samples)
        if (options.transcribe !== undefined) return options.transcribe()
        const next = transcripts.shift() ?? ''
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
      },
    }
  const session: LiveSession = startLiveSession({
    ear,
    output,
    muted: options.muted === true,
    canInterrupt: () => options.bargeIn !== false,
    pauseMs: () => PAUSE,
    say: (text, heard, chat, more) => {
      sent.push({ text, heard, at: Date.now() })
      chats.push(chat)
      facts.push(more)
      if (options.say !== undefined) return options.say(text)
      turn += 1
      return Promise.resolve(turn)
    },
    interrupt: (cut) => { interrupts.push(cut) },
    speaker: () => options.speaker?.(),
    publish: (next) => { view = next },
    fatal: (message, moved) => {
      fatals.push(message)
      moves.push(moved)
    },
    log: (line) => { logs.push(line) },
    record: (line) => { recorded.push(line) },
    now: () => Date.now(),
    setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
    clearTimer: (id) => { clearTimeout(id) },
  })

  /** Feed the microphone for a while: voiced frames or silent ones. */
  const mic = async (probability: number, ms: number): Promise<void> => {
    for (let elapsed = 0; elapsed < ms; elapsed += FRAME_MS) {
      await vi.advanceTimersByTimeAsync(FRAME_MS)
      if (session.deaf()) continue
      session.frame(new Float32Array(VAD_FRAME_SAMPLES).fill(probability), detector.push(probability, FRAME_MS))
    }
  }
  let index = 0
  return {
    session,
    output,
    speak,
    moves,
    sent,
    chats,
    facts,
    recorded,
    interrupts,
    fatals,
    logs,
    audio,
    view: () => view,
    voiced: (ms: number) => mic(0.9, ms),
    quiet: (ms: number) => mic(0.02, ms),
    /** The recognizer's list as it stands now. */
    hear: (text: string, final = false): void => {
      tracker.update(text === '' ? [] : [{ text, final }])
      session.heardText()
    },
    /** The recognizer's list when it is done with all of it. */
    hearFinal: (...texts: string[]): void => {
      tracker.update(texts.map(text => ({ text, final: true })))
      session.heardText()
    },
    /** The recognizer's run ends by itself, and the next one begins with an empty list, at once or in a while. */
    endRun: (startsAfter = 0): void => {
      tracker.restart()
      running = null
      setTimeout(() => { running = Date.now() }, startsAfter)
    },
    /** The recognizer's list with finished entries in front of the open one. */
    hearAll: (...texts: string[]): void => {
      tracker.update(texts.map((text, at) => ({ text, final: at < texts.length - 1 })))
      session.heardText()
    },
    /** One sentence off the host's stream. */
    reply: async (ofTurn: number, text: string, source: 'reply' | 'news' = 'reply', mood: SentenceMood = 'neutral'): Promise<void> => {
      session.host({ type: 'sentence', turn: ofTurn, index, text, source, mood })
      index += 1
      await vi.advanceTimersByTimeAsync(0)
    },
    /** A recorded sound off the host's stream, which with `thinking` only fills the wait for the first sentence. */
    sound: async (ofTurn: number, file: string, thinking = false, source: 'reply' | 'news' = 'reply'): Promise<void> => {
      session.host({ type: 'sound', turn: ofTurn, index, source, sound: { avatar: 'a', file, thinking } })
      await vi.advanceTimersByTimeAsync(0)
    },
    /** The host is done with a turn, or was made to stop it. */
    endTurn: (turn: number, interrupted = false): void => {
      session.host({ type: 'turn-end', turn, ...interrupted ? { interrupted: true } : {} })
    },
  }
}

/** Say one short utterance and let it go out; the recognizer's list repeats everything said before. */
async function say(live: ReturnType<typeof start>, ...texts: string[]): Promise<void> {
  await live.voiced(320)
  live.hearAll(...texts)
  await live.quiet(700)
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('isEcho', () => {
  it('is only words that were being spoken', () => {
    const spoken = ['The tests are green, and it’s deployed.']
    expect(isEcho('tests are green', spoken)).toBe(true)
    expect(isEcho('its deployed', spoken)).toBe(true)
    expect(isEcho('are the tests really green', spoken)).toBe(false)
    expect(isEcho('', spoken)).toBe(false)
    expect(isEcho('stop', [])).toBe(false)
  })
})

describe('ending an utterance', () => {
  it('sends interim text as soon as the pause has run, counted from the end of the voice', async () => {
    const live = start()
    await live.voiced(960)
    live.hear('check the build')
    const voiceEndedAt = Date.now()
    await live.quiet(1_000)
    expect(live.sent).toEqual([{ text: 'check the build', heard: undefined, at: voiceEndedAt + PAUSE }])
    expect(live.view().lines).toEqual([{ id: 1, who: 'you', text: 'check the build' }])
  })

  it('shows the words while they are being said', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('check the')
    expect(live.view()).toMatchObject({ state: 'hearing', transcript: 'check the' })
  })

  it('takes speech inside the pause as the same utterance', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('check the build')
    await live.quiet(480)
    await live.voiced(640)
    live.hear('check the build on the laptop')
    await live.quiet(448)
    expect(live.sent).toEqual([])
    await live.quiet(300)
    expect(live.sent.map(one => one.text)).toEqual(['check the build on the laptop'])
  })

  it('does not let a noise inside the pause restart it', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('check the build')
    const voiceEndedAt = Date.now()
    await live.quiet(384)
    await live.voiced(32)
    await live.quiet(600)
    expect(live.sent).toHaveLength(1)
    expect((live.sent[0]?.at ?? 0) - voiceEndedAt).toBeLessThanOrEqual(PAUSE + FRAME_MS)
  })

  it('waits for text that is late, then sends it once it holds still', async () => {
    const live = start()
    await live.voiced(640)
    await live.quiet(PAUSE + 100)
    expect(live.sent).toEqual([])
    live.hear('check')
    await live.quiet(64)
    live.hear('check it')
    await live.quiet(200)
    expect(live.sent).toEqual([])
    await live.quiet(100)
    expect(live.sent.map(one => one.text)).toEqual(['check it'])
  })

  it('drops an utterance nobody could read, and the text that turns up after', async () => {
    const live = start()
    await live.voiced(640)
    await live.quiet(PAUSE + 1_300)
    expect(live.view().state).toBe('listening')
    live.hear('mumble')
    await live.quiet(2_000)
    expect(live.sent).toEqual([])
    expect(live.view().transcript).toBe('')
  })

  it('keeps a late final result of a sent utterance out of the next one', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('check the bilt')
    await live.quiet(700)
    live.hear('check the build', true)
    await live.voiced(100)
    live.hear('check the build', true)
    await live.voiced(500)
    live.hearAll('check the build', 'and the tests')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['check the bilt', 'and the tests'])
  })

  it('ignores a click', async () => {
    const live = start()
    await live.voiced(64)
    await live.quiet(2_000)
    expect(live.sent).toEqual([])
    expect(live.view().state).toBe('listening')
  })
})

describe('an utterance whose text runs behind the voice', () => {
  it('is not over before the recognizer has said anything of its end', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('look at the server and tell me')
    await live.voiced(480)
    await live.quiet(960)
    expect(live.sent).toEqual([])
    live.hear('look at the server and tell me who is using it')
    await live.quiet(300)
    expect(live.sent.map(one => one.text)).toEqual(['look at the server and tell me who is using it'])
    expect(live.facts[0]?.speech).toMatchObject({ why: 'still', pause: PAUSE, textLast: 960 })
  })

  it('is not over while words are still coming, however finished it looks', async () => {
    const live = start()
    await live.voiced(960)
    live.hear('I want the tree to be taller')
    await live.quiet(448)
    live.hear('I want the tree to be taller but not')
    await live.quiet(192)
    expect(live.sent).toEqual([])
    live.hear('I want the tree to be taller but not the whole')
    await live.quiet(192)
    live.hear('I want the tree to be taller but not the whole garden')
    await live.quiet(300)
    expect(live.sent.map(one => one.text)).toEqual(['I want the tree to be taller but not the whole garden'])
  })

  it.each([
    ['held still in time', 'interim', 320, PAUSE],
    ['was finished just before the pause was over', 'final', 576, PAUSE],
    ['ends with the mark of a finished sentence', 'interim', 224, 400],
  ] as const)('goes out with the pause when it %s', async (_, kind, after, pause) => {
    const live = start()
    await live.voiced(960)
    live.hear('check the')
    const voiceEndedAt = Date.now()
    await live.quiet(after)
    const text = pause === PAUSE ? 'check the build' : 'Check the build.'
    if (kind === 'final') live.hearFinal(text)
    else live.hear(text)
    await live.quiet(700)
    expect(live.sent).toEqual([{ text, heard: undefined, at: voiceEndedAt + pause }])
    expect(live.facts[0]?.speech).toMatchObject({ why: 'pause', pause, textLast: after })
  })

  it('goes out as it is when nothing more comes, or it never holds still', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('check the build')
    await live.voiced(320)
    let voiceEndedAt = Date.now()
    await live.quiet(2_000)
    expect(live.sent[0]).toMatchObject({ text: 'check the build', at: voiceEndedAt + PAUSE + TEXT_WAIT_MS })
    expect(live.facts[0]?.speech).toMatchObject({ why: 'limit', textLast: -320 })

    await live.voiced(640)
    voiceEndedAt = Date.now()
    for (let count = 1; count <= 25; count += 1) {
      live.hearAll('check the build', Array.from({ length: count }, () => 'again').join(' '))
      await live.quiet(160)
    }
    expect(live.sent[1]?.at).toBe(voiceEndedAt + MAX_PAUSE_MS)
    expect(live.facts[1]?.speech).toMatchObject({ why: 'limit' })
  })

  it('goes on when the voice does, and has only gone out once it is over', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('look at the server')
    await live.voiced(320)
    await live.quiet(960)
    await live.voiced(320)
    live.hear('look at the server and tell me who is using it')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['look at the server and tell me who is using it'])
  })

  it('is told apart from one that lasted as long as one may', async () => {
    const live = start()
    await live.voiced(MAX_UTTERANCE_MS - 320)
    live.hear('on and on')
    await live.voiced(400)
    expect(live.sent.map(one => one.text)).toEqual(['on and on'])
    expect(live.facts[0]?.speech).toMatchObject({ why: 'cap' })
  })
})

describe('words that come after their utterance was sent', () => {
  it('go out as the rest of it while nothing of the reply has sounded', async () => {
    const live = start()
    await say(live, 'open the garage')
    await live.quiet(320)
    live.hear('open the garage door')
    await live.quiet(192)
    live.hear('open the garage door please')
    // The reply to the first part would be cut off at once.
    await live.reply(1, 'Which one?')
    expect(live.speak.playing()).toBe('')
    await live.quiet(300)
    expect(live.sent.map(one => one.text)).toEqual(['open the garage', 'door please'])
    expect(live.facts[1]).toMatchObject({ unheard: true, speech: { why: 'rest', carried: 2 } })
    expect(live.facts[1]?.speech?.textLast).toBeGreaterThan(PAUSE + 320)
    expect(live.view().notice).toBe('')
    await live.reply(2, 'Opening it.')
    expect(live.speak.playing()).toBe('Opening it.')
  })

  it('go out at once when the recognizer is done with them', async () => {
    const live = start()
    await say(live, 'open the garage')
    live.hearFinal('open the garage door')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent.map(one => one.text)).toEqual(['open the garage', 'door'])
  })

  it('lead what is said next', async () => {
    const live = start()
    await say(live, 'open the garage')
    live.hear('open the garage door')
    await live.quiet(96)
    await live.voiced(96)
    live.hear('open the garage door please')
    await live.voiced(480)
    live.hear('open the garage door please and lock it')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['open the garage', 'door please and lock it'])
    expect(live.facts[1]).toMatchObject({ unheard: true, speech: { why: 'pause', carried: 2 } })
    expect(live.facts[1]?.speech).not.toHaveProperty('late')
  })

  it('are still there after a noise that was no speech', async () => {
    const live = start()
    await say(live, 'open the garage')
    live.hear('open the garage door')
    await live.voiced(64)
    await live.quiet(600)
    expect(live.sent.map(one => one.text)).toEqual(['open the garage', 'door'])
  })

  it('are not sent once the reply has sounded, and the user is told', async () => {
    const live = start()
    await say(live, 'open the garage')
    await live.reply(1, 'Which one?')
    expect(live.speak.playing()).toBe('Which one?')
    await live.quiet(320)
    live.hear('open the garage door please')
    await live.quiet(600)
    expect(live.sent).toHaveLength(1)
    expect(live.view().notice).toBe('Didn’t catch that. Please say it again.')
    live.endTurn(1)
    live.speak.finish()
    await say(live, 'open the garage door please', 'the left door')
    expect(live.sent[1]?.text).toBe('the left door')
    expect(live.facts[1]?.speech).toMatchObject({ late: 2, lost: 2 })
  })

  it('are the user’s though the voice said the same a while ago', async () => {
    const live = start()
    const before = ['The door, please.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.', 'Seven.']
    live.session.host({ type: 'conversation', lines: before.map(text => ({ who: 'voice', text })) })
    await say(live, 'open the garage')
    await live.reply(1, 'Which one?')
    await live.quiet(320)
    live.hear('open the garage door please')
    await live.quiet(600)
    expect(live.view().notice).toBe('Didn’t catch that. Please say it again.')
  })

  it('may be the speaker heard by the microphone, which goes without a word', async () => {
    const live = start()
    await say(live, 'open the garage')
    await live.reply(1, 'Which one do you mean?')
    await live.quiet(320)
    live.hear('open the garage do you mean')
    await live.quiet(4_000)
    live.hear('open the garage do you mean something else')
    await live.quiet(600)
    expect(live.sent).toHaveLength(1)
    expect(live.view().notice).toBe('')
    live.endTurn(1)
    live.speak.finish()
    await say(live, 'open the garage do you mean something else', 'the left door')
    expect(live.facts[1]?.speech).toMatchObject({ late: 5 })
    expect(live.facts[1]?.speech).not.toHaveProperty('lost')
  })

  it('are left out when the user has pressed Stop since', async () => {
    const live = start()
    await say(live, 'open the garage')
    live.session.stopTalking()
    live.hear('open the garage door please')
    await live.quiet(1_000)
    expect(live.sent).toHaveLength(1)
    expect(live.view().notice).toBe('')
  })

  it('are never a yes to a permission', async () => {
    const ask = { askId: 'a', kind: 'permission', title: 'Run', detail: 'git push', options: [] } as const
    const live = start()
    await live.reply(1, 'May I push it?', 'news')
    live.session.host({ type: 'ask', ask })
    live.endTurn(1)
    live.speak.finish()
    await live.quiet(1_500)
    await say(live, 'is that safe')
    live.hearFinal('is that safe yes')
    await live.quiet(64)
    expect(live.sent).toMatchObject([{ text: 'is that safe', heard: undefined }, { text: 'yes', heard: '' }])
    // It may be the end of what was said before, also when somebody has just begun to speak.
    await live.voiced(128)
    live.hearFinal('is that safe yes', 'yes')
    await live.voiced(320)
    await live.quiet(2_000)
    expect(live.sent[2]).toMatchObject({ text: 'yes', heard: '' })
    // Said and recognized in its own time, it is one.
    await live.voiced(320)
    live.hearFinal('is that safe yes', 'yes', 'yes')
    await live.quiet(700)
    expect(live.sent[3]).toMatchObject({ text: 'yes', heard: undefined })
  })

  it('are told as Chat only when their utterance was', async () => {
    const live = start()
    live.session.host({ type: 'mode', chatOnly: true })
    await say(live, 'delete the old')
    live.session.host({ type: 'mode', chatOnly: false })
    live.hear('delete the old branch')
    await live.quiet(300)
    live.hear('delete the old branch and the')
    await live.voiced(320)
    live.hear('delete the old branch and the tag')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['delete the old', 'branch', 'and the tag'])
    expect(live.chats).toEqual([true, true, true])
  })

  it('are waited for by whoever waits for the session to be at rest', async () => {
    const live = start()
    await say(live, 'open the garage')
    live.endTurn(1)
    live.hear('open the garage door')
    const rest = vi.fn()
    live.session.whenAtRest(rest)
    await live.quiet(300)
    expect(live.sent).toHaveLength(2)
    expect(rest).not.toHaveBeenCalled()
    live.endTurn(2)
    expect(rest).toHaveBeenCalledOnce()
  })
})

describe('words nobody was heard saying', () => {
  const NOT_CAUGHT = 'Didn’t catch that. Please say it again.'

  it('are the first of what is said when the sensor was late', async () => {
    const live = start()
    live.hear('check')
    await live.quiet(64)
    await live.voiced(128)
    live.hear('check the')
    await live.voiced(320)
    live.hear('check the build')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['check the build'])
    expect(live.facts[0]?.speech).toMatchObject({ carried: 2 })
  })

  it('are asked for again when nobody goes on to speak, and counted', async () => {
    const live = start()
    live.hear('check the build')
    await live.quiet(200)
    expect(live.view().notice).toBe('')
    await live.quiet(100)
    expect(live.view().notice).toBe(NOT_CAUGHT)
    expect(live.sent).toEqual([])
    await say(live, 'check the build', 'check the build')
    expect(live.sent.map(one => one.text)).toEqual(['check the build'])
    expect(live.facts[0]?.speech).toMatchObject({ late: 3, lost: 3 })
    expect(live.view().notice).toBe('')
  })

  it('do not hold up what is to be spoken for long', async () => {
    const live = start()
    for (let count = 1; count <= 9; count += 1) {
      live.hear(Array.from({ length: count }, () => 'blah').join(' '))
      if (count === 1) await live.reply(1, 'The build finished.', 'news')
      expect(live.speak.playing()).toBe('')
      await live.quiet(128)
    }
    await live.quiet(128)
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it.each([
    ['ended while the voice was on', 640, 0, 0, 192],
    ['had only just begun', 0, 0, 96, 96],
    ['was waited for after a failure', 0, 500, 0, 640],
  ])('are missing where the recognizer was between two runs, and the user is told: the next one %s', async (_, before, startsAfter, silence, gap) => {
    const live = start()
    if (before > 0) await live.voiced(before)
    live.endRun(startsAfter)
    await live.quiet(silence)
    await live.voiced(960)
    live.hear('who is using it now')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['who is using it now'])
    expect(live.view().notice).toBe(NOT_CAUGHT)
    expect(live.facts[0]?.speech?.gap).toBeGreaterThanOrEqual(gap)
    expect(live.facts[0]?.speech?.gap).toBeLessThanOrEqual(gap + 64)
    // Nobody was speaking while this one began.
    live.endRun()
    await live.quiet(320)
    await say(live, 'thanks')
    expect(live.view().notice).toBe('')
    expect(live.facts[1]?.speech).not.toHaveProperty('gap')
  })

  it('are counted by the utterance when none of its words ever came', async () => {
    const live = start()
    await live.voiced(640)
    await live.quiet(PAUSE + TEXT_WAIT_MS + 100)
    expect(live.view().notice).toBe(NOT_CAUGHT)
    await say(live, 'check the build')
    await say(live, 'check the build', 'thanks')
    expect(live.facts[0]?.speech).toMatchObject({ unread: 1 })
    expect(live.facts[1]?.speech).not.toHaveProperty('unread')
  })
})

describe('Chat only', () => {
  const mode = (live: ReturnType<typeof start>, chatOnly: boolean): void => { live.session.host({ type: 'mode', chatOnly }) }

  it('is what the host says, and unknown until it does', () => {
    const live = start()
    expect(live.view().chatOnly).toBeNull()
    mode(live, false)
    expect(live.view().chatOnly).toBe(false)
    mode(live, true)
    expect(live.view().chatOnly).toBe(true)
  })

  it('is told with everything said while it is on, and with nothing else', async () => {
    const live = start()
    await say(live, 'check the build')
    mode(live, false)
    await say(live, 'check the build', 'then the tests')
    mode(live, true)
    await say(live, 'check the build', 'then the tests', 'how are you')
    // A reconnect repeats it.
    mode(live, true)
    await say(live, 'check the build', 'then the tests', 'how are you', 'tell me more')
    mode(live, false)
    await live.quiet(100)
    mode(live, false)
    await say(live, 'check the build', 'then the tests', 'how are you', 'tell me more', 'go on now')
    expect(live.sent.map(one => one.text)).toEqual(['check the build', 'then the tests', 'how are you', 'tell me more', 'go on now'])
    expect(live.chats).toEqual([false, false, true, true, false])
  })

  it('counts for an utterance it was switched on under, off under, or both', async () => {
    const live = start()
    mode(live, false)
    await live.voiced(640)
    mode(live, true)
    live.hear('check the build')
    await live.quiet(700)
    await live.voiced(640)
    mode(live, false)
    live.hearAll('check the build', 'then the tests')
    await live.quiet(700)
    await live.voiced(320)
    mode(live, true)
    await live.voiced(320)
    mode(live, false)
    live.hearAll('check the build', 'then the tests', 'how are you')
    await live.quiet(700)
    await say(live, 'check the build', 'then the tests', 'how are you', 'tell me more')
    expect(live.sent.map(one => one.text)).toEqual(['check the build', 'then the tests', 'how are you', 'tell me more'])
    expect(live.chats).toEqual([true, true, true, false])
  })

  it('counts for one that is still being transcribed when it is switched off', async () => {
    const live = start({ transcripts: ['delete it', 'hello'] })
    mode(live, true)
    await live.voiced(640)
    await live.quiet(PAUSE - 40)
    mode(live, false)
    await live.quiet(200)
    await live.voiced(640)
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['delete it', 'hello'])
    expect(live.chats).toEqual([true, false])
  })
})

describe('a recognizer that falls behind', () => {
  it('drops the words of an utterance it was too late for, instead of sending them as the next one', async () => {
    const chrome = lateChrome(2_600)
    const live = start({ chrome })
    await live.voiced(640)
    chrome.say('what is the weather')
    await live.quiet(2_100)
    // What was said before would arrive in the middle of this.
    await live.voiced(960)
    chrome.say('and the news')
    await live.quiet(3_000)
    expect(live.sent).toEqual([])
    chrome.lagMs = 100
    await live.voiced(640)
    chrome.say('open the door')
    await live.quiet(1_000)
    expect(live.sent.map(one => one.text)).toEqual(['open the door'])
    expect(live.fatals).toEqual([])
  })

  it('says that it did not catch it, until something is sent', async () => {
    const chrome = lateChrome(2_600)
    const live = start({ chrome })
    await live.voiced(640)
    chrome.say('what is the weather')
    await live.quiet(PAUSE + 1_100)
    expect(live.view().notice).toBe('')
    await live.quiet(200)
    expect(live.view()).toMatchObject({ state: 'listening', notice: 'Didn’t catch that. Please say it again.' })
    chrome.lagMs = 100
    // The recognizer has been started afresh, and listens again by then.
    await live.quiet(320)
    await live.voiced(640)
    chrome.say('what is the weather')
    await live.quiet(1_000)
    expect(live.sent).toHaveLength(1)
    expect(live.view().notice).toBe('')
  })

  it('keeps the recognizer running after a noise, a cough over a reply and an utterance it was in time for', async () => {
    const chrome = lateChrome(100)
    const live = start({ chrome })
    await live.voiced(64)
    await live.quiet(2_500)
    // A press of mute turns even this into something to wait for text on.
    await live.voiced(64)
    live.session.setMuted(true)
    await vi.advanceTimersByTimeAsync(2_500)
    live.session.setMuted(false)
    await live.quiet(320)
    await live.voiced(640)
    chrome.say('hello')
    await live.quiet(1_000)
    expect(live.sent).toHaveLength(1)
    await live.reply(1, 'Hi there.')
    await live.voiced(160)
    await live.quiet(2_500)
    expect(live.speak.playing()).toBe('Hi there.')
    expect(chrome).toMatchObject({ starts: 1, aborts: 0 })
    expect(live.view().notice).toBe('')
  })
})

describe('listening while it thinks', () => {
  it('takes a second utterance before the first has been answered', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('first')
    await live.quiet(700)
    expect(live.view().state).toBe('thinking')
    await live.voiced(640)
    expect(live.view().state).toBe('hearing')
    live.hearAll('first', 'second')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['first', 'second'])
  })

  it('speaks the answer to the newest utterance, not one it overtook', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('first')
    await live.quiet(700)
    await live.voiced(320)
    await live.reply(1, 'Answer to the first.')
    expect(live.speak.playing()).toBe('')
    live.hearAll('first', 'second')
    await live.quiet(700)
    expect(live.sent[1]).toMatchObject({ text: 'second', heard: undefined })
    await live.reply(1, 'More of the first.')
    await live.reply(2, 'Answer to the second.')
    expect(live.speak.playing()).toBe('Answer to the second.')
  })
})

describe('speaking', () => {
  it('starts on the first sentence and never waits for the turn to end', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('hello')
    await live.quiet(700)
    await live.reply(1, 'On it.')
    expect(live.speak.playing()).toBe('On it.')
    expect(live.view()).toMatchObject({ state: 'speaking' })
    live.session.host({ type: 'turn-end', turn: 1 })
    live.speak.finish()
    expect(live.view().state).toBe('listening')
  })

  it('thinks while more of a reply is due than has come, and can be interrupted in that time', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('look it up')
    await live.quiet(700)
    await live.reply(1, 'Let me check.')
    live.speak.finish()
    expect(live.view()).toMatchObject({ state: 'thinking', canStop: true })
    await live.reply(1, 'It is raining.')
    expect(live.speak.playing()).toBe('It is raining.')
    expect(live.view().state).toBe('speaking')
    live.speak.finish()
    expect(live.view().state).toBe('thinking')
    await live.voiced(960)
    expect(live.interrupts).toEqual([1])
    await live.reply(1, 'Too late.')
    expect(live.speak.playing()).toBe('')
  })

  it('hands on the mood each sentence is said in', async () => {
    const live = start()
    await live.reply(1, 'Good morning.', 'reply', 'smile')
    await live.reply(1, 'One test fails.', 'reply', 'concerned')
    await live.reply(1, 'The rest is fine.')
    live.speak.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(live.speak.moods).toEqual(['smile', 'concerned', 'neutral'])
  })

  it('holds news while the user is speaking, and then until they have heard their answer', async () => {
    const live = start({ say: () => Promise.resolve(10) })
    await live.voiced(320)
    await live.reply(9, 'The build finished.', 'news')
    live.endTurn(9)
    await live.voiced(320)
    live.hear('hello')
    await live.quiet(400)
    expect(live.speak.playing()).toBe('')
    await live.quiet(400)
    expect(live.sent).toHaveLength(1)
    expect(live.speak.playing()).toBe('')
    expect(live.view().state).toBe('thinking')
    await live.reply(10, 'Hi there.')
    expect(live.speak.playing()).toBe('Hi there.')
    live.endTurn(10)
    live.speak.finish()
    expect(live.speak.playing()).toBe('The build finished.')
    expect(live.view().lines.map(one => one.text)).toEqual(['hello', 'Hi there.', 'The build finished.'])
  })

  /** A session with news in the queue, held by an utterance that has just been sent as turn 6. */
  async function newsWaiting(options: Options = {}) {
    const live = start({ say: () => Promise.resolve(6), ...options })
    await live.voiced(320)
    await live.reply(5, 'The build finished.', 'news')
    live.endTurn(5)
    await live.voiced(320)
    live.hear('hello')
    await live.quiet(700)
    expect(live.sent).toHaveLength(1)
    return live
  }

  it('does not put news between two sentences of a reply', async () => {
    const live = await newsWaiting()
    await live.reply(6, 'One.')
    live.speak.finish()
    await live.quiet(1_000)
    expect(live.speak.playing()).toBe('')
    expect(live.view().state).toBe('speaking')
    await live.reply(6, 'Two.')
    expect(live.speak.playing()).toBe('Two.')
    live.endTurn(6)
    live.speak.finish()
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('does not put news in front of a reply whose first sentence cannot be spoken', async () => {
    const live = await newsWaiting()
    await live.reply(6, '***')
    expect(live.speak.playing()).toBe('')
    await live.reply(6, 'Two.')
    expect(live.speak.playing()).toBe('Two.')
  })

  it('goes on to the news when the reply ends without a sentence', async () => {
    const live = await newsWaiting()
    expect(live.speak.playing()).toBe('')
    live.endTurn(6)
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('goes on to the news when the host gives the reply up', async () => {
    const live = await newsWaiting()
    live.session.host({ type: 'error', message: 'The voice model did not answer in time.', fatal: false })
    live.endTurn(6, true)
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('goes on to the news when the utterance could not be sent', async () => {
    const live = await newsWaiting({ say: () => Promise.reject(new VoiceHostError('busy', false)) })
    expect(live.view().notice).toBe('Couldn’t send that: busy')
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('goes on to the news when the end of the reply was lost with the connection', async () => {
    const live = await newsWaiting()
    live.session.reconnected()
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('goes on to the news when the reply is cut off and nothing is said after all', async () => {
    const live = await newsWaiting()
    await live.reply(6, 'Let me see.')
    await live.voiced(960)
    expect(live.interrupts).toEqual([6])
    expect(live.speak.playing()).toBe('')
    await live.quiet(2_500)
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('does not repeat a sentence a reconnect sends again', async () => {
    const live = start()
    live.session.host({ type: 'sentence', turn: 1, index: 0, text: 'One.', source: 'reply', mood: 'neutral' })
    await vi.advanceTimersByTimeAsync(0)
    live.speak.finish()
    live.session.reconnected()
    live.session.host({ type: 'sentence', turn: 1, index: 0, text: 'One.', source: 'reply', mood: 'neutral' })
    live.session.host({ type: 'sentence', turn: 1, index: 1, text: 'Two.', source: 'reply', mood: 'neutral' })
    await vi.advanceTimersByTimeAsync(0)
    expect(live.speak.playing()).toBe('Two.')
    expect(live.view().lines.map(one => one.text)).toEqual(['One.', 'Two.'])
  })
})

describe('interrupting', () => {
  /** A session in the middle of a two-sentence reply, the first already heard. */
  async function speaking(options: Options = {}) {
    const live = start(options)
    await live.reply(7, 'The tests are green.')
    await live.reply(7, 'I will deploy it now.')
    live.speak.finish()
    expect(live.speak.playing()).toBe('I will deploy it now.')
    return live
  }

  it('lowers the speaker on the first voiced frame, and stops it at the first word or when it lasts', async () => {
    const other = await speaking()
    await other.voiced(320)
    other.hear('no')
    expect(other.interrupts).toEqual([7])
    const live = await speaking()
    await live.voiced(FRAME_MS)
    expect(live.speak.log).toEqual(['duck'])
    await live.voiced(LISTENING_MS - 2 * FRAME_MS)
    expect(live.interrupts).toEqual([])
    await live.voiced(64)
    expect(live.interrupts).toEqual([7])
    expect(live.speak.playing()).toBe('')
    expect(live.view().state).toBe('hearing')
  })

  it('tells the host what was heard, once', async () => {
    const live = await speaking()
    await live.voiced(640)
    live.hear('wait do not deploy')
    await live.quiet(700)
    expect(live.sent[0]).toMatchObject({
      text: 'wait do not deploy', heard: 'The tests are green. I will deploy it now.',
    })
    await live.voiced(640)
    live.hearAll('wait do not deploy', 'thanks')
    await live.quiet(700)
    expect(live.sent[1]).toMatchObject({ text: 'thanks', heard: undefined })
  })

  it('restores the volume after a cough and sends nothing', async () => {
    const live = await speaking()
    await live.voiced(160)
    await live.quiet(224)
    live.hear('uh')
    await live.quiet(1_500)
    expect(live.speak.log).toEqual(['duck', 'restore'])
    expect(live.speak.playing()).toBe('I will deploy it now.')
    expect(live.interrupts).toEqual([])
    expect(live.sent).toEqual([])
  })

  it('ignores sentences that arrive late from the turn it stopped', async () => {
    const live = await speaking()
    await live.voiced(320)
    await live.reply(7, 'It will take a minute.')
    live.hear('stop')
    await live.quiet(700)
    await live.reply(7, 'Almost there.')
    expect(live.speak.playing()).toBe('')
    expect(live.view().lines.map(one => one.text)).not.toContain('Almost there.')
  })

  it('never sends back its own voice', async () => {
    const live = await speaking()
    await live.voiced(960)
    live.hear('deploy it now')
    await live.quiet(700)
    expect(live.sent).toEqual([])
    expect(live.view().notice).toContain('deploy it now')
  })

  it('does not stop for speech already known to be its own voice', async () => {
    const live = await speaking()
    await live.voiced(224)
    await vi.advanceTimersByTimeAsync(100)
    live.hear('i will deploy')
    await live.voiced(320)
    expect(live.interrupts).toEqual([])
    live.hear('i will deploy no wait')
    expect(live.interrupts).toEqual([7])
  })

  it('counts a pause between two sentences as still speaking', async () => {
    const live = start()
    await live.reply(7, 'The tests are green.')
    live.speak.finish()
    await live.voiced(320)
    live.hear('hey')
    expect(live.interrupts).toEqual([7])
  })

  it('keeps what was said over the last word when the reply ends by itself', async () => {
    const live = start()
    await live.reply(7, 'The tests are green.')
    live.session.host({ type: 'turn-end', turn: 7 })
    await live.voiced(160)
    live.speak.finish()
    await live.voiced(320)
    live.hear('nice work')
    await live.quiet(700)
    expect(live.interrupts).toEqual([])
    expect(live.sent[0]).toMatchObject({ text: 'nice work', heard: undefined })
  })

  it('does not listen over a reply when the sensor cannot tell voices apart', async () => {
    const live = await speaking({ bargeIn: false })
    await live.voiced(640)
    live.hear('deploy it now')
    expect(live.speak.log).toEqual([])
    live.session.host({ type: 'turn-end', turn: 7 })
    live.speak.finish()
    await live.voiced(640)
    live.hearAll('deploy it now', 'hello')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['hello'])
  })
})

describe('listening words over a reply', () => {
  /** A session in the middle of a long reply; what is said about it here is said over the second sentence. */
  async function speaking(options: Options = {}, second = 'The moon pulls at the sea.') {
    const live = start(options)
    await live.reply(7, 'Tides are simple.')
    await live.reply(7, second)
    await live.reply(7, 'And the sun helps a little.')
    live.speak.finish()
    expect(live.speak.playing()).toBe(second)
    return live
  }
  /** The reply went on, and nothing shows that anything was said. */
  const wentOn = (live: Awaited<ReturnType<typeof speaking>>): void => {
    expect(live.interrupts).toEqual([])
    expect(live.sent).toEqual([])
    expect(live.speak.log).toEqual(['duck', 'restore'])
    expect(live.view()).toMatchObject({ transcript: '', notice: '' })
    expect(live.view().lines.map(one => one.who)).not.toContain('you')
    expect(live.recorded.map(one => one.kind)).toEqual(['sound', 'listened'])
    live.speak.finish()
    expect(live.speak.playing()).toBe('And the sun helps a little.')
  }

  it('let it go on, with the recognizer of the browser', async () => {
    const live = await speaking()
    await live.voiced(420)
    live.hear('uh')
    live.hear('uh-huh')
    await live.quiet(700)
    wentOn(live)
    // The list still has it, and the next words are only their own.
    live.hearAll('uh-huh', '')
    await live.voiced(420)
    live.hearAll('uh-huh', 'okay wait')
    expect(live.interrupts).toEqual([7])
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['okay wait'])
  })

  it('let it go on, with the host reading them', async () => {
    const live = await speaking({ transcripts: ['Mm-hmm.'] })
    await live.voiced(480)
    expect(live.interrupts).toEqual([])
    await live.quiet(700)
    expect(live.audio).toHaveLength(1)
    wentOn(live)
  })

  it('stop it when a word follows that is none of them', async () => {
    const live = await speaking()
    await live.voiced(420)
    live.hear('okay')
    expect(live.interrupts).toEqual([])
    live.hear('okay stop')
    expect(live.interrupts).toEqual([7])
    await live.quiet(700)
    expect(live.sent[0]).toMatchObject({ text: 'okay stop', heard: 'Tides are simple. The moon pulls at the sea.' })
  })

  it('leave a short “stop” as quick as the words are read, which happens once', async () => {
    const live = await speaking({ transcripts: ['Stop.'] })
    await live.voiced(320)
    expect(live.interrupts).toEqual([])
    await live.quiet(320)
    expect(live.interrupts).toEqual([7])
    expect(live.speak.log.slice(0, 3)).toEqual(['duck', 'restore', 'cancel'])
    await live.quiet(400)
    expect(live.sent).toMatchObject([{ text: 'Stop.', heard: 'Tides are simple. The moon pulls at the sea.' }])
    expect(live.audio).toHaveLength(1)
  })

  it('are read together with what follows them', async () => {
    let answer: ((text: string) => void) | undefined
    const slow = start({ transcripts: [], transcribe: () => new Promise((resolve) => { answer = resolve }) })
    await slow.reply(7, 'Tides are simple.')
    await slow.voiced(320)
    await slow.quiet(320)
    const first = answer
    await slow.voiced(320)
    first?.('Okay.')
    await vi.advanceTimersByTimeAsync(0)
    expect(slow.interrupts).toEqual([])
    await slow.quiet(320)
    expect(slow.audio).toHaveLength(2)
    answer?.('Okay, but why?')
    await slow.quiet(700)
    expect(slow.interrupts).toEqual([7])
    expect(slow.sent.map(one => one.text)).toEqual(['Okay, but why?'])
  })

  it('stop it when they cannot be read, and when speech goes on for longer', async () => {
    const live = await speaking({ transcripts: [new Error('no'), 'Hello there.'] })
    await live.voiced(420)
    await live.quiet(700)
    expect(live.interrupts).toEqual([7])
    expect(live.sent.map(one => one.text)).toEqual(['Hello there.'])
    const other = await speaking({ transcripts: ['Mm-hmm.'] })
    await other.voiced(LISTENING_MS + 64)
    expect(other.interrupts).toEqual([7])
  })

  it('and sounds without a word do not stop it', async () => {
    const live = await speaking({ transcripts: [''] })
    await live.voiced(420)
    await live.quiet(700)
    wentOn(live)
    const other = await speaking()
    await other.voiced(420)
    await other.quiet(PAUSE + TEXT_WAIT_MS + 100)
    wentOn(other)
  })

  it('and its own voice does not stop it either', async () => {
    const live = await speaking({ transcripts: ['Pulls at the sea.'] })
    await live.voiced(640)
    await live.quiet(700)
    expect([live.interrupts, live.sent]).toEqual([[], []])
    expect(live.speak.log).toEqual(['duck', 'restore'])
    expect(live.view().notice).toContain('it repeats what was being said')
  })

  it('are an answer as long as the worker asks something', async () => {
    for (const kind of ['question', 'permission'] as const) {
      const live = await speaking({ transcripts: ['Okay.'] })
      live.session.host({ type: 'ask', ask: { askId: 'a', kind, title: 't', detail: 'd', options: [] } })
      await live.voiced(288)
      expect(live.interrupts).toEqual([7])
      await live.quiet(700)
      expect(live.sent).toMatchObject([{ text: 'Okay.', heard: 'Tides are simple. The moon pulls at the sea.' }])
      live.session.askAnswered('a')
    }
  })

  it('are one too when the voice is asking, or has only just asked', async () => {
    const live = await speaking({ transcripts: ['Yeah.'] }, 'Shall I look it up?')
    await live.voiced(288)
    expect(live.interrupts).toEqual([7])
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['Yeah.'])
    // The question was the last thing said, but the host is not done with the turn.
    const between = start({ transcripts: ['Yeah.'] })
    await between.reply(7, 'Shall I?')
    between.speak.finish()
    await between.voiced(288)
    expect(between.interrupts).toEqual([7])
    const after = await speaking({ transcripts: ['Right.', 'Right.'] }, 'Shall I look it up?')
    after.speak.finish()
    await after.quiet(320)
    await after.voiced(288)
    expect(after.interrupts).toEqual([7])
    const long = await speaking({ transcripts: ['Right.'] }, 'Shall I look it up?')
    long.speak.finish()
    await long.quiet(ANSWER_MS)
    await long.voiced(288)
    await long.quiet(320)
    expect(long.interrupts).toEqual([])
  })

  it('go out like any words when the reply is over before they are read, and when nothing is said', async () => {
    const live = start({ transcripts: ['Okay.', 'Okay.'] })
    await live.reply(7, 'Tides are simple.')
    live.endTurn(7)
    await live.voiced(288)
    live.speak.finish()
    await live.quiet(700)
    expect(live.interrupts).toEqual([])
    expect(live.sent).toMatchObject([{ text: 'Okay.', heard: undefined }])
    await live.voiced(288)
    await live.quiet(700)
    expect(live.sent).toHaveLength(2)
  })

  it.each([
    ['stop', 'at once', 280], ['stop', 'soon', 420], ['stop', 'late', 800], ['but why', 'late', 600], ['stop', 'very late', 1_500],
  ])('stop it when “%s” is shown %s after them, %i ms after the voice stopped', async (rest, _name, after) => {
    const live = await speaking()
    await live.voiced(480)
    // The recognizer is behind: this is what it had made of the first half.
    live.hear('okay')
    await live.quiet(after)
    live.hear(`okay ${rest}`)
    expect(live.interrupts).toEqual([7])
    await live.quiet(1_000)
    expect(live.sent).toMatchObject([{ text: `okay ${rest}`, heard: 'Tides are simple. The moon pulls at the sea.' }])
    expect(live.view().lines.at(-1)).toMatchObject({ who: 'you', text: `okay ${rest}` })
    expect(live.view()).toMatchObject({ transcript: '', notice: '' })
  })

  it('are waited for while the recognizer has said nothing since the voice stopped', async () => {
    const live = await speaking()
    await live.voiced(448)
    live.hear('okay')
    await live.voiced(32)
    await live.quiet(480)
    expect(live.speak.log).toEqual(['duck'])
    live.hear('okay stop')
    expect(live.interrupts).toEqual([7])
    await live.quiet(1_000)
    expect(live.sent.map(one => one.text)).toEqual(['okay stop'])
    // Nothing more came, so that was all.
    const other = await speaking()
    await other.voiced(448)
    other.hear('okay')
    await other.voiced(32)
    await other.quiet(PAUSE + 64)
    wentOn(other)
  })

  it('are followed late by words of the user’s also when the reply is over by then', async () => {
    const live = await speaking()
    await live.voiced(480)
    live.hear('okay')
    await live.quiet(384)
    live.endTurn(7)
    live.speak.finish()
    live.speak.finish()
    live.hear('okay but why')
    await live.quiet(1_000)
    expect(live.interrupts).toEqual([])
    expect(live.sent.map(one => one.text)).toEqual(['okay but why'])
  })

  it('may be followed late by more of them, by the voice itself, or by what Stop has settled, none of which counts', async () => {
    for (const [more, act] of [
      ['okay right', () => undefined], ['okay pulls at the sea', () => undefined], ['okay stop', (live) => { live.session.stopTalking() }],
    ] as [string, (live: Awaited<ReturnType<typeof speaking>>) => void][]) {
      const live = await speaking()
      await live.voiced(480)
      live.hear('okay')
      await live.quiet(384)
      act(live)
      const before = [...live.interrupts]
      live.hear(more)
      await live.quiet(1_000)
      expect([more, live.sent, live.interrupts, live.view().notice]).toEqual([more, [], before, ''])
    }
  })

  it('and what comes late after them never answer a permission', async () => {
    // The request comes while the rest of the words is on its way.
    const live = await speaking()
    await live.voiced(480)
    live.hear('okay')
    await live.quiet(384)
    live.session.host({ type: 'ask', ask: { askId: 'a', kind: 'permission', title: 't', detail: 'd', options: [] } })
    live.endTurn(7)
    live.speak.finish()
    live.speak.finish()
    await live.reply(8, 'It wants to delete the build folder.', 'news')
    live.hear('okay go ahead')
    await live.quiet(1_000)
    expect([live.sent, live.interrupts]).toEqual([[], []])
    expect(live.view().notice).toContain('say it again')
    // It comes when they have stopped the reply already, and are not sent yet.
    const other = await speaking()
    await other.voiced(480)
    other.hear('okay')
    await other.quiet(384)
    other.hear('okay go ahead')
    other.session.host({ type: 'ask', ask: { askId: 'a', kind: 'permission', title: 't', detail: 'd', options: [] } })
    await other.quiet(1_000)
    expect(other.sent.filter(one => one.heard === undefined || one.heard.includes('delete'))).toEqual([])
  })

  it('are an answer to an offer, in however many pieces it is spoken', async () => {
    const offer = 'If you like, I can have the worker look at it.'
    const live = await speaking({ transcripts: ['Okay.'] }, offer)
    await live.voiced(288)
    expect(live.interrupts).toEqual([7])
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['Okay.'])
    const pieces = start({ transcripts: ['Okay.'], chunks: text => text === offer ? ['If you like,', 'have the worker look at it.'] : [text] })
    await pieces.reply(7, offer)
    pieces.speak.finish()
    expect(pieces.speak.playing()).toBe('have the worker look at it.')
    await pieces.quiet(ANSWER_MS + 500)
    await pieces.voiced(288)
    expect(pieces.interrupts).toEqual([7])
    // “Sure” takes up an offer in whatever words it was made.
    const sure = await speaking({ transcripts: ['Sure.'] })
    await sure.voiced(288)
    await sure.quiet(700)
    expect(sure.sent.map(one => one.text)).toEqual(['Sure.'])
  })

  it('leave nothing hanging when the user presses Stop before they are read', async () => {
    const live = await speaking()
    await live.voiced(420)
    live.hear('mm')
    await live.quiet(260)
    live.session.stopTalking()
    expect(live.interrupts).toEqual([7])
    await live.quiet(2_000)
    expect(live.view().state).not.toBe('hearing')
    live.session.whenAtRest(() => { live.logs.push('rest') })
    expect(live.view().transcript).toBe('')
  })
})

describe('a listening word that began over a recorded sound', () => {
  /** The user has asked something, and the voice hums while it thinks. */
  async function thinking(options: Options = {}, before?: string) {
    const live = start({ say: () => Promise.resolve(1), ...options })
    if (before !== undefined) {
      await live.reply(9, before)
      live.endTurn(9)
      live.speak.finish()
      await live.quiet(64)
    }
    live.session.typed('what is the weather')
    await live.quiet(64)
    await live.sound(1, 'hmm-1.wav', true)
    expect(live.speak.playing()).toBe('hmm-1.wav')
    return live
  }

  it.each([
    ['Hmm.', undefined, 288, 320], ['Okay.', undefined, 288, 320], ['Hmm.', 'Shall I look it up?', 288, 320], ['Mm-hmm.', undefined, 480, 800],
  ])('leaves the answer alone that is on its way: %s after %j, on for %i ms and %i ms more', async (word, before, over, more) => {
    const live = await thinking({ transcripts: [word] }, before)
    const { length } = live.sent
    await live.voiced(over)
    // The sound is over, and the voice still on.
    live.speak.finish()
    await live.voiced(more)
    await live.quiet(320)
    expect(live.interrupts).toEqual([])
    expect(live.recorded.at(-1)).toEqual({ kind: 'listened', turn: 1 })
    // Not held up by a pause for an utterance that is none.
    await live.reply(1, 'It is sunny.')
    expect(live.speak.playing()).toBe('It is sunny.')
    await live.quiet(2_000)
    expect(live.sent).toHaveLength(length)
    expect(live.view().notice).toBe('')
  })

  it('leaves it alone also when the voice stops before the sound does, and with the recognizer of the browser', async () => {
    const live = await thinking({ transcripts: ['Hmm.'] }, 'Shall I look it up?')
    await live.voiced(416)
    await live.quiet(320)
    expect([live.interrupts, live.sent.length]).toEqual([[], 1])
    const chrome = await thinking()
    await chrome.voiced(288)
    chrome.speak.finish()
    await chrome.voiced(192)
    chrome.hear('hmm')
    await chrome.quiet(1_000)
    expect([chrome.interrupts, chrome.sent.length]).toEqual([[], 1])
  })

  it('is an answer while the worker asks something, and more than a word is what it always was', async () => {
    const asked = await thinking({ transcripts: ['Okay.'] })
    asked.session.host({ type: 'ask', ask: { askId: 'a', kind: 'question', title: 't', detail: 'd', options: [] } })
    await asked.voiced(224)
    asked.speak.finish()
    await asked.voiced(320)
    await asked.quiet(1_000)
    expect(asked.sent.map(one => one.text)).toEqual(['what is the weather', 'Okay.'])
    const live = await thinking({ transcripts: ['Hmm, in Rome.'] })
    await live.voiced(288)
    live.speak.finish()
    await live.voiced(640)
    await live.quiet(1_000)
    expect(live.sent.map(one => one.text)).toEqual(['what is the weather', 'Hmm, in Rome.'])
    expect(live.audio).toHaveLength(1)
  })

  it('is one like any other when no answer is due', async () => {
    const live = start({ transcripts: ['Okay.'] })
    await live.sound(3, 'chuckle-1.wav', false, 'news')
    live.endTurn(3)
    await live.voiced(288)
    live.speak.finish()
    await live.voiced(192)
    await live.quiet(1_000)
    expect(live.sent.map(one => one.text)).toEqual(['Okay.'])
  })
})

describe('news the host cuts off for the user', () => {
  /** A session whose utterances are answered by these turns, in this order. */
  function answering(...turns: number[]) {
    return start({ say: () => Promise.resolve(turns.shift() ?? 99) })
  }

  /** News 5 is being written while the user says something, which cuts it off. */
  async function cutOff(live: ReturnType<typeof start>): Promise<void> {
    await live.voiced(96)
    await live.reply(5, 'The build finished.', 'news')
    await say(live, 'hello')
    live.endTurn(5, true)
    expect(live.speak.playing()).toBe('')
  }

  it('is spoken once, when the host tells it again after the reply', async () => {
    const live = answering(6)
    await cutOff(live)
    await live.reply(6, 'Hi there.')
    live.endTurn(6)
    live.speak.finish()
    expect(live.speak.playing()).toBe('')
    expect(live.view().state).toBe('listening')
    await live.reply(7, 'By the way, the build finished.', 'news')
    live.endTurn(7)
    live.speak.finish()
    expect(live.view().lines.map(one => one.text)).toEqual(['hello', 'Hi there.', 'By the way, the build finished.'])
  })

  it('is kept when it was the repeat that was cut off, because there is no third', async () => {
    const live = answering(6, 8)
    await cutOff(live)
    await live.reply(6, 'Hi there.')
    live.endTurn(6)
    await live.reply(7, 'By the way, the build finished.', 'news')
    await say(live, 'hello', 'what time is it')
    live.endTurn(7, true)
    await live.reply(8, 'It is noon.')
    expect(live.speak.playing()).toBe('It is noon.')
    live.endTurn(8)
    live.speak.finish()
    expect(live.speak.playing()).toBe('By the way, the build finished.')
  })

  it('is brought back when the repeat was cut off before it said anything', async () => {
    const live = answering(6, 8)
    await cutOff(live)
    await live.reply(6, 'Hi there.')
    live.endTurn(6)
    live.speak.finish()
    await say(live, 'hello', 'what time is it')
    live.endTurn(7, true)
    await live.reply(8, 'It is noon.')
    live.endTurn(8)
    live.speak.finish()
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('is brought back when the connection drops, because its repeat may have been lost', async () => {
    const live = answering(6)
    await cutOff(live)
    live.session.reconnected()
    await vi.advanceTimersByTimeAsync(0)
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('is spoken to its end once it has begun', async () => {
    const live = start()
    await live.reply(5, 'The build finished.', 'news')
    await live.reply(5, 'It took a minute.', 'news')
    live.endTurn(5, true)
    expect(live.speak.playing()).toBe('The build finished.')
    live.speak.finish()
    expect(live.speak.playing()).toBe('It took a minute.')
  })

  it('does not take a reply that failed half-way for news', async () => {
    const live = answering(6)
    await say(live, 'hello')
    await live.voiced(32)
    await live.reply(6, 'Let me look.')
    live.endTurn(6, true)
    await live.quiet(300)
    expect(live.speak.playing()).toBe('Let me look.')
  })
})

describe('a session another page had before', () => {
  const LINES = [{ who: 'you', text: 'Is it done?' }, { who: 'voice', text: 'Almost.' }] as const

  it('takes the host’s lines in place of its own, the newest that fit', () => {
    const live = start()
    live.session.host({ type: 'conversation', lines: LINES })
    expect(live.view().lines.map(({ who, text }) => ({ who, text }))).toEqual(LINES)
    live.session.host({ type: 'conversation', lines: Array.from({ length: 70 }, (_, at) => ({ who: 'voice', text: `${at}` })) })
    expect(live.view().lines.map(one => one.text)).toEqual(Array.from({ length: 60 }, (_, at) => `${at + 10}`))
    expect(new Set(live.view().lines.map(one => one.id)).size).toBe(60)
    live.session.host({ type: 'conversation', lines: [] })
    expect(live.view().lines).toEqual([])
  })

  it('keeps who said the lines that this page has already, and knows it of no other', async () => {
    const [ada, ben] = [{ id: 'a', name: 'Ada', colour: '#5b9dff' }, { id: 'b', name: 'Ben', colour: '#ff8f45' }]
    let speaker: Speaker | undefined = ada
    const live = start({ say: () => Promise.resolve(9), speaker: () => speaker })
    await live.reply(1, 'Yes.')
    live.speak.finish()
    speaker = ben
    await live.reply(1, 'Yes.')
    live.session.host({ type: 'conversation', lines: [{ who: 'voice', text: 'Before.' }, { who: 'you', text: 'Yes.' }, { who: 'voice', text: 'Yes.' }, { who: 'voice', text: 'Yes.' }] })
    expect(live.view().lines.map(({ who, text, by }) => [who, text, by])).toEqual([
      ['voice', 'Before.', undefined], ['you', 'Yes.', undefined], ['voice', 'Yes.', ada], ['voice', 'Yes.', ben],
    ])
  })

  it('shows the rest of a reply that had begun, holds news until it is over, and speaks the next', async () => {
    const live = start({ say: () => Promise.resolve(9) })
    live.session.host({ type: 'conversation', lines: LINES, reply: { turn: 7, begun: true } })
    expect(live.view().state).toBe('listening')
    await live.reply(8, 'The build finished.', 'news')
    live.session.host({ type: 'sentence', turn: 7, index: 1, text: 'One minute more.', source: 'reply', mood: 'neutral' })
    await vi.advanceTimersByTimeAsync(0)
    expect(live.speak.playing()).toBe('')
    expect(live.view().lines.map(one => one.text)).toEqual(['Is it done?', 'Almost.', 'One minute more.'])
    live.endTurn(7)
    expect(live.speak.playing()).toBe('The build finished.')
    live.endTurn(8)
    live.speak.finish()
    await say(live, 'and now')
    await live.reply(9, 'Now it is.')
    expect(live.speak.playing()).toBe('Now it is.')
  })

  it('speaks a reply that had not begun, and waits for it as for one of its own', async () => {
    const live = start()
    live.session.host({ type: 'conversation', lines: LINES, reply: { turn: 7, begun: false } })
    expect(live.view().state).toBe('thinking')
    await live.reply(7, 'It is done.')
    expect(live.speak.playing()).toBe('It is done.')
  })

  it('interrupts and overtakes a reply by the host’s numbers, from the first one on', async () => {
    const live = start({ say: () => Promise.resolve(8) })
    live.session.host({ type: 'conversation', lines: [], reply: { turn: 7, begun: false } })
    await live.reply(7, 'This is a long story.')
    await live.voiced(960)
    expect(live.interrupts).toEqual([7])
    live.hear('stop')
    await live.quiet(700)
    expect(live.sent).toMatchObject([{ text: 'stop', heard: 'This is a long story.' }])
    await live.reply(7, 'Late.')
    await live.reply(8, 'All right.')
    expect(live.speak.playing()).toBe('All right.')
  })

  it('does not take the reply to its own utterance for the other page’s while the post is unanswered', async () => {
    const live = start({ say: () => new Promise(() => undefined) })
    await say(live, 'hello')
    live.session.host({ type: 'conversation', lines: [{ who: 'you', text: 'hello' }], reply: { turn: 1, begun: true } })
    await live.reply(1, 'Hi there.')
    expect(live.speak.playing()).toBe('Hi there.')
  })

  it('goes on speaking its own reply after a reconnect, and shows no sentence of it twice', async () => {
    const live = start()
    await say(live, 'hello')
    const sentence = (index: number, text: string): void => { live.session.host({ type: 'sentence', turn: 1, index, text, source: 'reply', mood: 'neutral' }) }
    sentence(0, 'One.')
    sentence(1, 'Two.')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.speak.playing()).toBe('One.')
    live.session.reconnected()
    live.session.host({
      type: 'conversation', reply: { turn: 1, begun: true },
      lines: [{ who: 'you', text: 'hello' }, { who: 'voice', text: 'One.' }, { who: 'voice', text: 'Two.' }],
    })
    live.speak.finish()
    expect(live.speak.playing()).toBe('Two.')
    sentence(2, 'Three.')
    await vi.advanceTimersByTimeAsync(0)
    live.speak.finish()
    expect(live.speak.playing()).toBe('Three.')
    expect(live.view().lines.map(one => one.text)).toEqual(['hello', 'One.', 'Two.', 'Three.'])
  })

  it('begins muted, and hears nothing until that is undone', async () => {
    const live = start({ muted: true })
    await say(live, 'hello')
    expect([live.sent, live.view().muted]).toEqual([[], true])
    live.session.setMuted(false)
    await say(live, 'hello', 'and now')
    expect(live.sent).toHaveLength(1)
  })

  it('sends an empty heard for a yes until the request has been heard on this page', async () => {
    const live = start()
    live.session.host({ type: 'ask', ask: { askId: 'a', kind: 'permission', title: 'Run', detail: 'git push', options: [] } })
    live.session.host({ type: 'conversation', lines: [{ who: 'voice', text: 'The worker wants to push to main.' }] })
    live.output.block(true)
    await live.reply(5, 'I still need your approval to push to main.', 'news')
    live.endTurn(5)
    await say(live, 'yes')
    expect(live.sent).toMatchObject([{ text: 'yes', heard: '' }])
    live.endTurn(1)
    live.output.block(false)
    expect(live.speak.playing()).toBe('I still need your approval to push to main.')
    live.speak.finish()
    await say(live, 'yes', 'yes')
    expect(live.sent[1]).toMatchObject({ heard: undefined })
  })
})

describe('what the next page is told', () => {
  it('is the last turn the host has said anything of, and nothing when all was spoken', async () => {
    const live = start()
    expect(live.session.leftOff()).toEqual({ seen: 0, untold: [] })
    await live.reply(4, 'The build finished.', 'news')
    live.endTurn(4)
    live.speak.finish()
    expect(live.session.leftOff()).toEqual({ seen: 4, untold: [] })
    // A turn that ends without a word is one as well.
    live.endTurn(5)
    expect(live.session.leftOff()).toEqual({ seen: 5, untold: [] })
  })

  it('names the news being spoken and the news behind it, but no reply', async () => {
    const live = start()
    await live.reply(4, 'The build finished.', 'news')
    live.endTurn(4)
    await live.reply(5, 'So did the tests.', 'news')
    live.endTurn(5)
    await live.reply(6, 'Here is your answer.')
    expect(live.session.leftOff()).toEqual({ seen: 6, untold: [4, 5] })
  })

  it('names the repeat as well when the first telling is spoken in its place', async () => {
    const turns = [6, 8]
    const live = start({ say: () => Promise.resolve(turns.shift() ?? 99) })
    await live.voiced(96)
    await live.reply(5, 'The build finished.', 'news')
    await say(live, 'hello')
    live.endTurn(5, true)
    // The host tells it again by itself.
    expect(live.session.leftOff()).toEqual({ seen: 5, untold: [] })
    await live.reply(6, 'Hi there.')
    live.endTurn(6)
    live.speak.finish()
    await say(live, 'hello', 'what time is it')
    live.endTurn(7, true)
    expect(live.session.leftOff()).toEqual({ seen: 7, untold: [5, 7] })
  })
})

describe('what a spoken yes may approve', () => {
  const ask = { askId: 'a', kind: 'permission', title: 'Run', detail: 'git push', options: [] } as const
  const ANNOUNCEMENT = 'The worker wants to push to main.'

  it('leaves heard out when the request was heard to its end', async () => {
    const live = start()
    live.session.host({ type: 'ask', ask })
    await live.reply(5, ANNOUNCEMENT, 'news')
    live.session.host({ type: 'turn-end', turn: 5 })
    live.speak.finish()
    await say(live, 'yes')
    expect(live.sent).toMatchObject([{ text: 'yes', heard: undefined }])
  })

  it('sends what was audible when the request itself was spoken over', async () => {
    const live = start()
    live.session.host({ type: 'ask', ask })
    await live.reply(5, ANNOUNCEMENT, 'news')
    await say(live, 'yes')
    expect(live.interrupts).toEqual([5])
    expect(live.sent).toMatchObject([{ text: 'yes', heard: ANNOUNCEMENT }])
  })

  it('sends an empty heard while the request is held behind the user’s own words', async () => {
    const live = start()
    await live.voiced(96)
    live.session.host({ type: 'ask', ask })
    await live.reply(5, ANNOUNCEMENT, 'news')
    await say(live, 'yes')
    expect(live.sent).toMatchObject([{ text: 'yes', heard: '' }])
    expect(live.speak.playing()).toBe('')
    live.endTurn(1)
    expect(live.speak.playing()).toBe(ANNOUNCEMENT)
  })

  it('sends an empty heard when it is queued behind the reply that was cut off', async () => {
    const live = start()
    await live.reply(4, 'The worker wants to finish the tests first.')
    live.session.host({ type: 'ask', ask })
    await live.reply(5, ANNOUNCEMENT, 'news')
    await say(live, 'yes')
    expect(live.interrupts).toEqual([4])
    expect(live.sent).toMatchObject([{ text: 'yes', heard: '' }])
  })

  it('sends an empty heard while it is still being synthesized', async () => {
    const live = start({ slowVoice: true })
    live.session.host({ type: 'ask', ask })
    await live.reply(5, ANNOUNCEMENT, 'news')
    expect(live.view().state).toBe('thinking')
    await say(live, 'yes')
    expect(live.sent).toMatchObject([{ text: 'yes', heard: '' }])
  })

  it('keeps the guard through a reconnect, and drops it once the request is closed', async () => {
    const live = start({ slowVoice: true })
    live.session.host({ type: 'ask', ask })
    await live.reply(5, ANNOUNCEMENT, 'news')
    live.session.reconnected()
    await say(live, 'yes')
    live.session.host({ type: 'ask-closed', askId: 'a' })
    await say(live, 'yes', 'okay')
    expect(live.sent.map(one => one.heard)).toEqual(['', undefined])
  })

  it('is not guarded by news older than the request', async () => {
    const live = start({ slowVoice: true })
    await live.reply(4, 'The build finished.', 'news')
    await vi.advanceTimersByTimeAsync(100)
    live.session.host({ type: 'ask', ask })
    await say(live, 'yes')
    expect(live.sent).toMatchObject([{ heard: undefined }])
  })

  /** A request announced while the user was asking for something else, whose answer comes first. */
  async function announcedBehindReply(cut = false) {
    let turn = 5
    /** The host numbers replies and news in one sequence. */
    const nextTurn = (): number => {
      turn += 1
      return turn
    }
    const live = start({ say: () => Promise.resolve(nextTurn()) })
    await live.voiced(96)
    live.session.host({ type: 'ask', ask })
    await live.reply(5, ANNOUNCEMENT, 'news')
    if (!cut) live.endTurn(5)
    await say(live, 'how is it going')
    if (cut) live.endTurn(5, true)
    expect(live.speak.playing()).toBe('')
    return { ...live, nextTurn }
  }

  it('sends an empty heard while the request waits for the reply to come', async () => {
    const live = await announcedBehindReply()
    await say(live, 'how is it going', 'yes')
    expect(live.sent[1]).toMatchObject({ text: 'yes', heard: '' })
  })

  it('sends an empty heard while the request waits for the reply to be over', async () => {
    const live = await announcedBehindReply()
    await live.reply(6, 'Going well, shall I go on?')
    live.endTurn(6)
    expect(live.speak.playing()).toBe('Going well, shall I go on?')
    await say(live, 'how is it going', 'yes')
    expect(live.interrupts).toEqual([6])
    expect(live.sent[1]).toMatchObject({ text: 'yes', heard: '' })
  })

  it('leaves heard out once the request has been heard after the reply', async () => {
    const live = await announcedBehindReply()
    await live.reply(6, 'Going well.')
    live.endTurn(6)
    live.speak.finish()
    expect(live.speak.playing()).toBe(ANNOUNCEMENT)
    live.speak.finish()
    await say(live, 'how is it going', 'yes')
    expect(live.sent[1]).toMatchObject({ text: 'yes', heard: undefined })
  })

  it('sends an empty heard from when the host cuts the request off until its repeat is heard', async () => {
    const live = await announcedBehindReply(true)
    await live.reply(6, 'Going well, shall I go on?')
    live.endTurn(6)
    live.speak.finish()
    expect(live.speak.playing()).toBe('')
    await say(live, 'how is it going', 'yes')
    expect(live.sent[1]).toMatchObject({ text: 'yes', heard: '' })
    await live.reply(7, 'You have not heard what it wants yet.')
    live.endTurn(7)
    const repeat = live.nextTurn()
    await live.reply(repeat, ANNOUNCEMENT, 'news')
    live.endTurn(repeat)
    // The repeat is here, and still waits behind the reply being spoken.
    await say(live, 'how is it going', 'yes', 'yes')
    expect(live.sent[2]).toMatchObject({ text: 'yes', heard: '' })
    live.endTurn(9)
    expect(live.speak.playing()).toBe(ANNOUNCEMENT)
    live.speak.finish()
    await say(live, 'how is it going', 'yes', 'yes', 'yes')
    expect(live.sent[3]).toMatchObject({ text: 'yes', heard: undefined })
  })

  it('leaves heard out once the repeat is heard, also when there was nothing to drop of the first telling', async () => {
    const live = start({ say: () => Promise.resolve(6) })
    await live.voiced(96)
    live.session.host({ type: 'ask', ask })
    await live.reply(5, '***', 'news')
    await say(live, 'how is it going')
    live.endTurn(5, true)
    live.endTurn(6)
    await live.reply(7, ANNOUNCEMENT, 'news')
    live.endTurn(7)
    live.speak.finish()
    await say(live, 'how is it going', 'yes')
    expect(live.sent[1]).toMatchObject({ text: 'yes', heard: undefined })
  })

  it('still announces a request whose two tellings were both cut off, and guards it until then', async () => {
    const live = await announcedBehindReply(true)
    live.endTurn(6)
    const repeat = live.nextTurn()
    await say(live, 'how is it going', 'yes')
    live.endTurn(repeat, true)
    live.endTurn(8)
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent[1]).toMatchObject({ text: 'yes', heard: '' })
    expect(live.speak.playing()).toBe(ANNOUNCEMENT)
    live.speak.finish()
    await say(live, 'how is it going', 'yes', 'yes')
    expect(live.sent[2]).toMatchObject({ text: 'yes', heard: undefined })
  })

  it('forgets an old cut once another turn has been heard', async () => {
    const live = start()
    await live.reply(4, 'I am looking at the tests.')
    await live.voiced(960)
    await live.quiet(2_500)
    expect(live.interrupts).toEqual([4])
    live.session.host({ type: 'ask', ask })
    await live.reply(5, ANNOUNCEMENT, 'news')
    live.session.host({ type: 'turn-end', turn: 5 })
    live.speak.finish()
    await say(live, 'yes')
    expect(live.sent).toMatchObject([{ text: 'yes', heard: undefined }])
  })

  it('speaks the confirmation even when it beats the answer to its own post', async () => {
    const answered = Promise.withResolvers<number>()
    const live = start({ say: () => answered.promise })
    await say(live, 'yes')
    await live.reply(12, 'Okay, approved.')
    expect(live.speak.playing()).toBe('Okay, approved.')
    answered.resolve(12)
    await vi.advanceTimersByTimeAsync(0)
    expect(live.speak.playing()).toBe('Okay, approved.')
  })
})

describe('the local recognizer', () => {
  it('sends the utterance’s audio with the first syllable in it, in the order spoken', async () => {
    const live = start({ transcripts: ['first', 'second'] })
    await live.quiet(640)
    await live.voiced(640)
    await live.quiet(700)
    await live.voiced(640)
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['first', 'second'])
    const [first] = live.audio
    const lead = first?.findIndex(sample => sample > 0.5) ?? 0
    expect(lead / 16).toBeGreaterThanOrEqual(250)
  })

  it('goes on after a failed transcription', async () => {
    const live = start({ transcripts: [new Error('whisper is down'), 'second'] })
    await live.voiced(640)
    await live.quiet(700)
    expect(live.view()).toMatchObject({ state: 'listening', notice: 'Couldn’t transcribe that: whisper is down' })
    await live.voiced(640)
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['second'])
  })
})

describe('the worker', () => {
  it('shows its state and its asks until they close', () => {
    const live = start()
    const worker = { state: 'asking', task: 'deploy', activity: '', sessionId: 's', cwd: '' } as const
    const ask = { askId: 'a', kind: 'permission', title: 'Run', detail: 'rm -rf dist', options: [] } as const
    live.session.host({ type: 'worker', worker })
    live.session.host({ type: 'ask', ask })
    live.session.host({ type: 'ask', ask })
    expect(live.view()).toMatchObject({ worker, asks: [ask] })
    live.session.host({ type: 'ask-closed', askId: 'a' })
    expect(live.view().asks).toEqual([])
  })

  it('drops asks on a reconnect, which repeats the open ones', () => {
    const live = start()
    live.session.host({ type: 'ask', ask: { askId: 'a', kind: 'permission', title: '', detail: '', options: [] } })
    live.session.reconnected()
    expect(live.view().asks).toEqual([])
  })
})

describe('failures', () => {
  it('goes on after an ordinary error and ends on a fatal one', () => {
    const live = start()
    live.session.host({ type: 'error', message: 'slow', fatal: false })
    expect(live.view().notice).toBe('slow')
    expect(live.fatals).toEqual([])
    live.session.host({ type: 'error', message: 'log in again', fatal: true })
    expect(live.fatals).toEqual(['log in again'])
    live.session.host({ type: 'error', message: 'elsewhere', fatal: true, moved: true })
    expect(live.moves).toEqual([false, true])
  })

  it('knows from a refused utterance that another page has the session', async () => {
    const live = start({ say: () => Promise.reject(new VoiceHostError('elsewhere', true, 410)) })
    await say(live, 'hello')
    expect([live.fatals, live.moves]).toEqual([['elsewhere'], [true]])
  })

  it('tells a post that failed from a session that is gone', async () => {
    const errors = [new VoiceHostError('busy', false), new VoiceHostError('no such session', true)]
    const live = start({ say: () => Promise.reject(errors.shift() ?? new Error('unexpected')) })
    await live.voiced(640)
    live.hear('hello')
    await live.quiet(700)
    expect(live.view()).toMatchObject({ state: 'listening', notice: 'Couldn’t send that: busy' })
    await live.voiced(640)
    live.hearAll('hello', 'goodbye')
    await live.quiet(700)
    expect(live.fatals).toEqual(['no such session'])
  })

  it('does nothing more once closed', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('hello')
    live.session.close()
    await live.quiet(2_000)
    expect(live.sent).toEqual([])
    expect(live.speak.log).toContain('cancel')
  })
})

describe('Stop talking', () => {
  it('silences the reply being spoken as speech over it does, and has the next words say what was heard', async () => {
    const live = start()
    await say(live, 'how are the tests')
    await live.reply(1, 'The tests are green.')
    await live.reply(1, 'I will deploy it now.')
    expect(live.view()).toMatchObject({ state: 'speaking', canStop: true })
    live.session.stopTalking()
    expect(live.interrupts).toEqual([1])
    expect(live.speak.playing()).toBe('')
    expect(live.view()).toMatchObject({ state: 'listening', canStop: false, caption: '' })
    await live.reply(1, 'One more thing.')
    live.endTurn(1, true)
    expect(live.speak.playing()).toBe('')
    await say(live, 'how are the tests', 'do not deploy')
    expect(live.sent[1]).toMatchObject({ text: 'do not deploy', heard: 'The tests are green.' })
  })

  it('stops a reply nothing has arrived of yet, and leaves the one after it alone', async () => {
    const live = start()
    await say(live, 'how are the tests')
    expect(live.view()).toMatchObject({ state: 'thinking', canStop: true })
    live.session.stopTalking()
    expect(live.interrupts).toEqual([1])
    expect(live.view()).toMatchObject({ state: 'listening', canStop: false })
    await live.reply(1, 'The tests are green.')
    expect(live.speak.playing()).toBe('')
    await say(live, 'how are the tests', 'and the build')
    await live.reply(2, 'It is fine.')
    expect(live.speak.playing()).toBe('It is fine.')
    expect(live.interrupts).toEqual([1])
  })

  it('drops a reply that is here and not audible yet, also one the host has finished', async () => {
    const live = start({ slowVoice: true })
    await say(live, 'how are the tests')
    await live.reply(1, 'The tests are green.')
    live.endTurn(1)
    expect(live.view()).toMatchObject({ state: 'thinking', canStop: true })
    live.session.stopTalking()
    expect(live.output.pending()).toBe(false)
    expect(live.interrupts).toEqual([1])
    expect(live.view().canStop).toBe(false)
  })

  it('reaches a reply whose turn has no number yet', async () => {
    const waiting: ((turn: number) => void)[] = []
    const live = start({ say: () => new Promise((resolve) => { waiting.push(resolve) }) })
    await say(live, 'how are the tests')
    expect(live.view().canStop).toBe(true)
    live.session.stopTalking()
    expect(live.interrupts).toEqual([])
    waiting.shift()?.(4)
    await vi.advanceTimersByTimeAsync(0)
    expect(live.interrupts).toEqual([4])
    expect(live.view()).toMatchObject({ state: 'listening', canStop: false })
    // What is said after the press is answered aloud.
    await say(live, 'how are the tests', 'and the build')
    waiting.shift()?.(5)
    await live.reply(5, 'It is fine.')
    expect(live.speak.playing()).toBe('It is fine.')
  })

  it('still sends words that were being transcribed', async () => {
    let transcribed: (text: string) => void = () => undefined
    const live = start()
    live.session.setEar({ kind: 'audio', transcribe: () => new Promise((resolve) => { transcribed = resolve }) })
    await live.voiced(640)
    await live.quiet(700)
    expect(live.view()).toMatchObject({ state: 'thinking', canStop: true })
    live.session.stopTalking()
    transcribed('check the build')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent.map(one => one.text)).toEqual(['check the build'])
    expect(live.interrupts).toEqual([1])
  })

  it('leaves news that has not begun to be told, and has nothing to stop in it', async () => {
    const live = start({ slowVoice: true })
    await live.reply(5, 'The build finished.', 'news')
    expect(live.view()).toMatchObject({ state: 'thinking', canStop: false })
    live.session.stopTalking()
    expect(live.interrupts).toEqual([])
    expect(live.output.untold()).toEqual([5])
  })

  it('goes on with the news behind the reply', async () => {
    const live = start()
    await say(live, 'how are the tests')
    await live.reply(1, 'The tests are green.')
    await live.reply(2, 'The build finished.', 'news')
    live.session.stopTalking()
    expect(live.interrupts).toEqual([1])
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('takes news for news: the host tells it again', async () => {
    const live = start()
    await live.reply(5, 'The build finished.', 'news')
    live.session.stopTalking()
    live.endTurn(5, true)
    expect(live.interrupts).toEqual([5])
    await live.reply(6, 'The build finished.', 'news')
    expect(live.speak.playing()).toBe('The build finished.')
  })

  it('counts for speech over the reply that was still being weighed', async () => {
    const live = start()
    await live.reply(7, 'I will deploy it now.')
    await live.voiced(128)
    live.session.stopTalking()
    await live.voiced(512)
    live.hear('wait')
    await live.quiet(700)
    expect(live.interrupts).toEqual([7])
    expect(live.sent).toMatchObject([{ text: 'wait', heard: 'I will deploy it now.' }])
  })
})

describe('a reply that never sounded', () => {
  it('is told with the words that overtook it, apart from what was heard', async () => {
    const live = start()
    await say(live, 'what is the weather')
    await live.voiced(320)
    await live.reply(1, 'Let me check.')
    live.endTurn(1)
    live.hearAll('what is the weather', 'in Boston')
    await live.quiet(700)
    expect(live.sent[1]).toMatchObject({ text: 'in Boston', heard: undefined })
    expect(live.facts.map(one => one.unheard)).toEqual([false, true])
    expect(live.recorded).toEqual([{ kind: 'unheard', turn: 1 }])
    await live.reply(2, 'It is snowing there.')
    live.endTurn(2)
    live.speak.finish()
    await say(live, 'what is the weather', 'in Boston', 'thanks')
    expect(live.facts[2]).toMatchObject({ unheard: false, stopped: false })
  })

  it('is told also when nothing of it had arrived, or it was still being synthesized', async () => {
    const live = start({ slowVoice: true })
    await say(live, 'what is the weather')
    await say(live, 'what is the weather', 'in Boston')
    await live.reply(2, 'It is snowing there.')
    await say(live, 'what is the weather', 'in Boston', 'tomorrow')
    expect(live.facts.map(one => one.unheard)).toEqual([false, true, true])
    expect(live.recorded).toEqual([{ kind: 'unheard', turn: 1 }, { kind: 'unheard', turn: 2 }])
  })

  it('is no reply that was cut off while it was spoken, and no news', async () => {
    const live = start()
    await say(live, 'how are the tests')
    await live.reply(1, 'The tests are green.')
    await say(live, 'how are the tests', 'and the build')
    expect(live.sent[1]).toMatchObject({ heard: 'The tests are green.' })
    await live.voiced(320)
    await live.reply(3, 'The backup is done.', 'news')
    live.endTurn(2)
    live.hearAll('how are the tests', 'and the build', 'well')
    await live.quiet(700)
    expect(live.facts.map(one => one.unheard)).toEqual([false, false, false])
    expect(live.recorded).toEqual([{ kind: 'sound', turn: 1 }, { kind: 'cut', turn: 1 }])
  })

  it('leaves what a yes is reported to have heard as it is', async () => {
    const ask = { askId: 'a', kind: 'permission', title: 'Run', detail: 'git push', options: [] } as const
    const live = start()
    live.session.host({ type: 'ask', ask })
    await live.reply(5, 'It wants to push to main.', 'news')
    live.endTurn(5)
    live.speak.finish()
    await say(live, 'what is in it')
    // Nothing was interrupted, and the request was heard before that.
    await say(live, 'what is in it', 'yes')
    expect(live.sent[1]).toMatchObject({ text: 'yes', heard: undefined })
    expect(live.facts[1]).toMatchObject({ unheard: true })
    live.session.host({ type: 'ask', ask: { ...ask, askId: 'b' } })
    await live.voiced(320)
    await live.reply(6, 'It wants to delete the branch.', 'news')
    live.hearAll('what is in it', 'yes', 'yes')
    await live.quiet(700)
    // This one nobody has heard.
    expect(live.sent[2]).toMatchObject({ text: 'yes', heard: '' })
    expect(live.facts[2]).toMatchObject({ unheard: true })
  })
})

describe('that a reply was stopped by hand', () => {
  it('is told with the next words and only with those, whether or not it had sounded', async () => {
    const live = start()
    await say(live, 'how are the tests')
    live.session.stopTalking()
    await say(live, 'how are the tests', 'and the build')
    await live.reply(2, 'It is fine.')
    live.session.stopTalking()
    await say(live, 'how are the tests', 'and the build', 'thanks')
    await live.reply(3, 'Sure.')
    live.endTurn(3)
    live.speak.finish()
    await say(live, 'how are the tests', 'and the build', 'thanks', 'bye')
    expect(live.facts.map(one => one.stopped)).toEqual([false, true, true, false])
    // Stop has settled the first one, so it is not told as overtaken as well.
    expect(live.facts.map(one => one.unheard)).toEqual([false, false, false, false])
    expect(live.sent.map(one => one.heard)).toEqual([undefined, undefined, 'It is fine.', undefined])
    expect(live.recorded).toEqual([
      { kind: 'stopped', turn: 1 }, { kind: 'sound', turn: 2 }, { kind: 'stopped', turn: 2 }, { kind: 'sound', turn: 3 },
    ])
  })

  it('is told also for one whose turn had no number yet', async () => {
    let transcribed: (text: string) => void = () => undefined
    const live = start()
    live.session.setEar({ kind: 'audio', transcribe: () => new Promise((resolve) => { transcribed = resolve }) })
    await live.voiced(640)
    await live.quiet(700)
    live.session.stopTalking()
    transcribed('check the build')
    await vi.advanceTimersByTimeAsync(0)
    live.session.typed('what time is it')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.facts.map(one => one.stopped)).toEqual([false, true])
  })

  it('is told once more when the words that told it did not reach the host', async () => {
    let turn = 0
    const live = start({ say: (text) => {
      if (text === 'lost') return Promise.reject(new Error('timeout'))
      turn += 1
      return Promise.resolve(turn)
    } })
    await say(live, 'how are the tests')
    live.session.stopTalking()
    await say(live, 'how are the tests', 'and the build')
    await say(live, 'how are the tests', 'and the build', 'lost')
    await say(live, 'how are the tests', 'and the build', 'lost', 'hello')
    await live.reply(3, 'Hi.')
    live.endTurn(3)
    live.speak.finish()
    live.session.typed('lost')
    await vi.advanceTimersByTimeAsync(0)
    await say(live, 'how are the tests', 'and the build', 'lost', 'hello', 'thanks')
    expect(live.facts.map(one => [one.unheard, one.stopped])).toEqual([
      [false, false], [false, true], [true, false], [true, false], [false, false], [false, false],
    ])
  })

  it('is not told of speech or a typed message over a reply, of news, or of a press with nothing to stop', async () => {
    const live = start()
    live.session.stopTalking()
    await live.reply(4, 'I will deploy it now.')
    await say(live, 'wait')
    await live.reply(1, 'Okay.')
    live.session.typed('go on')
    await vi.advanceTimersByTimeAsync(0)
    live.endTurn(2)
    await live.reply(6, 'The build finished.', 'news')
    live.session.stopTalking()
    await say(live, 'wait', 'thanks')
    expect(live.facts.map(one => one.stopped)).toEqual([false, false, false])
    expect(live.recorded.filter(({ kind }) => kind !== 'sound')).toEqual([
      { kind: 'cut', turn: 4 }, { kind: 'cut', turn: 1 }, { kind: 'stopped', turn: 6 },
    ])
  })
})

describe('what goes into the record of an utterance', () => {
  it('is when it was said and when its first text came, with how many words', async () => {
    const live = start()
    await live.voiced(320)
    live.hear('what is')
    await live.voiced(320)
    live.hear('what is the weather')
    await live.quiet(700)
    const speech = live.facts[0]?.speech
    expect(speech).toMatchObject({ textWords: 2 })
    // The voice began a frame or two before the sensor was sure of it.
    expect(speech?.textAfter).toBeGreaterThanOrEqual(256)
    expect(speech?.textAfter).toBeLessThanOrEqual(352)
    expect(speech?.ended).toBeGreaterThanOrEqual(PAUSE)
    expect(speech?.ended).toBeLessThan(PAUSE + 100)
    expect(speech?.began).toBeGreaterThan(PAUSE + 500)
    expect(speech).not.toHaveProperty('late')
  })

  it('counts the words of the utterance before that lead it, and those that none is given', async () => {
    const live = start()
    await say(live, 'open the garage')
    live.hear('open the garage door please')
    await live.voiced(64)
    live.hear('open the garage door please and lock')
    await live.voiced(320)
    live.hear('open the garage door please and lock it thank you')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['open the garage', 'door please and lock it thank you'])
    expect(live.facts[1]?.speech).toMatchObject({ carried: 4, textWords: 4 })
    await live.reply(2, 'Bye.')
    await live.quiet(320)
    live.hear('open the garage door please and lock it thank you bye')
    await live.voiced(320)
    live.hear('open the garage door please and lock it thank you bye wait')
    await live.quiet(700)
    expect(live.sent[2]?.text).toBe('wait')
    expect(live.facts[2]?.speech).toMatchObject({ late: 1 })
    expect(live.facts[2]?.speech).not.toHaveProperty('carried')
    await say(live, 'open the garage door please and lock it thank you bye wait', 'thanks')
    expect(live.facts[3]?.speech).not.toHaveProperty('late')
  })

  it('shows late words that a new utterance is given, since nothing tells them from its own', async () => {
    const live = start()
    await say(live, 'open the garage')
    await live.voiced(288)
    live.hear('open the garage door please and lock it')
    await live.voiced(320)
    live.hear('open the garage door please and lock it thanks')
    await live.quiet(700)
    expect(live.sent[1]?.text).toBe('door please and lock it thanks')
    const speech = live.facts[1]?.speech
    // Five words in a third of a second.
    expect(speech?.textWords).toBe(5)
    expect(speech?.textAfter).toBeLessThan(350)
  })

  it('has no text of its own for a typed or a transcribed one', async () => {
    const live = start({ transcripts: ['check the build'] })
    await live.voiced(640)
    await live.quiet(700)
    live.session.typed('thanks')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.facts[0]?.speech).not.toHaveProperty('textAfter')
    expect(live.facts[1]?.speech).toEqual({ began: 0, ended: 0 })
  })
})

describe('what the user types to the voice', () => {
  it('goes out at once and is among the lines, with the microphone muted or lost', async () => {
    const live = start({ muted: true })
    live.session.typed('  check the build\nand the tests ')
    await vi.advanceTimersByTimeAsync(0)
    live.session.micLost()
    live.session.typed('thanks')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent).toMatchObject([{ text: 'check the build\nand the tests', heard: undefined }, { text: 'thanks' }])
    expect(live.view().lines.map(one => [one.who, one.text])).toEqual([['you', 'check the build\nand the tests'], ['you', 'thanks']])
    await live.reply(2, 'You are welcome.')
    expect(live.speak.playing()).toBe('You are welcome.')
  })

  it('is nothing when it is blank', async () => {
    const live = start()
    await live.reply(7, 'I will deploy it now.')
    live.session.typed(' \n ')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent).toEqual([])
    expect(live.interrupts).toEqual([])
    expect(live.speak.playing()).toBe('I will deploy it now.')
  })

  it('interrupts what is being spoken, and nothing else starts before the reply to it', async () => {
    const live = start()
    await live.reply(4, 'I will deploy it now.')
    live.endTurn(4)
    await live.reply(5, 'The build finished.', 'news')
    live.session.typed('do not deploy')
    expect(live.speak.playing()).toBe('')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.interrupts).toEqual([4])
    expect(live.sent).toMatchObject([{ text: 'do not deploy', heard: 'I will deploy it now.' }])
    expect(live.speak.playing()).toBe('')
    await live.reply(1, 'All right.')
    expect(live.speak.playing()).toBe('All right.')
  })

  it('is sent also when it repeats what the voice was saying', async () => {
    const live = start()
    await live.reply(4, 'Shall I deploy it now?')
    live.session.typed('deploy it now')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent.map(one => one.text)).toEqual(['deploy it now'])
  })

  it('waits its turn behind words still being transcribed', async () => {
    let transcribed: (text: string) => void = () => undefined
    const live = start()
    live.session.setEar({ kind: 'audio', transcribe: () => new Promise((resolve) => { transcribed = resolve }) })
    await live.voiced(640)
    await live.quiet(700)
    live.session.typed('and the tests')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent).toEqual([])
    transcribed('check the build')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.sent.map(one => one.text)).toEqual(['check the build', 'and the tests'])
  })

  it('leaves what is being said meanwhile open', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('check the')
    live.session.typed('by the way, hello')
    await live.voiced(320)
    expect(live.view()).toMatchObject({ state: 'hearing', transcript: 'check the' })
    live.hear('check the build')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['by the way, hello', 'check the build'])
  })

  it('is told as Chat only while that is on', async () => {
    const live = start()
    live.session.host({ type: 'mode', chatOnly: true })
    live.session.typed('how are you')
    await vi.advanceTimersByTimeAsync(10)
    live.session.host({ type: 'mode', chatOnly: false })
    live.session.typed('check the build')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.chats).toEqual([true, false])
  })

  it('carries for a yes what a spoken one does', async () => {
    const ask = { askId: 'a', kind: 'permission', title: 'Run', detail: 'git push', options: [] } as const
    const announcement = 'The worker wants to push to main.'
    const unheard = start({ slowVoice: true })
    unheard.session.host({ type: 'ask', ask })
    await unheard.reply(5, announcement, 'news')
    unheard.session.typed('yes')
    await vi.advanceTimersByTimeAsync(0)
    expect(unheard.sent).toMatchObject([{ text: 'yes', heard: '' }])

    const over = start()
    over.session.host({ type: 'ask', ask })
    await over.reply(5, announcement, 'news')
    over.session.typed('yes')
    await vi.advanceTimersByTimeAsync(0)
    expect(over.sent).toMatchObject([{ text: 'yes', heard: announcement }])

    const heard = start()
    heard.session.host({ type: 'ask', ask })
    await heard.reply(5, announcement, 'news')
    heard.endTurn(5)
    heard.speak.finish()
    heard.session.typed('yes')
    await vi.advanceTimersByTimeAsync(0)
    expect(heard.sent).toMatchObject([{ text: 'yes', heard: undefined }])
  })
})

describe('the caption', () => {
  it('is the piece that sounds, stays between two of them, and goes with the turn', async () => {
    const live = start()
    await live.reply(7, 'The tests are green.')
    expect(live.view().caption).toBe('The tests are green.')
    live.speak.finish()
    expect(live.view()).toMatchObject({ state: 'speaking', caption: 'The tests are green.' })
    await live.reply(7, 'I will deploy it now.')
    expect(live.view().caption).toBe('I will deploy it now.')
    live.endTurn(7)
    live.speak.finish()
    expect(live.view()).toMatchObject({ state: 'listening', caption: '' })
  })
})

describe('muting', () => {
  it('sends what was said before the press and hears nothing after it', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('hello')
    live.session.setMuted(true)
    await live.voiced(1_000)
    expect(live.sent.map(one => one.text)).toEqual(['hello'])
    expect(live.view()).toMatchObject({ muted: true })
  })
})

describe('losing the microphone', () => {
  it('sends what was said before, although no frame ever ends it, and lets replies start again', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('check the build')
    live.session.micLost()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(live.sent.map(one => one.text)).toEqual(['check the build'])
    await live.reply(1, 'On it.')
    expect(live.view()).toMatchObject({ state: 'speaking' })
    expect(live.fatals).toEqual([])
  })
})

describe('a microphone that was away for a moment', () => {
  const MISSED = 'I missed a moment of that.'
  /**
   * The user speaks, is silent for the browser or has no frames at all, and may speak on.
   * @param before - silence that is really theirs before it goes, in ms.
   * @param away - how long it is gone.
   * @param after - silence that is theirs once it is back; null when they say no more.
   * @param isMuted - whether frames of nothing come meanwhile; none do otherwise.
   */
  async function through(before: number, away: number, after: number | null, isMuted = true): Promise<ReturnType<typeof start>> {
    const live = start({ transcripts: ['one', 'two'] })
    await live.voiced(960)
    await live.quiet(before)
    const from = Date.now()
    if (isMuted) await live.quiet(away)
    else await vi.advanceTimersByTimeAsync(away)
    live.session.micBack(from, Date.now())
    if (after !== null) {
      await live.quiet(after)
      await live.voiced(640)
    }
    await live.quiet(1_000)
    return live
  }

  it.each([
    ['silence', 0, 512, 0, true],
    ['no frames', 0, 800, 0, false],
    ['a silence so long that the first part has gone out', 0, 3_000, 0, true],
    ['a breath before it and after it', 128, 640, 128, true],
  ] as const)('is told once what was said through it is sent, which it made %s of', async (_what, before, away, after, isMuted) => {
    const live = await through(before, away, after, isMuted)
    expect(live.view().notice).toBe(MISSED)
    // It is no other line for the record.
    expect(live.facts.at(-1)?.speech).not.toHaveProperty('gap')
    live.session.typed('thanks')
    await vi.advanceTimersByTimeAsync(0)
    expect(live.view().notice).toBe('')
  })

  it.each([
    ['is shorter than a word', 0, 448, 0],
    ['comes in a pause of theirs', 512, 640, 0],
    ['is followed by one', 0, 512, 512],
    ['comes after the last word, as far as anybody knows', 0, 640, null],
  ] as const)('is not mentioned when it %s', async (_when, before, away, after) => {
    const live = await through(before, away, after)
    expect(live.sent.length).toBeGreaterThan(0)
    expect(live.view().notice).toBe('')
  })

  it('counts as well when the voice is heard before the browser says that it is back, but not from its first word on', async () => {
    const live = start({ transcripts: ['one', 'two'] })
    await live.voiced(960)
    const from = Date.now()
    await live.quiet(512)
    await live.voiced(320)
    live.session.micBack(from, Date.now())
    await live.quiet(1_000)
    expect(live.view().notice).toBe(MISSED)
    const next = Date.now()
    await live.quiet(512)
    await live.voiced(320)
    live.session.micBack(next, Date.now())
    await live.quiet(1_000)
    expect([live.sent.length, live.view().notice]).toEqual([2, ''])
  })
})

describe('at rest', () => {
  /** Ask to be told, and count how often it happens. */
  function waiting(live: ReturnType<typeof start>): { calls: number } {
    const seen = { calls: 0 }
    live.session.whenAtRest(() => { seen.calls += 1 })
    return seen
  }

  it('calls back at once, and once, when nothing is going on', async () => {
    const live = start()
    const seen = waiting(live)
    expect(seen.calls).toBe(1)
    await live.quiet(500)
    expect(seen.calls).toBe(1)
  })

  it('waits for the utterance, the reply to it, and the last of its sound', async () => {
    const live = start()
    await live.voiced(640)
    live.hear('hello')
    const seen = waiting(live)
    await live.quiet(700)
    expect(live.sent).toHaveLength(1)
    expect(seen.calls).toBe(0)
    await live.reply(1, 'Hi.')
    live.session.host({ type: 'turn-end', turn: 1 })
    expect(live.view().state).toBe('speaking')
    expect(seen.calls).toBe(0)
    live.speak.finish()
    expect(seen.calls).toBe(1)
  })

  it('waits through a pause between two sentences of a reply', async () => {
    const live = start()
    await live.reply(1, 'One.', 'news')
    const seen = waiting(live)
    live.speak.finish()
    await live.quiet(500)
    expect(seen.calls).toBe(0)
    live.session.host({ type: 'turn-end', turn: 1 })
    expect(seen.calls).toBe(1)
  })

  it('waits through a noise that may still be a word', async () => {
    const live = start()
    await live.voiced(32)
    const seen = waiting(live)
    expect(seen.calls).toBe(0)
    await live.quiet(300)
    expect(seen.calls).toBe(1)
  })

  it('is replaced by a newer request, withdrawn by null, and forgotten on close', async () => {
    const live = start()
    await live.reply(1, 'One.', 'news')
    const first = waiting(live)
    const second = waiting(live)
    live.session.whenAtRest(null)
    live.session.host({ type: 'turn-end', turn: 1 })
    live.speak.finish()
    expect([first.calls, second.calls]).toEqual([0, 0])
    await live.reply(2, 'Two.', 'news')
    const third = waiting(live)
    live.session.close()
    expect(third.calls).toBe(0)
  })

  it('reads the next utterance with another ear, from live text to audio and back', async () => {
    const live = start()
    const heard: Float32Array[] = []
    live.session.whenAtRest(() => {
      live.session.setEar({
        kind: 'audio',
        transcribe: (samples) => {
          heard.push(samples)
          return Promise.resolve('from the host')
        },
      })
    })
    await live.voiced(640)
    // The old recognizer's text no longer counts.
    live.hear('from the page')
    expect(live.view().transcript).toBe('')
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['from the host'])
    expect(heard[0]?.length).toBeGreaterThan(0)
    live.session.host({ type: 'turn-end', turn: 1 })

    const tracker = createTranscriptTracker()
    live.session.whenAtRest(() => { live.session.setEar({ kind: 'text', transcript: { ...tracker, listeningSince: () => -Infinity } }) })
    await live.voiced(640)
    tracker.update([{ text: 'from the page again', final: false }])
    live.session.heardText()
    await live.quiet(700)
    expect(live.sent.map(one => one.text)).toEqual(['from the host', 'from the page again'])
    expect(heard).toHaveLength(1)
  })
})

describe('the timing line', () => {
  it('measures one turn from the end of speech, even when the reply beats the post', async () => {
    const answered = Promise.withResolvers<number>()
    const live = start({ say: () => answered.promise })
    await live.voiced(640)
    live.hear('hello')
    await live.quiet(PAUSE)
    await live.reply(1, 'Hi.')
    expect(live.logs).toEqual([])
    answered.resolve(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(live.logs).toHaveLength(1)
    expect(live.logs[0]).toMatch(/^voice turn 1: from end of speech, sent 600 ms, first sentence \d+ ms, first sound \d+ ms$/)
  })
})
