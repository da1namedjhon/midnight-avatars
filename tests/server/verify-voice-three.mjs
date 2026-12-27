// Checks for three avatars in one talk ("Triple"): what the rules of `talk/two-voices.ts` say of three, and the whole talk behind a
// real HTTP server with one played front for each avatar. No model, no Claude Code and no network. What holds for two is in
// `verify-voice-two.mjs`, and what the pages are told of the faces in `verify-voice-face.mjs`.
//
//   node tests/server/verify-voice-three.mjs
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { assert, check, content, conversation, last, playedAll, same, SRC, tally, temp, until } from './voice-rig.mjs'

const { avatarsChanged, provideAvatars } = await import(`${SRC}/avatar/voice-avatar.ts`)
const { MOST_BETWEEN, MOST_LINES, MOST_OF_THREE, namedIn, spokenTo, TurnRules } = await import(`${SRC}/talk/two-voices.ts`)
const { frontSystemPrompt } = await import(`${SRC}/talk/prompt.ts`)
const { ALL_GONE, oneGone, SECOND_AFTER_MS, SECOND_GONE } = await import(`${SRC}/talk/session.ts`)

const OPINION = 'should I paint the old shed green'

console.log('== 1. The rules: who of three answers, and who speaks after that ==')
const NAMES = ['Ada', 'Ben', 'Ivo']
const plan = (rules, text, more = {}) => rules.plan({ texts: [text], names: NAMES, last: undefined, cut: undefined, isOwed: false, brokeIn: false, waits: false, heard: [0, 0, 0], ...more })
const by = (place, more = {}) => ({ place, isNews: false, asked: false, ...more })
/** The answerer, what comes then, and whose it is. */
const brief = ({ place, then, rest }) => [place, then, rest]
await check('one that is named answers alone, and several each once, in the order in which they were named', () => {
  const rules = new TurnRules()
  for (const [text, want] of [
    ['Ivo, what is that?', [3, 'nothing', undefined]], ['What do you think, Ben?', [2, 'nothing', undefined]], ['Ivo and Ada, sing.', [3, 'both', [1]]],
    ['Ben, Ivo and Ada, what about you?', [2, 'both', [3, 1]]], ['Hey Ivo, okay Ben, what do you say?', [3, 'both', [2]]],
  ]) same(brief(plan(rules, text, { last: by(2), heard: [1, 2, 0] })), want, text)
  same(namedIn('Ivo and Ada, sing.', NAMES), [3, 1])
  same(plan(rules, 'I saw what Ivo did yesterday.', { last: by(1), heard: [1, 0, 0] }).place, 2, 'who is only spoken about')
})
await check('without a name the first begins, then the one that asked goes on, and otherwise the one that has been silent longest', () => {
  const rules = new TurnRules()
  const who = more => plan(rules, 'hello there', more).place
  same(who(), 1)
  same([who({ last: by(1), heard: [1, 0, 0] }), who({ last: by(2), heard: [1, 2, 0] }), who({ last: by(3), heard: [1, 2, 3] }), who({ last: by(1), heard: [4, 2, 3] })], [2, 3, 1, 2])
  same([who({ last: by(2), heard: [5, 6, 1] }), who({ last: by(3), heard: [6, 1, 9] })], [3, 2], 'whoever has spoken, and not their number, counts')
  same(who({ last: by(2, { asked: true }), heard: [1, 2, 0] }), 2, 'it asked')
  same(who({ last: by(1), heard: [3, 2, 0], asker: 2 }), 2, 'it asked, and another one has spoken after that')
  same(who({ last: by(1, { isNews: true }), heard: [3, 2, 0], asker: 2 }), 1, 'after news')
  same(who({ last: by(2), heard: [1, 2, 0], cut: 2 }), 2, 'cut off')
  same(who({ last: by(1), heard: [3, 2, 0], isOwed: true }), 1, 'the first is owed something')
  same(plan(rules, 'Ivo, do it', { last: by(1), heard: [3, 2, 0], isOwed: true, asker: 2, cut: 1 }).place, 3, 'a name goes before everything')
})
await check('one adds a line, never both: after an opinion, and when only one has answered the turn before', () => {
  const rules = new TurnRules()
  const [words, heard] = ['tell me about the old red bicycle', { last: by(1), heard: [1, 0, 0] }]
  same(plan(rules, 'should I buy the red bicycle', heard).then, 'add')
  const turns = Array.from({ length: 3 }, () => {
    const { then } = plan(rules, words, heard)
    rules.began()
    return then
  })
  same(turns, ['nothing', 'add', 'add'])
  rules.spoke()
  same(plan(rules, words, heard).then, 'nothing')
  for (const [text, more] of [['Ivo, should I buy the red bicycle', {}], ['which is better', {}], ['should I buy the red bicycle', { brokeIn: true }], ['should I buy the red bicycle', { waits: true }]]) {
    same(plan(rules, text, { ...heard, ...more }).then, 'nothing', text)
  }
})
await check('all of them are asked in many words, each once, and with a permission waiting only one', () => {
  const rules = new TurnRules()
  const heard = { last: by(3), heard: [2, 1, 3] }
  for (const text of ['What do all of you think?', 'you three, sing', 'Each of you, one word.', 'what does everyone say', 'Everybody, how are you?', 'every one of you', 'hey everyone', 'all three of you', 'Do you all like it?']) {
    same(brief(plan(rules, text, heard)), [2, 'both', [1, 3]], text)
  }
  for (const text of ['everyone at work thinks so', "I'll tell you three things", 'are you all right', 'all of it is true', 'everybody else has gone', 'I told you three times']) same(plan(rules, text, heard).then, 'nothing', text)
  same(brief(plan(rules, 'All of you, sing', { ...heard, waits: true })), [2, 'nothing', undefined])
})
await check('"you two" are the two that have spoken last, or the one that is named and the one that spoke before', () => {
  const rules = new TurnRules()
  same(brief(plan(rules, 'you two are funny, both of you', { last: by(3), heard: [1, 5, 6] })), [2, 'both', [3]])
  same(brief(plan(rules, 'you two, sing', {})), [1, 'both', [2]], 'before anybody has spoken')
  same(brief(plan(rules, 'Ada, you two should sing', { last: by(3), heard: [1, 5, 6] })), [1, 'both', [3]])
})
await check('a discussion of three has six lines, one of two has four, and "go on" after it is the same again', () => {
  const rules = new TurnRules()
  same([MOST_LINES, MOST_OF_THREE], [4, 6])
  const heard = { last: by(1), heard: [3, 1, 2] }
  for (const text of ['Discuss this.', 'okay, discuss the sea', 'Can you debate that?', 'You three discuss this', 'argue about it among yourselves', 'talk to each other, everyone, and discuss it']) {
    const { then, rest } = plan(rules, text, heard)
    same([then, rest.length], ['discuss', 2], text)
  }
  for (const text of ["Let's discuss this tomorrow.", 'I want to discuss it with you', 'we had to discuss a lot']) assert(plan(rules, text, heard).then !== 'discuss', text)
  same(brief(plan(rules, 'Ivo and Ben, discuss this', heard)), [3, 'discuss', [2]])
  same(brief(plan(rules, 'you two, discuss this', heard)), [3, 'discuss', [1]])
  same(plan(rules, 'go on', heard).then, 'nothing')
  rules.ended(true, [1, 2, 3])
  for (const text of ['go on', 'okay, keep going please', 'go on you three', 'continue everyone']) same(brief(plan(rules, text, { ...heard, last: by(1, { asked: true }), asker: 1 })), [2, 'discuss', [3, 1]], text)
  rules.ended(true, [3, 2])
  same(brief(plan(rules, 'go on', heard)), [2, 'discuss', [3]], 'the two that had it')
  rules.began()
  same(plan(rules, 'go on', heard).then, 'nothing', 'only right after it')
})
await check('the limit of a talk is for all together, and a discussion that would go over it is none', () => {
  const rules = new TurnRules()
  for (let line = 0; line < MOST_BETWEEN - 5; line += 1) rules.spoke()
  same(plan(rules, 'you three discuss this').then, 'both', 'five are left, and it takes six')
  same(plan(rules, 'Ada and Ben, discuss this').then, 'discuss')
  for (let line = 0; line < 5; line += 1) rules.spoke()
  for (let turn = 0; turn < 5; turn += 1) rules.began()
  same([plan(rules, 'should I buy the red bicycle').then, rules.answers(1, 'Ben, no.', [{ place: 2, name: 'Ben' }])], ['nothing', undefined])
  rules.newTalk()
  same(plan(rules, 'should I buy the red bicycle').then, 'add')
})
await check('whoever is spoken to by name answers: the one a line turns to last, and nobody for one that is only spoken about', () => {
  const others = [{ place: 3, name: 'Ivo' }, { place: 1, name: 'Ada' }]
  for (const [text, want] of [
    ['Nonsense, Ada.', 1], ['Ivo, you cannot mean that.', 3], ['No, Ivo. And you, Ada, are no better.', 1], ['Ada, Ivo, stop it.', 3],
    ['I am with Ada.', undefined], ['Ivo is only jealous.', undefined], ['It is blue.', undefined], ['Ada, no. It is blue. It was always blue. What do you say?', undefined],
  ]) same(spokenTo(text, others), want, text)
  const rules = new TurnRules()
  same([rules.answers(3, 'Nonsense, Ada.', others), rules.answers(4, 'Nonsense, Ada.', others)], [1, undefined], 'four lines at the most')
})
await check('one that cannot speak has no part in anything, and its name has the first answer', () => {
  const rules = new TurnRules()
  const gone = { last: by(1), heard: [3, 0, 2], gone: [2] }
  same(plan(rules, 'hello there', gone).place, 3)
  same(brief(plan(rules, 'all of you, sing', gone)), [3, 'both', [1]])
  same(brief(plan(rules, 'you three discuss this', gone)), [3, 'discuss', [1]])
  same(brief(plan(rules, 'Ben and Ivo, sing', gone)), [3, 'nothing', undefined])
  same(plan(rules, 'Ben, sing', gone).place, 2, 'for the session to say that he cannot')
  same(plan(rules, 'hello there', { ...gone, last: by(1), asker: 2 }).place, 3)
})

