// The setup from outside: its addresses in the running app, which starts here with an empty home folder, and its commands. Neither the real
// installer of Claude Code nor a real download is ever asked for.
//   node tests/app/verify-setup-app.mjs
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { allGone, assert, buildStandIn, check, finish, pidsIn, same, skip, temp, until } from './fixtures/checks.mjs'
import { homeFor, useHome } from './fixtures/home.mjs'
import { send } from './fixtures/requests.mjs'

const root = join(import.meta.dirname, '..', '..')
const home = await useHome(join(temp, 'home'))
const { startApp } = await import('../../server/app/app.ts')
const { readCommand, runCommand } = await import('../../server/setup/commands.ts')
const { placesFrom, USUAL_PLACES } = await import('../../server/setup/wiring.ts')
const { talkModels } = await import('../../server/voice/models.ts')
const { serve, setupIn } = await import('./fixtures/bench.mjs')
const data = join(home, '.midnight-avatars')

/** Run the command line in a home folder. */
const run = (args, { userprofile = home, cli = join(root, 'server', 'setup', 'cli.ts') } = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, cwd: temp, env: { ...process.env, USERPROFILE: userprofile } })
  const said = { out: '', err: '' }
  child.stdout.on('data', (chunk) => { said.out += chunk })
  child.stderr.on('data', (chunk) => { said.err += chunk })
  child.on('close', (code) => { resolve({ code, ...said }) })
})

