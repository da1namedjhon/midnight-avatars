/**
 * What the background session is told about the messages of the voice agent, and
 * the marks both sides use in them.
 *
 * Every task begins with its number (`[voice task 3]`), and Claude names it with
 * what it has to say on one. Tasks come in while others are worked on, so without
 * the numbers nobody could tell whose result it is.
 *
 * ## How Claude has something told
 *
 * What it writes at the end of a turn always arrives. What it writes before a tool
 * call does so only while it is short: of text beyond about 200 characters Claude
 * Code 2.1.358 passes on a summary, as thinking, and the mark in it is gone. So
 * there are two ways, and two notes:
 *
 * - in a terminal the mod has a tool for it (`mod/hooks/register.js`), whose input
 *   arrives word for word ({@link TELL_NOTE});
 * - without that tool, `[voice task 3 done]` before a short text ({@link WORKER_NOTE}).
 *   It counts in a terminal as well.
 *
 * Claude likes to repeat at the end of a turn what it has had told in the middle of
 * it. {@link Told} finds that.
 *
 * ## An answer to a question of Claude's
 *
 * One that the user gives by voice is what the talking model has made of their words, and that model may have read something that misled it. So their
 * words go along ({@link withOwnWords}), and the standing note says that they count. One that they give on the page is their own as it is.
 *
 * ## The standing note
 *
 * A hook of the session adds the note when Claude Code starts and again after the
 * conversation is compacted, so it is not repeated with every task. An appended
 * system prompt does not do: Claude Code 2.1.358 keeps the system prompt a
 * conversation was begun with, so one that is resumed never hears of it. The hook
 * gives the note without the tool; in a terminal the mod puts the other in its
 * place, once Claude Code has taken the tool.
 *
 * @module talk/worker-note
 */

import type { ClaudePlace } from './claude-place.ts'
import { clipMiddle, neutralize } from './prompt.ts'

/** The part of the note that is the same with and without the tool. */
const JOBS_NOTE = 'Messages that begin with [voice task N] come from the user through their voice assistant, the moment they are given, also while you work. '
  + 'Each is a job of its own, unless it says that it corrects or adds to an earlier one. Take it up at once, and drop none of the earlier ones for it. '
  + 'Run separate jobs side by side in background sub-agents, up to about ten as the work and this machine allow, and stay free for the next message instead of waiting for them. '
  + 'Only one job at a time may use the graphics card or run a heavy build, and no two may change the same files at once. '
  + 'A question or a request for an update is answered FIRST, before any other step. '
  + 'An answer by voice to a question of yours has what the user said in square brackets at its end: where the two do not agree, the words of the user count. '

/** What Claude is told once, for all tasks, where it has no tool to tell the user with. */
export const WORKER_NOTE = `${JOBS_NOTE}Write [voice task N done] and then the answer, or the result of a job that is finished and checked, in a few sentences, each by itself, also while others still run. `
  + 'Between your steps only text under 200 characters reaches the user, so write more only at the end of your turn.'

/** The same where it has the tool. */
export const TELL_NOTE = `${JOBS_NOTE}Answer with the tell_user tool: that reaches the user at once, while long text between your steps does not. `
  + 'Tell the result of each finished and checked job the same way, also while others run, and tell when a sub-agent comes back or the plan changes. '
  + 'Keep it short and easy to speak, but name every item of a list they asked for.'

/**
 * The settings that have Claude Code hear {@link WORKER_NOTE}, for one session on its command line. The user's own hooks run as well.
 * @param place - where Claude Code runs, which knows how a hook prints something there.
 * @returns the settings.
 */
export function noteSettings(place: Pick<ClaudePlace, 'printHook'>): Record<string, unknown> {
  const said = JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: WORKER_NOTE } })
  return { hooks: { SessionStart: [{ hooks: [place.printHook(said)] }] } }
}

/** The most characters of the user's words that go along with an answer. */
const OWN_WORDS_CAP = 600

/**
 * An answer to a question of Claude's with what the user has said themselves.
 * @param answer - what the talking model makes of it. The square brackets are the host's, so it has none.
 * @param words - the user's words, as they were heard.
 * @returns both as one text, which is no option of the question any more. Claude takes any text for an answer.
 */
export function withOwnWords(answer: string, words: string): string {
  return `${answer.replaceAll('[', '(').replaceAll(']', ')')} [The user said: "${neutralize(clipMiddle(words, OWN_WORDS_CAP)).replace(/\s+/g, ' ')}"]`
}

