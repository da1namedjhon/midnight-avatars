// Whether programs are started as asked, and whether none of them stays: when one is ended, when the app ends, and when it is killed; but
// nothing that the user can see is ever closed. For that small windows of the stand-in come up in the corner for a few seconds.
//   node tests/app/verify-programs.mjs
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { leftOf } from '../../server/host/process-tree.ts'
import { listProcesses, listProcessesNow, parseList } from '../../server/host/windows-processes.ts'
import { childEnv, OutputTail, Programs } from '../../server/app/programs.ts'
import { treeEndingTerminals } from '../../server/app/terminals.ts'
import { allGone, assert, buildStandIn, check, finish, isRunning, mixedIn, onlyShown, pidsIn, same, skip, stopAll, temp, thrownBy } from './fixtures/checks.mjs'

const told = []
const programs = new Programs((message) => { told.push(message) })
const kept = { stdin: 'ignore', stdout: { maxBytes: 100_000 }, stderr: { maxBytes: 100_000 } }
/** Run some JavaScript as a program. */
const run = (code, spec = {}) => programs.spawn({ argv: [process.execPath, '-e', code], cwd: temp, stdio: kept, graceMs: 1000, ...spec })

console.log('== 1. starting ==')
await check('arguments arrive as they are, the folder is the one asked for, and output and exit code come back', async () => {
  const strange = ['a b', 'say "yes"', 'back\\slash\\', '%PATH%', '& whoami', 'ü']
  const program = programs.spawn({ argv: [process.execPath, '-e', 'console.log(JSON.stringify([process.cwd(), process.argv.slice(1)])); console.error("no"); process.exit(4)', ...strange], cwd: temp, stdio: kept, graceMs: 1000 })
  assert(program.pid > 0)
  same(await program.done, { exitCode: 4, signal: null })
  const [cwd, argv] = JSON.parse(program.collected.stdout.readFrom(0).text)
  same([cwd.toLowerCase(), argv, program.collected.stderr.readFrom(0).text], [temp.toLowerCase(), strange, 'no\n'])
  same([program.stdin, program.stdout, program.stderr], [undefined, undefined, undefined])
})
await check('a text for its input arrives whole, and raw streams go both ways', async () => {
  const text = 'ä'.repeat(100_000)
  const echo = 'process.stdin.pipe(process.stdout)'
  const given = run(echo, { stdio: { stdin: { data: text }, stdout: { maxBytes: 1_000_000 }, stderr: 'pipe' } })
  await given.done
  assert(given.collected.stdout.readFrom(0).text === text, 'it is not the same')
  const raw = run(echo, { stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 10 } } })
  raw.stdin.write('one')
  const [first] = await raw.stdout.take(1).toArray()
  same(first.toString(), 'one')
  raw.stdin.end()
  same((await raw.done).exitCode, 0)
})
await check('a program that is not there arrives through `done`, with -1 as its number', async () => {
  const program = programs.spawn({ argv: [join(temp, 'nothing.exe')], cwd: temp, stdio: kept, graceMs: 100 })
  same(program.pid, -1)
  program.terminate()
  same((await thrownBy(() => program.done)).code, 'ENOENT')
})
await check('the environment has no keys and passwords, and an entry replaces one that differs only in upper and lower case', () => {
  Object.assign(process.env, { CHECK_API_KEY: 'x', check_password: 'x', MIDNIGHT_AVATARS_X: 'x', CHECK_PLAIN: 'y' })
  const env = childEnv({ path: 'mine', CHECK_API_KEY: 'wanted', CHECK_PLAIN: undefined })
  same([env.path, env.CHECK_API_KEY, env.CHECK_PLAIN, env.check_password, env.MIDNIGHT_AVATARS_X], ['mine', 'wanted', undefined, undefined, undefined])
  same(Object.keys(env).filter(name => name.toUpperCase() === 'PATH'), ['path'])
})
await check('only the end of a long output is kept, and it can be read from a place on', () => {
  const tail = new OutputTail(10)
  for (const part of ['abcdef', 'ghijkl', 'mn']) tail.push(Buffer.from(part))
  same([tail.readFrom(0).text, tail.readFrom(11).text, tail.readFrom(99).text], ['efghijklmn', 'lmn', ''])
})
await check('output that a program of its own still holds open does not keep it from being done', async () => {
  const started = Date.now()
  // The child has the output of its parent, which ends at once; Node would end the child with it unless it is detached.
  const program = run('require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 6000)"], { stdio: ["ignore", 1, 2], detached: true, windowsHide: true }).unref()', { graceMs: 300 })
  same((await program.done).exitCode, 0)
  assert(Date.now() - started < 4000, `${Date.now() - started} ms`)
})

