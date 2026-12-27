/**
 * Finds what an avatar remembers of something: the search behind the talking model's `<recall>`.
 *
 * It compares words and nothing else, on this PC and without a model. A text with headings counts by its
 * sections and a diary by its lines. A passage counts for the words it has in common with what is asked,
 * a rare word more than a common one, a word of its heading more than one of its text, and a newer line of the diary
 * more than an older one. Small words, and those that any question about the past is made of, count only
 * for a heading that consists of them, such as "Where you come from". A question that asks for nothing but
 * the last time gets the newest lines.
 *
 * Endings are cut off by rules for English. In another language a word is still found by its beginning.
 *
 * Pure: the caller reads the files and passes the day.
 *
 * @module avatar/recall
 */
import type { Passage } from './voice-avatar.ts'
import { dayOf } from './day.ts'

/** The texts to search, each as its file has it; '' for one there is not. */
export interface Remembered {
  readonly story: string
  readonly diary: string
  /** Lines that were moved out of the diary, which are older than any in it. */
  readonly older: string
  readonly user: string
}

/** One line of a diary; `day` is '' for one that was written by hand without. */
export interface DiaryLine {
  readonly day: string
  readonly text: string
}

/** The most characters of what is asked that are looked at. */
const ASKED_CAP = 200
/** The most characters of one passage; a longer section is cut into several. */
const PASSAGE_CAP = 360
/** The most passages given. */
const MOST = 8
/** How many of the newest lines answer a question about the last time. */
const NEWEST = 4
/** How good a passage has to be, as a share of the best one. */
const FAIR = 0.35
/** What a word counts for in a heading, and one that only begins alike. */
const HEADING = 2.5
const ALIKE = 0.6
/** What a word that is said in every question counts for. */
const SMALL = 0.2
/** How much more the newest line of the diary counts than its oldest, and how much less a line that was moved out of it. */
const NEWER = 0.5
const MOVED = 0.8

const SMALL_WORDS = (
  'a an the and or but if so of to in on at by for with from into over out up as is am are was were be been being do does did done have has had '
  + 'can could will would shall should may might must not no yes i me my mine we us our ours you your yours he him his she her hers it its they them their theirs '
  + 'this that these those there here what when where which who whom whose why how all any some much many more most very just also too than then '
  + 'about something anything thing things stuff remember remembered recall know knew known tell told say said talk talked talks talking mention mentioned '
  + 'discuss discussed conversation conversations chat asked ask spoke speak user like get got whats thats dont didnt im ive youre'
).split(' ')
/** Words that ask for the newest lines. */
const LATELY = 'last latest lately recent recently newest previous previously earlier before ago yesterday time'.split(' ')
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'] as const

/** A day, or a run of letters and digits. */
const WORD = /\d{4}-\d\d-\d\d|[\p{L}\p{N}]+/gu
/** A line of the diary: a list mark, a day and what stands between it and the text, of which each may be missing. */
const LINE = /^\s*(?:[-*+]\s+)?(?:(\d{4}-\d\d-\d\d)(?:\s*[:,–-]\s*|\s+|$))?(.*)$/
const HEADING_LINE = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/

/** Take the ending off an English word, so that its forms are one. */
function stem(word: string): string {
  if (word.length < 4 || /\d/.test(word)) return word
  let root = word.replace(/ies$/, 'y').replace(/(x|ch|sh|ss)es$/, '$1').replace(/([^su])s$/, '$1')
  const bare = root.replace(/(?:ing|ed|ly)$/, '')
  if (bare.length >= 3 && /[aeiouy]/.test(bare)) root = bare.replace(/([^aeiouls])\1$/, '$1')
  return root.length > 3 ? root.replace(/e$/, '') : root
}

const [smallStems, latelyStems] = [SMALL_WORDS, LATELY].map(words => new Set(words.map(stem)))
/** Whether a word asks for what is newest, and whether it says nothing by itself; in any of its forms. */
const asksLately = (word: string): boolean => latelyStems?.has(stem(word)) === true
const isSmall = (word: string): boolean => asksLately(word) || smallStems?.has(stem(word)) === true

