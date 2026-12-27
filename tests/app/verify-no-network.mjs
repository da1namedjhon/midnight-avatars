// Nothing is fetched before somebody asks for it. The app is started as a user starts it, twice at once: with nothing there, and with what an earlier
// fetching has left, a file that has come by half, one that has come wrong, and a lock. Its page and its setup are opened, a talk is tried, and then it is left alone for half a
// minute. Two watch: one inside of every Node program of the app, which also lets nothing out, and Windows' own list of connections.
//   node tests/app/verify-no-network.mjs
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { listProcesses } from '../../server/host/windows-processes.ts'
import { ModelFetcher } from '../../server/voice/model-fetch.ts'
import { talkModels } from '../../server/voice/models.ts'
import { allGone, assert, check, finish, same, temp, until } from './fixtures/checks.mjs'
import { homeFor } from './fixtures/home.mjs'
import { send } from './fixtures/requests.mjs'

const WATCH_MS = 30_000
const root = join(import.meta.dirname, '..', '..')
const run = promisify(execFile)

/** The environment for a watched program. Without a proxy, behind which every address would look like one on this PC. */
const watched = (file, home) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/proxy/i.test(name))),
  USERPROFILE: home, NET_WATCH_FILE: file, NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, 'fixtures', 'net-watch.mjs'))}`,
})
const linesOf = (file, word) => (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter(line => line.startsWith(`${word} `)).map(line => line.slice(word.length + 1))

console.log('== 1. the watch ==')
let isWatchGood = false
await check('it sees every way out of a Node program and lets nothing through, and an address of this PC is none', async () => {
  const here = createServer((_req, res) => { res.end('x') })
  await new Promise((resolve) => { here.listen(0, '127.0.0.1', resolve) })
  const file = join(temp, 'control.txt')
  const address = `127.0.0.1:${here.address().port}`
  await run(process.execPath, [join(import.meta.dirname, 'fixtures', 'net-control.mjs'), `http://${address}/`], { env: watched(file, temp), windowsHide: true })
  here.close()
  const out = linesOf(file, 'OUT').map(line => line.replace(/^\d+ /, '')).sort()
  same(out, ['192.0.2.1:443', 'fetch.example:443', 'http.example:80', 'https.example:443', 'lookup.example by dns.lookup', 'resolve.example by dns.resolve4', 'socket.example:443', 'somebody by UDP, send', 'tls.example:443'])
  same(linesOf(file, 'here'), [address])
  isWatchGood = true
})
if (!isWatchGood) {
  // Without it the app could really fetch something here.
  await finish()
  process.exit(1)
}

/** Everything in a folder, with its size and time. */
const filesIn = dir => existsSync(dir)
  ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => join(one.parentPath, one.name)).sort().map(path => [path.slice(dir.length + 1), statSync(path).size, statSync(path).mtimeMs])
  : []
