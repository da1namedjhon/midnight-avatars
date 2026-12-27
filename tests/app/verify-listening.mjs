// Who listens, from outside the running app: Whisper runs only while it is the one that was chosen, and what was chosen last holds. A program
// stands in for Whisper. Nothing is fetched: what the app asks for elsewhere is refused here.
//   node tests/app/verify-listening.mjs
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { allGone, assert, buildStandIn, check, finish, pidsIn, same, skip, temp, until } from './fixtures/checks.mjs'
import { useHome } from './fixtures/home.mjs'
import { isRunning } from './fixtures/processes.mjs'
import { send } from './fixtures/requests.mjs'

const home = await useHome(join(temp, 'home'))
const { startApp } = await import('../../server/app/app.ts')
const { USUAL_PLACES } = await import('../../server/setup/wiring.ts')
const { whisper } = USUAL_PLACES
const file = join(home, '.midnight-avatars', 'settings.json')
const model = join(whisper.modelsDir, 'ggml-small.en.bin')

const refused = []
const { fetch } = globalThis
globalThis.fetch = (address, options) => {
  if (new URL(address).hostname === '127.0.0.1') return fetch(address, options)
  refused.push(String(address))
  return Promise.reject(new TypeError('fetch failed'))
}

const start = () => startApp({ port: 4960, say: () => {}, logger: { info: () => {}, warn: () => {} } })
let app = await start()
const ask = async (path, body) => {
  const port = Number(new URL(app.url).port)
  const { status, text } = await send(port, path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  return { status, ...JSON.parse(text) }
}
const choose = listening => ask('/app/settings', { listening })
const now = async () => {
  const { listening, whisper: state, whisperOn } = await ask('/app/status')
  return [listening, state, whisperOn]
}
const isIt = (listening, state) => until(async () => (await now()).slice(0, 2).join() === `${listening},${state}`, `${listening}, ${state}`)

await check('without Whisper all three can be chosen, and none of it is a fault', async () => {
  same([await now(), (await ask('/voice/status')).stt], [['whisper', 'missing', 'processor'], false])
  for (const listening of ['none', 'browser', 'whisper']) {
    same([(await choose(listening)).listening, (await now())[1]], [listening, 'missing'])
  }
  same([(await choose('nobody')).status, (await now())[0]], [400, 'whisper'])
})

const standIn = buildStandIn(join(temp, 'stand-in.exe'))
const test = standIn === undefined ? skip : check
/** Put Whisper where the setup puts it. */
const put = () => {
  for (const dir of [dirname(whisper.program), whisper.modelsDir]) mkdirSync(dir, { recursive: true })
  copyFileSync(standIn, whisper.program)
  writeFileSync(model, 'x')
}
/** Take it away again, once it has ended. What else would lie in its folder would count as the user's. */
const takeAway = () => until(() => {
  try {
    for (const path of [dirname(whisper.program), model]) rmSync(path, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}, 'its files to be free')

await test('what is asked for in the setup listens once it is there, unless something else was chosen since', async () => {
  // Any other setting has the app look again, as the end of a download does.
  const look = () => ask('/app/settings', { approveByVoice: true })
  for (const before of ['none', 'browser', 'whisper']) {
    await choose(before)
    same((await ask('/setup/install', { parts: ['listening'] })).status, 200, before)
    same((await now()).slice(0, 2), [before, 'missing'], 'the choice until then')
    put()
    await look()
    await isIt('whisper', 'running')
    await ask('/setup/stop', {})
    await choose('none')
    await takeAway()
  }
  assert(refused.length > 0)
  for (const since of ['none', 'browser']) {
    await choose('whisper')
    await ask('/setup/install', { parts: ['listening'] })
    await choose(since)
    put()
    await look()
    same((await now()).slice(0, 2), [since, 'off'])
    await ask('/setup/stop', {})
    await takeAway()
  }
})

const pidsFile = `${model}.pids`
const pids = () => existsSync(pidsFile) ? readFileSync(pidsFile, 'utf8').split(/\s+/).filter(Boolean).map(Number) : []
const running = () => pids().filter(isRunning)
await test('switched off it is ended at once, with all that it has started, and the talk is told that nobody reads what it hears', async () => {
  writeFileSync(pidsFile, '')
  put()
  await choose('whisper')
  await isIt('whisper', 'running')
  same([(await now())[2], (await ask('/voice/status')).stt], ['processor', true])
  const all = await pidsIn(pidsFile, 3)
  await choose('none')
  same([await now(), (await ask('/voice/status')).stt], [['none', 'off', 'processor'], false])
  await allGone(all, 3000)
  const { status, text } = await send(Number(new URL(app.url).port), '/voice/stt', { method: 'POST', body: Buffer.alloc(100), headers: { 'content-type': 'audio/wav' } })
  assert(status >= 400, text)
})

await test('that is kept: the next start of the app starts no Whisper, and it can be switched on there', async () => {
  same(JSON.parse(readFileSync(file, 'utf8')).listening, 'none')
  await app.stop()
  writeFileSync(pidsFile, '')
  app = await start()
  await sleep(1000)
  same([await now(), pids()], [['none', 'off', 'processor'], []])
  await choose('whisper')
  await isIt('whisper', 'running')
})

await test('switched to and fro quickly, by two pages, it ends in what was chosen last, with one Whisper or none', async () => {
  for (const last of ['none', 'whisper', 'none']) {
    const other = last === 'none' ? 'whisper' : 'none'
    await Promise.all([other, last, other, last, other].map(choose))
    for (const listening of [last, other, last, other, last]) await choose(listening)
    await isIt(last, last === 'none' ? 'off' : 'running')
    // Those that were ended need their moment.
    await until(() => running().length === (last === 'none' ? 0 : 3), `${last}: the programs that belong to it`, 5000)
    await sleep(500)
    same([running().length, (await ask('/voice/status')).stt], last === 'none' ? [0, false] : [3, true])
  }
})

await test('for the browser it is ended as well', async () => {
  await choose('whisper')
  await isIt('whisper', 'running')
  await choose('browser')
  await until(() => running().length === 0, 'its end', 3000)
  same((await now()).slice(0, 2), ['browser', 'off'])
})

await app.stop()
globalThis.fetch = fetch
await finish()
