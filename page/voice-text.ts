/**
 * Pure text helpers for the voice: markdown reduced to what can be said, a reply cut into
 * pieces that can be spoken, and the pause that a transcript earns which does not look
 * finished. No React and no DOM import, so that a test needs no browser.
 */

/** Reasoning the model left in a text block, opener and closer both present. */
const THINK_BLOCK = /<think>[\s\S]*?<\/think>/gi
/** An opener whose closer never arrived: reasoning runs to the end of the text. */
const THINK_OPEN_TAIL = /<think>[\s\S]*$/i
/** A closer with no opener, the shape a partly consumed reasoning stream leaves: everything up to it goes. */
const THINK_STRAY_CLOSE = /^[\s\S]*<\/think>/i
/** Fenced code is dropped whole: read aloud, its syntax is noise. */
const FENCED_CODE = /```[\s\S]*?```/g
const MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/g
const INLINE_CODE_TICK = /`/g
/**
 * A web address written with its scheme. Read aloud an address is spelt out
 * character by character — "h t t p colon slash slash one two seven dot zero" —
 * so the whole run is replaced by the one word {@link SPOKEN_URL}. The closing
 * character class stops the match before the sentence's own punctuation, so
 * `…served at https://a.b/c.` keeps its period.
 */
const URL_SCHEME = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]*[a-z0-9_\/%=&#+-]/gi
/** The schemeless form a model still writes as an address: a `www.` host. */
const URL_WWW = /\bwww\.[^\s<>"'`]*[a-z0-9_\/%=&#+-]/gi
/**
 * A host with a path and no scheme — `api.example.com/v3/coins`,
 * `localhost:4000/status`. The path or the port is what makes it an
 * address: a bare dotted word is a filename (`voice-speak.ts`) and stays spoken.
 */
const URL_HOST_PATH = /\b(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d{2,5})?(?=\/)[^\s<>"'`]*[a-z0-9_\/%=&#+-]/gi
/** A host and port with nothing after it: `127.0.0.1:1234`, `localhost:4000`. */
const URL_HOST_PORT = /\b(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):\d{2,5}\b/gi
/**
 * What a dropped address is read as, so the sentence around it still parses.
 * It carries no padding: the address already sits between the words and the
 * sentence punctuation that follow it.
 */
const SPOKEN_URL = 'link'
/** A thematic break on a line of its own: a rule, not words. */
const THEMATIC_BREAK = /^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm
/** A table's alignment row: pipes, dashes, and colons only. */
const TABLE_SEPARATOR = /^[ \t:-]*\|[ \t:|-]*$/gm
/** Cell walls are pauses, not sound. */
const TABLE_PIPE = /\|/g
/** Heading, blockquote, and list markers, one per line while newlines survive. */
const LINE_MARKER = /^[ \t]*(?:#{1,6}[ \t]*|>[ \t]*|[-*][ \t]+)/gm
/** Ordered-list markers, `1.` or `1)`, at the start of a line. */
const ORDERED_MARKER = /^[ \t]*\d+[.)][ \t]+/gm
const STRONG_STAR = /\*\*([^*]+)\*\*/g
const EMPHASIS_STAR = /\*([^*]+)\*/g
const STRONG_UNDERSCORE = /__([^_]+)__/g
const EMPHASIS_UNDERSCORE = /_([^_]+)_/g
/** An en/em dash: a spoken pause, but some voices spell the character out ("tilda"). */
const DASH_PAUSE = /[–—]/g
/** Curly quotes, flattened to ASCII so contractions survive the whitelist and no voice names the glyph. */
const CURLY_SINGLE = /[\u2018\u2019]/g
const CURLY_DOUBLE = /[\u201C\u201D]/g
/** The text arrows a model writes for a pipeline: eSpeak reads every one of them out as "right arrow". */
const ASCII_ARROW = /(?:<-|->|=>|<=>)/g
/** Zero-width joiners, the BOM, emoji variation selectors: inside a word, so dropped without a space. */
const INVISIBLE = /[\p{Cf}\uFE0E\uFE0F]/gu
/**
 * Everything left that a voice has no word for. eSpeak-NG speaks an unknown symbol by name
 * — `~` is "tilde", `→` "right arrow", `✅` "white heavy check mark", `\` "backslash" — so only
 * letters, digits, combining marks, whitespace, sentence punctuation, and the symbols that do
 * read as a word ("percent", "dollars", "euros", "pounds", "and", "plus", "equals", "slash",
 * "at") survive. The hyphen stays for hyphenated words and ranges, the CJK marks for
 * {@link SENTENCE_BREAK}.
 */
const UNSPOKEN_SYMBOL = /[^\p{L}\p{N}\p{M}\s.,;:!?'"()\-%$€£&+=\/@…。！？、，：；]/gu
const WHITESPACE_RUN = /\s+/g
/** A reduction with neither a letter nor a digit left in it says nothing. */
const SPEAKABLE_CHAR = /[\p{L}\p{N}]/u
/** Sentence end, kept on the left side of the split by the lookbehind. */
const SENTENCE_BREAK = /(?<=[.!?。！？])\s+/

/**
 * Reduce markdown to something a speech synthesizer can read: `<think>`
 * reasoning dropped, fenced code dropped, links reduced to their label,
 * web addresses read as the word "link" rather than spelt out,
 * markdown punctuation removed, and every symbol a voice has no word for
 * dropped rather than read out by name.
 * @param text - the text to reduce, markdown and all.
 * @returns one whitespace-collapsed line, empty when nothing speakable is left.
 */
export function speakableString(text: string): string {
  const spoken = text
    .replace(THINK_BLOCK, ' ')
    .replace(THINK_OPEN_TAIL, ' ')
    .replace(THINK_STRAY_CLOSE, ' ')
    .replace(FENCED_CODE, ' ')
    .replace(MARKDOWN_LINK, '$1')
    .replace(INLINE_CODE_TICK, '')
    .replace(URL_SCHEME, SPOKEN_URL)
    .replace(URL_WWW, SPOKEN_URL)
    .replace(URL_HOST_PATH, SPOKEN_URL)
    .replace(URL_HOST_PORT, SPOKEN_URL)
    .replace(THEMATIC_BREAK, ' ')
    .replace(TABLE_SEPARATOR, ' ')
    .replace(TABLE_PIPE, ' ')
    .replace(LINE_MARKER, '')
    .replace(ORDERED_MARKER, '')
    .replace(STRONG_STAR, '$1')
    .replace(EMPHASIS_STAR, '$1')
    .replace(STRONG_UNDERSCORE, '$1')
    .replace(EMPHASIS_UNDERSCORE, '$1')
    .replace(DASH_PAUSE, ' ')
    .replace(CURLY_SINGLE, "'")
    .replace(CURLY_DOUBLE, '"')
    .replace(ASCII_ARROW, ' ')
    .replace(INVISIBLE, '')
    .replace(UNSPOKEN_SYMBOL, ' ')
    .replace(WHITESPACE_RUN, ' ')
    .trim()
  return SPEAKABLE_CHAR.test(spoken) ? spoken : ''
}

/**
 * Greedily pack pieces into space-joined chunks no longer than `max`; a single
 * piece already longer than `max` becomes its own oversized chunk.
 * @param pieces - the ordered pieces to pack.
 * @param max - the chunk length ceiling in characters.
 * @returns the packed chunks in order.
 */
function pack(pieces: readonly string[], max: number): string[] {
  const chunks: string[] = []
  let current = ''
  for (const piece of pieces) {
    if (current === '') {
      current = piece
      continue
    }
    if (current.length + 1 + piece.length <= max) {
      current = `${current} ${piece}`
      continue
    }
    chunks.push(current)
    current = piece
  }
  if (current !== '') chunks.push(current)
  return chunks
}

/**
 * Cut speech text into utterance-sized chunks at sentence boundaries, falling
 * back to word boundaries for a sentence that is longer than the ceiling on its
 * own. Chrome silently stops a single long utterance partway through, which is
 * the whole reason the reply is queued as several.
 * @param text - the speakable text.
 * @param max - the chunk length ceiling in characters.
 * @returns the chunks in reading order; empty for blank text.
 */
export function splitUtterances(text: string, max: number): string[] {
  const sentences: string[] = []
  for (const part of text.split(SENTENCE_BREAK)) {
    const sentence = part.trim()
    if (sentence !== '') sentences.push(sentence)
  }
  const utterances: string[] = []
  for (const chunk of pack(sentences, max)) {
    utterances.push(...(chunk.length <= max ? [chunk] : pack(chunk.split(WHITESPACE_RUN), max)))
  }
  return utterances
}

/** The last whitespace-separated token, the only part of a transcript this rule reads. */
const TAIL_TOKEN = /\S+$/
/** A finished sentence: the speaker is done, so the wait is halved. */
const TERMINAL_TAIL = /[.?!…]$/
/** A clause break: whatever comes next belongs to the same sentence. */
const CLAUSE_TAIL = /[,;:]$/
/** A bare figure, with either decimal separator: more digits usually follow. */
const NUMBER_TAIL = /^\d+([.,]\d+)?$/
/** Everything the word sets do not spell; a token is reduced by this before they are consulted. */
const TAIL_PUNCTUATION = /[^\p{L}\p{N}]/gu

/** Spoken figures, which arrive in pieces: "twenty" "three" "point" "five". */
const NUMBER_WORDS = new Set([
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'hundred', 'thousand', 'million', 'point', 'percent', 'dollars',
])

/**
 * Words nobody stops on: conjunctions, prepositions, determiners, and the fillers of a thinking
 * pause. One that is as likely to end a sentence ("turn it on", "where is it from") is left out.
 */
const HANGING_WORDS = new Set([
  'and', 'or', 'but', 'so', 'because', 'if', 'that', 'which', 'when', 'while', 'whether', 'than',
  'to', 'of', 'for', 'with', 'into', 'the', 'a', 'an', 'my', 'your', 'our', 'their', 'every', 'is', 'are', 'i',
  'um', 'uh', 'er', 'ah', 'hmm', 'like',
])

/**
 * Whether a word is a number, spelt out or in digits, or part of one.
 * @param word - the word, lowercased.
 * @returns false for "percent" and "dollars", which are said after a number.
 */
export function isFigure(word: string): boolean {
  return /\d/.test(word) || (NUMBER_WORDS.has(word) && word !== 'percent' && word !== 'dollars')
}

const TERMINAL_PAUSE_FLOOR_MS = 400
const CLAUSE_PAUSE_FACTOR = 1.5
const HANGING_PAUSE_FACTOR = 1.75
/** However unfinished the tail looks, the loop stops waiting here. */
export const MAX_PAUSE_MS = 3500

/**
 * The unclamped window one tail earns.
 * @param tail - the trimmed transcript's last token, lowercased.
 * @param baseMs - the preset's window.
 * @returns the window in milliseconds.
 */
function tailWindowMs(tail: string, baseMs: number): number {
  if (TERMINAL_TAIL.test(tail)) return Math.max(TERMINAL_PAUSE_FLOOR_MS, Math.round(baseMs / 2))
  if (CLAUSE_TAIL.test(tail)) return Math.round(baseMs * CLAUSE_PAUSE_FACTOR)
  if (NUMBER_TAIL.test(tail) || NUMBER_WORDS.has(tail)) return Math.round(baseMs * CLAUSE_PAUSE_FACTOR)
  if (HANGING_WORDS.has(tail.replace(TAIL_PUNCTUATION, ''))) return Math.round(baseMs * HANGING_PAUSE_FACTOR)
  return baseMs
}

/**
 * How long to keep listening after the last word of an interim transcript. The
 * preset is the window for a tail that could end a prompt; a tail that plainly
 * cannot — a conjunction, a filler, half a number — buys more, and a finished
 * sentence gives some back.
 * @param transcript - everything heard so far this utterance.
 * @param baseMs - the pause preset's window.
 * @returns the window in milliseconds, never above `MAX_PAUSE_MS`.
 */
export function pauseWindowMs(transcript: string, baseMs: number): number {
  const tail = TAIL_TOKEN.exec(transcript.trim())
  if (tail === null) return baseMs
  return Math.min(MAX_PAUSE_MS, tailWindowMs(tail[0].toLowerCase(), baseMs))
}

/**
 * Whether a transcript ends with the mark of a finished sentence. A recognizer that
 * writes none gives no such sign.
 * @param transcript - everything heard so far this utterance.
 * @returns true for a full stop, a question mark, an exclamation mark or an ellipsis at its end.
 */
export function endsSentence(transcript: string): boolean {
  return TERMINAL_TAIL.test(transcript.trim())
}
