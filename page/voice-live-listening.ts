/**
 * The little words people say while somebody else is speaking, to show that they are listening: "mm-hm", "okay", "I see".
 * Over a reply they are no interruption, so `voice-live-session.ts` lets the reply go on.
 *
 * The list has what cannot mean "stop", "wait" or "I want to say something", and nothing else belongs on it: no, stop, wait, hold on,
 * hang on, what, but, yes and sure are left out on purpose, the last because it takes up an offer. The words are matched in the
 * forms that the browser's recognizer and Whisper write them in, such as "Mm-hmm.", "uh huh" and "O.K.".
 *
 * The avatar murmurs "mm-hm" itself while the user is telling something (`voice-live-murmur.ts`). Should a recognizer have written
 * that down among their words, {@link withoutMurmurs} takes it out.
 *
 * After something that {@link wantsAnswer} the same words are an answer.
 *
 * Pure text, so it is tested without a page.
 */

/** One thing a listener says, as a pattern over lower-case words with one space between them. */
const ONE = [
  // mm, mhm, mm-hmm, hm, m-hm
  String.raw`(?:m+(?:h+m*)?|h+m+)(?: h+m+)?`,
  String.raw`u+h+ ?h+u+h+`,
  'a+h+a*', 'o+h+',
  'o ?k', 'okay', 'okey', 'yeah', 'yea', 'right',
  'i see', 'got it', 'gotcha',
  'nice', 'cool', 'great', 'wow', 'whoa',
  // ha, haha, ha ha ha, hehe; "he" and "hi" alone are words
  String.raw`(?:ha)+h?(?: (?:ha)+h?)*`, 'heh', String.raw`(?:he ?){2,}h?`,
  // How Whisper may write that somebody laughs.
  'laugh(?:s|ing|ter)', 'chuckl(?:es|ing)',
].join('|')

const LISTENING = new RegExp(`^(?:${ONE})(?: (?:${ONE}))?$`)
/** The first half of one of them, as a recognizer shows it while it is still at it. */
const BEGUN = new RegExp(`^(?:(?:${ONE}) )?(?:i|got|u+h+|o)$`)

/** Lower-case words with one space between them; '' for a question, which wants an answer whatever its words are. */
function wordsOf(text: string): string {
  return text.includes('?') ? '' : text.toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/**
 * Whether somebody who said this was only listening.
 * @param text - all they said, as a recognizer wrote it.
 * @returns true for one or two of the listed words; false for anything else, and for nothing.
 */
export function isListening(text: string): boolean {
  return LISTENING.test(wordsOf(text))
}

/** A question, whatever closes after its mark. */
const QUESTION = /\?["”’)]*\s*$/
/** How somebody offers something, or leaves it to the other, without asking. */
const OFFER = new RegExp(
  String.raw`\b(?:if you(?: would|['’]d)? (?:like|want)|i (?:can|could)(?!['’]t)|want me to|(?:shall|should) i|let me know|say the word)\b`, 'i',
)

/**
 * Whether the voice has said something that wants an answer, so that "okay" after it is one.
 * @param text - the sentence, or the piece of it that was spoken.
 * @returns true for a question and for an offer; true when in doubt, because an answer that is taken for listening is lost.
 */
export function wantsAnswer(text: string): boolean {
  return QUESTION.test(text) || OFFER.test(text)
}

/** What the avatar's murmur may be written as: mm-hm, mhm, hmm, mmm, uh-huh. Not "mm", which is a measure. */
const MURMUR = String.raw`(?:m+[- ]?h+m*(?:[- ]h+m+)?|h+m{2,}|m{3,}|u+h+[- ]?h+u+h+)`
const MURMURED = new RegExp(String.raw`(?<![\p{L}\p{N}'’-])${MURMUR}(?![\p{L}\p{N}'’-])[.,!…]*\s*`, 'giu')

/**
 * What somebody said without the murmur of the one who listened.
 * @param text - what was recognized while both could be heard.
 * @returns the rest; '' when there is none.
 */
export function withoutMurmurs(text: string): string {
  return text.replace(MURMURED, '').trim()
}

/**
 * Whether that may still come of it.
 * @param text - what was recognized so far.
 * @returns true for nothing yet, for a listening word, and for the first half of one.
 */
export function mayBeListening(text: string): boolean {
  return text.trim() === '' || isListening(text) || BEGUN.test(wordsOf(text))
}
