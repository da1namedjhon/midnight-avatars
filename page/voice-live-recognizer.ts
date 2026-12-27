/**
 * The browser's speech recognizer kept running for a whole live session, and
 * the bookkeeping that turns its one growing result list into separate
 * utterances.
 *
 * Chrome's recognizer runs continuously here and is never stopped between
 * utterances, so nothing said is lost to a restart; when Chrome ends a run by
 * itself it is started again at once, and {@link LiveTranscript.listeningSince} tells
 * the session what was said in between and is in no text. The one exception is an utterance whose
 * words did not arrive in time: {@link LiveRecognizer.discard} ends the run they
 * were said into, because they would otherwise arrive during a later utterance
 * and be taken for that one's. It listens to the session's own
 * echo-cancelled track through `start(track)` where the browser takes one. A
 * browser without that parameter ignores it and opens its own microphone, and
 * one that refuses the track is started again without it. When the session takes
 * another microphone ({@link LiveRecognizer.setTrack}) the run is ended and the
 * next one listens to the new track.
 *
 * {@link createTranscriptTracker} is the other half. The result list is
 * cumulative and revised in place, and a segment's final text routinely arrives
 * after the utterance it belongs to was sent. {@link LiveTranscript.consume}
 * marks what has been heard as spent, and a later revision of a spent segment
 * never shows up in the next utterance's text. A revision may have more or fewer
 * words than what it replaces ("twenty five" becomes "25"), so what is new in it is
 * found by its words and not by their number ({@link wordsRepeated}). Words added to a
 * spent segment do show up: Chrome does not report when a word was said, so the late
 * rest of the utterance before cannot be told from the first words of the next.
 *
 * The recognizer, the track and the clock all arrive as arguments, so the
 * module loads without a page.
 */

import type { SpeechRecognizer, SpeechRecognizerConstructor } from './voice-browser-recognizer.ts'
import { isFigure } from './voice-text.ts'

/** One entry of the recognizer's result list. */
export interface TranscriptSegment {
  readonly text: string
  /** Whether the recognizer is done with this entry; a later one can no longer change it. */
  readonly final: boolean
}

/** The text of the utterance now open, as the session reads it. */
export interface LiveTranscript {
  /**
   * Everything heard since the last {@link consume}, final and interim alike.
   * @returns the words, joined by single spaces; '' when there are none.
   */
  text(): string
  /**
   * Whether the recognizer is done with all of that text, so that no word of it is still to
   * change. What was said after it may still be on its way.
   */
  settled(): boolean
  /** When the run that is on was started, or null while none listens. What is said between two of them is in no text. */
  listeningSince(): number | null
  /** Spend everything heard so far, together with any later revision of it. */
  consume(): void
  /** Forget everything said so far, including what has not been recognized yet, and start over with an empty list. */
  discard(): void
}

/** All of it but the runs, which only the recognizer knows of. */
export interface TranscriptTracker extends Omit<LiveTranscript, 'listeningSince'> {
  /**
   * Take the recognizer's whole result list, which each event repeats.
   * @param segments - the entries in order.
   */
  update(segments: readonly TranscriptSegment[]): void
  /** The recognizer is starting over with an empty list; unspent text is kept. */
  restart(): void
}

/**
 * Split a transcript into words.
 * @param text - the transcript.
 * @returns its words, in order.
 */
function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter(word => word !== '')
}

/**
 * What a word of a figure put in or left out counts, where another word counts 1, because
 * "eight thousand eighty" becomes "8080". One that is only written differently counts less yet.
 */
const FIGURE_COST = 0.25
const FIGURE_REWRITTEN = 0.1

/** What a word put in or left out counts. */
function costOf(word: string): number {
  return isFigure(word) ? FIGURE_COST : 1
}

/**
 * How different two words are, by the letters that would have to change.
 * @param one - a word, lowercased and without punctuation.
 * @param other - another, likewise.
 * @returns from 0 for the same word to 1 for two that have nothing in common.
 */