/** The words of a text, in small letters without accents. */
function wordsOf(text: string): string[] {
  return text.normalize('NFKD').replace(/[\p{M}'’]/gu, '').toLowerCase().match(WORD) ?? []
}

/** Put a text on one line. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Cut a text at the ends of sentences into parts of at most {@link PASSAGE_CAP} characters. */
function parts(text: string): string[] {
  const out: string[] = []
  for (let rest = oneLine(text); rest !== '';) {
    const fits = rest.slice(0, PASSAGE_CAP)
    const end = rest.length <= PASSAGE_CAP ? rest.length : (/^.*[.!?…]["'”’)]*(?=\s)/.exec(fits) ?? /^.+(?=\s)/.exec(fits))?.[0].length ?? PASSAGE_CAP
    out.push(rest.slice(0, end).trim())
    rest = rest.slice(end).trim()
  }
  return out
}

/**
 * Read a text with headings.
 * @param text - the text; what stands before the first heading has ''.
 * @returns each heading with the text under it, in order; one with nothing under it is left out.
 */
export function sectionsOf(text: string): { heading: string; text: string }[] {
  const sections = [{ heading: '', text: '' }]
  for (const line of text.split('\n')) {
    const heading = HEADING_LINE.exec(line)?.[1]
    const last = sections.at(-1)
    if (heading !== undefined) sections.push({ heading: oneLine(heading), text: '' })
    else if (last !== undefined) last.text += `${line.replace(/^\s*[-*+]\s+/, '')}\n`
  }
  return sections.map(section => ({ ...section, text: section.text.trim() })).filter(section => section.text !== '')
}

/**
 * Whether a line of a diary is one of its entries.
 * @param line - the line.
 * @returns false for an empty one and for a heading, which somebody has put there by hand.
 */
export function isEntry(line: string): boolean {
  return line.trim() !== '' && !HEADING_LINE.test(line)
}

/**
 * Read a diary.
 * @param text - the text.
 * @returns its entries, the oldest first.
 */
export function linesOf(text: string): DiaryLine[] {
  return text.split('\n').filter(isEntry).map((line) => {
    const [, day = '', rest = ''] = LINE.exec(line) ?? []
    return { day, text: oneLine(rest) }
  }).filter(line => line.text !== '')
}

/** A passage that can be found. */
interface Candidate extends Passage {
  /** The words of its text and of its heading. For a line of the diary, those are the names of its day. */
  readonly words: ReadonlySet<string>
  readonly head: ReadonlySet<string>
  /** What it counts more or less for its age. */
  readonly age: number
}

const stems = (text: string): Set<string> => new Set(wordsOf(text).map(stem))

/** The names of a day, by which people ask for it. */
function namesOf(day: string): Set<string> {
  const at = new Date(`${day}T12:00:00`)
  return new Set(Number.isNaN(at.getTime()) ? [] : [day, WEEKDAYS[at.getDay()] ?? '', MONTHS[at.getMonth()] ?? ''].map(stem))
}

function fromSections(from: 'story' | 'user', text: string): Candidate[] {
  return sectionsOf(text).flatMap(({ heading, text: body }) => parts(body).map(part =>
    ({ from, about: heading, text: part, words: stems(part), head: stems(heading), age: 1 })))
}

function fromDiary(lines: readonly DiaryLine[], weight: number): Candidate[] {
  return lines.map(({ day, text }, at) => ({
    from: 'diary', about: day, text: parts(text)[0] ?? '', words: stems(text), head: namesOf(day), age: weight * (1 + NEWER * (at + 1) / lines.length),
  }))
}

/** How well a word is found among others: 1 for the same, less for one that only begins alike, 0 for none. */
function found(word: string, among: ReadonlySet<string>): number {
  if (among.has(word)) return 1
  if (word.length < 4) return 0
  for (const other of among) if (other.length >= 4 && (other.startsWith(word) || word.startsWith(other))) return ALIKE
  return 0
}

/**
 * Look something up.
 * @param asked - what to look for, in a few words, as it came from anywhere.
 * @param texts - what there is.
 * @param now - epoch ms, for a question about yesterday.
 * @returns the passages that say something about it, the best first; none when nothing does.
 */
export function search(asked: string, texts: Remembered, now: number): Passage[] {
  const words = [...new Set(wordsOf(asked.slice(0, ASKED_CAP)))]
  const lines = linesOf(texts.diary)
  const candidates = [
    ...fromSections('story', texts.story), ...fromSections('user', texts.user), ...fromDiary(linesOf(texts.older), MOVED), ...fromDiary(lines, 1),
  ]
  const yesterday = words.includes('yesterday') ? [dayOf(now - 86_400_000)] : []
  const terms = [...words.map(word => ({ word: stem(word), small: isSmall(word) })), ...yesterday.map(word => ({ word, small: false }))].map((term) => {
    const having = candidates.filter(({ words: body, head }) => body.has(term.word) || head.has(term.word)).length
    return { ...term, weight: Math.log(1 + candidates.length / (1 + having)) * (term.small ? SMALL : 1) }
  })
  const scored = candidates.map((candidate) => {
    const { words: body, head, age } = candidate
    const hits = terms.map(({ word, small, weight }) => {
      const [inHead, inBody] = [found(word, head), found(word, body)]
      return { small, inHead, score: weight * Math.max(HEADING * inHead, inBody) }
    })
    // Small words alone say nothing, unless they are what the heading is made of.
    const says = hits.some(({ small, score }) => !small && score > 0) || (head.size > 1 && hits.filter(({ inHead }) => inHead === 1).length * 3 >= head.size * 2)
    return { candidate, score: says ? age * hits.reduce((sum, { score }) => sum + score, 0) : 0 }
  }).filter(({ score }) => score > 0).sort((one, other) => other.score - one.score)
  const best = scored[0]?.score ?? 0
  if (best > 0) return scored.filter(({ score }) => score >= best * FAIR).slice(0, MOST).map(({ candidate: { from, about, text } }) => ({ from, about, text }))
  const asksForLast = words.length > 0 && (words.some(asksLately) || words.every(isSmall))
  return asksForLast ? lines.slice(-NEWEST).reverse().map(({ day, text }) => ({ from: 'diary', about: day, text: parts(text)[0] ?? '' })) : []
}