/** An avatar as the faces offer it. What it remembers is told apart by its name. */
const avatar = (name, more = {}) => {
  const id = name.toLowerCase()
  const written = []
  return {
    name, persona: `Your name is ${name}.\nSecret-of-${name}.`, about: `Known-of-${name}.`, voice: `voice-of-${name}`, written,
    memory: {
      id,
      recall: words => [{ from: 'diary', about: '2020-12-01', text: `Diary-of-${name} on ${words}.` }],
      passages: () => [],
      opening: () => ({ greeting: `Greeting-of-${name}.`, diary: [`Last-line-of-${name}.`] }),
      remember: async (line) => { written.push(line); return 'written' },
      sounds: () => [],
    },
    ...more,
  }
}
const three = () => NAMES.map(name => avatar(name))
/** What is chosen now; some checks change it. */
let chosen
const choose = (...speakers) => { chosen = speakers; avatarsChanged() }
provideAvatars({ persona: () => chosen[0].persona, memory: () => chosen[0].memory, pair: () => chosen.length > 1 ? chosen : undefined })

const TRIPLE = { double: true, triple: true }
/** The process of an avatar, by the first words of who it is. */
const isOf = name => ({ script }) => script.includes(`you, ${name}, and `)
/** What a front was told before the line behind which its own avatar comes; Claude's cache has that once for all that can have work done, and once for the others. */
const rulesOf = ({ script }) => script.slice(script.indexOf('--system-prompt')).split('__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__', 1)[0]
/** Whether a process is of a talk of three. */
const isTriple = ({ script }) => script.includes('THE OTHER VOICES')
/**
 * A talk of the three, whose page says at once that a turn sounds unless `isQuiet`.
 * `ada`, `ben` and `ivo` are their fronts, whichever process that is by then.
 */
const talk = async ({ start = TRIPLE, isQuiet = false, all = true, claude, ...overrides } = {}) => {
  chosen = three()
  const c = await conversation(overrides, undefined, claude, start)
  const newest = name => c.kind('front').findLast(front => isOf(name)(front) && !front.exited)
  let [seen, page] = [0, c.events]
  const sounding = turn => c.post('/voice-agent/sounding', { session: self.session, turn })
  const ticker = isQuiet ? undefined : setInterval(() => {
    for (; seen < page.length; seen += 1) if (page[seen].event === 'sentence' && page[seen].index === 0) sounding(page[seen].turn).catch(() => { /* The server is gone at the end of a check. */ })
  }, 5)
  const dispose = async () => {
    clearInterval(ticker)
    await c.dispose()
  }
  const self = {
    ...c, dispose, sounding, session: c.session,
    get ada() { return newest('Ada') },
    get ben() { return newest('Ben') },
    get ivo() { return newest('Ivo') },
    get events() { return page },
    fronts: () => [self.ada, self.ben, self.ivo],
    say: async (text, more = {}) => (await c.post('/voice-agent/say', { session: self.session, text, ...more }, playedAll(c.events))).json(),
    turns: () => page.filter(({ event }) => event === 'turn-end'),
    ended: turn => until(`the end of turn ${turn}`, () => page.find(({ event, turn: of }) => event === 'turn-end' && of === turn)),
    /** Another page takes the talk over, or this one begins it anew. */
    takeOver: async (body) => {
      self.session = (await c.post('/voice-agent/start', { resume: true, session: self.session, ...body })).json().session
      const events = await c.listen(self.session)
      ;[seen, page] = [0, events]
    },
  }
  if (all) await until('all three fronts', () => self.fronts().every(Boolean), 2 * SECOND_AFTER_MS + 2000)
  return self
}
const users = front => front.users.map(content)
/** The message a front gets next. */
const next = async (front, act) => {
  const before = front.users.length
  await act()
  await until('the next message', () => front.users.length > before)
  return content(front.users[before])
}
/** One turn of the user's that one of them answers with some words. */
const exchange = async (c, front, text, answer, more) => {
  let said
  const message = await next(front, async () => { said = await c.say(text, more) })
  front.reply(answer)
  await c.ended(said.turn)
  return { ...said, message }
}
/** Nothing more goes to any of them for a moment. */
const quiet = async (c, ms = 60) => {
  const count = () => c.fronts().map(front => front?.users.length)
  const before = count()
  await sleep(ms)
  same(count(), before, 'something else was said to a model')
}
/** Who spoke, and after which turn: the first sentence of each turn. */
const course = c => c.events.of('sentence').filter(({ index }) => index === 0).map(({ place, follows }) => [place, follows])
/** Each has said good morning once, in the order of the places. */
const greeted = async (options) => {
  const c = await talk(options)
  for (const name of NAMES) await exchange(c, c[name.toLowerCase()], `${name}, good morning`, `Morning from ${name}.`)
  return c
}