function apart(one: string, other: string): number {
  if (one === other) return 0
  if (isFigure(one) && isFigure(other)) return FIGURE_REWRITTEN
  let above = Array.from({ length: other.length + 1 }, (_, at) => at)
  for (let row = 1; row <= one.length; row += 1) {
    const line = [row]
    for (let at = 1; at <= other.length; at += 1) {
      const changed = (above[at - 1] ?? 0) + (one[row - 1] === other[at - 1] ? 0 : 1)
      line.push(Math.min(changed, (above[at] ?? 0) + 1, (line[at - 1] ?? 0) + 1))
    }
    above = line
  }
  return (above[other.length] ?? 0) / Math.max(one.length, other.length)
}

/** What a letter more or less than there was counts against a revision, see {@link costOf}. */
const LETTER_COST = 0.15

/** How long some words are, in letters. A figure is left out, because "eighty" may have become "80". */
function lettersOf(words: readonly string[]): number {
  return words.reduce((sum, word) => sum + (isFigure(word) ? 0 : word.length), 0)
}

/**
 * How many words at the beginning of a revised text only repeat, in whatever form, what was there
 * before. When they are not simply the same, it is the beginning that is about as long as the old
 * text and takes the fewest changes to make out of it: a word left out, put in or written
 * differently, or two of them written as one.
 * @param before - the words before.
 * @param revised - the words now.
 * @param most - how many of these can be about the old ones when they are not simply the same.
 * @returns the number.
 */
export function wordsRepeated(before: readonly string[], revised: readonly string[], most: number): number {
  const plain = (words: readonly string[]): string[] => words.map(word => word.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, ''))
  const old = plain(before)
  // More than twice as many never fit better, and the text behind them can be long.
  const now = plain(revised.slice(0, 2 * before.length + 1))
  let same = 0
  while (same < old.length && same < now.length && old[same] === now[same]) same += 1
  if (same === old.length || same === now.length) return same
  const from = old.slice(same)
  const to = now.slice(same, Math.max(same, most))
  /** What it takes to make the first `at` words of `to` out of the first `row` words of `from`. */
  const rows: number[][] = [to.reduce((line, word) => [...line, (line.at(-1) ?? 0) + costOf(word)], [0])]
  const cost = (row: number, at: number): number => rows[row]?.[at] ?? Infinity
  from.forEach((word, above) => {
    const line = [cost(above, 0) + costOf(word)]
    rows.push(line)
    to.forEach((other, left) => {
      line.push(Math.min(
        cost(above, left + 1) + costOf(word),
        cost(above + 1, left) + costOf(other),
        cost(above, left) + apart(word, other),
        cost(above - 1, left) + apart((from[above - 1] ?? '') + word, other),
        cost(above, left - 1) + apart(word, (to[left - 1] ?? '') + other),
      ))
    })
  })
  const length = lettersOf(from)
  const fits = (rows[from.length] ?? []).map((changes, at) => changes + LETTER_COST * Math.abs(lettersOf(to.slice(0, at)) - length))
  return same + fits.indexOf(Math.min(...fits))
}

/**
 * Build the tracker for one recognizer.
 * @returns a tracker with nothing heard yet.
 */
export function createTranscriptTracker(): TranscriptTracker {
  let segments: readonly TranscriptSegment[] = []
  /** Unspent words from recognizer runs that have ended. */
  let carried: string[] = []
  /** Entries before this one are spent whole. */
  let spentSegments = 0
  /** The words of the text from that entry on that are spent as well, as they were then, and how many entries they were in. */
  let spentWords: string[] = []
  let spentIn = 0

  /** Go on with an empty list, in front of which these words are still unspent. */
  const startOver = (kept: string[]): void => {
    carried = kept
    segments = []
    spentSegments = 0
    spentWords = []
    spentIn = 0
  }

  const live = (): readonly TranscriptSegment[] => segments.slice(spentSegments)
  const liveWords = (): string[] => live().flatMap(segment => wordsOf(segment.text))
  const unspent = (): string[] => {
    const words = liveWords()
    const [first] = live()
    // Once the one entry being counted into is final, a revision that made it
    // shorter must not eat into the entry after it.
    const most = first?.final === true && spentIn === 1 ? wordsOf(first.text).length : words.length
    return [...carried, ...words.slice(wordsRepeated(spentWords, words, most))]
  }

  return {
    text: () => unspent().join(' '),
    settled: () => live().every(segment => segment.final),
    consume(): void {
      carried = []
      const open = segments.findIndex((segment, index) => index >= spentSegments && !segment.final)
      spentSegments = open === -1 ? segments.length : open
      spentWords = liveWords()
      spentIn = live().length
    },
    update(next: readonly TranscriptSegment[]): void {
      segments = next
    },
    restart(): void { startOver(unspent()) },
    discard(): void { startOver([]) },
  }
}

