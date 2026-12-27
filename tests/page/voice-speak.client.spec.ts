// The one speaker: what every sound gets from it, what a cancel takes away, how a
// reply is cut for the local voice, and how the voice of the settings is found. The
// synthesizer, the utterances and the player are played by the test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserSpeech, browserVoiceFor, cancelSpeech, configureSpeech, localChunks, orderBrowserVoices, pickBrowserVoice,
  prepareSpeech, sharedPlayer, utteranceErrorTitle,
} from '../../page/voice-speak.ts'
import type { SpeechBindings } from '../../page/voice-speak.ts'
import type { WavPlayer, WavPlayerOptions } from '../../page/voice-player.ts'
import type { VoiceSettings } from '../../page/voice-settings.ts'
import { subscribeVoiceLevel } from '../../page/voice-level.ts'

const DUCK = { enabled: true, level: 0.15, except: ['browser.exe'] }
const BROWSER_TTS: VoiceSettings = {
  stt: 'browser', tts: 'browser', pause: 'normal', startWithPage: true, lightMode: false, lipPictures: 'auto',
  volume: 0.85, duck: DUCK,
}
const LOCAL_TTS: VoiceSettings = {
  stt: 'browser', tts: 'local', pause: 'normal', startWithPage: true, lightMode: false, lipPictures: 'auto',
  volume: 0.85, duck: DUCK,
}

/** One browser utterance, with the members the speaker sets and the duck listens on. */
class FakeUtterance {
  voice: SpeechSynthesisVoice | null = null
  volume = 1
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  private readonly listeners = new Map<string, (() => void)[]>()
  constructor(readonly text: string) {}

  addEventListener(type: string, listener: () => void): void {
    const open = this.listeners.get(type) ?? []
    open.push(listener)
    this.listeners.set(type, open)
  }

  /**
   * Report one of the engine's own events, to the listeners and to the
   * matching `on*` property alike — the real utterance calls both.
   * @param type - `start`, `end` or `error`.
   * @param error - the code an `error` carries.
   */
  fire(type: 'start' | 'end' | 'error', error = 'canceled'): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
    if (type === 'end') this.onend?.()
    if (type === 'error') this.onerror?.({ error })
  }
}

interface FakeSynthesis {
  cancels: number
  cancel(): void
  getVoices(): SpeechSynthesisVoice[]
}

/**
 * The browser's synthesizer, as far as the speaker needs it.
 * @param voices - what `getVoices` answers.
 * @returns the fake.
 */
function fakeSynthesis(voices: readonly SpeechSynthesisVoice[] = []): FakeSynthesis {
  const synthesis: FakeSynthesis = {
    cancels: 0,
    cancel: () => { synthesis.cancels += 1 },
    getVoices: () => [...voices],
  }
  return synthesis
}

interface FakePlayer extends WavPlayer {
  cancels: number
  releases: number
  /** Every volume the speaker applied, in order. */
  volumes: number[]
  options: WavPlayerOptions
}

/**
 * A stand-in for the WAV player.
 * @param options - the observers the speaker wires it with.
 * @returns the fake.
 */
function fakePlayer(options: WavPlayerOptions): FakePlayer {
  const player = {
    cancels: 0,
    releases: 0,
    volumes: [] as number[],
    options,
    setVolume: (volume: number) => { player.volumes.push(volume) },
    cancel: () => { player.cancels += 1 },
    release: () => { player.releases += 1 },
  }
  return player as unknown as FakePlayer
}

/** A duck that counts its edges instead of posting them. */
interface FakeDuck {
  begin(): void
  end(): void
  dispose(): void
  begins: number
  ends: number
}

/**
 * A stand-in for the music duck.
 * @returns the fake.
 */
function fakeDuck(): FakeDuck {
  const duck: FakeDuck = {
    begins: 0,
    ends: 0,
    begin: () => { duck.begins += 1 },
    end: () => { duck.ends += 1 },
    dispose: () => undefined,
  }
  return duck
}

interface Rig {
  bindings: SpeechBindings
  synthesis: FakeSynthesis
  players: FakePlayer[]
  duck: FakeDuck
}

/**
 * A complete set of bindings over fakes.
 * @param synthesis - the synthesizer the browser has.
 * @returns the rig, with the bindings ready for {@link configureSpeech}.
 */
function rig(synthesis: FakeSynthesis = fakeSynthesis()): Rig {
  const players: FakePlayer[] = []
  const duck = fakeDuck()
  return {
    synthesis,
    players,
    duck,
    bindings: {
      duck,
      synthesis: () => synthesis as unknown as SpeechSynthesis,
      createPlayer: (playerOptions) => {
        const player = fakePlayer(playerOptions)
        players.push(player)
        return player
      },
    },
  }
}

