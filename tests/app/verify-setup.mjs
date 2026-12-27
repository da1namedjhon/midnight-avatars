// The parts of the setup: fetched, unpacked, gone on with after a break, refused before the first byte, and removed, and that what the user has
// put there is never touched by any of it. The lists are those of the app, but the files are small ones of our own from a server on this PC.
//   node tests/app/verify-setup.mjs
import { fork, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { SetupLock } from '../../server/setup/lock.ts'
import { FetchedRecord } from '../../server/setup/record.ts'
import { leavesFolder } from '../../server/setup/unpack.ts'
import { contents, GOOD_PC, serve, setupIn } from './fixtures/bench.mjs'
import { assert, check, finish, same, temp, thrownBy, until } from './fixtures/checks.mjs'
import { zipOf } from './fixtures/zip.mjs'

const SMALL_ZIP = 'whisper-bin-x64.zip'
const [SMALL_MODEL, LARGE_MODEL] = ['ggml-small.en.bin', 'ggml-large-v3-turbo.bin']
const server = await serve()
let nth = 0
/** A setup in a new folder, or in the one of an earlier one. */
const fresh = (change) => {
  server.asked.length = 0
  server.how.clear()
  nth += 1
  return setupIn(join(temp, `pc ${nth} ü`), server.base, change)
}
const statesOf = async ({ setup }) => Object.fromEntries((await setup.state()).parts.map(({ id, state }) => [id, state]))
const come = (bench, id, state = 'there') => until(async () => (await bench.part(id)).state === state, `${id} ${state}`)
/** Wait for the very end. The last file has its name a moment before the fetcher takes its lock away. */
const atRest = bench => until(() => !existsSync(join(bench.dir, 'downloads', 'at-work.lock')), 'the end of the work')
const isWhole = ({ url, path }) => readFileSync(path).equals(contents[basename(url)])
/** Everything in a folder, as whole paths. */
const allIn = dir => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => join(one.parentPath, one.name)).sort() : []
/** What the setup refuses, as `[status, sentence]`. */
const refusalOf = async (body) => {
  const error = await thrownBy(body)
  return [error.status, error.message]
}

console.log('== 1. what is there ==')
await check('in an empty folder the parts are missing, and nothing is fetched or written', async () => {
  const bench = fresh()
  const state = await bench.setup.state()
  same(await statesOf(bench), { 'talk': 'missing', 'listening': 'missing', 'listening-large': 'missing', 'face': 'later' })
  same([state.isDone, state.parts.map(({ isNeeded }) => isNeeded), state.parts.map(({ got }) => got)], [false, [true, false, false, false], [0, 0, 0, 0]])
  assert(state.parts.every(({ title, does, licences, bytes, diskBytes }) => title && does.endsWith('.') && licences.length > 0 && bytes > 0 && diskBytes > 0), JSON.stringify(state.parts))
  assert(state.freeBytes > 0 && state.parts[3].why.includes('first release'))
  same([server.asked, existsSync(state.app.folder)], [[], false])
})
await check('two parts in one press come one after the other, the program unpacked and without the others of its archive', async () => {
  const bench = fresh()
  await bench.setup.install(['listening', 'talk'])
  same([await statesOf(bench).then(({ talk, listening }) => [talk, listening])], [['fetching', 'waiting']])
  await come(bench, 'listening')
  same(await statesOf(bench), { 'talk': 'there', 'listening': 'there', 'listening-large': 'missing', 'face': 'later' })
  same([server.asked.length, server.asked.slice(-2)], [8, [SMALL_ZIP, SMALL_MODEL]])
  const { whisper, models } = bench
  same(readdirSync(dirname(whisper.program)).sort(), ['whisper-server.exe', 'whisper.dll'])
  const files = models.filter(({ id }) => ['kokoro', 'turn', 'vad'].includes(id)).flatMap(model => model.files)
  assert([...files, models.find(({ id }) => id === 'listening').files[1]].every(isWhole))
  await atRest(bench)
  same(allIn(join(bench.dir, 'downloads')), [], 'what is left of the download')
  same(bench.there, ['kokoro', 'turn', 'vad', 'listening'])
  const { got, bytes, diskBytes } = await bench.part('listening')
  assert(got === bytes && diskBytes !== bytes, `${got} ${bytes} ${diskBytes}`)
})
await check('with everything there it fetches nothing', async () => {
  const bench = fresh()
  await bench.setup.install(['talk', 'listening', 'listening-large'])
  await come(bench, 'listening-large')
  await atRest(bench)
  server.asked.length = 0
  const now = () => allIn(bench.dir).map(path => [path, statSync(path).size, statSync(path).mtimeMs])
  const before = now()
  await bench.setup.install(['talk', 'listening', 'listening-large'])
  await new Promise((resolve) => { setTimeout(resolve, 200) })
  same([server.asked, now()], [[], before])
  same((await bench.setup.state()).checks.map(({ id }) => id), ['windows', 'memory', 'drive', 'card', 'wsl'])
})
await check('a program and a model that the user has put there count, also with other names', async () => {
  const bench = fresh()
  for (const [path, name] of [[dirname(bench.whisper.program), 'whisper-server.exe'], [bench.whisper.modelsDir, 'my-own.bin']]) {
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, name), 'x')
  }
  const { state, got, bytes } = await bench.part('listening')
  same([state, got], ['there', bytes])
  await bench.setup.install(['listening'])
  same(server.asked, [])
})
await check('a Whisper that the settings name is left alone, and that is said', async () => {
  const bench = fresh({ otherWhisper: 'The settings name another one.' })
  same([(await bench.part('listening')).state, (await bench.part('listening')).why, (await bench.part('talk')).state], ['impossible', 'The settings name another one.', 'missing'])
  same(await refusalOf(() => bench.setup.remove('listening')), [409, 'The settings name another one.'])
})

