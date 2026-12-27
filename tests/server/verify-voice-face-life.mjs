// Checks of what the page moves a face by (`server/avatar/life.ts` and its routes), fully offline: no WSL, no
// model, no network. apply() runs behind a real loopback HTTP server on a throwaway folder of faces; the program in
// WSL is a fake that writes the files as `avatar-engine/life/make.py` does.
//
// Whether what is in those files is right cannot be told from here: `avatar-engine/life/verify.py` and a browser do that.
// The one thing besides files that moves a face is its voice; that the page can measure what the voices send is seen here
// as well, because the two sides are written apart.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import os, { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { ENGINE_DIR } from '../../server/host/places.ts'

/** How much of 64 GB is in use on the computer of a check; when nothing is said, it is the one this runs on. */
let usedGb
const { freemem, totalmem } = os
os.totalmem = () => usedGb === undefined ? totalmem() : 64 * 2 ** 30
os.freemem = () => usedGb === undefined ? freemem() : (64 - usedGb) * 2 ** 30
syncBuiltinESMExports()
/** Waiting times that are shorter while a check says so. */
const shorter = new Map()
const { setTimeout: later } = globalThis
globalThis.setTimeout = (work, ms, ...more) => later(work, shorter.get(ms) ?? ms, ...more)

const avatars = await import('../../server/avatar/voice-face.ts')
const avatar = await import('../../server/avatar/voice-avatar.ts')
const { EngineGate } = await import('../../server/avatar/engine-gate.ts')

let [passes, failures] = [0, 0]
const loaded = []
const check = async (label, fn) => {
  try {
    try { await fn() } finally { for (const one of loaded.splice(0)) await one.dispose() }
    passes += 1
    console.log(`  PASS  ${label}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error}`)
  }
}
const assert = (cond, message) => { if (!cond) throw new Error(message ?? 'assertion failed') }
const same = (actual, expected, what = '') => {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
  assert(a === b, `${what}\n          got  ${a}\n          want ${b}`)
}
const until = async (label, read, ms = 4000) => {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(5)
  }
}

const [ONE, TWO, STILL] = ['aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'cccccccccccc']
const windows = path => `${path[5].toUpperCase()}:/${path.slice(7)}`
const life = (clip, more = {}) => JSON.stringify({ format: 1, clip, frames: 3, ...more })
/** A prepared face: a clip of so many bytes, or a single picture. */
function face(folder, clip) {
  mkdirSync(join(folder, 'baked'), { recursive: true })
  writeFileSync(join(folder, 'face.json'), JSON.stringify({ kind: clip === undefined ? 'image' : 'video', width: 640, height: 640, frames: clip === undefined ? 1 : 3 }))
  writeFileSync(join(folder, 'picture.jpg'), 'picture')
  if (clip === undefined) return
  writeFileSync(join(folder, 'idle.webm'), 'clip')
  writeFileSync(join(folder, 'baked', 'clip.npz'), Buffer.alloc(clip))
}

/**
 * The avatars' part of the server on a folder with two clips and a single picture.
 * `how` is what comes of a look: `good`, `missing`, `dies`, `cannot` for a clip that is no good, `fails` for anything else,
 * `hangs`, or `deaf` for one that hangs and does not end with its stdin either.
 */
async function rig({ how = 'good', ms = 5, lifeAfterMs = 20, maxMemoryGb = 4096, prepare, gate } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'voice-face-life-'))
  face(join(dir, ONE), 100)
  face(join(dir, TWO), 200)
  face(join(dir, STILL))
  prepare?.(dir)
  const routes = new Map()
  const cleanups = []
  const logs = []
  const manner = { how, ms }
  const looks = []
  const spawn = (spec) => {
    const script = spec.argv.at(-1)
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let end
    const done = new Promise((resolve) => { end = code => resolve({ exitCode: code }) })
    const handle = { pid: 1, stdin, stdout, done, collected: { stderr: { readFrom: () => ({ text: 'Traceback' }) } }, terminate: () => finish(null) }
    const look = { script, over: false, stopped: false }
    const finish = (code) => { look.over = true; end(code) }
    if (!script.includes('/life/make.py')) { stdin.on('end', () => end(0)); stdin.resume(); return handle }
    look.folder = windows(/--face '?([^' ]+)'?/.exec(script)[1])
    looks.push(look)
    const { how } = manner
    stdin.resume()
    stdin.on('end', () => { if (!look.over) { look.stopped = true; if (how !== 'deaf') finish(1) } })
    setTimeout(() => {
      if (look.over || how === 'hangs' || how === 'deaf') return
      if (how === 'missing') { finish(47); return }
      if (how === 'dies') { finish(137); return }
      if (how === 'cannot') { stdout.write('{"type":"error","about":"clip","message":"The points jump about."}\n'); setTimeout(finish, 2, 1); return }
      if (how === 'fails') { stdout.write('{"type":"error","message":"No space left on device"}\n'); setTimeout(finish, 2, 1); return }
      mkdirSync(join(look.folder, 'life'), { recursive: true })
      writeFileSync(join(look.folder, 'life', 'depth.png'), 'depth')
      writeFileSync(join(look.folder, 'life', 'life.json'), life(readFileSync(join(look.folder, 'baked', 'clip.npz')).length, { made: true }))
      stdout.write('something of a library\n{"type":"done","eyes":true,"why":""}\n')
      setTimeout(finish, 2, 0)
    }, manner.ms)
    return handle
  }
  const ctx = {
    logger: { info: line => logs.push(line), warn: line => logs.push(line) },
    subprocess: { spawn },
    webServer: { register: (route) => { routes.set(route.path, route.handler); return () => routes.delete(route.path) } },
    effect: (fn) => { cleanups.push(fn()) },
  }
  avatars.apply(ctx, { ...avatars.Config({}), facesDir: dir, maxMemoryGb, lifeAfterMs, leaveGraceMs: 20, stopGraceMs: 50 }, undefined, gate)
  const server = createServer((req, res) => { void routes.get(new URL(req.url, 'http://x').pathname)?.(req, res) })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const base = `http://127.0.0.1:${server.address().port}`
  const self = {
    dir, looks, logs, manner,
    get: path => fetch(`${base}${path}`),
    post: (path, body) => fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body) }),
    upload: body => fetch(`${base}/voice-face/faces?generated=yes`, { method: 'POST', body }),
    live: async () => (await (await fetch(`${base}/voice-face/status`)).json()).faces.filter(one => one.life === true).map(one => one.id).sort(),
    /** Listen as a page does; tells what the last state said of its face. */
    stream: async () => {
      const stop = new AbortController()
      const { body } = await fetch(`${base}/voice-face/stream`, { signal: stop.signal })
      let text = ''
      void (async () => { for await (const chunk of body) text += Buffer.from(chunk).toString('latin1') })().catch(() => undefined)
      return { close: () => stop.abort(), text: () => text }
    },
    dispose: async () => {
      server.closeAllConnections()
      for (const cleanup of cleanups.reverse()) await cleanup?.()
      await new Promise((resolve) => { server.close(resolve) })
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
  }
  loaded.push(self)
  return self
}