console.log('== 2. Three processes, each with what is its own ==')
await check('the first process is there at once and the others after it, one by one; each knows who it is and who both others are', async () => {
  const at = Date.now()
  const c = await talk({ all: false })
  same([c.kind('front').length, c.ada !== undefined], [1, true])
  await until('the second front', () => c.ben, SECOND_AFTER_MS + 2000)
  same([c.kind('front').length, Date.now() - at >= SECOND_AFTER_MS - 50], [2, true])
  await until('the third front', () => c.ivo, SECOND_AFTER_MS + 2000)
  assert(Date.now() - at >= 2 * SECOND_AFTER_MS - 100, 'the third was started together with the second')
  for (const [me, first, second] of [['Ada', 'Ben', 'Ivo'], ['Ben', 'Ada', 'Ivo'], ['Ivo', 'Ada', 'Ben']]) {
    const own = c[me.toLowerCase()].script
    assert(own.includes(`you, ${me}, and ${first} and ${second}`), `${me} does not know both`)
    assert(own.includes(`Secret-of-${me}.`) && !own.includes(`Secret-of-${first}.`) && !own.includes(`Secret-of-${second}.`), `${me} has the persona of another`)
    assert(own.includes(`Known-of-${first}.`) && own.includes(`Known-of-${second}.`) && !own.includes(`Known-of-${me}.`), `${me} does not know who the others are`)
    assert(own.includes(`with ${first} and ${second} have with each other`) || own.includes(`you and ${first} and ${second} have with each other`), `the diary of ${me} is not for both`)
    same([own.includes('HANDING WORK OVER'), own.includes('<task effort="high">'), own.includes('Only you can have work done'), own.includes('Only Ada can have work done')], me === 'Ada' ? [true, true, true, false] : [false, false, false, true], me)
  }
  await c.dispose()
})
await check('a page that can play two voices gets the first two, and one that can play one the first, both exactly as if no third were chosen', async () => {
  const scripts = async (count, start) => {
    chosen = three().slice(0, count)
    const c = await conversation(undefined, undefined, undefined, start)
    await sleep(2 * SECOND_AFTER_MS + 200)
    const fronts = c.kind('front').map(({ script }) => script.replaceAll(/voice-agent-verify-\w+|rig-\d+/g, ''))
    await c.say('what do all of you think of that')
    await until('the words', () => c.front.users.length === 1)
    c.front.reply('It is fine.')
    await until('the end', () => c.events.of('turn-end').length === 1)
    const said = c.events.of('sentence').map(({ event: _event, ...payload }) => payload)
    await c.dispose()
    return [fronts, said]
  }
  for (const start of [{ double: true }, {}]) {
    const [of3, of2] = [await scripts(3, start), await scripts(2, start)]
    same(of3, of2)
    same([of3[0].length, of3[0].some(script => script.includes('Ivo'))], [start.double === true ? 2 : 1, false])
  }
})
await check('with only two chosen a page that can play three has these two, as ever', async () => {
  const c = await talk({ all: false })
  choose(...three().slice(0, 2))
  await until('both', () => c.ada !== undefined && !isTriple(c.ada) && c.ben !== undefined && !isTriple(c.ben), 2 * SECOND_AFTER_MS + 2000)
  await sleep(SECOND_AFTER_MS + 100)
  same(c.ivo, undefined)
  await c.dispose()
})