console.log('== 2. finding what belongs to a program ==')
/** A line of the list: a process, who started it, when, epoch ms, its name, and whether it has a window. */
const line = (pid, parent, started, name = 'some.exe', window = 0) => `${pid}|${parent}|${116_444_736_000_000_000n + BigInt(started) * 10_000n}|1|${window}|${name}|`
const table = parseList([line(10, 1, 1000), line(20, 10, 2000), line(30, 20, 3000), 'some words', line(40, 10, 500), line(50, 99, 4000), line(60, 50, 4100), line(70, 77, 900_000), line(80, 70, 900_100)].join('\r\n'))
/** What is left of a program with this number that was asked for at one time and there at the other. */
const found = (pid, asked, known = asked + 100) => leftOf(new Map([[pid, { asked, known }]]), table).map(entry => entry.pid)
await check('a program is found with what it has started, and what that has started', () => { same(found(10, 1000), [10, 20, 30]) })
await check('one that has ended leaves what it has started', () => { same(found(99, 3900), [50, 60]) })
await check('what is older than the program belongs to an earlier one with the same number', () => { same(found(99, 5000), []) })
await check('a number that went to another program meanwhile is left alone, with all that one has started', () => { same([found(10, 900_000), found(70, 1000), found(70, 899_000, 899_500), found(70, 899_900, 900_010)], [[], [], [], [70, 80]]) })

/** What is left of the program 1, which was started at 100, when these run. Each is started 100 later than the one before. */
const leftWith = (...processes) => leftOf(new Map([[1, { asked: 100, known: 100 }]]), parseList(processes.map(([pid, parent, name, window], at) => line(pid, parent, 100 * (at + 1), name, window)).join('\n'))).map(({ pid }) => pid)
await check('what has a window stays, with all that came from it and what has a window there; what is beside it does not', () => {
  same(leftWith([1, 0], [2, 1], [3, 2, 'cmd.exe'], [4, 3, 'browser.exe', 1], [5, 4], [6, 5, 'cmd.exe'], [7, 5, 'other.exe', 1], [8, 2], [9, 1]), [1, 2, 3, 8, 9])
})
await check('the program itself is ended also when it has a window, or has opened one itself', () => {
  same([leftWith([1, 0, 'node.exe', 1], [2, 1]), leftWith([1, 0, 'node.exe'], [2, 1, 'game.exe', 1], [3, 1])], [[1, 2], [1, 3]])
})
await check('what has opened a window itself stays with it, up to the next shell', () => {
  same(leftWith([1, 0], [2, 1, 'node.exe'], [3, 2, 'CMD.EXE'], [4, 3, 'node.exe'], [5, 4, 'electron.exe'], [6, 5, 'electron.exe', 1], [7, 4]), [1, 2, 3, 7])
})
await check('the host of a console ends by itself, and one of which nobody knows whether it has a window stays', () => {
  same(leftWith([1, 0], [2, 1, 'conhost.exe'], [3, 1, 'OpenConsole.exe'], [4, 1, 'cmd.exe', ''], [5, 4], [6, 1]), [1, 6])
})

const standIn = buildStandIn(join(temp, 'stand-in.exe'))
const test = standIn === undefined ? skip : check
/** A folder for the process ids of one check. */
const folder = (name) => { mkdirSync(join(temp, name)); return join(temp, name) }