await check('a face is looked at in the background, one after the other, and then says so', async () => {
  const { looks, live, get } = await rig({ lifeAfterMs: 150 })
  same(await live(), [])
  same((await get(`/voice-face/file?id=${ONE}&name=life`)).status, 404)
  await until('both', async () => (await live()).length === 2)
  same(await live(), [ONE, TWO])
  await sleep(400)
  same(looks.length, 2, 'each once, and never a single picture')
  const about = await get(`/voice-face/file?id=${ONE}&name=life`)
  same([about.status, about.headers.get('content-type'), (await about.json()).clip], [200, 'application/json', 100])
  const depth = await get(`/voice-face/file?id=${ONE}&name=depth`)
  same([depth.status, depth.headers.get('content-type'), await depth.text()], [200, 'image/png', 'depth'])
})

await check('it runs behind everything else, on the processor, without a network, and not without its parts', async () => {
  const { looks } = await rig()
  const { script } = await until('one', () => looks[0])
  // Bash reads `$HOME`, and nothing else in the paths.
  const root = `"$HOME"/${ENGINE_DIR.slice(2)}`
  for (const part of ['--net', 'nice -n 19', `${root}/ditto/env/bin/python`, '/avatar-engine/life/make.py', `--root ${root}`, '|| exit 47', `${root}/life/depth.onnx`]) {
    assert(script.replaceAll('\'', '').includes(part), `${part} is not in ${script}`)
  }
})

await check('what was made of another clip, or in another version, does not count and is made anew', async () => {
  const { live, looks, get } = await rig({
    prepare: (dir) => {
      for (const [id, text] of [[ONE, life(99)], [TWO, JSON.stringify({ format: 2, clip: 200 })]]) {
        mkdirSync(join(dir, id, 'life'))
        writeFileSync(join(dir, id, 'life', 'life.json'), text)
        writeFileSync(join(dir, id, 'life', 'depth.png'), 'old')
      }
    },
  })
  same(await live(), [])
  same((await get(`/voice-face/file?id=${ONE}&name=depth`)).status, 404)
  await until('both', async () => (await live()).length === 2)
  same(looks.length, 2)
})