/**
 * A voice list entry.
 * @param name - the voice's name, which is what the settings store.
 * @param lang - its BCP 47 tag.
 * @returns the voice.
 */
function voice(name: string, lang: string): SpeechSynthesisVoice {
  return { name, lang, default: false, localService: true, voiceURI: name }
}

/** A reply over 600 characters long, opening with a sentence well inside the lead ceiling. */
const LONG_REPLY = [
  'The build is green.',
  ...Array.from({ length: 8 }, (_, index) => `${'word '.repeat(13)}sentence ${index}.`),
].join(' ')

afterEach(() => {
  vi.unstubAllGlobals()
  configureSpeech()
})

describe('the shared speaker', () => {
  let live: Rig

  beforeEach(() => {
    live = rig()
    configureSpeech(live.bindings)
  })

  it('builds one player and hands the same one out again', () => {
    const first = sharedPlayer()
    expect(sharedPlayer()).toBe(first)
    expect(live.players).toHaveLength(1)
  })

  it('publishes how loud the player is', () => {
    const levels: number[] = []
    const stop = subscribeVoiceLevel(level => levels.push(level))
    sharedPlayer()
    live.players[0]?.options.onLevel?.(0.5)
    stop()
    expect(levels).toEqual([0.5])
  })

  it('silences both engines with a cancel', () => {
    sharedPlayer()
    cancelSpeech()
    expect([live.synthesis.cancels, live.players[0]?.cancels]).toEqual([1, 1])
  })

  it('cancels nothing it never built', () => {
    cancelSpeech()
    expect(live.players).toEqual([])
    expect(live.synthesis.cancels).toBe(1)
  })

  it('survives a browser with no synthesizer to cancel', () => {
    configureSpeech({ ...live.bindings, synthesis: () => undefined })
    expect(() => { cancelSpeech() }).not.toThrow()
  })

  it('drops the player when the bindings are replaced', () => {
    const first = sharedPlayer()
    configureSpeech(rig().bindings)
    expect(live.players[0]?.cancels).toBe(1)
    expect(sharedPlayer()).not.toBe(first)
  })
})

describe('the music duck', () => {
  let live: Rig

  beforeEach(() => {
    live = rig()
    configureSpeech(live.bindings)
  })

  it('is held for the whole of a local playback run, not for each chunk', () => {
    sharedPlayer()
    live.players[0]?.options.onPlaybackStart?.()
    expect(live.duck.begins).toBe(1)
    expect(live.duck.ends).toBe(0)
    live.players[0]?.options.onIdle?.()
    expect(live.duck.ends).toBe(1)
  })

  it('is never asked for on the phone, whose sound does not come out where the music does', () => {
    vi.stubGlobal('location', { hostname: 'pc.example' })
    sharedPlayer()
    live.players[0]?.options.onPlaybackStart?.()
    live.players[0]?.options.onIdle?.()
    vi.unstubAllGlobals()
    expect([live.duck.begins, live.duck.ends]).toEqual([0, 0])
  })

  /** One browser utterance on its way, and its first word. */
  function begin(): FakeUtterance {
    const utterance = new FakeUtterance('One.')
    prepareSpeech(BROWSER_TTS, utterance as unknown as SpeechSynthesisUtterance)
    utterance.fire('start')
    return utterance
  }

  it('lifts on an utterance the engine refused', () => {
    begin().fire('error', 'not-allowed')
    expect([live.duck.begins, live.duck.ends]).toEqual([1, 1])
  })

  it('lifts every duck a cancel took away, and each of them exactly once', () => {
    const utterances = [begin(), begin()]
    expect(live.duck.begins).toBe(2)
    cancelSpeech()
    expect(live.duck.ends).toBe(2)
    // Chrome reports a cancelled utterance's error after the fact; the books
    // were balanced by the cancel itself, so the late word changes nothing.
    for (const utterance of utterances) utterance.fire('error')
    expect(live.duck.ends).toBe(2)
  })

  it('lifts nothing that was never taken', () => {
    cancelSpeech()
    expect(live.duck.ends).toBe(0)
  })

  it('can be missing', () => {
    configureSpeech({ ...live.bindings, duck: undefined })
    begin().fire('end')
    expect(live.duck.begins).toBe(0)
  })
})

