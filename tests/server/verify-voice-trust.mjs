// Verification of what stands before the work, fully offline: the question whether the user trusts a folder, what is done in one before they
// have answered it, the trial of the terminal as the setup and a talk share it, the sign-in, and how much the worker may do without asking. Claude Code is a fake here, as in
// `verify-voice-terminal.mjs`, and only what it prints for the question is taken from the real one.
//
// The heart of it is that nobody but the user answers that question, and that nothing works in a folder for which they have not.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { asksVersion, CLAUDE, inSpool, isChannel, isWsl, ON, place, scriptOf, temp, WAY_CONFIG, WORK } from './claude-way.mjs'
import { ENTER, FakeClaude } from './fake-claude-terminal.mjs'
import { assert, check, content, FAST, FakeCli, last, noteFolder, over, playedAll, playFront, playWorker, rig, same, SRC, tally, until, voiceAgent } from './voice-rig.mjs'

const { modVersion } = await import(`${SRC}/talk/terminal-link.ts`)
const { HOLD_TEXT } = await import(`${SRC}/talk/terminal-tasks.ts`)
const { signedIn, terminalTrial, visibleClaude } = await import(`${SRC}/talk/terminal-trial.ts`)
const { StartedFolders } = await import(`${SRC}/talk/folder-trust.ts`)
const { NOT_TRUSTED, TERMINAL_FIRST } = await import(`${SRC}/talk/worker-switch.ts`)
const { StartScreen } = await import(`${SRC}/talk/trust-question.ts`)
const { modeArgs, WORKER_MODES } = await import(`${SRC}/talk/worker-mode.ts`)
const { NoClaude } = await import(`${SRC}/talk/find-claude.ts`)
const { Settings } = await import(`${SRC}/app/settings.ts`)
const terminalPart = await import(`${SRC}/host/terminal.ts`)

const VERSION = '2.1.356'
const TIMINGS = { commandMs: 150, keyMs: 70, receiptMs: 60, quietMs: 20, startMs: 1500, idleMs: 40, heldNewsMs: 250, retryMs: 50, contactMs: 20_000 }
const [UP, SHIFT_TAB] = ['\u001b[A', '\u001b[Z']
/** What nobody but the screen may ever have. */
const ACCOUNT = 'ada@example.com'
/** The question as Claude Code 2.1.325 to 2.1.358 draws it, words put into place by the cursor instead of blanks. */
const QUESTION = [
  `\u001b[?25l\u001b[2J\u001b[H\u001b[1m Welcome\u001b[1Cback, ${ACCOUNT}\u001b[22m\r\n`,
  '\u001b[38;5;220m Accessing\u001b[1Cworkspace:\u001b[39m\r\n\r\n C:\\work\r\n\r\n Quick\u001b[1Csafety\u001b[1Ccheck:\u001b[1CIs this a project you created or one you tr',
  'ust? (Like your own code.)\r\n\r\n \u001b]8;;https://example.com\u0007Security guide\u001b]8;;\u0007\r\n\r\n',
  ' \u001b[36m❯\u001b[1CNo,\u001b[1Cexit\u001b[39m\r\n   Yes,\u001b[1CI\u001b[1Ctrust\u001b[1Cthis\u001b[1Cfolder\r\n\r\n Enter to confirm · Esc to cancel',
]
const OLDER = ['\r\n╭────────────╮\r\n│ Do you trust the files in this folder? │\r\n│ ❯ 1. Yes, proceed │\r\n']
/** Screens that are something else: of a first start, and one that nobody knows. */
const OTHERS = [
  ['Choose the text style that looks best with your terminal\r\n ❯ 1. Dark mode'],
  ['Select login method:\r\n ❯ 1. Claude account with subscription\r\n Security notes: only use it with code you trust. Press Enter to continue'],
  [`Something new is asked of ${ACCOUNT} here.\r\n ❯ No\r\n   Yes`],
  ['Detected a custom API key in your environment\r\n ANTHROPIC_API_KEY: made-up\r\n Do you want to use this API key?\r\n   1. Yes\r\n ❯ 2. No (recommended)'],
]

/** A Claude Code with something on its screen before it starts. `how.shows` is that, and `how.asks` that it waits there for the user. */
class AskingClaude extends FakeClaude {
  isYes = false

  get isAsking() { return this.how.shows !== undefined && !this.isAnswered }

  pty(file, args, env) {
    const pty = super.pty(file, args, env)
    return { ...pty, onData: (sink) => { pty.onData(sink); setTimeout(() => { for (const piece of this.how.shows ?? []) sink(piece) }, 5) } }
  }

  async start() {
    if (this.isAsking) return
    await super.start()
  }

  async key(key) {
    if (!this.isAsking) { await super.key(key); return }
    if (key === UP) this.isYes = !this.isYes
    if (key !== ENTER) return
    if (!this.isYes) { this.end(1); return }
    this.isAnswered = true
    void this.start()
  }
}

/** A Claude Code that does what the trial asks of it. */
const triable = (extra = {}) => ({
  version: VERSION, ...extra,
  answer: (text, claude) => {
    if (!text.startsWith('Run this one shell command')) return 'ready'
    claude.onFill = () => {
      claude.onFill = undefined
      setImmediate(() => { claude.permission(/(?:touch|mkdir) \S+/.exec(text)[0]) })
    }
    return undefined
  },
  onRun: (command, claude) => {
    const [, name] = /^(?:touch|mkdir) (made-\w+)$/.exec(command) ?? []
    if (name === undefined) return
    if (isWsl) writeFileSync(join(place.trial.folder, name), '')
    else mkdirSync(join(place.trial.folder, name))
    setTimeout(() => { if (claude.turn !== undefined) claude.finish('done') }, 5)
  },
})
const asksLogin = spec => scriptOf(spec).replaceAll("'", '').endsWith(' auth status --json')

