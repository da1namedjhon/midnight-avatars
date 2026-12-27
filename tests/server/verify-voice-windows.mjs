// Verification for Claude Code on Windows itself, with real programs: a real `claude.exe` that stands in for Claude Code
// (`fixtures/stand-in.cs`, compiled here with the compiler that every Windows has, and `stand-in-claude.mjs`), started, spoken to and ended by the
// real talk, over real pipes and in real terminals. Nothing of the user's Claude Code is run or read, and nothing goes to the network.
//
// The suites beside this one check what the talk does with fakes in the place of all programs, for Windows and for WSL.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { buildStandIn, isRunning, mixedIn, onlyShown } from '../app/fixtures/processes.mjs'
import { home, WORK } from './claude-way.mjs'
import { assert, check, conversation, last, same, SRC, tally, temp, until } from './voice-rig.mjs'

const { ClaudeProcess, frontArgs, workerArgs } = await import(`${SRC}/talk/claude-process.ts`)
const { findClaude, NoClaude } = await import(`${SRC}/talk/find-claude.ts`)
const { WindowsPlace } = await import(`${SRC}/talk/place-windows.ts`)
const { listProcesses, splitCommand } = await import(`${SRC}/host/windows-processes.ts`)
const { CLAUDE_LOGIN_FAILURE } = await import(`${SRC}/host/claude-cli.ts`)
const { TerminalLink } = await import(`${SRC}/talk/terminal-link.ts`)
const { checkTerminal } = await import(`${SRC}/talk/terminal-check.ts`)
const { noteSettings, WORKER_NOTE } = await import(`${SRC}/talk/worker-note.ts`)
const { frontInstructions } = await import(`${SRC}/talk/prompt.ts`)
const { TALK_DIR } = await import(`${SRC}/host/places.ts`)
const { startHostedTerminal } = await import(`${SRC}/host/hosted-terminals.ts`)
const terminalPart = await import(`${SRC}/host/terminal.ts`)
const { Programs } = await import(`${SRC}/app/programs.ts`)
const { treeEndingTerminals } = await import(`${SRC}/app/terminals.ts`)

// ---- the stand-in, and the parts of the app that start it ----

/** Texts that some reader on the way could take for something else. */
const HARD = [
  'a b', 'say "hi"', '%PATH%', 'a & b | c > d < e', '^caret^ & ^', 'Grüße, 你好 €', 'one\nnext\r\nlast', '', 'back\\slash\\', 'ends "so\\"', '\\\\server\\a b\\', "it's $HOME `x`",
  '!name!', '--x=y z', '"', '\\"', '/c echo', 'a\tb', '%~dp0', '$(calc)', ';', '*',
]

const programs = join(temp, 'Programme (ä) & mehr')
mkdirSync(programs)
const CLAUDE = join(programs, 'claude.exe')
execFileSync(join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), [
  '/nologo', `/out:${CLAUDE}`, fileURLToPath(new URL('./fixtures/stand-in.cs', import.meta.url)),
], { stdio: 'inherit' })
writeFileSync(join(programs, 'claude.txt'), `${process.execPath}\r\n${fileURLToPath(new URL('./stand-in-claude.mjs', import.meta.url))}\r\n`)
process.env.STAND_IN_FOLDER = temp
// Another one for what Claude Code itself may start, also with a window: small ones come up in the corner for a few seconds.
buildStandIn(join(temp, 'stand-in.exe'))
// The spool folders go where temporary files go, as long as that is in the folder of the user, and that has their name in it.
const tmp = join(home, 'Tëmp files')
mkdirSync(tmp)
process.env.TEMP = process.env.TMP = tmp

