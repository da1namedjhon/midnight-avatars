// Fetching models: only when told to, from where it stopped, and nothing that is not what was expected. A server on this PC stands in
// for the real ones; no check goes to the internet.
//   node tests/app/verify-models.mjs
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { FetchedRecord } from '../../server/setup/record.ts'
import { ModelFetcher, sizeText } from '../../server/voice/model-fetch.ts'
import { isModelThere, talkModels, whisperModels } from '../../server/voice/models.ts'
import * as voice from '../../server/voice/voice.ts'
import { assert, check, finish, same, temp, until } from './fixtures/checks.mjs'

const content = randomBytes(300_000)
const sha256 = createHash('sha256').update(content).digest('hex')
/** How the stand-in answers next, and what it was asked. */
let answer
let asked = []
const whole = (_req, res) => { res.end(content) }
/** As Hugging Face does it: another address, and any part of the file. */
const inParts = (req, res) => {
  if (!req.url.startsWith('/there')) { res.writeHead(302, { location: `/there${req.url}` }).end(); return }
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
  if (from === 0) res.end(content)
  else res.writeHead(206, { 'content-range': `bytes ${from}-${content.length - 1}/${content.length}` }).end(content.subarray(from))
}
const server = createServer((req, res) => { asked.push([req.url, req.headers.range]); answer(req, res) })
await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
const url = `http://127.0.0.1:${server.address().port}/file`

let nth = 0
/** Send so many bytes from where it is asked to begin, and then hang up. */
const hangingUpAfter = (bytes, pause = 20) => (req, res) => {
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
  res.writeHead(from === 0 ? 200 : 206, { 'content-length': content.length - from, 'content-range': `bytes ${from}-${content.length - 1}/${content.length}` })
  res.write(content.subarray(from, from + bytes), () => { setTimeout(() => { res.destroy() }, pause) })
}
/** A model of one file, and what fetches it. */
const fetcherFor = (options = {}, file = {}) => {
  nth += 1
  asked = []
  const path = join(temp, `model-${nth}`, 'deep', 'file.onnx')
  const models = [{ id: 'turn', title: 'A model', files: [{ url, path, bytes: content.length, sha256, ...file }] }]
  const told = []
  const fetcher = new ModelFetcher({ models, downloadsDir: join(temp, `downloads-${nth}`), record: new FetchedRecord(temp), info: (message) => { told.push(message) }, pauses: [20, 20, 20], leastBytes: 20_000, ...options })
  const over = () => until(() => !['fetching', 'waiting'].includes(fetcher.states()[0].state), 'the end')
  return { fetcher, path, part: fetcher.partPath(models[0].files[0]), told, state: () => fetcher.states()[0], over }
}
const isRight = path => readFileSync(path).equals(content)