let desks = 0
/** The programs of one check, all of them fakes, and the terminals they run in. `hows` are the Claude Codes in the order they are started, the last for all that follow. */
const programs = (hows, { login = '{}' } = {}) => {
  desks += 1
  const list = Array.isArray(hows) ? hows : [hows]
  const [disposers, routes] = [[], new Map()]
  const self = { claudes: [], cleaned: [], versions: 0, logins: [], routes, trialPath: join(temp, `desk${desks}`, 'terminal-check.json') }
  self.spawn = (spec) => {
    if (asksVersion(spec)) {
      self.versions += 1
      const said = over(`${VERSION} (Claude Code)\n`)
      return self.versionMs === undefined ? said : { ...said, done: sleep(self.versionMs).then(() => said.done) }
    }
    if (asksLogin(spec)) { self.logins.push(spec); return over(login) }
    if (spec.argv.some(arg => arg.startsWith('for f in ~/.claude/projects/'))) { self.cleaned.push(spec.argv.at(-1)); return over('') }
    if (!isChannel(spec)) return undefined
    const claude = new AskingClaude(list[Math.min(self.claudes.length, list.length - 1)])
    self.claudes.push(claude)
    return claude.handle
  }
  self.forget = async (id) => { self.cleaned.push(id) }
  terminalPart.apply({
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    effect: (factory) => { disposers.push(factory()) },
    webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
  }, new terminalPart.Config({}), {
    spawn: (file, args, options) => self.claudes.find(({ dir }) => isWsl ? args.at(-1) === `. ${dir}/launch.sh` : args.includes(inSpool(dir, 'mod'))).pty(file, args, options.env),
  })
  self.dispose = async () => { for (const undo of disposers.splice(0).reverse()) await undo() }
  Object.defineProperty(self, 'claude', { get: () => self.claudes.at(-1) })
  return self
}
const opened = new Set()
const act = (label, fn) => check(label, async () => {
  try {
    await fn()
  } finally {
    for (const one of [...opened].reverse()) await one.dispose()
    opened.clear()
  }
})
const keep = (one) => { opened.add(one); return one }

/** The trial as the setup has it, without a talk. */
const desk = (hows, { config = {}, trialMs = 3000, ...rest } = {}) => {
  const self = keep(programs(hows, rest))
  self.logs = []
  const log = (line) => { self.logs.push(line) }
  self.ctx = { logger: { info: log, warn: log, error: log }, subprocess: { spawn: self.spawn, forget: self.forget } }
  self.config = new voiceAgent.Config({ ...WAY_CONFIG, ...config, stopGraceMs: 60, terminal: { ...TIMINGS, trialMs, trialPath: self.trialPath } })
  self.trial = terminalTrial(self.ctx, self.config)
  self.run = (signal = new AbortController().signal) => self.trial.run(signal)
  self.kept = () => JSON.parse(readFileSync(self.trialPath, 'utf8'))
  return self
}
/** Nothing that was on the screen is anywhere else. */
const isDiscreet = (...told) => { assert(!/example\.com|safety|Something new/i.test(JSON.stringify(told)), JSON.stringify(told)) }

console.log('== 1. the question on the screen ==')
await check('it is known in its words of today and of before, wherever what was printed is cut', () => {
  for (const pieces of [QUESTION, OLDER, [QUESTION.join('')], [...QUESTION.join('')]]) {
    const screen = new StartScreen()
    same(pieces.map(piece => screen.shows(piece)).at(-1), true, pieces.length)
  }
})
await check('no other screen is taken for it, nor one whose question has another wording', () => {
  for (const pieces of [...OTHERS, ['> trust this folder structure\r\n'], ['']]) same(pieces.map(piece => new StartScreen().shows(piece)), pieces.map(() => false), pieces[0])
})
await check('only the last of it is kept, and that is gone when it is cleared', () => {
  const screen = new StartScreen()
  screen.shows('Yes, I trust this fol')
  screen.clear()
  same(screen.shows('der'), false)
  screen.shows('Yes, I trust this fol')
  screen.shows(' '.repeat(100_000))
  assert(JSON.stringify(screen).length < 20_000, 'all of it is kept')
  same(screen.shows('der'), false)
})

console.log('== 2. the trial ==')
await act('the question ends it at once: told apart, kept, no key pressed, nothing of the screen told', async () => {
  const d = desk([{ shows: QUESTION }, triable()], { trialMs: 60_000 })
  same(d.trial.state(), { terminal: 'untried' })
  const began = Date.now()
  const found = await d.run()
  assert(Date.now() - began < 3000, 'it waited')
  same([found.terminal, found.version], ['needs-trust', VERSION])
  assert(/^Claude Code asks first whether you trust .+\. Only you can answer that\.$/.test(found.reason), found.reason)
  same([d.trial.state(), d.claude.writes, d.claude.over, d.cleaned.length, d.claudes.length], [found, [], true, 1, 1])
  const { version, mod, isPassed, needsTrust, reason } = d.kept()
  same([version, mod, isPassed, needsTrust, reason], [VERSION, modVersion(place), false, true, found.reason])
  isDiscreet(found, d.kept(), d.logs)
  // The user has said yes in a window of their own: the next one passes, and what was kept is replaced.
  same(await d.run(), { terminal: 'works', version: VERSION })
  same([d.trial.state().terminal, d.kept().isPassed, d.kept().needsTrust], ['works', true, undefined])
  // And one that has passed is not tried again.
  same([await d.run(), d.claudes.length], [{ terminal: 'works', version: VERSION }, 2])
})
await act('another screen is no such question: it has its time, and then it has failed, with a sentence', async () => {
  for (const shows of OTHERS) {
    const d = desk({ shows }, { trialMs: 250 })
    const found = await d.run()
    same([found.terminal, d.claude.writes, d.kept().needsTrust, d.trial.state()], ['failed', [], undefined, found])
    assert(/^It did not start in a terminal\. .+ from the setup .+\.$/.test(found.reason), found.reason)
    isDiscreet(found, d.kept(), d.logs)
  }
})
await act('two at once are one; it goes on for the other when one leaves', async () => {
  const d = desk(triable())
  const leaving = new AbortController()
  const [one, two] = [d.run(leaving.signal), terminalTrial(d.ctx, d.config).run(new AbortController().signal)]
  same(d.trial.state().terminal, 'trying')
  await until('it to run', () => d.claude?.args !== undefined)
  same(terminalTrial(d.ctx, d.config).state(), { terminal: 'trying', version: VERSION })
  leaving.abort()
  same((await one).terminal, 'trying')
  same([await two, d.claudes.length, d.versions], [{ terminal: 'works', version: VERSION }, 1, 1])
})
await act('one that is broken off is over by then, leaves no result, and the next begins anew', async () => {
  const d = desk([{ shows: [] }, triable()], { trialMs: 60_000 })
  const leaving = [new AbortController(), new AbortController()]
  const runs = leaving.map(({ signal }) => d.run(signal))
  await until('it to run', () => d.claude?.args !== undefined)
  for (const one of leaving) one.abort()
  // Whoever comes before the last has left would only take that place.
  await sleep(0)
  const next = d.run()
  await runs[1]
  same([d.claudes[0].over, d.cleaned.length, d.claudes[0].writes], [true, 1, []])
  same([await next, d.claudes.length], [{ terminal: 'works', version: VERSION }, 2])
  const e = desk({ shows: [] }, { trialMs: 60_000 })
  const only = new AbortController()
  const run = e.run(only.signal)
  await until('it to run', () => e.claude?.args !== undefined)
  only.abort()
  same([await run, existsSync(e.trialPath), e.trial.state()], [{ terminal: 'untried' }, false, { terminal: 'untried' }])
  same([await e.run(AbortSignal.abort()), e.claudes.length], [{ terminal: 'untried' }, 1])
})
await act('it never rejects: without Claude Code, or without terminals, it has failed, and why is a sentence', async () => {
  const d = desk({}, { config: { claudeBin: join(temp, 'none.exe') } })
  if (!isWsl) {
    const found = await d.run()
    same([found.terminal, found.version, d.trial.state(), d.claudes.length], ['failed', undefined, found, 0])
    assert(/none\.exe/.test(found.reason) && found.reason.endsWith('.'), found.reason)
  }
  await d.dispose()
  const e = desk(triable())
  await e.dispose()
  same([(await e.run()).terminal, e.claude.over, e.claude.args], ['failed', true, undefined])
})
await act('what was found counts for this mod only', async () => {
  const d = desk({})
  mkdirSync(join(d.trialPath, '..'), { recursive: true })
  for (const [kept, terminal] of [
    [{ isPassed: true }, 'works'], [{ isPassed: false, needsTrust: true, reason: 'So.' }, 'needs-trust'], [{ isPassed: false, reason: 'So.' }, 'failed'], [{ isPassed: true, mod: 'another' }, 'untried'],
  ]) {
    writeFileSync(d.trialPath, JSON.stringify({ version: VERSION, mod: modVersion(place), ...kept }))
    same(d.trial.state().terminal, terminal)
  }
  writeFileSync(d.trialPath, '{ "version"')
  same(d.trial.state(), { terminal: 'untried' })
})

