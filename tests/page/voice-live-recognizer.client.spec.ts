// The live session's recognizer: one run after another for as long as the
// session lasts, and a transcript cut into utterances out of one growing,
// self-revising result list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechRecognizer } from '../../page/voice-browser-recognizer.ts'
import { createTranscriptTracker, startLiveRecognizer, wordsRepeated } from '../../page/voice-live-recognizer.ts'
import type { TranscriptSegment } from '../../page/voice-live-recognizer.ts'

const interim = (text: string): TranscriptSegment => ({ text, final: false })
const final = (text: string): TranscriptSegment => ({ text, final: true })

describe('createTranscriptTracker', () => {
  it('reads finals and interims as one text', () => {
    const tracker = createTranscriptTracker()
    tracker.update([final('open the door'), interim(' and the'), interim(' window')])
    expect(tracker.text()).toBe('open the door and the window')
  })

  it('keeps a spent segment out of the next utterance when its final arrives late', () => {
    const tracker = createTranscriptTracker()
    tracker.update([interim('open the dor')])
    tracker.consume()
    expect(tracker.text()).toBe('')
    tracker.update([final('open the door')])
    expect(tracker.text()).toBe('')
    tracker.update([final('open the door'), interim(' close it')])
    expect(tracker.text()).toBe('close it')
  })

  it('gives words added to a spent segment to the next utterance', () => {
    const tracker = createTranscriptTracker()
    tracker.update([interim('open the door')])
    tracker.consume()
    tracker.update([interim('open the door now close it')])
    expect(tracker.text()).toBe('now close it')
  })

  it('does not take words from the next segment when a spent one shrinks', () => {
    const tracker = createTranscriptTracker()
    tracker.update([interim('open the door please')])
    tracker.consume()
    tracker.update([final('open door'), interim('close it')])
    expect(tracker.text()).toBe('close it')
  })

  it('spends several interim entries at once', () => {
    const tracker = createTranscriptTracker()
    tracker.update([final('one'), interim('two'), interim('three')])
    tracker.consume()
    tracker.update([final('one'), final('two three')])
    expect(tracker.text()).toBe('')
  })

  it('carries an unfinished utterance across a restart, and nothing spent', () => {
    const tracker = createTranscriptTracker()
    tracker.update([final('old')])
    tracker.consume()
    tracker.update([final('old'), interim('first half')])
    tracker.restart()
    tracker.update([interim('second half')])
    expect(tracker.text()).toBe('first half second half')
    tracker.consume()
    expect(tracker.text()).toBe('')
  })

  /** What the next utterance is given after `spent` was sent and the recognizer has gone on to `now`. */
  const nextOf = (spent: TranscriptSegment[], now: TranscriptSegment[]): string => {
    const tracker = createTranscriptTracker()
    tracker.update(spent)
    tracker.consume()
    tracker.update(now)
    return tracker.text()
  }

  it.each([
    ['figures', 'set it to twenty five', 'set it to 25 percent', 'percent'],
    ['a figure of several words', 'look at port eight thousand eighty', 'look at port 8080 and tell me', 'and tell me'],
    ['two words that are one', 'please log in', 'please login to the server', 'to the server'],
    ['a word heard wrong', 'check the bilt', 'check the build again', 'again'],
    ['a word that was none', 'so uh check the build', 'so check the build again', 'again'],
    ['capitals and marks', 'check the build', 'Check the build, again.', 'again.'],
  ])('neither eats nor repeats words when a spent text is revised: %s', (_, spent, now, next) => {
    expect(nextOf([interim(spent)], [interim(now)])).toBe(next)
    expect(nextOf([interim(spent)], [final(now)])).toBe(next)
  })

  it.each([
    ['one word more', 'I am gonna need the log', 'I am going to need the log'],
    ['one word less', 'I am going to need the log', 'I am gonna need the log'],
    ['another ending', 'start the sever', 'start the server'],
  ])('gives nothing of a spent text to the next utterance when its final has %s', (_, spent, now) => {
    expect(nextOf([interim(spent)], [final(now)])).toBe('')
    expect(nextOf([interim(spent)], [final(now), interim('thank you')])).toBe('thank you')
  })

  it('finds what is new when the recognizer cuts a spent text into other entries', () => {
    expect(nextOf([interim('check the'), interim('bilt')], [final('check the build'), interim('and the tests')])).toBe('and the tests')
    expect(nextOf([interim('check the build and')], [final('check the build'), interim('and the tests')])).toBe('the tests')
    expect(nextOf([interim('chek the'), interim('build and')], [final('check the'), interim('build and the tests')])).toBe('the tests')
  })

  it('knows whether the recognizer is done with the text', () => {
    const tracker = createTranscriptTracker()
    expect(tracker.settled()).toBe(true)
    tracker.update([final('check the build'), interim('and')])
    expect(tracker.settled()).toBe(false)
    tracker.update([final('check the build'), final('and the tests')])
    expect(tracker.settled()).toBe(true)
    tracker.update([final('check the build'), final('and the tests'), interim('now')])
    tracker.restart()
    // Nothing will change these any more.
    expect([tracker.settled(), tracker.text()]).toEqual([true, 'check the build and the tests now'])
  })

  it('forgets everything on a discard, the words carried over from an earlier run included', () => {
    const tracker = createTranscriptTracker()
    tracker.update([interim('first half')])
    tracker.restart()
    tracker.update([interim('second half')])
    tracker.discard()
    expect(tracker.text()).toBe('')
    tracker.update([interim('something new')])
    expect(tracker.text()).toBe('something new')
  })
})

