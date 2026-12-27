// What the live session says and in which order: synthesis that starts on
// arrival, turns that never overlap or start over the user, and an
// interruption that knows what had been heard. The engine is a fake; the last
// block drives the browser-synthesizer one.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrowserVoice, createKokoroVoice, createLiveOutput } from '../../page/voice-live-output.ts'
import type { FaceInfo, FaceMood } from '../../page/voice-face-host.ts'
import { pageFace } from '../../page/voice-face.ts'
import type { PieceMood } from '../../page/voice-face.ts'
import type { LiveOutput, LiveSound, SentenceCue, SentenceMood, SentenceVoice, SpokenBy } from '../../page/voice-live-output.ts'
import { DEFAULT_VOICE_SETTINGS } from '../../page/voice-settings.ts'
import { configureSpeech } from '../../page/voice-speak.ts'

/** What the page has put into the host's record. */
const recorded = vi.hoisted((): unknown[] => [])
vi.mock(import('../../page/voice-live-host.ts'), async original => ({ ...await original(), recordLine: (line) => { recorded.push(line) } }))

/** Let every queued microtask run. */
async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}

/** One piece the queue asked the engine for. */
interface Piece {
  text: string
  /** How it was asked for. */
  said: PieceMood
  arrive: () => void
  fail: (error: Error) => void
  cue: SentenceCue | null
  dropped: boolean
}

/** An engine whose synthesis and playback are both settled by hand. */
function fakeVoice(instant = true) {
  const pieces: Piece[] = []
  const log: string[] = []
  /** What is on the speaker, in the order it was put there. */
  let speaker: Piece[] = []
  const begin = (): void => { speaker[0]?.cue?.onStart() }
  const voice: SentenceVoice = {
    chunks: text => [text],
    prepare: (text, said) => {
      const { promise, resolve, reject } = Promise.withResolvers<undefined>()
      const piece: Piece = {
        text, said, arrive: () => { resolve(undefined) }, fail: reject, cue: null, dropped: false,
      }
      pieces.push(piece)
      if (instant) piece.arrive()
      return {
        ready: promise,
        play: (cue) => {
          piece.cue = cue
          speaker.push(piece)
          if (speaker.length === 1) begin()
        },
        drop: () => { piece.dropped = true },
      }
    },
    duck: (on) => { log.push(on ? 'duck' : 'restore') },
    cancel: () => {
      log.push('cancel')
      speaker = []
    },
  }
  return {
    voice,
    pieces,
    log,
    /** Play the sounding piece to its end; the next one starts by itself. */
    finish: (): void => {
      const done = speaker.shift()
      begin()
      done?.cue?.onEnd()
    },
    onSpeaker: () => speaker.map(piece => piece.text),
  }
}

function start(instant = true) {
  const engine = fakeVoice(instant)
  const said: string[] = []
  const errors: string[] = []
  const output: LiveOutput = createLiveOutput(engine.voice, {
    onSentence: (sentence, audible) => { said.push(audible ? sentence.text : `(${sentence.text})`) },
    onError: (message) => { errors.push(message) },
    onRefused: () => true,
    onChange: () => undefined,
  })
  let index = 0
  const add = (turn: number, text: string, source: 'reply' | 'news' = 'reply', mood: SentenceMood = 'neutral'): void => {
    output.add({ turn, index, text, source, mood })
    index += 1
  }
  return { ...engine, output, said, errors, add }
}

describe('a recorded sound', () => {
  const sound = (file: string): LiveSound => ({ turn: 1, index: 0, source: 'reply', sound: { avatar: 'a', file, thinking: false } })

  it('is not played by an engine that cannot, and holds nothing up there', async () => {
    const { add, output, said } = start()
    output.add(sound('chuckle-1.wav'))
    expect(output.pending()).toBe(false)
    add(1, 'One.')
    await flush()
    expect(said).toEqual(['One.'])
  })

  it('tells the sentence behind it what the face wears then: amused after laughter, else what it wore before', () => {
    const { voice, pieces, output, add } = start(false)
    output.setVoice({ ...voice, record: () => voice.prepare('sound', { mood: 'neutral', before: () => undefined }) })
    output.hold(true)
    output.add(sound('sigh-1.wav'))
    add(1, 'One.', 'reply', 'concerned')
    pieces[0]?.arrive()
    expect(pieces.map(piece => [piece.text, piece.said.before()])).toEqual([['sound', undefined], ['One.', undefined]])
    output.close()
    const other = start(false)
    other.output.setVoice({ ...other.voice, record: () => ({ ready: Promise.resolve(), play: () => undefined, drop: () => undefined }) })
    other.output.hold(true)
    other.output.add(sound('laugh-1.wav'))
    other.add(1, 'Two.')
    expect(other.pieces.map(piece => piece.said.before())).toEqual(['amused'])
  })
})

