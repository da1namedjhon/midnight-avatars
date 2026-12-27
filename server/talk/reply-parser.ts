/**
 * Incremental parser over the front model's text stream. It separates what is
 * spoken from what is acted on, and cuts the spoken part into sentences the
 * moment each one is complete, so speech starts while the rest of the reply is
 * still being generated.
 *
 * The front model acts through three tags: `<task effort="...">...</task>`,
 * `<answer>...</answer>` and `<stop/>`. Two more are for its own memory: `<recall>...</recall>` looks
 * something up and `<remember>...</remember>` writes a line down. No tag is ever spoken, wherever
 * the stream splits them and whatever attributes they have: from the moment the
 * name is known, everything up to the tag's end is held back, however long that
 * takes. A `>` inside a quoted value does not end a tag. A quote that is never
 * closed is taken for an ordinary character, so that the text behind such a tag
 * is not lost with it.
 *
 * A tag still open when the turn ends, or when the model stops writing to use a
 * tool, is dropped whole: its text is neither spoken nor acted on. Only a `<recall>` counts as closed
 * there: it changes nothing, the model waits for the answer to it, and the user would hear nothing more.
 * One that closes itself, such as `<task/>`, has no text and is nothing. `<host_note>`
 * is swallowed the same way without an action, because that is the wrapper of the
 * host's own notes and a model that copies one must not have it read aloud.
 *
 * The effort of a task is one of {@link TAG_EFFORTS}. Any other word, `max`
 * included, counts as none: the task is an action all the same.
 *
 * `<mood is="..."/>` is no action. It says in which of {@link SENTENCE_MOODS} the
 * words after it are said, up to the next one or the end of the turn, and every turn
 * begins neutral; any other word counts as neutral. The slash may be missing. It
 * sends a finished sentence before it on its way like the other tags, but does not
 * cut one that it stands in the middle of: that one has the new mood as a whole. A `wink` is for one
 * sentence, and those after it smile.
 *
 * `<sound is="..."/>` is no action either. It asks for a recording of one of the `SOUND_KINDS` to be played where it stands,
 * and is read like a mood; one in the middle of a sentence comes before that sentence. Any other word is nothing.
 *
 * `<pass/>` is known only while two avatars talk with the user ({@link ReplyParser}): the one that writes it has nothing to add, or passes the
 * user's words on. With one avatar it is ordinary text.
 *
 * Pure: no clock, no I/O.
 *
 * @module talk/reply-parser
 */

import { SOUND_KINDS } from '../avatar/voice-avatar.ts'
import type { SoundKind } from '../avatar/voice-avatar.ts'

/** The efforts the front model may ask for. */
export const TAG_EFFORTS = ['medium', 'high', 'xhigh'] as const
/** One of them. */
export type TagEffort = typeof TAG_EFFORTS[number]

/** The moods the front model may give its words. Each is a word more that every message pays for. */
export const SENTENCE_MOODS = ['neutral', 'smile', 'amused', 'surprised', 'concerned', 'wink'] as const
/** One of them. */
export type SentenceMood = typeof SENTENCE_MOODS[number]

/** One thing the front model's stream produced, in stream order. */
export type ReplyEvent =
  | { type: 'sentence'; text: string; mood: SentenceMood }
  /** `mood` is the one that holds where it stands. */
  | { type: 'sound'; kind: SoundKind; mood: SentenceMood }
  | { type: 'task'; text: string; effort?: TagEffort }
  | { type: 'answer'; text: string }
  | { type: 'stop' }
  | { type: 'recall'; text: string }
  | { type: 'remember'; text: string }
  | { type: 'pass' }

/** Every tag name the parser takes out of the spoken text. */
const TAG_NAMES = ['task', 'answer', 'stop', 'mood', 'sound', 'recall', 'remember', 'host_note'] as const
/** The one that is known besides while two avatars talk. */
const PASS = 'pass'
type TagName = typeof TAG_NAMES[number] | typeof PASS
/** Those that have a body and a closing half. */
type PairedTag = Exclude<TagName, 'stop' | 'mood' | 'sound' | typeof PASS>