/** The app as it is started by a user, in a home folder of its own. */
const start = async (name, port, prepare = () => {}) => {
  const home = homeFor(join(temp, name))
  const data = join(home, '.midnight-avatars')
  const work = join(temp, `${name} work`)
  mkdirSync(work)
  const downloads = join(data, 'downloads')
  prepare(downloads, talkModels({ kokoroModelDir: join(data, 'models', 'kokoro'), kokoroDtype: 'fp32', turnModelPath: '', vadModelPath: join(data, 'models', 'vad.onnx') })[0].files)
  const before = filesIn(downloads)
  const file = join(temp, `${name}.txt`)
  const child = spawn(process.execPath, [join(root, 'server', 'app', 'main.ts'), '--no-open', '--port', String(port)], { env: watched(file, home), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const over = new Promise((resolve) => { child.on('exit', resolve) })
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { said += chunk })
  const url = await until(() => /runs at (http:\S+)/.exec(said)?.[1], `the start of ${name}`, 90_000)
  const ask = async (path, body) => {
    const { status, text } = await send(Number(new URL(url).port), path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
    return { status, text, body: text.startsWith('{') ? JSON.parse(text) : undefined }
  }
  return { name, data, downloads, before, file, child, over, ask, work }
}
/** Leave what an earlier fetching would have left of a file. */
const leave = (downloads, file, bytes) => {
  mkdirSync(downloads, { recursive: true })
  writeFileSync(new ModelFetcher({ models: [], downloadsDir: downloads }).partPath(file), Buffer.alloc(bytes, 7))
}

console.log('== 2. the app, left alone ==')
// The first one makes the page if need be, and the other finds it.
const apps = [await start('nothing', 4960)]
apps.push(await start('left over', 4980, (downloads, files) => {
  const [small, large] = [files[0], files.at(-1)]
  leave(downloads, large, 1_000_000)
  // As large as it has to be, but not the file.
  leave(downloads, small, small.bytes)
  writeFileSync(join(downloads, 'at-work.lock'), 'left over')
}))
const started = Date.now()
await check('the page and the setup are opened and a talk is tried, all without a model', async () => {
  for (const { name, ask, work } of apps) {
    const page = await ask('/')
    const assets = [...page.text.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1])
    assert(assets.length > 0 && assets.every(path => path.startsWith('/')), assets.join())
    for (const path of assets) same((await ask(path)).status, 200, path)
    const { parts } = (await ask('/setup/state')).body
    same([parts[0].state, parts[0].got > 0], ['missing', name !== 'nothing'], name)
    same((await ask('/app/settings', { workFolder: work })).status, 200)
    same((await ask('/voice/status')).body.missing, ['kokoro', 'turn', 'vad'])
    same([(await ask('/voice/tts', { text: 'hello' })).status, (await ask('/voice/stt', {})).status, (await ask('/voice/turn', {})).status, (await ask('/voice-agent/start', {})).status], [503, 502, 503, 503])
    for (const path of ['/voice/models', '/voice/models/fetch', '/voice/models/stop']) same((await ask(path, {})).status, 404, path)
  }
})
/** Connections of the apps, and of all that they have started, to somewhere else, as Windows lists them. */
const seen = { rounds: 0, programs: new Set(), out: [] }
while (Date.now() - started < WATCH_MS) {
  const all = await listProcesses()
  const { stdout } = await run('netstat.exe', ['-ano'], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  const tree = new Map(apps.map(({ child }) => [child.pid, 'the app']))
  for (let size = 0; size !== tree.size;) {
    size = tree.size
    for (const { pid, parent, name } of all) if (tree.has(parent) && !tree.has(pid)) tree.set(pid, name)
  }
  for (const name of tree.values()) seen.programs.add(name)
  for (const [, address, pid] of stdout.matchAll(/^\s*TCP\s+\S+\s+(\S+)\s+\S+\s+(\d+)\s*$/gm)) {
    if (tree.has(Number(pid)) && !/^(?:127\.|\[::1\]|0\.0\.0\.0:|\[::\]:)/.test(address)) seen.out.push(`${tree.get(Number(pid))} ${address}`)
  }
  seen.rounds += 1
  // As the page does while something is under way.
  for (const { ask } of apps) await ask('/setup/state')
}
await check('for half a minute no program of the app has gone anywhere but to this PC', () => {
  for (const { name, file, child } of apps) {
    const programs = linesOf(file, 'watching')
    assert(programs.some(line => line === `${child.pid} main.ts`), `${name} is not watched: ${programs.join()}`)
    same(linesOf(file, 'OUT'), [], name)
    console.log(`        ${name}: ${programs.length} Node programs watched (${[...new Set(programs.map(line => line.split(' ')[1]))].join(', ')}), here: ${[...new Set(linesOf(file, 'here'))].join(', ') || 'none'}`)
  }
  same(seen.out, [], 'what Windows lists')
  assert(seen.rounds >= 5 && seen.programs.size > 1, JSON.stringify([seen.rounds, [...seen.programs]]))
  console.log(`        Windows was asked ${seen.rounds} times, about ${[...seen.programs].join(', ')}`)
})
await check('nothing has come: what was there by half or wrong is as it was, and still waits for the user', async () => {
  for (const { name, data, downloads, before, ask } of apps) {
    same(filesIn(downloads), before, name)
    const record = join(data, 'fetched.json')
    same([existsSync(join(data, 'models')), existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')).files : []], [false, []], name)
    same((await ask('/setup/state')).body.parts[0].state, 'missing', name)
  }
})
await check('the same app does go out as soon as the user asks for a part, and stops when it is told to', async () => {
  const [{ ask, file, data }] = apps
  same((await ask('/setup/install', { parts: ['talk'] })).status, 200)
  await until(() => linesOf(file, 'OUT').length > 0, 'the first connection')
  same((await ask('/setup/stop', {})).status, 200)
  const before = linesOf(file, 'OUT')
  same([...new Set(before.map(line => line.replace(/^\d+ /, '')))], ['huggingface.co:443'])
  await sleep(3000)
  same([linesOf(file, 'OUT').length, existsSync(join(data, 'models'))], [before.length, false], 'after the stop')
})
for (const { child, over } of apps) { child.kill(); await over }
await allGone(apps.map(({ child }) => child.pid), 5000)
await finish()