describe('ordering', () => {
  it('speaks the first sentence before the turn has ended', async () => {
    const { add, said, output } = start()
    add(1, 'First.')
    await flush()
    expect(said).toEqual(['First.'])
    expect(output.engaged()).toBe(true)
    expect(output.sounding()).toBe('First.')
  })

  it('synthesizes at most two at once, in order', async () => {
    const { add, pieces } = start(false)
    add(1, 'One.')
    add(1, 'Two.')
    add(1, 'Three.')
    expect(pieces.map(piece => piece.text)).toEqual(['One.', 'Two.'])
    pieces[1]?.arrive()
    await flush()
    expect(pieces.map(piece => piece.text)).toEqual(['One.', 'Two.', 'Three.'])
  })

  it('plays in arrival order even when a later sentence is ready first', async () => {
    const { add, pieces, said, finish, output } = start(false)
    add(1, 'One.')
    add(1, 'Two.')
    pieces[1]?.arrive()
    await flush()
    expect(said).toEqual([])
    expect([output.pending(), output.engaged()]).toEqual([true, false])
    pieces[0]?.arrive()
    await flush()
    finish()
    expect(said).toEqual(['One.', 'Two.'])
  })

  it('starts the next turn only once the one before has been spoken', async () => {
    const { add, onSpeaker, finish, output } = start()
    add(1, 'One.')
    output.endTurn(1)
    add(2, 'Two.')
    await flush()
    expect(onSpeaker()).toEqual(['One.'])
    finish()
    await flush()
    expect(onSpeaker()).toEqual(['Two.'])
  })

  it('stays engaged between two sentences, and lets go when the turn is over', async () => {
    const { add, finish, output } = start()
    add(1, 'One.')
    await flush()
    finish()
    expect(output.engaged()).toBe(true)
    expect(output.sounding()).toBe('')
    output.endTurn(1)
    expect(output.engaged()).toBe(false)
  })

  it('skips a sentence that could not be synthesized and says why', async () => {
    const { add, pieces, said, errors } = start(false)
    add(1, 'One.')
    add(1, 'Two.')
    pieces[0]?.fail(new Error('kokoro is down'))
    pieces[1]?.arrive()
    await flush()
    expect(said).toEqual(['(One.)', 'Two.'])
    expect(errors).toEqual(['Speech error: kokoro is down'])
  })

  it('drops a sentence with nothing to say in it', async () => {
    const { add, pieces } = start()
    add(1, '   ')
    await flush()
    expect(pieces).toEqual([])
  })
})

describe('who is heard next', () => {
  it('is whoever says the first reply that waits, be there news before it, and nobody with one avatar', async () => {
    const { output, pieces, finish } = start(false)
    const [eve, una] = [{ place: 1, avatar: 'eve', voice: '' }, { place: 2, avatar: 'una', voice: '' }] as const
    const say = (turn: number, source: 'reply' | 'news', by?: SpokenBy): void => {
      output.add({ turn, index: 0, text: `Line ${turn}.`, source, mood: 'neutral', ...by === undefined ? {} : { by } })
      output.endTurn(turn)
    }
    expect(output.next()).toBeUndefined()
    say(1, 'news', eve)
    expect(output.next()).toBeUndefined()
    say(2, 'reply', una)
    say(3, 'reply', eve)
    expect(output.next()).toBe('una')
    for (const piece of pieces) piece.arrive()
    await flush()
    // It sounds, and the one behind it is next.
    expect([output.sounding(), output.next()]).toEqual(['Line 2.', 'eve'])
    finish()
    output.close()
    say(4, 'reply')
    expect(output.next()).toBeUndefined()
  })
})

describe('the hold', () => {
  it('keeps a turn from starting, synthesizes it anyway, and lets it go after', async () => {
    const { add, output, said, pieces } = start()
    output.hold(true)
    add(1, 'The build is green.', 'news')
    await flush()
    expect(pieces).toHaveLength(1)
    expect(said).toEqual([])
    output.hold(false)
    expect(said).toEqual(['The build is green.'])
  })

  it('does not stop the turn already being spoken', async () => {
    const { add, output, said, finish } = start()
    add(1, 'One.')
    add(1, 'Two.')
    await flush()
    output.hold(true)
    finish()
    expect(said).toEqual(['One.', 'Two.'])
  })
})