console.log('== 2. broken off and gone on with ==')
await check('the connection is cut in the middle: it goes on from there by itself', async () => {
  const bench = fresh()
  let times = 0
  server.how.set(SMALL_MODEL, ({ usual, upTo, res }) => {
    times += 1
    if (times > 2) { usual(); return }
    upTo(70_000)
    setTimeout(() => { res.destroy() }, 50)
  })
  await bench.setup.install(['listening'])
  await come(bench, 'listening')
  same(server.asked, [SMALL_ZIP, SMALL_MODEL, `${SMALL_MODEL} from 70000`, `${SMALL_MODEL} from 140000`])
  assert(isWhole(bench.models.find(({ id }) => id === 'listening').files[1]))
})
await check('stopped, what has come stays and counts, and the next press goes on from there', async () => {
  const bench = fresh()
  server.how.set('model.onnx', ({ upTo }) => { upTo(90_000) })
  await bench.setup.install(['talk', 'listening'])
  const voice = bench.models[0].files.find(({ url }) => url.endsWith('model.onnx'))
  const part = bench.fetcher.partPath(voice)
  same(dirname(part), join(bench.dir, 'downloads'))
  await until(() => existsSync(part) && statSync(part).size === 90_000, 'the first bytes')
  const { got } = await bench.part('talk')
  await bench.setup.stop()
  same(await statesOf(bench).then(({ talk, listening }) => [talk, listening]), ['missing', 'missing'])
  same([(await bench.part('talk')).got, got >= 90_000], [got, true])
  assert(!allIn(bench.dir).some(path => path.endsWith('model.onnx')), 'a half file has the name of a whole one')
  server.how.clear()
  server.asked.length = 0
  await bench.setup.install(['talk', 'listening'])
  await come(bench, 'listening')
  assert(server.asked.includes('model.onnx from 90000'), server.asked.join())
  assert(bench.models[0].files.every(isWhole))
})
await check('the program that fetches is killed: nothing half counts as whole, its lock does not count, and another one goes on', async () => {
  const bench = fresh()
  server.how.set(SMALL_ZIP, ({ upTo }) => { upTo(30_000) })
  const child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures', 'at-work.mjs'), bench.dir, server.base, 'install', 'listening', '--yes'], { stdio: 'ignore', windowsHide: true })
  const over = new Promise((resolve) => { child.on('exit', resolve) })
  await until(async () => (await bench.part('listening')).got === 30_000, 'the first bytes')
  assert(bench.lock.isElsewhere(), 'the other one is not seen')
  same((await refusalOf(() => bench.setup.install(['talk'])))[0], 409)
  same((await refusalOf(() => bench.setup.remove('listening')))[0], 409)
  child.kill()
  await over
  same([bench.lock.isElsewhere(), existsSync(join(bench.dir, 'downloads', 'at-work.lock')), existsSync(bench.whisper.program), (await bench.part('listening')).state], [false, false, false, 'missing'])
  server.how.clear()
  await bench.setup.install(['listening'])
  await come(bench, 'listening')
  same(server.asked, [SMALL_ZIP, `${SMALL_ZIP} from 30000`, SMALL_MODEL])
})
await check('broken off while it unpacks: the half folder does not count, and is made anew', async () => {
  const bench = fresh()
  const target = dirname(bench.whisper.program)
  const half = `${bench.fetcher.partPath(bench.models.find(({ id }) => id === 'listening').files[0])}.unpacked`
  mkdirSync(half, { recursive: true })
  writeFileSync(join(half, 'whisper-server.exe'), 'half')
  same((await bench.part('listening')).state, 'missing')
  await bench.setup.install(['listening'])
  await come(bench, 'listening')
  same([readdirSync(target).sort(), statSync(bench.whisper.program).size > 4, existsSync(half)], [['whisper-server.exe', 'whisper.dll'], true, false])
})
await check('several that begin at the same moment beside a lock that is left over: one at a time has it, 200 times', async () => {
  const path = join(temp, 'race', 'at-work.lock')
  mkdirSync(dirname(path))
  const racer = join(import.meta.dirname, 'fixtures', 'lock-racer.mjs')
  const [child, ...threads] = [fork(racer, [path], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }), new Worker(racer, { workerData: path }), new Worker(racer, { workerData: path })]
  const saidBy = one => new Promise((resolve) => { one.once('message', resolve) })
  await Promise.all([child, ...threads].map(saidBy))
  const tally = {}
  for (let n = 0; n < 200; n += 1) {
    writeFileSync(path, JSON.stringify({ pid: 999_996, at: Date.now() }))
    const all = [child, ...threads].map(saidBy)
    const at = Date.now() + 5
    child.send(at)
    for (const one of threads) one.postMessage(at)
    for (const said of await Promise.all(all)) tally[said] = (tally[said] ?? 0) + 1
    assert(!existsSync(path), 'the lock is left over')
  }
  child.kill()
  for (const one of threads) await one.terminate()
  same(tally, { alone: 600 })
})
await check('whoever finds it taken waits for a moment and then says so, and a lock that is left over is nobody\'s', async () => {
  const path = join(temp, 'taken', 'at-work.lock')
  const [one, other] = [new SetupLock(path), new SetupLock(path)]
  await Promise.all([one.take(), one.take()])
  same([one.isElsewhere(), other.isElsewhere(), (await thrownBy(() => other.take())).constructor.name], [false, true, 'BusyError'])
  one.release()
  same(other.isElsewhere(), true)
  setTimeout(() => { one.release() }, 200)
  await other.take()
  same([one.isElsewhere(), other.isElsewhere()], [true, false])
  other.release()
  same([one.isElsewhere(), existsSync(path)], [false, false])
  writeFileSync(path, 'left over')
  same(one.isElsewhere(), false)
  await one.take()
  one.release()
  same(existsSync(path), false)
})

