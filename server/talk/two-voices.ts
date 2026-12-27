/**
 * Who speaks when two or three avatars talk with the user. No model decides that: these are the rules, and `session.ts` carries them out.
 *
 * - **Who answers.** The one the user names. Without a name the first, when something is still owed by it or the last thing the user
 *   heard was its news, because only the first has to do with the work; then the one that was cut off; then the one that has just asked the
 *   user something; and otherwise the one that has been silent longest, which of two is the other one than last time. The first begins a talk.
 * - **When another one adds a line.** After every question of opinion or choice, and when only one has answered the turn before, so
 *   that all have their say as in a round of people. It is always one, of three the one silent longest, and it may still have nothing to add.
 *   Never when one of them was named, after {@link SHORT} words or fewer ("okay", "thanks"), after an interruption, or while a permission
 *   waits, for which the user's yes could count. What the answer itself says against it, such as a task or a search, is the business of the
 *   session.
 * - **Spoken to, one answers.** Whoever another one speaks to by name ({@link speaksTo}) has the next line, also after an answer that nothing
 *   was to be added to, such as one the user had asked for by name. So it goes on for as long as they speak to each other, up to
 *   {@link MOST_LINES} lines with the answer to the user. It always ends with the user's turn.
 * - **"You both"** gets an answer from each, and **"you two discuss this"** {@link MOST_LINES} lines, the last with a question for the user. "Go on"
 *   after that gives as many more.
 * - **Of three**, "all of you" gets an answer from each, and several that are named answer in the order in which they were. "Discuss this" gives
 *   {@link MOST_OF_THREE} lines, or as many as two have when only two were asked. "You two" are the two that have spoken last. One that cannot speak
 *   has no part in any of it.
 * - After {@link MOST_BETWEEN} lines between them in one talk they only answer.
 *
 * Pure: it knows neither a clock nor a model.
 *
 * @module talk/two-voices
 */

import { utteranceWords } from './prompt.ts'

/** The first avatar, which is the one in use and has to do with the work, the second, or the third. */
export type Place = 1 | 2 | 3

/** The most lines in one go, with the answer to the user. */
export const MOST_LINES = 4
/** The same when three discuss something, so that each has two. */
export const MOST_OF_THREE = 6
/** The most lines between them in one talk, however many they are. On Opus they cost about as much as eighty turns with one avatar. */
export const MOST_BETWEEN = 80
/** Every how many turns of the user's another one adds a line unasked. */
export const EXCHANGE_EVERY = 2
/** An utterance of so few words is no reason to add anything. */
const SHORT = 4

const BOTH = /\b(?:you both|both of you|you two|each of you|the two of you)\b/i
/** Not "I will tell you three things", nor "are you all right?". */
const ALL = /\b(?:(?:all|all three|the three|each|every ?one) of you|(?<!\b(?:give|gave|tell|told|show|showed|send|sent|asked|owe|bring|read) )you three|(?:do|did|would|will|can|could|should|have) you all)\b/i
/** "Everyone, …", and "what does everyone think?", but not "everyone at work thinks so". */
const EVERYONE = /(?:^|[,.!?;:]\s*|\b(?:hey|okay|ok|hi|hello|thanks|sorry|and|so),?\s+)every(?:one|body)\s*(?:[,.!?;:]|$)|\b(?:do|does|did|would|should|is|about|from) every(?:one|body)\b(?! (?:in|at|on|from|else|who)\b)/i
const DISCUSS = /\b(?:discuss|debate|argue|talk (?:it|this|that) (?:over|through))\b/i
/** The same as a request to three, who need not be called "you three" for it. "Let us discuss this" and "I want to discuss it" are none. */
const TOLD_TO = /(?:^|[.!?;:]\s*)(?:(?:okay|ok|please|now|then|so|well|yes|(?:can|could|will|would) you),?\s+)*(?:discuss|debate)\b/i
const AMONG = /\b(?:discuss|debate|argue|talk)\b.*\b(?:(?:among|amongst|between) (?:yourselves|you|the two of you)|with each other)\b/i
const OPINION = /\b(?:what do you (?:think|make of|say|recommend)|do you think|your (?:opinion|view|take)|should (?:i|we)|which (?:one|is|of|would|do|should)|better|worse|who is right|would you rather|do you prefer|agree)\b/i
/** On the words of an utterance, as {@link utteranceWords} has them. `whom` are the ways to call those that are to go on. */
const goOn = (whom: string): RegExp =>
  new RegExp(`^(?:(?:okay|ok|yes|yeah|please|and|no|well) )*(?:go on|keep going|carry on|continue|go ahead|keep talking|dont stop|more)(?: (?:please|then|${whom}))*$`)