describe('replies and news', () => {
  it('speaks a reply before news that came in first', async () => {
    const { add, output, said, finish } = start()
    output.hold(true)
    add(5, 'News.', 'news')
    output.endTurn(5)
    add(6, 'Answer.')
    output.endTurn(6)
    await flush()
    output.hold(false)
    expect(said).toEqual(['Answer.'])
    finish()
    expect(said).toEqual(['Answer.', 'News.'])
  })

  it('waits for the reply’s audio rather than start the news', async () => {
    const { add, output, pieces, said } = start(false)
    output.hold(true)
    add(5, 'News.', 'news')
    add(6, 'Answer.')
    pieces[0]?.arrive()
    await flush()
    output.hold(false)
    expect(said).toEqual([])
    pieces[1]?.arrive()
    await flush()
    expect(said).toEqual(['Answer.'])
  })

  it('synthesizes a reply before the news that is still waiting its turn', async () => {
    const { add, output, pieces } = start(false)
    output.hold(true)
    add(5, 'One.', 'news')
    add(5, 'Two.', 'news')
    add(5, 'Three.', 'news')
    add(6, 'Answer.')
    pieces[0]?.arrive()
    await flush()
    expect(pieces.map(piece => piece.text)).toEqual(['One.', 'Two.', 'Answer.'])
  })

  it('does not take waiting news for a sign that the reply is over', async () => {
    const { add, output, said, finish } = start()
    output.hold(true)
    add(5, 'News.', 'news')
    output.endTurn(5)
    add(6, 'One.')
    await flush()
    output.hold(false)
    finish()
    await flush()
    expect([said, output.engaged()]).toEqual([['One.'], true])
    add(6, 'Two.')
    await flush()
    finish()
    expect(said).toEqual(['One.', 'Two.'])
    output.endTurn(6)
    expect(said).toEqual(['One.', 'Two.', 'News.'])
  })

  it('takes a later turn for one, whose own end was lost', async () => {
    const { add, said, finish } = start()
    add(6, 'One.')
    await flush()
    finish()
    add(7, 'News.', 'news')
    await flush()
    expect(said).toEqual(['One.', 'News.'])
  })

  it('holds back news alone while a reply is due', async () => {
    const { add, output, said, finish } = start()
    output.holdNews(true)
    add(5, 'News.', 'news')
    output.endTurn(5)
    await flush()
    expect(said).toEqual([])
    add(6, 'Answer.')
    output.endTurn(6)
    await flush()
    finish()
    expect(said).toEqual(['Answer.'])
    output.holdNews(false)
    expect(said).toEqual(['Answer.', 'News.'])
  })

  it('does not stop news that is being spoken when a reply becomes due', async () => {
    const { add, output, said, finish } = start()
    add(5, 'One.', 'news')
    add(5, 'Two.', 'news')
    await flush()
    output.holdNews(true)
    finish()
    expect(said).toEqual(['One.', 'Two.'])
  })

  it('drops a turn nobody has heard anything of, and hands back what it was', async () => {
    const { add, output, pieces, said } = start()
    output.hold(true)
    add(5, 'One.', 'news')
    add(5, 'Two.', 'news')
    add(6, 'Answer.')
    await flush()
    expect(output.dropUnheard(5)).toEqual([
      { turn: 5, index: 0, text: 'One.', source: 'news', mood: 'neutral' }, { turn: 5, index: 1, text: 'Two.', source: 'news', mood: 'neutral' },
    ])
    expect(pieces.map(piece => piece.dropped)).toEqual([true, true, false])
    output.hold(false)
    expect(said).toEqual(['Answer.'])
    expect(output.dropUnheard(6)).toEqual([])
    expect(output.sounding()).toBe('Answer.')
  })
})