/** The start of a tag, its name complete: slash, name. */
const NAMED_TAG = /^<\s*(\/?)\s*(task|answer|stop|mood|sound|recall|remember|host_note|pass)\b/i
/** The rest of a tag after its name, with every quoted value closed. */
const TAG_REST = /^((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/
/** The same, with quotes as ordinary characters. */
const LOOSE_TAG_REST = /^([^<>]*)>/
/** A tag whose name may still be growing. */
const PARTIAL_NAME = /^<\s*\/?\s*([a-z_]*)$/i
/** The effort among the attributes of a tag, with whatever quotes the model used. */
const EFFORT = /(?:^|\s)effort\s*=\s*["'“”‘’]?\s*([\p{L}\p{N}_-]+)/iu
/** The word of a mood or a sound tag, likewise. */
const WORD = /(?:^|\s)is\s*=\s*["'“”‘’]?\s*([\p{L}\p{N}_-]+)/iu

/** Longest beginning of a tag held back while its name is not known; past this it is ordinary text. */
const NAME_CAP = 200
/** Characters of an overlong body kept, in which its closing tag may have begun. */
const CLOSE_TAIL = 200
/** Longest tag body kept; a longer one is dropped with its action. */
const BODY_CAP = 20_000

/** Abbreviations that never end a sentence, without their final dot. */
const NEVER_FINAL = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'vs', 'e.g', 'i.e', 'eg', 'ie', 'approx', 'fig', 'gen', 'sen', 'rep', 'sgt', 'capt'])
/** Abbreviations that end a sentence only when the next word starts like one. */
const MAYBE_FINAL = new Set(['etc', 'inc', 'ltd', 'co', 'corp', 'jr', 'sr', 'dept', 'est'])
/** Terminal punctuation with any closing quote or bracket, then whitespace; or a line break. */
const CANDIDATE = /([.!?…]+)["'”’)\]]*\s+|\n+/g
/** The same at the end of the text, where the whitespace may not have arrived. */
const LAST_MARK = /([.!?…]+)["'”’)\]]*\s*$/
/** A following word that looks like the start of a sentence. */
const SENTENCE_START = /^["'“‘(\[]*[\p{Lu}\p{N}]/u

/**
 * Decide whether terminal punctuation ends the sentence.
 * @param before - the sentence so far, up to but not including the punctuation.
 * @param mark - the run of punctuation.
 * @param after - what follows the whitespace; empty when nothing has arrived yet.
 * @returns true or false, or undefined when only the next word can settle it.
 */
export function endsSentence(before: string, mark: string, after: string): boolean | undefined {
  if (/[!?]/.test(mark)) return true
  const byNextWord = (): boolean | undefined => after === '' ? undefined : SENTENCE_START.test(after)
  if (mark.length > 1 || mark === '…') return byNextWord()
  const token = (/\S+$/.exec(before)?.[0] ?? '').replace(/^["'“‘(\[]+/, '')
  const word = token.toLowerCase()
  if (NEVER_FINAL.has(word)) return false
  // "1. First": a bare number that opens the sentence is a list marker.
  if (/^\d{1,3}$/.test(before.trim())) return false
  // "No. 5" is a number, "No. I can't" is a sentence.
  if (word === 'no') return after === '' ? undefined : !/^\d/.test(after)
  if (/^[a-z]$/i.test(token) && token !== 'I') return false
  if (MAYBE_FINAL.has(word) || /^(?:[a-z]\.)+[a-z]$/i.test(token)) return byNextWord()
  return true
}

/**
 * Turn one raw sentence into speakable text: whitespace collapsed and the
 * Markdown marks a model may still slip in removed.
 * @param raw - the sentence as streamed.
 * @returns the text to speak, or an empty string when nothing in it is a letter or a digit.
 */
export function speakable(raw: string): string {
  const text = raw
    .replace(/^\s*(?:#{1,6}|[-*•])\s+/, '')
    .replace(/\*\*|`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return /[\p{L}\p{N}]/u.test(text) ? text : ''
}

/** Cuts a growing text into sentences. */
export class SentenceCutter {
  private held = ''

  /**
   * Take more text.
   * @param text - the next piece of the stream.
   * @returns every sentence it completed, in order.
   */
  push(text: string): string[] {
    this.held += text
    const out: string[] = []
    let from = 0
    CANDIDATE.lastIndex = 0
    for (let match = CANDIDATE.exec(this.held); match !== null; match = CANDIDATE.exec(this.held)) {
      const end = CANDIDATE.lastIndex
      const mark = match[1]
      const verdict = mark === undefined || match[0].includes('\n')
        ? true
        : endsSentence(this.held.slice(from, match.index), mark, this.held.slice(end))
      if (verdict === undefined) break
      if (!verdict) continue
      const sentence = speakable(this.held.slice(from, end))
      if (sentence !== '') out.push(sentence)
      from = end
    }
    this.held = this.held.slice(from)
    return out
  }

  /**
   * Take what is held for a sentence if it reads like a whole one, without the next word to confirm it.
   * @returns that sentence, or nothing when the text stops inside one.
   */
  settle(): string[] {
    const match = LAST_MARK.exec(this.held)
    if (match?.[1] === undefined || endsSentence(this.held.slice(0, match.index), match[1], '') === false) return []
    return this.flush()
  }

  /**
   * End the text here, so whatever is held becomes the last sentence.
   * @returns that sentence, or nothing when none is held.
   */
  flush(): string[] {
    const sentence = speakable(this.held)
    this.held = ''
    return sentence === '' ? [] : [sentence]
  }
}

/** Whether `text`, which starts with `<` and names no tag yet, could still become one of the known tags. */
function mayBecomeTag(text: string, isPair: boolean): boolean {
  if (text.length > NAME_CAP) return false
  const partial = PARTIAL_NAME.exec(text)?.[1]?.toLowerCase()
  return partial !== undefined && (TAG_NAMES.some(tag => tag.startsWith(partial)) || (isPair && PASS.startsWith(partial)))
}

/** A known tag at the start of the text, as far as it has arrived. */
interface TagStart {
  name: TagName
  isClosing: boolean
  /** Its attributes and its whole length; undefined while its end has not arrived. */
  end: { attributes: string; length: number } | undefined
}

/** Read the known tag that `text` starts with; undefined when it starts with none, or its name has not arrived. */
function tagAt(text: string, isPair: boolean): TagStart | undefined {
  const named = NAMED_TAG.exec(text)
  // A name that ends the text may still be growing into another word.
  if (named === null || named[0].length === text.length) return undefined
  const name = String(named[2]).toLowerCase() as TagName
  if (name === PASS && !isPair) return undefined
  const rest = text.slice(named[0].length)
  // Only a quote that is never closed can reach the next `<`. After a mood or a sound there may be none, and
  // the whole reply would be held back for one; its value is a word, in which no `>` can be meant.
  const end = name === 'mood' || name === 'sound' ? LOOSE_TAG_REST.exec(rest) : TAG_REST.exec(rest) ?? (rest.includes('<') ? LOOSE_TAG_REST.exec(rest) : null)
  return {
    name,
    isClosing: named[1] === '/',
    end: end === null
      // Another tag begins before this one has ended, so this one never will.
      ? rest.includes('<') ? { attributes: '', length: named[0].length + rest.indexOf('<') } : undefined
      : { attributes: end[1] ?? '', length: named[0].length + end[0].length },
  }
}

/** The effort a task tag asks for, or undefined when it names none that may be asked for. */
function effortOf(attributes: string): TagEffort | undefined {
  const word = EFFORT.exec(attributes)?.[1]?.toLowerCase()
  return TAG_EFFORTS.find(effort => effort === word)
}

/** The mood a mood tag gives. */
function moodOf(attributes: string): SentenceMood {
  const word = WORD.exec(attributes)?.[1]?.toLowerCase()
  return SENTENCE_MOODS.find(mood => mood === word) ?? 'neutral'
}

/** The sound a sound tag asks for, or undefined when there is no such sound. */
function soundOf(attributes: string): SoundKind | undefined {
  const word = WORD.exec(attributes)?.[1]?.toLowerCase()
  return SOUND_KINDS.find(kind => kind === word)
}

/** The parser for one front turn; create a fresh one per turn. */
export class ReplyParser {
  private readonly cutter = new SentenceCutter()
  /** Stream text not yet decided: a possible tag, or the body of an open one. */
  private pending = ''
  /** The tag whose closing half is awaited. */
  private open: PairedTag | undefined
  /** The effort that tag asked for. */
  private effort: TagEffort | undefined
  /** True once the open tag's body outgrew {@link BODY_CAP}; its action is dropped. */
  private overflowed = false
  /** What the words are said in from here on. */
  private mood: SentenceMood = 'neutral'
  private readonly isPair: boolean

  /** @param isPair - whether two avatars talk, so that `<pass/>` is a tag. */
  constructor(isPair = false) {
    this.isPair = isPair
  }

  /**
   * Take the next text delta.
   * @param delta - text exactly as the model streamed it.
   * @returns the sentences and actions it completed, in stream order.
   */
  push(delta: string): ReplyEvent[] {
    this.pending += delta
    const out: ReplyEvent[] = []
    while (this.pending !== '') {
      if (this.open === undefined ? !this.stepText(out) : !this.stepBody(this.open, out)) break
    }
    return out
  }

  /** The action tag that was begun and never closed, if any. */
  get unfinished(): 'task' | 'answer' | undefined {
    const started = tagAt(this.pending, this.isPair)
    const name = this.open ?? (started?.isClosing === false ? started.name : undefined)
    return name === 'task' || name === 'answer' ? name : undefined
  }

  /**
   * End the text here: at the end of the turn, or where the model stops writing to
   * use a tool, after which {@link push} takes new text. Text still held becomes a
   * sentence; an unfinished tag is dropped, but for a `<recall>`.
   * @returns the remaining sentence or lookup, if any.
   */
  end(): ReplyEvent[] {
    const asked = this.open === 'recall' && !this.overflowed ? this.pending.replace(/<[^<>]*$/, '').trim() : ''
    this.pending = ''
    this.open = undefined
    this.overflowed = false
    const out: ReplyEvent[] = []
    this.say(this.cutter.flush(), out)
    if (asked !== '') out.push({ type: 'recall', text: asked })
    return out
  }

  /** Consume text outside a tag; false when more input is needed. */
  private stepText(out: ReplyEvent[]): boolean {
    const at = this.pending.indexOf('<')
    if (at !== 0) {
      this.speak(at < 0 ? this.pending : this.pending.slice(0, at), out)
      this.pending = at < 0 ? '' : this.pending.slice(at)
      return at >= 0
    }
    const tag = tagAt(this.pending, this.isPair)
    if (tag === undefined) {
      if (mayBecomeTag(this.pending, this.isPair)) return false
      this.speak('<', out)
      this.pending = this.pending.slice(1)
      return true
    }
    // A tag ends the sentence before it, so "On it." is spoken without waiting
    // for the task text behind it.
    this.say(tag.name === 'mood' || tag.name === 'sound' ? this.cutter.settle() : this.cutter.flush(), out)
    if (tag.end === undefined) return false
    this.pending = this.pending.slice(tag.end.length)
    if (tag.name === 'mood' || tag.name === 'sound') {
      const kind = tag.name === 'sound' && !tag.isClosing ? soundOf(tag.end.attributes) : undefined
      if (kind !== undefined) out.push({ type: 'sound', kind, mood: this.mood })
      if (tag.name === 'mood' && !tag.isClosing) this.mood = moodOf(tag.end.attributes)
      // The words on both sides of it stay two.
      this.speak(' ', out)
      return true
    }
    if (tag.isClosing) return true
    if (tag.name === 'stop' || tag.name === PASS) {
      out.push({ type: tag.name })
      return true
    }
    if (/\/\s*$/.test(tag.end.attributes)) return true
    this.open = tag.name
    this.effort = tag.name === 'task' ? effortOf(tag.end.attributes) : undefined
    return true
  }

  /** Consume the body of an open tag; false when its closing half has not arrived. */
  private stepBody(name: PairedTag, out: ReplyEvent[]): boolean {
    const close = new RegExp(`<\\s*/\\s*${name}\\b[^<>]*>`, 'i').exec(this.pending)
    if (close === null) {
      if (this.pending.length > BODY_CAP) {
        this.overflowed = true
        this.pending = this.pending.slice(-CLOSE_TAIL)
      }
      return false
    }
    const text = this.pending.slice(0, close.index).trim()
    if (name !== 'host_note' && text !== '' && !this.overflowed) {
      out.push(name === 'task' && this.effort !== undefined ? { type: name, text, effort: this.effort } : { type: name, text })
    }
    this.pending = this.pending.slice(close.index + close[0].length)
    this.open = undefined
    this.effort = undefined
    this.overflowed = false
    return true
  }

  private speak(text: string, out: ReplyEvent[]): void {
    this.say(this.cutter.push(text), out)
  }

  private say(sentences: readonly string[], out: ReplyEvent[]): void {
    for (const text of sentences) {
      out.push({ type: 'sentence', text, mood: this.mood })
      if (this.mood === 'wink') this.mood = 'smile'
    }
  }
}
