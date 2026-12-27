/**
 * What the user's words ask for: whether they want work done, or stopped, or say yes to an offer of some.
 *
 * A model that has read a web page, a report or a file can have been talked into a task by what stands there. So from then on the host hands on
 * what it writes to the worker only when the user's own words ask for work ({@link meansWork}), or are a yes ({@link agrees}) to a question that
 * was about work ({@link offersWork}). That is decided here by fixed rules and by no model, because a model is what can be misled.
 *
 * People ask for things in more ways than any rules know. In doubt words are no wish, and that costs one question: the avatar asks whether it
 * should have that done, with the work named in the question, and a yes is enough. The other mistake is the one to avoid, since talk that is taken
 * for a wish lets through what a misled model writes in that one turn. `verify-voice-approval.mjs` holds some hundred sentences of both kinds. A new
 * rule belongs there first, as the sentences that it is for and those that it must not catch.
 *
 * Two questions are answered the other way round, because a mistake in them is harmless: {@link meansStop}, and {@link mayMeanWork}, which only
 * says when finished work is told and when the avatar is left to its memories.
 *
 * The rules are for English, and work on the plain words of a clause as `utteranceWords` gives them: small letters, no signs, "dont" for "don't".
 *
 * Pure.
 *
 * @module talk/wishes
 */

import { spokenDecision, utteranceWords } from './prompt.ts'

/**
 * What may be the wish for some work, or be about some: a yes or no to an offer, words that go on from a wish before them, words that
 * ask, verbs in the form in which one asks for something, the things that work is about, and how it stands. All of it occurs in plain talk
 * as well, where it only costs a memory, or a pause before some news.
 */
const ANSWERS = 'yes yeah yep yup sure ok okay right alright no nope nah'
const BEGINNINGS = ['and', 'also', 'another one', 'one more']
const WISHES = ['please', 'want', 'need', 'should', 'must', 'instead', 'let[’\']?s', 'how about', 'go (?:ahead|for it|on)', 'do (?:it|that|this|them|the)', '(?:can|could|will|would) (?:you|we|i)']
const QUESTIONS = ['what about', 'how (?:many|much)', 'which', 'how (?:is|are|was|were|did) (?:it|that|this|they)', 'any luck']
const VERBS = 'abort add adjust analyse analyze arrange back book build buy call cancel change check clean close commit compare connect continue copy count create cut debug decrease delete deploy design download draft draw edit enable disable export extract figure fill fix format generate give go halt help '
  + 'implement import improve increase install investigate keep kill launch leave link list load mail make merge message move open order organize pause plan play post print pull push put record refactor remind remove rename repair replace reply report research reserve resize restart restore '
  + 'resume revert review rewrite run save scan schedule send set share shrink sort start stop submit summarize switch sync take test text track train transfer translate try turn undo uninstall update upgrade upload use write'
/** What one also asks of whoever one is talking with. */
const ASKING = 'explain find look read search show tell wait watch'
const THINGS = 'app backup branch browser bug card chart code command commit computer crash data database desktop disk document download drive email error feature file folder game job laptop log machine password phone project repo screen '
  + 'script server setting software spreadsheet system tab task terminal tool version voice window work worker'
/** Things that one also speaks of when it is about what an avatar has looked up. */
const PLACES = 'internet page photo picture site video web website'
const STANDING = 'complete done finished news outcome progress ready result results status yet'
const oneOf = (words: string): string => words.split(' ').join('|')
const WORK = new RegExp(`^\\W*(?:${oneOf(ANSWERS)}|${BEGINNINGS.join('|')})\\b|\\b(?:${[...WISHES, ...QUESTIONS].join('|')}|${oneOf(`${VERBS} ${ASKING} ${STANDING}`)}|(?:${oneOf(`${THINGS} ${PLACES}`)})s?)\\b`, 'i')

/**
 * Whether what the user says may be the wish for some work, or be about some. Then nothing remembered comes along with their
 * words, because no work could be handed over beside it, and finished work is told without a pause.
 * @param text - their words.
 * @returns true when in doubt.
 */
export function mayMeanWork(text: string): boolean {
  return WORK.test(text)
}

