// The app as the user starts it, `node server/app/main.ts`, and every way in which it can end. A stand-in for Whisper is the program it
// has started, which starts others itself; none of them may stay.
//   node tests/app/verify-ends.mjs
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as pty from 'node-pty'
import { allGone, answers, assert, buildStandIn, check, finish, isRunning, pidsIn, same, skip, temp, until } from './fixtures/checks.mjs'
import { homeFor, keyAt } from './fixtures/home.mjs'
import { headersOf } from './fixtures/requests.mjs'

const main = join(import.meta.dirname, '..', '..', 'server', 'app', 'main.ts')
const home = homeFor(join(temp, 'home'))
const data = join(home, '.midnight-avatars')
const env = { ...process.env, USERPROFILE: home }
const standIn = buildStandIn(join(temp, 'stand-in.exe'))
/** How to end each app that still runs, so that one a failed check has left does not get into the way of the next. */
const started = new Set()
const checkEnd = (name, body) => check(name, async () => {
  try {
    await body()
  } finally {
    for (const end of started) end()
    started.clear()
  }
})
const test = standIn === undefined ? skip : checkEnd
const model = join(data, 'models', 'whisper', 'small.bin')
if (standIn !== undefined) {
  mkdirSync(join(data, 'tools', 'whisper'), { recursive: true })
  copyFileSync(standIn, join(data, 'tools', 'whisper', 'whisper-server.exe'))
  mkdirSync(join(data, 'models', 'whisper'), { recursive: true })
  writeFileSync(model, 'x')
}
/** What a program has said, without what moves the cursor. */
const plain = text => text.replace(/\u001b\[[0-9;?]*[a-zA-Z]|\u001b\][^\u0007]*\u0007/g, '')
/** Its port, and the processes of its Whisper, once it runs. */
const running = async (said) => {
  const port = Number(await until(() => /runs at http:\/\/127\.0\.0\.1:(\d+)\//.exec(plain(said()))?.[1], 'an address', 60_000).catch((error) => { throw new Error(`${error.message}: ${said()}`) }))
  return { port, pids: await pidsIn(`${model}.pids`, 3) }
}
let port = 4940
const args = () => { port += 1; return [main, '--no-open', '--port', String(port)] }

/** Start it without a window. */
const start = async (more = []) => {
  rmSync(`${model}.pids`, { force: true })
  const app = spawn(process.execPath, [...args(), ...more], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const end = () => { app.kill() }
  started.add(end)
  let text = ''
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (chunk) => { text += chunk })
  const over = new Promise((resolve) => {
    app.on('exit', (code) => {
      started.delete(end)
      resolve(code)
    })
  })
  return { app, over, said: () => text }
}
/** Start it in a window, which the user can close, and in which they can press keys. */
const startInWindow = () => {
  rmSync(`${model}.pids`, { force: true })
  const app = pty.spawn(process.execPath, args(), { env, cols: 120, rows: 30, name: 'xterm-256color' })
  const end = () => { process.kill(app.pid) }
  let text = ''
  app.onData((chunk) => {
    // Its number is known only once the window is there.
    started.add(end)
    text += chunk
  })
  const over = new Promise((resolve) => {
    app.onExit(({ exitCode }) => {
      started.delete(end)
      resolve(exitCode)
    })
  })
  return { app, over, said: () => text }
}
/** Nothing listens any more and no process is left. */
const isOver = async (at, pids, ms) => {
  console.log(`        all ${pids.length} gone after ${await allGone(pids, ms)} ms`)
  assert(!await answers('127.0.0.1', at), 'somebody listens still')
}

await check('it says how it is used, and refuses a port that is none', async () => {
  const help = await start(['--help'])
  same([await help.over, help.said().includes('node server/app/main.ts --no-open')], [0, true])
  const wrong = await start(['--port', 'x'])
  same([await wrong.over, wrong.said().trim()], [1, 'A port is a number from 1 to 65535.'])
})
await checkEnd('settings it cannot read are told in one sentence, and nothing runs', async () => {
  const file = join(data, 'settings.json')
  const before = readFileSync(file)
  writeFileSync(file, '{ "port": "x" }')
  const broken = await start()
  same(await broken.over, 1)
  writeFileSync(file, before)
  assert(broken.said().includes(file) && !/^\s+at /m.test(broken.said()), broken.said())
})
await test('Ctrl+C in its window: it ends in good order, and so does all it has started', async () => {
  const { app, over, said } = startInWindow()
  const { port: at, pids } = await running(said)
  same(plain(said()).match(/http:\/\/\S+/g).length, 2, 'the address, and once more with the ticket')
  // The app asks its Whisper for this, and a program that has just used `fetch` a few times must not fail as it ends.
  const headers = await headersOf(at)
  const hears = async () => (await (await fetch(`http://127.0.0.1:${at}/voice/status`, { headers })).json()).stt
  await until(hears, 'hearing')
  assert(await hears())
  app.write('\u0003')
  same(await over, 0)
  await isOver(at, pids, 1000)
})
await test('a second start says where it runs, and ends without touching it', async () => {
  const first = await start()
  const { port: at, pids } = await running(first.said)
  const second = await start()
  // The second one has cleared the list of the processes, and must not have written any.
  same(await second.over, 0)
  const [line, more, ...others] = second.said().trim().split('\n')
  same([line, others], [`Midnight Avatars runs already, at http://127.0.0.1:${at}/`, []])
  // The second one lets a browser into the first one, with an address that has not got the key itself in it.
  const address = /^This address opens it in your browser, once: (http:\S+)$/.exec(more)[1]
  assert(address.startsWith(`http://127.0.0.1:${at}/?open=`) && !address.includes(keyAt(at)), address)
  same([(await fetch(address, { redirect: 'manual' })).status, (await fetch(address, { redirect: 'manual' })).status], [303, 401])
  assert(first.app.exitCode === null && pids.every(isRunning))
  first.app.kill()
  await first.over
  await isOver(at, pids, 15_000)
})
await test('its window is closed: all has gone within the time that Windows gives it', async () => {
  const { app, over, said } = startInWindow()
  const { port: at, pids } = await running(said)
  const closed = Date.now()
  // What closes the window, and no more; node-pty's own `kill` would end the programs in it as well.
  app._agent._ptyNative.kill(app._agent._pty, false)
  await Promise.race([over, until(() => !isRunning(app.pid), 'the end of the app')])
  // With its window closed like this, node-pty does not say that it has ended.
  started.clear()
  console.log(`        the app ended after ${Date.now() - closed} ms`)
  await isOver(at, pids, 1000)
})
await test('it is killed, and can do nothing any more: its guard ends what it had started', async () => {
  const { app, over, said } = await start()
  const { port: at, pids } = await running(said)
  app.kill()
  await over
  await isOver(at, pids, 15_000)
})
await test('after that it starts as ever', async () => {
  const { app, over, said } = await start()
  const { port: at, pids } = await running(said)
  app.kill()
  await over
  await isOver(at, pids, 15_000)
})
await finish()