console.log('== 3. what is not used ==')
/** A list in which one file is said to be otherwise than it is. */
const with1 = (name, change) => models => models.map(model => ({ ...model, files: model.files.map(file => file.url.endsWith(name) ? { ...file, ...change } : file) }))
await check('a wrong checksum: thrown away and never unpacked, with a sentence, and another press tries again', async () => {
  const bench = fresh({ models: with1(SMALL_ZIP, { sha256: 'ab'.repeat(32) }) })
  await bench.setup.install(['listening'])
  await come(bench, 'listening', 'failed')
  const { error, got } = await bench.part('listening')
  same([error, got], ['What came is not the file that was expected, so it was thrown away.', 0])
  same([allIn(bench.dir), server.asked], [[], [SMALL_ZIP, SMALL_ZIP]])
  assert(bench.told.some(line => line.includes('not fetched')))
  same((await bench.part('talk')).state, 'missing')
  await bench.setup.install(['listening'])
  same((await bench.part('listening')).error, undefined)
  await bench.setup.stop()
})
/** What becomes of an archive with these files in it. */
const tryArchive = async (files) => {
  const usual = contents[SMALL_ZIP]
  contents[SMALL_ZIP] = zipOf(files)
  try {
    const bench = fresh()
    await bench.setup.install(['listening'])
    await until(async () => ['there', 'failed'].includes((await bench.part('listening')).state), 'the end')
    return { bench, ...await bench.part('listening') }
  } finally {
    contents[SMALL_ZIP] = usual
  }
}
await check('an archive with a way out of its folder: nothing of it is unpacked', async () => {
  for (const name of ['..\\outside.txt', '../../outside.txt', 'Release/../../outside.txt', 'C:/outside.txt']) {
    const { bench, state, error } = await tryArchive([['Release/whisper-server.exe', 'x'], [name, 'x']])
    same([state, error?.includes('outside of its folder')], ['failed', true], name)
    same(allIn(bench.dir).filter(path => !path.endsWith('.part')), [], name)
    same(allIn(temp).filter(path => path.includes('outside')), [], name)
  }
})
await check('names that Windows would read as a way out are known as such, and the usual ones are not', () => {
  const [out, usual] = [
    ['..', '../a', 'a/..', 'a\\..\\b', 'a/.. /b', 'a/.../b', '/a', '\\a', '\\\\server\\share', 'C:a', 'C:\\a', 'a.txt:hidden'],
    ['a', 'a/b.dll', './a', 'a/', '.hidden', 'a..b', 'Release/whisper-server.exe', 'a/..b'],
  ]
  same([out.filter(name => !leavesFolder(name)), usual.filter(leavesFolder)], [[], []])
})
await check('an archive with a link in it, without the program, or that is none, is refused with a sentence', async () => {
  const said = []
  for (const files of [[['Release/whisper-server.exe', 'x'], ['Release/link.dll', '../../outside', true]], [['Release/readme.txt', 'x']]]) {
    const { bench, state, error } = await tryArchive(files)
    same([state, existsSync(bench.whisper.program)], ['failed', false])
    said.push(error)
  }
  assert(said.every(line => line.startsWith('The archive ')), said.join())
})
await check('no room: said with the numbers before a byte is asked for, for one part and for two together', async () => {
  const bench = fresh({ models: with1(SMALL_MODEL, { bytes: 9e15 }) })
  for (const parts of [['listening'], ['talk', 'listening']]) {
    const [status, message] = await refusalOf(() => bench.setup.install(parts))
    assert(status === 409 && /^The drive \w: has [\d.]+ [GM]B free, and 9000000\.\d GB are needed\.$/.test(message), message)
  }
  same([server.asked, allIn(bench.dir), bench.lock.isElsewhere()], [[], [], false])
  same((await bench.setup.state()).checks.find(({ id }) => id === 'drive').state, 'warn')
})