const GO_ON = goOn('you two')
const GO_ON_THREE = goOn('you two|you three|all of you|everyone|everybody')

/** The avatar's name in a pattern. */
const literal = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')

/**
 * Whom the user speaks to by name, and not only about.
 * @param text - their words.
 * @param names - what the avatars are called, by place.
 * @returns the places, the one named first in front.
 */
export function namedIn(text: string, names: readonly string[]): Place[] {
  const find = (pattern: (name: string) => string): Place[] => names
    .map((name, index) => ({ place: index + 1 as Place, at: text.search(new RegExp(pattern(literal(name)), 'iu')) }))
    .filter(({ at }) => at !== -1).sort((a, b) => a.at - b.at).map(({ place }) => place)
  const called = find(name => `(?:^|[,.!?;:]\\s*|\\b(?:hey|and|or|okay|ok|hi|hello|thanks|sorry),?\\s+)${name}(?:\\s*(?:[,.!?;:]|$)|\\s+(?:and|or|what|how|why|where|when|who|which|tell|(?:can|could|would|will|do|did|are|were|have|should)\\s+(?:you|i|we))\\b)`)
  // "What do you think Ada?", as speech recognition may write it.
  return called.length > 0 ? called : find(name => `\\byou\\b[^.!?]*\\s${name}\\s*[.!?]*$`)
}

/** How the talk stands, for who is to answer. The last three only matter with three avatars, because of two it is always the one or the other. */
export interface Standing {
  /** What the avatars are called, by place. */
  readonly names: readonly string[]
  /** The last thing a voice said and the user heard; undefined for nothing. */
  readonly last: { readonly place: Place; readonly isNews: boolean; /** It asked the user something. */ readonly asked: boolean } | undefined
  /** Who was cut off by the user's words. */
  readonly cut: Place | undefined
  /** The first has something to do that is not done: words that were passed on to it, work it was cut off at, or a question of the worker's. */
  readonly isOwed: boolean
  /** By place, the number of the last line that the user has heard of each; 0 for none. */
  readonly heard?: readonly number[]
  /** Who asked the user something that they have not answered, though another one may have spoken after that. */
  readonly asker?: Place | undefined
  /** Those that cannot speak. */
  readonly gone?: readonly Place[]
}

/** What the rules have to know of a turn of the user's. */
export interface UserTurn extends Standing {
  /** The utterances that are to be answered, oldest first. */
  readonly texts: readonly string[]
  /** The user spoke over somebody, or has stopped the voice. */
  readonly brokeIn: boolean
  /** A permission waits for the user's yes or no. */
  readonly waits: boolean
}

/** What is to come of a turn of the user's. */
export interface Plan {
  /** Who answers. */
  readonly place: Place
  /**
   * What comes then: `add`, a line of another one about the answer; `both`, an answer of their own from others; `discuss`, they go on by turns.
   */
  readonly then: 'nothing' | 'add' | 'both' | 'discuss'
  /** Of three avatars, who else gives an answer, in this order, or takes part in the discussion; undefined with two. */
  readonly rest?: readonly Place[]
}

/** An avatar that may be spoken to. */
export interface Named { readonly place: Place; readonly name: string }

/** How many lines a discussion has, with the answer to the user. */
export const linesOf = (voices: number): number => voices > 2 ? MOST_OF_THREE : MOST_LINES