describe('wordsRepeated', () => {
  const words = (text: string): string[] => text.split(' ')

  it('is the part of a revised text that was there before, by its words and not by their number', () => {
    expect(wordsRepeated([], words('check the build'), 3)).toBe(0)
    expect(wordsRepeated(words('check the build'), [], 0)).toBe(0)
    expect(wordsRepeated(words('check the build'), words('check the'), 2)).toBe(2)
    expect(wordsRepeated(words('check the build'), words('check the build and the build'), 6)).toBe(3)
    expect(wordsRepeated(words('to eighty'), words('to 80 now'), 3)).toBe(2)
  })

  it('takes no more than the words that can be about the old ones, unless they are simply the same', () => {
    expect(wordsRepeated(words('open the dor please'), words('open the door close it'), 3)).toBe(3)
    expect(wordsRepeated(words('open the door please'), words('open the door please close it'), 3)).toBe(4)
  })
})

/** A recognizer a test drives by hand. */
class FakeRecognizer implements SpeechRecognizer {
  static made: FakeRecognizer[] = []
  static refuseTrack = false
  static refuseAll = false
  lang = ''
  continuous = false
  interimResults = false
  onresult: SpeechRecognizer['onresult'] = null
  onend: SpeechRecognizer['onend'] = null
  onerror: SpeechRecognizer['onerror'] = null
  starts: (MediaStreamTrack | undefined)[] = []
  stops = 0
  aborts = 0
  constructor() { FakeRecognizer.made.push(this) }
  start(track?: MediaStreamTrack): void {
    if (FakeRecognizer.refuseAll) throw new Error('blocked')
    if (track !== undefined && FakeRecognizer.refuseTrack) throw new TypeError('no track')
    this.starts.push(track)
  }

  stop(): void { this.stops += 1 }
  abort(): void { this.aborts += 1 }

  /** Report the whole result list, as Chrome does on every event. */
  hear(...segments: TranscriptSegment[]): void {
    const results = segments.map(one => ({ isFinal: one.final, item: () => ({ transcript: one.text }) }))
    this.onresult?.({ results: { length: results.length, item: (index: number) => results[index] } } as unknown as
      Parameters<NonNullable<SpeechRecognizer['onresult']>>[0])
  }

  fail(error: string): void {
    this.onerror?.({ error } as Parameters<NonNullable<SpeechRecognizer['onerror']>>[0])
  }

  end(): void { this.onend?.() }
}

const track = { id: 'mic' } as unknown as MediaStreamTrack

function start(muted = false, first: MediaStreamTrack | null = track) {
  const fatals: string[] = []
  const onText = vi.fn()
  const live = startLiveRecognizer({
    Recognizer: FakeRecognizer,
    lang: 'en-US',
    track: first,
    muted,
    now: () => Date.now(),
    setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
    clearTimer: (id) => { clearTimeout(id) },
  }, { onText, onFatal: (message) => { fatals.push(message) } })
  const recognizer = FakeRecognizer.made[0]
  if (recognizer === undefined) throw new Error('no recognizer was built')
  return { live, recognizer, fatals, onText }
}