/** A run that ended sooner than this did not really run. */
const QUICK_END_MS = 1_000
const RETRY_BASE_MS = 250
const RETRY_MAX_MS = 2_000
/** Runs in a row that may come to nothing before the session is told recognition is not working. */
const MAX_FAILED_RUNS = 6

const DENIED = 'Microphone access denied'
/** The codes that say this browser or this microphone will never recognize anything. */
const FATAL_CODES: Readonly<Record<string, string>> = {
  'not-allowed': DENIED,
  'service-not-allowed': DENIED,
  'audio-capture': 'No microphone was found',
  'language-not-supported': 'Speech recognition does not support this browser’s language',
}

export interface LiveRecognizerDeps {
  /** The page's recognizer constructor; the caller has already checked there is one. */
  Recognizer: SpeechRecognizerConstructor
  /** The page's language, e.g. `en-US`. */
  lang: string
  /** The session's own microphone track, to begin with, or null while it has no microphone; see {@link LiveRecognizer.setTrack}. */
  track: MediaStreamTrack | null
  /** Whether to begin muted; see {@link LiveRecognizer.setMuted}. */
  muted: boolean
  now(): number
  setTimer(handler: () => void, delayMs: number): number
  clearTimer(id: number): void
}

export interface LiveRecognizerEvents {
  /** The transcript moved; read it with {@link LiveTranscript.text}. */
  onText(): void
  /** Recognition cannot go on. */
  onFatal(message: string): void
}

export interface LiveRecognizer extends LiveTranscript {
  /**
   * Stop or resume hearing the user. The session's track is silenced by the
   * microphone itself; this is what covers a recognizer that opened its own.
   * @param on - true to stop hearing.
   */
  setMuted(on: boolean): void
  /**
   * Listen to another microphone. What was heard on the one before is kept. A
   * recognizer that opened its own microphone goes on with that.
   * @param track - the session's new track, or null while it has no microphone, which stops recognition until it has one.
   */
  setTrack(track: MediaStreamTrack | null): void
  /** End recognition for good. */
  stop(): void
}

/**
 * Start recognizing and keep recognizing until {@link LiveRecognizer.stop}.
 * @param deps - the recognizer, the track, the language and the clock.
 * @param events - the session's sinks.
 * @returns the running recognizer.
 */