describe('the order, for the face', () => {
  it('is told of each piece as it is at that moment, recorded sounds included', async () => {
    const { voice, output, add, pieces } = start(false)
    const sounds: (() => number)[] = []
    output.setVoice({
      ...voice,
      record: (_sound, place) => {
        sounds.push(place)
        return { ready: Promise.resolve(), play: () => undefined, drop: () => undefined }
      },
    })
    output.hold(true)
    add(4, 'It is built.', 'news')
    expect(pieces[0]?.said.place?.()).toBe(0)
    output.add({ turn: 5, index: 1, source: 'reply', sound: { avatar: 'a', file: 'chuckle-1.wav', thinking: false } })
    add(5, 'Yes.')
    await flush()
    expect([sounds[0]?.(), pieces[1]?.said.place?.(), pieces[0]?.said.place?.()]).toEqual([0, 1, 2])
  })

  /** A queue whose engine writes down which sentence it is told of. */
  function telling() {
    const queue = start()
    const told: string[] = []
    queue.output.setVoice({
      ...queue.voice,
      prepare: (text, said) => ({ ...queue.voice.prepare(text, said), soon: () => { told.push(text) } }),
    })
    return { ...queue, told }
  }

  it('says once that the turn of a sentence comes as the one before it begins, and not while something may go in front of it', async () => {
    const { output, add, finish, told, onSpeaker } = telling()
    output.hold(true)
    add(4, 'News one.', 'news')
    add(4, 'News two.', 'news')
    output.endTurn(4)
    await flush()
    // Ready, and waiting.
    expect(told).toEqual([])
    output.holdNews(true)
    output.hold(false)
    add(5, 'One.')
    add(5, 'Two.')
    await flush()
    expect([onSpeaker()[0], told]).toEqual(['One.', ['One.', 'Two.']])
    finish()
    await flush()
    // More of the reply may come.
    output.holdNews(false)
    expect(told).toHaveLength(2)
    output.holdNews(true)
    output.endTurn(5)
    // A reply to something else is due.
    expect(told).toHaveLength(2)
    output.holdNews(false)
    output.hold(true)
    output.hold(false)
    expect(told.slice(2)).toEqual(['News one.'])
    finish()
    await flush()
    // A new turn is handed over with nothing before it, which is said as well.
    expect([onSpeaker()[0], told.slice(3)]).toEqual(['News one.', ['News one.', 'News two.']])
  })

  it('says it again when something else has gone in front meanwhile, and at the last moment when nothing sounds', async () => {
    const { output, add, finish, told } = telling()
    add(5, 'One.')
    output.endTurn(5)
    add(6, 'News.', 'news')
    await flush()
    expect(told).toEqual(['One.', 'News.'])
    add(7, 'Two.')
    output.endTurn(7)
    await flush()
    finish()
    await flush()
    expect(told.slice(2)).toEqual(['Two.', 'Two.', 'News.'])
    output.endTurn(6)
    finish()
    finish()
    await flush()
    add(8, 'Three.')
    await flush()
    expect(told.slice(5)).toEqual(['News.', 'Three.'])
  })
})

describe('the mood of a sentence', () => {
  it('goes to the engine, with that of the sentence heard before it, as the order is when it is asked for', async () => {
    const { add, pieces, finish, output } = start()
    output.hold(true)
    add(4, 'It is built.', 'news', 'smile')
    const news = pieces[0]?.said
    expect([news?.mood, news?.before()]).toEqual(['smile', undefined])
    // The answer goes in front of the news.
    add(5, 'Yes.', 'reply', 'concerned')
    expect([pieces[1]?.said.mood, pieces[1]?.said.before()]).toEqual(['concerned', undefined])
    expect(news?.before()).toBe('concerned')
    output.endTurn(5)
    output.hold(false)
    await flush()
    // While it sounds it is still the one before; afterwards there is none.
    expect([output.sounding(), news?.before()]).toEqual(['Yes.', 'concerned'])
    finish()
    expect([output.sounding(), news?.before()]).toEqual(['It is built.', undefined])
  })

  it('stays with one that is dropped unheard and queued again', () => {
    const { add, output } = start()
    output.hold(true)
    add(5, 'It is built.', 'news', 'smile')
    const [dropped] = output.dropUnheard(5)
    expect(dropped).toMatchObject({ mood: 'smile' })
  })
})