describe('startLiveRecognizer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    FakeRecognizer.made = []
    FakeRecognizer.refuseTrack = false
    FakeRecognizer.refuseAll = false
  })
  afterEach(() => { vi.useRealTimers() })

  it('runs continuously with interim results on the session’s own track', () => {
    const { live, recognizer, onText } = start()
    expect(recognizer).toMatchObject({ continuous: true, interimResults: true, lang: 'en-US', starts: [track] })
    recognizer.hear(interim('hello'))
    expect(onText).toHaveBeenCalledTimes(1)
    expect(live.text()).toBe('hello')
  })

  it('starts without the track when the browser refuses one, and never offers it again', () => {
    FakeRecognizer.refuseTrack = true
    const { recognizer } = start()
    vi.advanceTimersByTime(5_000)
    recognizer.end()
    expect(recognizer.starts).toEqual([undefined, undefined])
  })

  it('restarts at once when Chrome ends a run, keeping the open utterance', () => {
    const { live, recognizer } = start()
    recognizer.hear(interim('first half'))
    vi.advanceTimersByTime(5_000)
    recognizer.end()
    expect(recognizer.starts).toHaveLength(2)
    recognizer.hear(interim('second half'))
    expect(live.text()).toBe('first half second half')
  })

  it('tells since when it listens, and whether Chrome is done with the words', () => {
    const { live, recognizer } = start()
    const begun = Date.now()
    recognizer.hear(interim('check'))
    expect([live.listeningSince(), live.settled()]).toEqual([begun, false])
    vi.advanceTimersByTime(5_000)
    recognizer.hear(final('check'))
    recognizer.end()
    expect([live.listeningSince(), live.settled(), live.text()]).toEqual([begun + 5_000, true, 'check'])
    // The next one is only tried again in a while.
    recognizer.fail('network')
    recognizer.end()
    expect(live.listeningSince()).toBeNull()
    vi.advanceTimersByTime(250)
    expect(live.listeningSince()).toBe(begun + 5_250)
    live.discard()
    expect(live.listeningSince()).toBeNull()
  })

  it('backs off when runs keep ending at once, then gives up', () => {
    const { recognizer, fatals } = start()
    recognizer.end()
    expect(recognizer.starts).toHaveLength(1)
    vi.advanceTimersByTime(250)
    expect(recognizer.starts).toHaveLength(2)
    for (let index = 0; index < 6; index += 1) {
      recognizer.end()
      vi.runOnlyPendingTimers()
    }
    expect(fatals).toEqual(['Speech recognition keeps stopping'])
  })

  it('gives up on a speech service that never answers, however long each run takes to say so', () => {
    const { recognizer, fatals } = start()
    for (let index = 0; index < 7; index += 1) {
      vi.advanceTimersByTime(5_000)
      recognizer.fail('network')
      recognizer.end()
    }
    expect(fatals).toEqual(['Speech recognition keeps stopping (network)'])
  })

  it('blames the track for a refusal before anything was heard, and the microphone after that', () => {
    const { recognizer, fatals } = start()
    recognizer.fail('not-allowed')
    recognizer.end()
    vi.advanceTimersByTime(250)
    expect(recognizer.starts).toEqual([track, undefined])
    expect(fatals).toEqual([])
    recognizer.fail('not-allowed')
    expect(fatals).toEqual(['Microphone access denied'])
    expect(recognizer.aborts).toBe(1)
  })

  it('reports a recognizer that will not start at all', () => {
    FakeRecognizer.refuseAll = true
    const fatals: string[] = []
    startLiveRecognizer({
      Recognizer: FakeRecognizer,
      lang: 'en-US', track, muted: false, now: () => 0, setTimer: () => 0, clearTimer: () => undefined,
    }, { onText: () => undefined, onFatal: (message) => { fatals.push(message) } })
    expect(fatals).toEqual(['Speech recognition would not start: blocked'])
  })

  it('stays stopped', () => {
    const { live, recognizer } = start()
    const { onend } = recognizer
    live.stop()
    onend?.()
    vi.advanceTimersByTime(10_000)
    expect(recognizer.starts).toHaveLength(1)
    expect(recognizer.onresult).toBeNull()
  })

  it('begins muted on the session’s silent track, and on no other', () => {
    expect(start(true).recognizer.starts).toEqual([track])
    FakeRecognizer.made = []
    FakeRecognizer.refuseTrack = true
    const { live, recognizer, fatals } = start(true)
    expect(recognizer.starts).toEqual([])
    vi.advanceTimersByTime(10_000)
    expect([recognizer.starts, fatals]).toEqual([[], []])
    live.setMuted(false)
    expect(recognizer.starts).toEqual([undefined])
  })

  it('stops a recognizer that opened its own microphone while muted', () => {
    FakeRecognizer.refuseTrack = true
    const { live, recognizer } = start()
    live.setMuted(true)
    expect(recognizer.stops).toBe(1)
    vi.advanceTimersByTime(5_000)
    recognizer.end()
    expect(recognizer.starts).toHaveLength(1)
    live.setMuted(false)
    expect(recognizer.starts).toHaveLength(2)
  })

  describe('discarding what was said', () => {
    const other = { id: 'headset' } as unknown as MediaStreamTrack

    /** How Chrome answers an abort. */
    const aborted = (recognizer: FakeRecognizer): void => {
      recognizer.fail('aborted')
      recognizer.end()
    }

    it('aborts the run, ignores what it still delivers, and starts a fresh one on the same track', () => {
      const { live, recognizer, onText } = start()
      recognizer.hear(interim('what is'))
      onText.mockClear()
      live.discard()
      expect([recognizer.stops, recognizer.aborts, live.text()]).toEqual([0, 1, ''])
      recognizer.hear(final('what is the weather'))
      expect(live.text()).toBe('')
      expect(onText).not.toHaveBeenCalled()
      expect(recognizer.starts).toEqual([track])
      aborted(recognizer)
      expect(recognizer.starts).toEqual([track, track])
      expect(live.text()).toBe('')
      recognizer.hear(interim('open the door'))
      expect(live.text()).toBe('open the door')
      expect(onText).toHaveBeenCalledTimes(1)
    })

    it('is never a failed run, however often it happens', () => {
      const { live, recognizer, fatals } = start()
      for (let index = 0; index < 10; index += 1) {
        live.discard()
        aborted(recognizer)
      }
      expect(recognizer.starts).toHaveLength(11)
      vi.advanceTimersByTime(60_000)
      expect(recognizer.starts).toHaveLength(11)
      expect(fatals).toEqual([])
    })

    it('leaves the count of failed runs as it was', () => {
      const { live, recognizer, fatals } = start()
      for (let index = 0; index < 7; index += 1) {
        vi.advanceTimersByTime(5_000)
        live.discard()
        aborted(recognizer)
        recognizer.fail('network')
        recognizer.end()
        vi.runOnlyPendingTimers()
      }
      expect(fatals).toEqual(['Speech recognition keeps stopping (network)'])
    })

    it('goes on while the session’s own track is muted', () => {
      const { live, recognizer } = start()
      live.setMuted(true)
      live.discard()
      aborted(recognizer)
      expect(recognizer.starts).toEqual([track, track])
    })

    it('does not open a microphone of its own while muted, whichever ends the run', () => {
      FakeRecognizer.refuseTrack = true
      const { live, recognizer } = start()
      live.setMuted(true)
      live.discard()
      recognizer.hear(final('old words'))
      aborted(recognizer)
      vi.advanceTimersByTime(10_000)
      expect(recognizer.starts).toEqual([undefined])
      live.setMuted(false)
      expect(recognizer.starts).toEqual([undefined, undefined])
      expect(live.text()).toBe('')
      recognizer.hear(interim('new words'))
      expect(live.text()).toBe('new words')
    })

    it('starts without the track again when the browser had refused it', () => {
      FakeRecognizer.refuseTrack = true
      const { live, recognizer } = start()
      live.discard()
      aborted(recognizer)
      expect(recognizer.starts).toEqual([undefined, undefined])
    })

    it('starts nothing while there is no microphone', () => {
      const { live, recognizer } = start()
      live.setTrack(null)
      live.discard()
      recognizer.hear(final('old words'))
      aborted(recognizer)
      vi.advanceTimersByTime(60_000)
      expect(recognizer.starts).toEqual([track])
      live.setTrack(other)
      expect(recognizer.starts).toEqual([track, other])
      recognizer.hear(interim('new words'))
      expect(live.text()).toBe('new words')
    })

    it('starts once, on the new microphone, in the middle of a change to it', () => {
      const { live, recognizer } = start()
      recognizer.hear(interim('old'))
      live.setTrack(other)
      live.discard()
      recognizer.hear(final('old words'))
      recognizer.end()
      vi.advanceTimersByTime(10_000)
      expect(recognizer.starts).toEqual([track, other])
      expect(live.text()).toBe('')
    })

    it('starts once, on the new microphone, when that is chosen before the run has ended', () => {
      const { live, recognizer } = start()
      live.discard()
      live.setTrack(other)
      expect(recognizer.stops).toBe(0)
      aborted(recognizer)
      vi.advanceTimersByTime(10_000)
      expect(recognizer.starts).toEqual([track, other])
    })

    it('waits for the retry when no run is on', () => {
      const { live, recognizer } = start()
      recognizer.hear(interim('old words'))
      recognizer.end()
      expect(live.text()).toBe('old words')
      live.discard()
      expect([recognizer.aborts, live.text()]).toEqual([0, ''])
      expect(recognizer.starts).toHaveLength(1)
      vi.advanceTimersByTime(250)
      expect(recognizer.starts).toHaveLength(2)
      recognizer.hear(interim('new words'))
      expect(live.text()).toBe('new words')
    })

    it('does nothing once stopped', () => {
      const { live, recognizer } = start()
      live.stop()
      live.discard()
      vi.advanceTimersByTime(10_000)
      expect([recognizer.aborts, recognizer.starts.length]).toEqual([1, 1])
    })
  })

  describe('another microphone', () => {
    const other = { id: 'headset' } as unknown as MediaStreamTrack

    it('ends the run and listens to the new track at once, keeping what was heard', () => {
      const { live, recognizer } = start()
      recognizer.hear(interim('first half'))
      live.setTrack(other)
      expect([recognizer.stops, recognizer.aborts]).toEqual([1, 0])
      recognizer.hear(final('first half of'))
      recognizer.end()
      expect(recognizer.starts).toEqual([track, other])
      recognizer.hear(interim('the rest'))
      expect(live.text()).toBe('first half of the rest')
    })

    it('is never a failed run, however often it changes', () => {
      const { live, recognizer, fatals } = start()
      for (let index = 0; index < 10; index += 1) {
        live.setTrack(index % 2 === 0 ? other : track)
        // The device behind the old track is already gone.
        recognizer.fail('audio-capture')
        recognizer.end()
      }
      expect(recognizer.starts).toHaveLength(11)
      expect(fatals).toEqual([])
    })

    it('takes the last of several changes made before the run has ended', () => {
      const { live, recognizer } = start()
      live.setTrack(other)
      const last = { id: 'desk' } as unknown as MediaStreamTrack
      live.setTrack(last)
      expect(recognizer.stops).toBe(1)
      recognizer.end()
      expect(recognizer.starts).toEqual([track, last])
    })

    it('waits for a run that is about to be retried', () => {
      const { live, recognizer } = start()
      recognizer.end()
      live.setTrack(other)
      expect(recognizer.stops).toBe(0)
      vi.advanceTimersByTime(250)
      expect(recognizer.starts).toEqual([track, other])
    })

    it('waits without a microphone, and listens again on the one that comes back', () => {
      const { live, recognizer, fatals } = start()
      recognizer.hear(interim('before'))
      live.setTrack(null)
      expect(recognizer.stops).toBe(1)
      recognizer.fail('audio-capture')
      recognizer.end()
      vi.advanceTimersByTime(60_000)
      expect(recognizer.starts).toEqual([track])
      live.setTrack(other)
      expect(recognizer.starts).toEqual([track, other])
      expect(live.text()).toBe('before')
      expect(fatals).toEqual([])
    })

    it('starts nothing when there is no microphone to begin with, until there is one', () => {
      const { live, recognizer, fatals } = start(false, null)
      vi.advanceTimersByTime(60_000)
      expect(recognizer.starts).toEqual([])
      expect(live.listeningSince()).toBeNull()
      live.setTrack(other)
      expect(recognizer.starts).toEqual([other])
      expect(fatals).toEqual([])
    })

    it('starts once when the microphone is back before the last run has ended', () => {
      const { live, recognizer } = start()
      live.setTrack(null)
      live.setTrack(other)
      expect(recognizer.starts).toEqual([track])
      recognizer.end()
      vi.advanceTimersByTime(10_000)
      expect(recognizer.starts).toEqual([track, other])
    })

    it('survives being told of the loss before the session is', () => {
      const { live, recognizer, fatals } = start()
      recognizer.hear(interim('before'))
      vi.advanceTimersByTime(5_000)
      recognizer.fail('audio-capture')
      recognizer.end()
      expect(recognizer.starts).toEqual([track])
      live.setTrack(null)
      vi.advanceTimersByTime(10_000)
      expect(recognizer.starts).toEqual([track])
      live.setTrack(other)
      expect(recognizer.starts).toEqual([track, other])
      expect(fatals).toEqual([])
    })

    it('leaves alone a recognizer that opened its own', () => {
      FakeRecognizer.refuseTrack = true
      const { live, recognizer } = start()
      live.setTrack(other)
      expect(recognizer.stops).toBe(0)
      expect(recognizer.starts).toEqual([undefined])
    })
  })
})