await check('what is there already is not made again, and is that of the clip when the face has one of its own', async () => {
  const { live, looks, dir } = await rig({
    prepare: (dir) => {
      face(join(dir, STILL, 'clip'), 300)
      writeFileSync(join(dir, STILL, 'clip', 'used'), '')
      for (const [folder, clip] of [[join(dir, ONE), 100], [join(dir, TWO), 200], [join(dir, STILL, 'clip'), 300]]) {
        mkdirSync(join(folder, 'life'))
        writeFileSync(join(folder, 'life', 'life.json'), life(clip))
      }
    },
  })
  same(await live(), [ONE, TWO, STILL])
  await sleep(80)
  same(looks.length, 0)
  // The clip is replaced.
  writeFileSync(join(dir, ONE, 'baked', 'clip.npz'), Buffer.alloc(101))
  same(await live(), [TWO, STILL])
})

await check('a page is told as soon as it is there', async () => {
  const page = await rig({ ms: 60, lifeAfterMs: 5 })
  await page.post('/voice-face/select', { id: ONE })
  await until('the first', async () => (await page.live()).includes(ONE))
  const stream = await page.stream()
  await until('the state', () => stream.text().includes(`"life":true`))
  stream.close()
})

await check('it waits while a page has the face, gives way to one, and goes on after it', async () => {
  const { looks, stream, live } = await rig({ ms: 100, lifeAfterMs: 30 })
  await until('the first', () => looks[0])
  const page = await stream()
  await until('its end', () => looks[0].stopped)
  await sleep(150)
  same(looks.length, 1, 'nothing while the page is there')
  same(await live(), [])
  page.close()
  await until('both', async () => (await live()).length === 2)
})

await check('one under way gives way to a voice without a face, which nobody tells of, and is made after it', async () => {
  let talking = false
  const forget = avatar.provideTalking(() => talking)
  try {
    const { looks, manner, live } = await rig({ ms: 1_000 })
    await until('the first', () => looks[0])
    talking = true
    await until('its end', () => looks[0].stopped, 500)
    await sleep(100)
    same(looks.length, 1, 'nothing while somebody talks')
    manner.ms = 5
    talking = false
    await until('both', async () => (await live()).length === 2)
  } finally {
    forget()
  }
})

await check('one under way gives way to a new face that is prepared', async () => {
  const { looks, upload, get } = await rig({ ms: 1_000 })
  await until('the first', () => looks[0])
  same((await upload(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]))).status, 202)
  await until('its end', () => looks[0].stopped, 500)
  assert((await (await get('/voice-face/status')).json()).preparing !== null)
})

await check('one under way gives way when memory runs out, but not for what it takes itself', async () => {
  try {
    usedGb = 54
    const { looks, manner, live } = await rig({ ms: 1_000, maxMemoryGb: 59 })
    await until('the first', () => looks[0])
    // Its own 2 GB are in there now. Were they asked for once more, it would be ended and begun for ever.
    usedGb = 58
    await sleep(150)
    same([looks.length, looks[0].stopped], [1, false], 'with room for itself')
    usedGb = 60
    await until('its end', () => looks[0].stopped, 500)
    usedGb = 58
    await sleep(100)
    same(looks.length, 1, 'nothing without room for another')
    manner.ms = 5
    usedGb = 54
    await until('both', async () => (await live()).length === 2)
  } finally {
    usedGb = undefined
  }
})

await check('one that never comes to an end is ended, said, and left alone until the next start, and the others have their turn', async () => {
  // As in `life.ts`: the longest that one may take, and the time it is given to end by itself.
  shorter.set(1_200_000, 60).set(3_000, 30)
  try {
    for (const how of ['hangs', 'deaf']) {
      const { looks, logs, live } = await rig({ how, lifeAfterMs: 5 })
      await until('both', () => looks.length === 2)
      const [first, second] = looks
      assert(first.folder !== second.folder, `${how}: the same one again`)
      await sleep(300)
      same([looks.length, await live()], [2, []], how)
      assert(first.stopped && second.stopped, how)
      same(logs.filter(line => line.includes('too long')).length, 2, `${how}: ${logs.join('\n')}`)
      assert(!existsSync(join(first.folder, 'life')) && !existsSync(join(second.folder, 'life')), how)
    }
  } finally {
    shorter.clear()
  }
})