console.log('== 3. the sign-in, and the window of the user ==')
await act('Claude Code itself is asked whether it is signed in, and nothing else of its answer goes anywhere', async () => {
  for (const [login, answer] of [
    [JSON.stringify({ loggedIn: true, email: ACCOUNT }), 'yes'], ['{ "loggedIn": false }', 'no'], ['{ "loggedIn": "true" }', 'unknown'], ['null', 'unknown'], ['', 'unknown'],
    [`error: unknown option '--json' for ${ACCOUNT}`, 'unknown'],
  ]) {
    const d = desk({}, { login })
    same(await signedIn(d.ctx, d.config, new AbortController().signal), answer, login)
    same([d.logins.length, d.logs, d.claudes.length], [1, [], 0])
  }
  const d = desk({}, { config: { claudeBin: join(temp, 'none.exe') } })
  d.ctx.subprocess.spawn = () => { throw new Error(`no ${ACCOUNT}`) }
  same([await signedIn(d.ctx, d.config, new AbortController().signal), d.logs], ['unknown', []])
})
await act('the window is a plain Claude Code in the very folder of the trial, with no word of the session the app may run in', async () => {
  process.env.CLAUDECODE = '1'
  try {
    const d = desk(triable())
    const { file, args, cwd, env } = visibleClaude(d.config)
    if (isWsl) same([file, args.slice(0, -1), /^unset -v [A-Z_ ]+; exec \S*claude\S*$/.test(args.at(-1))], ['wsl.exe', ['-d', 'Ubuntu', '--cd', place.trial.folder, '-e', 'bash', '-lic'], true])
    else same([file, args, cwd, env.CLAUDECODE || ''], [CLAUDE, [], place.trial.folder, ''])
    assert(existsSync(place.trial.folder) && Object.values(env).every(value => typeof value === 'string'), 'no folder, or no environment')
    // Compared with where the trial itself ran.
    await d.run()
    if (!isWsl) assert(!scriptOf(d.claude.started).includes('--cd'), 'another folder')
    if (!isWsl) assert(await visibleClaudeFails(join(temp, 'none.exe')) instanceof NoClaude, 'no NoClaude')
  } finally {
    delete process.env.CLAUDECODE
  }
})
async function visibleClaudeFails(claudeBin) {
  try {
    visibleClaude(new voiceAgent.Config({ ...WAY_CONFIG, claudeBin }))
    return undefined
  } catch (error) {
    return error
  }
}

/**
 * A whole talk over the fakes. The version has passed its trial, unless `isTried` is false: then the first of `hows` is the trial's. Claude
 * Code has been in the folder of the work, unless `isNew`.
 */
const stage = async (hows, { isTried = true, isNew = false, config = {}, claudeCode = {} } = {}) => {
  const self = keep(programs(hows))
  const foldersPath = join(temp, `folders-of-desk-${desks}.json`)
  if (!isNew) noteFolder(foldersPath)
  if (isTried) {
    mkdirSync(join(self.trialPath, '..'), { recursive: true })
    writeFileSync(self.trialPath, JSON.stringify({ version: VERSION, mod: modVersion(place), isPassed: true, at: '2020-12-22T00:00:00.000Z' }))
  }
  const { terminal, ...rest } = config
  const r = await rig({ workerView: 'terminal', terminal: { ...TIMINGS, trialMs: 60_000, trialPath: self.trialPath, ...terminal }, foldersPath, ...rest }, self.spawn, { onForget: self.forget, ...claudeCode })
  for (const [path, route] of self.routes) r.routes.set(path, route)
  return joined(self, r)
}
/** Start a talk on a rig, with a front model that hands over what {@link stage}'s `task` is given. */
const joined = async (self, r) => {
  const { session } = (await r.post('/voice-agent/start', {})).json()
  const events = await r.listen(session)
  const front = last(r.kind('front'))
  const undo = self.dispose
  const say = async (text) => { await r.post('/voice-agent/say', { session, text }, playedAll(events)) }
  Object.assign(self, {
    r, session, events, front, say,
    told: part => front.users.map(content).filter(text => text.includes(part)),
    /** What the host has announced by itself. */
    announced: part => events.said().filter(text => text.startsWith('Claude Code wants to ') && text.includes(part)),
    type: async (data) => { same((await r.post('/terminal/input', { session: self.view.terminal.id, data })).status, 200) },
    press: async (askId, allow) => (await r.post('/voice-agent/answer', { session, askId, allow })).status,
    task: async (text) => { self.next = text; await say('please start that') },
    dispose: async () => { await r.dispose(); await undo?.() },
  })
  Object.defineProperties(self, {
    view: { configurable: true, get: () => last(events.of('worker')) },
    prints: { configurable: true, get: () => r.kind('worker') },
    /** The tasks that a worker without a terminal was given. */
    printed: { configurable: true, get: () => self.prints.flatMap(({ users }) => users.map(content)) },
  })
  front.reply('Hello.')
  const { onMessage } = front
  front.onMessage = (message) => {
    onMessage(message)
    if (message.type !== 'user') return
    const isAsked = self.next !== undefined && content(message).includes('please')
    const reply = isAsked ? `On it. <task>${self.next}</task>` : 'All right.'
    if (isAsked) self.next = undefined
    setImmediate(() => { front.reply(reply) })
  }
  return self
}
const asking = (extra = {}) => ({ version: VERSION, shows: QUESTION, answer: () => 'done', ...extra })
const NEVER_STARTED = 'Claude Code has ended at its question'