/** Parts of a page or a document, which are spoken of when they are to be changed. */
const PARTS = 'background banner border box build button caption color colour column contrast corner dashboard design diff docs editor field folder font footer form frame function header heading headline icon label layout login logo margin menu mode padding page panel paragraph preview readme row screenshot setting sidebar slider spacing table template test theme title toggle tooltip typo widget'
/** What of {@link THINGS} is at home as well, or in a story. */
const AT_HOME = 'card computer crash desktop disk document drive game job laptop machine password phone screen system task voice window work worker'
/** What is something to work on only when a verb says what is to be done to it. */
const HANDLED = `${AT_HOME} ${PLACES} avatar change copy date image letter line link list mail message music name note number plan section size sound space text word`
const anyOf = (words: string): string => `(?:${oneOf(words)})s?`
const ON_THE_PC = anyOf(`${THINGS.split(' ').filter(word => !AT_HOME.split(' ').includes(word)).join(' ')} diff docs folder function preview readme screenshot`)
const BUILT = `(?:${ON_THE_PC}|${anyOf(PARTS)})`
const THING = `(?:${BUILT}|${anyOf(HANDLED)})`
/** A thing with what may stand before it, such as "the old phone page". */
const nounOf = (thing: string): string => `(?:\\S+ ){0,6}?${thing}\\b`
const IT = '(?:it|that|this|these|those|them|both|everything|all|(?:the|this|that) (?:\\S+ )?(?:ones?|others?|rest))'
const SOME = '(?!an? (?:bit|little|lot|second|minute|moment)\\b)(?:the|a|an|any|another|each|every|some|more|two|three|all|both|my|our|their|its|his|her|that|this|these|those|\\d+)'
/** How something can be made to look, or be. */
const LOOK = '(?:(?:bigg|small|larg|dark|light|bright|wid|narrow|high|low|tall|short|long|clos|thick|thinn|round|simpl|clean|clear|soft|bold|nic|fast|slow|loud|quiet)er|better|black|white|gr[ae]y|red|green|blue|yellow|orange|purple|pink|brown|bold|italic|cent(?:er|re)d|on the (?:left|right|top|bottom)|in the (?:middle|center|centre))'

/** Verbs that mean work whatever comes after them. */
const TECHNICAL = 'abort add adjust analyse analyze apply attach cache cancel check combine compare configure connect convert create debug delete deploy disable duplicate edit enable ensure extract fix generate implement improve insert inspect install integrate investigate merge migrate modify narrow optimize organize prepare publish reboot rebuild '
  + 'redo reduce refactor regenerate reload remove rename reorder repair replace reproduce rerun reset resize restart restore revert rewrite rotate simplify submit summarize sync tidy translate tweak undo uninstall unify validate verify widen'
/** Verbs of every day, or that are other words as well. They mean work with something that it is done to. */
const EVERYDAY = 'answer align arrange assign book boost bring build bundle buy calculate call capture center centre change clean clear clip close code collect commit compile compose compress copy correct count cover crop cut darken decrease define design download draft draw drop duck empty enlarge erase evaluate examine exclude expand '
  + 'export fill filter finish flip format forward freeze gather group hide highlight import include increase invert kill label launch lighten link list load lock log lower mail mark match measure mention message mirror monitor move mute open order pack paint paste patch pause pin plan play polish post print process produce promote '
  + 'protect pull push raise record recover recreate refine refresh register release render report research reserve restyle resume reuse reverse review round route run save scan schedule select send separate set sharpen share shift ship shorten shrink shuffle sign smooth solve sort speed split store stretch strip style swap switch '
  + 'tag test text tighten toggle track transcribe transfer transform trim turn unlock unzip update upgrade upload use wipe wire wrap write zip'
/** How something is that has been worked on, such as "fixed". */
const DONE = `(?:(?:${`${TECHNICAL} ${EVERYDAY}`.split(' ').map(verb => verb.replace(/[ey]$/, '')).join('|')})\\w?ed|looked (?:at|into)|put (?:in|into|on|back|under|over|next|there)|tried|taken (?:out|off|away)|back|built|cut|done|drawn|gone|going|hidden|made|redone|rewritten|running|sent|set|started|undone|working|written|ready)`