console.log('== 4. what this PC cannot do ==')
for (const [what, card, words] of [
  ['without a card', null, 'none was found'],
  ['with a card that is too small', { name: 'NVIDIA GeForce GTX 1050', gigabytes: 2, driver: '560.94' }, 'has 2 GB'],
  ['with a driver that is too old', { name: 'NVIDIA GeForce RTX 3060', gigabytes: 12, driver: '551.52' }, '551.61'],
  ['when the card could not be found out', undefined, 'could not be found out'],
]) {
  await check(`${what} the large model is refused before a byte is asked for, also together with another part`, async () => {
    const bench = fresh({ pc: { ...GOOD_PC, card } })
    const { state, why } = await bench.part('listening-large')
    assert(state === 'impossible' && why.includes(words), `${state} ${why}`)
    const [status, message] = await refusalOf(() => bench.setup.install(['listening', 'listening-large']))
    assert(status === 409 && message.includes(why), message)
    same([server.asked, allIn(bench.dir), (await bench.part('listening')).state], [[], [], 'missing'])
  })
}
await check('the large model can be had on every card that has room for it, also beside the face, and the small one says so when it is not used', async () => {
  const on = async gigabytes => (await fresh({ pc: { ...GOOD_PC, card: { ...GOOD_PC.card, gigabytes } } }).part('listening-large')).state
  same([await on(2), await on(4), await on(8), await on(12)], ['impossible', 'missing', 'missing', 'missing'])
  const bench = fresh({ pc: { ...GOOD_PC, card: { ...GOOD_PC.card, gigabytes: 8 } } })
  await bench.setup.install(['listening-large'])
  await come(bench, 'listening-large')
  assert((await bench.part('listening')).does.includes('remove it to use this one'), 'not said')
})
await check('the face is impossible with all its reasons, and does not hold the others up; more of it is in verify-setup-face.mjs', async () => {
  const bench = fresh({ pc: { ...GOOD_PC, build: 18_363, card: null } })
  const { state, why } = await bench.part('face')
  assert(state === 'impossible' && why.includes('RTX') && why.includes('21H2'), why)
  same((await refusalOf(() => bench.setup.install(['face', 'listening'])))[0], 409)
  same([server.asked, allIn(bench.dir)], [[], []])
})