await check('one that cannot be made is not tried again, also after a restart, until its clip is another one', async () => {
  const { looks, live, dir, logs } = await rig({ how: 'cannot' })
  await until('both', () => looks.length === 2)
  await sleep(100)
  same([looks.length, await live()], [2, []])
  same(JSON.parse(readFileSync(join(dir, ONE, 'life', 'failed.json'), 'utf8')), { format: 1, clip: 100, message: 'The points jump about.' })
  assert(logs.some(line => line.includes('The points jump about.')))
  const again = await rig({ prepare: (to) => { for (const id of [ONE, TWO]) { mkdirSync(join(to, id, 'life')); writeFileSync(join(to, id, 'life', 'failed.json'), JSON.stringify({ format: 1, clip: id === ONE ? 100 : 7, message: '' })) } } })
  await until('the other clip', async () => (await again.live()).length === 1)
  await sleep(80)
  same([again.looks.length, await again.live()], [1, [TWO]])
})

await check('where it was not for the clip, or nobody says so, it is left alone until the next start, and its folder says nothing', async () => {
  for (const how of ['dies', 'fails']) {
    const { looks, dir, logs } = await rig({ how })
    await until('both', () => looks.length === 2)
    await sleep(100)
    same(looks.length, 2, how)
    assert(!existsSync(join(dir, ONE, 'life')) && !existsSync(join(dir, TWO, 'life')), how)
    assert(logs.some(line => line.includes(how === 'dies' ? 'Traceback' : 'No space left on device')), logs.join('\n'))
  }
})

await check('where nothing is installed it asks once, and every face is as it was', async () => {
  const { looks, get, live } = await rig({ how: 'missing' })
  await until('one', () => looks[0]?.over)
  await sleep(100)
  same([looks.length, await live()], [1, []])
  const { faces } = await (await get('/voice-face/status')).json()
  assert(faces.length === 3 && faces.every(one => !('life' in one)))
})

await check('it waits for the setup, ends before that works, and goes on after it, also where nothing was installed before', async () => {
  const now = { why: 'The face is not installed yet.' }
  const gate = new EngineGate(() => now.why)
  const says = (why) => { now.why = why; gate.tell() }
  const { looks, live, manner } = await rig({ gate, how: 'missing' })
  await sleep(80)
  same(looks.length, 0)
  says('')
  await until('one', () => looks[0]?.over)
  await sleep(60)
  same([looks.length, await live()], [1, []])
  Object.assign(manner, { how: 'hangs' })
  says('The face is being installed.')
  says('')
  await until('another', () => looks.length === 2)
  now.why = 'The face is being installed.'
  await gate.clear()
  same([looks[1].stopped, looks[1].over], [true, true])
  await sleep(60)
  same(looks.length, 2)
  Object.assign(manner, { how: 'good' })
  says('')
  await until('both', async () => (await live()).length === 2)
})

await check('a face is deleted while it is looked at', async () => {
  const { looks, post, dir } = await rig({ ms: 300 })
  await until('the first', () => looks[0])
  const id = looks[0].folder.includes(ONE) ? ONE : TWO
  same((await post('/voice-face/delete', { id })).status, 200)
  assert(looks[0].stopped)
  assert(!existsSync(join(dir, id)))
})

await check('stopping the app ends it', async () => {
  const one = await rig({ ms: 5_000 })
  await until('the first', () => one.looks[0])
  await loaded.pop().dispose()
  assert(one.looks[0].stopped)
  await sleep(60)
  same(one.looks.length, 1)
})

await check('no other name leads into the folder', async () => {
  const { live, get } = await rig()
  await until('both', async () => (await live()).length === 2)
  for (const name of ['life.json', 'depth.png', 'failed.json', 'life/life.json', '..%2Flife', 'constructor', 'toString']) {
    same((await get(`/voice-face/file?id=${ONE}&name=${name}`)).status, 404, name)
  }
  for (const id of ['', '..', '../aaaaaaaaaaaa', 'dddddddddddd']) same((await get(`/voice-face/file?id=${encodeURIComponent(id)}&name=life`)).status, 404, id)
})

await check('the page can tell how loud a voice is from what the voices send', async () => {
  const { RawAudio } = await import('@huggingface/transformers')
  const { loudnessOf, wavSeconds } = await import('../../page/voice-face-loudness.ts')
  // Half a second each of a loud and of a soft voice, as `kokoro-child.ts` sends them.
  const wav = new RawAudio(Float32Array.from({ length: 24_000 }, (_, at) => Math.sin(at / 8) * (at < 12_000 ? 0.4 : 0.1)), 24_000).toWav()
  const loud = loudnessOf(wav)
  same([wavSeconds(wav), loud?.(0.25).toFixed(1), loud?.(0.75).toFixed(1)], [1, '1.0', '0.3'])
})

console.log(`\n${passes} passed, ${failures} failed`)
process.exitCode = failures === 0 ? 0 : 1