console.log('== 3. ending a program ends what it has started ==')
await test('Windows names each process with who started it and when, and whether it has a window, also one that is not in the task bar', async () => {
  const file = join(folder('list'), 'pids')
  const asked = Date.now()
  const program = spawn(standIn, ['mixed', file], { stdio: 'ignore', windowsHide: true })
  const known = Date.now()
  const { shown, hidden } = await mixedIn(file)
  for (const list of [await listProcesses(), listProcessesNow(15_000)]) {
    const of = pid => list.find(entry => entry.pid === pid)
    same([...hidden, ...shown].map(pid => of(pid).hasWindow), [false, false, false, false, true, false])
    same([of(program.pid).parent, of(hidden[1]).name, of(shown[0]).parent, of(shown[1]).parent], [process.pid, 'cmd.exe', hidden[1], shown[0]])
    assert(of(program.pid).started >= asked - 50 && of(program.pid).started <= known + 50, 'its time')
  }
  same(await listProcesses(1), [], 'a list that does not come in time')
  stopAll(`${file}.shown`, `${file}.hidden`, file)
  await allGone([...shown, ...hidden], 3000)
})
await test('behind pipes', async () => {
  const file = join(folder('piped'), 'pids')
  const program = programs.spawn({ argv: [standIn, 'tree', '4', file], cwd: temp, stdio: kept, graceMs: 500 })
  const pids = await pidsIn(file, 4)
  assert(pids.every(isRunning))
  program.terminate()
  await program.done
  await allGone(pids, 3000)
  program.terminate()
})
await test('by a signal, and one that has fired already starts nothing', async () => {
  const file = join(folder('signal'), 'pids')
  const abort = new AbortController()
  const spec = { argv: [standIn, 'tree', '2', file], cwd: temp, stdio: kept, graceMs: 500, signal: abort.signal }
  const program = programs.spawn(spec)
  const pids = await pidsIn(file, 2)
  abort.abort()
  await program.done
  await allGone(pids, 3000)
  same((await thrownBy(() => programs.spawn(spec))).name, 'AbortError')
})
await test('in a terminal, also what has no window and is not attached to it', async () => {
  const file = join(folder('terminal'), 'pids')
  const pty = treeEndingTerminals(programs).spawn(standIn, ['tree', '4', file], { name: 'xterm-256color', rows: 30, cols: 100, cwd: temp, env: { ...process.env } })
  const over = new Promise((resolve) => { pty.onExit(resolve) })
  const pids = await pidsIn(file, 4)
  pty.kill()
  await over
  await allGone(pids, 3000)
})

await test('a window that has been opened stays, with what came from it: behind pipes', async () => {
  const file = join(folder('mixed-piped'), 'pids')
  const program = programs.spawn({ argv: [standIn, 'mixed', file], cwd: temp, stdio: kept, graceMs: 500 })
  const all = await mixedIn(file)
  program.terminate()
  await program.done
  await onlyShown(file, all, 3000)
})
await test('and in a terminal', async () => {
  const file = join(folder('mixed-terminal'), 'pids')
  const pty = treeEndingTerminals(programs).spawn(standIn, ['mixed', file], { name: 'xterm-256color', rows: 30, cols: 100, cwd: temp, env: { ...process.env } })
  const over = new Promise((resolve) => { pty.onExit(resolve) })
  const all = await mixedIn(file)
  pty.kill()
  await over
  await onlyShown(file, all, 3000)
})
await test('a Node program that has opened one itself stays with it, because Windows would close the window together with that', async () => {
  const file = join(folder('carried'), 'pids')
  const script = join(temp, 'carried', 'opens.mjs')
  writeFileSync(script, `import { spawn } from 'node:child_process'\nspawn(${JSON.stringify(standIn)}, ['window', ${JSON.stringify(file)}], { stdio: 'ignore' }).on('exit', () => { process.exit() })\n`)
  const program = programs.spawn({ argv: [join(process.env.SystemRoot, 'System32', 'cmd.exe'), '/d', '/c', process.execPath, script], cwd: temp, stdio: kept, graceMs: 500 })
  const shown = await pidsIn(file, 2)
  const opener = (await listProcesses()).find(({ pid }) => pid === shown[0]).parent
  program.terminate()
  await program.done
  await sleep(1500)
  same([program.pid, opener, ...shown].map(isRunning), [false, true, true, true])
  stopAll(file)
  await allGone([opener, ...shown], 3000)
})

