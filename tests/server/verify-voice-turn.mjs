// Checks of POST /voice/turn, of the model behind it and of `turn` in /voice/status.
//
// The contract and the queue are checked over real HTTP with a stand-in for the model.
// The rest uses the real one: a file that is missing or is no model, and apply() itself with
// Kokoro at work beside it. What needs a model that is not on this PC is skipped, and says so.
import { Agent, createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { kokoro, turnModel } from './fixtures/models.mjs'

const voice = await import('../../server/voice/voice.ts')
const { loadSmartTurn, TURN_MAX_BYTES, TurnModel } = await import('../../server/voice/turn-model.ts')
const { logMel } = await import('../../server/voice/log-mel.ts')
const temp = mkdtempSync(join(tmpdir(), 'voice-turn-'))

let failures = 0
let passes = 0
let skips = 0
const check = async (label, fn) => {
  try {
    await fn()
    passes += 1
    console.log(`  PASS  ${label}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error}`)
  }
}
/** Say that a check cannot run here. */
const skip = async (label) => {
  skips += 1
  console.log(`  SKIP  ${label}`)
}
const assert = (cond, message) => { if (!cond) throw new Error(message ?? 'not so') }
const same = (got, want, what = '') => { assert(JSON.stringify(got) === JSON.stringify(want), `${what} got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
const sleep = ms => new Promise((resolve) => { setTimeout(resolve, ms) })
const silence = () => new Int16Array(TURN_MAX_BYTES / 2)
const bytes = samples => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)

/** A stand-in for the model, whose runs end when the check says so. */
const standIn = (answer = async () => 0.5) => {
  const seen = { loads: 0, heard: [], running: 0, most: 0, releases: 0 }
  const load = async () => {
    seen.loads += 1
    return {
      score: async (speech) => {
        seen.heard.push(speech)
        seen.running += 1
        seen.most = Math.max(seen.most, seen.running)
        try {
          return await answer(speech, seen.heard.length)
        } finally {
          seen.running -= 1
        }
      },
      release: async () => { assert(seen.running === 0, 'released during a run'); seen.releases += 1 },
    }
  }
  return { seen, load }
}
const modelWith = (options) => {
  const lines = { info: [], warn: [] }
  const model = new TurnModel({ modelPath: 'stand-in', info: line => lines.info.push(line), warn: line => lines.warn.push(line), ...options })
  return { model, lines }
}

/** Serve handlers by path on a free port of this PC. */
const serve = async (routes) => {
  const server = createServer((req, res) => {
    const handler = routes.get(new URL(req.url, 'http://x').pathname)
    if (handler === undefined) { res.writeHead(404).end(); return }
    Promise.resolve(handler(req, res)).catch(() => { res.destroy() })
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address()
  const ask = async (body, { path = '/voice/turn', method = 'POST' } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, body, headers: { 'content-type': 'application/octet-stream' } })
    return { status: response.status, type: response.headers.get('content-type'), body: await response.json() }
  }
  return { port, ask, close: () => { server.close(); server.closeAllConnections() } }
}
const servedBy = async (model) => {
  const outcomes = []
  return { outcomes, ...await serve(new Map([['/voice/turn', voice.turnHandler(model, (outcome) => { outcomes.push(outcome) })]])) }
}

console.log('== 1. the contract, with a stand-in ==')
{
  const { seen, load } = standIn(async (speech) => speech[0] === 7 ? NaN : speech[0] === 8 ? 1.5 : speech[0] === 9 ? Promise.reject(new Error('no memory')) : 0.875)
  const { model } = modelWith({ load })
  await model.start()
  const app = await servedBy(model)
  await check('speech is answered 200 { p, ms }, and the model hears exactly its samples', async () => {
    const answer = await app.ask(Buffer.from([0x01, 0x00, 0xff, 0xff, 0x00, 0x80, 0xff, 0x7f]))
    same([answer.status, answer.type, Object.keys(answer.body), answer.body.p], [200, 'application/json', ['p', 'ms'], 0.875])
    assert(Number.isInteger(answer.body.ms) && answer.body.ms >= 0, JSON.stringify(answer.body))
    same([...seen.heard.at(-1)], [1, -1, -32768, 32767])
    same(app.outcomes, [{ ok: true, ms: answer.body.ms }])
  })
  await check('8 s to the byte is taken; two bytes more, an empty body and an odd one are 400 and never reach the model', async () => {
    same((await app.ask(Buffer.alloc(TURN_MAX_BYTES))).status, 200)
    same([TURN_MAX_BYTES, seen.heard.at(-1).length], [256_000, 128_000])
    const before = [seen.heard.length, app.outcomes.length]
    for (const length of [TURN_MAX_BYTES + 2, 0, 1, 4001]) {
      const answer = await app.ask(Buffer.alloc(length))
      same([answer.status, typeof answer.body.error], [400, 'string'], `${length} bytes`)
    }
    same([seen.heard.length, app.outcomes.length], before)
  })
  await check('a body far too long is 400 each time, and its connection goes on working', async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const send = body => new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: app.port, method: 'POST', path: '/voice/turn', agent }, (res) => { res.resume(); res.on('end', () => { resolve([res.statusCode, req.reusedSocket]) }) })
      req.on('error', reject)
      req.end(body)
    })
    same([await send(Buffer.alloc(8_000_000)), await send(Buffer.alloc(8_000_000)), await send(Buffer.alloc(3200))], [[400, false], [400, true], [200, true]])
    agent.destroy()
  })
  await check('one that does not say how long it is, is refused at the same length', async () => {
    const send = count => new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: app.port, method: 'POST', path: '/voice/turn', headers: { 'transfer-encoding': 'chunked' }, agent: false }, (res) => { res.resume(); resolve(res.statusCode) })
      req.on('error', reject)
      for (let at = 0; at < count; at += 1) req.write(Buffer.alloc(32_000))
      req.end()
    })
    same([await send(8), await send(9)], [200, 400])
  })
  await check('another method is 405', async () => {
    const answer = await app.ask(undefined, { method: 'GET' })
    same([answer.status, answer.body.error], [405, 'voice: use POST /voice/turn'])
  })
  await check('a run that fails, or answers no number from 0 to 1, is 500, and the next question is answered', async () => {
    app.outcomes.length = 0
    for (const first of [9, 7, 8]) same((await app.ask(bytes(new Int16Array([first, 0])))).status, 500, `${first}`)
    same((await app.ask(bytes(new Int16Array([1])))).status, 200)
    same(app.outcomes.map(one => one.ok), [false, false, false, true])
  })
  app.close()
  await model.dispose()
}

console.log('== 2. no model, a late one, and the end ==')
await check('a missing file: one warning that names it, not ready, every question 503, and no second try', async () => {
  const path = join(temp, 'not-there.onnx')
  const { model, lines } = modelWith({ modelPath: path })
  const app = await servedBy(model)
  same((await app.ask(Buffer.alloc(3200))).status, 503, 'while it is being tried')
  await model.start()
  for (let n = 0; n < 3; n += 1) { await model.start(); same((await app.ask(Buffer.alloc(3200))).status, 503) }
  same([model.isReady, lines.warn.length, lines.info.length], [false, 1, 0])
  assert(lines.warn[0].includes(path), lines.warn[0])
  console.log(`        ${lines.warn[0]}`)
  app.close()
  await model.dispose()
})
await check('a file that is no model: the same', async () => {
  const path = join(temp, 'broken.onnx')
  writeFileSync(path, 'this is no model')
  const { model, lines } = modelWith({ modelPath: path })
  await model.start()
  same([model.isReady, lines.warn.length, (await model.ask(Buffer.alloc(2))).status], [false, 1, 503])
  await model.dispose()
})
await check('an empty path switches it off without a word, and nothing is loaded', async () => {
  const { seen, load } = standIn()
  const { model, lines } = modelWith({ modelPath: '', load })
  await model.start()
  same([(await model.ask(Buffer.alloc(2))).status, model.isReady, seen.loads, lines], [503, false, 0, { info: [], warn: [] }])
  await model.dispose()
})
await check('while it loads a question is 503; it is loaded once, and answers from then on', async () => {
  const { seen, load } = standIn()
  let arrive
  const arrival = new Promise((resolve) => { arrive = resolve })
  const { model, lines } = modelWith({ load: async () => { const scorer = await load(); await arrival; return scorer } })
  const early = await model.ask(Buffer.alloc(2))
  same([early.status, early.error, model.isReady], [503, 'voice: the turn model is still loading', false])
  const starts = [model.start(), model.start()]
  arrive()
  await Promise.all(starts)
  same([(await model.ask(Buffer.alloc(2))).ok, model.isReady, seen.loads, lines.info.length, lines.warn.length], [true, true, 1, 1, 0])
  await model.dispose()
  same([seen.releases, model.isReady, (await model.ask(Buffer.alloc(2))).status], [1, false, 503])
  await model.dispose()
  same(seen.releases, 1, 'a second end')
})
await check('the end during the load releases what arrives; during a run it waits for that, and refuses what waited', async () => {
  const late = standIn()
  let arrive
  const { model, lines } = modelWith({ load: () => new Promise((resolve) => { arrive = async () => { resolve(await late.load()) } }) })
  const loading = model.start()
  await model.dispose()
  await arrive()
  await loading
  same([late.seen.releases, model.isReady, lines.warn.length], [1, false, 0])

  const busy = standIn(async () => { await sleep(40); return 0.5 })
  const second = modelWith({ load: busy.load }).model
  await second.start()
  const asked = [second.ask(Buffer.alloc(2)), second.ask(Buffer.alloc(2))]
  await sleep(5)
  await second.dispose()
  same((await Promise.all(asked)).map(answer => answer.status ?? 200), [200, 503])
  same([busy.seen.releases, busy.seen.heard.length], [1, 1])
})

console.log('== 3. questions at once ==')
await check('one run at a time, and one question that waits: a newer one takes its place, which is 409', async () => {
  let release
  const held = new Promise((resolve) => { release = resolve })
  const { seen, load } = standIn(async (speech) => { await held; return speech[0] / 10 })
  const { model } = modelWith({ load })
  await model.start()
  const app = await servedBy(model)
  const ask = mark => app.ask(bytes(new Int16Array([mark])))
  const first = ask(1)
  while (seen.heard.length === 0) await sleep(5)
  // Each of these is answered while the first still runs, by the arrival of the next.
  const second = ask(2)
  await sleep(100)
  const third = ask(3)
  same((await second).status, 409)
  const fourth = ask(4)
  same((await third).status, 409)
  release()
  const answers = [await first, await fourth]
  same(answers.map(answer => [answer.status, answer.body.p]), [[200, 0.1], [200, 0.4]])
  same([seen.most, seen.heard.map(speech => speech[0])], [1, [1, 4]])
  same(app.outcomes.map(one => one.ok), [false, false, true, true])
  same((await ask(5)).status, 200, 'afterwards')
  app.close()
  await model.dispose()
})
await check('the newest question waits for one run at most, and its `ms` says so', async () => {
  const { load } = standIn(async () => { await sleep(100); return 0.5 })
  const { model } = modelWith({ load })
  await model.start()
  const answers = await Promise.all([1, 2, 3, 4, 5].map(() => model.ask(Buffer.alloc(2))))
  same(answers.map(answer => answer.status ?? 200), [200, 409, 409, 409, 200])
  assert(answers[4].ms >= 190 && answers[4].ms < 280, `${answers[4].ms} ms`)
  await model.dispose()
})

console.log('== 4. the routes, with the real model beside Kokoro ==')
/** Run apply() against a stand-in for the app, and serve its routes. */
const applied = async (config) => {
  const routes = new Map()
  const disposers = []
  const logs = { info: [], warn: [] }
  voice.apply({
    logger: { info: line => logs.info.push(line), warn: line => logs.warn.push(line), error: line => logs.warn.push(line), debug: () => {} },
    effect: (factory) => { disposers.push(factory()) },
    webServer: { register: (route) => { routes.set(route.path, route.handler); return () => { routes.delete(route.path) } } },
  }, new voice.Config({ whisperUrl: 'http://127.0.0.1:9', ...config }))
  const app = await serve(routes)
  const status = async () => (await app.ask(undefined, { path: '/voice/status', method: 'GET' })).body
  return { ...app, logs, status, dispose: () => { for (const disposer of disposers.reverse()) disposer(); app.close() } }
}
const kokoroIsOver = app => app.logs.info.some(line => /Kokoro (ready|load failed)/.test(line))
await (kokoro === undefined || turnModel === undefined ? skip : check)('nothing is loaded at the start; the first status answer already says turn: true; both models then work on one thread', async () => {
  const statsPath = join(temp, 'on', 'stats.json')
  const app = await applied({ kokoroDtype: kokoro.dtype, statsPath })
  await sleep(100)
  assert(!app.logs.info.some(line => /ready/.test(line)), app.logs.info.join('; '))
  const first = await app.status()
  same([first.turn, app.logs.warn], [true, []])
  const question = await app.ask(bytes(silence()))
  same([question.status, question.body.p >= 0 && question.body.p <= 1], [200, true])
  for (let n = 0; n < 200 && !kokoroIsOver(app); n += 1) await sleep(100)
  const spoken = fetch(`http://127.0.0.1:${app.port}/voice/tts`, { method: 'POST', body: JSON.stringify({ text: 'The app is listening.' }) })
  const meanwhile = await app.ask(bytes(silence()))
  const wav = await spoken
  same([wav.status, meanwhile.status, meanwhile.body.p], [200, 200, question.body.p])
  assert((await wav.arrayBuffer()).byteLength > 10_000)
  const { totals } = (await app.ask(undefined, { path: '/voice/stats', method: 'GET' })).body
  same([totals.turn.requests, totals.turn.errors, totals.turn.ms], [2, 0, question.body.ms + meanwhile.body.ms])
  app.dispose()
  await sleep(200)
  const stored = Object.values(JSON.parse(readFileSync(statsPath, 'utf8')))
  same(stored.map(day => day.turn), [totals.turn])
  same(readdirSync(join(temp, 'on')), ['stats.json'], 'no audio is written')
  assert(![...app.logs.info, ...app.logs.warn].some(line => line.length > 400), 'no audio is logged')
})
await check('without the file: turn: false, 503, one warning over many calls, and the rest goes on', async () => {
  const app = await applied({ kokoroModelDir: join(temp, 'no-kokoro'), turnModelPath: join(temp, 'gone.onnx'), statsPath: join(temp, 'off', 'stats.json') })
  same((await app.ask(Buffer.alloc(3200))).status, 503)
  same((await app.status()).missing.slice(0, 2), ['kokoro', 'turn'])
  for (let n = 0; n < 50 && app.logs.warn.length === 0; n += 1) await sleep(50)
  for (let n = 0; n < 4; n += 1) same((await app.ask(Buffer.alloc(3200))).status, 503)
  same(app.logs.warn.length, 1)
  const { totals } = (await app.ask(undefined, { path: '/voice/stats', method: 'GET' })).body
  same(totals.turn, { requests: 0, ms: 0, errors: 5 })
  same((await app.ask(Buffer.alloc(200), { path: '/voice/stt' })).status, 502, 'hearing still answers')
  app.dispose()
})
await (kokoro === undefined ? skip : check)('without the file /voice/status answers, with turn: false', async () => {
  const app = await applied({ kokoroDtype: kokoro.dtype, turnModelPath: join(temp, 'gone.onnx'), statsPath: join(temp, 'off2', 'stats.json') })
  const { turn, voices, ttsVoice } = await app.status()
  same([turn, Array.isArray(voices), ttsVoice, app.logs.warn.length], [false, true, 'af_heart', 1])
  await app.status()
  same(app.logs.warn.length, 1)
  for (let n = 0; n < 200 && !kokoroIsOver(app); n += 1) await sleep(100)
  assert(app.logs.info.some(line => line.includes('Kokoro ready')), app.logs.info.join('; '))
  app.dispose()
})

console.log('== 5. the features, and the time the real model takes ==')
await check('the features are 80 bands of 800 frames, the same for more than 8 s as for the last 8, and finite for silence', () => {
  const noise = Int16Array.from({ length: 140_000 }, (_, at) => Math.round(9000 * Math.sin(at * at / 90_000)))
  const mel = logMel(noise)
  same(mel.length, 80 * 800)
  assert(logMel(noise.subarray(12_000)).every((value, at) => value === mel[at]), 'only the last 8 s count')
  assert(logMel(silence()).every(Number.isFinite) && logMel(new Int16Array(1)).every(Number.isFinite))
})
const quarter = (list, share) => list.sort((a, b) => a - b)[Math.floor(share * (list.length - 1))].toFixed(0)
await (turnModel === undefined ? skip : check)('the real model answers from 0 to 1, always the same for the same sound', async () => {
  const real = await loadSmartTurn(turnModel)
  const hum = Int16Array.from({ length: 48_000 }, (_, at) => Math.round(6000 * Math.sin(at / 20) * Math.sin(at / 3000)))
  const scores = [await real.score(hum), await real.score(silence()), await real.score(hum)]
  assert(scores.every(score => score >= 0 && score <= 1) && scores[0] === scores[2], scores.join(' '))
  await real.release()
})
await (turnModel === undefined ? skip : check)('a question takes about 50 ms, and the first no longer than the others', async () => {
  const { model } = modelWith({ modelPath: turnModel })
  await model.start()
  const times = []
  for (let n = 0; n < 40; n += 1) { times.push((await model.ask(bytes(silence()))).ms); await sleep(20) }
  const [first] = times
  console.log(`        first ${first} ms, p50 ${quarter(times, 0.5)}, p95 ${quarter(times, 0.95)} ms`)
  // Wide limits: the PC may be busy with something else.
  assert(Number(quarter(times, 0.5)) < 150 && first < 3 * Number(quarter(times, 0.5)) + 20, `first ${first}, ${times.join(' ')}`)
  await model.dispose()
})

rmSync(temp, { recursive: true, force: true })
console.log(`\n${passes} passed, ${failures} failed${skips === 0 ? '' : `, ${skips} skipped`}`)
console.log(failures === 0 ? 'ALL CHECKS PASSED' : 'CHECKS FAILED')
process.exit(failures === 0 ? 0 : 1)