console.log('== 1. the app with nothing there ==')
const logs = []
const app = await startApp({ port: 4940, say: () => {}, logger: { info: (line) => { logs.push(line) }, warn: (line) => { logs.push(line) } } })
const port = Number(new URL(app.url).port)
const ask = async (path, body) => {
  const { status, text } = await send(port, path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  return { status, ...JSON.parse(text) }
}
const partOf = async id => (await ask('/setup/state')).parts.find(part => part.id === id)
await check('it gives the page and the setup, and nothing is fetched or written by itself', async () => {
  const { status, text } = await send(port, '/')
  assert(status === 200 && text.includes('<title>Midnight Avatars</title>'))
  const state = await ask('/setup/state')
  same([state.status, state.isDone, state.app.dataFolder, state.app.folder], [200, false, data, root])
  same(state.parts.map(part => [part.id, part.state]).slice(0, 2), [['talk', 'missing'], ['listening', 'missing']])
  same([state.checks.length, state.claude.program, state.claude.says.endsWith('.')], [5, 'missing', true])
  same([logs.filter(line => /could not be started|fetched/.test(line)), existsSync(join(data, 'models')), existsSync(join(data, 'downloads'))], [[], false, false])
})
await check('the voice is refused with a sentence that points to the setup, and is not loaded', async () => {
  const { status, text } = await send(port, '/voice/tts', { method: 'POST', body: '{"text":"hello"}' })
  assert(status === 503 && /not on this PC yet.*setup/.test(text), text)
})
await check('another page of the browser cannot use it, and what it changes takes a POST', async () => {
  const post = { method: 'POST', body: '{"isDone":true}', headers: { 'content-type': 'application/json' } }
  for (const path of ['install', 'stop', 'remove', 'done', 'prepare-windows', 'claude/look', 'claude/use', 'claude/window', 'claude/install', 'claude/try']) {
    same([(await send(port, `/setup/${path}`, { ...post, headers: { ...post.headers, origin: 'https://elsewhere.example' } })).status, (await send(port, `/setup/${path}`)).status], [403, 405], path)
  }
  same([(await send(port, '/setup/state', { headers: { 'sec-fetch-site': 'cross-site' } })).status, (await send(port, '/setup/state', post)).status], [403, 405])
  same((await ask('/setup/state')).isDone, false)
})
await check('what makes no sense is a 400, what does not go here a 409, both with a sentence', async () => {
  for (const [path, body, status] of [
    ['install', {}, 400], ['install', { parts: [] }, 400], ['install', { parts: ['talk', 'other'] }, 400], ['install', { parts: 'talk' }, 400],
    ['install', { avatars: 'vesper' }, 400], ['install', { avatars: ['nobody'] }, 400], ['install', { avatars: ['../vesper'] }, 400], ['install', { avatars: ['vesper'] }, 409],
    ['remove', {}, 400], ['remove', { part: 'other' }, 400], ['remove', { part: 'talk' }, 400], ['done', {}, 400], ['done', { isDone: 'yes' }, 400],
    // Not the face: on a PC that can have it, this would begin with it.
    ['claude/window', {}, 409], ['claude/try', {}, 409], ['claude/use', {}, 400], ['claude/use', { on: 'mac' }, 400], ['claude/use', { on: 'wsl' }, 409],
  ]) {
    const answer = await ask(`/setup/${path}`, body)
    assert(answer.status === status && /^[A-Z].*\.$/.test(answer.error), `${path} ${JSON.stringify(body)}: ${JSON.stringify(answer)}`)
  }
  assert(!existsSync(join(data, 'models')))
})
await check('the avatars that come with the app are listed with their pictures, and no other file can be had that way', async () => {
  const { avatars } = await ask('/setup/state')
  same([avatars.list[0].name, avatars.list.every(({ line, bytes, diskBytes }) => line !== '' && diskBytes > bytes), avatars.why.endsWith('.')], ['Vesper', true, true])
  for (const [query, status] of [['?avatar=vesper', 200], ['?avatar=nobody', 404], ['?avatar=..%2F..%2Fpackage', 404], ['', 404]]) same((await send(port, `/setup/picture${query}`)).status, status, query)
  same((await send(port, '/setup/picture?avatar=vesper', { headers: { origin: 'https://elsewhere.example' } })).status, 403)
})
await check('that it is done is kept, and can be taken back', async () => {
  same([(await ask('/setup/done', { isDone: true })).isDone, JSON.parse(readFileSync(join(data, 'setup.json'), 'utf8'))], [true, { isDone: true }])
  same((await ask('/setup/done', { isDone: false })).isDone, false)
  same((await ask('/setup/stop', {})).status, 200)
})
await check('what somebody has put there meanwhile is there, and a press then fetches nothing', async () => {
  for (const { path } of talkModels(USUAL_PLACES.talk).flatMap(model => model.files)) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'x')
  }
  same((await partOf('talk')).state, 'there')
  const { parts } = await ask('/setup/install', { parts: ['talk'] })
  same([parts[0].state, existsSync(join(data, 'downloads'))], ['there', false])
})
const { whisper } = USUAL_PLACES
const standIn = buildStandIn(join(temp, 'stand-in.exe'))
await (standIn === undefined ? skip : check)('a Whisper that runs goes on when it is the user\'s, and is ended and removed when the record has it; the app goes on', async () => {
  const model = join(whisper.modelsDir, 'ggml-small.en.bin')
  for (const dir of [dirname(whisper.program), whisper.modelsDir]) mkdirSync(dir, { recursive: true })
  copyFileSync(standIn, whisper.program)
  writeFileSync(model, 'x')
  await ask('/app/settings', { listening: 'whisper' })
  await until(async () => (await ask('/app/status')).whisper === 'running', 'Whisper')
  same((await partOf('listening')).state, 'there')
  const pids = await pidsIn(`${model}.pids`, 3)
  const refused = await ask('/setup/remove', { part: 'listening' })
  same([refused.status, refused.error.includes('counts as yours'), existsSync(whisper.program), existsSync(model), (await ask('/app/status')).whisper], [409, true, true, true, 'running'])
  const files = [whisper.program, model].map(path => ({ path: path.slice(data.length + 1).replaceAll('\\', '/'), bytes: statSync(path).size, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') }))
  writeFileSync(join(data, 'fetched.json'), JSON.stringify({ files }))
  const { status, parts } = await ask('/setup/remove', { part: 'listening' })
  same([status, parts[1].state, existsSync(dirname(whisper.program)), existsSync(model), (await ask('/app/status')).whisper], [200, 'missing', false, false, 'missing'])
  // What the stand-in wrote there, and the voice, are not in the record.
  same([existsSync(`${model}.pids`), (await partOf('talk')).state], [true, 'there'])
  await allGone(pids, 3000)
})

console.log('== 2. the commands ==')
await check('while the app runs the commands say where, and change nothing; looking goes on', async () => {
  for (const words of [['install', 'talk', '--yes'], ['remove', 'listening']]) {
    const { code, err } = await run(words)
    same([code, err.trim()], [1, `Midnight Avatars is running at ${app.url}. Use the setup on its page, or end it first.`])
  }
  const { code, out } = await run(['check'])
  assert(code === 1 && /there\s+Talk \(talk\)/.test(out) && /missing\s+Private listening with the small model \(listening\)/.test(out), out)
})
await app.stop()
await check('as JSON it is what the page gets, and nothing else is printed', async () => {
  const { code, out, err } = await run(['check', '--json'])
  const state = JSON.parse(out)
  // The proposal of how much the PC is to do is there only where this PC can have the face.
  same([code, err, Object.keys(state).filter(key => key !== 'profile').sort()], [1, '', ['app', 'avatars', 'checks', 'claude', 'freeBytes', 'isDone', 'parts']])
})
await check('nobody there to answer: nothing is fetched without --yes; what is there already needs no answer', async () => {
  const asked = await run(['install', 'listening'])
  assert(asked.code === 1 && asked.err.includes('--yes') && asked.out.includes('MIT, https://github.com/ggml-org/whisper.cpp'), JSON.stringify(asked))
  same([readdirSync(join(data, 'downloads')), await run(['install', 'talk'])], [[], { code: 0, out: 'Everything is there already.\n', err: '' }])
})
await check('wrong words: what is wrong, how it is used, and 1; --help is no fault', async () => {
  for (const words of [[], ['other'], ['install'], ['install', 'other'], ['remove'], ['remove', 'talk', 'face'], ['check', 'talk'], ['add'], ['avatars', 'vesper'], ['prepare-windows', 'face'], ['--other']]) {
    const { code, out, err } = await run(words)
    assert(code === 1 && out === '' && err.includes('The parts: talk, listening'), `${words.join(' ')}: ${JSON.stringify({ code, out, err })}`)
  }
  same([(await run(['--help'])).code, (await run(['remove', 'talk'])).code], [0, 1])
})
await check('settings that cannot be read are told with a sentence', async () => {
  const other = homeFor(join(temp, 'other'))
  writeFileSync(join(other, '.midnight-avatars', 'settings.json'), '{')
  const { code, err } = await run(['check'], { userprofile: other })
  assert(code === 1 && err.includes('settings.json') && !err.includes('    at '), err)
})
await check('without any package it still says how things stand, and what to do about that', async () => {
  const bare = join(temp, 'bare')
  mkdirSync(bare)
  cpSync(join(root, 'server'), join(bare, 'server'), { recursive: true })
  copyFileSync(join(root, 'package.json'), join(bare, 'package.json'))
  const { code, out, err } = await run(['check', '--json'], { userprofile: join(temp, 'nobody'), cli: join(bare, 'server', 'setup', 'cli.ts') })
  same([code, JSON.parse(out).parts[0].state, err.includes(`Run "npm ci" in ${bare}`), existsSync(join(temp, 'nobody', '.midnight-avatars'))], [1, 'missing', true, false])
  same((await run(['install', 'talk', '--yes'], { userprofile: join(temp, 'nobody'), cli: join(bare, 'server', 'setup', 'cli.ts') })).code, 1)
})

console.log('== 3. installing with a command ==')
const server = await serve()
let nth = 0
/** Run a command on the bench. */
const command = async (words, { answer, signal = new AbortController().signal, dir = join(temp, `bench ${nth += 1}`), ...change } = {}) => {
  const [lines, faults, shown] = [[], [], []]
  const bench = setupIn(dir, server.base, change)
  const code = await runCommand(readCommand(words), {
    say: (line) => { lines.push(line) }, warn: (line) => { faults.push(line) }, show: (line) => { shown.push(line) },
    ask: () => Promise.resolve(answer), setup: bench.setup, problem: undefined, runningAt: () => Promise.resolve(undefined), signal,
  })
  return { code, text: lines.join('\n'), faults, shown, bench, dir }
}
await check('the licences and sizes are listed, a yes fetches, and then the same command has nothing to do', async () => {
  const { code, text, dir, bench } = await command(['install', 'talk', 'listening'], { answer: true })
  same([code, (await bench.part('listening')).state], [0, 'there'])
  for (const words of ['Kokoro: Apache-2.0, https://', 'whisper.cpp: MIT, https://', 'to fetch', 'Talk: it is there.']) assert(text.includes(words), text)
  server.asked.length = 0
  same([(await command(['install', 'talk', 'listening'], { dir })).text, server.asked], ['Everything is there already.', []])
  // With all of it there, Claude Code signed in and a good PC, nothing is lacking.
  same([(await command(['check'], { dir })).code, (await command(['check'])).code], [0, 1])
  same([(await command(['remove', 'listening'], { dir })).code, existsSync(bench.whisper.program)], [0, false])
})
await check('a no fetches nothing, and --yes does not ask', async () => {
  server.asked.length = 0
  same([(await command(['install', 'listening'], { answer: false })).code, server.asked], [1, []])
  same((await command(['install', 'listening', '--yes'])).code, 0)
})
await check('broken off, what has come stays, and the same command goes on from there', async () => {
  const broken = new AbortController()
  server.how.set('ggml-small.en.bin', ({ upTo }) => { upTo(50_000); setTimeout(() => { broken.abort() }, 300) })
  const { code, text, dir, bench, shown } = await command(['install', 'listening', '--yes'], { signal: broken.signal })
  same([code, text.includes('goes on from there'), bench.lock.isElsewhere(), existsSync(join(dir, 'downloads', 'at-work.lock'))], [1, true, false, false])
  assert(shown.some(line => /^Private listening with the small model: .* of .*%$/.test(line)), shown.join())
  server.how.clear()
  server.asked.length = 0
  same([(await command(['install', 'listening', '--yes'], { dir })).code, server.asked], [0, ['ggml-small.en.bin from 50000']])
})
await check('what cannot be had, or has failed, ends with 1 and a sentence', async () => {
  const { code, faults } = await command(['install', 'face', '--yes'])
  same([code, faults], [1, ['Face: The face can be installed from the first release of this app on. Until then depth.onnx is missing.']])
  server.how.set('ggml-small.en.bin', ({ res }) => { res.writeHead(404).end() })
  const failed = await command(['install', 'listening', '--yes'])
  assert(failed.code === 1 && failed.text.includes('answered 404'), failed.text)
})
server.close()

await check('a Whisper, a model and a program of the user are taken from the settings', async () => {
  const { Settings } = await import('../../server/app/settings.ts')
  const { PART_SETTINGS } = await import('../../server/app/part-settings.ts')
  const file = join(temp, 'own.json')
  const placesOf = (parts) => {
    writeFileSync(file, JSON.stringify({ parts }))
    return placesFrom(new Settings(file, PART_SETTINGS, () => {}))
  }
  same(placesOf({}), { ...USUAL_PLACES, otherWhisper: undefined, otherFace: undefined })
  assert(placesOf({ whisper: { program: 'C:\\w\\whisper-server.exe' } }).otherWhisper.endsWith('.') && placesOf({ voice: { whisperUrl: 'http://127.0.0.1:9000' } }).otherWhisper)
  same([placesOf({ whisper: { model: 'my.bin' } }).otherWhisper, placesOf({ 'voice-agent': { vadModelPath: 'C:\\v.onnx' } }).talk.vadModelPath], [undefined, 'C:\\v.onnx'])
  const [theirs, ours] = ['Mine', 'midnightavatars'].map(distro => placesOf({ 'voice-face': { distro, facesDir: 'D:\\faces' } }))
  assert(theirs.otherFace.includes('in your Linux Mine') && ours.otherFace === undefined && ours.facesDir === 'D:\\faces', JSON.stringify([theirs, ours]))
})
await finish()