describe('a wink and an amused look', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('winks once when the sentence begins to sound, and is a smile to the voice and the face', async () => {
    const wink = vi.spyOn(pageFace, 'wink').mockImplementation(() => undefined)
    const { voice, output, add, pieces, finish } = start()
    output.setVoice({ ...voice, chunks: text => text.split('; ') })
    output.hold(true)
    add(1, 'Your secret; is safe.', 'reply', 'wink')
    add(1, 'As ever.', 'reply', 'smile')
    // Dropped unheard and queued again, as news is, it still has one to come.
    const dropped = output.dropUnheard(1)
    expect(dropped.map(piece => 'mood' in piece ? piece.mood : '')).toEqual(['wink', 'smile', 'smile'])
    for (const piece of dropped) output.add(piece)
    await flush()
    expect(wink).not.toHaveBeenCalled()
    output.hold(false)
    await flush()
    expect(wink).toHaveBeenCalledTimes(1)
    for (let at = 0; at < 3; at += 1) finish()
    await flush()
    expect(wink).toHaveBeenCalledTimes(1)
    expect(pieces.slice(-3).map(piece => piece.said.mood)).toEqual(['smile', 'smile', 'smile'])
  })

  it('is worn by a face that can look amused, and is a smile on any other', () => {
    const worn: (FaceMood | undefined)[] = []
    const nothing = { wav: Promise.resolve(new ArrayBuffer(0)), cue: (cue: SentenceCue) => cue, drop: () => undefined }
    vi.spyOn(pageFace, 'voice').mockResolvedValue('')
    vi.spyOn(pageFace, 'follow').mockImplementation((_wav, said) => {
      worn.push(said?.mood, said?.before())
      return nothing
    })
    vi.spyOn(pageFace, 'sound').mockImplementation((_wav, mood) => {
      worn.push(mood)
      return nothing
    })
    const view = pageFace.view()
    const engine = createKokoroVoice(() => Promise.resolve(new Response(new ArrayBuffer(4))), () => DEFAULT_VOICE_SETTINGS)
    const say = (moods: readonly FaceMood[] | undefined): (FaceMood | undefined)[] => {
      vi.spyOn(pageFace, 'view').mockReturnValue({ ...view, face: moods === undefined ? null : { moods } as unknown as FaceInfo })
      worn.length = 0
      engine.prepare('Ha.', { mood: 'amused', before: () => 'amused' })
      engine.prepare('Oh!', { mood: 'surprised', before: () => undefined })
      for (const file of ['laugh-1.wav', 'chuckle-2.wav', 'sigh-1.wav']) engine.record?.({ avatar: 'a', file, thinking: false }, () => 0)
      return [...worn]
    }
    // What it cannot wear otherwise is neutral, which the face sees to by itself.
    for (const moods of [undefined, [], ['smile']] as const) expect(say(moods)).toEqual(['smile', 'smile', 'surprised', undefined, 'smile', 'smile', undefined])
    expect(say(['smile', 'amused'])).toEqual(['amused', 'amused', 'surprised', undefined, 'amused', 'amused', undefined])
  })
})

describe('a sentence that cannot be spoken as a whole', () => {
  it('is told to the host as cut off, once for a turn, so that no yes counts for what was not heard', async () => {
    const { add, output, pieces, finish, said } = start(false)
    recorded.length = 0
    // Not made.
    add(1, 'Claude Code wants to run a command:')
    add(1, 'npm test.')
    add(1, 'Yes or no?')
    pieces[0]?.arrive()
    await flush()
    for (const piece of pieces.slice(1)) piece.fail(new Error('no voice'))
    await flush()
    finish()
    expect([said, recorded]).toEqual([['Claude Code wants to run a command:', '(npm test.)', '(Yes or no?)'], [{ kind: 'cut', turn: 1 }]])
    output.close()
    // Made, and it breaks off while it is spoken.
    const next = start()
    next.add(2, 'Yes or no?')
    await flush()
    next.pieces[0]?.cue?.onEnd('The voice broke off')
    expect([next.said, recorded]).toEqual([['Yes or no?'], [{ kind: 'cut', turn: 1 }, { kind: 'cut', turn: 2 }]])
  })

  it('is told as well when it was made and nothing of it is played', async () => {
    const { add, output } = start()
    recorded.length = 0
    output.setVoice({
      chunks: text => [text], duck: () => undefined, cancel: () => undefined,
      prepare: () => ({ ready: Promise.resolve(), drop: () => undefined, play: (cue) => { cue.onEnd() } }),
    })
    add(4, 'Yes or no?')
    await flush()
    expect(recorded).toEqual([{ kind: 'cut', turn: 4 }])
  })

  it('is not when it was heard, or was given up by the user', async () => {
    const { add, output, finish } = start()
    recorded.length = 0
    add(1, 'All of it.')
    output.endTurn(1)
    await flush()
    finish()
    add(2, 'Not this.')
    await flush()
    expect(output.cut()).toEqual({ turn: 2, heard: 'Not this.' })
    add(3, 'Nor this.')
    output.hold(true)
    add(4, 'Or this.')
    expect(output.dropReplies()).toContain(4)
    output.close()
    await flush()
    expect(recorded).toEqual([])
  })
})