console.log('== 1. the list ==')
const places = { kokoroModelDir: 'C:\\m\\kokoro', kokoroDtype: 'fp32', turnModelPath: 'C:\\m\\turn.onnx', vadModelPath: 'C:\\m\\vad.onnx' }
await check('every file has a fixed revision, a size and a checksum, and lies where the parts look for it', () => {
  const files = talkModels(places).flatMap(model => model.files)
  same(files.length, 6)
  for (const { url: from, bytes, sha256: sum } of files) assert(/^https:\/\/(huggingface\.co|raw\.githubusercontent\.com)\/.+\/[0-9a-f]{40}\//.test(from) && bytes > 0 && /^[0-9a-f]{64}$/.test(sum), from)
  assert(files.some(({ path }) => path === `C:\\m\\kokoro\\onnx-community\\Kokoro-82M-v1.0-ONNX\\onnx\\model.onnx`), files.map(({ path }) => path).join())
  const whisper = whisperModels({ program: 'C:\\w\\w.exe', cudaProgram: 'C:\\c\\w.exe', modelsDir: 'C:\\m', downloadsDir: 'C:\\d' })
  same(whisper.map(({ id }) => id), ['listening', 'listening-large'])
  for (const { url: from, path, bytes, sha256: sum, unpacked } of whisper.flatMap(model => model.files)) {
    assert(/\/resolve\/[0-9a-f]{40}\/|\/releases\/download\/b\d+\//.test(from) && bytes > 0 && /^[0-9a-f]{64}$/.test(sum), from)
    same([path.endsWith('.zip'), path.startsWith('C:\\d\\')], [unpacked !== undefined, unpacked !== undefined], path)
  }
  same(talkModels({ ...places, turnModelPath: '' }).map(({ id }) => id), ['kokoro', 'vad'], 'without the one that is switched off')
})

console.log('== 2. fetching ==')
await check('nothing is asked for before it is told to', async () => {
  answer = whole
  const { state } = fetcherFor()
  await new Promise((resolve) => { setTimeout(resolve, 100) })
  same([state().state, state().got, asked], ['missing', 0, []])
})
await check('a file comes over another address, gets its name once it is whole, and is not fetched again', async () => {
  answer = inParts
  const { fetcher, path, part, state, over, told } = fetcherFor()
  fetcher.start()
  same(state().state, 'fetching')
  await over()
  same([state().state, state().got, isRight(path), existsSync(part)], ['there', content.length, true, false])
  same(told, ['A model: fetched and checked'])
  asked = []
  fetcher.start()
  await over()
  same(asked, [])
})
await check('after a break it goes on from where it was, as often as it has to', async () => {
  let times = 0
  answer = (req, res) => {
    times += 1
    if (times > 2) inParts(req, res)
    else hangingUpAfter(100_000, 30)(req, res)
  }
  const { fetcher, path, over } = fetcherFor()
  fetcher.start()
  await over()
  assert(isRight(path), 'it is not the file')
  same(asked.map(([, range]) => range).slice(0, 3), [undefined, 'bytes=100000-', 'bytes=200000-'])
})
await check('it does not give up after a few breaks as long as enough comes each time', async () => {
  let times = 0
  answer = (req, res) => {
    times += 1
    if (times > 8) inParts(req, res)
    else hangingUpAfter(20_000)(req, res)
  }
  const { fetcher, path, over } = fetcherFor()
  fetcher.start()
  await over()
  assert(isRight(path) && times > 8, `${times} times`)
})
await check('a server that sends next to nothing each time does not keep it going: given up after a few times, and what has come stays', async () => {
  for (const [bytes, leastBytes] of [[1, 20_000], [19_999, 20_000], [50_000, undefined]]) {
    answer = hangingUpAfter(bytes)
    const { fetcher, part, state, over } = fetcherFor(leastBytes === undefined ? { leastBytes: 1_000_000 } : { leastBytes })
    fetcher.start()
    await over()
    same([state().state, asked.length, statSync(part).size], ['failed', 4, 4 * bytes], `${bytes} each time`)
  }
})
await check('stopped, it keeps what has come, and goes on from there the next time', async () => {
  answer = (_req, res) => { res.writeHead(200, { 'content-length': content.length }).write(content.subarray(0, 120_000)) }
  const { fetcher, path, part, state } = fetcherFor()
  fetcher.start()
  await until(() => state().got === 120_000, 'the first part')
  await fetcher.stop()
  same([state().state, state().got, statSync(part).size, existsSync(path)], ['missing', 120_000, 120_000, false])
  answer = inParts
  asked = []
  fetcher.start()
  await until(() => state().state === 'there', 'the rest')
  assert(isRight(path) && asked[0][1] === 'bytes=120000-', JSON.stringify(asked))
})
await check('started again at the moment it was stopped, it goes on', async () => {
  answer = (_req, res) => { res.writeHead(200, { 'content-length': content.length }).write(content.subarray(0, 1000)) }
  const { fetcher, state, path } = fetcherFor()
  fetcher.start()
  await until(() => state().got === 1000, 'the first part')
  const stopped = fetcher.stop()
  answer = inParts
  fetcher.start()
  await stopped
  await until(() => state().state === 'there', 'the rest')
  assert(isRight(path))
})
await check('a server that gives no parts sends it from the beginning', async () => {
  answer = whole
  const { fetcher, path, part, over } = fetcherFor()
  mkdirSync(dirname(part), { recursive: true })
  writeFileSync(part, content.subarray(0, 5000))
  fetcher.start()
  await over()
  assert(isRight(path) && asked[0][1] === 'bytes=5000-')
})
await check('a wrong part of an earlier day is thrown away, and the file fetched anew', async () => {
  answer = inParts
  const { fetcher, path, part, over } = fetcherFor()
  mkdirSync(dirname(part), { recursive: true })
  writeFileSync(part, randomBytes(5000))
  fetcher.start()
  await over()
  assert(isRight(path))
})

console.log('== 3. what is not used ==')
for (const [what, file] of [['another content', { sha256: 'ab'.repeat(32) }], ['more than expected', { bytes: content.length - 1 }]]) {
  await check(`${what}: refused, and nothing of it is left`, async () => {
    answer = whole
    const { fetcher, path, part, state, over } = fetcherFor({}, file)
    fetcher.start()
    await over()
    same([state().state, existsSync(path), existsSync(part), asked.length], ['failed', false, false, 2])
    assert(state().error.length > 20, state().error)
  })
}
await check('what counts is what lies on the drive: a part that somebody changes while the rest comes is not used', async () => {
  answer = (req, res) => {
    res.writeHead(200, { 'content-length': content.length })
    // The first half has been written by the time it is changed.
    res.write(content.subarray(0, 150_000), () => { setTimeout(() => { change?.(); res.end(content.subarray(150_000)) }, 200) })
  }
  const { fetcher, path, part, state, over } = fetcherFor()
  let change = () => {
    const file = openSync(part, 'r+')
    writeSync(file, 'changed', 1000)
    closeSync(file)
  }
  fetcher.start()
  await over()
  same([state().state, existsSync(path), existsSync(part), asked.length], ['failed', false, false, 2])
  // Once nobody is at it any more, it is fetched anew.
  change = undefined
  fetcher.start()
  await over()
  assert(isRight(path))
})
await check('a safe address is only left for another safe one', async () => {
  const real = globalThis.fetch
  const [to, seen] = [[], []]
  globalThis.fetch = (address, options) => {
    seen.push([String(address), options.headers.Range])
    const next = to.shift()
    return Promise.resolve(next === undefined ? new Response(content) : new Response(null, { status: 302, headers: { location: next } }))
  }
  try {
    const from = 'https://files.example/a/file'
    for (const location of [url, 'http://localhost:9/x', 'http://files.example/a/file', 'http:\\\\127.0.0.1\\x', 'file:///C:/Windows/win.ini', 'data:,x', 'ftp://files.example/x', 'https://']) {
      to.splice(0, to.length, 'https://other.example/file', location)
      seen.length = 0
      const { fetcher, path, state, over } = fetcherFor({}, { url: from })
      fetcher.start()
      await over()
      same([state().state, state().error, existsSync(path)], ['failed', 'files.example sent on to an address that is not safe, so nothing was fetched from there.', false], location)
      same(seen.map(([address]) => address), [from, 'https://other.example/file'], location)
    }
    // To another safe one it goes, also when only the path is given, and from there on.
    to.splice(0, to.length, 'https://other.example/b/file?x=1', '../c/file')
    seen.length = 0
    const good = fetcherFor({}, { url: from })
    good.fetcher.start()
    await good.over()
    same([isRight(good.path), seen.map(([address]) => address)], [true, [from, 'https://other.example/b/file?x=1', 'https://other.example/c/file']])
    // In a ring it ends as well.
    to.push(...Array.from({ length: 100 }, () => from))
    seen.length = 0
    const ring = fetcherFor({}, { url: from })
    ring.fetcher.start()
    await ring.over()
    same([ring.state().state, seen.length], ['failed', 11])
  } finally {
    globalThis.fetch = real
  }
})
await check('a refusal is told at once, a fault that may pass after a few attempts, and another start tries again', async () => {
  answer = (_req, res) => { res.writeHead(404).end() }
  const gone = fetcherFor()
  gone.fetcher.start()
  await gone.over()
  same([gone.state().state, asked.length, gone.state().error.includes('404')], ['failed', 1, true])
  answer = (_req, res) => { res.writeHead(503).end() }
  const busy = fetcherFor()
  busy.fetcher.start()
  await busy.over()
  same([busy.state().state, asked.length, busy.state().error.includes('503')], ['failed', 4, true])
  // One that has failed does not begin again by itself.
  await new Promise((resolve) => { setTimeout(resolve, 300) })
  same([busy.state().state, asked.length], ['failed', 4])
  answer = whole
  busy.fetcher.start()
  await busy.over()
  same([busy.state().state, busy.state().error], ['there', undefined])
})
await check('a server that falls silent is given up after a while', async () => {
  answer = (_req, res) => { res.writeHead(200).write('x') }
  const { fetcher, state, over } = fetcherFor({ stallMs: 100, pauses: [] })
  fetcher.start()
  await over()
  assert(state().state === 'failed' && state().error.includes('has sent nothing'), state().error)
})
await check('a server that is not there is told in plain words, and the log has the reason', async () => {
  const gone = createServer()
  await new Promise((resolve) => { gone.listen(0, '127.0.0.1', resolve) })
  const { port } = gone.address()
  await new Promise((resolve) => { gone.close(resolve) })
  const { fetcher, state, over, told } = fetcherFor({ pauses: [] }, { url: `http://127.0.0.1:${port}/file` })
  fetcher.start()
  await over()
  same(state().error, `127.0.0.1:${port} could not be reached.`)
  assert(told[0].includes('ECONNREFUSED'), told.join())
})
await check('a drive without room is told with the numbers, and nothing is asked for', async () => {
  const { fetcher, state, over } = fetcherFor({}, { bytes: 9e15 })
  assert(/ has .+ free, and 9000000\.1 GB are needed\.$/.test(await fetcher.shortage(['turn'])), await fetcher.shortage(['turn']))
  fetcher.start()
  await over()
  same([state().state, state().error, asked], ['failed', await fetcher.shortage(['turn']), []])
  same([fetcher.roomFor([{ path: join(temp, 'none'), bytes: 1000, sha256 }]) > 1000, fetcher.roomFor([{ path: import.meta.filename, bytes: 1000, sha256 }]), sizeText(1), sizeText(9_168_428), sizeText(1_624_555_275)], [true, 0, '1 MB', '10 MB', '1.6 GB'])
})
await check('with archives: the most that is there at one time counts, not the sum of all', () => {
  const { fetcher } = fetcherFor()
  const [zip, model] = [{ path: join(temp, 'a.zip'), bytes: 700, sha256, unpacked: { program: join(temp, 'a', 'a.exe'), bytes: 1300 } }, { path: join(temp, 'b.bin'), bytes: 1600, sha256 }]
  const spare = fetcher.roomFor([{ path: join(temp, 'c'), bytes: 1, sha256 }]) - 1
  same([[zip], [zip, model], [model, zip]].map(files => fetcher.roomFor(files) - spare), [2000, 2900, 3600])
})

console.log('== 4. the routes of the voice, without any model on this PC ==')
/** The voice with its routes, whose models are to lie in a folder that is not there. */
const voiceWith = () => {
  const routes = new Map()
  const undo = []
  const logs = []
  const dir = join(temp, 'empty')
  voice.apply({
    logger: { info: (line) => { logs.push(line) }, warn: (line) => { logs.push(line) } },
    effect: (start) => { undo.push(start()) },
    webServer: { register: (route) => { routes.set(route.path, route.handler); return () => routes.delete(route.path) } },
  }, new voice.Config({ whisperUrl: '', kokoroModelDir: join(dir, 'kokoro'), turnModelPath: join(dir, 'turn.onnx'), vadModelPath: join(dir, 'vad.onnx'), statsPath: join(dir, 'stats.json') }))
  const app = createServer((req, res) => { void routes.get(req.url)(req, res) })
  return new Promise((resolve) => {
    app.listen(0, '127.0.0.1', () => {
      const ask = async (path, init) => {
        const response = await fetch(`http://127.0.0.1:${app.address().port}${path}`, init)
        return { status: response.status, body: await response.json() }
      }
      resolve({ ask, logs, dir, close: async () => { for (const one of undo.reverse()) await one(); app.closeAllConnections(); app.close() } })
    })
  })
}
await check('the status says what is missing, starts nothing and fetches nothing, however often it is asked', async () => {
  const { ask, logs, dir, close } = await voiceWith()
  for (let times = 0; times < 3; times += 1) {
    same((await ask('/voice/status')).body, { stt: false, tts: false, voices: [], ttsVoice: 'af_heart', turn: false, adpcm: true, missing: ['kokoro', 'turn', 'vad'] })
  }
  const spoken = await ask('/voice/tts', { method: 'POST', body: '{"text":"hello"}' })
  assert(spoken.status === 503 && spoken.body.error.includes('not on this PC'), JSON.stringify(spoken))
  same((await ask('/voice/stt', { method: 'POST', body: 'x' })).status, 502)
  assert(!existsSync(dir), 'something was written')
  same(logs.filter(line => /ready|failed/.test(line)), [])
  await close()
})
await check('a model that has come meanwhile is there without starting the app again', async () => {
  const { ask, dir, close } = await voiceWith()
  same((await ask('/voice/status')).body.missing.length, 3)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'vad.onnx'), 'x')
  same((await ask('/voice/status')).body.missing, ['kokoro', 'turn'])
  assert(isModelThere({ files: [{ path: join(dir, 'vad.onnx') }] }))
  await close()
})
server.closeAllConnections()
server.close()
await finish()