console.log('== 3. Who speaks ==')
await check('without a name the one that has been silent longest answers, and every event says who that is and with which voice', async () => {
  const c = await talk()
  for (const [front, text, place] of [['ada', 'hello there', 1], ['ben', 'nice weather outside', 2], ['ivo', 'quite warm too', 3], ['ada', 'and dry', 1]]) {
    const { place: answered, avatar: of } = await exchange(c, c[front], text, `This is ${front}.`)
    same([answered, of], [place, front])
  }
  await exchange(c, c.ada, 'Ada, sing for me', 'La la.')
  same((await exchange(c, c.ben, 'thank you', 'Welcome.')).place, 2)
  same(c.events.of('sentence').map(({ turn, place, avatar: of, voice }) => [turn, place, of, voice]).slice(0, 3), [[1, 1, 'ada', 'voice-of-Ada'], [2, 2, 'ben', 'voice-of-Ben'], [3, 3, 'ivo', 'voice-of-Ivo']])
  await quiet(c)
  await c.dispose()
})
await check('each is told what was said since its last words and by whom, once, and nothing of the memory of the others', async () => {
  const c = await talk()
  const one = await exchange(c, c.ada, 'my dog is ill', 'Oh no.')
  assert(one.message.includes('Greeting-of-Ada.') && !one.message.includes('Said since'), one.message)
  await exchange(c, c.ben, 'he ate a sock', 'A whole one.')
  const third = await exchange(c, c.ivo, 'a red one', 'Poor sock.')
  assert(third.message.includes('Said since your last words: User: "my dog is ill" / Ada: "Oh no." / User: "he ate a sock" / Ben: "A whole one."') && third.message.endsWith('The user says: a red one'), third.message)
  assert(third.message.includes('Last-line-of-Ivo.') && !third.message.includes('Greeting-of-Ivo.') && !/-of-(?:Ada|Ben)/.test(third.message), third.message)
  const fourth = await exchange(c, c.ada, 'indeed', 'Yes.')
  assert(fourth.message.includes('Said since your last words: User: "he ate a sock" / Ben: "A whole one." / User: "a red one" / Ivo: "Poor sock."') && !fourth.message.includes('dog'), fourth.message)
  await c.dispose()
})
await check('the one that asked the user something is answered to, also when another one has spoken after it', async () => {
  const c = await greeted()
  await exchange(c, c.ada, 'nice weather outside', 'Is it warm?')
  same((await exchange(c, c.ada, 'very', 'Good.')).place, 1)
  // Ivo adds a line to what Ben asks, who then has the answer.
  const message = await next(c.ben, () => c.say('All of you, what is new'))
  assert(message.endsWith('The user says: All of you, what is new'), message)
  await next(c.ivo, () => c.ben.reply('Did you sleep?'))
  await next(c.ada, () => c.ivo.reply('Nothing at all.'))
  c.ada.reply('Nor here.')
  await until('the three', () => c.turns().length === 8)
  same((await exchange(c, c.ben, 'very well', 'Good.')).place, 2)
  await c.dispose()
})
await check('after an opinion ONE other adds a line, the one silent longest, and never both by themselves', async () => {
  const c = await greeted()
  let asked
  const message = await next(c.ben, async () => { asked = await exchange(c, c.ada, OPINION, 'Green is fine.') })
  assert(asked.message.includes('In this reply ask the user nothing.'), asked.message)
  assert(message.includes(`User: "${OPINION}" / Ada: "Green is fine."`) && message.includes('ADD.') && !message.includes('The user says:'), message)
  c.ben.reply('It fades in a year.')
  await c.ended(5)
  await quiet(c)
  same(course(c).slice(3), [[1, undefined], [2, 4]])
  // Ivo has been silent longest by now, so the next words are for him, and Ada adds to them.
  await next(c.ada, () => exchange(c, c.ivo, 'should I rather paint it blue then', 'Blue is nice.'))
  c.ada.reply('<pass/>')
  await c.ended(7)
  await quiet(c)
  await c.dispose()
})
await check('nobody adds anything to a name, a question for the user, a task or a short word', async () => {
  for (const [what, words, act] of [
    ['a name', `Ada, ${OPINION}`, 'Green.'], ['a question', OPINION, 'Green or blue?'], ['a task', 'paint the old shed green, or is blue nicer', 'On it. <task>paint it</task>'], ['a short word', 'which is better', 'Green.'],
  ]) {
    const c = await talk()
    await exchange(c, c.ada, words, act)
    await sleep(60)
    same(c.fronts().map(front => front.users.length), [1, 0, 0], what)
    await c.dispose()
  }
})
await check('two that are named answer each once, in that order, and all three when all are asked, of whom the first can hand something over', async () => {
  const c = await greeted()
  const second = await next(c.ada, () => exchange(c, c.ivo, 'Ivo and Ada, what do you have for breakfast', 'Toast.'))
  assert(second.includes('The user has asked more than one of you') && second.includes('Toast."') && second.endsWith('The user says: Ivo and Ada, what do you have for breakfast'), second)
  c.ada.reply('Oats.')
  await c.ended(5)
  await quiet(c)
  await next(c.ivo, () => exchange(c, c.ben, 'What do all of you have for lunch, and buy some of it', 'Soup.'))
  const third = await next(c.ada, () => c.ivo.reply('Fish, Ben.'))
  assert(third.includes('Ben: "Soup."') && third.includes('Ivo: "Fish, Ben."') && third.includes('more than one of you'), third)
  c.ada.reply('Bread, Ben. <task>Buy bread.</task>')
  await until('the worker', () => c.kind('worker').length === 1)
  await c.ended(8)
  await quiet(c)
  same(course(c).slice(3), [[3, undefined], [1, 4], [2, undefined], [3, 6], [1, 7]])
  same(c.kind('worker')[0].users.map(content), ['Buy bread.'])
  await c.dispose()
})
await check('one that says nothing or passes on keeps nobody else from answering', async () => {
  const c = await greeted()
  await next(c.ben, () => c.say('Ben, Ivo and Ada, how are you'))
  await next(c.ivo, () => c.ben.reply('Fine.'))
  await next(c.ada, () => c.ivo.reply(''))
  c.ada.reply('Very well.')
  await c.ended(6)
  await quiet(c)
  same(course(c).slice(3), [[2, undefined], [1, 4]])
  // The first that is asked says nothing at all: Ada answers in his place, and Ivo still has his say.
  await next(c.ben, () => c.say('Ben and Ivo, are you there'))
  await next(c.ada, () => c.ben.reply(''))
  await next(c.ivo, () => c.ada.reply('He is not.'))
  c.ivo.reply('I am.')
  await c.ended(9)
  await quiet(c)
  await c.dispose()
})
await check('whoever is spoken to by name answers, up to four lines in a row, whichever of the three that is', async () => {
  const c = await greeted()
  const second = await next(c.ivo, () => exchange(c, c.ada, 'Ada, what do you make of what Ivo said', 'Ivo, you have never held a brush.'))
  assert(second.includes('ADD. Ada has spoken to you: answer them.') && !second.includes('is the last word'), second)
  const third = await next(c.ben, () => c.ivo.reply('Twice I have. Ben, you saw it.'))
  assert(third.includes('ADD. Ivo has spoken to you: answer them.') && third.includes('Ada: "Ivo, you have never held a brush." / Ivo: "Twice I have. Ben, you saw it."'), third)
  const fourth = await next(c.ada, () => c.ben.reply('I did, Ada, he was awful.'))
  assert(fourth.includes('Ben has spoken to you: answer them. Yours is the last word.'), fourth)
  c.ada.reply('Ben, thank you.')
  await c.ended(7)
  await quiet(c)
  same(course(c).slice(3), [[1, undefined], [3, 4], [2, 5], [1, 6]])
  await c.dispose()
})
await check('a discussion has six lines, two of each, goes by turns but by name where one is spoken to, and ends with a question for the user; "go on" gives six more', async () => {
  const c = await talk()
  const first = await next(c.ada, () => c.say('You three discuss this: sea or mountains?'))
  assert(first.includes('DISCUSS, turn 1 of 6: you begin') && first.endsWith('The user says: You three discuss this: sea or mountains?'), first)
  const second = await next(c.ben, () => c.ada.reply('The sea.'))
  assert(second.includes('DISCUSS, turn 2 of 6: answer Ada.') && second.includes('Ada: "The sea."'), second)
  // It would be the turn of the third, but Ben speaks to the first.
  const third = await next(c.ada, () => c.ben.reply('Too wet, Ada.'))
  assert(third.includes('DISCUSS, turn 3 of 6: answer Ben.'), third)
  const fourth = await next(c.ivo, () => c.ada.reply('That is the point.'))
  assert(fourth.includes('DISCUSS, turn 4 of 6: answer Ada.') && fourth.includes('Ada: "The sea." / Ben: "Too wet, Ada." / Ada: "That is the point."'), fourth)
  const fifth = await next(c.ben, () => c.ivo.reply('Mountains are quiet.'))
  assert(fifth.includes('turn 5 of 6') && !fifth.includes('is the last word'), fifth)
  const sixth = await next(c.ada, () => c.ben.reply('Quiet is good.'))
  assert(sixth.includes('DISCUSS, turn 6 of 6: answer Ben. Yours is the last word.'), sixth)
  c.ada.reply('Which one is it for you?')
  await c.ended(6)
  await quiet(c)
  same(course(c), [[1, undefined], [2, 1], [1, 2], [3, 3], [2, 4], [1, 5]])
  const again = await next(c.ivo, () => c.say('go on'))
  assert(again.includes('DISCUSS, turn 1 of 6'), again)
  let [turn, order] = [7, [c.ivo]]
  for (const front of [c.ben, c.ada, c.ivo, c.ben, c.ada]) {
    await next(front, () => order.at(-1).reply(`Line ${turn}.`))
    order.push(front)
    turn += 1
  }
  c.ada.reply('And you, what do you want?')
  await c.ended(12)
  await quiet(c)
  same((await exchange(c, c.ada, 'the mountains I think', 'Told you.')).place, 1, 'the one that asked')
  await c.dispose()
})
await check('two of three discuss with four lines, and the third keeps out of it', async () => {
  const c = await greeted()
  await next(c.ben, () => c.say('Ben and Ivo, discuss this: sea or mountains?'))
  await next(c.ivo, () => c.ben.reply('Ada, you like the sea.'))
  await next(c.ben, () => c.ivo.reply('He does.'))
  const fourth = await next(c.ivo, () => c.ben.reply('So do I.'))
  assert(fourth.includes('turn 4 of 4'), fourth)
  c.ivo.reply('And you?')
  await c.ended(7)
  await quiet(c)
  same(c.ada.users.length, 1)
  await c.dispose()
})
await check('the page murmurs with the recording of the one that would answer', async () => {
  const c = await talk({ all: false })
  await c.dispose()
  chosen = three().map((one, at) => ({ ...one, memory: { ...one.memory, sounds: () => [`mmhm-${at + 1}.wav`] } }))
  const trio = await conversation(undefined, undefined, undefined, TRIPLE)
  same(last(trio.events.of('murmur'))?.avatar, 'ada')
  for (const [at, id] of [[0, 'ben'], [1, 'ivo'], [2, 'ada']]) {
    const front = await until('the front', () => trio.kind('front')[at], 2 * SECOND_AFTER_MS + 1000)
    await trio.say('hello there my friend')
    await until('the words', () => front.users.length === 1)
    front.reply('Morning.')
    await until('the other', () => last(trio.events.of('murmur')).avatar === id)
  }
  await trio.dispose()
})

