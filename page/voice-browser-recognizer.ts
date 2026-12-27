/** The speech recognizer that Chrome and Edge bring themselves, which listens where Whisper is not used. */

/**
 * The slice of `SpeechRecognition` this module drives. lib.dom declares the
 * event types but neither the instance interface nor its constructor, which
 * only ever reaches the page as a `window` property.
 */
export interface SpeechRecognizer {
  lang: string
  continuous: boolean
  interimResults: boolean
  /** Chrome recognizes the track it is handed; a browser without the parameter ignores it. */
  start: (track?: MediaStreamTrack) => void
  /** Ends the listen and flushes what was heard through `onresult` before `onend`. */
  stop: () => void
  abort: () => void
  onresult: ((event: SpeechRecognitionEvent) => void) | null
  onend: (() => void) | null
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null
}

export type SpeechRecognizerConstructor = new () => SpeechRecognizer

/**
 * The page's speech-recognition constructor under either of its two names.
 * @returns the constructor, or undefined in a browser without the API.
 */
export function browserRecognizerConstructor(): SpeechRecognizerConstructor | undefined {
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognizerConstructor
    webkitSpeechRecognition?: SpeechRecognizerConstructor
  }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition
}