const calls = () => existsSync(join(temp, 'calls.jsonl')) ? readFileSync(join(temp, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
const spools = () => readdirSync(tmp).filter(name => name.startsWith('midnight-avatars-worker-'))
const warnings = []
const running = new Programs((message) => { warnings.push(message) })
const reach = { subprocess: running, claudeBin: CLAUDE, hostCwd: temp, graceMs: 2000 }
const place = new WindowsPlace(reach)
const disposers = []
const routes = new Map()
terminalPart.apply({
  logger: { info: () => {}, warn: (message) => { warnings.push(message) } },
  effect: (start) => { disposers.push(start()) },
  webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
}, new terminalPart.Config({}), treeEndingTerminals(running))

/** A Claude Code over pipes. */
const start = (args = workerArgs('', '', { create: randomUUID() }), { role = 'worker', graceMs = 2000 } = {}) => {
  const self = { said: [], exit: undefined }
  self.process = new ClaudeProcess({
    subprocess: running, place, run: { role, cwd: WORK, args }, graceMs,
    onMessage: (message) => { self.said.push(message) },
    onExit: (exit) => { self.exit = exit },
  })
  self.send = (content) => { self.process.send({ type: 'user', uuid: randomUUID(), message: { role: 'user', content } }) }
  self.results = () => self.said.filter(({ type }) => type === 'result').map(({ result }) => result)
  self.ask = async (content) => {
    const before = self.results().length
    self.send(content)
    return until(`the answer to ${content.slice(0, 40)}`, () => self.results()[before], 15_000)
  }
  /** Have it start its two programs. */
  self.children = async (words = '') => (await self.ask(`children ${words}`)).split(' ').map(Number)
  return self
}
const allGone = (what, pids, ms = 5000) => until(`${what} to be gone`, () => !pids.some(isRunning), ms)

console.log('== 1. finding it ==')
/** A folder with files, for a search path. */
const folderWith = (name, files) => {
  const folder = join(temp, 'path', name)
  mkdirSync(folder, { recursive: true })
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(folder, file, '..'), { recursive: true })
    if (content === CLAUDE) copyFileSync(CLAUDE, join(folder, file))
    else writeFileSync(join(folder, file), content)
  }
  return folder
}
const NPM = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n'
const nobody = join(temp, 'nobody')
const search = (...folders) => findClaude('', { home: nobody, env: { Path: folders.join(';') } })
const refused = (fn) => {
  try { fn() } catch (error) {
    assert(error instanceof NoClaude, String(error))
    return error.message
  }
  throw new Error('it was found')
}
await check('the setting counts first: with quotes, with ~, with slashes, and without the ending', () => {
  for (const typed of [CLAUDE, `"${CLAUDE}"`, ` ${CLAUDE} `, CLAUDE.replaceAll('\\', '/'), CLAUDE.slice(0, -4)]) same(findClaude(typed).file, CLAUDE, typed)
  same(findClaude('~\\claude', { home: programs }).file, CLAUDE)
  same(findClaude('%USERPROFILE%\\claude.exe', { home: programs }).file, CLAUDE)
})
await check('without one it is where the installer puts it, before anything in the search path', () => {
  const installed = join(temp, 'installed', '.local', 'bin')
  mkdirSync(installed, { recursive: true })
  copyFileSync(CLAUDE, join(installed, 'claude.exe'))
  const other = folderWith('other', { 'claude.exe': CLAUDE })
  const found = env => findClaude('', { home: join(temp, 'installed'), env })
  same(found({ PATH: other }), { file: join(installed, 'claude.exe'), args: [], command: join(installed, 'claude.exe') }, 'a terminal does not know it')
  same(found({ PATH: `${other};${installed}\\` }).command, 'claude')
})
await check('then in the search path, where a name that is no program is passed over, and never in the current folder', () => {
  const broken = folderWith('broken', { 'claude.exe': 'echo this package is not complete' })
  const good = folderWith('good one', { 'claude.exe': CLAUDE })
  same(search('', '.', 'relative', broken, `"${good}"`), { file: join(good, 'claude.exe'), args: [], command: 'claude' })
  const before = process.cwd()
  process.chdir(good)
  try { refused(() => search('', '.')) } finally { process.chdir(before) }
})
await check('of an installation with npm the program behind its batch file is started, or Node with its script', () => {
  const modules = 'node_modules\\@anthropic-ai\\claude-code'
  const now = folderWith('npm', { 'claude.cmd': `${NPM}"%dp0%\\${modules}\\bin\\claude.exe"   %*\r\n`, claude: '#!/bin/sh', [`${modules}\\bin\\claude.exe`]: CLAUDE })
  same(search(now), { file: join(now, modules, 'bin', 'claude.exe'), args: [], command: 'claude' })
  same(findClaude(join(now, 'claude.cmd')).file, join(now, modules, 'bin', 'claude.exe'), 'named in the setting')
  const before = folderWith('older npm', {
    'claude.cmd': `${NPM}\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${modules}\\cli.js" %*\r\n`,
    [`${modules}\\cli.js`]: '',
  })
  same(search(before), { file: process.execPath, args: [join(before, modules, 'cli.js')], command: 'claude' })
  const pnpm = folderWith('pnpm', { 'claude.CMD': `@SETLOCAL\r\n@"%~dp0\\global\\claude.exe"   %*\r\n`, 'global\\claude.exe': CLAUDE })
  same(search(pnpm).file, join(pnpm, 'global', 'claude.exe'))
})
await check('any other batch file is refused, and so is one whose program is gone; the message is for the user', () => {
  for (const [name, content] of [
    ['wrapper', '@echo off\r\ncall something %*\r\n'], ['gone', `${NPM}"%dp0%\\gone\\claude.exe" %*\r\n`], ['variable', '@"%SOMEWHERE%\\claude.exe" %*\r\n'], ['loose', '@"claude.exe" %*\r\n'], ['large', `rem ${'x'.repeat(20_000)}\r\n@"%~dp0\\claude.exe" %*\r\n`],
  ]) {
    const folder = folderWith(name, { 'claude.cmd': content })
    const message = refused(() => search(folder))
    assert(message.includes(join(folder, 'claude.cmd')) && message.includes('not a Claude Code that can be started') && message.includes('https://code.claude.com/docs/en/setup'), message)
    assert(refused(() => findClaude(join(folder, 'claude.cmd'))).includes('has to name claude.exe itself'))
  }
})
await check('when there is none, voice says so and how to get one, and does not start', async () => {
  assert(/^Claude Code was not found on this PC\. Install it/.test(refused(() => search(nobody))))
  assert(refused(() => findClaude('C:\\nowhere\\claude.exe')).startsWith('There is no Claude Code at C:\\nowhere\\claude.exe'))
  assert(refused(() => findClaude('claude')).includes('has to be the whole path'))
  same(place.problem(WORK), undefined)
  same(place.problem(join(temp, 'nowhere')), `The folder that voice is to work in is not there: ${join(temp, 'nowhere')}. Choose another one on this page, then start voice again.`)
  assert(new WindowsPlace({ ...reach, claudeBin: 'C:\\nowhere\\claude.exe' }).problem(WORK).startsWith('There is no Claude Code at'))
})
await check('who is not signed in is told what to type', () => {
  same(place.signIn(), `Claude Code is not signed in. Open a terminal, run & "${CLAUDE}" once to sign in, then start voice again.`)
  const simple = folderWith('simple', { 'claude.exe': CLAUDE })
  assert(new WindowsPlace({ ...reach, claudeBin: join(simple, 'claude.exe') }).signIn().includes(`run ${join(simple, 'claude.exe')} once`))
})