console.log('== 5. removing, and the rest ==')
await check('a part is removed with its program, its model and what had come of it; the others stay', async () => {
  const letGo = []
  const bench = fresh({ letGo: (program) => { letGo.push(program); return Promise.resolve() } })
  await bench.setup.install(['listening', 'listening-large'])
  await come(bench, 'listening-large')
  await bench.setup.remove('listening')
  same(await statesOf(bench).then(all => [all.listening, all['listening-large']]), ['missing', 'there'])
  same([existsSync(dirname(bench.whisper.program)), readdirSync(bench.whisper.modelsDir), letGo, bench.removed.length], [false, [LARGE_MODEL], [bench.whisper.program], 1])
  server.how.set(SMALL_MODEL, ({ upTo }) => { upTo(1000) })
  await bench.setup.install(['listening'])
  const [, model] = bench.models.find(({ id }) => id === 'listening').files
  await until(() => existsSync(bench.fetcher.partPath(model)), 'the first bytes')
  same((await refusalOf(() => bench.setup.remove('listening')))[1], 'This part is being fetched. Stop that first.')
  await bench.setup.stop()
  await bench.setup.remove('listening')
  await atRest(bench)
  same([(await bench.part('listening')).got, readdirSync(bench.whisper.modelsDir), allIn(join(bench.dir, 'downloads'))], [0, [LARGE_MODEL], []])
  await bench.setup.remove('listening')
  same((await bench.part('listening')).state, 'missing')
})
await check('the voice cannot be removed, and removing a face that is not there does nothing', async () => {
  const bench = fresh()
  same((await refusalOf(() => bench.setup.remove('talk')))[0], 400)
  await bench.setup.remove('face')
  same([allIn(bench.dir), bench.world.read().calls.filter(call => call !== 'look')], [[], []])
})
await check('that the user has gone through it is kept, and a file that says nothing means no', async () => {
  const bench = fresh()
  bench.setup.setDone(true)
  const again = () => setupIn(bench.dir, server.base).setup.state().then(({ isDone }) => isDone)
  same([(await bench.setup.state()).isDone, await again(), readdirSync(bench.dir)], [true, true, ['setup.json']])
  same(JSON.parse(readFileSync(join(bench.dir, 'setup.json'), 'utf8')), { isDone: true })
  writeFileSync(join(bench.dir, 'setup.json'), '{"isDone":"yes"')
  same(await again(), false)
})