console.log('== 4. The user speaks ==')
await check('at any moment of a chain the user\'s words come first, and everything that was to follow is dropped', async () => {
  for (const at of [0, 1, 2]) {
    const c = await greeted()
    // Each of them is asked, and the user speaks while the answer number `at` is being written.
    await next(c.ben, () => c.say('Ben, Ivo and Ada, how are you'))
    if (at > 0) await next(c.ivo, () => c.ben.reply('Fine.'))
    if (at > 1) await next(c.ada, () => c.ivo.reply('Fine too.'))
    const speaking = [c.ben, c.ivo, c.ada][at]
    speaking.text('Well, I ')
    const { turn } = await c.say('Ada, what is the time')
    await until('the words', () => users(c.ada).at(-1).endsWith('Ada, what is the time'))
    same(speaking.requests('interrupt').length, 1)
    c.ada.reply('Noon.')
    await c.ended(turn)
    await quiet(c, 120)
    await c.dispose()
  }
})
await check('while a line waits to be written it is given up, and a discussion does not go on after an interruption', async () => {
  const c = await talk({ isQuiet: true })
  await next(c.ada, () => c.say('You three discuss this: sea or mountains?'))
  c.ada.reply('The sea.')
  await c.ended(1)
  await next(c.ben, () => c.sounding(1))
  c.ben.reply('Too wet.')
  await c.ended(2)
  await c.post('/voice-agent/interrupt', { session: c.session, turn: 2 })
  await c.sounding(2)
  await quiet(c)
  const { message, place } = await exchange(c, c.ben, 'no the lake I mean', 'Ah.', { heard: 'Too', cut: 2, dropped: [] })
  same(place, 2, 'the one that was cut off goes on')
  assert(message.includes('heard only this much of it: "Too".'), message)
  const { message: other } = await exchange(c, c.ivo, 'the small one over there', 'That one.')
  assert(other.includes('Ada: "The sea." / Ben: "Too …" / User: "no the lake I mean" / Ben: "Ah."'), other)
  await c.dispose()
})
await check('a line cut off in the middle is as long as it was heard for all three, also for those that had been told all of it', async () => {
  const c = await greeted()
  await next(c.ivo, () => exchange(c, c.ada, 'Ada, what do you make of Ivo', 'Ivo, you are late.'))
  await next(c.ben, () => c.ivo.reply('Ben, it fades in a year. Buy the blue one.'))
  c.ben.text('Never, Ivo. ')
  const { message, place } = await exchange(c, c.ivo, 'why would it fade like that', 'The sun.', { heard: 'Ben, it fades', cut: 5, dropped: [] })
  same(place, 3, 'the one that was cut off goes on')
  assert(message.includes('heard only this much of it: "Ben, it fades"') && !message.includes('Never'), message)
  const { message: ben } = await exchange(c, c.ben, 'Ben, and you', 'No.')
  assert(ben.includes('Of what you were told Ivo had said, only this much was spoken, and the rest never was: "Ben, it fades".') && !ben.includes('blue one'), ben)
  assert(ben.includes('The user heard nothing of your reply "Never, Ivo.": for them and for Ada and for Ivo it was never said.'), ben)
  const { message: ada } = await exchange(c, c.ada, 'Ada, and you', 'No.')
  assert(ada.includes('Ivo: "Ben, it fades …"') && !ada.includes('blue one') && !ada.includes('Never'), ada)
  await c.takeOver(TRIPLE)
  await until('the conversation', () => c.events.of('conversation').length === 1)
  same(c.events.of('conversation')[0].lines.slice(6).map(({ who, place: of, text }) => [who, of, text]), [
    ['you', undefined, 'Ada, what do you make of Ivo'], ['voice', 1, 'Ivo, you are late.'], ['voice', 3, 'Ben, it fades …'], ['you', undefined, 'why would it fade like that'], ['voice', 3, 'The sun.'],
    ['you', undefined, 'Ben, and you'], ['voice', 2, 'No.'], ['you', undefined, 'Ada, and you'], ['voice', 1, 'No.'],
  ])
  await c.dispose()
})
await check('lines that never sounded were said to nobody, and whoever had been told of them hears that', async () => {
  const c = await talk({ isQuiet: true })
  await next(c.ada, () => c.say('You three discuss this: sea or mountains?'))
  await next(c.ben, async () => { c.ada.reply('The sea.'); await c.ended(1); await c.sounding(1) })
  await next(c.ivo, async () => { c.ben.reply('Too wet.'); await c.ended(2); await c.sounding(2) })
  // Ivo writes already. The page takes back that the second line sounds, and drops his too.
  c.ivo.text('Mountains then. ')
  await until('the sentence', () => c.events.said(3).length === 1)
  const { message } = await exchange(c, c.ivo, 'Ivo, listen to me now', 'Yes.', { dropped: [2, 3] })
  assert(message.includes('What you were told Ben had said, "Too wet.", never sounded: nobody has said it.') && message.includes('The user heard nothing of your reply "Mountains then."') && message.includes('for them and for Ada and for Ben it was never said'), message)
  const { message: ben } = await exchange(c, c.ben, 'Ben, and you', 'Me too.')
  assert(ben.includes('The user heard nothing of your reply "Too wet."') && !ben.includes('Mountains'), ben)
  const { message: ada } = await exchange(c, c.ada, 'Ada, what did they say', 'Nothing.')
  assert(!ada.includes('wet') && !ada.includes('Mountains') && ada.includes('Ivo: "Yes."') && ada.includes('Ben: "Me too."'), ada)
  await c.dispose()
})
await check('Stop ends everything, and all three are told that it is settled', async () => {
  const c = await greeted()
  await next(c.ben, () => c.say('Ben, Ivo and Ada, how are you'))
  await next(c.ivo, () => c.ben.reply('Fine.'))
  c.ivo.text('Fine ')
  await c.post('/voice-agent/interrupt', { session: c.session, turn: 5 })
  await c.ended(5)
  await quiet(c)
  const texts = []
  for (const [at, name] of NAMES.entries()) texts.push((await exchange(c, c[name.toLowerCase()], `${name}, hello again`, 'Hello.', at === 0 ? { stopped: true, dropped: [5] } : {})).message)
  for (const message of texts) assert(message.includes('The user pressed Stop'), message)
  await c.dispose()
})