/** What asks for something with a verb, at the beginning of a clause. "Test" and "change" are no verbs before "is" and the like. */
const ASKING_FOR = new RegExp(`^(?:${[
  `(?:${oneOf(TECHNICAL)}) (?!(?:is|are|was|were|has|had|of|me)\\b)`,
  '(?:abort|cancel|commit|deploy|merge|push|redo|restart|revert|undo|(?:clean|tidy|back) up)$',
  `(?:${oneOf(EVERYDAY)})(?: (?:up|down|on|off|out|in))? (?!\\S+ (?:is|are|was|were)\\b)(?:${IT}|${SOME}|if|whether|which|what|why|how|where|${LOOK}|${nounOf(THING)})\\b`,
  `(?:read|find|explain|search|(?:go|walk) through|show(?: me)?|get me) ${nounOf(ON_THE_PC)}|get me the (?:\\S+ )?numbers\\b|show (?!me\\b)${nounOf(THING)}`,
  `take a (?:\\S+ )?look$|(?:(?:have|take) (?:a|another) (?:\\S+ )?)?look (?:into|(?:it|that|this) up|up (?!at\\b)|(?:at|through) (?:it|why|what|how|${nounOf(BUILT)}))\\b`,
  '(?:double check|find out|figure out|figure (?:it|that|this) out|see (?:if|whether|why)|remind me (?:to|at|in|on|about)|get rid of|take care of|deal with|find (?:me |us )?(?:a|an|the|some|another)|go ahead with|start on (?:the|that|this|it)|(?:continue|carry on|go on|pick up) where|pick up (?:the|that|it))\\b',
  `(?:have|get) (?:${IT}|(?:the|my|our) \\S+(?: \\S+){0,3}?)(?: \\S+){0,2}? (?:${DONE}|${LOOK})\\b|have it (?!all\\b)\\S+ ${SOME}\\b|have (?:a|an|another|some) (?:\\S+ ){1,3}(?:made|drawn|written|built|added)\\b|have (?:a|another|one|some|the|your) (?!(?:\\S+ )?(?:look|nice|good|great|safe)\\b)(?:\\S+ ){1,3}(?:${oneOf(`${TECHNICAL} ${EVERYDAY}`)}|look|find|do|make)\\b`,
  `make (?:sure (?!you\\b)|${IT} (?!(?:quick|short|snappy|stop|home|up|out|easy|sound|through|big|count|happen|rain|over|there|here|in|to|on|with|for|and|last|matter)\\b)\\S+|(?:another|one more) one\\b|(?:him|her|them) \\S+ (?:more|less|${LOOK})\\b|${IT}(?: \\S+){0,3}? (?:${LOOK}|${THING}|more|less|work|so|like|look|open|fit)\\b|${SOME}(?: \\S+){0,3}? (?:${LOOK}|${THING})\\b)`,
  `put (?:${IT} (?:back|on|in|into|at|under|over|above|below|next|there|here|to|away|first|last)|${nounOf(THING)})\\b`,
  `take (?:${IT} (?:out|off|away|down|back)|${SOME} (?:\\S+ ){0,3}?(?:${THING}|one))\\b`,
  `(?:take|choose|pick|use) (?:${LOOK}|(?:the|that|this) (?:\\S+ )?(?:one|option|version)|(?:option|number) \\S+)(?: please)?$`,
  `give (?:it|them|these|those|the \\S+|each \\S+|every \\S+) (?:a|an|more|less|another|some|the) (?!(?:rest|break|thought|time|chance)\\b)|give (?!me\\b|us\\b)\\S+ (?:a|an|another|more|less|the) ${nounOf(BUILT)}`,
  `leave (?:${IT}|${nounOf(THING)}) (?:as|like|the way|where|alone|out|untouched)\\b`,
  `keep (?:${IT} (?:as|like|the way|open|${LOOK})|${nounOf(BUILT)}|(?:the|that|this|my|our) (?:\\S+ (?:one|version)|old|new|current|first|same|original|last))\\b`,
  `(?:start|continue|carry on|go on|begin|proceed) (?:with )?${nounOf(THING)}|start ${IT}(?! (?:up|off)\\b)|(?:continue|proceed|start) with ${IT}\\b|(?:wait|hold off) (?:with|on) (?:the|that|this|it)\\b|(?:stop|work on|help me with) ${nounOf(THING)}|work on (?:it|that|this)\\b`,
  `try (?!to\\b|not\\b)(?:${IT}|again|once more|${nounOf(THING)}|with|without)\\b`,
  `go with your |use your (?:best |own )?judge?ment|go (?:with|for) ${nounOf(`(?:${THING}|${LOOK}|version)`)}|(?:go )?back to (?:\\S+ ){0,2}?(?:${BUILT}|${LOOK}|old|previous|original)\\b|switch (?:back |over )?to `,
  `do (?:the )?same (?:thing )?(?:for|on|in|with|to|there|again)\\b|do (?:it|that|this) (?:for|on|in|with) (?:the|all|every|each|both)\\b|do (?:the (?:next|other|rest|first|second|last|things?|job|work|tasks?)|${SOME} ${nounOf(BUILT)})\\b|do (?:(?:them|both|everything|all|(?:that|this) one)(?: (?:of (?:them|it|these|those)|two|three|first|next|now|please|too|as well|at once|one by one))*)$`,
  `back (?:(?:${IT}|the \\S+) up|up (?:${IT}|${SOME}))\\b|let (?:${IT}|the \\S+) run\\b|reply (?:to|with|that) |(?:pass|hand) (?:\\S+ ){0,6}?(?:on|over)\\b`,
  `(?:tell|ask|have|let|get) (?:claude|the worker) |kick (?:off ${SOME}|(?:${IT}|${nounOf(THING)}) off)\\b`,
].join('|')})`)