/** The places of those that can speak, the one that has been silent longest in front. */
export function bySilence({ names, last, heard, gone = [] }: Pick<Standing, 'names' | 'last' | 'heard' | 'gone'>): Place[] {
  const at = (place: Place): number => heard?.[place - 1] ?? (last?.place === place ? 1 : 0)
  return names.map((_, index) => index + 1 as Place).filter(place => !gone.includes(place)).sort((a, b) => at(a) - at(b) || a - b)
}

/** The rules, with what they have to remember of a talk. */
export class TurnRules {
  /** The user's turns since the last line between them, or since the talk began. */
  private since = 0
  private between = 0
  /** When the last thing they did was a discussion, who of three took part in it. */
  private discussed: readonly Place[] | undefined

  /** Another talk begins. */
  newTalk(): void {
    this.since = 0
    this.between = 0
    this.discussed = undefined
  }

  /**
   * Who answers when nobody is named.
   * @param standing - how the talk stands.
   * @returns the place.
   */
  answerer(standing: Standing): Place {
    const { last, cut, isOwed, asker } = standing
    if (isOwed || last === undefined) return 1
    const silent = bySilence(standing)
    const due = cut ?? (last.isNews ? 1 : last.asked ? last.place : asker)
    return due !== undefined && silent.includes(due) ? due : silent.find(place => place !== last.place) ?? 1
  }

  /**
   * Decide what is to come of the user's words. It changes nothing; see {@link began}.
   * @param turn - what there is to know.
   * @returns who answers, which is one that cannot speak only when the user has named nobody else, and what the others do.
   */
  plan(turn: UserTurn): Plan {
    const { texts, names, gone = [], brokeIn, waits } = turn
    const text = texts.join(' ')
    // Whom they have turned to since counts.
    const called = texts.map(one => namedIn(one, names)).findLast(places => places.length > 0) ?? []
    const named = called.filter(place => !gone.includes(place))
    if (called.length > 0 && named.length === 0) return { place: called[0] as Place, then: 'nothing' }
    const group = names.length > 2 ? this.groupOf(turn, text, named) : this.pairOf(turn, text, named)
    const [place = named[0] ?? this.answerer(turn), ...rest] = group
    if (waits) return { place, then: 'nothing' }
    const others = names.length > 2 ? { rest } : {}
    if (rest.length > 0) {
      const isDiscussion = this.goesOn(turn, text) || AMONG.test(text) || DISCUSS.test(text)
      return { place, then: isDiscussion && this.between + linesOf(group.length) <= MOST_BETWEEN ? 'discuss' : 'both', ...others }
    }
    const isDue = named.length === 0 && !brokeIn && this.between < MOST_BETWEEN && utteranceWords(text).split(' ').length > SHORT
      && (this.since + 1 >= EXCHANGE_EVERY || OPINION.test(text))
    return { place, then: isDue ? 'add' : 'nothing' }
  }

  /** The user wants a discussion to go on. */
  private goesOn({ names }: UserTurn, text: string): boolean {
    return this.discussed !== undefined && (names.length > 2 ? GO_ON_THREE : GO_ON).test(utteranceWords(text))
  }

  /** Both of two avatars, the one that answers in front, when the user's words are for both; nobody when they are not. */
  private pairOf(turn: UserTurn, text: string, named: readonly Place[]): Place[] {
    const goesOn = this.goesOn(turn, text)
    if (!goesOn && named.length !== 2 && !BOTH.test(text) && !AMONG.test(text)) return []
    const silent = bySilence(turn)
    const place = named[0] ?? (goesOn && turn.cut === undefined && turn.last !== undefined ? silent[0] as Place : this.answerer(turn))
    return [place, ...silent.filter(other => other !== place)]
  }