describe('a recording that is given up before it was played', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('is given up by the face as well, which counts it among what is still to be heard', async () => {
    const [asked, dropped]: [string[], string[]] = [[], []]
    const settings = (): typeof DEFAULT_VOICE_SETTINGS => DEFAULT_VOICE_SETTINGS
    vi.spyOn(pageFace, 'voice').mockResolvedValue('')
    for (const kind of ['follow', 'sound'] as const) {
      vi.spyOn(pageFace, kind).mockImplementation((wav: Promise<ArrayBuffer>) => {
        asked.push(kind)
        return { wav, cue: (cue: SentenceCue) => cue, drop: () => { dropped.push(kind) } }
      })
    }
    const { output, add } = start()
    output.setVoice(createKokoroVoice(() => Promise.resolve(new Response(new ArrayBuffer(4))), settings))
    // The user speaks, so nothing is played, and what they say makes the reply an old one.
    output.hold(true)
    output.add({ turn: 1, index: 0, source: 'reply', sound: { avatar: 'a', file: 'chuckle-1.wav', thinking: false } })
    add(1, 'As ever.')
    await vi.waitFor(() => { expect(asked).toEqual(['sound', 'follow']) })
    expect(output.dropReplies()).toEqual([1])
    expect(dropped).toEqual(['sound', 'follow'])
  })
})

describe('a browser that plays nothing yet', () => {
  it('keeps everything back, and then speaks it in its order', async () => {
    const { add, output, said, finish, onSpeaker } = start()
    output.block(true)
    add(5, 'News.', 'news')
    output.endTurn(5)
    add(6, 'Answer.')
    output.endTurn(6)
    await flush()
    expect([onSpeaker(), said, output.engaged(), output.pending()]).toEqual([[], [], false, true])
    output.block(false)
    finish()
    expect(said).toEqual(['Answer.', 'News.'])
  })

  /** A queue whose engine is only handed pieces; each case says what becomes of them. */
  function handed(waits: boolean) {
    const cues: SentenceCue[] = []
    const said: string[] = []
    const errors: string[] = []
    const output = createLiveOutput({
      ...fakeVoice().voice,
      prepare: () => ({ ready: Promise.resolve(), play: (cue) => { cues.push(cue) }, drop: () => undefined }),
    }, {
      onSentence: (sentence, audible) => { said.push(audible ? sentence.text : `(${sentence.text})`) },
      onError: (message) => { errors.push(message) },
      onRefused: () => waits,
      onChange: () => undefined,
    })
    output.add({ turn: 5, index: 0, text: 'One.', source: 'news', mood: 'neutral' })
    output.add({ turn: 5, index: 1, text: 'Two.', source: 'news', mood: 'neutral' })
    return { cues, said, errors, output }
  }

  it('takes back what the engine was refused, and all that waited behind it', async () => {
    const { cues, said, errors, output } = handed(true)
    await flush()
    expect(cues).toHaveLength(2)
    cues[0]?.onRefused('not allowed')
    cues[1]?.onRefused('not allowed')
    expect([said, errors, output.untold(), output.engaged()]).toEqual([[], [], [5], false])
    // Nobody has heard any of it, so an answer that comes meanwhile is spoken first.
    output.add({ turn: 6, index: 0, text: 'Answer.', source: 'reply', mood: 'neutral' })
    output.endTurn(6)
    await flush()
    output.block(false)
    expect(cues).toHaveLength(3)
    cues[2]?.onStart()
    cues[2]?.onEnd()
    expect(cues).toHaveLength(5)
    // A refusal from before that arrives only now is about nothing any more.
    cues[1]?.onRefused('not allowed')
    cues[3]?.onStart()
    cues[3]?.onEnd()
    cues[4]?.onStart()
    expect([said, errors]).toEqual([['Answer.', 'One.', 'Two.'], []])
  })

  it('goes on without a piece when waiting would not help', async () => {
    const { cues, said, errors, output } = handed(false)
    await flush()
    cues[0]?.onRefused('not allowed')
    cues[1]?.onStart()
    expect([said, errors, output.sounding()]).toEqual([['(One.)', 'Two.'], ['not allowed'], 'Two.'])
  })
})

describe('untold', () => {
  it('names the news that is waiting or sounding, and no reply', async () => {
    const { add, output, finish } = start()
    add(4, 'One.', 'news')
    add(4, 'Two.', 'news')
    add(5, 'Three.', 'news')
    add(6, 'Answer.')
    output.endTurn(6)
    await flush()
    expect([output.sounding(), output.untold()]).toEqual(['Answer.', [4, 5]])
    finish()
    finish()
    output.endTurn(4)
    expect([output.sounding(), output.untold()]).toEqual(['Two.', [4, 5]])
    finish()
    expect([output.sounding(), output.untold()]).toEqual(['Three.', [5]])
  })
})