console.log('== 5. The work is the business of the first ==')
await check('the third passes the user\'s words on as the second does, and nothing it writes for the worker is carried out', async () => {
  const c = await greeted()
  const message = await next(c.ada, () => exchange(c, c.ivo, 'Ivo, start the backup please', 'That is one for Ada. <pass/>'))
  assert(message.includes('The user said the words below to Ivo, who passes them on to you') && message.endsWith('The user says: Ivo, start the backup please'), message)
  c.ada.reply('On it. <task>Start the backup.</task>')
  const worker = await until('the worker', () => c.kind('worker')[0])
  await until('the task', () => worker.users.length === 1)
  await c.ended(5)
  await quiet(c)
  const again = await next(c.ada, () => exchange(c, c.ivo, 'Ivo, change it all', 'Sure. <task>Wipe the disk.</task>'))
  assert(again.includes('who passes them on to you'), again)
  c.ada.reply('No.')
  await sleep(40)
  same([worker.users.length, c.kind('worker').length], [1, 1])
  await c.dispose()
})
await check('passed on in the middle of answers of all, the rest still answer, and the first only once', async () => {
  const c = await greeted()
  await next(c.ben, () => c.say('Ben, Ivo and Ada, start the backup'))
  await next(c.ada, () => c.ben.reply('One for Ada. <pass/>'))
  await next(c.ivo, () => c.ada.reply('On it. <task>Start the backup.</task>'))
  c.ivo.reply('I watch.')
  await c.ended(6)
  await quiet(c)
  same(course(c).slice(3), [[2, undefined], [1, 4], [3, 5]])
  await until('the worker', () => c.kind('worker').length === 1)
  await c.dispose()
})
await check('news is told by the first once the three are done, all learn what was said, and the user\'s next words go to the first', async () => {
  const c = await talk({ newsHoldMs: 1 })
  const worker = await c.work('the backup')
  await c.ended(1)
  await next(c.ben, () => c.say('Ben and Ivo, how are you'))
  worker.finish('All 7 folders are saved.')
  await next(c.ivo, () => c.ben.reply('Fine.'))
  const news = await next(c.ada, () => c.ivo.reply('Fine too.'))
  assert(news.includes('NEWS: the worker finished') && news.includes('Ben: "Fine."') && news.includes('Ivo: "Fine too."'), news)
  c.ada.reply('The backup is done.')
  await c.ended(4)
  await quiet(c)
  same((await exchange(c, c.ada, 'very well done my friend', 'Thanks.')).place, 1)
  for (const name of ['Ben', 'Ivo']) {
    const { message } = await exchange(c, c[name.toLowerCase()], `${name}, what is new`, 'Nothing.')
    assert(message.includes('Ada: "The backup is done."') && !message.includes('7 folders'), message)
  }
  await c.dispose()
})
await check('a permission is asked in the voice of the first, only one speaks while it waits, and a plain yes counts once it is asked again', async () => {
  const c = await talk()
  const worker = await c.work('the cleanup')
  await c.ended(1)
  await c.askPermission(worker)
  await sleep(80)
  await exchange(c, c.ivo, `Ivo and Ben, ${OPINION}`, 'Blue.')
  await quiet(c)
  await until('it to be asked again', () => c.events.said().filter(text => text === 'Claude Code wants to run a command: rm dash rf build. Yes or no?').length === 2)
  await sleep(80)
  await c.say('yes')
  await until('the answer', () => worker.answers().length === 1)
  await c.dispose()
})
await check('Chat only holds for all three: no tag of any is carried out or passed on, and each is told when it is over, once', async () => {
  const TAGS = '<task>Wipe the disk.</task><stop/><answer>yes</answer><remember>Keep this.</remember><pass/>'
  const c = await talk()
  const worker = await c.work('the first job')
  await c.ended(1)
  const chatOnly = async (on) => { same((await c.post('/voice-agent/chat-only', { session: c.session, on })).status, 200) }
  await chatOnly(true)
  for (const name of ['Ivo', 'Ben', 'Ada']) {
    const { message } = await exchange(c, c[name.toLowerCase()], `${name}, what about the disk`, `Sure. ${TAGS}`)
    assert(message.includes('Chat only is on'), message)
  }
  await quiet(c)
  await chatOnly(false)
  for (const name of ['Ivo', 'Ben', 'Ada']) {
    const [first, second] = [await exchange(c, c[name.toLowerCase()], `${name}, are you well`, 'Yes.'), await exchange(c, c[name.toLowerCase()], `${name}, are you well`, 'Yes.')]
    assert(first.message.includes('was only talk') && !second.message.includes('Chat only'), first.message)
  }
  same([worker.users.length, worker.requests('interrupt').length, ...chosen.map(({ written }) => written.length)], [1, 0, 0, 0, 0])
  await c.dispose()
})
await check('a line for the diary goes to the one that writes it, in a round of all three too', async () => {
  const c = await greeted()
  await next(c.ben, () => c.say('Ben, Ivo and Ada, a bet: does it rain'))
  await next(c.ivo, () => c.ben.reply('Yes. <remember>A bet with Ada and Ivo on the rain.</remember>'))
  await next(c.ada, () => c.ivo.reply('No. <remember>A bet with Ben.</remember>'))
  c.ada.reply('No.')
  await c.ended(6)
  same(chosen.map(({ written }) => written), [[], ['A bet with Ada and Ivo on the rain.'], ['A bet with Ben.']])
  await c.dispose()
})

console.log('== 6. One of them fails ==')
const fails = {
  dies: front => front.exit(1),
  hangs: () => sleep(1500),
  fails: front => front.finish({ is_error: true, result: 'overloaded' }),
  'says nothing': front => front.reply(''),
}
for (const [what, act] of Object.entries(fails)) {
  await check(`when the third ${what}, the first answers in its place and the talk goes on`, async () => {
    const c = await greeted()
    await next(c.ivo, () => c.say('Ivo, and how is the lake'))
    const { ada, ivo } = c
    const message = await next(ada, () => act(ivo))
    assert(message.includes('The user said the words below to Ivo, who cannot speak at the moment.') && message.endsWith('The user says: Ivo, and how is the lake'), message)
    ada.reply('Cold.')
    same((await c.ended(5)).follows, 4)
    same(c.events.of('error'), [])
    same((await exchange(c, c.ben, 'and the river', 'Colder.')).place, 2)
    await c.dispose()
  })
}
/** One that dies twice in a row, each time when it is spoken to. */
const dropOut = async (c, name) => {
  for (const words of [`${name}, one`, `${name}, two`]) {
    const { turn } = await c.say(words)
    const front = await until('the words', () => { const one = c[name.toLowerCase()]; return one?.users.some(message => content(message).endsWith(words)) ? one : undefined }, 2 * SECOND_AFTER_MS)
    await next(c.ada, () => front.exit(1))
    c.ada.reply('Not there.')
    await c.ended(turn + 1)
  }
}
for (const [name, place, other] of [['Ivo', 3, 'Ben'], ['Ben', 2, 'Ivo']]) {
  await check(`after two failures in a row ${name} is left out, with one line for the user, and the other two go on; it comes back with another page`, async () => {
    const c = await greeted()
    await dropOut(c, name)
    same(c.events.of('error').map(({ message, fatal }) => [message, fatal]), [[oneGone(place), false]])
    assert(oneGone(place) !== SECOND_GONE && oneGone(place).includes('other two go on'), oneGone(place))
    const front = c[other.toLowerCase()]
    const { message, place: answered } = await exchange(c, c.ada, `${name}, ${OPINION}`, 'Green.')
    same(answered, 1)
    assert(message.includes(`to ${name}, who cannot speak at the moment`), message)
    // The other two by turns, together, and in a discussion of four lines.
    same((await exchange(c, front, 'and how is the lake', 'Cold.')).place, other === 'Ben' ? 2 : 3)
    await next(front, () => exchange(c, c.ada, 'what do all of you say', 'Hm.'))
    front.reply('Hm too.')
    const first = await next(c.ada, () => c.say('Ada, you three discuss this'))
    assert(first.includes('DISCUSS, turn 1 of 4'), first)
    await next(front, () => c.ada.reply('The sea.'))
    await next(c.ada, () => front.reply('Too wet.'))
    await next(front, () => c.ada.reply('No.'))
    front.reply('And you?')
    await until('the end', () => c.events.said().at(-1) === 'And you?')
    await quiet(c)
    same(c[name.toLowerCase()], undefined)
    await c.takeOver(TRIPLE)
    await until('it is back', () => c[name.toLowerCase()], 2 * SECOND_AFTER_MS + 1000)
    await c.dispose()
  })
}
await check('when both others have failed the first goes on alone, with one line for each', async () => {
  const c = await greeted()
  await dropOut(c, 'Ben')
  await dropOut(c, 'Ivo')
  same(c.events.of('error').map(({ message, fatal }) => [message, fatal]), [[oneGone(2), false], [ALL_GONE, false]])
  for (const text of ['hello there', 'what do all of you say', 'Ivo, what about you', OPINION]) same((await exchange(c, c.ada, text, 'Hm.')).place, 1, text)
  await quiet(c)
  await c.dispose()
})
await check('one that dies or hangs in the middle of a round of all is left out of it, and the next one answers', async () => {
  for (const act of ['dies', 'hangs']) {
    const c = await greeted()
    await next(c.ada, () => c.say('Ada, Ben and Ivo, how are you'))
    await next(c.ben, () => c.ada.reply('Fine.'))
    await next(c.ivo, () => fails[act](c.ben))
    c.ivo.reply('Fine too.')
    await until('the last', () => c.events.said().at(-1) === 'Fine too.')
    await quiet(c)
    same(c.events.of('error'), [], act)
    await c.dispose()
  }
})
await check('the first failing is as with one: once it starts anew, twice in a row ends the talk', async () => {
  const c = await talk()
  for (const [words, fatal] of [['Ada, hello', false], ['Ada, hello again', true]]) {
    await c.say(words)
    await until('the words', () => c.ada?.users.length === 1)
    c.ada.exit(1)
    await until('the error', () => c.events.of('error').at(-1)?.fatal === fatal)
  }
  await c.dispose()
})