console.log('== 6. whose it is ==')
const checksum = content => createHash('sha256').update(content).digest('hex')
const recordIn = ({ dir }) => existsSync(join(dir, 'fetched.json')) ? JSON.parse(readFileSync(join(dir, 'fetched.json'), 'utf8')).files : undefined
const put = (path, content = 'x') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}
/** Files of the user's at such a place, which have to be as they were afterwards. */
const mine = (...paths) => {
  for (const path of paths) put(path, `mine ${path}`)
  return () => { for (const path of paths) same(readFileSync(path, 'utf8'), `mine ${path}`) }
}
const whisperIn = async (bench) => {
  await bench.setup.install(['listening'])
  await come(bench, 'listening')
  await atRest(bench)
}
await check('every file that was fetched or came out of an archive is in the record with its size and its checksum, and nothing else', async () => {
  const bench = fresh()
  await bench.setup.install(['talk', 'listening', 'listening-large'])
  await come(bench, 'listening-large')
  await atRest(bench)
  const files = recordIn(bench)
  same(files.map(({ path }) => join(bench.dir, path)).sort(), allIn(bench.dir).filter(path => !path.endsWith('fetched.json')))
  for (const { path, bytes, sha256, ...more } of files) {
    const content = readFileSync(join(bench.dir, path))
    assert(/^(?:models|tools)\/[^\\:]+$/.test(path) && content.length === bytes && checksum(content) === sha256 && Object.keys(more).length === 0, path)
  }
  assert(files.some(({ path }) => path === 'tools/whisper/whisper.dll') && files.some(({ path }) => path === `models/whisper/${SMALL_MODEL}`), JSON.stringify(files))
  await bench.setup.remove('listening')
  same(recordIn(bench).length, files.length - 3)
  await bench.setup.remove('listening-large')
  same([existsSync(join(bench.dir, 'tools')), existsSync(bench.whisper.modelsDir), recordIn(bench).length], [false, false, files.length - 6])
})
await check('a Whisper of the user is never removed, and the sentence names its folders', async () => {
  for (const record of [undefined, '{"files":[', '{"files":"all"}', JSON.stringify({ files: [{ path: `models/whisper/${SMALL_MODEL}`, bytes: 1 }, { path: 'tools/whisper', bytes: 0 }, null] }), 'sizes only']) {
    const letGo = []
    const bench = fresh({ letGo: (program) => { letGo.push(program); return Promise.resolve() } })
    const { program, modelsDir } = bench.whisper
    const asBefore = mine(program, join(dirname(program), 'whisper.dll'), join(modelsDir, SMALL_MODEL))
    const sizes = allIn(bench.dir).map(path => ({ path: path.slice(bench.dir.length + 1).replaceAll('\\', '/'), bytes: statSync(path).size }))
    if (record !== undefined) writeFileSync(join(bench.dir, 'fetched.json'), record === 'sizes only' ? JSON.stringify({ files: sizes }) : record)
    same((await bench.part('listening')).state, 'there')
    const [status, message] = await refusalOf(() => bench.setup.remove('listening'))
    assert(status === 409 && message.includes('counts as yours') && message.includes(dirname(program)) && message.includes(modelsDir), message)
    asBefore()
    same(letGo, [])
  }
})
await check('of both, only what was fetched goes, and what stays is named', async () => {
  // The program is the user's and the model was fetched.
  const one = fresh()
  const asBefore = mine(one.whisper.program)
  await whisperIn(one)
  same(server.asked, [SMALL_MODEL])
  const [status, message] = await refusalOf(() => one.setup.remove('listening'))
  assert(status === 409 && message.startsWith('What this app had fetched is removed.') && message.includes(dirname(one.whisper.program)) && !message.includes(one.whisper.modelsDir), message)
  asBefore()
  same([existsSync(one.whisper.modelsDir), recordIn(one)], [false, []])
  // The program was fetched; a file beside it, another model and one that replaced ours are the user's.
  const other = fresh()
  await whisperIn(other)
  const theirs = mine(join(dirname(other.whisper.program), 'notes.txt'), join(other.whisper.modelsDir, 'my-own.bin'))
  // Another model can have exactly the same size.
  const model = join(other.whisper.modelsDir, SMALL_MODEL)
  const another = Buffer.alloc(statSync(model).size, 7)
  writeFileSync(model, another)
  const said = (await refusalOf(() => other.setup.remove('listening')))[1]
  assert(said.includes(dirname(other.whisper.program)) && said.includes(other.whisper.modelsDir), said)
  theirs()
  assert(readFileSync(model).equals(another))
  same([readdirSync(dirname(other.whisper.program)), recordIn(other)], [['notes.txt'], []])
})
await check('a model of the user that the part listens with stays and is named, when all the rest goes', async () => {
  const bench = fresh()
  await whisperIn(bench)
  const [, { path }] = bench.models.find(({ id }) => id === 'listening').files
  await bench.record.remove([path])
  const asBefore = mine(join(bench.whisper.modelsDir, 'my-own.bin'))
  same((await bench.part('listening')).state, 'there')
  const [, message] = await refusalOf(() => bench.setup.remove('listening'))
  assert(message.startsWith('What this app had fetched is removed.') && message.includes(bench.whisper.modelsDir), message)
  asBefore()
  same(existsSync(bench.whisper.program), false)
})
await check('something of the user where a part would go: refused with its name before a byte is asked for, and left as it is', async () => {
  const bench = fresh()
  const folder = dirname(bench.whisper.program)
  const asBefore = mine(join(folder, 'my-program.exe'), join(folder, 'deep', 'notes.txt'))
  for (const parts of [['listening'], ['talk', 'listening']]) {
    const [status, message] = await refusalOf(() => bench.setup.install(parts))
    same([status, message], [409, `${folder} holds something that is not from this app, so nothing is put there. Move it somewhere else first.`])
  }
  asBefore()
  same([server.asked, existsSync(join(bench.dir, 'downloads')), recordIn(bench)], [[], false, undefined])
})
await check('an empty folder where a part would go is in nobody\'s way', async () => {
  const bench = fresh()
  mkdirSync(join(dirname(bench.whisper.program), 'empty'), { recursive: true })
  await whisperIn(bench)
  same(readdirSync(dirname(bench.whisper.program)).sort(), ['whisper-server.exe', 'whisper.dll'])
})
await check('something of the user that comes while a part is being fetched is not replaced either', async () => {
  const bench = fresh()
  const folder = dirname(bench.whisper.program)
  let asBefore
  server.how.set(SMALL_ZIP, ({ usual }) => { asBefore = mine(join(folder, 'whisper.dll')); usual() })
  await bench.setup.install(['listening'])
  await come(bench, 'listening', 'failed')
  assert((await bench.part('listening')).error.startsWith(folder), (await bench.part('listening')).error)
  asBefore()
  same(recordIn(bench), undefined)
  // What had come of it goes on from there once the place is free.
  await atRest(bench)
  server.asked.length = 0
  await refusalOf(() => bench.setup.install(['listening']))
  same(server.asked, [])
})
await check('nothing is followed through a link: not by removing, not by the record, and the link itself stays', async () => {
  const bench = fresh()
  await whisperIn(bench)
  const folder = dirname(bench.whisper.program)
  const elsewhere = join(temp, `elsewhere ${nth}`)
  const files = readdirSync(folder)
  // The very same files, but in a folder that the user has linked to.
  for (const name of files) put(join(elsewhere, name), readFileSync(join(folder, name)))
  const outside = put(join(temp, `outside ${nth}.bin`), 'mine')
  await bench.record.remove([folder])
  mkdirSync(dirname(folder), { recursive: true })
  symlinkSync(elsewhere, folder, 'junction')
  const noteOf = (path, file) => ({ path, bytes: statSync(file).size, sha256: checksum(readFileSync(file)) })
  const record = [...files.map(name => noteOf(`tools/whisper/${name}`, join(elsewhere, name))), noteOf(`../outside ${nth}.bin`, outside), noteOf(outside, outside), ...recordIn(bench)]
  writeFileSync(join(bench.dir, 'fetched.json'), JSON.stringify({ files: record }))
  const [status, message] = await refusalOf(() => bench.setup.remove('listening'))
  assert(status === 409 && message.includes(folder), message)
  same([readdirSync(elsewhere).sort(), lstatSync(folder).isSymbolicLink(), existsSync(bench.whisper.modelsDir), readFileSync(outside, 'utf8')], [files.sort(), true, false, 'mine'])
  same([await bench.record.lookAt(outside), (await bench.record.lookAt(join(elsewhere, files[0]))).ours], [{ ours: [], theirs: [outside] }, []])
  // An empty folder behind a link, and the link to it, are not cleared away either.
  rmdirSync(folder)
  mkdirSync(join(temp, `empty ${nth}`))
  symlinkSync(join(temp, `empty ${nth}`), folder, 'junction')
  await bench.record.remove([bench.whisper.program, folder])
  same([lstatSync(folder).isSymbolicLink(), existsSync(join(temp, `empty ${nth}`))], [true, true])
})
await check('the app begins an empty record, and never touches one that is there', async () => {
  const bench = fresh()
  bench.setup.begin()
  same(recordIn(bench), [])
  await whisperIn(bench)
  const before = recordIn(bench)
  bench.setup.begin()
  same([before.length, recordIn(bench)], [3, before])
  // Where nothing can be written, the app starts all the same.
  const file = put(join(temp, 'no folder'))
  setupIn(file, server.base).setup.begin()
  same((await thrownBy(() => { new FetchedRecord(file).begin() })).code, 'EEXIST')
})
/** Run a command in a program of its own that is killed at some point. */
const killedAt = ({ dir }, at, ...words) => new Promise((resolve) => {
  spawn(process.execPath, [join(import.meta.dirname, 'fixtures', 'at-work.mjs'), dir, server.base, ...words], { stdio: 'ignore', windowsHide: true, env: { ...process.env, DIES_AT: at } }).on('exit', (code, signal) => { resolve(signal ?? code) })
})
await check('killed at any step of putting something in its place: nothing of the app is without a note, and the next one goes on', async () => {
  // Each of the two, the folder of the program and the model, is noted and then gets its name: two times the record, two times the thing itself.
  for (let step = 1; step <= 4; step += 1) {
    const bench = fresh()
    assert(await killedAt(bench, `rename ${step}`, 'install', 'listening', '--yes') !== 0, `it was not killed at ${step}`)
    const there = await Promise.all([join(bench.dir, 'tools'), join(bench.dir, 'models')].map(place => bench.record.lookAt(place)))
    same([there.flatMap(({ ours }) => ours).length, there.flatMap(({ theirs }) => theirs)], [step < 3 ? 0 : 2, []], `step ${step}`)
    await whisperIn(bench)
    await bench.setup.remove('listening')
    same([allIn(bench.dir).map(path => basename(path)), recordIn(bench)], [['fetched.json'], []], `step ${step}`)
  }
})
await check('killed between the note and the name, and then the user puts something of their own there: it is theirs', async () => {
  const bench = fresh()
  await killedAt(bench, 'rename 2', 'install', 'listening', '--yes')
  same([recordIn(bench).length, existsSync(bench.whisper.program)], [2, false])
  const asBefore = mine(bench.whisper.program, join(bench.whisper.modelsDir, 'my-own.bin'))
  same((await refusalOf(() => bench.setup.remove('listening')))[0], 409)
  asBefore()
})
await check('killed at any step of removing: what is left is still known, and removing goes on', async () => {
  for (const step of ['rm 1', 'rm 5', 'rm 6', 'rm 7', 'rename 1']) {
    const bench = fresh()
    await whisperIn(bench)
    assert(await killedAt(bench, step, 'remove', 'listening') !== 0, `it was not killed at ${step}`)
    same((await Promise.all([join(bench.dir, 'tools'), join(bench.dir, 'models')].map(place => bench.record.lookAt(place)))).flatMap(({ theirs }) => theirs), [], step)
    await bench.setup.remove('listening')
    same([allIn(bench.dir).map(path => basename(path)), recordIn(bench)], [['fetched.json'], []], step)
  }
})
server.close()
await finish()