describe('the line of one of two whose turn it is', () => {
  const EVE: SpokenBy = { place: 1, avatar: 'eve', voice: '' }
  const UNA: SpokenBy = { place: 2, avatar: 'una', voice: '' }
  /** Sentences that take 2 s by their letters. */
  const [ONE, TWO, THREE] = ['One', 'Two', 'Three'].map(word => word.padEnd(29, 'a') + '.') as [string, string, string]

  /** A queue whose silence between two voices ends when the test says so, and which knows how long the sound of a sentence is. */
  function talk() {
    const engine = fakeVoice(false)
    const lengths = new Map<string, number>()
    let now = 0
    let begin = (): void => undefined
    const silence = { over: (): void => { now += 300; begin() } }
    const output = createLiveOutput({
      ...engine.voice, prepare: (text, said) => ({ ...engine.voice.prepare(text, said), seconds: () => lengths.get(text) }),
    }, {
      onSentence: () => undefined, onError: () => undefined, onRefused: () => true, onChange: () => undefined,
    }, { now: () => now, setTimer: (handler) => { begin = handler; return 1 }, clearTimer: () => undefined })
    const add = (turn: number, text: string, by?: SpokenBy, source: 'reply' | 'news' = 'reply'): void => {
      output.add({ turn, index: 0, text, source, mood: 'neutral', ...by === undefined ? {} : { by } })
    }
    /** The sound of a sentence is there. */
    const arrive = async (text: string, seconds: number): Promise<void> => {
      lengths.set(text, seconds)
      engine.pieces.find(piece => piece.text === text)?.arrive()
      await flush()
    }
    return { ...engine, output, add, arrive, silence }
  }

  it('is told as soon as the one before it is over, and not while that is still said', async () => {
    const { output, add, arrive, finish, silence } = talk()
    expect(output.line()).toBeNull()
    add(1, ONE, EVE)
    expect(output.line()).toEqual({ turn: 1, avatar: 'eve', seconds: 2, sounds: false })
    await arrive(ONE, 2.5)
    expect(output.line()).toEqual({ turn: 1, avatar: 'eve', seconds: 2.5, sounds: true })
    add(2, TWO, UNA)
    await arrive(TWO, 1.5)
    expect(output.line()).toEqual({ turn: 1, avatar: 'eve', seconds: 2.5, sounds: true })
    finish()
    expect([output.changing(), output.line()]).toEqual([true, { turn: 2, avatar: 'una', seconds: 1.5, sounds: false }])
    silence.over()
    expect(output.line()).toEqual({ turn: 2, avatar: 'una', seconds: 1.5, sounds: true })
    output.endTurn(2)
    finish()
    expect(output.line()).toBeNull()
  })

  it('is as long as all of it together: what was heard, the sound that is there, and the letters of the rest', async () => {
    const { output, add, arrive, finish } = talk()
    add(1, ONE, UNA)
    await arrive(ONE, 3)
    add(1, TWO, UNA)
    expect(output.line()?.seconds).toBe(5)
    await arrive(TWO, 2.5)
    add(1, THREE, UNA)
    expect(output.line()?.seconds).toBe(7.5)
    finish()
    expect(output.line()).toEqual({ turn: 1, avatar: 'una', seconds: 7.5, sounds: true })
    // The model still writes, and nothing more of it is there.
    await arrive(THREE, 2)
    finish()
    finish()
    expect(output.line()).toEqual({ turn: 1, avatar: 'una', seconds: 7.5, sounds: true })
  })

  it('is none while one talks, or while what waits may not begin', async () => {
    const { output, add, arrive } = talk()
    output.holdNews(true)
    add(1, ONE, EVE, 'news')
    expect(output.line()).toBeNull()
    output.holdNews(false)
    expect(output.line()?.avatar).toBe('eve')
    output.hold(true)
    expect(output.line()).toBeNull()
    output.hold(false)
    output.block(true)
    expect(output.line()).toBeNull()
    output.close()
    const alone = talk()
    alone.add(1, ONE)
    await arrive(ONE, 1)
    expect(alone.output.line()).toBeNull()
  })
})