/** What of that is only a way of speaking, or meant for whoever one is talking with. */
const SPEAKING = new RegExp(`^(?:${[
  '(?:take|put|call|cut|check|try) (?:it|that|this) (?:easy|from|as|this|another|like|in (?:a|other)|out$|a |some)|cut the crap|copy that$|correct me|update on|add to that|look into my|call (?:me|us)',
  '(?:change|finish) (?:the|my|your|that|this) (?:subject|topic|mind|story|sentence|thought|joke|film|movie|book|song|meal|dinner|drink)|send (?:\\S+ )?(?:my|our) (?:love|regards|best)|share (?:a|my|your) (?:secret|story|thought)|make (?:a|an|the|your|my|another) (?:guess|wish|joke|point)',
  'play (?:it )?(?:along|safe|cool|by|dead|the)|play (?:\\S+ ){0,3}(?:game|round)|move (?:on|over|along)|take (?:a|the) (?:\\S+ )?test',
].join('|')})\\b`)

/** What may stand before a wish and changes nothing. */
const LEAD = new RegExp(`^(?:(?:${[
  oneOf('okay ok oh ah um uh hm hmm mm well yes yeah yep yup sure right alright fine good great nice perfect cool super exactly no nope nah and then now but so or first second finally again quickly simply instead always kindly sorry thanks honestly hey hi hello'),
  'next(?! one)|correct(?! (?:it|that|this|the))|all right|thank you|of course|never mind|i think|i guess|i say|id say|i was thinking|at last|one more thing|(?:that|it|this) (?:looks|sounds|is|seems) (?:good|great|nice|perfect|fine|better|right|cool)|(?:looks|sounds) (?:good|great|nice|perfect|fine)|i (?:like|love) (?:it|that|this)',
  `(?:in|on|at|for) (?:the|that|this) (?:(?:\\S+ )?${BUILT}|\\S+(?: \\S+){0,4}?(?= (?:i think|it needs|can|could|we should|you should|please|make|put|use|add) ))`,
].join('|')}) )+`)