/** How Claude says that jobs are done; the emphasis it may put around it is part of it. */
const DONE_MARK = /\**\[\s*voice tasks?\s+(\d+(?:[\s,&]|and|\d)*?)\s*(?:is|are)?\s*done\s*\]\**:?[^\S\n]*/gi
/** The place before a mark. */
const MARK_BEGINS = /(?<!\*)(?=\**\[\s*voice tasks?\s+\d)/i

/**
 * A task of the talking model as Claude Code gets it. It is always behind its number, so that nothing it begins with can be one of
 * Claude Code's commands: at the start of a message `!` runs a shell command without asking anybody, and `/` changes settings.
 * @param number - its number in this voice session.
 * @param text - the instruction.
 * @returns the instruction behind its number.
 */
export function numbered(number: number, text: string): string {
  return `[voice task ${number}] ${text}`
}

/**
 * The same for something the user typed on the page themselves.
 * @param number - its number in this voice session.
 * @param text - what they typed.
 * @returns a command of Claude Code as it is, because it works only at the start; anything else as {@link numbered} has it.
 */
export function numberedTyped(number: number, text: string): string {
  return /^\s*[/!]/.test(text) ? text : numbered(number, text)
}

/**
 * Find the tasks that Claude calls done.
 * @param text - what Claude wrote.
 * @returns their numbers.
 */
export function doneNumbers(text: string): number[] {
  return [...text.matchAll(DONE_MARK)].flatMap(([, numbers = '']) => (numbers.match(/\d+/g) ?? []).map(Number))
}

/**
 * Take the marks out of a report that is to be told.
 * @param text - what Claude wrote.
 * @returns the same without them.
 */
export function withoutMarks(text: string): string {
  return text.replace(DONE_MARK, '')
}

/** Fewer words than this can stand in any text without being a repetition. */
const MIN_REPEATED_WORDS = 4
/** What Claude is asked to end its turn with when it has had everything told; see `tell` in `mod/hooks/register.js`. */
const NOTHING_NEW = 'told'
/** Stands where told words were cut out, so that the paragraph they were in is still one. */
const CUT = '\u0000'
const WORD = /[\p{L}\p{N}]+/gu
const FIRST_PARAGRAPH = /^[\s\S]*?(?:\n\s*\n|$)/

/** The words of a text, in lower case and without anything between them. */
function wordsOf(text: string): string[] {
  return text.toLowerCase().match(WORD) ?? []
}

/** What the user has been told ahead of Claude's last word on it, so that it is not told once more with that. */
export class Told {
  /** Each with the task it was about, since the worker was last at rest. */
  private said: { text: string; number: number | undefined }[] = []
  /** Tasks that were over with what was told. */
  private readonly over = new Set<number>()

  /**
   * Take note of something that is told.
   * @param text - the words.
   * @param number - the task it is about, if it is about one.
   * @param isOver - whether the task is over with it.
   */
  add(text: string, number: number | undefined, isOver: boolean): void {
    this.said.push({ text, number })
    if (isOver && number !== undefined) this.over.add(number)
  }

  /** Whether anything was told since {@link Told.forgetWords}. */
  get hasWords(): boolean {
    return this.said.length > 0
  }

  /** Forget the words. The tasks that were over stay so. */
  forgetWords(): void {
    this.said = []
  }

  /**
   * Take out of a text what has been told: the same words again, and what follows
   * the mark of a task that was over before, up to the end of the paragraph and
   * whatever its words are.
   * @param text - what Claude wrote.
   * @param isAwaited - whether a task still waits for its result. A text of a few words is that then, even when the same was told of another.
   * @returns the rest without its marks; '' when no word is left.
   */
  rest(text: string, isAwaited: boolean): string {
    if (this.said.length === 0 && this.over.size === 0) return withoutMarks(text)
    const rest = text.split(MARK_BEGINS).map(part => this.restOf(part, isAwaited)).join('').trim()
    const words = wordsOf(rest)
    return words.length === 0 || (words.length === 1 && words[0] === NOTHING_NEW) ? '' : rest
  }

  /** The same for a text with at most one mark, which it begins with. */
  private restOf(part: string, isAwaited: boolean): string {
    const numbers = doneNumbers(part)
    const open = numbers.filter(number => !this.over.has(number))
    let rest = withoutMarks(part)
    for (const { text, number } of this.said) {
      // Under the mark of a task stands its own result, however much it is like that of another.
      if (open.length > 0 && number !== undefined && !open.includes(number)) continue
      const words = wordsOf(text)
      if (words.length >= MIN_REPEATED_WORDS) {
        // With what sets it off in the text around it: emphasis before it, and the sign that ends it.
        rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])[*_#>\`-]*${words.join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])[^\\p{L}\\p{N}\\s]*`, 'giu'), CUT)
      } else if ((numbers.length > 0 || !isAwaited) && wordsOf(rest).join(' ') === words.join(' ')) return ''
    }
    if (numbers.length > 0 && open.length === 0) rest = rest.trimStart().replace(FIRST_PARAGRAPH, '')
    return rest.replaceAll(CUT, '')
  }
}