console.log('== 4. a talk and the setup ==')
await act('both ask for a trial and there is one; the end of the talk does not end it for the setup', async () => {
  const s = await stage([triable({ shows: [] })], { isTried: false })
  const d = desk({}, { trialMs: 60_000 })
  d.config.terminal.trialPath = s.trialPath
  await until('the trial of the talk', () => s.claude?.args !== undefined)
  const run = d.run()
  await sleep(20)
  same((await s.r.post('/voice-agent/stop', { session: s.session })).status, 200)
  await sleep(50)
  same([s.claudes.length, d.claudes.length, s.claude.over, d.trial.state().terminal], [1, 0, false, 'trying'])
  s.claude.isAnswered = true
  void s.claude.start()
  same(await run, { terminal: 'works', version: VERSION })
})
await act('a folder of the app that is not trusted yet: the log stays, the user is told where to say yes, and the work goes on', async () => {
  const s = await stage(asking(), { isTried: false })
  const [told] = await until('the news', () => s.told('live terminal is not available').length > 0 && s.told('live terminal is not available'))
  assert(/Only you can answer that\. The setup, in the voice settings, opens a window for that\./.test(told), told)
  await s.task('the task')
  await until('the print worker', () => s.printed.includes('the task'))
  same([s.claudes.length, s.claude.writes, s.view.terminal], [1, [], undefined])
  isDiscreet(s.events, s.r.logs, s.front.users)
})

console.log('== 5. the folder of the work ==')
await act('the question is told at once, by voice and on the page; tasks wait for the answer of the user, and go in then', async () => {
  const s = await stage(asking())
  await until('the view', () => s.view?.held !== undefined)
  same([s.view.held.reason, s.view.terminal !== undefined], [HOLD_TEXT.trust, true])
  await until('the news', () => s.told(HOLD_TEXT.trust).length === 1)
  await s.task('the task')
  await until('the news of the task', () => s.told('"the task" is waiting').length === 1)
  assert(s.told('"the task" is waiting')[0].includes('Claude Code asks in its terminal whether you trust'), s.told('is waiting')[0])
  await s.task('another')
  await sleep(150)
  same([s.claude.writes, s.view.held.reason, s.printed], [[], HOLD_TEXT.trust, []])
  await s.type(UP)
  await sleep(20)
  same([s.claude.isReady, s.view.held.reason], [undefined, HOLD_TEXT.trust])
  await s.type(ENTER)
  await until('the tasks', () => s.claude.ran.includes('another'))
  same([s.claudes.length, s.claude.ran, s.claude.writes.slice(0, 2), s.printed], [1, ['the task', 'another'], [UP, ENTER], []])
  await until('the hold to be over', () => s.view.held === undefined)
  isDiscreet(s.events.filter(({ event }) => event !== 'sentence'), s.r.logs, s.front.users)
})
await act('never answered: it waits as long as that takes, tells it once, presses nothing and does not go around the question', async () => {
  const s = await stage(asking(), { config: { terminal: { startMs: 30 } } })
  await s.task('the task')
  await until('the news', () => s.told('is waiting').length > 0)
  await sleep(900)
  same([s.claude.over, s.claude.writes, s.claudes.length, s.printed, s.view.held.reason], [false, [], 1, [], HOLD_TEXT.trust])
  same([s.told('is waiting').length, s.told('not started yet').length, s.told('off until voice').length], [1, 0, 0])
})
await act('a no: nothing is done there, not by the other worker either, and the user is told; the next task asks again', async () => {
  const s = await stage([asking(), asking()])
  await s.task('the task')
  await until('the news', () => s.told('is waiting').length > 0)
  await s.type(ENTER)
  await until('the news of the end', () => s.told(NEVER_STARTED).length === 1)
  assert(/what was waiting is withdrawn/.test(s.told(NEVER_STARTED)[0]) && /choose another folder/.test(s.told(NEVER_STARTED)[0]), s.told(NEVER_STARTED)[0])
  await sleep(100)
  same([s.claudes.length, s.printed, s.view.state, s.view.held, s.view.terminal], [1, [], 'idle', undefined, undefined])
  await s.task('the next')
  await until('the question again', () => s.claudes.length === 2 && s.view.held?.reason === HOLD_TEXT.trust)
  await s.type(UP)
  await s.type(ENTER)
  await until('the next task', () => s.claude.ran.includes('the next'))
  same([s.claude.ran, s.printed], [['the next'], []])
})
await act('who does something in a terminal that shows something else is left to it, as long as that takes', async () => {
  const s = await stage(asking({ shows: OTHERS[0] }), { config: { terminal: { startMs: 60 } } })
  await s.task('the task')
  await until('the notice', () => s.told('not started yet').length > 0)
  await s.type(UP)
  await sleep(700)
  same([s.claude.over, s.printed, s.told('off until voice').length], [false, [], 0])
  await s.type(ENTER)
  await until('the task', () => s.claude.ran.includes('the task'))
})

console.log('== 6. a folder that Claude Code has not been in ==')
/** What is noted of folders. */
const noted = ({ r }) => existsSync(r.config.foldersPath) ? JSON.parse(readFileSync(r.config.foldersPath, 'utf8')).started.map(({ folder, on, asksAgain }) => [folder, on, ...asksAgain ? ['again'] : []]) : []
const HERE = [[WORK, ON]]
/** The same for one where Claude Code has asked: nobody knows whether it will the next time. */
const ASKED_HERE = [[...HERE[0], 'again']]
/** Another talk on the same server, which ends the one before. */
const another = async ({ r }) => joined({}, r)
const waits = (s, reason) => until(reason, () => s.view?.held?.reason === reason)
/** A Claude Code that ends at once, with nothing on its screen that anybody knows. */
const ending = { version: VERSION, shows: ['\r\n'] }
const FAILS = { shows: OTHERS[0] }
const QUICK = { terminal: { trialMs: 150 } }