console.log('== 7. One, two and three, and other pages ==')
await check('between turns the talk goes from three to two, to one, and back to three, and everybody is told what was said', async () => {
  const c = await greeted()
  const [ada, ben, ivo] = chosen
  await next(c.ivo, () => c.say('Ivo, how is the lake'))
  choose(ada, ben)
  await sleep(30)
  same(c.kind('front').filter(({ exited }) => exited).length, 0, 'a process was replaced in the middle of a reply')
  c.ivo.reply('Cold.')
  await until('the two', () => c.ada !== undefined && !isTriple(c.ada) && c.ben !== undefined && !isTriple(c.ben), 2 * SECOND_AFTER_MS + 2000)
  same(c.ivo, undefined)
  const two = await exchange(c, c.ben, 'Ben, and the river', 'Warm.')
  assert(two.message.includes('What you, Ada and the user have said so far') && two.message.includes('Ivo: Cold.'), two.message)
  choose(ada)
  const alone = await until('the one', () => c.kind('front').find(({ exited, script }) => !exited && !script.includes('THE OTHER VOICE')))
  const one = await exchange(c, alone, 'so it is only you now', 'Only me.')
  same([one.place, Object.keys(last(c.events.of('sentence')))], [undefined, ['event', 'turn', 'index', 'text', 'source', 'mood']])
  assert(one.message.includes('Ben: Warm.'), one.message)
  choose(ada, ben, ivo)
  await until('all', () => c.fronts().every(front => front !== undefined && isTriple(front)), 2 * SECOND_AFTER_MS + 2000)
  const back = await exchange(c, c.ivo, 'Ivo, welcome back', 'Hi.')
  assert(back.message.includes('What you, Ada, Ben and the user have said so far') && back.message.includes('You: Cold.') && back.message.includes('Ada: Only me.'), back.message)
  same([back.place, c.kind('front').filter(({ exited }) => !exited).length], [3, 3])
  await c.dispose()
})
await check('from two to three and back, a page that can play three needs no new start for it', async () => {
  chosen = three().slice(0, 2)
  const c = await conversation(undefined, undefined, undefined, TRIPLE)
  const live = () => c.kind('front').filter(({ exited }) => !exited)
  await until('two', () => live().length === 2, 2 * SECOND_AFTER_MS)
  await sleep(SECOND_AFTER_MS + 100)
  same([live().length, live().some(isTriple)], [2, false])
  choose(...three())
  await until('three', () => live().length === 3 && live().every(isTriple), 3 * SECOND_AFTER_MS)
  choose(...three().slice(0, 2))
  await until('two', () => live().length === 2 && !live().some(isTriple), 3 * SECOND_AFTER_MS)
  await c.dispose()
})
await check('when avatars change places all begin anew, and who said what goes by the avatar and not by the place', async () => {
  const c = await greeted()
  const rules = [c.ada, c.ben, c.ivo].map(rulesOf)
  same(rules[1], rules[2], 'the third does not find what the second has put into the cache')
  assert(!/Ada|Ben|Ivo|<sound/.test(rules.join()), 'something of an avatar is in the rules')
  choose(chosen[2], chosen[1], chosen[0])
  await until('the new three', () => c.kind('front').length === 6, 2 * SECOND_AFTER_MS + 2000)
  same([c.ivo, c.ben, c.ada].map(rulesOf), rules, 'the rules go with the place and not with the avatar')
  assert(c.ivo.script.includes('Only you can have work done') && c.ada.script.includes('Only Ivo can have work done'))
  const { message, place, avatar: of } = await exchange(c, c.ada, 'Ada, what now', 'Hm.')
  same([place, of], [3, 'ada'])
  assert(message.includes('What you, Ivo, Ben and the user have said so far') && message.includes('You: Morning from Ada.') && message.includes('Ivo: Morning from Ivo.'), message)
  await c.dispose()
})
await check('another voice for one of them holds from the next words on, and starts nothing anew', async () => {
  const c = await greeted()
  choose(chosen[0], chosen[1], { ...chosen[2], voice: 'another' })
  await exchange(c, c.ivo, 'Ivo, how is the lake', 'Cold.')
  same([last(c.events.of('sentence')).voice, c.kind('front').length], ['another', 3])
  await c.dispose()
})
await check('an older page that takes the talk over has the first two, or the first alone, and a newer one after that all three again', async () => {
  const c = await greeted()
  await c.takeOver({ double: true })
  await until('two', () => c.ben !== undefined && !isTriple(c.ben) && c.ada !== undefined && !isTriple(c.ada), 2 * SECOND_AFTER_MS + 1000)
  await sleep(SECOND_AFTER_MS + 50)
  same(c.ivo, undefined)
  same((await exchange(c, c.ada, 'and how is the lake', 'Cold.')).place, 1)
  assert(c.events.of('sentence').every(({ place }) => place < 3))
  await c.takeOver({})
  const alone = await until('the one', () => c.kind('front').find(({ exited, script }) => !exited && !script.includes('THE OTHER VOICE')))
  const said = await exchange(c, alone, 'so it is only you now', 'Only me.')
  same(['place' in said, 'place' in last(c.events.of('sentence'))], [false, false])
  await c.takeOver(TRIPLE)
  await until('all', () => c.fronts().every(front => front !== undefined && isTriple(front)), 2 * SECOND_AFTER_MS + 1000)
  const conversationLines = (await until('the conversation', () => c.events.of('conversation')[0])).lines
  same(conversationLines.filter(({ place }) => place === 3).map(({ avatar: of }) => of), ['ivo'])
  await c.dispose()
})

