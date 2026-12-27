// Whisper as a program of the app, with a stand-in for it: the real one works on the graphics card, and is never started here.
//   node tests/app/verify-whisper.mjs
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Programs } from '../../server/app/programs.ts'
import { Whisper, wordsPrompt } from '../../server/app/whisper.ts'
import { installedWhisper } from '../../server/setup/whisper-there.ts'
import { WHISPER_LARGE, WHISPER_SMALL } from '../../server/voice/models.ts'
import { transcribe } from '../../server/voice/voice.ts'
import { allGone, assert, buildStandIn, check, finish, pidsIn, same, skip, temp, until } from './fixtures/checks.mjs'

await check('the words become one sentence, without what a command line would read as something else', () => {
  same(wordsPrompt('# names\r\n Ada \r\n\r\nBen "the" \\ builder\u0007\r\nCleo'), 'Ada, Ben the  builder, Cleo.')
  same([wordsPrompt(''), wordsPrompt('# only this')], ['', ''])
  const long = wordsPrompt(Array.from({ length: 200 }, (_, at) => `word${at}`).join('\n'))
  assert(long.length <= 601 && long.startsWith('word0, word1,') && /word\d+\.$/.test(long), long)
})

const config = { program: join(temp, 'tools', 'whisper-server.exe'), cudaProgram: join(temp, 'tools-cuda', 'whisper-server.exe'), modelsDir: join(temp, 'models'), model: '', wordsPath: join(temp, 'words.txt') }
mkdirSync(dirname(config.program))
const logs = []
const logger = { info: (message) => { logs.push(message) }, warn: (message) => { logs.push(message) } }
const programs = new Programs((message) => { logs.push(message) })
const addresses = []
const whisperWith = (change = {}) => {
  addresses.length = 0
  logs.length = 0
  return new Whisper({ ...config, ...change }, programs, logger, (url) => { addresses.push(url) })
}
await check('while it is not installed nothing is started, and that is no fault', async () => {
  const whisper = whisperWith()
  await whisper.start()
  same([whisper.state, addresses, logs], ['missing', [], []])
})