describe('what every sound gets', () => {
  let live: Rig

  beforeEach(() => {
    live = rig()
    configureSpeech(live.bindings)
  })

  it('hands back the shared player at the saved volume', () => {
    const player = prepareSpeech({ ...LOCAL_TTS, volume: 0.2 })
    expect(player).toBe(sharedPlayer())
    expect(live.players[0]?.volumes).toEqual([0.2])
  })

  it('gives an utterance the same volume and the same duck edges', () => {
    const utterance = new FakeUtterance('one')
    prepareSpeech({ ...BROWSER_TTS, volume: 0.3 }, utterance as unknown as SpeechSynthesisUtterance)
    expect(utterance.volume).toBe(0.3)
    utterance.fire('start')
    expect(live.duck.begins).toBe(1)
    utterance.fire('end')
    expect(live.duck.ends).toBe(1)
  })

  it('leaves the handlers its caller sets afterwards alone', () => {
    const utterance = new FakeUtterance('one')
    prepareSpeech(BROWSER_TTS, utterance as unknown as SpeechSynthesisUtterance)
    let ended = 0
    utterance.onend = (): void => { ended += 1 }
    utterance.fire('start')
    utterance.fire('end')
    expect(ended).toBe(1)
    expect(live.duck.ends).toBe(1)
  })
})

// Nothing sounds until a whole piece has been synthesized, so the wait before the first
// byte is the length of the first piece. That one alone is short; the others are already
// synthesized while it plays.
describe('a reply cut for the local voice', () => {
  it('has its first piece end at the sentence that ends early enough', () => {
    expect(LONG_REPLY.length).toBeGreaterThan(600)
    const [first, ...rest] = localChunks(LONG_REPLY)
    expect(first).toBe('The build is green.')
    expect(rest.map(chunk => chunk.length <= 300)).not.toContain(false)
    expect(rest.some(chunk => chunk.length > 80)).toBe(true)
    expect([first, ...rest].join(' ')).toBe(LONG_REPLY)
  })

  it('has it end between two words when no sentence ends early enough', () => {
    const text = `${'ha '.repeat(80)}number 0. And a second sentence.`
    const chunks = localChunks(text)
    expect(chunks[0]).toBe('ha '.repeat(27).trim())
    expect(chunks[0]).toHaveLength(80)
    expect(chunks.join(' ')).toBe(text)
  })

  it('stays in one piece when it is short already, and has none when it is empty', () => {
    expect([localChunks('One. Two.'), localChunks('   ')]).toEqual([['One. Two.'], []])
  })
})

describe('utteranceErrorTitle', () => {
  it('explains a real failure', () => {
    expect(utteranceErrorTitle('not-allowed')).toBe('Speech error: not-allowed')
  })

  it('stays quiet about the two codes a cancel produces', () => {
    expect(utteranceErrorTitle('interrupted')).toBeUndefined()
    expect(utteranceErrorTitle('canceled')).toBeUndefined()
  })
})

describe('the browser voice picker', () => {
  const natural = voice('Aria Natural', 'de-DE')
  const local = voice('Samantha', 'en-US')
  const other = voice('Daniel', 'en-GB')

  it('ranks the Natural voices first, then the page language, then the rest', () => {
    expect(orderBrowserVoices([other, local, natural], 'en-US')).toEqual([natural, local, other])
  })

  it('reads an underscore language tag as the hyphenated one', () => {
    expect(orderBrowserVoices([other, voice('Karen', 'en_US')], 'en-US').map(entry => entry.name))
      .toEqual(['Karen', 'Daniel'])
  })

  it('takes the voice the settings name', () => {
    expect(pickBrowserVoice([natural, local], { ...BROWSER_TTS, browserVoice: 'Samantha' })).toBe(local)
  })

  it('takes the first voice when the settings name none, or one the browser dropped', () => {
    expect(pickBrowserVoice([natural, local], BROWSER_TTS)).toBe(natural)
    expect(pickBrowserVoice([natural, local], { ...BROWSER_TTS, browserVoice: 'Gone' })).toBe(natural)
  })

  it('takes nothing from an empty list', () => {
    expect(pickBrowserVoice([], BROWSER_TTS)).toBeUndefined()
  })

  it('resolves the voice of the settings against the page’s own list', () => {
    configureSpeech(rig(fakeSynthesis([other, natural])).bindings)
    expect(browserVoiceFor(BROWSER_TTS, 'en-GB')).toBe(natural)
    expect(browserVoiceFor({ ...BROWSER_TTS, browserVoice: 'Daniel' }, 'en-GB')).toBe(other)
  })

  it('resolves nothing in a browser without the API', () => {
    configureSpeech({ ...rig().bindings, synthesis: () => undefined })
    expect(browserVoiceFor(BROWSER_TTS, 'en-US')).toBeUndefined()
  })
})

describe('the page’s own bindings', () => {
  it('finds the page synthesizer, and nothing in a browser without one', () => {
    const synthesis = fakeSynthesis()
    vi.stubGlobal('window', { speechSynthesis: synthesis })
    expect(browserSpeech.synthesis()).toBe(synthesis)
    vi.stubGlobal('window', {})
    expect(browserSpeech.synthesis()).toBeUndefined()
  })
})
