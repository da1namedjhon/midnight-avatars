/**
 * Which of an avatar's memories the user's own words bring to mind.
 *
 * A lookup (`avatar/recall.ts`) is asked for and gives the best there is. Here nobody has asked, so nearly always the
 * answer is nothing: a passage counts only when it shares several words with what was said that are not said every
 * day, and when those are a good part of all such words in it. A passage that does not fit is worse than none,
 * because the model may bring it up.
 *
 * It compares words and nothing else. The words that are said every day are listed for English; in
 * another language more passages count than should.
 *
 * Pure: the caller reads the passages and passes the day.
 *
 * @module talk/brought-to-mind
 */

import type { Passage } from '../avatar/voice-avatar.ts'

/** The most characters of what was said that are looked at. */
const SAID_CAP = 1000
/** How many telling words a passage has to share, and how many when it is a long one. */
const SHARED = 2
const SHARED_LONG = 3
/** How many telling words make a passage a long one. */
const LONG = 25
/** What part of the telling words that were said a passage has to have. */
const PART = 0.25
/** A word that more passages have than this, or than this part of them, tells nothing. */
const COMMON = { passages: 2, part: 0.05 }
/** How many letters more a word may have to be another form of a shorter one. */
const ENDING = 3

/** Words that are said every day, whatever a talk is about. */
const EVERYDAY = new Set((
  'the and but for nor not you your yours yourself him his himself she her hers herself its itself they them their theirs this that these those there here '
  + 'what when where which who whom whose why how all any some many much more most each every both few other another such only own same than then too very just also again '
  + 'are was were been being has had have having does did done doing can could will would shall should may might must '
  + 'with from into onto over under out off about above below after before between through during without within against around along until since while because though although '
  + 'yes yeah yep nope okay well sure right oh hey hello hi bye thanks thank please sorry maybe perhaps really actually basically probably definitely certainly simply almost already always '
  + 'never ever often sometimes usually still yet now soon later today tonight tomorrow yesterday morning afternoon evening night day days week weeks weekend month months year years hour hours minute minutes second '
  + 'time times moment while once twice first last next ago early late long short new old young '
  + 'monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december '
  + 'one two three four five six seven eight nine ten hundred thousand half couple lot lots bit little big small large huge good great nice fine bad better best worse worst cool awesome amazing '
  + 'thing things something anything nothing everything someone anyone everyone somebody anybody everybody nobody people person guy guys man woman way ways kind sort type part side place places stuff case fact idea reason point '
  + 'get gets getting got gotten give gives giving gave given take takes taking took taken make makes making made come comes coming came going goes gone went '
  + 'see sees seeing saw seen look looks looking looked say says saying said tell tells telling told talk talks talking talked speak speaking spoke ask asks asking asked answer '
  + 'think thinks thinking thought know knows knowing knew known mean means meant feel feels feeling felt want wants wanted wanting need needs needed like likes liked love loved hope hoping guess wonder wondering '
  + 'remember remembered forget forgot forgotten believe understand understood try trying tried use uses using used work works working worked put puts let lets keep keeps kept '
  + 'start starts started starting stop stopped finish finished end ended begin began happen happens happened happening turn turned call called show showed find found leave left bring brought '
  + 'back away together alone inside outside home house down up far near close high low full empty open closed whole different important real true wrong hard easy ready able busy tired happy sad funny '
  + 'dont doesnt didnt cant couldnt wont wouldnt isnt arent wasnt werent havent hasnt hadnt shouldnt aint ive youve weve theyve youre were theyre thats whats heres theres hes shes lets ill youll well theyll itll '
  + 'gonna wanna gotta kinda sorta'
).split(' '))

/** A run of letters and digits. */
const WORD = /[\p{L}\p{N}]+/gu

/** The words of a text that say what it is about. */
function tellingWords(text: string): string[] {
  const words = text.normalize('NFKD').replace(/[\p{M}'’]/gu, '').toLowerCase().match(WORD) ?? []
  return [...new Set(words)].filter(word => word.length > 2 && !/^\d+$/.test(word) && !EVERYDAY.has(word))
}

/** Whether two words are the same but for an ending. */
function isAlike(one: string, other: string): boolean {
  const [short, long] = one.length <= other.length ? [one, other] : [other, one]
  return short === long || (short.length > 3 && long.length - short.length <= ENDING && long.startsWith(short))
}

/**
 * Find what the user's words bring to mind.
 * @param said - their words.
 * @param passages - all that the avatar remembers; a newer line of its diary after an older one.
 * @param today - the day it is, as the diary writes it. What was written down on it belongs to the talk that is going on.
 * @returns the passages that are about just that, the best first; nearly always none.
 */
export function broughtToMind(said: string, passages: readonly Passage[], today: string): Passage[] {
  const words = tellingWords(said.slice(0, SAID_CAP))
  if (words.length < SHARED) return []
  const read = passages.filter(({ from, about }) => from !== 'diary' || about !== today).map((passage) => {
    const own = tellingWords(`${passage.from === 'diary' ? '' : passage.about} ${passage.text}`)
    return { passage, size: own.length, shared: words.filter(word => own.some(other => isAlike(word, other))) }
  })
  const most = Math.max(COMMON.passages, read.length * COMMON.part)
  const telling = new Set(words.filter(word => read.filter(({ shared }) => shared.includes(word)).length <= most))
  return read
    .map(({ passage, size, shared }, at) => ({ passage, at, size, score: shared.filter(word => telling.has(word)).length }))
    .filter(({ size, score }) => score >= (size > LONG ? SHARED_LONG : SHARED) && score >= words.length * PART)
    .sort((one, other) => other.score - one.score || other.at - one.at)
    .map(({ passage }) => passage)
}