/** What a wish begins with. Behind a word like "how" it is none: "how can you fix it". */
const WISHING_WORDS = /(?<!\b(?:how|what|when|where|who|why|that) )\b(?:(?:can|could|cant|couldnt) you|please|(?:i|we|id|wed|would) (?:want|need|like|love|prefer) (?:you|it|him|her|them|claude|the worker) to) /
/** The same at the beginning only. */
const WISHING_FIRST = /^(?:lets|let us|go(?: ahead)?|how about (?:we|you)|try to|(?:dont|do not) forget to|help me|should|(?:it|that) would be (?:nice|good|great|better|cool) if (?:you|we)(?: could)?|(?:is it|would it be) possible to|why (?:dont|not)(?: you| we)?|(?:tell|ask|have|let|get) (?:it|him|her|them)(?: to)?) /
/** One's own plans, advice, and what somebody would do. They ask for work only when they name something to work on. */
const PLANNING = /^(?:(?:i|we) (?:want|need|have) to|(?:i would|id|we would|wed) (?:like|love|prefer) to|(?:we|you|he|she|claude|the worker) (?:should|could|can|may|must|need to|have to)|(?:would|will|wont|wouldnt) (?:you|we)|(?:can|could|cant|couldnt) we) /
const TO_WORK_ON = new RegExp(`\\b${nounOf(`(?:${BUILT}|avatar)`)}|^(?:${oneOf(TECHNICAL)}|make|put|change|move|use) ${IT}\\b|^make (?:him|her) `)
/** Wishes that go on with a verb in "-ing". */
const WISHING_ING = /^(?:would you mind|how about|what about|i suggest) (\S+)ing\b/

/** Wishes without a verb that asks: what one wants to have, how a thing should be, and the same or the next once more. */
const ONES_OWN = `(?:the|this|that|these|those|all|every|each|our|my) `
const WANTED = new RegExp(`^(?:${[
  `(?:(?:i|we) (?:want|need)|(?:i would|id|we would|wed) (?:like|love|prefer|rather have|want)|(?:can|could|may) (?:i|we|you) (?:please )?(?:have|get)) (?:to (?:have|get|see) )?(?!to\\b|you\\b)(?:\\S+ ){0,7}?(?:${BUILT}|${LOOK}|(?<=\\b(?:it|that|this|them|(?:the|my|our)(?: \\S+){1,3}) )${DONE}|(?:${BUILT}|avatar)s? to \\S+)\\b`,
  `(?:how|what) about (?:\\S+ ){0,3}?${LOOK}\\b|(?:can|could) (?:it|that|this|${ONES_OWN}${nounOf(THING)}) be (?:\\S+ ){0,3}?(?:${LOOK}|${DONE})\\b`,
  `(?:it|that|this|they|these|those|${ONES_OWN}${nounOf(THING)}(?: \\S+){0,3}?) (?:needs? to|should|must|has to|have to)(?: (?:all|not|rather))* be (?:\\S+ ){0,3}?(?:${LOOK}|(?!(?:done|going|back|gone|set|working|running|closed|finished|called)\\b)${DONE})\\b`,
  `${ONES_OWN}${nounOf(BUILT)}(?: \\S+){0,3}? (?:needs?|should|must|has to|have to)(?: (?:all|not|rather))* (?!(?:be|have been|to)\\b)|the (?:eyes?|hair|lips?|mouth|face|smile|voice)(?: \\S+){0,2} should (?!be\\b)`,
  `(?:it|that|this|they) needs? (?:(?:a|an|more|less|some|another|the) (?:\\S+ ){0,3}?(?:${BUILT}|space|room|colon|comma|dot|hyphen)|\\S+ing)\\b`,
  `(?:it|that) would be (?:nice|good|great|better|cool) (?:if|to|with) ${nounOf(BUILT)}`,
  `(?:the )?(?:next (?:one|page|file)|other (?:page|file))(?: (?:please|too|as well|now|next))?$`,
  `(?:the )?same (?:thing |change )?(?:for|on|in|with|to) ${nounOf(`(?:${THING}|others?|rest|ones?|them)`)}`,
  `(?:${ONES_OWN}(?:\\S+ ){0,3}?(?:${BUILT}|avatars?|others?|rest)|(?:on|in|for|at|with) ${ONES_OWN}(?:\\S+ ){0,3}?${THING}) (?:too|also|next|as well)(?: please)?$`,
  `(?:a (?:bit|little|lot)|much|slightly|even) (?!better|slower|faster|louder|quieter)${LOOK}(?: please)?$`,
  `(?:(?:a|an|the|in|with|without|on|bit|little|one|${LOOK}|${BUILT}) )*(?:(?!better|slower|faster|louder|quieter)${LOOK}|${BUILT})(?: one)? please$`,
  `(?:never|dont|do not) (?:${oneOf(`${TECHNICAL} ${EVERYDAY}`)}|touch|put|make|take) (?:${nounOf(BUILT)}|anything else|the (?:rest|others?))\\b`,
].join('|')})`)
const WHAT_NEXT = new RegExp(`^(?:and )?(?:now|next) (?:the|that|this|both|all) (?:\\S+ ){0,3}?(?:${BUILT}|(?:on|in|for) the ${THING})$`)
/** Words behind which "fix it" asks, when a recognizer writes no commas. */
const FAULT = /\b(?:broken|wrong|ugly|odd|off|bad|missing|gone|late|slow|small|big|dark|bright|short|long|here|there|again) (?=\S+ (?:it|that|this|them)$)/