await act('a task in the first second waits for the trial, then for the user, and goes into the terminal; the other worker is never started', async () => {
  const s = await stage([triable({ shows: [] }), asking()], { isTried: false, isNew: true })
  await s.task('the task')
  await waits(s, TERMINAL_FIRST)
  await s.task('another')
  await until('the front model to be told why', () => s.told(TERMINAL_FIRST.slice(0, 50)).length > 0)
  await until('the trial', () => s.claude?.args !== undefined)
  await sleep(150)
  same([s.view.state, s.prints.length, s.claudes.length], ['working', 0, 1])
  s.claude.isAnswered = true
  void s.claude.start()
  await waits(s, HOLD_TEXT.trust)
  same([s.claudes.length, noted(s), s.prints.length], [2, [], 0], 'the folder is noted before the answer')
  await s.type(UP)
  await s.type(ENTER)
  await until('the tasks', () => s.claude.ran.includes('another'))
  same([s.claude.ran, s.prints.length, noted(s)], [['the task', 'another'], 0, ASKED_HERE])
  isDiscreet(readFileSync(s.r.config.foldersPath, 'utf8'))
})
await act('once Claude Code has started without asking, the other worker begins at once there, as before; not in another folder, nor in the same one in the other place', async () => {
  const s = await stage({ shows: [] }, { isTried: false })
  await s.task('the task')
  const print = await until('the print worker', () => s.prints.find(({ users }) => users.length > 0))
  same([print.cwd, s.view.held], [WORK, undefined])
  for (const [folder, on] of [[`${WORK}2`, HERE[0][1]], [WORK.toUpperCase(), HERE[0][1]], [WORK, isWsl ? 'windows' : 'wsl Ubuntu'], [WORK, 'wsl Debian']]) {
    const foldersPath = join(temp, 'folders-of-others.json')
    writeFileSync(foldersPath, JSON.stringify({ started: [{ folder, on, at: '' }] }))
    const t = await stage({ shows: [] }, { isTried: false, config: { foldersPath } })
    await t.task('the task')
    await waits(t, TERMINAL_FIRST)
    same(t.prints.length, 0, `${folder} ${on}`)
  }
})
await act('the trial fails: the task waits, the user is told where to say that they trust the folder, and once they have it goes in by itself', async () => {
  const s = await stage(FAILS, { isTried: false, isNew: true, config: QUICK })
  await s.task('the task')
  await waits(s, NOT_TRUSTED)
  await until('the news', () => s.told('"the task" is waiting').length > 0)
  assert(/say so in the setup: .+ voice settings, press Change beside the folder/.test(s.told('"the task" is waiting')[0]), s.told('is waiting')[0])
  await s.task('another')
  await sleep(700)
  same([s.prints.length, s.claudes.length, s.told('" is waiting').length, s.view.held.reason], [0, 1, 1, NOT_TRUSTED])
  // What is said about another folder does not count.
  s.r.config.trustedCwd = `${WORK}2`
  await sleep(600)
  same(s.prints.length, 0)
  s.r.config.trustedCwd = WORK
  await until('the tasks', () => s.printed.includes('another'))
  same([s.printed, s.prints[0].cwd, noted(s)], [['the task', 'another'], WORK, []])
  await until('the hold to be over', () => s.view.held === undefined)
})
await act('said before: it counts once the trial has failed, and not while the terminal is still possible', async () => {
  const s = await stage(FAILS, { isTried: false, isNew: true, config: { ...QUICK, terminal: { trialMs: 400 }, trustedCwd: WORK } })
  await s.task('the task')
  await waits(s, TERMINAL_FIRST)
  await sleep(100)
  same(s.prints.length, 0)
  await until('the task', () => s.printed.includes('the task'))
  same(s.told('" is waiting'), [])
})
await act('taken back in the middle of a talk: the next task waits; a stop withdraws it, and nothing goes in later', async () => {
  const s = await stage([], { isNew: true, config: { workerView: 'log', trustedCwd: WORK } })
  await s.task('one')
  const print = await until('the print worker', () => s.prints.find(({ users }) => users.length > 0))
  s.r.config.trustedCwd = ''
  await s.task('two')
  await waits(s, NOT_TRUSTED)
  same((await s.r.post('/voice-agent/worker/stop', { session: s.session })).status, 200)
  await until('the stop', () => s.view.held === undefined && print.requests('interrupt').length === 1)
  s.r.config.trustedCwd = WORK
  await sleep(700)
  same([s.printed, s.view.state], [['one'], 'idle'])
})
await act('`workerView: log`: the word of the user from the beginning, and no trial', async () => {
  const s = await stage([], { isTried: false, isNew: true, config: { workerView: 'log' } })
  same((await s.r.post('/voice-agent/worker/send', { session: s.session, text: 'typed' })).status, 200)
  await waits(s, NOT_TRUSTED)
  await sleep(100)
  same([s.prints.length, s.versions], [0, 0])
  const t = await stage([], { isTried: false, isNew: true, config: { workerView: 'log', trustedCwd: WORK } })
  await t.task('the task')
  await until('the task', () => t.printed.includes('the task'))
})
await act('the trial passes in the setup while a task waits: the terminal comes, asks, and the task goes in there', async () => {
  const s = await stage([{ shows: QUESTION }, triable(), asking()], { isTried: false, isNew: true })
  await s.task('the task')
  await waits(s, NOT_TRUSTED)
  const run = terminalTrial({ logger: { info: () => {} }, subprocess: { spawn: s.spawn, forget: s.forget } }, s.r.config).run(new AbortController().signal)
  same((await run).terminal, 'works')
  await waits(s, HOLD_TEXT.trust)
  same([s.claudes.length, s.prints.length], [3, 0])
  await s.type(UP)
  await s.type(ENTER)
  await until('the task', () => s.claude.ran.includes('the task'))
  same([s.prints.length, noted(s)], [0, ASKED_HERE])
})
await act('the terminal shows something nobody knows and is given up: that is no yes either', async () => {
  const s = await stage(ending, { isNew: true, config: { terminal: { startMs: 40 } } })
  await s.task('the task')
  await until('the news', () => s.told('off until voice is started again').length > 0)
  await waits(s, NOT_TRUSTED)
  await sleep(100)
  same([s.prints.length, noted(s)], [0, []])
})

