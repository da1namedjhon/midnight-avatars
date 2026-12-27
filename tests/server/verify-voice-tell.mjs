// Verification for how Claude has something told to the user before its turn is
// over, as far as that needs no terminal: what counts as told already, the note for
// a session without the tool, and `claude -p`, which has only the marks in its text.
// Fully offline. `verify-voice-terminal.mjs` has the tool.
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { place } from './claude-way.mjs'
import { check, last, rig, same, SRC, tally, temp, until } from './voice-rig.mjs'

const { noteSettings, Told, WORKER_NOTE } = await import(`${SRC}/talk/worker-note.ts`)
const { PrintWorker } = await import(`${SRC}/talk/print-worker.ts`)
const { TaskRecord } = await import(`${SRC}/talk/task-record.ts`)
const { RunModel } = await import(`${SRC}/talk/model-choice.ts`)
const { Helpers } = await import(`${SRC}/talk/worker-helpers.ts`)

console.log('== 1. what was told already ==')
/** What was told, as `[text, number, isOver]`, and what is left of a text after it. */
const after = (said, text, isAwaited = false) => {
  const told = new Told()
  for (const entry of said) told.add(...entry)
  return told.rest(text, isAwaited)
}
const LONG = 'The page is fast now: it opens in under a second, also on a slow line. The button works as well.'
for (const [what, said, text, rest, isAwaited] of [
  ['nothing was told: the text without its marks, and otherwise as it is', [], '[voice task 1 done]  Fine. \n', 'Fine. \n'],
  ['the same words', [[LONG, 1, true]], LONG, ''],
  ['in the middle of others', [[LONG, 1, true]], `Hello. ${LONG} And the disk is full.`, 'Hello.  And the disk is full.'],
  ['with other signs between them, in another case and over several lines', [[LONG, 1, true]], '**THE PAGE** is fast now -\n\n- it opens in under a second (also on a slow line);\n- the `button` works as well!\n\nThe disk is full.', 'The disk is full.'],
  ['a part of it is no repetition', [[LONG, 1, true]], 'The page is fast now, as I said.', 'The page is fast now, as I said.'],
  ['a longer word is another word', [['the plan is one', 1, true]], 'The plan is ones and zeros.', 'The plan is ones and zeros.'],
  ['a few words within a text are none either', [['All done.', 1, true]], 'All done. The disk is full.', 'All done. The disk is full.'],
  ['but as the whole text they are', [['All done.', 1, true]], 'all done', ''],
  ['unless a task still waits for its result', [['Yes.', 1, true]], 'Yes.', 'Yes.', true],
  ['behind the mark of a task that is over: the paragraph, whatever it says', [['Yes.', 1, true]], '[voice task 1 done] As I said, it does.\nAnd it is fast.\n\nThe disk is full.', 'The disk is full.'],
  ['also when the mark has a line to itself', [['Yes.', 1, true]], '**[voice task 1 done]**\n\nAs I said, it does.\n\nThe disk is full.', 'The disk is full.'],
  ['up to the next mark', [['Yes.', 1, true]], '[voice task 1 done] It does. [voice task 2 done] The other is there.', 'The other is there.'],
  ['and nothing more of what follows than the words themselves when those were repeated', [[LONG, 1, true]], `[voice task 1 done] ${LONG}\n\nThe disk is full.`, 'The disk is full.'],
  ['a mark of several tasks of which one is not over', [['Yes.', 1, true]], '[voice tasks 1 and 2 done] Both are there.', 'Both are there.'],
  ['the result of one task that is like that of another', [[LONG, 1, true]], `[voice task 2 done] ${LONG}`, LONG],
  ['an interim word and then the result of the same task', [[LONG, 2, false]], `[voice task 2 done] ${LONG} The rest is there too.`, 'The rest is there too.'],
  ['nothing but signs is left', [[LONG, 1, true]], `- ${LONG}\n---`, ''],
  ['signs that mean something in a pattern', [['Is 2+2 (or 1*4) = 4? [Yes] $& \\d.', 1, true]], 'So: Is 2+2 (or 1*4) = 4? [Yes] $& \\d. Good.', 'So:  Good.'],
  ['letters of any language', [['Der Knopf für die Größe läuft.', 1, true]], 'der knopf für die GRÖßE läuft. Gut so.', 'Gut so.'],
]) await check(what, () => { same(after(said, text, isAwaited), rest) })
await check('a new rest: the words are forgotten, but not which tasks are over', () => {
  const told = new Told()
  told.add(LONG, 1, true)
  told.forgetWords()
  same([told.hasWords, told.rest(LONG, false), told.rest('[voice task 1 done] As before.', false)], [false, LONG, ''])
})
await check('a long text is dealt with in no time', () => {
  const words = Array.from({ length: 600 }, (_, at) => `word${at % 7}`).join(' ')
  const at = Date.now()
  after([[`${words} end`, 1, true]], `${words} `.repeat(20))
  const ms = Date.now() - at
  if (ms > 500) throw new Error(`${ms} ms`)
})