console.log('== 4. ending the app ==')
/** Start an app that is ended in some way, and give the numbers of all its programs, and of the one that has detached itself. */
const doomed = async (ending) => {
  const dir = folder(`doomed-${ending}`)
  const app = spawn(process.execPath, [join(import.meta.dirname, 'fixtures', 'doomed-host.mjs'), ending, standIn, dir], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let said = ''
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (chunk) => { said += chunk })
  const over = new Promise((resolve) => { app.on('exit', resolve) })
  await Promise.race([over, new Promise((resolve) => { app.stdout.on('data', () => { if (said.includes('ready')) resolve() }) })])
  assert(said.includes('ready'), said)
  const read = name => readFileSync(join(dir, name), 'utf8').split(/\s+/).filter(Boolean).map(Number)
  const mixed = Object.fromEntries(['mixed-piped', 'mixed-terminal'].map(name => [join(dir, name), { shown: read(`${name}.shown`), hidden: read(`${name}.hidden`) }]))
  return { app, over, pids: [...read('piped'), ...read('terminal')], loners: read('loner'), mixed }
}
await test('in good order: every program is gone when close() is done, and none is started any more', async () => {
  const file = join(folder('close'), 'pids')
  for (const words of [['tree', '3', file], ['mixed', file]]) programs.spawn({ argv: [standIn, ...words], cwd: temp, stdio: kept, graceMs: 500 })
  const pids = await pidsIn(file, 3)
  const all = await mixedIn(file)
  const started = Date.now()
  await programs.close()
  console.log(`        ${Date.now() - started} ms`)
  await allGone(pids, 100)
  await onlyShown(file, all)
  same((await thrownBy(() => run(''))).message, 'the app is ending')
})
for (const [ending, code] of [['throws', 1], ['exits', 5]]) {
  await test(`by itself, when it ${ending}: nothing is left but the windows`, async () => {
    const { over, pids, loners, mixed } = await doomed(ending)
    same(await over, code)
    console.log(`        gone ${await allGone(pids, 3000)} ms after the app`)
    for (const [file, all] of Object.entries(mixed)) await onlyShown(file, all, 1000)
    for (const pid of loners) process.kill(pid)
  })
}
await test('killed, when it can do nothing any more: the guard ends them all, but no window, and not what has detached itself', async () => {
  const { app, over, pids, loners, mixed } = await doomed('waits')
  assert(pids.length === 6 && [...pids, ...loners].every(isRunning), `${pids.length} programs`)
  app.kill()
  await over
  console.log(`        gone ${await allGone(pids, 15_000)} ms after the app`)
  await sleep(1500)
  for (const [file, all] of Object.entries(mixed)) await onlyShown(file, all)
  assert(loners.every(isRunning), 'it ended something that Windows does not name as its own')
  for (const pid of loners) process.kill(pid)
})
await test('a program that has got the number of one of the app’s, a moment after that has ended, is left alone by the guard', async () => {
  /** Tell a guard of a program, and leave without a farewell. */
  const guardOf = async (line) => {
    const guard = spawn(process.execPath, [join(import.meta.dirname, '..', '..', 'server', 'app', 'guard-process.ts')], { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true })
    guard.stdin.end(`${line}\n`)
    await new Promise((resolve) => { guard.on('exit', resolve) })
  }
  const file = join(folder('reused'), 'pids')
  const asked = Date.now()
  const later = spawn(standIn, ['tree', '2', file], { stdio: 'ignore', windowsHide: true })
  const known = Date.now()
  const pids = await pidsIn(file, 2)
  await guardOf(`+${later.pid} ${asked - 1500} ${asked - 1000}`)
  assert(pids.every(isRunning), 'it was ended')
  await guardOf(`+${later.pid} ${asked} ${known}`)
  await allGone(pids, 1000)
})
same(told, [], 'warnings')
await finish()