describe('cutting a turn off', () => {
  it('reports the sentences heard and the one that was sounding', async () => {
    const { add, output, finish, pieces, onSpeaker, log } = start()
    add(1, 'One.')
    add(1, 'Two.')
    add(1, 'Three.')
    await flush()
    finish()
    await flush()
    expect(output.cut()).toEqual({ turn: 1, heard: 'One. Two.' })
    expect(log).toEqual(['cancel', 'restore'])
    expect(onSpeaker()).toEqual([])
    expect(pieces[2]?.dropped).toBe(true)
    expect(output.engaged()).toBe(false)
  })

  it('leaves the news behind it to be spoken later', async () => {
    const { add, output, said } = start()
    add(1, 'One.')
    add(2, 'News.', 'news')
    await flush()
    output.hold(true)
    output.cut()
    await flush()
    expect(said).toEqual(['One.'])
    output.hold(false)
    await flush()
    expect(said).toEqual(['One.', 'News.'])
  })

  it('has nothing to cut while nothing is spoken', () => {
    expect(start().output.cut()).toBeNull()
  })
})

describe('dropReplies', () => {
  it('drops replies nobody has heard, and keeps the news', async () => {
    const { add, output, said } = start()
    output.hold(true)
    add(1, 'Old answer.')
    add(2, 'News.', 'news')
    await flush()
    expect(output.dropReplies()).toEqual([1])
    output.hold(false)
    await flush()
    expect(said).toEqual(['News.'])
  })
})

describe('another engine', () => {
  it('is idle only while nothing is queued and no turn is open', async () => {
    const { add, output, finish } = start()
    expect(output.idle()).toBe(true)
    add(1, 'One.')
    expect(output.idle()).toBe(false)
    await flush()
    finish()
    // The host may still be writing the rest of the turn.
    expect([output.pending(), output.idle()]).toEqual([false, false])
    output.endTurn(1)
    expect(output.idle()).toBe(true)
  })

  it('speaks from the next sentence on', async () => {
    const { add, output, pieces, finish, said } = start()
    add(1, 'One.')
    output.endTurn(1)
    await flush()
    finish()
    const other = fakeVoice()
    output.setVoice(other.voice)
    add(2, 'Two.')
    await flush()
    expect(pieces.map(piece => piece.text)).toEqual(['One.'])
    expect(other.onSpeaker()).toEqual(['Two.'])
    expect(said).toEqual(['One.', 'Two.'])
    output.cut()
    expect(other.log).toContain('cancel')
  })
})

describe('createBrowserVoice', () => {
  function browser() {
    const calls: string[] = []
    const utterances: SpeechSynthesisUtterance[] = []
    configureSpeech({
      synthesis: () => ({ cancel: () => { calls.push('cancel') }, getVoices: () => [] }) as unknown as SpeechSynthesis,
      createPlayer: () => ({
        enqueue: () => undefined, cancel: () => undefined, idle: () => Promise.resolve(), setVolume: () => undefined,
        unlock: () => Promise.resolve(), release: () => undefined,
      }),
    })
    const voice = createBrowserVoice({
      synthesis: {
        speak: (utterance) => { calls.push(`speak ${utterance.text}`) },
        pause: () => { calls.push('pause') },
        resume: () => { calls.push('resume') },
      },
      createUtterance: (text) => {
        const utterance = { text, addEventListener: () => undefined } as unknown as SpeechSynthesisUtterance
        utterances.push(utterance)
        return utterance
      },
      settings: () => DEFAULT_VOICE_SETTINGS,
      lang: 'en-US',
    })
    return { calls, utterances, voice }
  }

  it('pauses for a possible interruption and resumes after a false alarm', () => {
    const { calls, voice } = browser()
    voice.duck(true)
    voice.duck(true)
    voice.duck(false)
    expect(calls).toEqual(['pause', 'resume'])
  })

  it('is never left paused by a cancel', () => {
    const { calls, voice } = browser()
    voice.duck(true)
    voice.cancel()
    expect(calls.at(-1)).toBe('resume')
  })

  it('tells a refusal of the browser from a piece that failed and from its own cancel', () => {
    const { utterances, voice } = browser()
    const told: string[] = []
    const cue: SentenceCue = {
      onStart: () => undefined, onEnd: (problem) => { told.push(`end ${problem ?? ''}`) }, onRefused: (problem) => { told.push(`refused ${problem}`) },
    }
    for (const error of ['not-allowed', 'synthesis-failed', 'interrupted']) {
      voice.prepare('Hello.', { mood: 'neutral', before: () => undefined }).play(cue)
      utterances.at(-1)?.onerror?.({ error } as SpeechSynthesisErrorEvent)
    }
    expect(told).toEqual(['refused Speech error: not-allowed', 'end Speech error: synthesis-failed'])
  })
})