/**
 * Whether a clause asks for work.
 * @param clause - its words, as {@link utteranceWords} gives them.
 */
function asksForWork(clause: string): boolean {
  const words = clause.replace(LEAD, '')
  if (SPEAKING.test(words)) return false
  if (WHAT_NEXT.test(clause) || ASKING_FOR.test(words) || WANTED.test(words)) return true
  if (/^(?:can|could) you (?:please )?do (?:it|that|this|so)\b/.test(words)) return true
  const [wish, verb] = WISHING_ING.exec(words) ?? []
  // "make" out of "making", "run" out of "running".
  if (wish !== undefined && verb !== undefined) return [verb, `${verb}e`, verb.slice(0, -1)].some(one => asksForWork(one + words.slice(wish.length)))
  const plan = PLANNING.exec(words)
  if (plan !== null) return TO_WORK_ON.test(words.slice(plan[0].length)) && asksForWork(words.slice(plan[0].length))
  // What comes later is found from there.
  const wished = WISHING_FIRST.exec(words) ?? WISHING_WORDS.exec(words) ?? FAULT.exec(words)
  return wished !== null && asksForWork(words.slice(wished.index + wished[0].length))
}

/** Clauses that tell or ask something. An "and" in them goes on with that. */
const TELLING = /^(?:i|we|he|she|they|you|people|my|his|her|their|who|what|how|when|why|where|which|if|did|do you|does|have you|has|had|is|are|was|were)\b/

/** What people put in anywhere, and what changes nothing in a wish. */
const FILLING = /\b(?:actually|also|just|maybe|perhaps|probably|really|still) /g

/** The clauses of what is said, as their words without {@link FILLING}. Of a list such as "I get up, make coffee, and read" it is only the first. */
function clausesOf(text: string): string[] {
  return text.split(/[.!?…]+(?=\s|$)|\n/).flatMap((sentence) => {
    const parts = sentence.split(/[,;:]+(?=\s|$)|\s[–—-]+\s/).map(part => utteranceWords(part).replace(FILLING, '')).filter(words => words !== '')
    const isList = parts.length > 2 && TELLING.test(parts[0] ?? '') && /^and /.test(parts.at(-1) ?? '')
    return (isList ? parts.slice(0, 1) : parts).flatMap(part => TELLING.test(part.replace(LEAD, '')) ? [part] : [part, ...part.split(/ (?:and|but|so|then) /).slice(1)])
  })
}

/**
 * Whether what the user says is the wish for some work by itself, whatever was said before it. A verb counts only where it asks for something: at the
 * beginning of what is said or of a clause, or after a wish such as "can you". So "take your time" and "that was a good move" are none, nor is what
 * one asks of whoever one is talking with, such as "tell me more". In doubt it is none: then the avatar asks, and a yes to that is enough.
 * @param text - their words.
 */
export function meansWork(text: string): boolean {
  return clausesOf(text).some(asksForWork)
}

/** What the user wants to stop, or somebody they are talking with. */
const STOPPING = /\b(?:stop|cancel|abort|halt|quit|end it|hold it|kill it)\b/i