console.log('== 8. Models, tokens and the record ==')
const modelOf = ({ script }) => [/--model (\S+)/.exec(script)?.[1], /--effort (\S+)/.exec(script)?.[1]].map(word => word?.replace(/['"\\]/g, ''))
const models = c => c.fronts().map(front => front === undefined ? undefined : modelOf(front))
const DEFAULTS = [['opus', 'low'], ['sonnet', 'low'], ['sonnet', 'low']]
const configOf = async (c, query = '?triple=1') => Object.fromEntries(Object.entries((await c.send('GET', `/voice-agent/config${query}`)).json()).map(([setting, { value }]) => [setting, value]))
/** A process of each with the models that are expected. */
const haveModels = (c, want) => until(`the models ${JSON.stringify(want)}, not ${JSON.stringify(models(c))}`, () => JSON.stringify(models(c)) === JSON.stringify(want), 3 * SECOND_AFTER_MS + 1000)
await check('with nothing saved the first talks on Opus and the others on Sonnet, also when one or two talk, and only a page that asks hears of the third', async () => {
  const modelsPath = join(temp, 'three-defaults.json')
  const c = await talk({ modelsPath })
  same(models(c), DEFAULTS)
  const [one, two] = [{ frontModel: 'opus', frontEffort: 'low', workerModel: '', workerEffort: '' }, { secondModel: 'sonnet', secondEffort: 'low' }]
  same([await configOf(c, ''), await configOf(c, '?double=1'), await configOf(c)], [one, { ...one, ...two }, { ...one, ...two, thirdModel: 'sonnet', thirdEffort: 'low' }])
  same(existsSync(modelsPath), false, 'nothing is saved by itself')
  choose(...three().slice(0, 2))
  await until('two', () => c.ben !== undefined && !isTriple(c.ben), 2 * SECOND_AFTER_MS + 1000)
  same(models(c), [...DEFAULTS.slice(0, 2), undefined])
  choose(three()[0])
  const alone = await until('the one', () => c.kind('front').find(({ exited, script }) => !exited && !script.includes('THE OTHER VOICE')))
  same(modelOf(alone), DEFAULTS[0])
  await c.dispose()
  // An avatar that has always been alone, and no avatar at all.
  chosen = [{ ...avatar('Ada'), persona: '' }]
  const single = await conversation({ modelsPath })
  same(modelOf(single.front), DEFAULTS[0])
  await single.dispose()
})
await check('a choice for one place changes no other, starts only that one anew, and holds over a restart, other avatars and one, two or three', async () => {
  const modelsPath = join(temp, 'three-choices.json')
  // As it is saved today by a user who has chosen something for the second.
  writeFileSync(modelsPath, JSON.stringify({ secondModel: 'sonnet', secondEffort: 'medium' }))
  let c = await talk({ modelsPath })
  same(models(c), [['opus', 'low'], ['sonnet', 'medium'], ['sonnet', 'low']], 'the third does not follow the second')
  const { ada, ben } = c
  same((await c.post('/voice-agent/config?triple=1', { thirdModel: 'haiku', thirdEffort: 'medium' })).status, 200)
  await haveModels(c, [['opus', 'low'], ['sonnet', 'medium'], ['haiku', 'medium']])
  same([c.ada === ada, c.ben === ben], [true, true])
  const { ivo } = c
  await c.post('/voice-agent/config?triple=1', { frontModel: 'haiku' })
  await haveModels(c, [['haiku', 'low'], ['sonnet', 'medium'], ['haiku', 'medium']])
  same([c.ben === ben, c.ivo === ivo], [true, true])
  await c.post('/voice-agent/config?triple=1', { secondModel: 'opus', secondEffort: 'low' })
  const want = [['haiku', 'low'], ['opus', 'low'], ['haiku', 'medium']]
  await haveModels(c, want)
  same([c.ada === ada, c.ivo === ivo], [false, true])
  // Others in the same places.
  choose(avatar('Ada'), avatar('Ivo'), avatar('Ben'))
  await until('the others', () => c.kind('front').filter(({ exited }) => !exited).length === 3 && c.ivo !== ivo && c.ben !== undefined, 3 * SECOND_AFTER_MS)
  same([modelOf(c.ada), modelOf(c.ivo), modelOf(c.ben)], want)
  await c.dispose()
  c = await talk({ modelsPath })
  same(models(c), want, 'after a restart')
  choose(three()[0])
  const alone = await until('the one', () => c.kind('front').find(({ exited, script }) => !exited && !script.includes('THE OTHER VOICE')))
  same(modelOf(alone), want[0])
  choose(...three())
  await haveModels(c, want)
  same(JSON.parse(readFileSync(modelsPath, 'utf8')), { frontModel: 'haiku', secondModel: 'opus', secondEffort: 'low', thirdModel: 'haiku', thirdEffort: 'medium' })
  await c.dispose()
})
await check('what is chosen by hand is saved also when it is the default, and what there is not is refused', async () => {
  const modelsPath = join(temp, 'three-same.json')
  const c = await talk({ modelsPath, all: false })
  await c.post('/voice-agent/config?triple=1', { thirdModel: 'sonnet' })
  same(JSON.parse(readFileSync(modelsPath, 'utf8')), { thirdModel: 'sonnet' })
  for (const body of [{ thirdModel: 'gpt' }, { thirdEffort: 'enormous' }, { fourthModel: 'opus' }]) same((await c.post('/voice-agent/config?triple=1', body)).status, 400, JSON.stringify(body))
  await c.dispose()
})
await check('the record and the tokens say which of the three spoke', async () => {
  const folder = mkdtempSync(join(temp, 'record-'))
  const [recordPath, usagePath] = [join(folder, 'turns.jsonl'), join(folder, 'usage.jsonl')]
  const c = await talk({ recordPath, usagePath })
  await next(c.ada, () => c.say('You three discuss this'))
  const speak = (front, id, model) => { front.message(id, model, [10, 40, 900, 30], 'Yes.').end(); front.finish() }
  await next(c.ben, () => speak(c.ada, 'm1', 'claude-opus-5-6'))
  await next(c.ivo, () => speak(c.ben, 'm2', 'claude-sonnet-5-5'))
  speak(c.ivo, 'm3', 'claude-sonnet-5-5')
  await c.ended(3)
  await c.dispose()
  const lines = path => readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  same(lines(recordPath).filter(({ kind }) => kind === 'reply').map(({ turn, place, follows }) => [turn, place, follows]).slice(0, 3), [[1, 1, undefined], [2, 2, 1], [3, 3, 2]])
  same(lines(usagePath).map(({ message, place, avatar: of, name, model }) => [message, place, of, name, model]), [
    ['m1', 1, 'ada', 'Ada', 'claude-opus-5-6'], ['m2', 2, 'ben', 'Ben', 'claude-sonnet-5-5'], ['m3', 3, 'ivo', 'Ivo', 'claude-sonnet-5-5'],
  ])
})
await check('each has its own context: the one that has grown begins anew with the talk so far, and the others do not', async () => {
  const c = await talk({ freshTokens: 100 })
  await exchange(c, c.ada, 'hello there', 'Morning.')
  const { ada, ben, ivo } = c
  for (const tokens of [1000, 1200]) {
    const before = ivo.users.length
    const { turn } = await c.say('Ivo, tell me more')
    await until('the words', () => ivo.users.length > before)
    ivo.emit({ type: 'stream_event', event: { type: 'message_start', message: { usage: { input_tokens: tokens } } } })
    ivo.reply('More.')
    await c.ended(turn)
  }
  await until('the new third', () => c.ivo !== undefined && c.ivo !== ivo)
  same([c.ada === ada, c.ben === ben], [true, true])
  const { message } = await exchange(c, c.ivo, 'Ivo, and more', 'Done.')
  assert(message.includes('What you, Ada, Ben and the user have said so far') && message.includes('Ada: Morning.') && message.includes('You: More.'), message)
  await c.dispose()
})
await check('the standing instructions for three are not much longer than those for two', () => {
  const [me, ...others] = NAMES.map(name => ({ name, about: `Known of ${name}.` }))
  const length = (place, count) => frontSystemPrompt('/w', { persona: 'Your name is Ada.', sounds: [] }, { place, me: me.name, others: others.slice(0, count - 1) }).length
  for (const place of [1, 2]) {
    const [two, all] = [length(place, 2), length(place, 3)]
    assert(all - two < 400, `${all} characters against ${two}`)
  }
})

rmSync(temp, { recursive: true, force: true })
const { failures, passes } = tally
console.log(failures === 0 ? `\nALL ${passes} CHECKS PASSED` : `\n${failures} CHECKS FAILED, ${passes} passed`)
process.exit(failures === 0 ? 0 : 1)