export function startLiveRecognizer(deps: LiveRecognizerDeps, events: LiveRecognizerEvents): LiveRecognizer {
  const tracker = createTranscriptTracker()
  const recognizer: SpeechRecognizer = new deps.Recognizer()
  let track = deps.track
  let stopped = false
  let { muted } = deps
  let running = false
  /** The run is being ended to listen to another track; how it ends says nothing about recognition. */
  let retracking = false
  /** The run is being aborted for {@link LiveRecognizer.discard}; what it still delivers is ignored, and so is how it ends. */
  let discarding = false
  /** The session has no microphone; nothing runs until it has. */
  let waiting = track === null
  /** Cleared once the browser has refused the track; it then opens its own microphone. */
  let shareTrack = true
  /** Whether any run has produced a result, after which a refusal is not about the track. */
  let heardAny = false
  let startedAt = 0
  let failedRuns = 0
  let lastError = ''
  let retry: number | null = null

  const release = (): void => {
    recognizer.onresult = null
    recognizer.onend = null
    recognizer.onerror = null
    if (retry !== null) deps.clearTimer(retry)
    retry = null
  }

  const fatal = (message: string): void => {
    if (stopped) return
    stopped = true
    release()
    recognizer.abort()
    events.onFatal(message)
  }

  const startRun = (): void => {
    if (shareTrack && track !== null) {
      try {
        recognizer.start(track)
        return
      } catch {
        // The browser validated the argument and refused it.
        shareTrack = false
      }
      // A microphone of its own would hear what the session's muted one does not.
      if (muted) {
        running = false
        return
      }
    }
    recognizer.start()
  }

  const open = (): void => {
    retry = null
    retracking = false
    discarding = false
    startedAt = deps.now()
    running = true
    lastError = ''
    try {
      startRun()
    } catch (error) {
      fatal('Speech recognition would not start: ' + (error instanceof Error ? error.message : 'unknown error'))
    }
  }

  recognizer.lang = deps.lang
  recognizer.continuous = true
  recognizer.interimResults = true
  recognizer.onresult = (event): void => {
    heardAny = true
    failedRuns = 0
    if (discarding) return
    const segments: TranscriptSegment[] = []
    for (let index = 0; index < event.results.length; index += 1) {
      const result = event.results.item(index)
      segments.push({ text: result.item(0).transcript, final: result.isFinal })
    }
    tracker.update(segments)
    events.onText()
  }
  recognizer.onerror = (event): void => {
    if (retracking || discarding || waiting) return
    const message = FATAL_CODES[event.error]
    if (message === undefined) {
      // `no-speech` and `aborted` are ordinary; `network` is retried by `onend`.
      lastError = event.error
      return
    }
    if (shareTrack && !heardAny) {
      // Refused before it ever worked: the track is the likelier reason than
      // the microphone, which this session has already opened itself.
      shareTrack = false
      return
    }
    if (event.error === 'audio-capture' && heardAny) {
      // The microphone worked until now, so it is being unplugged. The session
      // hears that from the track, possibly later; `onend` retries until then.
      lastError = event.error
      return
    }
    fatal(message)
  }
  recognizer.onend = (): void => {
    running = false
    if (stopped) return
    tracker.restart()
    if (waiting) {
      retracking = false
      return
    }
    if (muted && !shareTrack) return
    if (retracking || discarding) {
      open()
      return
    }
    // A run Chrome's speech service never answered takes its time to say so.
    if (deps.now() - startedAt >= QUICK_END_MS && lastError !== 'network' && lastError !== 'audio-capture') {
      failedRuns = 0
      open()
      return
    }
    failedRuns += 1
    if (failedRuns > MAX_FAILED_RUNS) {
      fatal('Speech recognition keeps stopping' + (lastError === '' ? '' : ` (${lastError})`))
      return
    }
    retry = deps.setTimer(open, Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failedRuns - 1)))
  }
  if (!waiting) open()

  return {
    text: () => tracker.text(),
    settled: () => tracker.settled(),
    listeningSince: () => running && !retracking && !discarding && !waiting ? startedAt : null,
    consume(): void { tracker.consume() },
    discard(): void {
      tracker.discard()
      // Without a run nothing is on its way, and whatever starts the next one still does.
      if (stopped || !running || discarding) return
      discarding = true
      // abort, not stop: a stopped run still delivers what it was working on.
      recognizer.abort()
    },
    setMuted(on: boolean): void {
      muted = on
      if (stopped || shareTrack) return
      if (on) {
        // stop, not abort: what was said before the press still flushes.
        if (running) recognizer.stop()
        return
      }
      if (!running && retry === null) open()
    },
    setTrack(next: MediaStreamTrack | null): void {
      if (stopped) return
      if (next === null) {
        waiting = true
        if (retry !== null) deps.clearTimer(retry)
        retry = null
        if (running && !retracking && !discarding) recognizer.stop()
        return
      }
      track = next
      // Whether the browser takes this one is an open question again.
      heardAny = false
      if (waiting) {
        waiting = false
        // Losing the microphone can look like the browser refusing the track.
        shareTrack = true
        failedRuns = 0
        // The last run may not have ended yet; the next one starts when it has.
        if (running) retracking = true
        else open()
        return
      }
      // A run that is already ending is followed by one on this track.
      if (!shareTrack || !running || retracking || discarding) return
      retracking = true
      // stop, not abort: what was said into the microphone before still flushes.
      recognizer.stop()
    },
    stop(): void {
      if (stopped) return
      stopped = true
      release()
      recognizer.abort()
    },
  }
}