/** A talk in a folder that was noted and that the user has told the app to trust, in which they have just said no to Claude Code. */
const refused = async (hows, config = {}) => {
  const s = await stage([asking(), ...hows], { config: { trustedCwd: WORK, ...config } })
  await s.task('the task')
  await waits(s, HOLD_TEXT.trust)
  await s.type(ENTER)
  await until('the news of the end', () => s.told(NEVER_STARTED).length === 1)
  same([noted(s), s.r.config.trustedCwd, s.r.takenBack()], [[], '', 1])
  // What the last worker without a terminal had done before does not count here.
  same(s.printed, [])
  return s
}
await act('after a no: a new talk waits for the terminal, and asks again', async () => {
  const s = await refused([asking()])
  const t = await another(s)
  await t.task('the next')
  await waits(t, HOLD_TEXT.trust)
  await sleep(50)
  same([t.printed, s.claudes.length], [[], 2])
})
await act('after a no: a talk whose trial fails gives the task to nobody', async () => {
  const s = await refused([FAILS], QUICK)
  writeFileSync(s.trialPath, JSON.stringify({ version: '2.1.355', mod: modVersion(place), isPassed: true, at: '' }))
  const t = await another(s)
  await t.task('the next')
  await waits(t, NOT_TRUSTED)
  await sleep(600)
  same([t.printed, JSON.parse(readFileSync(s.trialPath, 'utf8')).isPassed], [[], false])
})
await act('after a no: the app after a restart finds neither the note nor the word of the user', async () => {
  const file = join(temp, 'kept', 'settings.json')
  const folder = join(temp, 'work of ada')
  mkdirSync(folder, { recursive: true })
  const settings = new Settings(file, {}, () => {})
  settings.change({ workFolder: folder, trustedFolder: folder })
  const s = await refused([])
  // This is what the app does when it is told so.
  settings.change({ trustedFolder: '' })
  same([settings.isTrusted, new Settings(file, {}, () => {}).isTrusted], [false, false])
  for (const config of [{ workerView: 'log' }, { ...QUICK }]) {
    const t = await stage(FAILS, { isTried: false, isNew: true, config: { ...config, foldersPath: s.r.config.foldersPath } })
    await t.task('the next')
    await waits(t, NOT_TRUSTED)
    await sleep(100)
    same(t.prints.length, 0)
  }
})
await act('after a no: another model starts no other worker', async () => {
  const s = await refused([asking()])
  const { workerModel } = (await s.r.post('/voice-agent/config', { workerModel: 'haiku' })).json()
  same(workerModel.value, 'haiku')
  await s.task('the next')
  await waits(s, HOLD_TEXT.trust)
  await sleep(50)
  same([s.claude.option('--model'), s.printed], ['haiku', []])
})
await act('after a no: a terminal that does not come up later, or crashes, does not bring the other worker', async () => {
  const s = await refused([ending], { terminal: { startMs: 40 } })
  await s.task('the next')
  await until('the news', () => s.told('off until voice is started again').length > 0)
  await waits(s, NOT_TRUSTED)
  await sleep(100)
  same(s.printed, [])
})
await act('a folder it asks about each time: a yes holds for that terminal, and the next talk begins in the terminal again', async () => {
  const s = await stage([asking(), asking(), asking()], { isNew: true })
  for (const [isFirst, talk] of [[true, s], [false, undefined]]) {
    const t = talk ?? await another(s)
    await t.task(`task ${isFirst}`)
    await waits(t, HOLD_TEXT.trust)
    same(noted(s), isFirst ? [] : [[...HERE[0], 'again']])
    await t.type(UP)
    await t.type(ENTER)
    await until('the task', () => s.claude.ran.includes(`task ${isFirst}`))
  }
  same(noted(s), [[...HERE[0], 'again']])
  // From now on nothing begins there without it.
  writeFileSync(s.trialPath, JSON.stringify({ version: '2.1.355', mod: modVersion(place), isPassed: true, at: '' }))
  const t = await stage({ shows: [] }, { isTried: false, isNew: true, config: { foldersPath: s.r.config.foldersPath } })
  await t.task('the next')
  await waits(t, TERMINAL_FIRST)
  same(t.prints.length, 0)
})
/** A first talk in a new folder, in which the user has said yes to Claude Code. What it finds out about its version takes a while from then on. */
const agreed = async (hows) => {
  const s = await stage([asking(), ...hows], { isNew: true })
  await s.task('first')
  await waits(s, HOLD_TEXT.trust)
  await s.type(UP)
  await s.type(ENTER)
  await until('the first task', () => s.claude.ran.includes('first'))
  same([s.printed, noted(s)], [[], ASKED_HERE])
  s.versionMs = 300
  return s
}
await act('a folder it asks about each time: a task in the first second of the second talk is given to nobody before the user has answered', async () => {
  const s = await agreed([asking()])
  const t = await another(s)
  await t.task('second')
  await waits(t, TERMINAL_FIRST)
  await sleep(150)
  same([t.printed, s.claudes.length], [[], 1])
  await waits(t, HOLD_TEXT.trust)
  await sleep(50)
  same([t.printed, s.claude.ran, s.claudes.length], [[], [], 2])
  await t.type(UP)
  await t.type(ENTER)
  await until('the second task', () => s.claude.ran.includes('second'))
  same([t.printed, noted(s)], [[], ASKED_HERE])
})
await act('an ordinary folder: the second talk begins in the terminal once more, without a question, and from the third on the work starts at once', async () => {
  const s = await agreed([{ version: VERSION, answer: () => 'done' }])
  const second = await another(s)
  await second.task('second')
  await waits(second, TERMINAL_FIRST)
  await until('the second task', () => s.claude.ran.includes('second'))
  same([second.printed, s.claudes.length, noted(s)], [[], 2, HERE])
  const third = await another(s)
  await third.task('third')
  await until('the third task', () => third.printed.includes('third'))
  same([third.view.held, s.claudes.length, noted(s)], [undefined, 2, HERE])
})
await act('another folder is chosen: the running talk stays in its own, and the next one asks for the new one', async () => {
  const other = `${WORK}2`
  if (!isWsl) mkdirSync(other, { recursive: true })
  const s = await stage([], { isNew: true, config: { workerView: 'log', trustedCwd: WORK } })
  Object.assign(s.r.config, { workerCwd: other, trustedCwd: '' })
  await s.task('the task')
  const print = await until('the print worker', () => s.prints.find(({ users }) => users.length > 0))
  same([print.cwd, s.view.cwd], [WORK, WORK])
  const t = await another(s)
  same(t.view.cwd, other)
  await t.task('the next')
  await waits(t, NOT_TRUSTED)
  await sleep(100)
  assert(!t.printed.includes('the next'), 'it works in the other folder')
  s.r.config.trustedCwd = other
  await until('the next', () => t.printed.includes('the next'))
  same(last(t.prints).cwd, other)
})
await check('the note: exact, once for each folder, not without end; a file that cannot be read means none, and is told', () => {
  const [path, logs] = [join(temp, 'notes', 'folders.json'), []]
  const folders = new StartedFolders(path, (line) => { logs.push(line) })
  same([folders.find('C:\\a', 'windows'), existsSync(path), logs], [undefined, false, []])
  folders.keep('C:\\a', 'windows')
  folders.keep('C:\\a', 'windows', true)
  folders.keep('C:\\a', 'wsl')
  same([folders.find('C:\\a', 'windows').asksAgain, folders.find('C:\\a', 'wsl').asksAgain, folders.find('c:\\a', 'windows'), folders.find('C:\\a\\', 'windows')], [true, undefined, undefined, undefined])
  same(JSON.parse(readFileSync(path, 'utf8')).started.length, 2)
  folders.forget('C:\\a', 'windows')
  same([folders.find('C:\\a', 'windows'), folders.find('C:\\a', 'wsl') !== undefined], [undefined, true])
  for (let count = 0; count < 210; count += 1) folders.keep(`C:\\${count}`, 'windows')
  same([JSON.parse(readFileSync(path, 'utf8')).started.length, folders.find('C:\\209', 'windows') !== undefined], [200, true])
  for (const [content, warned] of [['{ "started"', 1], ['[]', 1], ['{ "started": "C:" }', 1], ['{ "started": [5, null, { "folder": 5, "on": "windows" }, { "folder": "C:\\\\a" }] }', 1]]) {
    writeFileSync(path, content)
    same([folders.find('C:\\a', 'windows'), logs.length], [undefined, warned], content)
  }
})