console.log('== 2. to the letter ==')
await check('arguments and the folder arrive as they are', async () => {
  const { argv, cwd, env } = place.piped({ role: 'front', cwd: WORK, args: ['--version', ...HARD] })
  await running.spawn({ argv, cwd, env, stdio: { stdin: 'ignore', stdout: { maxBytes: 100 }, stderr: { maxBytes: 1000 } }, graceMs: 100 }).done
  same([last(calls()).args, last(calls()).cwd], [['--version', ...HARD], WORK])
})
await check('it says its version, and hears nothing of a Claude Code that the app was started by', async () => {
  Object.assign(process.env, { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'outer' })
  try {
    same(await place.version(new AbortController().signal), '2.1.999 (Claude Code)\n')
  } finally {
    delete process.env.CLAUDECODE
    delete process.env.CLAUDE_CODE_SESSION_ID
  }
  same(last(calls()).marks, [])
})
await check('behind the batch file of npm too', async () => {
  const folder = folderWith('npm for a try', { 'claude.cmd': `${NPM}"%dp0%\\bin\\claude.exe"   %*\r\n`, 'bin\\claude.exe': CLAUDE })
  copyFileSync(join(programs, 'claude.txt'), join(folder, 'bin', 'claude.txt'))
  const { argv, cwd, env } = new WindowsPlace({ ...reach, claudeBin: join(folder, 'claude.cmd') }).piped({ role: 'front', cwd: WORK, args: ['--version', ...HARD] })
  await running.spawn({ argv, cwd, env, stdio: { stdin: 'ignore', stdout: { maxBytes: 100 }, stderr: { maxBytes: 1000 } }, graceMs: 100 }).done
  same(last(calls()).args, ['--version', ...HARD])
})
await check('the longest instructions fit into a command line of Windows, with room for more', () => {
  const long = { persona: `${'"Ä person\\", '.repeat(200)}`.slice(0, 2000), sounds: ['laugh', 'sigh', 'hum', 'cough', 'yawn', 'gasp'] }
  const about = 'a "wise" old one, '.repeat(20)
  const lengths = [undefined, { place: 1, me: 'Ada', others: [{ name: 'Ben', about }, { name: 'Cleo', about }] }, { place: 3, me: 'Cleo', others: [{ name: 'Ada', about }, { name: 'Ben', about }] }].map((beside) => {
    // In the worst case every quote and every backslash before one is doubled.
    const args = frontArgs('claude-model-name', 'medium', frontInstructions(WORK, long, beside))
    return args.map(arg => arg.replace(/\\*"/g, '$&$&').length + 3).reduce((sum, length) => sum + length, CLAUDE.length)
  })
  assert(Math.max(...lengths) < 20_000, `${lengths.join()} of 32767`)
})
await check('Windows\' own way of taking a command line apart is ours', () => {
  const words = ['C:\\Program Files\\claude.exe', '--resume', 'a b', 'say "hi"', 'back\\', 'x\\\\"y', '']
  const line = words.map(word => /[\s"]|^$/.test(word) ? `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"` : word).join(' ')
  same(splitCommand(line), words)
  same(splitCommand('a "b ""c"" d"   e'), ['a', 'b "c" d', 'e'])
})

console.log('== 3. a long talk over pipes ==')
await check('300 turns with everything a text can have come back in their order, and it ends when its input is closed', async () => {
  const claude = start()
  const texts = Array.from({ length: 300 }, (_, at) => `${at} ${HARD[at % HARD.length]} \u2028 ${'long ü€ '.repeat(at % 50 === 0 ? 20_000 : 3)}`)
  for (const text of texts) claude.send(text)
  await until('all of them', () => claude.results().length === texts.length, 30_000)
  same(claude.results().map((text, at) => text === texts[at]).indexOf(false), -1)
  const at = Date.now()
  await claude.process.close()
  same([claude.exit.code, claude.exit.expected], [0, true])
  assert(Date.now() - at < 4000, `${Date.now() - at} ms`)
})
await check('a program that cannot be started is told of, and stops nothing', async () => {
  const claude = { exit: undefined }
  const gone = new WindowsPlace({ ...reach, claudeBin: 'C:\\nowhere\\claude.exe' })
  void new ClaudeProcess({ subprocess: running, place: gone, run: { role: 'front', cwd: WORK, args: [] }, graceMs: 100, onMessage: () => {}, onExit: (exit) => { claude.exit = exit } })
  await until('the end', () => claude.exit)
  assert(claude.exit.detail.includes('There is no Claude Code at'), claude.exit.detail)
})

console.log('== 4. it ends with everything it has started ==')
await check('one that ends in order, and leaves its programs behind', async () => {
  const claude = start()
  const pids = await claude.children()
  assert(pids.length === 2 && pids.every(isRunning), pids.join())
  await claude.process.close()
  same(claude.exit.expected, true)
  await allGone('its programs', pids, 100)
})
await check('one that does not end when its input is closed', async () => {
  const claude = start(undefined, { graceMs: 400 })
  const children = await claude.children('and stay')
  const pids = [claude.process.pid, last(calls()).pid, ...children]
  assert(pids.every(isRunning), pids.join())
  await claude.process.close()
  await allGone('it and its programs', pids)
})
await check('one that dies', async () => {
  const claude = start()
  const pids = await claude.children('and stay')
  const script = last(calls()).pid
  process.kill(claude.process.pid)
  // What it has started keeps its output open.
  await until('its end', () => claude.exit, 5000)
  same(claude.exit.expected, false)
  await allGone('its programs', [script, ...pids])
})
await check('what it has opened for the user to see stays, with all that came from it: when it ends in order, does not want to, and dies', async () => {
  for (const [name, words] of [['orderly', ''], ['unwilling', 'and stay'], ['dying', 'and stay']]) {
    const claude = start(undefined, { graceMs: 400 })
    await claude.ask(`mixed ${name} ${words}`)
    const all = await mixedIn(join(temp, name))
    if (name === 'dying') process.kill(claude.process.pid)
    else await claude.process.close()
    await until('its end', () => claude.exit, 5000)
    await onlyShown(join(temp, name), all, 5000)
  }
})
await check('nothing that is not its own is touched: a program with another starter goes on', async () => {
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'claude'], { stdio: 'ignore', windowsHide: true })
  const claude = start()
  await claude.children()
  await claude.process.close()
  same(isRunning(other.pid), true)
  other.kill()
})

console.log('== 5. in a real terminal ==')
const session = () => ({ create: randomUUID() })
/** A Claude Code in a terminal, with nothing of the talk above it. */
const link = (extra = {}) => {
  const self = { events: [], end: undefined }
  self.of = type => self.events.filter(event => event.type === type)
  self.link = new TerminalLink({ subprocess: running, place, graceMs: 2000, startTerminal: startHostedTerminal }, {
    cwd: WORK, model: '', session: session(), settings: noteSettings(place), ...extra,
  }, { onTerminal: () => {}, onEvent: (event) => { self.events.push(event) }, onInput: () => {}, onEnd: (end) => { self.end = end } })
  self.saw = (type, count = 1) => until(`${count} ${type}`, () => self.end !== undefined ? assert(false, JSON.stringify(self.end)) : self.of(type).length >= count && self.of(type)[count - 1], 15_000)
  /** Hand a prompt over beside the keyboard. */
  self.submit = text => self.link.command({ op: 'submit', text, effort: '' }, 5000)
  return self
}
await check('the mod is loaded and heard, the hook of the note is carried out, and arguments and the environment arrive', async () => {
  const t = link({ args: ['--append-system-prompt', ...HARD], env: { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: '0' } })
  const { version } = await t.saw('session.start')
  same([version, (await t.saw('note')).canTell], ['2.1.999', true])
  const { args, cwd, resume } = calls().findLast(call => call.args?.[0] === '--settings')
  same([args.slice(args.indexOf('--append-system-prompt') + 1), cwd, resume], [HARD, WORK, '0'])
  same(existsSync(args[1]) && args[1].startsWith(tmp) && spools().length === 1, true, 'the spool folder')
  await t.link.close()
  same(spools(), [], 'the folder is gone')
})
await check('commands and events go both ways to the letter, quickly and in their order', async () => {
  const t = link()
  await t.saw('session.start')
  const at = Date.now()
  for (let count = 0; count < 20; count += 1) await t.link.command({ op: 'ping' }, 5000)
  assert(Date.now() - at < 20 * 200, `${(Date.now() - at) / 20} ms each`)
  const texts = [...HARD.filter(text => text.trim() !== ''), '\u2028 and \u2029', 'long ü€ '.repeat(10_000)]
  for (const text of texts) await t.submit(text)
  await t.saw('prompt.submit', texts.length)
  same(t.of('prompt.submit').map(({ text }, at) => text === texts[at] || (text.length < texts[at].length && text.includes('\n[...]\n'))).indexOf(false), -1)
  await t.link.close()
})
await check('a permission waits for the answer, which its hook hands on; a second one is not answered by it', async () => {
  const t = link()
  await t.saw('session.start')
  await t.submit(`permission echo "Grüße"\n%PATH% & ^`)
  const ask = await t.saw('ask')
  same(ask.request.tool_input, { command: `echo "Grüße"\n%PATH% & ^` })
  assert(/^\d+\.\d+$/.test(ask.askId) && isRunning(Number(ask.askId.split('.')[1])), ask.askId)
  t.link.answer('1.1', { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny' } } })
  t.link.answer(ask.askId, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })
  same((await t.saw('ask-answered')).askId, ask.askId)
  await t.saw('turn.complete')
  same(calls().findLast(({ by }) => by !== undefined), { ...calls().findLast(({ by }) => by !== undefined), decided: true, by: 'hook' })
  await t.link.close()
})
await check('one that the user decides at the screen is told of as over, though its hook cannot say so', async () => {
  const t = link()
  await t.saw('session.start')
  await t.submit('permission dir')
  const { askId } = await t.saw('ask')
  t.link.write('1')
  same((await t.saw('ask-killed')).askId, askId)
  same(t.of('ask-answered'), [])
  await t.link.close()
})
await check('several hooks at once: every line arrives whole', async () => {
  const t = link()
  await t.saw('session.start')
  const mod = calls().findLast(call => call.args?.[0] === '--settings').args[3]
  const hooks = Array.from({ length: 12 }, (_, at) => {
    const child = spawn(process.execPath, [join(mod, 'hooks', 'ask.mjs')], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    child.stdin.end(JSON.stringify({ tool_name: 'Write', tool_input: { at, content: 'ü'.repeat(200_000) } }, null, 2))
    child.said = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { child.said += chunk })
    child.over = new Promise((resolve) => { child.on('close', resolve) })
    return child
  })
  await t.saw('ask', 12)
  same(t.of('ask').map(({ request }) => request.tool_input.at).sort((a, b) => a - b), hooks.map((_, at) => at))
  assert(t.of('ask').every(({ request }) => request.tool_input.content.length === 200_000))
  for (const { askId, request } of t.of('ask')) t.link.answer(askId, { at: request.tool_input.at })
  await Promise.all(hooks.map(({ over }) => over))
  same(hooks.map(({ said }) => JSON.parse(said).at), hooks.map((_, at) => at))
  await t.link.close()
})
await check('the end of the link ends it with all it has started, also when it does not want to', async () => {
  for (const words of ['children', 'children and stay']) {
    const t = link()
    await t.saw('session.start')
    await t.submit(words)
    const pids = (await t.saw('turn.complete')).answer.split(' ').map(Number)
    const { pid, parent } = calls().findLast(call => call.args?.[0] === '--settings')
    assert(pids.length === 2 && [...pids, pid, parent].every(isRunning), pids.join())
    const at = Date.now()
    await t.link.close()
    assert(Date.now() - at < 8000, `${Date.now() - at} ms`)
    await allGone(words, [...pids, pid, parent], 100)
    same([spools(), t.end], [[], undefined])
  }
})
await check('and what it has opened for the user to see stays there as well', async () => {
  for (const [name, words] of [['closed', ''], ['kept', 'and stay']]) {
    const t = link()
    await t.saw('session.start')
    await t.submit(`mixed ${name} ${words}`)
    await t.saw('turn.complete')
    const all = await mixedIn(join(temp, name))
    await t.link.close()
    await onlyShown(join(temp, name), all)
    same([spools(), t.end], [[], undefined])
  }
})
await check('one that ends by itself is told of, and leaves nothing', async () => {
  const t = link()
  await t.saw('session.start')
  process.kill(calls().findLast(call => call.args?.[0] === '--settings').pid)
  await until('the end', () => t.end)
  await t.link.close()
  same([typeof t.end.exitCode, spools()], ['number', []])
})
await check('the folder of a channel that was killed is removed by the next one, and no other', async () => {
  const [left, foreign] = [join(tmp, 'midnight-avatars-worker-left'), join(tmp, 'midnight-avatars-workers')]
  mkdirSync(join(left, 'mod'), { recursive: true })
  writeFileSync(join(left, 'channel'), '2147483644')
  mkdirSync(foreign)
  const t = link()
  await t.saw('session.start')
  same([existsSync(left), existsSync(foreign)], [false, true])
  await t.link.close()
  rmSync(foreign, { recursive: true })
})

console.log('== 6. the trial, and the whole talk ==')
const TIMINGS = { commandMs: 3000, keyMs: 500, receiptMs: 700, quietMs: 100, startMs: 15_000, idleMs: 100, heldNewsMs: 6000, retryMs: 300, contactMs: 60_000 }
const projects = join(home, '.claude', 'projects')
await check('the trial of a version passes, with real keys in a real terminal, and leaves nothing', async () => {
  const [notes, logs] = [[], []]
  const path = join(temp, 'trial', 'terminal-check.json')
  /** What Claude Code would have written of it. */
  const asked = () => calls().findLast(call => call.args?.includes('--setting-sources') && call.args[0] === '--settings')
  const trace = join(projects, 'C--trial')
  const written = until('the trial', asked, 20_000).then(({ args }) => {
    mkdirSync(join(trace, 'memory'), { recursive: true })
    const id = args[args.indexOf('--session-id') + 1]
    writeFileSync(join(trace, `${id}.jsonl`), '{}\n')
    mkdirSync(join(trace, id))
  })
  const verdict = await checkTerminal({
    subprocess: running, place, graceMs: 2000, startTerminal: startHostedTerminal, timings: TIMINGS, model: 'haiku', timeoutMs: 30_000, path, log: (message) => { logs.push(message) },
  }, (text) => { notes.push(text) }, new AbortController().signal)
  same([verdict, JSON.parse(readFileSync(path, 'utf8')).isPassed], [{ isUsable: true, version: '2.1.999' }, true], logs.join('\n'))
  await written
  same(asked().cwd, join(TALK_DIR, 'terminal-check'))
  same([existsSync(join(TALK_DIR, 'terminal-check')), existsSync(trace), spools()], [false, false, []])
})
await check('from the first word to the end: work in the terminal, a question, an answer, a stop, and nothing left', async () => {
  const c = await conversation({
    claudeBin: CLAUDE, workerCwd: WORK, workerView: 'terminal', stopGraceMs: 2000, turnTimeoutMs: 10_000,
    terminal: { ...TIMINGS, trialPath: join(temp, 'trial', 'terminal-check.json') },
  }, (spec) => running.spawn(spec), { isReal: true })
  for (const [path, route] of routes) c.routes.set(path, route)
  const view = () => last(c.events.of('worker'))
  const { terminal } = await until('the terminal', () => view()?.terminal !== undefined && view(), 20_000)
  const log = part => c.events.of('worker-log').some(entry => JSON.stringify(entry).includes(part))
  await c.say('please say "Grüße" & more')
  await until('the task to be done', () => log('said: ') && log('\\"Grüße\\" & more') && view().state === 'idle', 20_000)
  await c.say('run this please permission mkdir made here')
  const [ask] = await until('the question', () => c.events.of('ask').length > 0 && c.events.of('ask'), 20_000)
  same((await c.post('/voice-agent/answer', { session: c.session, askId: ask.askId, allow: true })).status, 200)
  await until('the command to be done', () => log('ran: mkdir made here'), 20_000)
  same(existsSync(join(WORK, 'made here')), true)
  const screen = (await c.send('GET', '/terminal/sessions')).json().sessions
  same(screen.map(({ id }) => id), [terminal.id])
  await c.say('run this please children')
  const pids = await until('its programs', () => /"answer":"(\d+) (\d+)"|\b(\d{3,}) (\d{3,})\b/.exec(c.events.of('worker-log').map(entry => entry.text ?? '').join('\n'))?.slice(1).filter(Boolean).map(Number), 20_000)
  assert(pids.every(isRunning), pids.join())
  await c.say('run this please mixed whole')
  const all = await mixedIn(join(temp, 'whole'))
  const { pid } = calls().findLast(call => call.args?.[0] === '--settings')
  same((await c.post('/voice-agent/stop', { session: c.session })).status, 200)
  await allGone('all of it', [pid, ...pids], 1000)
  await onlyShown(join(temp, 'whole'), all, 1000)
  same(spools(), [])
  await c.dispose()
})

console.log('== 7. which conversation can be gone on with ==')
const sessions = join(home, '.claude', 'sessions')
const lookUp = id => place.lookUp(id, new AbortController().signal)
const project = join(projects, 'C--work')
/** A conversation that Claude Code has kept. */
const kept = () => {
  const id = randomUUID()
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, `${id}.jsonl`), '{}\n')
  return id
}
/** A Claude Code with these arguments that runs until it is ended. */
const holder = async (...args) => {
  const claude = start(['-p', ...args])
  await claude.ask('hello')
  return claude
}
/** What Windows says of a process. */
const entryOf = async pid => (await listProcesses()).find(entry => entry.pid === pid)
const noted = (pid, fields) => {
  mkdirSync(sessions, { recursive: true })
  writeFileSync(join(sessions, `${pid}.json`), JSON.stringify({ pid, ...fields }))
}
await check('a file that is there and that nobody has is free; no file, an empty one, or none of Claude Code\'s folders are told apart', async () => {
  rmSync(join(home, '.claude'), { recursive: true, force: true })
  same(await lookUp(randomUUID()), 'unknown')
  const [id, empty] = [kept(), randomUUID()]
  appendFileSync(join(project, `${empty}.jsonl`), '')
  same([await lookUp(id), await lookUp(empty), await lookUp(randomUUID())], ['free', 'missing', 'missing'])
})
await check('one that a running Claude Code names on its command line is held, a copy of it is not', async () => {
  for (const [args, state] of [[id => ['--session-id', id], 'held'], [id => ['--resume', id], 'held'], [id => ['--resume', id, '--fork-session', '--session-id', randomUUID()], 'free'], [id => ['--append-system-prompt', `--resume ${id}`], 'free']]) {
    const id = kept()
    const claude = await holder(...args(id))
    same(await lookUp(id), state, args('id').join(' '))
    await claude.process.close()
  }
})
await check('what Claude Code notes of its processes counts more, in both of its ways to write a time, but only for the process it is of', async () => {
  const [first, second] = [kept(), kept()]
  const claude = await holder('--session-id', first)
  const { fileTime, ticks } = await entryOf(claude.process.pid)
  const script = calls().findLast(({ args }) => args?.[0] === '-p').pid
  const inner = await entryOf(script)
  // Both of its processes have the command line here; the real one is a single program.
  for (const [mine, others] of [[{ procStart: String(ticks) }, { procStart: String(inner.ticks) }], [{ procStartFt: String(fileTime) }, { procStartFt: String(inner.fileTime) }]]) {
    noted(claude.process.pid, { sessionId: second, ...mine })
    noted(script, { sessionId: second, ...others })
    same([await lookUp(first), await lookUp(second)], ['free', 'held'], Object.keys(mine)[0])
  }
  noted(claude.process.pid, { sessionId: second, procStart: String(ticks - 10_000_000n) })
  noted(script, { sessionId: second, procStart: String(ticks - 10_000_000n) })
  same([await lookUp(first), await lookUp(second)], ['held', 'free'], 'a note of an earlier process with that number')
  noted(999_999, { sessionId: second, procStart: '1' })
  same(await lookUp(second), 'free', 'a note of a process that is gone')
  await claude.process.close()
})
await check('one that is just ending is waited for', async () => {
  const id = kept()
  const claude = await holder('--session-id', id)
  setTimeout(() => { void claude.process.close() }, 700)
  same(await lookUp(id), 'free')
})

console.log('== 8. a sign-in that is missing ==')
await check('the messages of Claude Code about its sign-in are known by it, and words that only look like it are not', async () => {
  const isLogin = text => CLAUDE_LOGIN_FAILURE.test(text)
  for (const text of [
    'Not logged in · Please run /login', 'Invalid API key · Please run /login', 'Please log in', 'Login expired', 'OAuth token revoked · Please run /login', 'OAuth token has expired',
    'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', 'Failed to authenticate. API Error: 401 Invalid authentication credentials',
    'authentication_failed', 'Unauthorized', 'Session expired. Please run /login to sign in again.', 'Your login has expired.', 'AWS credentials expired or invalid', 'Your account does not have access to Claude Code. Please run /login.', 
  ]) same(isLogin(text), true, text)
  for (const text of [
    'The author of the file is unknown', 'Two authors were found', 'This was authored by Ada', 'an authoritative source', 'authorized by you', 'the authority', 'Request timed out', 'API Error: 500 overloaded',
    'blogging is fun', 'the catalog in it', 'the log involved', 'error 4011', 'line 14010', 'the dialog input', 'analog in',
  ]) same(isLogin(text), false, text)
})

for (const undo of disposers.splice(0).reverse()) await undo()
await running.close()
same(warnings, [], 'nothing was complained about')
console.log(`\n${tally.passes} passed, ${tally.failures} failed`)
await sleep(200)
try { rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }) } catch (error) { console.log(`  left behind: ${error.message}`) }
process.exit(tally.failures === 0 ? 0 : 1)