/**
 * Whether the user's words can be the wish that the work ends. This takes less than {@link meansWork}, since it does no harm and may be urgent.
 * @param text - their words.
 */
export function meansStop(text: string): boolean {
  return STOPPING.test(text)
}

/** How an avatar begins to offer something, or asks how it is to be. */
const OFFERING = /^(?:(?:shall|should|may|can|could) (?:i|we|claude|the worker)|(?:(?:do|would|did) you |you )?(?:want|like|prefer) (?:me|us|claude|the worker) to|(?:is|would) it (?:be )?(?:ok|okay|all right|alright|fine) if (?:i|we)) /
const OFFERED = new RegExp(`^(?:should|shall|must|does|do|(?:do|did|would|so) you (?:want|like|mean|prefer|need)|you (?:want|mean)|want) (?:it|that|this|these|those|them|a|an|any|one|the|my|your|another|more|both) ?(?!(?:\\S+ )?version\\b)(?:\\S+ ){0,5}?(?:${LOOK}|${BUILT}|(?!back\\b)${DONE})\\b`)
/** What it is told to say, such as "have the header fixed". Whatever it is that is to be done there, it is work. */
const TO_HAVE_DONE = new RegExp(`^(?:have|get) (?:\\S+ ){1,8}?(?:${DONE}|put|made|found|read|\\w{3,}ed)\\b`)
/** What an avatar can look at by itself. */
const ON_THE_WEB = /\b(?:look (?:up|(?:it|that|this) up)|web|internet|online|website|weather|news|articles?|(?:open|check|read) (?:\S+ ){0,3}?(?:pages?|sites?))\b/

/**
 * Whether a question of an avatar's was about work, so that a bare yes to it asks for that. "Shall I have the header fixed?" is one, "Shall I tell you how deep it is?" is not.
 * @param question - the sentence that asks.
 * @param before - the one before it, which a mere "Shall I?" is about.
 */
export function offersWork(question: string, before = ''): boolean {
  if (/^(?:(?:so|then|and) )*(?:shall|should) i(?: (?:do|pass) (?:it|that|this|so)(?: on)?)?(?: now)?$/.test(utteranceWords(question)) && /\b(?:passed|handed) (?:\S+ )*?(?:on|over)\b/.test(utteranceWords(before))) return true
  return clausesOf(question).some((clause) => {
    const words = clause.replace(LEAD, '')
    const offer = OFFERING.exec(words)
    if (ON_THE_WEB.test(words)) return false
    if (offer === null) return OFFERED.test(words)
    const work = words.slice(offer[0].length)
    return meansStop(work) || TO_HAVE_DONE.test(work) || asksForWork(work)
  })
}

/** Words that begin with a yes or a no and go on. "No problem" is no such no. */
const LEANING = /^(?:(?:okay|ok|oh|ah|um|uh|hm+|well) )*(?:(yes|yeah|yep|yup)|no(?! (?:problem|worries|doubt))|nope|nah)\b/

/**
 * Whether an answer is a plain yes where the user's words are a no, or the other way round. Words such as "no, keep them" count as well.
 * @param answer - what an avatar makes of their words.
 * @param words - these words.
 */
export function isOpposite(answer: string, words: string): boolean {
  const leaning = LEANING.exec(utteranceWords(words))
  const made = spokenDecision(answer)
  const said = spokenDecision(words) ?? (leaning === null ? undefined : leaning[1] === undefined ? 'no' : 'yes')
  return made !== undefined && said !== undefined && made !== said
}

/** Words with which one agrees, and which say nothing of what to. */
const AGREEING = '(?:yes|yeah|yep|yup|sure|ok|okay|right|alright|all right|of course|definitely|absolutely|exactly|correct|sounds good|go ahead|go for it|go on|do (?:it|that|this|so|them)|(?:please|yes) do|please|you (?:can|may|should))'
const AGREES = new RegExp(`^(?:(?:oh|ah|um|uh|hm+|well) )*${AGREEING}\\b`)

/**
 * Whether what the user says agrees to a question. It counts only right after one.
 * @param text - their words.
 */
export function agrees(text: string): boolean {
  return AGREES.test(utteranceWords(text)) || spokenDecision(text) === 'yes'
}