console.log('== 7. how much the worker may do ==')
const modeOf = script => /--permission-mode'? '?([\w-]+)/.exec(script)?.[1]
for (const mode of WORKER_MODES) {
  await act(`${mode}: both kinds of worker are started in it, and the trial in one that asks`, async () => {
    const s = await stage([triable(), { version: VERSION, answer: () => 'done' }], { isTried: false, config: { workerMode: mode } })
    await s.task('one')
    const print = await until('the print worker', () => s.prints.find(({ users }) => users.length > 0))
    same(modeOf(print.script), mode)
    print.finish('one is done')
    await until('the terminal', () => s.claudes.length === 2 && s.claude.isReady, 5000)
    same([modeOf(s.claude.command), modeOf(s.claudes[0].command)], [mode, mode === 'auto' ? 'auto' : 'default'])
    same(s.claude.command.match(/permission-mode/g).length, 1)
  })
}
await check('no mode that asks less can be set, in either place, and one that gets there all the same becomes the one that asks most', () => {
  for (const mode of ['bypassPermissions', 'dontAsk', 'plan', 'manual', 'Auto', '', null, 1, ['auto']]) {
    let refused = 0
    for (const attempt of [
      () => new voiceAgent.Config({ workerMode: mode }), () => { new Settings(join(temp, 'none', 'settings.json'), {}, () => {}).change({ workerMode: mode }) },
    ]) {
      try { attempt() } catch { refused += 1 }
    }
    // For the schema nothing at all is what is left out.
    if (mode !== null) same(refused, 2, String(mode))
    same(modeArgs(mode), ['--permission-mode', 'default'])
  }
  same(new voiceAgent.Config({}).workerMode, 'auto')
  same(WORKER_MODES.map(modeArgs), [['--permission-mode', 'auto'], ['--permission-mode', 'acceptEdits'], ['--permission-mode', 'default']])
})
await act('the setting is read anew for every talk, and a talk keeps the one it has begun with', async () => {
  const [spawned, disposers, routes] = [[], [], new Map()]
  const config = new voiceAgent.Config({ ...FAST, conversationPath: join(temp, 'conversation-of-modes.json') })
  voiceAgent.apply({
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    effect: (factory) => { disposers.push(factory()) },
    webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
    subprocess: {
      spawn: (spec) => {
        const fake = new FakeCli(spec)
        if (fake.kind === 'front') playFront(fake)
        else playWorker(fake)
        spawned.push(fake)
        return fake.handle
      },
      lookUp: async () => 'missing', forget: async () => {},
    },
  }, config)
  const server = createServer((req, res) => { void routes.get(new URL(req.url, 'http://x').pathname).handler(req, res) })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const post = (path, body) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: server.address().port, method: 'POST', path, agent: false }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (chunk) => { text += chunk }).on('end', () => { resolve(JSON.parse(text)) })
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
  keep({ dispose: async () => { for (const undo of disposers.reverse()) await undo(); server.closeAllConnections(); server.close() } })
  const seen = []
  for (const mode of ['acceptEdits', 'default', 'auto']) {
    config.workerMode = mode
    const { session } = await post('/voice-agent/start', {})
    config.workerMode = 'default'
    await post('/voice-agent/worker/send', { session, text: 'the task' })
    const worker = await until('the worker', () => spawned.find(({ kind, exited, users }) => kind === 'worker' && !exited && users.length > 0))
    seen.push(modeOf(worker.script))
    await post('/voice-agent/stop', { session })
    await until('its end', () => worker.exited)
  }
  same(seen, ['acceptEdits', 'default', 'auto'])
})