console.log('== 2. `claude -p` ==')
/** The print worker over a process that a check speaks for. */
const printer = () => {
  const self = { news: [], logs: [], sent: [], record: new TaskRecord() }
  self.worker = new PrintWorker({
    onView: () => {}, onAsk: () => {}, onAskClosed: () => {}, onTyped: () => {}, onLoginFailure: () => {},
    onLog: (kind, text) => self.logs.push([kind, text]), onNews: news => self.news.push(news),
    model: new RunModel(() => ''), effort: () => '', helpers: new Helpers(), record: self.record, cwd: '/work', activityIntervalMs: 5, resume: 'session',
    earlier: { isDue: false, isRemembered: false, onStarted: () => {}, onTurn: () => {}, cancel: () => {} },
    start: (_model, _effort, _session, onMessage, onExit) => {
      self.receive = onMessage
      self.exit = onExit
      return { send: (message) => { self.sent.push(message); return true }, close: async () => {} }
    },
  })
  /** Hand over a task, which the running turn takes on. */
  self.send = (text) => {
    self.worker.send({ text, effort: '' })
    if (self.sent.length === 1) self.receive({ type: 'system', subtype: 'init', session_id: 'session', model: 'm' })
    self.receive({ type: 'user', uuid: self.sent.at(-1).uuid, isReplay: true })
  }
  const block = content => { self.receive({ type: 'assistant', message: { content: [content] } }) }
  self.says = text => { block({ type: 'text', text }) }
  self.thinks = () => { block({ type: 'thinking', thinking: 'a summary' }) }
  self.uses = () => { block({ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }) }
  self.finish = (result, extra = {}) => { self.receive({ type: 'result', subtype: 'success', is_error: false, result, ...extra }) }
  self.states = () => self.record.brief().map(({ state }) => state)
  return self
}
await check('an answer with its mark in the middle of a turn is told as soon as the work goes on, and its task is over', () => {
  const w = printer()
  w.send('the work')
  w.uses()
  w.send('what are you doing?')
  w.says('[voice task 2 done] I am at the work, and nothing waits.')
  same(w.news, [], 'it can still be the end of the turn')
  w.uses()
  same(w.news, [{ kind: 'finished', tasks: ['what are you doing?'], text: 'I am at the work, and nothing waits.' }])
  same([w.states(), w.worker.busy], [['working', 'done'], true])
  w.says('The work is finished.')
  w.finish('The work is finished.')
  same(w.news.slice(1), [{ kind: 'finished', tasks: ['the work'], text: 'The work is finished.' }])
  same([w.states(), w.worker.busy], [['done', 'done'], false])
})
await check('at the end of a turn it is told once, with everything that is left', () => {
  const w = printer()
  w.send('one')
  w.send('two')
  w.says('[voice task 2 done] Two is there. [voice task 1 done] One too.')
  w.finish('[voice task 2 done] Two is there. [voice task 1 done] One too.')
  same(w.news, [{ kind: 'finished', tasks: ['one', 'two'], text: 'Two is there. One too.' }])
})
await check('what was told is not told again at the end: the same words, the mark, or nothing at all', () => {
  for (const final of ['[voice task 1 done] The button is blue and works.', 'The button is blue and works.', '[voice task 1 done] As I said.', '']) {
    const w = printer()
    w.send('one')
    w.says('[voice task 1 done] The button is blue and works.')
    w.thinks()
    w.says(final)
    w.finish(final)
    same([w.news.map(({ text }) => text), w.logs.filter(([kind]) => kind === 'done').length], [['The button is blue and works.'], 1], JSON.stringify(final))
  }
})
await check('other text at the end is told', () => {
  const w = printer()
  w.send('one')
  w.says('[voice task 1 done] The button is blue and works.')
  w.uses()
  w.says('The button is blue and works. The disk is full.')
  w.finish('The button is blue and works. The disk is full.')
  same(w.news.slice(1), [{ kind: 'finished', tasks: [], text: 'The disk is full.' }])
})
await check('text without a mark, that of a helper, and a mark of a task it was not given are left as they were', () => {
  const w = printer()
  w.send('one')
  w.says('I will look at it now.')
  w.receive({ type: 'assistant', parent_tool_use_id: 'p', agent_id: 'a1', message: { content: [{ type: 'text', text: '[voice task 1 done] Mine.' }] } })
  w.says('[voice task 7 done] What?')
  w.uses()
  same([w.news, w.states()], [[], ['working']])
})
await check('a turn that fails after an answer: that is told, and then the failure', () => {
  const w = printer()
  w.send('one')
  w.send('two')
  w.says('[voice task 2 done] Two is there.')
  w.finish('API Error: overloaded', { is_error: true })
  same(w.news, [{ kind: 'finished', tasks: ['two'], text: 'Two is there.' }, { kind: 'failed', tasks: ['one'], text: 'API Error: overloaded' }])
})
await check('one that is stopped before anything follows it is not told, and the next turn knows nothing of it', () => {
  const w = printer()
  w.send('one')
  w.says('[voice task 1 done] One is there.')
  w.worker.stop()
  w.finish(undefined, { subtype: 'error_during_execution', is_error: true })
  same([w.news, w.states()], [[], ['stopped']])
  w.send('two')
  w.uses()
  w.finish('It is there.')
  same(w.news, [{ kind: 'finished', tasks: ['two'], text: 'It is there.' }])
})
await check('through the whole talk: Claude gets the note that names no tool, and the talking model the answer while the work goes on', async () => {
  const r = await rig()
  const { session } = (await r.post('/voice-agent/start', {})).json()
  const events = await r.listen(session)
  const send = text => r.post('/voice-agent/worker/send', { session, text })
  await send('the work')
  const worker = await until('the worker', () => r.kind('worker')[0])
  same([worker.script.includes(WORKER_NOTE), worker.script.includes('tell_user')], [true, false])
  same(JSON.stringify(noteSettings(place)).includes('tell_user'), false)
  await until('the task', () => worker.users.length === 1)
  await send('what are you doing?')
  await until('the question', () => worker.users.length === 2)
  worker.says('[voice task 2 done] I am at the work.')
  worker.tool('Bash', { command: 'ls' })
  const front = r.kind('front')[0]
  await until('the talking model to be told', () => front.users.some(({ message }) => JSON.stringify(message).includes('I am at the work.')))
  same(last(events.of('worker')).state, 'working')
  await sleep(5)
  await r.dispose()
})

console.log(`\n${tally.passes} passed, ${tally.failures} failed`)
rmSync(temp, { recursive: true, force: true })
process.exit(tally.failures === 0 ? 0 : 1)