const standIn = buildStandIn(join(temp, 'stand-in.exe'))
const test = standIn === undefined ? skip : check
const model = join(config.modelsDir, 'small.bin')
if (standIn !== undefined) {
  copyFileSync(standIn, config.program)
  mkdirSync(config.modelsDir)
  writeFileSync(model, 'x')
  writeFileSync(join(config.modelsDir, 'readme.txt'), 'x')
  writeFileSync(config.wordsPath, 'Ada\nBen the builder\n')
}
await test('installed, it runs on a port of its own on this PC only, and its address is told once it hears', async () => {
  const whisper = whisperWith()
  const starting = whisper.start()
  same([whisper.state, addresses], ['starting', []])
  await starting
  same([whisper.state, addresses.length], ['running', 1])
  const args = readFileSync(`${model}.args`, 'utf8').trim().split('\r\n')
  const { port, pathname } = new URL(addresses[0])
  same([args.slice(0, 9), args.slice(-2)], [['-m', model, '--host', '127.0.0.1', '--port', port, '--request-path', pathname, '-t'], ['--prompt', 'Ada, Ben the builder.']])
  const heard = await transcribe({ inferenceUrl: `${addresses[0]}/inference`, audio: new Uint8Array(3), lang: 'en' })
  same(heard, { ok: true, text: 'the stand-in has heard you' })
  await whisper.start()
  same(addresses.length, 1, 'a second start')
  const pids = await pidsIn(`${model}.pids`, 3)
  void whisper.stop()
  same([whisper.state, addresses.at(-1)], ['off', ''])
  await allGone(pids, 3000)
})
await test('without the secret of this start nothing answers but 404, whatever a website asks for; the log does not have it', async () => {
  const whisper = whisperWith()
  await whisper.start()
  const { origin, pathname } = new URL(addresses[0])
  assert(/^\/[\da-f]{32}$/.test(pathname), pathname)
  const statusOf = async (method, path) => (await fetch(`${origin}${path}`, { method, headers: { origin: 'https://elsewhere.example' } })).status
  same([await statusOf('POST', `${pathname}/inference`), await statusOf('POST', `${pathname}/load`), await statusOf('GET', `${pathname}/`)], [200, 200, 200], 'with it')
  const without = [['GET', '/'], ['POST', '/inference'], ['POST', '/load'], ['GET', '/health'], ['POST', `/${'0'.repeat(32)}/load`], ['POST', `/${'0'.repeat(32)}/inference`]]
  same(await Promise.all(without.map(([method, path]) => statusOf(method, path))), without.map(() => 404), 'without it')
  await whisper.stop()
  await whisper.start()
  assert(new URL(addresses.at(-1)).pathname !== pathname, 'the same secret again')
  await whisper.stop()
  assert(!logs.some(line => line.includes(pathname.slice(1))), logs.join())
})
await test('stopped while it loads its model, it never tells an address', async () => {
  const whisper = whisperWith()
  rmSync(`${model}.pids`)
  const starting = whisper.start()
  const pids = await pidsIn(`${model}.pids`, 1)
  void whisper.stop()
  await starting
  await allGone(pids, 3000)
  same([whisper.state, addresses.filter(Boolean)], ['off', []])
})
await test('when it ends by itself the address is taken back, and the reason is told; the next start brings it again', async () => {
  const whisper = whisperWith()
  rmSync(`${model}.pids`)
  await whisper.start()
  const [pid, ...others] = await pidsIn(`${model}.pids`, 3)
  process.kill(pid)
  // What a program has started stays when that ends by itself. These have two minutes to live, so the numbers are theirs.
  for (const other of others) process.kill(other)
  await until(() => whisper.state === 'failed', 'the end')
  same(addresses.at(-1), '')
  assert(logs.some(line => line.includes('voice hears nothing until it does')), logs.join())
  await whisper.start()
  same(whisper.state, 'running')
  await whisper.stop()
})
await test('a model that cannot be read is told with what the program said, and the one that is named is taken', async () => {
  writeFileSync(join(config.modelsDir, 'broken.bin'), 'x')
  const whisper = whisperWith()
  await whisper.start()
  same([whisper.state, addresses.filter(Boolean)], ['failed', []])
  assert(logs.some(line => line.includes('7') && line.includes('this model cannot be read') && line.includes('--request-path /… ')), logs.join())
  const named = whisperWith({ model: 'small.bin' })
  await named.start()
  same(named.state, 'running')
  await named.stop()
  same(whisperWith({ model: 'other.bin' }).state, 'missing')
})
await test('when the large one has come, the small one is ended and the large one taken; without its program it goes back', async () => {
  const large = join(config.modelsDir, WHISPER_LARGE)
  rmSync(join(config.modelsDir, 'broken.bin'))
  rmSync(`${model}.pids`)
  const whisper = whisperWith()
  await whisper.start()
  const pids = await pidsIn(`${model}.pids`, 3)
  // The model alone changes nothing: on a processor it would be too slow.
  writeFileSync(large, 'x')
  await whisper.start()
  same([installedWhisper(config), whisper.state, addresses.length], [{ large: undefined, small: { program: config.program, model } }, 'running', 1])
  mkdirSync(dirname(config.cudaProgram))
  copyFileSync(standIn, config.cudaProgram)
  writeFileSync(join(config.modelsDir, WHISPER_SMALL), 'x')
  same(installedWhisper(config), { large: { program: config.cudaProgram, model: large }, small: { program: config.program, model: join(config.modelsDir, WHISPER_SMALL) } })
  await whisper.start()
  same([whisper.state, existsSync(`${large}.args`), addresses.length, addresses[1]], ['running', true, 3, ''])
  await allGone(pids, 3000)
  const largePids = await pidsIn(`${large}.pids`, 3)
  await whisper.letGo(config.program)
  same(whisper.state, 'running', 'after the other one was let go')
  await whisper.letGo(config.cudaProgram)
  same(whisper.state, 'off')
  await allGone(largePids, 3000)
  rmSync(dirname(config.cudaProgram), { recursive: true })
  await whisper.start()
  same([whisper.state, existsSync(`${join(config.modelsDir, WHISPER_SMALL)}.args`)], ['running', true])
  await whisper.stop()
})
await programs.close()
await finish()