const NOT_AUTO = 'does not decide by itself now'
await act('auto is not to be had: Claude Code says so in passing, the user is told once, and the work goes on', async () => {
  const asDefault = (worker) => {
    const { emit } = worker
    worker.emit = message => emit.call(worker, message.subtype === 'init' ? { ...message, permissionMode: 'default' } : message)
  }
  const s = await stage([], { config: { workerView: 'log' }, claudeCode: { onWorker: asDefault } })
  for (const task of ['one', 'two']) {
    await s.task(task)
    const worker = await until(task, () => s.prints.find(({ exited, users }) => !exited && users.some(message => content(message) === task)))
    worker.finish(`${task} is done`)
    await until('its news', () => s.told(`${task} is done`).length > 0)
  }
  await until('the notice', () => s.told(NOT_AUTO).length > 0)
  same([s.told(NOT_AUTO).length, s.events.of('worker-log').filter(({ text }) => text.includes(NOT_AUTO)).length], [1, 1])
  // Nothing is said when it is what the user has chosen.
  const t = await stage([], { config: { workerView: 'log', workerMode: 'default' }, claudeCode: { onWorker: asDefault } })
  await t.task('one')
  await until('the task', () => t.printed.includes('one'))
  await sleep(50)
  same(t.told(NOT_AUTO), [])
})
await act('a version that does not know the word: the same task goes to one that asks before everything, and the user is told', async () => {
  let count = 0
  const refuse = (worker) => {
    count += 1
    if (modeOf(worker.script) !== 'auto') return
    // It ends before it reads anything.
    worker.slow = true
    worker.stderr = "error: option '--permission-mode <mode>' argument 'auto' is invalid. Allowed choices are acceptEdits, bypassPermissions, default, plan."
    setImmediate(() => { worker.exit(1) })
  }
  const s = await stage([], { config: { workerView: 'log' }, claudeCode: { onWorker: refuse } })
  await s.task('the task')
  const worker = await until('the second worker', () => s.prints.find(({ script, users }) => modeOf(script) !== 'auto' && users.length > 0))
  same([modeOf(worker.script), worker.users.map(content), count], ['default', ['the task'], 2])
  await until('the notice', () => s.told(NOT_AUTO).length > 0)
  worker.finish('it is done')
  await until('the news', () => s.told('it is done').length > 0)
  same([s.told(NOT_AUTO).length, s.told('did not finish')], [1, []])
})
await act('the same in the terminal, where a request or the end of a turn names the mode; not when the user has changed it there', async () => {
  const asDefault = claude => Object.assign(claude, { askHook: (askId, request) => { FakeClaude.prototype.askHook.call(claude, askId, { ...request, permission_mode: 'default' }) } })
  const s = await stage({ version: VERSION })
  await until('the terminal', () => s.view?.terminal !== undefined && s.claude.isReady)
  asDefault(s.claude)
  await s.task('the task')
  await until('the turn', () => s.claude.turn !== undefined)
  s.claude.permission('make')
  await until('the notice', () => s.told(NOT_AUTO).length === 1)
  const t = await stage({ version: VERSION })
  await until('the terminal', () => t.view?.terminal !== undefined && t.claude.isReady)
  asDefault(t.claude)
  await t.type(SHIFT_TAB)
  await t.task('the task')
  await until('the turn', () => t.claude.turn !== undefined)
  t.claude.permission('make')
  await until('the request', () => t.announced('make').length > 0)
  await sleep(50)
  same(t.told(NOT_AUTO), [])
  // At the end of a turn.
  const u = await stage({ version: VERSION })
  await until('the terminal', () => u.view?.terminal !== undefined && u.claude.isReady)
  const { fire } = u.claude
  u.claude.fire = (name, event, core) => fire.call(u.claude, name, name === 'classic.Stop' ? { ...event, permission_mode: 'default' } : event, core)
  await u.task('the task')
  await until('the turn', () => u.claude.turn !== undefined && u.claude.box === '')
  u.claude.finish('it is done')
  await until('the notice', () => u.told(NOT_AUTO).length === 1)
})

console.log('== 8. requests for files ==')
/** A file of the work, as Claude Code names it where it runs. */
const fileOf = name => isWsl ? `${WORK}/${name}` : join(WORK, name)
const [EDIT, WRITE] = [{ file_path: fileOf('list.txt'), old_string: 'a', new_string: 'b' }, { file_path: fileOf('new.txt'), content: 'a' }]
await act('in the terminal: allowed by voice, refused by the button, allowed by a key of the user', async () => {
  const s = await stage({ version: VERSION }, { config: { workerMode: 'default' } })
  await until('the terminal', () => s.view?.terminal !== undefined && s.claude.isReady)
  await s.task('the work')
  await until('the turn', () => s.claude.turn !== undefined && s.claude.commands.at(-1)?.op === 'restore')
  s.claude.permission('the edit', { tool: 'Edit', input: EDIT })
  await until('the request', () => s.announced('edit a file: list dot txt. Yes or no?').length > 0)
  await sleep(120)
  await s.say('yes')
  await until('the yes', () => s.claude.decisions.length === 1)
  const id = s.claude.permission('the new file', { tool: 'Write', input: WRITE })
  await until('the second', () => s.events.of('ask').length === 2)
  same(await s.press(id, false), 200)
  await until('the no', () => s.claude.decisions.length === 2)
  s.claude.permission('another edit', { tool: 'Edit', input: EDIT })
  await until('the third', () => s.events.of('ask').length === 3)
  await s.type('1')
  await until('the key', () => s.claude.decisions.length === 3)
  same(s.claude.decisions.map(({ isAllowed, by }) => [isAllowed, by]), [[true, 'hook'], [false, 'hook'], [true, 'key']])
})
await act('without a terminal: the same by voice and button; of several at once only the button decides, and the user is told so', async () => {
  const s = await stage([], { config: { workerView: 'log', workerMode: 'default' } })
  await s.task('the work')
  const worker = await until('the worker', () => s.prints.find(({ users }) => users.length > 0))
  worker.ask('p1', 'Edit', EDIT)
  await until('the request', () => s.announced('edit a file: list dot txt.').length > 0)
  await sleep(120)
  await s.say('yes')
  const decisions = () => worker.answers().map(({ request_id: id, response }) => [id, response.behavior])
  await until('the yes', () => decisions().length === 1)
  worker.ask('p2', 'Write', WRITE)
  await until('the second request', () => s.announced('write a file: new dot txt. Yes or no?').length > 0)
  worker.ask('p3', 'Edit', EDIT)
  await until('the third', () => s.announced('edit a file: list dot txt. Several requests are waiting, so use the buttons on the screen.').length > 0)
  await sleep(120)
  await s.say('yes')
  await sleep(120)
  same(decisions(), [['p1', 'allow']], 'a yes to nobody knows which')
  same([await s.press('p2', false), await s.press('p3', true)], [200, 200])
  await until('both', () => decisions().length === 3)
  same(decisions(), [['p1', 'allow'], ['p2', 'deny'], ['p3', 'allow']])
})

console.log(`\n${tally.passes} passed, ${tally.failures} failed`)
rmSync(temp, { recursive: true, force: true })
process.exit(tally.failures === 0 ? 0 : 1)