  /** Those of three that the user's words are for, in the order in which they are to speak; nobody when they are for no more than one. */
  private groupOf(turn: UserTurn, text: string, named: readonly Place[]): Place[] {
    if (named.length > 1) return [...named]
    const silent = bySilence(turn)
    const goesOn = this.goesOn(turn, text)
    const isForAll = ALL.test(text) || EVERYONE.test(text)
    let group: readonly Place[] = silent
    if (goesOn) group = silent.filter(place => this.discussed?.includes(place))
    else if (!isForAll && BOTH.test(text)) {
      // Of those that nobody has heard yet, the first come first.
      const latest = [...silent].sort((a, b) => (turn.heard?.[b - 1] ?? 0) - (turn.heard?.[a - 1] ?? 0) || a - b)
      const two = [...named, ...latest.filter(place => !named.includes(place))].slice(0, 2)
      group = silent.filter(place => two.includes(place))
    } else if (!isForAll && !AMONG.test(text) && !TOLD_TO.test(text)) return []
    const due = named[0] ?? (goesOn && turn.cut === undefined ? undefined : this.answerer(turn))
    const place = due !== undefined && group.includes(due) ? due : group[0]
    return place === undefined ? [] : [place, ...group.filter(other => other !== place)]
  }

  /** The user's words are being answered. */
  began(): void {
    this.since += 1
    this.discussed = undefined
  }

  /** One of them has said something to another, or about what another said. */
  spoke(): void {
    this.between += 1
    this.since = 0
  }

  /**
   * What they said to each other is over.
   * @param isDiscussion - whether the user had asked for it.
   * @param who - who took part in it, which matters of three.
   */
  ended(isDiscussion: boolean, who: readonly Place[] = []): void {
    this.discussed = isDiscussion ? who : undefined
  }

  /**
   * Whether another one answers a line, because that speaks to them.
   * @param line - the number of that line, of which the answer to the user is the first.
   * @param text - its words.
   * @param name - what the other one is called.
   * @returns false when it is the user's turn.
   */
  mayAnswer(line: number, text: string, name: string): boolean {
    return line < MOST_LINES && this.between < MOST_BETWEEN && speaksTo(text, name)
  }

  /**
   * Which of several others answers a line, as {@link mayAnswer} has it for one.
   * @param line - the number of that line.
   * @param text - its words.
   * @param others - the others, the one that has been silent longest in front.
   * @returns the place, or undefined for nobody.
   */
  answers(line: number, text: string, others: readonly Named[]): Place | undefined {
    return spokenTo(text, others.filter(({ name }) => this.mayAnswer(line, text, name)))
  }
}

/** The number of the last sentence of a text in which it speaks to somebody by name; -1 for none. As {@link speaksTo} otherwise. */
function addressAt(text: string, name: string): number {
  if (name === '') return -1
  const toThem = new RegExp(
    `(?:^["'“‘]?|[,;:–—]\\s*|\\b(?:hey|oh|ah|no|yes|well|look|listen|come on|sorry|thanks|thank you|you)\\s+)${literal(name)}(?:\\s*(?:[,.!?;:…–—]|$)|\\s+(?:you|my|dear|darling|old)\\b)`, 'iu')
  const sentences = text.split(/(?<=[.!?…]["'”’]?)\s+/u).map(one => one.trim()).filter(one => one !== '')
  const last = sentences.findLastIndex(one => toThem.test(one))
  return !asksSomething(text) || last >= sentences.length - 2 ? last : -1
}

/**
 * Whether one of them speaks to another, and not only about them: "Nonsense, Ada." does, "I am with Ada." does not.
 * @param text - what it has said.
 * @param name - what the other one is called.
 * @returns false also when it ends with a question that is the user's to answer, which is one some way after the name.
 */
export function speaksTo(text: string, name: string): boolean {
  return addressAt(text, name) !== -1
}

/**
 * Whom one of them speaks to.
 * @param text - what it has said.
 * @param others - whom it may have spoken to.
 * @returns the one it has turned to last, and of several in one sentence the one that comes first in `others`; undefined for nobody.
 */
export function spokenTo(text: string, others: readonly Named[]): Place | undefined {
  return others.map(({ place, name }) => ({ place, at: addressAt(text, name) })).filter(({ at }) => at !== -1).sort((a, b) => b.at - a.at)[0]?.place
}

/**
 * Whether something that was said ends with a question.
 * @param text - the words.
 */
export function asksSomething(text: string): boolean {
  return /\?["'”’)]*\s*$/.test(text)
}
