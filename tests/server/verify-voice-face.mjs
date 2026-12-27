// Checks of `server/avatar/voice-face.ts` and what lies beside it, fully offline: no WSL, no
// graphics card, no model, no network. apply() runs behind a real loopback HTTP
// server, so every request carries a real socket and real headers, and every
// picture goes through a real chunked stream. The processes in WSL are fakes that
// speak the records of `avatar-engine/wire.py`, built here on their own, so
// that both ends of the protocol are held to it.
//
// How the face looks, how fast it is and what it takes of the graphics card cannot
// be told from here; that needs the real service and a browser.
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import promises from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import os, { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'

const avatars = await import('../../server/avatar/voice-face.ts')
const { encodeRecord, RecordReader } = await import('../../server/avatar/wire.ts')
const { faceArgv, installHint, linuxPath } = await import('../../server/avatar/process.ts')
const { EngineGate } = await import('../../server/avatar/engine-gate.ts')
const { FACE_MOODS } = await import('../../server/avatar/faces.ts')
const { APP_DIR, AVATARS_DIR, ENGINE_DIR, LINUX_NAME } = await import('../../server/host/places.ts')

let [passes, failures] = [0, 0]
/** What the check under way has started. None may outlive it. */
const loaded = []
const check = async (label, fn) => {
  try {
    try {
      await fn()
    } finally {
      for (const one of loaded.splice(0)) await one.dispose()
    }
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
const until = async (label, read, ms = 3000) => {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(3)
  }
}

/** A record as the Python side writes one. */
const record = (header, body = Buffer.alloc(0)) => {
  const text = Buffer.from(JSON.stringify(header))
  const lengths = Buffer.alloc(8)
  lengths.writeUInt32LE(text.length, 0)
  lengths.writeUInt32LE(body.length, 4)
  return Buffer.concat([lengths, text, body])
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const MP4 = Buffer.concat([Buffer.from('\0\0\0 ftypisom'), Buffer.alloc(64)])
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 9, 9])
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)])
const WAV = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE'), Buffer.alloc(200)])

/** How the fakes behave; each rig has its own. */
const manners = () => ({ loadMs: 15, besideMs: 15, broken: [], says: {}, silent: false, missing: false, unbuilt: false, deaf: false, prepare: 'good', bring: 'good', hd: 'good', frames: 1, ffmpegMs: 5, ffmpeg: 'good' })
let pids = 1000
/** An argument of the command, quoted or, when it is a plain word, not. */
const argument = (script, flag) => new RegExp(`${flag} '?([^' ]+)'?`).exec(script)[1]
const windows = path => `${path[5].toUpperCase()}:/${path.slice(7)}`

/** One fake process in WSL behind a subprocess handle. */
class FakeProcess {
  constructor(spec, how, all) {
    this.how = how
    if (spec.argv[0].endsWith('ffmpeg.exe')) {
      this.shrink(spec.argv.slice(1))
      return
    }
    this.argv = spec.argv
    this.script = spec.argv.at(-1)
    this.env = spec.env
    this.kind = this.script.includes('kill -KILL') ? 'killer' : this.script.includes('prepare.py') ? 'prepare' : this.script.includes('bring.py') ? 'bring' : 'serve'
    this.received = []
    this.cancels = 0
    this.exited = false
    this.stdin = new PassThrough()
    this.stdout = new PassThrough()
    this.done = new Promise((resolve) => { this.resolveDone = resolve })
    this.handle = {
      pid: 1, stdin: this.stdin, stdout: this.stdout, done: this.done,
      collected: { stderr: { readFrom: () => ({ text: this.stderr ?? '' }) } },
      terminate: () => { this.terminated = true; this.exit(null) },
    }
    // What looks at a face in the background is not installed here; `verify-voice-face-life.mjs` has it.
    if (this.script.includes('depth.onnx')) {
      this.kind = 'life'
      this.stdout.resume()
      setTimeout(() => { this.exit(47) }, 2)
      return
    }
    if (this.kind === 'killer') {
      const pid = Number(/kill -KILL (\d+)/.exec(this.script)[1])
      setTimeout(() => { all.find(one => one.pid === pid)?.exit(137); this.exit(0) }, 2)
      return
    }
    if (how.missing) { setTimeout(() => { this.exit(47) }, 2); return }
    this.pid = pids += 1
    this.stdout.write(`${this.pid}\n`)
    if (this.kind === 'serve') this.serve()
    else if (this.kind === 'bring') this.bringFilms()
    else if (this.script.includes(' --hd ')) this.makeSharp()
    else this.prepare()
  }

  /** As ffmpeg makes a file small. It says how many pictures it has written on its way, and writes the file before it ends. */
  shrink(args) {
    const after = flag => args[args.indexOf(flag) + 1]
    this.kind = 'ffmpeg'
    this.args = args
    // Read by the handle itself, which collects what it says.
    this.stdout = new PassThrough().resume()
    this.done = new Promise((resolve) => { this.resolveDone = resolve })
    let said = ''
    this.handle = {
      pid: 2 ** 30, done: this.done,
      collected: { stdout: { readFrom: () => ({ text: said }) }, stderr: { readFrom: () => ({ text: 'Conversion failed!' }) } },
      terminate: () => { this.terminated = true; this.exit(null) },
    }
    const [from, to, isClip] = [after('-i'), args.at(-1), args.includes('-pass')]
    this.of = `${/[\\/]([0-9a-f]{12})[\\/]/.exec(from)[1]}${isClip ? ` ${after('-pass')}` : ''}`
    if (to !== '-') writeFileSync(to, 'half')
    if (this.how.ffmpeg === 'slow') return
    setTimeout(() => {
      if (this.exited) return
      if (this.how.ffmpeg === 'fails' && isClip) { this.exit(1); return }
      if (to !== '-') writeFileSync(to, `small ${readFileSync(from)}`.repeat(30))
      const count = 2 * JSON.parse(readFileSync(join(from, '..', 'face.json'), 'utf8')).frames
      // The real one counts nothing in the pass that writes nothing.
      const last = to === '-' ? 0 : this.how.ffmpeg === 'loses one' ? count - 1 : count
      said = `frame=0\nprogress=continue\nframe=${last}\nfps=9\nprogress=end\n`
      this.exit(0)
    }, this.how.ffmpegMs)
  }

  serve() {
    const reader = new RecordReader()
    this.face = argument(this.script, '--face')
    this.stdin.on('data', (chunk) => {
      for (const { header, body } of reader.push(chunk)) {
        this.received.push({ ...header, bytes: body.length })
        if (header.type === 'cancel') { this.cancels += 1; this.send({ type: 'cancelled' }) }
        if (header.type === 'speak' && !this.how.silent) this.draw(header.job, 3)
        if (header.type === 'faces') this.arrange(header)
        if (header.type === 'hd') for (const state of header.on ? ['loading', 'ready'] : ['off']) this.send({ type: 'hd', state, why: '', message: '' })
      }
    })
    this.stdin.on('end', () => { if (!this.how.deaf) this.exit(0) })
    this.up = new Set([this.face])
    /** What it loaded beside the first, as its folder says it. */
    this.beside = []
    this.send({ type: 'hello', pid: this.pid })
    if (this.how.broken.some(id => this.face.includes(id))) {
      this.send({ type: 'error', message: 'this face has no pictures; add it again' })
      setTimeout(() => { this.exit(1) }, 2)
      return
    }
    if (this.how.unbuilt) {
      this.send({ type: 'error', message: 'There are no engines for this graphics card. The setup of the app makes them.' })
      setTimeout(() => { this.exit(47) }, 2)
      return
    }
    this.loading = setTimeout(() => { this.send({ type: 'ready', width: 768, height: 768, fps: 25, frames: this.how.frames, loadMs: 15, vramMb: 1, ...this.how.says }) }, this.how.loadMs)
  }

  /** As serve.py has the faces it is told to have: those that are up are answered at once, and the others loaded one after the other. */
  arrange({ asked, faces }) {
    [this.wanted, this.asked, this.failed] = [faces, asked, new Set()]
    for (const baked of [...this.up]) if (!faces.some(one => one.baked === baked)) this.up.delete(baked)
    for (const { id, baked } of faces) if (this.up.has(baked)) this.send({ type: 'face', asked, id, state: 'ready' })
    clearTimeout(this.bringing)
    this.bring()
  }

  bring() {
    const next = this.wanted.find(({ baked }) => !this.up.has(baked) && !this.failed.has(baked))
    if (next === undefined) return
    this.bringing = setTimeout(() => {
      const isBroken = this.how.broken.includes(next.id)
      this.beside.push(next.id)
      ;(isBroken ? this.failed : this.up).add(next.baked)
      this.send({ type: 'face', asked: this.asked, id: next.id, ...isBroken ? { state: 'failed', message: 'This face could not be loaded.' } : { state: 'ready', loadMs: 15, ...this.how.says } })
      this.bring()
    }, this.how.besideMs)
  }

  draw(job, count, from = 0) {
    for (let n = from; n < from + count; n += 1) this.send({ type: 'frame', job, n, base: 0, side: 768 }, JPEG)
    this.send({ type: 'done', job, frames: count, firstMs: 1, ms: 2 })
  }

  /** As prepare.py makes the sharp version of one clip: whole at its end, or not there. */
  makeSharp() {
    const folder = windows(argument(this.script, '--hd'))
    this.of = basename(folder)
    const say = (line) => { this.stdout.write(`${JSON.stringify(line)}\n`) }
    say({ type: 'progress', percent: 40 })
    if (this.how.prepare === 'slow') return
    setTimeout(() => {
      if (this.exited) return
      if (this.how.prepare === 'refuse') {
        say({ type: 'error', message: 'There is not enough memory.' })
        this.exit(1)
        return
      }
      sharp(folder)
      say({ type: 'done' })
      this.exit(0)
    }, 15)
  }

  /** As bring.py makes a face of a film file, which the setup's own checks look at closely. */
  bringFilms() {
    this.out = windows(argument(this.script, '--out'))
    this.isHd = this.script.includes(' --hd ')
    this.stdout.write('{"type":"progress","percent":40}\n')
    if ((this.isHd ? this.how.hd : this.how.bring) === 'slow') return
    setTimeout(() => {
      if (this.exited) return
      if (this.isHd) {
        sharp(this.out)
        this.stdout.write('{"type":"done"}\n')
        this.exit(0)
        return
      }
      mkdirSync(join(this.out, 'baked'))
      for (const file of ['picture.jpg', 'idle.webm']) writeFileSync(join(this.out, file), file === 'idle.webm' ? WEBM : JPEG)
      writeFileSync(join(this.out, 'baked', 'clip.npz'), 'brought')
      writeFileSync(join(this.out, 'face.json'), JSON.stringify({ kind: 'video', width: 640, height: 640, frames: 132, cut: { x: 0, y: 0, width: 1, height: 1 } }))
      this.stdout.write('{"type":"done"}\n')
      this.exit(0)
    }, 15)
  }

  prepare() {
    this.out = windows(argument(this.script, '--out'))
    const say = (line) => { this.stdout.write(`${JSON.stringify(line)}\n`) }
    say({ type: 'progress', percent: 40 })
    if (this.how.prepare === 'slow') return
    setTimeout(() => {
      if (this.how.prepare === 'refuse') {
        say({ type: 'error', message: 'No face was found in the picture.' })
        this.exit(2)
        return
      }
      this.uploaded = readFileSync(join(this.out, 'upload')).length
      mkdirSync(join(this.out, 'baked'))
      writeFileSync(join(this.out, 'picture.jpg'), JPEG)
      const clip = argument(this.script, '--kind') === 'video'
      if (clip) writeFileSync(join(this.out, 'idle.webm'), WEBM)
      writeFileSync(join(this.out, 'baked', 'clip.npz'), 'uploaded')
      // As prepare.py writes them.
      writeFileSync(join(this.out, 'face.json'), JSON.stringify(clip
        ? { kind: 'video', width: 640, height: 640, frames: 130, cut: { x: 0, y: 0.1, width: 1, height: 0.6 } }
        : { kind: 'image', width: 768, height: 768, frames: 1, head: { x: 1, y: 2, width: 3, height: 4 } }))
      say({ type: 'done' })
      this.exit(0)
    }, 15)
  }

  send(header, body) { if (!this.exited) this.stdout.write(record(header, body)) }

  exit(exitCode) {
    if (this.exited) return
    this.exited = true
    clearTimeout(this.loading)
    clearTimeout(this.bringing)
    // As with a real one, what it said is read before it counts as gone.
    if (this.kind === 'killer') this.resolveDone({ exitCode, signal: null })
    else this.stdout.on('end', () => { this.resolveDone({ exitCode, signal: null }) })
    this.stdout.end()
  }
}

/** Give the clip in a folder its sharp version, or with `lids` a single picture. */
const sharp = (folder, lids) => {
  const clip = [join(folder, 'baked', 'clip.npz'), join(folder, 'clip.npz')].find(path => existsSync(path))
  mkdirSync(join(folder, 'hd'), { recursive: true })
  const files = { 'clip.npz': 'large', 'picture.jpg': `large ${readFileSync(clip, 'utf8')}`, ...lids === undefined ? { 'idle.webm': `large ${readFileSync(clip, 'utf8')}` } : { 'lids.png': 'large lids' } }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, 'hd', name), text)
  writeFileSync(join(folder, 'hd', 'hd.json'), JSON.stringify({ side: 1920, frames: 1, clip: readFileSync(clip).length, ...lids === undefined ? {} : { lids } }))
}
const SHARP_FILES = ['clip.npz', 'hd.json', 'idle.webm', 'picture.jpg'].map(name => `hd/${name}`)

const cleanups = []
/** The avatars' part of the server with its fakes behind a loopback server, and a folder with `faces` ready faces. `clock` is the time and the chance it goes by. */
async function rig({ faces = 1, shown = false, dir, clock, gate, samples, ...overrides } = {}) {
  const facesDir = dir ?? mkdtempSync(join(tmpdir(), 'verify-voice-face-'))
  const ids = Array.from({ length: faces }, (_, at) => String(at + 1).repeat(12))
  if (dir === undefined) {
    for (const id of ids) {
      mkdirSync(join(facesDir, id, 'baked'), { recursive: true })
      writeFileSync(join(facesDir, id, 'picture.jpg'), JPEG)
      writeFileSync(join(facesDir, id, 'face.json'), JSON.stringify({ kind: 'image', width: 768, height: 768, frames: 1 }))
    }
    writeFileSync(join(facesDir, 'state.json'), JSON.stringify({ shown, selected: ids[0] ?? '' }))
    cleanups.push(() => { rmSync(facesDir, { recursive: true, force: true }) })
  }
  const how = manners()
  const all = []
  let [most, mostOnCard, routes, disposers, logs] = [0, 0, new Map(), [], []]
  const note = (line) => { logs.push(line) }
  avatars.apply({
    logger: { info: note, warn: note, error: note },
    effect: (factory) => { disposers.push(factory()) },
    webServer: { register: (route) => { routes.set(route.path, route); return () => { routes.delete(route.path) } } },
    subprocess: {
      spawn: (spec) => {
        const fake = new FakeProcess(spec, how, all)
        all.push(fake)
        most = Math.max(most, all.filter(one => !['killer', 'ffmpeg'].includes(one.kind) && !one.exited).length)
        // Those that take the same place on the graphics card.
        mostOnCard = Math.max(mostOnCard, all.filter(one => ['serve', 'prepare'].includes(one.kind) && !one.exited).length)
        return fake.handle
      },
    },
  }, new avatars.Config({ facesDir, leaveGraceMs: 40, stopGraceMs: 60, maxMemoryGb: 1_000_000, ffmpeg: 'C:\\tools\\ffmpeg.exe', ...overrides }), clock, gate, samples)
  const server = createServer((req, res) => {
    const route = routes.get(new URL(req.url, 'http://x').pathname)
    if (route === undefined) { res.writeHead(404); res.end('{}'); return }
    Promise.resolve(route.handler(req, res)).catch((error) => { console.log('  handler threw', error); res.destroy() })
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address()
  const send = (method, path, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks = []
      res.on('data', (chunk) => { chunks.push(chunk) })
      res.on('end', () => { const raw = Buffer.concat(chunks); resolve({ status: res.statusCode, headers: res.headers, raw, json: () => JSON.parse(raw.toString()) }) })
    })
    req.on('error', reject)
    req.end(body)
  })
  const self = {
    facesDir, ids, how, all, logs, routes, send, port,
    most: () => most,
    mostOnCard: () => mostOnCard,
    serving: () => all.filter(one => one.kind === 'serve'),
    alive: () => all.filter(one => !['killer', 'ffmpeg'].includes(one.kind) && !one.exited),
    shrinks: () => all.filter(one => one.kind === 'ffmpeg'),
    post: (path, body, headers) => send('POST', `/voice-face/${path}`, { body: JSON.stringify(body), headers }),
    status: async () => (await send('GET', '/voice-face/status')).json(),
    speak: (stream, job, query = '') => send('POST', `/voice-face/speak?stream=${stream}&job=${job}${query}`, { body: WAV }),
    upload: (body, query = '?generated=yes') => send('POST', `/voice-face/faces${query}`, { body }),
    /** Open the stream; the returned list grows as records arrive. With `?light=1` it is one for Light mode. */
    listen: (query = '') => new Promise((resolve, reject) => {
      const seen = []
      const req = httpRequest({ host: '127.0.0.1', port, path: `/voice-face/stream${query}`, agent: false }, (res) => {
        const reader = new RecordReader()
        res.on('data', (chunk) => {
          for (const { header, body } of reader.push(chunk)) {
            seen.push({ ...header, bytes: body.length })
            if (header.type === 'hello') { seen.id = header.stream; resolve(seen) }
          }
        })
        res.on('close', () => { seen.closed = true })
      })
      seen.of = type => seen.filter(one => one.type === type)
      seen.state = () => seen.of('state').at(-1)?.state
      seen.close = () => { req.destroy() }
      req.on('error', (error) => { if (!req.destroyed) reject(error) })
      req.end()
    }),
    dispose: async () => {
      for (const disposer of disposers.splice(0).reverse()) await disposer()
      server.closeAllConnections()
      server.close()
    },
  }
  loaded.push(self)
  return self
}
/** Make a face of the rig a clip, with these moods as prepare.py leaves them. */
const moody = (r, id, moods, frames = 130) => {
  writeFileSync(join(r.facesDir, id, 'face.json'), JSON.stringify({ kind: 'video', width: 640, height: 640, frames, cut: { x: 0, y: 0, width: 1, height: 1 } }))
  writeFileSync(join(r.facesDir, id, 'idle.webm'), WEBM)
  writeFileSync(join(r.facesDir, id, 'baked', 'clip.npz'), 'neutral clip.npz')
  for (const mood of moods) {
    mkdirSync(join(r.facesDir, id, 'moods', mood), { recursive: true })
    for (const file of ['idle.webm', 'clip.npz']) writeFileSync(join(r.facesDir, id, 'moods', mood, file), `${mood} ${file}`)
  }
}
/** A rig with the face shown, a page listening and the service ready. */
const ready = async (options) => {
  const r = await rig({ shown: true, ...options })
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  return Object.assign(r, { page })
}

console.log('== 1. the protocol and the command ==')
await check('records come out whole, however the pipe cuts them, and rubbish is refused', () => {
  const bytes = Buffer.concat([record({ type: 'hello' }), record({ type: 'frame', n: 1 }, JPEG), encodeRecord({ type: 'done' })])
  for (const size of [1, 3, 7, 8, 64, bytes.length]) {
    const reader = new RecordReader()
    const found = []
    for (let at = 0; at < bytes.length; at += size) found.push(...reader.push(bytes.subarray(at, at + size)))
    same(found.map(({ header, body }) => [header.type, body.length]), [['hello', 0], ['frame', JPEG.length], ['done', 0]], `cut to ${size}`)
  }
  let refused = false
  try { new RecordReader().push(Buffer.from('Traceback (most recent call last)')) } catch { refused = true }
  assert(refused)
})
await check('the service runs with no network, and nothing in its command is left to the shell', () => {
  const target = { wslExe: 'wsl.exe', distro: 'Ubuntu', root: "/home/o'neil/face", code: 'D:\\a b\\avatar-engine' }
  const argv = faceArgv(target, 'serve.py', ['--face', '$(touch x)'])
  assert(argv.every(part => part !== ''), 'an empty argument')
  assert(argv.at(-1).includes('exec unshare --user --map-current-user --net -- '), argv.at(-1))
  assert(argv.at(-1).includes("'$(touch x)'") && argv.at(-1).includes("'/mnt/d/a b/avatar-engine/serve.py'") && argv.at(-1).includes("'/home/o'\\''neil/face'"), argv.at(-1))
  same(linuxPath('C:\\Users\\me\\b.png'), '/mnt/c/Users/me/b.png')
})
await check('the engine is looked for in the folder of the app in the home folder of WSL, and what the commands and the hint name is there', () => {
  const settings = new avatars.Config({})
  same([settings.root, settings.distro, settings.facesDir, settings.maxMemoryGb, settings.ffmpeg], [ENGINE_DIR, '', AVATARS_DIR, 0, ''])
  const target = { wslExe: 'wsl.exe', distro: 'Ubuntu', root: ENGINE_DIR, code: 'D:\\x\\avatar-engine' }
  for (const script of ['serve.py', 'prepare.py']) {
    const command = faceArgv(target, script, []).at(-1)
    // Bash reads `$HOME`, and nothing else in the path.
    const root = `"$HOME"/'${ENGINE_DIR.slice(2)}`
    assert(command.startsWith(`[ -x ${root}/ditto/env/bin/python' ] || exit 47; `), command)
    assert(command.endsWith(` ${root}/ditto/env/bin/python' -I -u /mnt/d/x/avatar-engine/${script} --root ${root}'`), command)
  }
  for (const file of ['avatar-engine/serve.py', 'avatar-engine/prepare.py', 'avatar-engine/life/make.py']) assert(existsSync(join(APP_DIR, file)), file)
})
await check('the module exports what the server binds', () => {
  same([avatars.name, avatars.inject, typeof avatars.apply], ['voice-face', ['webServer', 'subprocess'], 'function'])
})

console.log('== 2. who may ask ==')
await check('every route refuses a request that did not come straight from this PC, or that another site has sent', async () => {
  const r = await rig()
  same(r.routes.size, 16)
  for (const path of r.routes.keys()) {
    for (const headers of [{ 'x-forwarded-for': '10.0.0.7' }, { forwarded: 'for=10.0.0.7' }, { via: '1.1 pc.example' }, { host: 'pc.example' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'http://evil.example' },
      { 'host': 'evil.example:3080', 'origin': 'http://evil.example:3080', 'sec-fetch-site': 'same-origin' }]) {
      for (const method of ['GET', 'POST']) same((await r.send(method, path, { headers, body: method === 'POST' ? '{}' : undefined })).status, 403, `${method} ${path} ${JSON.stringify(headers)}`)
    }
  }
  same(r.all.length, 0, 'started')
  same((await r.send('GET', '/voice-face/show')).status, 405)
  same((await r.send('POST', '/voice-face/show', { body: 'x' })).status, 400)
})

console.log('== 3. when it runs ==')
await check('nothing starts it while the face is hidden, not even a page that listens', async () => {
  const r = await rig()
  const page = await r.listen()
  await sleep(80)
  await r.status()
  same((await r.speak(page.id, 1)).status, 409)
  same((await r.post('wake', { stream: page.id })).status, 200)
  same(r.all.length, 0)
  same(page.state(), 'off')
})
await check('nor while it is shown and no voice session is there', async () => {
  const r = await rig({ shown: true })
  await sleep(60)
  same([r.all.length, (await r.status()).state], [0, 'off'])
})
await check('shown and listened to, it loads and speaks', async () => {
  const r = await ready()
  same(r.page.of('state').map(one => one.state), ['loading', 'ready'].flatMap(state => state === 'loading' ? ['loading', 'loading'] : [state]).slice(-3), 'states')
  same((await r.speak(r.page.id, 1, '&base=7')).status, 202)
  await until('done', () => r.page.of('done').length === 1)
  same(r.page.of('frame').map(({ job, n, bytes }) => [job, n, bytes]), [[1, 0, 7], [1, 1, 7], [1, 2, 7]])
  same(r.serving()[0].received, [{ type: 'speak', job: 1, base: 7, bytes: WAV.length }])
  same(r.serving()[0].env, { WSL_UTF8: '1' })
})
await check('it ends with the page, and a stream that only dropped finds it still there', async () => {
  const r = await ready({ leaveGraceMs: 150 })
  r.page.close()
  await sleep(30)
  const again = await r.listen()
  await sleep(200)
  same([r.serving().length, again.state()], [1, 'ready'])
  again.close()
  await until('the end', () => r.alive().length === 0)
  same((await r.status()).state, 'off')
})
await check('it is put away when nothing is said for a while, and loads again when asked', async () => {
  const r = await ready({ idleMs: 60 })
  await until('asleep', () => r.page.state() === 'asleep')
  await until('gone', () => r.alive().length === 0)
  same((await r.speak(r.page.id, 1)).status, 409)
  await r.post('wake', { stream: r.page.id })
  await until('ready again', () => r.page.state() === 'ready')
  same(r.serving().length, 2)
})
await check('the page is told that it loads from the moment it is on its way, also behind a service that takes its time to go', async () => {
  const r = await ready({ idleMs: 60, stopGraceMs: 150 })
  await until('gone', () => r.page.state() === 'asleep' && r.alive().length === 0)
  const woken = r.page.of('state').length
  await r.post('wake', { stream: r.page.id })
  await until('ready again', () => r.page.state() === 'ready')
  same([...new Set(r.page.of('state').slice(woken).map(one => one.state))], ['loading', 'ready'])
  // Hidden for so long that it has to go, and shown again before it has gone, which it does not do by itself.
  r.how.deaf = true
  await r.post('show', { shown: false })
  await until('off', () => r.page.state() === 'off')
  await until('the end of the time', () => r.serving().at(-1).stdin.readableEnded)
  const first = r.serving().length
  await r.post('show', { shown: true })
  await until('on its way', () => r.page.state() === 'loading')
  same([(await r.status()).state, r.serving().length, r.alive().length], ['loading', first, 1], 'the one before is still there')
})
await check('while a new face has its place it is off for the page, which has nothing to wait for', async () => {
  const r = await ready()
  const before = r.page.of('state').length
  same((await r.upload(PNG)).status, 202)
  await until('prepared', async () => (await r.status()).preparing === null)
  await until('the new face', () => r.page.state() === 'ready')
  const told = r.page.of('state').slice(before).map(one => one.state)
  assert(told.includes('off') && told.indexOf('off') < told.indexOf('loading'), told.join())
})
await check('stopping the app ends it', async () => {
  const r = await ready()
  await r.dispose()
  same(r.alive().length, 0)
  await until('the stream to end', () => r.page.closed)
})

console.log('== 4. hiding ==')
await check('hidden, it is off and silent at once, for which nobody waits, and a while later the service ends and stays away', async () => {
  const r = await ready({ leaveGraceMs: 150 })
  r.how.silent = true
  await r.speak(r.page.id, 1)
  const answer = await r.post('show', { shown: false })
  same([answer.json().shown, answer.json().state, r.alive().length], [false, 'off', 1])
  await until('told', () => r.page.of('state').at(-1).shown === false)
  same(r.page.state(), 'off')
  r.serving()[0].draw(1, 3)
  same((await r.speak(r.page.id, 2)).status, 409)
  await until('gone', () => r.alive().length === 0)
  same([r.serving()[0].cancels, r.page.of('frame').length, r.page.of('done').length], [1, 0, 0])
  const other = await r.listen()
  await r.speak(other.id, 2)
  await sleep(80)
  same(r.serving().length, 1)
})
await check('hiding while it loads ends that too', async () => {
  const r = await rig({ shown: true })
  r.how.loadMs = 100_000
  await r.listen()
  await until('loading', () => r.alive().length === 1)
  same((await r.post('show', { shown: false })).json().state, 'off')
  await until('gone', () => r.alive().length === 0)
  same(r.serving().length, 1)
})
await check('a service that does not listen is killed, by its own pid', async () => {
  const r = await ready()
  r.how.deaf = true
  await r.post('show', { shown: false })
  await until('gone', () => r.alive().length === 0)
  const killer = r.all.find(one => one.kind === 'killer')
  assert(killer.script.includes(`kill -KILL ${r.serving()[0].pid}`) && killer.script.includes('grep -qa serve.py'), killer.script)
})
await check('every command names its Linux: the one of the app, or the one that the settings name', async () => {
  for (const [settings, chosen] of [[{}, LINUX_NAME], [{ distro: LINUX_NAME.toLowerCase() }, LINUX_NAME], [{ distro: 'Debian' }, 'Debian']]) {
    const r = await rig({ lifeAfterMs: 5, ffmpeg: '', ...settings })
    moody(r, r.ids[0], [])
    // Looking at a face, preparing one, drawing one, and killing what does not listen: all that is started in there.
    await r.post('show', { shown: false })
    await until('a look at the face', () => r.all.some(one => one.kind === 'life'))
    await r.upload(PNG)
    await until('prepared', () => r.all.some(one => one.kind === 'prepare' && one.exited))
    await r.post('show', { shown: true })
    const page = await r.listen()
    await until('ready', () => page.state() === 'ready')
    r.how.deaf = true
    await r.post('show', { shown: false })
    await until('gone', () => r.alive().length === 0)
    same([...new Set(r.all.map(({ kind }) => kind))].sort(), ['killer', 'life', 'prepare', 'serve'])
    for (const { kind, argv } of r.all) same(argv.slice(0, -1), ['wsl.exe', '-d', chosen, ...kind === 'killer' ? [] : ['--cd', '/'], '-e', 'bash', '-c'], kind)
  }
})
await check('however fast it is hidden and shown, there is never a second one', async () => {
  // So short that it has to go in between.
  const r = await ready({ leaveGraceMs: 1 })
  const answers = []
  for (let at = 0; at < 30; at += 1) {
    answers.push(r.post('show', { shown: at % 2 === 1 }))
    if (at % 7 === 0) await sleep(9)
  }
  await Promise.all(answers)
  const { shown } = await r.status()
  if (!shown) await r.post('show', { shown: true })
  await until('ready', () => r.page.state() === 'ready')
  same([r.most(), r.alive().length], [1, 1])
  assert(r.serving().length > 1, 'it never went')
  await r.post('show', { shown: false })
  await until('gone', () => r.alive().length === 0)
})
await check('the switch is kept over a restart of the app', async () => {
  const first = await rig()
  await first.post('show', { shown: true })
  await first.dispose()
  const second = await rig({ dir: first.facesDir })
  same([(await second.status()).shown, (await second.status()).selected], [true, first.ids[0]])
  await second.post('show', { shown: false })
  await second.dispose()
  same((await (await rig({ dir: first.facesDir })).status()).shown, false)
})

console.log('== 4b. loading at every start ==')
await check('every start shows it and loads it with no page there, also after it was hidden', async () => {
  const first = await rig({ loadAtStart: true })
  await until('ready', async () => (await first.status()).state === 'ready')
  same([(await first.status()).shown, first.serving().length], [true, 1])
  const page = await first.listen()
  await until('told', () => page.state() === 'ready')
  same(first.serving().length, 1, 'the page finds the one that is up')
  await first.post('show', { shown: false })
  await first.dispose()
  const second = await rig({ dir: first.facesDir, loadAtStart: true })
  await until('ready again', async () => (await second.status()).state === 'ready')
  same((await second.status()).shown, true)
})
await check('hidden before a page comes, it is gone and no page brings it back', async () => {
  const r = await rig({ loadAtStart: true })
  await until('ready', async () => (await r.status()).state === 'ready')
  await r.post('show', { shown: false })
  await until('gone', () => r.alive().length === 0)
  await r.listen()
  await sleep(60)
  same(r.serving().length, 1)
})
await check('unused it is put away, the first page loads it again, and it ends with that page', async () => {
  const r = await rig({ loadAtStart: true, idleMs: 60 })
  await until('asleep', async () => (await r.status()).state === 'asleep')
  await until('gone', () => r.alive().length === 0)
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  same(r.serving().length, 2)
  page.close()
  await until('the end', () => r.alive().length === 0)
})
await check('with no face there is nothing to load', async () => {
  const r = await rig({ loadAtStart: true, faces: 0 })
  await sleep(60)
  same([r.all.length, (await r.status()).state], [0, 'off'])
})

console.log('== 5. sentences ==')
await check('nothing of a dropped sentence is passed on, and the next one is', async () => {
  const r = await ready()
  r.how.silent = true
  await r.speak(r.page.id, 1)
  await r.speak(r.page.id, 2)
  const [service] = r.serving()
  service.send({ type: 'frame', job: 1, n: 0, base: 0 }, JPEG)
  await until('one picture', () => r.page.of('frame').length === 1)
  await r.post('cancel', { stream: r.page.id })
  await until('told', () => service.cancels === 1)
  service.draw(1, 5, 1)
  service.draw(2, 5)
  await r.speak(r.page.id, 3)
  service.draw(3, 2)
  await until('done', () => r.page.of('done').length === 1)
  same(r.page.of('frame').map(({ job }) => job), [1, 3, 3])
})
await check('a new page takes the face over; the old one is told, and asks in vain', async () => {
  const r = await ready()
  const second = await r.listen()
  await until('closed', () => r.page.closed)
  same(r.page.at(-1).type, 'taken')
  same((await r.speak(r.page.id, 1)).status, 404)
  same((await r.post('cancel', { stream: r.page.id })).status, 404)
  same((await r.speak(second.id, 2)).status, 202)
  await until('done', () => second.of('done').length === 1)
  same([r.serving().length, r.page.of('frame').length], [1, 0])
})
await check('what is no sentence is refused', async () => {
  const r = await ready()
  same((await r.send('POST', `/voice-face/speak?stream=${r.page.id}&job=1`, { body: 'hello' })).status, 400)
  same((await r.speak(r.page.id, 'x')).status, 400)
  same((await r.speak(r.page.id, 1, '&base=-4')).status, 400)
  same(r.serving()[0].received.length, 0)
})

console.log('== 5b. moods ==')
await check('the server and the engine know the same moods', () => {
  const known = /^MOODS = \((.*)\)$/m.exec(readFileSync(join(APP_DIR, 'avatar-engine', 'faces.py'), 'utf8'))[1]
  same(FACE_MOODS, known.split(',').map(mood => mood.trim().replaceAll('"', '')))
})
await check('a face says which moods it has, and only finished ones count', async () => {
  const r = await rig({ faces: 3, shown: true })
  moody(r, r.ids[0], ['concerned', 'smile'])
  moody(r, r.ids[1], ['smile', 'angry'])
  // A preparation that was killed while it copied, and one between its two files.
  rmSync(join(r.facesDir, r.ids[1], 'moods', 'smile', 'clip.npz'))
  writeFileSync(join(r.facesDir, r.ids[1], 'moods', 'smile', 'clip.npz.part'), 'half')
  mkdirSync(join(r.facesDir, r.ids[1], 'moods', 'thinking'))
  const { faces } = await r.status()
  same(r.ids.map(id => faces.find(face => face.id === id).moods), [['smile', 'concerned'], [], []])
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  same(page.of('state').at(-1).face.moods, ['smile', 'concerned'])
  await r.post('select', { id: r.ids[2] })
  await until('told', () => page.of('state').at(-1).face.id === r.ids[2])
  same(page.of('state').at(-1).face.moods, [])
})
await check('the page gets the idle clip of each mood, and the face\'s own for every other name', async () => {
  const r = await rig()
  const [id] = r.ids
  moody(r, id, ['smile', 'thinking'])
  mkdirSync(join(r.facesDir, id, 'moods', 'angry'))
  writeFileSync(join(r.facesDir, id, 'moods', 'angry', 'idle.webm'), 'angry')
  writeFileSync(join(r.facesDir, id, 'moods', 'idle.webm'), 'none')
  const file = async (name, mood) => {
    const answer = await r.send('GET', `/voice-face/file?id=${id}&name=${name}${mood === undefined ? '' : `&mood=${encodeURIComponent(mood)}`}`)
    return [answer.status, answer.headers['content-type'], answer.raw.toString('latin1')]
  }
  const own = [200, 'video/webm', WEBM.toString('latin1')]
  for (const mood of ['smile', 'thinking']) same(await file('idle', mood), [200, 'video/webm', `${mood} idle.webm`], mood)
  for (const mood of [undefined, '', 'neutral', 'concerned', 'angry', '.', '..', '../moods/smile', 'smile/', 'SMILE', 'constructor', '0']) same(await file('idle', mood), own, String(mood))
  same(await file('picture', 'smile'), [200, 'image/jpeg', JPEG.toString('latin1')])
  same((await file('clip.npz', 'smile'))[0], 404)
})
await check('a sentence carries its mood and the one before it; what the face does not have is neutral and no error', async () => {
  const r = await rig({ shown: true })
  moody(r, r.ids[0], ['smile', 'thinking'])
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  const asked = [
    ['&base=7&mood=smile&from=thinking', { base: 7, mood: 'smile', from: 'thinking' }],
    ['&mood=smile', { mood: 'smile' }],
    ['&from=smile', { from: 'smile' }],
    ['&mood=neutral&from=smile', { from: 'smile' }],
    ['&mood=concerned&from=angry', {}],
    ['&mood=&from=', {}],
    ['&mood=..%2Fsmile&from=constructor', {}],
    ['&mood=smile&mood=thinking', { mood: 'smile' }],
  ]
  for (const [at, [query]] of asked.entries()) same((await r.speak(page.id, at + 1, query)).status, 202, query)
  await until('all done', () => page.of('done').length === asked.length)
  same(r.serving()[0].received, asked.map(([, said], at) => ({ type: 'speak', job: at + 1, ...said, bytes: WAV.length })))
  same(page.of('frame').length, 3 * asked.length)
})
await check('a mood that comes from less than all of another and eases says so; nothing is said of it for a page that does not', async () => {
  const r = await rig({ shown: true })
  moody(r, r.ids[0], ['smile', 'thinking'])
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  const asked = [
    ['&mood=smile&from=thinking&fromLevel=0.35&ease=0.5', { mood: 'smile', from: 'thinking', fromLevel: 0.35, ease: 0.5 }],
    ['&mood=smile&ease=.35', { mood: 'smile', ease: 0.35 }],
    ['&fromLevel=0&ease=1', { fromLevel: 0, ease: 1 }],
    ['&from=smile&fromLevel=1.0', { from: 'smile', fromLevel: 1 }],
    ['&ease=1e-7', { ease: 1e-7 }],
    ['&mood=smile&from=thinking', { mood: 'smile', from: 'thinking' }],
  ]
  for (const [at, [query]] of asked.entries()) same((await r.speak(page.id, at + 1, query)).status, 202, query)
  await until('all done', () => page.of('done').length === asked.length)
  same(r.serving()[0].received, asked.map(([, said], at) => ({ type: 'speak', job: at + 1, ...said, bytes: WAV.length })))
  const wrong = ['', '1.01', '2', '-0.1', '-0', 'NaN', 'Infinity', 'half', '0x1', '1e1', '1e-', '0,5', '%200.5', '.', '0.5.5', 'null']
  for (const name of ['fromLevel', 'ease']) {
    for (const said of wrong) same((await r.speak(page.id, 90, `&mood=smile&${name}=${said}`)).status, 400, `${name}=${said}`)
  }
  same(r.serving()[0].received.length, asked.length)
})
await check('a sentence can ask for all pictures or for fewer; nothing is said of it for a page that does not, and 400 for anything else', async () => {
  const r = await ready()
  same((await r.speak(r.page.id, 1, '&pictures=all')).status, 202)
  same((await r.speak(r.page.id, 2, '&base=3&pictures=fewer')).status, 202)
  same((await r.speak(r.page.id, 3)).status, 202)
  await until('all done', () => r.page.of('done').length === 3)
  same(r.serving()[0].received, [
    { type: 'speak', job: 1, pictures: 'all', bytes: WAV.length },
    { type: 'speak', job: 2, base: 3, pictures: 'fewer', bytes: WAV.length },
    { type: 'speak', job: 3, bytes: WAV.length },
  ])
  for (const said of ['', 'auto', 'ALL', 'none', '2', 'constructor']) same((await r.speak(r.page.id, 9, `&pictures=${said}`)).status, 400, said)
  same(r.serving()[0].received.length, 3)
})
await check('how far a sentence is heard goes on to the service while that is at work on it, from the page that has the stream and no other', async () => {
  const r = await ready()
  r.how.silent = true
  const [service] = r.serving()
  for (const job of [1, 2, 3]) await r.speak(r.page.id, job)
  const heard = (job, at, stream = r.page.id) => r.post('heard', { stream, job, at })
  same((await heard(1, -0.1)).status, 200)
  same((await heard(1, 2.5)).status, 200)
  same((await heard(2, null)).status, 200)
  service.draw(3, 1)
  await until('done', () => r.page.of('done').length === 1)
  same((await heard(3, null)).status, 200, 'it has been drawn')
  same((await heard(7, 0)).status, 200, 'never sent')
  same((await heard(1, 1, 'another')).status, 404)
  for (const [job, at] of [['1', 0], [1.5, 0], [undefined, 0], [1, '0'], [1, undefined], [1, true]]) same((await heard(job, at)).status, 400, `${job} ${at}`)
  await until('told', () => service.received.length === 6)
  same(service.received.slice(3), [
    { type: 'heard', job: 1, at: -0.1, bytes: 0 }, { type: 'heard', job: 1, at: 2.5, bytes: 0 }, { type: 'heard', job: 2, bytes: 0 },
  ])
  await r.post('cancel', { stream: r.page.id })
  await until('cancelled', () => service.cancels === 1)
  await heard(1, 3)
  same(service.received.filter(one => one.type === 'heard').length, 3, 'after a word to be quiet')
})
await check('that the PC does not keep up is in the log once for each change, and on the stream for as long as it is so', async () => {
  const r = await rig({ shown: true })
  r.how.says = { every: 2, perSecond: 21 }
  r.page = await r.listen()
  await until('ready', () => r.page.state() === 'ready')
  const [service] = r.serving()
  const pace = () => { const { every, perSecond } = r.page.of('state').at(-1); return [every, perSecond] }
  const noted = () => r.logs.filter(line => String(line).includes('pictures of a face a second')).map(line => /about (\d+) .* so (.*) of the lips/.exec(line).slice(1).join(': '))
  same([pace(), noted()], [[2, 21], ['21: every 2nd picture']])
  r.how.silent = true
  const done = async (job, more = {}) => {
    await r.speak(r.page.id, job)
    service.send({ type: 'done', job, frames: 3, ...more })
    await until('drawn', () => r.page.of('done').at(-1)?.job === job)
  }
  await done(1)
  same([pace(), noted().length], [[2, 21], 1])
  await done(2, { every: 4, perSecond: 9 })
  await done(3, { every: 4, perSecond: 8 })
  same([pace(), noted().slice(1)], [[4, 9], ['9: every 4th picture']])
  const { every, perSecond } = await r.status()
  same([every, perSecond], [4, 9])
  await done(4, { every: 1, perSecond: 40 })
  same([pace(), noted().at(-1), 'every' in await r.status()], [[undefined, undefined], '40: every picture', false])
})
await check('one that keeps up says nothing of it', async () => {
  const r = await ready()
  await r.speak(r.page.id, 1)
  await until('done', () => r.page.of('done').length === 1)
  same(r.page.of('state').some(one => 'every' in one || 'perSecond' in one), false)
  same(r.logs.some(line => String(line).includes('a second')), false)
})
await check('the memory asked for a face is that of the moods it has', async () => {
  const needs = async (moods) => {
    const r = await rig({ shown: true, maxMemoryGb: 1 })
    moody(r, r.ids[0], moods, 2000)
    const page = await r.listen()
    await until('failed', () => page.state() === 'failed')
    same(r.all.length, 0)
    return Number(/it needs (\d+)\./.exec((await r.status()).message)[1])
  }
  // 2000 pictures: without moods 5.5 MB each, otherwise 1.4 MB in every mood and the neutral one; 3 GB for the rest.
  same([await needs([]), await needs(['smile']), await needs(['smile', 'thinking', 'concerned'])], [14, 9, 14])
})

console.log('== 5c. large pictures ==')
/** A rig whose first face is a clip with these moods and is sharp in all of them, and a page that listens. */
const sharpRig = async (moods = ['smile'], options = {}) => {
  const r = await rig({ shown: true, ...options })
  const [id] = r.ids
  moody(r, id, moods)
  for (const folder of ['', ...moods.map(mood => `moods/${mood}`)]) sharp(join(r.facesDir, id, folder))
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  page.hd = () => page.of('hd').map(one => one.state + (one.why === '' ? '' : ` ${one.why}`))
  return Object.assign(r, { id, folder: join(r.facesDir, id), page, ask: hd => r.post('hd', { stream: page.id, hd }), asked: () => r.serving().at(-1).received.filter(one => one.type === 'hd').map(one => one.on) })
}
await check('a face is hd only when all it consists of has a sharp version, whole and of the clip there now', async () => {
  const r = await sharpRig(['smile', 'thinking'], { faces: 2 })
  const hd = async () => (await r.status()).faces.find(face => face.id === r.id).hd
  same([await hd(), (await r.status()).faces.find(face => face.id === r.ids[1]).hd, r.page.of('state').at(-1).face.hd], [true, false, true])
  const smile = join(r.folder, 'moods', 'smile')
  const kept = readFileSync(join(smile, 'hd', 'hd.json'), 'utf8')
  for (const [what, spoil, mend] of [
    ['not finished', () => rmSync(join(smile, 'hd', 'hd.json')), () => writeFileSync(join(smile, 'hd', 'hd.json'), kept)],
    ['unreadable', () => writeFileSync(join(smile, 'hd', 'hd.json'), 'null'), () => writeFileSync(join(smile, 'hd', 'hd.json'), kept)],
    ['of another size', () => writeFileSync(join(smile, 'hd', 'hd.json'), kept.replace('1920', '1280')), () => writeFileSync(join(smile, 'hd', 'hd.json'), kept)],
    ['a file short', () => rmSync(join(smile, 'hd', 'idle.webm')), () => writeFileSync(join(smile, 'hd', 'idle.webm'), 'x')],
    ['of the clip before', () => writeFileSync(join(smile, 'clip.npz'), 'another clip'), () => sharp(smile)],
    ['another mood without one', () => moody(r, r.id, ['concerned']), () => sharp(join(r.folder, 'moods', 'concerned'))],
  ]) {
    spoil()
    same(await hd(), false, what)
    mend()
    same(await hd(), true, `${what}, mended`)
  }
  // A single picture has closed eyes of its own size.
  const lids = { x: 5, y: 6, width: 700, height: 200, count: 4 }
  writeFileSync(join(r.facesDir, r.ids[1], 'baked', 'clip.npz'), 'still')
  sharp(join(r.facesDir, r.ids[1]), lids)
  const still = (await r.status()).faces.find(face => face.id === r.ids[1])
  same([still.kind, still.hd, still.hdLids, still.width], ['image', true, lids, 768])
  rmSync(join(r.facesDir, r.ids[1], 'hd', 'lids.png'))
  same((await r.status()).faces.find(face => face.id === r.ids[1]).hd, false)
})
await check('the page gets the large files of a face that is hd, and never a small one instead', async () => {
  const r = await sharpRig(['smile'])
  const file = async (name, mood, hd = '1') => { const answer = await r.send('GET', `/voice-face/file?id=${r.id}&name=${name}&mood=${mood}&hd=${hd}`); return [answer.status, answer.raw.toString('latin1')] }
  same(await file('idle', 'smile'), [200, 'large smile clip.npz'])
  same(await file('idle', ''), [200, 'large neutral clip.npz'])
  same(await file('picture', 'smile'), [200, 'large neutral clip.npz'])
  same(await file('idle', 'smile', '0'), [200, 'smile idle.webm'])
  for (const name of ['lids', 'hd.json', 'clip.npz', '../idle']) same((await file(name, ''))[0], 404, name)
  rmSync(join(r.folder, 'moods', 'smile', 'hd', 'hd.json'))
  for (const mood of ['', 'smile']) same((await file('idle', mood))[0], 404, `without the sharp version of smile, ${mood}`)
  same((await file('idle', 'smile', ''))[0], 200)
})
await check('large pictures are only drawn when the page asks for them, and it hears how that stands', async () => {
  const r = await sharpRig()
  await r.speak(r.page.id, 1)
  await until('done', () => r.page.of('done').length === 1)
  same([r.page.of('hd').length, r.asked()], [0, []], 'a page that knows nothing of it')
  same((await r.post('hd', { stream: 'x', hd: true })).status, 404)
  for (const hd of [undefined, 'yes', 1, null]) same((await r.ask(hd)).status, 400, String(hd))
  same((await r.ask(true)).status, 200)
  await until('large', () => r.page.hd().length === 2)
  same([r.page.hd(), r.asked(), r.page.of('hd')[0]], [['loading', 'ready'], [true], { type: 'hd', state: 'loading', why: '', message: '', bytes: 0 }])
  r.how.silent = true
  await r.speak(r.page.id, 2)
  r.serving()[0].send({ type: 'frame', job: 2, n: 0, base: 0, side: 640 }, JPEG)
  r.serving()[0].send({ type: 'frame', job: 2, n: 1, base: 1, side: 1920 }, JPEG)
  await until('both', () => r.page.of('frame').filter(one => one.job === 2).length === 2)
  same(r.page.of('frame').map(one => one.side), [768, 768, 768, 640, 1920], 'each says its size')
  // What the service finds out by itself is passed on.
  r.serving()[0].send({ type: 'hd', state: 'off', why: 'slow', message: 'Too busy.' })
  r.serving()[0].send({ type: 'hd', state: 'ready', why: '', message: '' })
  await until('told', () => r.page.hd().length === 4)
  same([r.page.hd().slice(2), r.page.of('hd')[2].message], [['off slow', 'ready'], 'Too busy.'])
  // Asked once more it is answered once more.
  await r.ask(true)
  await until('answered', () => r.page.hd().at(-1) === 'ready' && r.page.hd().length > 4)
  const before = r.page.hd().length
  await r.ask(false)
  await until('small again', () => r.page.hd().length > before)
  await sleep(20)
  same([r.page.hd().slice(before), r.asked()], [['off'], [true, true, false]])
})
await check('the wish outlives sleep, a new load and another face, and ends with the stream', async () => {
  const r = await sharpRig(['smile'], { faces: 2, idleMs: 80 })
  await r.ask(true)
  await until('large', () => r.page.hd().at(-1) === 'ready')
  await until('asleep', () => r.page.state() === 'asleep')
  same(r.page.hd().at(-1), 'off')
  await r.post('wake', { stream: r.page.id })
  await until('large again', () => r.page.state() === 'ready' && r.page.hd().at(-1) === 'ready')
  same(r.asked(), [true])
  await r.post('select', { id: r.ids[1] })
  await until('small', () => r.page.hd().at(-1) === 'off none')
  assert(r.page.of('hd').at(-1).message.includes('no sharp version'), r.page.of('hd').at(-1).message)
  await r.post('select', { id: r.id })
  await until('large once more', () => r.page.hd().at(-1) === 'ready')
  const service = r.serving().at(-1)
  const next = await r.listen()
  await sleep(30)
  same([next.of('hd').length, service.received.filter(one => one.type === 'hd').map(one => one.on)], [0, [true, false]], 'the next page')
  same((await r.ask(true)).status, 404, 'the page before')
})
await check('when memory gets short it is let go of, and it comes back when there is some', async () => {
  const kept = os.freemem
  let free = 40 * 2 ** 30
  os.freemem = () => free
  syncBuiltinESMExports()
  try {
    const total = os.totalmem() / 2 ** 30
    const r = await sharpRig(['smile'], { maxMemoryGb: total - 20, memoryWatchMs: 10 })
    await r.ask(true)
    await until('large', () => r.page.hd().at(-1) === 'ready')
    free = 10 * 2 ** 30
    await until('small', () => r.page.hd().at(-1) === 'off memory')
    assert(r.page.of('hd').at(-1).message.startsWith('There is not enough free memory for the sharp picture'), r.page.of('hd').at(-1).message)
    await sleep(50)
    same([r.asked(), r.page.hd()], [[true, false], ['loading', 'ready', 'off memory']], 'said once')
    // Enough for the face, but not for loading them again.
    free = 20.2 * 2 ** 30
    await sleep(40)
    same(r.asked(), [true, false])
    free = 40 * 2 ** 30
    await until('large again', () => r.page.hd().at(-1) === 'ready')
    same(r.page.state(), 'ready', 'the face was there all the time')
  } finally {
    os.freemem = kept
    syncBuiltinESMExports()
  }
})

console.log('== 6. when it breaks ==')
await check('killed in the middle of a sentence it comes back once by itself, and then no more', async () => {
  const r = await ready()
  r.how.silent = true
  await r.speak(r.page.id, 1)
  r.serving()[0].exit(137)
  await until('back', () => r.serving().length === 2 && r.page.state() === 'ready')
  same(r.page.of('state').some(one => one.state === 'failed'), false)
  r.serving()[1].exit(1)
  await until('failed', () => r.page.state() === 'failed')
  await sleep(60)
  same([r.serving().length, (await r.status()).message], [2, 'The face service stopped.'])
  await r.post('show', { shown: true })
  await until('asked again', () => r.page.state() === 'ready')
  same(r.serving().length, 3)
})
await check('where nothing is installed it says what to do, and does not try again', async () => {
  for (const [settings, words] of [[{}, ['Remove it in the setup']], [{ distro: 'Debian' }, ['your Linux Debian', '"distro"', 'in its setup']]]) {
    const r = await rig({ shown: true, ...settings })
    r.how.missing = true
    const page = await r.listen()
    await until('failed', () => page.state() === 'failed')
    await sleep(40)
    const { message } = await r.status()
    same([r.serving().length, message], [1, installHint(settings.distro ?? LINUX_NAME)])
    assert(words.every(word => message.includes(word)) && !message.includes('install.sh'), message)
  }
})
await check('a service that talks rubbish is ended', async () => {
  const r = await ready()
  r.serving()[0].stdout.write(Buffer.alloc(16, 0xff))
  await until('a new one', () => r.serving().length === 2)
  await until('ready', () => r.page.state() === 'ready')
  same(r.alive().length, 1)
})

await check('one that is there but has no engines for this card says so itself, and is not tried again', async () => {
  const r = await rig({ shown: true })
  r.how.unbuilt = true
  const page = await r.listen()
  await until('failed', () => page.state() === 'failed')
  await sleep(40)
  same([r.serving().length, (await r.status()).message], [1, 'There are no engines for this graphics card. The setup of the app makes them.'])
})
await check('without room in memory nothing is started, it says why, and it is tried again when asked', async () => {
  const r = await rig({ shown: true, maxMemoryGb: 1 })
  const page = await r.listen()
  await until('failed', () => page.state() === 'failed')
  await sleep(40)
  same(r.all.length, 0)
  assert(/^There is not enough free memory for the face: \d+ of \d+ GB are in use and it needs 3\./.test((await r.status()).message), (await r.status()).message)
  await r.post('show', { shown: true })
  same([page.of('state').filter(one => one.state === 'failed').length >= 2, page.state(), r.all.length], [true, 'failed', 0])
  await r.upload(PNG)
  await until('over', async () => (await r.status()).preparing === null)
  assert((await r.status()).problem.startsWith('There is not enough free memory'), (await r.status()).problem)
  await until('swept', () => readdirSync(r.facesDir).length === 2)
  same(r.all.length, 0)
})

console.log('== 7. faces ==')
await check('a picture becomes a face, is used, and is not kept', async () => {
  const r = await ready()
  const answer = await r.upload(PNG)
  same([answer.status, typeof answer.json().preparing], [202, 'number'])
  await until('prepared', async () => (await r.status()).preparing === null)
  const status = await r.status()
  same([status.faces.length, status.problem], [2, ''])
  assert(status.selected !== r.ids[0] && /^[0-9a-f]{12}$/.test(status.selected), status.selected)
  same(readdirSync(join(r.facesDir, status.selected)).sort(), ['baked', 'face.json', 'given.json', 'picture.jpg'])
  const maker = r.all.find(one => one.kind === 'prepare')
  same(maker.uploaded, PNG.length)
  same(r.most(), 1, 'the card has room for one of them')
  await until('the new face', () => r.page.state() === 'ready' && r.serving().at(-1).face.includes(status.selected))
  same((await r.send('GET', `/voice-face/file?id=${status.selected}&name=picture`)).raw.length, JPEG.length)
})
await check('a clip becomes a moving face: the page gets it to play, and a sentence begins on the picture it says', async () => {
  const r = await ready()
  r.how.frames = 260
  same((await r.upload(MP4)).status, 202)
  await until('prepared', async () => (await r.status()).preparing === null)
  const { selected, faces, problem } = await r.status()
  same(problem, '')
  const { id, kind, width, height, frames, head, lids } = faces.find(one => one.id === selected)
  same([id !== r.ids[0], kind, width, height, frames, head, lids], [true, 'video', 640, 640, 130, undefined, undefined])
  same(readdirSync(join(r.facesDir, selected)).sort(), ['baked', 'face.json', 'given.json', 'idle.webm', 'picture.jpg'])
  const idle = await r.send('GET', `/voice-face/file?id=${selected}&name=idle`)
  same([idle.status, idle.headers['content-type'], idle.raw.length], [200, 'video/webm', WEBM.length])
  await until('the new face', () => r.page.state() === 'ready' && r.serving().at(-1).face.includes(selected))
  const service = r.serving().at(-1)
  assert(service.face.endsWith(`/${selected}/baked`) && service.script.includes('/avatar-engine/serve.py'), service.script)
  same((await r.speak(r.page.id, 1, '&base=211')).status, 202)
  await until('done', () => r.page.of('done').length === 1)
  same(service.received, [{ type: 'speak', job: 1, base: 211, bytes: WAV.length }])
  same(r.page.of('frame').length, 3)
})
await check('a single picture is used as it is: where its head and its closed eyes are goes to the page, and its other files are left to the service', async () => {
  const first = await rig({ shown: true })
  const folder = join(first.facesDir, first.ids[0])
  writeFileSync(join(folder, 'baked', 'clip.npz'), 'x')
  writeFileSync(join(folder, 'lids.png'), PNG)
  const about = { kind: 'image', width: 768, height: 768, frames: 1, head: { x: 1, y: 2, width: 3, height: 4 }, lids: { x: 5, y: 6, width: 7, height: 8, count: 4 } }
  writeFileSync(join(folder, 'face.json'), JSON.stringify(about))
  const page = await first.listen()
  await until('ready', () => page.state() === 'ready')
  const [face] = (await first.status()).faces
  same([face.kind, face.frames, face.head, face.lids], ['image', 1, about.head, about.lids])
  same(first.serving()[0].face, `${linuxPath(folder)}/baked`)
  same((await first.speak(page.id, 1)).status, 202)
  await until('done', () => page.of('done').length === 1)
  same([(await first.send('GET', `/voice-face/file?id=${first.ids[0]}&name=lids`)).raw.equals(PNG), readdirSync(join(folder, 'baked'))], [true, ['clip.npz']])
})
await check('only with the word that it is no real person, and only one at a time', async () => {
  const r = await rig()
  same((await r.upload(PNG, '')).status, 400)
  same((await r.upload(PNG, '?generated=no')).status, 400)
  same(readdirSync(r.facesDir).length, 2, 'folders')
  r.how.prepare = 'slow'
  same((await r.upload(PNG)).status, 202)
  same((await r.upload(PNG)).status, 409)
  await until('at work', () => r.alive().length === 1)
  await r.dispose()
  same(r.alive().length, 0)
})
await check('what is no picture, or too large, is refused by its own bytes and leaves nothing', async () => {
  const r = await rig({ maxImageBytes: 500 })
  same((await r.upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).status, 415)
  same((await r.upload(Buffer.alloc(0))).status, 415)
  same((await r.upload(Buffer.concat([PNG, Buffer.alloc(5000)]))).status, 413)
  await until('swept', () => readdirSync(r.facesDir).length === 2)
  same(r.all.length, 0)
  for (const [bytes, kind] of [[PNG, 'image'], [JPEG, 'image'], [Buffer.from('RIFF....WEBPVP8 '), 'image'], [Buffer.from('\0\0\0 ftypisom'), 'video'], [Buffer.from('GIF89a......'), undefined]]) same(avatars.sniffUpload(bytes), kind)
})
await check('a picture without a face says so, leaves nothing, and the face before stays', async () => {
  const r = await ready()
  r.how.prepare = 'refuse'
  await r.upload(PNG)
  await until('over', async () => (await r.status()).preparing === null)
  const status = await r.status()
  same([status.problem, status.faces.length, status.selected], ['No face was found in the picture.', 1, r.ids[0]])
  await until('swept', () => readdirSync(r.facesDir).length === 2)
  await until('back', () => r.page.state() === 'ready')
})
await check('choosing another face changes the service; deleting the one in use ends it and all its files', async () => {
  const r = await ready({ faces: 2 })
  await r.post('select', { id: r.ids[1] })
  await until('changed', () => r.serving().length === 2 && r.page.state() === 'ready')
  assert(r.serving()[1].face.includes(r.ids[1]))
  same(r.most(), 1)
  const { faces, selected, state } = (await r.post('delete', { id: r.ids[1] })).json()
  same([faces.length, selected, state, r.alive().length, existsSync(join(r.facesDir, r.ids[1]))], [1, '', 'off', 0, false])
})
await check('no id leads out of the folder', async () => {
  const r = await rig()
  for (const id of ['..', '../..', r.ids[0] + '/..', '..\\..', 'C:', '']) {
    same((await r.post('select', { id })).status, 404, id)
    same((await r.post('delete', { id })).status, 404, id)
    same((await r.send('GET', `/voice-face/file?id=${encodeURIComponent(id)}&name=picture`)).status, 404, id)
  }
  for (const name of ['face.json', '../state.json', 'constructor', 'lids']) same((await r.send('GET', `/voice-face/file?id=${r.ids[0]}&name=${encodeURIComponent(name)}`)).status, 404, name)
})
await check('what a stopped preparation left is removed at the next start', async () => {
  const first = await rig()
  mkdirSync(join(first.facesDir, 'abcdefabcdef'))
  writeFileSync(join(first.facesDir, 'abcdefabcdef', 'upload'), PNG)
  await rig({ dir: first.facesDir })
  await until('swept', () => !existsSync(join(first.facesDir, 'abcdefabcdef')))
})

console.log('== 8. the moods a face has ==')
const MOODS = [...FACE_MOODS]
/** Everything in a folder with what is in it, but for what begins like one of `but`. */
const contents = (folder, but = []) => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter(one => one.isFile()).map(one => join(one.parentPath, one.name).slice(folder.length + 1).replaceAll('\\', '/'))
  .filter(name => !but.some(start => name.startsWith(start))).sort().map(name => [name, readFileSync(join(folder, name), 'latin1')]))
/** A rig whose first face is a clip with these moods. */
const clipRig = async (moods, options) => { const r = await rig(options); moody(r, r.ids[0], moods); return Object.assign(r, { id: r.ids[0], folder: join(r.facesDir, r.ids[0]) }) }

await check('a mood is deleted, and only that; the calm clip stays', async () => {
  const r = await clipRig(MOODS)
  for (const folder of ['', ...MOODS.map(mood => `moods/${mood}`)]) sharp(join(r.folder, folder))
  const before = contents(r.facesDir, [`${r.id}/moods/smile/`])
  const { faces } = (await r.post('moods/delete', { id: r.id, mood: 'smile' })).json()
  same([faces[0].moods, faces[0].hd, contents(r.facesDir), existsSync(join(r.folder, 'moods', 'smile'))], [MOODS.slice(1), true, before, false])
  same((await r.post('moods/delete', { id: r.id, mood: 'smile' })).status, 200, 'one it does not have')
  same((await r.post('moods/delete', { id: r.id, mood: 'neutral' })).status, 409)
  same(contents(r.facesDir), before)
})
await check('the page that shows the face hears at once that a mood is gone, and the service goes on', async () => {
  const r = await clipRig(['smile', 'thinking'], { shown: true })
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  await r.post('moods/delete', { id: r.id, mood: 'smile' })
  await until('told', () => page.of('state').at(-1).face.moods.length === 1)
  same([page.of('state').at(-1).face.moods, page.state(), r.serving().length], [['thinking'], 'ready', 1])
  same((await r.speak(page.id, 1, '&mood=smile&from=thinking')).status, 202)
  await until('done', () => page.of('done').length === 1)
  same(r.serving()[0].received, [{ type: 'speak', job: 1, from: 'thinking', bytes: WAV.length }])
})
await check('no id and no name leads anywhere else', async () => {
  const r = await clipRig(['smile'])
  const [before, outside] = [contents(r.facesDir), join(r.facesDir, 'outside')]
  mkdirSync(outside)
  writeFileSync(join(outside, 'face.json'), '{}')
  for (const id of ['..', '../..', 'outside', `${r.id}/..`, `${r.id}/clip`, 'C:', '', 7, null, undefined, ['x']]) same((await r.post('moods/delete', { id, mood: 'smile' })).status, 404, String(id))
  for (const mood of ['angry', '..', '../smile', 'smile/', 'SMILE', '', 'constructor', 7, null, undefined, ['smile']]) same((await r.post('moods/delete', { id: r.id, mood })).status, 404, String(mood))
  rmSync(outside, { recursive: true })
  same([contents(r.facesDir), r.all.length], [before, 0])
})
await check('nothing here makes a mood or a sharp version, and the status has no word of it', async () => {
  const r = await clipRig([])
  const status = await r.status()
  same(['making', 'queue', 'clips'].filter(name => name in status), [])
  for (const path of ['make', 'cancel', 'clip', 'use', 'drop']) same(r.routes.has(`/voice-face/moods/${path}`), false, path)
  same(r.all.length, 0)
})

console.log('== 9. the voice and the effect of a face ==')
const { FACE_EFFECTS } = await import('../../server/avatar/faces.ts')
/** The voice and the effect of each face, the first one first. */
const looksOf = (r, status) => r.ids.map(id => status.faces.find(face => face.id === id)).map(({ voice, effect }) => [voice, effect])
const lookFile = (r, at = 0) => join(r.facesDir, r.ids[at], 'look.json')
/** What is in the file; undefined without one. */
const lookSaved = (r, at) => existsSync(lookFile(r, at)) ? JSON.parse(readFileSync(lookFile(r, at), 'utf8')) : undefined
await check('every face begins with the default voice and no effect, and what is chosen is its own', async () => {
  const r = await rig({ faces: 2 })
  same([looksOf(r, await r.status()), lookSaved(r)], [[['', ''], ['', '']], undefined])
  const chosen = await r.post('look', { id: r.ids[0], voice: 'bf_emma', effect: 'snow' })
  same([chosen.status, looksOf(r, chosen.json())], [200, [['bf_emma', 'snow'], ['', '']]])
  same([lookSaved(r), lookSaved(r, 1)], [{ voice: 'bf_emma', effect: 'snow' }, undefined])
  assert(!existsSync(`${lookFile(r)}.tmp`), 'it was not put in place')
  for (const effect of FACE_EFFECTS) same(looksOf(r, (await r.post('look', { id: r.ids[1], effect })).json()), [['bf_emma', 'snow'], ['', effect]])
})
await check('only what is given changes, and nothing between the quotes clears it', async () => {
  const r = await rig()
  const look = async change => [looksOf(r, (await r.post('look', { id: r.ids[0], ...change })).json())[0], lookSaved(r)]
  same(await look({ voice: 'am_adam' }), [['am_adam', ''], { voice: 'am_adam' }])
  same(await look({ effect: 'gold' }), [['am_adam', 'gold'], { voice: 'am_adam', effect: 'gold' }])
  same(await look({}), [['am_adam', 'gold'], { voice: 'am_adam', effect: 'gold' }])
  same(await look({ voice: '' }), [['', 'gold'], { effect: 'gold' }])
  same(await look({ voice: 'af_sky', effect: '' }), [['af_sky', ''], { voice: 'af_sky' }])
  same(await look({ voice: '' }), [['', ''], {}])
})
await check('it is kept over a restart, and goes with the face', async () => {
  const first = await rig({ faces: 2 })
  same((await first.post('look', { id: first.ids[1], voice: 'bm_george', effect: 'rain' })).status, 200)
  await first.dispose()
  const second = Object.assign(await rig({ dir: first.facesDir }), { ids: first.ids })
  same(looksOf(second, await second.status()), [['', ''], ['bm_george', 'rain']])
  const { faces } = (await second.post('delete', { id: first.ids[1] })).json()
  same([faces.length, existsSync(join(first.facesDir, first.ids[1]))], [1, false])
  same((await second.post('look', { id: first.ids[1], voice: 'bm_george' })).status, 404, 'it is gone')
  same(existsSync(join(first.facesDir, first.ids[1])), false, 'and does not come back')
})
await check('a file that is damaged is no look, and one bad field does not lose the other', async () => {
  for (const [text, look, logged] of [
    ['{"voice":"af_heart","eff', ['', ''], 1], ['', ['', ''], 1], ['null', ['', ''], 0], ['[]', ['', ''], 0], ['7', ['', ''], 0],
    ['{"voice":"../af","effect":"rain"}', ['', 'rain'], 0], ['{"voice":7,"effect":"gold"}', ['', 'gold'], 0],
    ['{"voice":"af_heart","effect":"fog"}', ['af_heart', ''], 0], ['{"voice":"af_heart","effect":["rain"]}', ['af_heart', ''], 0],
  ]) {
    const before = await rig()
    await before.dispose()
    writeFileSync(lookFile(before), text)
    const r = Object.assign(await rig({ dir: before.facesDir }), { ids: before.ids })
    same([looksOf(r, await r.status()), looksOf(r, await r.status())], [[look], [look]], text)
    same(r.logs.filter(line => line.includes('could not be read')).length, logged, `${text} in the log`)
    // The next choice makes it whole again.
    same(looksOf(r, (await r.post('look', { id: r.ids[0], effect: 'embers' })).json()), [[look[0], 'embers']], text)
    same(lookSaved(r), { ...look[0] === '' ? {} : { voice: look[0] }, effect: 'embers' }, text)
  }
})
await check('what cannot be a voice, an effect there is not, and a face there is not are refused, and change nothing', async () => {
  const r = await rig()
  await r.post('look', { id: r.ids[0], voice: 'af_heart', effect: 'rain' })
  const before = contents(r.facesDir)
  for (const voice of ['AF_HEART', 'af heart', 'af-heart', '../af', 'a'.repeat(41), 'af_heart\n', 7, null, ['af_heart'], {}]) {
    same((await r.post('look', { id: r.ids[0], voice, effect: 'gold' })).status, 400, `the voice ${JSON.stringify(voice)}`)
  }
  for (const effect of ['fog', 'RAIN', 'constructor', 'rain ', 0, null, ['rain'], {}]) {
    same((await r.post('look', { id: r.ids[0], voice: 'af_sky', effect })).status, 400, `the effect ${JSON.stringify(effect)}`)
  }
  for (const id of ['..', '../..', `${r.ids[0]}/..`, 'C:', '', 'abcdefabcdef', 7, null, undefined, [r.ids[0]]]) {
    same((await r.post('look', { id, voice: 'af_sky' })).status, 404, String(id))
  }
  same((await r.send('POST', '/voice-face/look', { body: 'x' })).status, 400)
  same((await r.send('GET', '/voice-face/look')).status, 405)
  same([contents(r.facesDir), looksOf(r, await r.status())], [before, [['af_heart', 'rain']]])
  same((await r.post('look', { id: r.ids[0], voice: 'a'.repeat(40) })).status, 200)
})
await check('one that cannot be saved is said, and nothing has changed', async () => {
  const r = await rig()
  mkdirSync(lookFile(r))
  same((await r.post('look', { id: r.ids[0], voice: 'af_sky' })).status, 500)
  same(looksOf(r, await r.status()), [['', '']])
})
await check('the page with the face is told at once, and the service goes on as it was', async () => {
  const r = await ready({ faces: 2 })
  const [service] = r.serving()
  r.how.silent = true
  await r.speak(r.page.id, 1)
  same(['voice', 'effect'].map(name => r.page.of('state').at(-1).face[name]), ['', ''])
  await r.post('look', { id: r.ids[0], voice: 'bf_emma', effect: 'embers' })
  await until('the look', () => r.page.of('state').at(-1).face.effect === 'embers')
  const { state, shown, face } = r.page.of('state').at(-1)
  same([state, shown, face.id, face.voice], ['ready', true, r.ids[0], 'bf_emma'])
  // Of another face it hears when that is chosen.
  await r.post('look', { id: r.ids[1], voice: 'am_adam' })
  await sleep(30)
  same([r.page.of('state').at(-1).face.voice, r.serving().length, service.exited, service.cancels, r.all.length], ['bf_emma', 1, false, 0, 1])
  service.draw(1, 2)
  await until('the sentence', () => r.page.of('done').length === 1)
  await r.post('select', { id: r.ids[1] })
  await until('the other face', () => r.page.state() === 'ready' && r.page.of('state').at(-1).face.voice === 'am_adam')
})
await check('it loads nothing: not a face that sleeps, not one that is hidden', async () => {
  const asleep = await ready({ idleMs: 40 })
  await until('asleep', () => asleep.page.state() === 'asleep')
  await asleep.post('look', { id: asleep.ids[0], voice: 'af_sky', effect: 'snow' })
  await until('the look', () => asleep.page.of('state').at(-1).face.voice === 'af_sky')
  await sleep(40)
  same([asleep.serving().length, asleep.page.state()], [1, 'asleep'])
  const hidden = await rig()
  await hidden.post('look', { id: hidden.ids[0], voice: 'af_sky' })
  await sleep(30)
  same([hidden.all.length, (await hidden.status()).shown], [0, false])
})
await check('the clips count as the same ones, and the order stays', async () => {
  const r = await clipRig(['smile'], { faces: 2 })
  sharp(r.folder)
  const told = status => status.faces.map(({ voice: _voice, effect: _effect, ...rest }) => rest)
  const [before, files] = [await r.status(), contents(r.facesDir)]
  await sleep(20)
  for (const id of [...r.ids].reverse()) await r.post('look', { id, voice: 'af_sky', effect: 'gold' })
  same(told(await r.status()), told(before))
  const now = contents(r.facesDir)
  for (const id of r.ids) delete now[`${id}/look.json`]
  same([now, r.all.length], [files, 0])
})
await check('a picture that has a moving clip in its folder is that clip, with the moods of the clip and the look it had, and keeps it when a mood goes', async () => {
  const r = await clipRig(['smile'])
  // As it lies there when a clip was made of the picture: whole by itself, with the picture's own files outside, and `used` once it counts.
  const calm = join(r.folder, 'clip')
  mkdirSync(join(calm, 'baked'), { recursive: true })
  mkdirSync(join(calm, 'moods', 'thinking'), { recursive: true })
  for (const file of ['idle.webm', 'clip.npz']) writeFileSync(join(calm, 'moods', 'thinking', file), 'of the clip')
  writeFileSync(join(calm, 'picture.jpg'), JPEG)
  writeFileSync(join(calm, 'idle.webm'), 'the calm clip')
  writeFileSync(join(calm, 'baked', 'clip.npz'), 'the calm clip')
  writeFileSync(join(calm, 'face.json'), JSON.stringify({ kind: 'video', width: 640, height: 640, frames: 133 }))
  writeFileSync(join(r.folder, 'face.json'), JSON.stringify({ kind: 'image', width: 768, height: 768, frames: 1 }))
  await r.post('look', { id: r.id, voice: 'bf_emma', effect: 'rain' })
  const [before] = (await r.status()).faces
  same([before.kind, before.moods], ['image', ['smile']], 'not yet')
  writeFileSync(join(calm, 'used'), '')
  const status = await r.status()
  same([status.faces[0].kind, status.faces[0].frames, status.faces[0].moods, looksOf(r, status)], ['video', 133, ['thinking'], [['bf_emma', 'rain']]])
  same((await r.send('GET', `/voice-face/file?id=${r.id}&name=idle`)).raw.toString(), 'the calm clip')
  await r.post('look', { id: r.id, effect: 'snow' })
  same([lookSaved(r), existsSync(join(calm, 'look.json'))], [{ voice: 'bf_emma', effect: 'snow' }, false])
  same((await r.post('moods/delete', { id: r.id, mood: 'thinking' })).status, 200)
  same([looksOf(r, await r.status()), (await r.status()).faces[0].moods, existsSync(join(r.folder, 'moods', 'smile'))], [[['bf_emma', 'snow']], [], true])
})

console.log('== 10. who a face is ==')
const { PERSONA_CAP } = await import('../../server/avatar/faces.ts')
const { chosenPersona } = await import('../../server/avatar/voice-avatar.ts')
const personaFile = (r, at = 0) => join(r.facesDir, r.ids[at], 'persona.txt')
/** The persona of each face in a status, the first one first. */
const personasOf = (r, status) => r.ids.map(id => status.faces.find(face => face.id === id).persona)
/** What the talking model gets of the chosen face, without the name; the name has to be the one the status says. */
const toldPersona = async (r) => {
  const { selected, faces } = await r.status()
  const [first, ...rest] = chosenPersona().split('\n')
  const { name } = faces.find(face => face.id === selected)
  same(first, rest.length === 0 ? `Your name is ${name}.` : `Your name is ${name}. This name counts, also where what follows gives you another one.`)
  return rest.join('\n')
}
await check('a face has no persona until it is given one, by hand or in the settings, and the talking model gets that of the chosen one', async () => {
  const r = await rig({ faces: 2 })
  same([personasOf(r, await r.status()), await toldPersona(r)], [['', ''], ''])
  writeFileSync(personaFile(r), '\ufeffAn old sea captain.\r\n\r\n  Speaks   slowly, in\tshort lines. \r\nCounts in fathoms.\r\n')
  const captain = 'An old sea captain.\nSpeaks slowly, in short lines.\nCounts in fathoms.'
  same([personasOf(r, await r.status()), await toldPersona(r)], [[captain, ''], captain], 'written by hand, while the face is hidden')
  const given = await r.post('look', { id: r.ids[1], persona: ' A desert nomad. \n\n\n Dry humour. ' })
  same([given.status, personasOf(r, given.json()), await toldPersona(r)], [200, [captain, 'A desert nomad.\nDry humour.'], captain])
  same([readFileSync(personaFile(r, 1), 'utf8'), existsSync(`${personaFile(r, 1)}.tmp`)], ['A desert nomad.\nDry humour.\n', false])
  await r.post('select', { id: r.ids[1] })
  same(await toldPersona(r), 'A desert nomad.\nDry humour.')
  await r.post('look', { id: r.ids[1], persona: '' })
  same([await toldPersona(r), personasOf(r, await r.status())], ['', [captain, '']])
  await r.dispose()
  same(chosenPersona(), '', 'without the avatars')
})
await check('an empty file, white space and one that cannot be read are no persona', async () => {
  const r = await rig()
  for (const text of ['', '\ufeff', ' \r\n\t\n \u2028 ']) {
    writeFileSync(personaFile(r), text)
    same([personasOf(r, await r.status()), await toldPersona(r)], [[''], ''], JSON.stringify(text))
  }
  rmSync(personaFile(r))
  mkdirSync(personaFile(r))
  same([personasOf(r, await r.status()), await toldPersona(r)], [[''], ''], 'a folder')
  same((await r.post('look', { id: r.ids[0], persona: 'x' })).status, 500, 'it cannot be saved')
  same(personasOf(r, await r.status()), [''])
})
await check('a file that is too long is cut, and the settings refuse to save one', async () => {
  const r = await rig()
  same(PERSONA_CAP, 600)
  writeFileSync(personaFile(r), `${'a'.repeat(599)}\u{1f600} and more`)
  same(await toldPersona(r), `${'a'.repeat(599)}\ufffd`, 'no half of a character')
  writeFileSync(personaFile(r), `${'a'.repeat(599)}   b c`)
  same(await toldPersona(r), 'a'.repeat(599), 'nor a space at the end')
  const before = contents(r.facesDir)
  for (const persona of ['a'.repeat(601), 7, null, ['a'], {}, true]) same((await r.post('look', { id: r.ids[0], persona })).status, 400, JSON.stringify(persona).slice(0, 20))
  same((await r.post('look', { id: r.ids[0], persona: 'a', effect: 'fog' })).status, 400, 'beside an effect there is not')
  same(contents(r.facesDir), before)
  same((await r.post('look', { id: r.ids[0], persona: ` ${'b'.repeat(300)}   ${'b'.repeat(299)} ` })).status, 200, 'what is left out does not count')
  same((await toldPersona(r)).length, 600)
})
await check('it and the look are saved apart, and it goes with the face', async () => {
  const r = await rig({ faces: 2 })
  const long = `${'word '.repeat(200)}`
  writeFileSync(personaFile(r), long)
  await r.post('look', { id: r.ids[0], voice: 'bf_emma' })
  same(readFileSync(personaFile(r), 'utf8'), long, 'a change of voice leaves the file of the user alone')
  same((await r.post('look', { id: r.ids[0], persona: 'A jungle queen.' })).status, 200)
  same([lookSaved(r), looksOf(r, await r.status())[0], await toldPersona(r)], [{ voice: 'bf_emma' }, ['bf_emma', ''], 'A jungle queen.'])
  await r.post('look', { id: r.ids[1], persona: 'Nobody.' })
  same(lookSaved(r, 1), undefined)
  await r.post('look', { id: r.ids[1], persona: 'Somebody.', effect: 'rain' })
  same([lookSaved(r, 1), personasOf(r, await r.status())], [{ effect: 'rain' }, ['A jungle queen.', 'Somebody.']])
  await r.post('delete', { id: r.ids[0] })
  same([existsSync(join(r.facesDir, r.ids[0])), chosenPersona()], [false, ''])
  same([(await r.post('look', { id: r.ids[0], persona: 'Back again.' })).status, existsSync(join(r.facesDir, r.ids[0]))], [404, false])
})
await check('nothing is loaded for it, and the service never hears of it', async () => {
  const r = await ready()
  await r.post('look', { id: r.ids[0], persona: 'A jungle queen.' })
  await until('the persona', () => r.page.of('state').at(-1).face.persona === 'A jungle queen.')
  same([r.page.state(), r.all.length, r.serving()[0].exited], ['ready', 1, false])
  assert(!JSON.stringify(r.serving()[0].received).includes('jungle') && !r.serving()[0].script.includes('jungle'), 'it was told')
})

console.log('== 11. chance ==')
/** A clock and a chance to set, given to the avatars instead of the real ones. */
const calendar = (...day) => {
  const time = { at: new Date(...day).getTime(), chance: 0, asked: 0, now: () => time.at, random: () => { time.asked += 1; return time.chance } }
  return time
}
const savedState = r => JSON.parse(readFileSync(join(r.facesDir, 'state.json'), 'utf8'))
await check('chance never picks a face that is being deleted', async () => {
  const clock = calendar(2020, 11, 24, 8)
  const r = await rig({ faces: 3, clock })
  const { rm } = promises
  let seen
  promises.rm = async (...args) => {
    if (seen === undefined) {
      seen = []
      for (const chance of [0, 0.5, 0.999]) {
        clock.chance = chance
        seen.push((await r.post('select', { random: true })).json().selected)
      }
    }
    return rm(...args)
  }
  syncBuiltinESMExports()
  try {
    same((await r.post('delete', { id: r.ids[0] })).status, 200)
  } finally {
    promises.rm = rm
    syncBuiltinESMExports()
  }
  assert(seen.length === 3 && seen.every(id => r.ids.indexOf(id) > 0), JSON.stringify(seen))
  same((await r.status()).faces.length, 2)
})

console.log('== 12. what a face is called ==')
const { giveColour, giveName, NAME_CAP } = await import('../../server/avatar/names.ts')
/** What each face was given to be called, and in what colour. */
const givenFile = (r, at = 0) => join(r.facesDir, r.ids[at], 'given.json')
const givenOf = (r, at = 0) => JSON.parse(readFileSync(givenFile(r, at), 'utf8'))
/** The name and the colour of each face in a status, the first one first. */
const namesOf = (r, status) => r.ids.map(id => status.faces.find(face => face.id === id)).map(({ name, colour }) => ({ name, colour }))
/** How far a colour is from another, and how it stands out on the dark page. */
const parts = colour => [1, 3, 5].map(at => Number.parseInt(colour.slice(at, at + 2), 16))
const light = colour => parts(colour).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, at) => sum + v * [0.2126, 0.7152, 0.0722][at], 0)
await check('a face that nobody has named has a name and a colour of its own, the same over a restart and when others come and go', async () => {
  const r = await rig({ faces: 5 })
  const before = namesOf(r, await r.status())
  same([new Set(before.map(one => one.name)).size, new Set(before.map(one => one.colour)).size], [5, 5], JSON.stringify(before))
  same(r.ids.map((_, at) => givenOf(r, at)), before, 'saved')
  same([0, 1, 2, 3, 4].map(at => lookSaved(r, at)), Array.from({ length: 5 }), 'as nothing that the user has chosen')
  await r.post('delete', { id: r.ids[0] })
  await r.dispose()
  const next = Object.assign(await rig({ dir: r.facesDir }), { ids: r.ids.slice(1) })
  same(namesOf(next, await next.status()), before.slice(1))
})
await check('no name is given twice, however many there are, and the colours are told apart from one another and from a warning', () => {
  const [names, colours] = [[], []]
  for (let at = 0; at < 80; at += 1) names.push(giveName('abcdef012345', names))
  same([new Set(names).size, names.every(name => name.length <= NAME_CAP)], [80, true])
  assert(giveName('abcdef012345', [names[0].toUpperCase()]) !== names[0], 'written in another way it is the same name')
  for (let at = 0; at < 12; at += 1) colours.push(giveColour('abcdef012345', colours))
  const near = (one, other) => Math.hypot(...parts(one).map((v, at) => v - parts(other)[at]))
  colours.forEach((colour, at) => {
    assert((light(colour) + 0.05) / (light('#0a0d14') + 0.05) >= 6, `${colour} is hard to read`)
    for (const other of [...colours.slice(0, at), '#fbbf24', '#f87171']) assert(near(colour, other) >= 55, `${colour} is too near ${other}: ${near(colour, other)}`)
  })
})
await check('the user names it, with accents and spaces, beside its voice and its effect, and goes back with nothing', async () => {
  const r = await rig({ faces: 2 })
  const [given, other] = namesOf(r, await r.status())
  /** Without the names it had before, which are looked at below. */
  const chosenNow = (of) => { const { former: _former, ...look } = lookSaved(of); return look }
  const call = async name => { const { name: now, colour } = namesOf(r, (await r.post('look', { id: r.ids[0], name })).json())[0]; same(colour, given.colour); return now }
  await r.post('look', { id: r.ids[0], voice: 'af_sky', effect: 'gold' })
  same(await call('  Wilhelmina   Franc\u0327oise '), 'Wilhelmina Fran\u00e7oise', 'what is left out does not count')
  same([await call('  Zo\u0065\u0308 \u00a0 de la Cruz '), chosenNow(r)], ['Zo\u00eb de la Cruz', { voice: 'af_sky', effect: 'gold', name: 'Zo\u00eb de la Cruz' }])
  same(lookSaved(r).former, [given.name, 'Wilhelmina Fran\u00e7oise'])
  for (const name of ["O'Neil Jr.", 'Anne-Marie', '\u0141ucja', '\u5c0f\u6797', 'R2', 'Wilhelmina-Fran\u00e7oise']) same(await call(name), name)
  await r.post('look', { id: r.ids[0], effect: 'rain' })
  same(chosenNow(r), { voice: 'af_sky', effect: 'rain', name: 'Wilhelmina-Fran\u00e7oise' }, 'another choice leaves it')
  same([namesOf(r, await r.status())[1], givenOf(r)], [other, given])
  await r.dispose()
  const next = Object.assign(await rig({ dir: r.facesDir }), { ids: r.ids })
  same(namesOf(next, await next.status())[0].name, 'Wilhelmina-Fran\u00e7oise', 'after a restart')
  same(namesOf(next, (await next.post('look', { id: r.ids[0], name: ' ' })).json())[0], given)
  same([chosenNow(next), lookSaved(next).former.length], [{ voice: 'af_sky', effect: 'rain' }, 8], 'the last names it had')
})
await check('what cannot be a name is refused with the reason, beside something good as well, and changes nothing', async () => {
  const r = await rig()
  await r.post('look', { id: r.ids[0], name: 'Ada', voice: 'af_sky', persona: 'A baker.' })
  const before = contents(r.facesDir)
  for (const name of ['a'.repeat(NAME_CAP + 1), 'Ada\nLovelace', 'Ada\r', 'Ada\u2028', 'Ada\tL', '<b>Ada</b>', 'Ada &amp;', '"Ada"', '...', '- -', 'Ada\u0000', 'Ada\u202e', '\u{1f600}', 7, null, ['Ada'], {}, true]) {
    const refused = await r.post('look', { id: r.ids[0], name, effect: 'gold', persona: 'Nobody.' })
    same([refused.status, /at most 20 characters/.test(refused.json().error)], [400, true], JSON.stringify(name))
  }
  same((await r.post('look', { id: 'abcdefabcdef', name: 'Ada' })).status, 404, 'a face there is not')
  same(contents(r.facesDir), before)
})
await check('the names and colours that are put beside the faces count at once, and what is damaged there is chosen anew', async () => {
  const r = await rig({ faces: 2 })
  const [first, second] = namesOf(r, await r.status())
  writeFileSync(givenFile(r), '{"name":"Nova","colour":"#FF8F45"}\n')
  same(namesOf(r, await r.status()), [{ name: 'Nova', colour: '#ff8f45' }, second])
  assert(first.name !== 'Nova', 'it is one of the program\'s own')
  writeFileSync(givenFile(r), '{"name":"<i>","colour":"#123456"}')
  const mended = namesOf(r, await r.status())[0]
  same([mended.colour, /^[A-Z][a-z]+$/.test(mended.name), givenOf(r)], ['#123456', true, mended])
  for (const text of ['', 'null', '[]', '{"name":7,"colour":"red"}', '{"na']) {
    writeFileSync(givenFile(r), text)
    const anew = namesOf(r, await r.status())[0]
    same([/^[A-Z][a-z]+$/.test(anew.name), anew.name !== second.name, anew.colour !== second.colour, givenOf(r)], [true, true, true, anew], text)
  }
  // Where nothing can be written, it is the same one for as long as the app runs.
  rmSync(givenFile(r, 1))
  mkdirSync(givenFile(r, 1))
  same([namesOf(r, await r.status())[1], namesOf(r, await r.status())[1]], [second, second])
})
await check('the talking model is told the name, with a persona and without, and a new name is another persona', async () => {
  const r = await rig({ faces: 2 })
  const { name } = namesOf(r, await r.status())[0]
  same(chosenPersona(), `Your name is ${name}.`)
  await r.post('look', { id: r.ids[0], name: 'Ada' })
  same(chosenPersona(), 'Your name is Ada.')
  await r.post('look', { id: r.ids[0], persona: 'You are Dora.\nA baker.' })
  same(chosenPersona(), 'Your name is Ada. This name counts, also where what follows gives you another one.\nYou are Dora.\nA baker.')
  await r.post('select', { id: r.ids[1] })
  same(chosenPersona(), `Your name is ${namesOf(r, await r.status())[1].name}.`)
  await r.post('delete', { id: r.ids[1] })
  same(chosenPersona(), '', 'nobody is chosen')
})
await check('the page with the face is told of a new name at once, and nothing is loaded for it', async () => {
  const r = await ready()
  await r.post('look', { id: r.ids[0], name: 'Ada' })
  await until('the name', () => r.page.of('state').at(-1).face.name === 'Ada')
  same([r.page.state(), r.all.length, r.serving()[0].exited, r.page.of('state').at(-1).face.colour], ['ready', 1, false, givenOf(r).colour])
})

console.log('== 13. what a face remembers ==')
const { DIARY_LINES, diaryLine, LINE_CAP, MEMORY_CAPS } = await import('../../server/avatar/memory.ts')
const { looksSecret } = await import('../../server/host/secrets.ts')
const { search } = await import('../../server/avatar/recall.ts')
const { chosenMemory } = await import('../../server/avatar/voice-avatar.ts')
const STORY = `## Where you come from
You kept a lighthouse for thirty years, and the lamp still turns in your dreams.

## Habits
You count the gulls before breakfast, and you are never sure of the number.

## Greeting
Short and warm. "Kettle's on. Sit down."

## Bad news
Say it first. "The bridge is out. Two carts turned back."

## The others
Rowan and Ann share your bench. Annabel never does.
`
const DIARY = `# My diary
2020-12-20: The user is learning the accordion, and the neighbours know it.
2020-12-21: We laughed about the goat that ate the map.
- 2020-12-22: The user builds kites on Sundays; the paper one tore.
2020-12-23: The user wants to be called Captain until spring.
`
const USER = '## Who they are\nBuilds kites and flies them at the coast.\n\n## How they like to work\nMornings are for the hard things. No calls before ten.\n'
const NOW = new Date(2020, 11, 24, 12).getTime()
const memoryFile = (r, name, at = 0) => name === 'user' ? join(r.facesDir, 'user.md') : join(r.facesDir, r.ids[at], `${name}.md`)
const readFile = (r, name, at) => existsSync(memoryFile(r, name, at)) ? readFileSync(memoryFile(r, name, at), 'utf8') : undefined
const getText = async (r, name, id = r.ids[0]) => (await r.send('GET', `/voice-face/file?id=${id}&name=${name}`)).json()
/** Save a text over the one there is. */
const putText = async (r, name, text, id = r.ids[0]) => r.post('look', { ...name === 'user' ? {} : { id }, [name]: text, version: (await getText(r, name, id)).version })
const texts = (over = {}) => ({ story: STORY, diary: DIARY, older: '', user: USER, ...over })
const found = (words, over) => search(words, texts(over), NOW).map(({ from, about, text }) => `${from} ${about}: ${text}`)

await check('a lookup finds the section or the line that a question is about, also in other forms of its words, and nothing for what is not there', () => {
  for (const [words, first] of [
    ['accordion', 'diary 2020-12-20'], ['Do you remember the goat?', 'diary 2020-12-21'], ['which kites did the building go wrong with', 'diary 2020-12-22'],
    ['the lighthouse', 'story Where you come from'], ['where do you come from', 'story Where you come from'], ['your habits', 'story Habits'], ['how do you give bad news', 'story Bad news'],
    ['Rowan', 'story The others'], ['kite flying', 'user Who they are'], ['how the user likes to work', 'user How they like to work'], ['2020-12-23', 'diary 2020-12-23'],
    ['what did we talk about on Monday', 'diary 2020-12-21'], ['yesterday', 'diary 2020-12-23'], ['NEIGHBOUR’S', 'diary 2020-12-20'],
  ]) assert(found(words)[0]?.startsWith(`${first}: `), `${words}: ${JSON.stringify(found(words))}`)
  for (const words of ['submarine', 'the user’s favourite submarine', 'the user\'s trip to Iceland, what they said about it', '', '?!', '\u0000', '<task>x</task>']) same(found(words), [], words)
  same(found('accordion').length, 1, 'only what is about it')
})
await check('a question about the last time gets the newest lines, the newest first, and a newer line goes before an older one', () => {
  for (const words of ['last time', 'what did we talk about recently', 'do you remember what we talked about']) {
    same(found(words).map(line => line.slice(6, 16)), ['2020-12-23', '2020-12-22', '2020-12-21', '2020-12-20'], words)
  }
  same(found('what happened last time', { diary: '' }), [])
  const twice = '2020-01-02: The boat leaks.\n2020-05-06: The boat is dry.\n'
  same(found('boat', { diary: twice }).map(line => line.slice(6, 16)), ['2020-05-06', '2020-01-02'])
  same(found('boat', { diary: '2020-05-06: The boat is dry.', older: '2018-01-02: The boat leaks.' }).map(line => line.slice(6, 16)), ['2020-05-06', '2018-01-02'], 'one that was moved out of the diary')
})
await check('a lookup is quick with full files, and gives whole sentences of a long section', () => {
  const words = 'the user went over the hill with a lantern and found an old boat near the mill on a grey morning'.split(' ')
  const line = (at) => Array.from({ length: 30 }, (_, step) => words[(at * 7 + step * 3) % words.length]).join(' ').slice(0, 190)
  const full = {
    story: Array.from({ length: 12 }, (_, at) => `## Part ${at}\n${Array.from({ length: 5 }, (__, step) => `${line(at + step)}.`).join(' ')}`).join('\n').slice(0, MEMORY_CAPS.story),
    diary: Array.from({ length: DIARY_LINES }, (_, at) => `2020-10-${String(at % 28 + 1).padStart(2, '0')}: ${line(at)}`).join('\n'),
    older: Array.from({ length: 620 }, (_, at) => `2019-10-${String(at % 28 + 1).padStart(2, '0')}: ${line(at)}`).join('\n'),
    user: `## All\n${'x '.repeat(4000)}`,
  }
  search('warm up', full, NOW)
  const took = Array.from({ length: 5 }, () => { const began = performance.now(); search('the old boat near the mill', full, NOW); return performance.now() - began }).sort((one, other) => one - other)
  console.log(`        ${Object.values(full).reduce((sum, text) => sum + text.length, 0)} characters: median ${took[2].toFixed(1)} ms, most ${took[4].toFixed(1)} ms`)
  assert(took[2] < 150, String(took))
  const long = `## Voyage\n${Array.from({ length: 12 }, (_, at) => `On day ${at} we sailed past an island with a red roof.`).join(' ')}`
  const parts = search('voyage', texts({ story: long }), NOW)
  assert(parts.length > 1 && parts.every(({ about, text }) => about === 'Voyage' && text.endsWith('roof.') && text.length <= 360), JSON.stringify(parts))
})
await check('a line for the diary is one line without markup, at most so long, and without a day of its own', () => {
  for (const [text, line] of [
    ['  The goat\r\n ate <task>the</task> map. ', 'The goat ate ‹task›the‹/task› map.'], ['# **Bold** `code` [x](y)', 'Bold code x(y)'], ['- 2020-01-01: The goat.', 'The goat.'],
    ['2020-01-01 - The goat.', 'The goat.'], ['\u0007\u200b\u2028x', 'x'], ['Zoë naïve, and 小林.', 'Zoë naïve, and 小林.'], ['', ''], [' .,- ', ''], ['It is -5 outside.', 'It is -5 outside.'],
  ]) same(diaryLine(text), line, text)
  const long = diaryLine('word '.repeat(80))
  assert([...long].length <= LINE_CAP && long.endsWith('word…') && !long.includes('\ud83d'), long)
  assert(diaryLine('🦆'.repeat(300)).isWellFormed())
})
await check('what looks like a password, a key or an account number is known, and ordinary lines are not taken for one', () => {
  const key = (start, size = 30) => `${start}${'aB3dE5fG7h'.repeat(5).slice(0, size)}`
  for (const line of [
    'The password is swordfish.', 'Their passcode for the shed', 'API key: abc', 'The secret key is under the mat', 'an access token', 'the code of their safe is four seven', 'The door code changed', 'PIN 4711', 'pin code is 1234', key('sk-'), `token ${key('ghp_')}`,
    key('AKIA', 16), `eyJ${key('', 20)}`, '-----BEGIN X', 'It is Tr0ub4dor&3', 'k7Hq#92xLm', 'Card 4111 1111 1111 1111', 'account 123456789', 'IBAN GB33 BUKB 2020 1555 5555 55', key('', 40),
    'b3f1c2d4e5a697881234567890abcdef',
  ]) assert(looksSecret(line), line)
  for (const line of [
    'The user pinned a note to the door.', 'We talked about 2020-12-24 and 2021-01-05.', 'Two hundred lines, 40 of them mine.', 'The keyboard has a new key.', 'It ran for 1,250 ms at 14:30.', 'They like secret passages in castles.',
    'Meets Ann at 18:30 on 24/12.', 'The build got from 12.5 s to 9.1 s.', "O'Neil's (old) boat, no. 7!", 'A token of thanks.', 'internationalization-and-localization-notes', 'Version 2.1.357 is out.', 'He passed the word on.',
  ]) assert(!looksSecret(line), line)
})
await check('without files everything is blank: the texts, a lookup and the hello; without a face there is no memory', async () => {
  const r = await rig({ faces: 2, clock: { now: () => NOW, random: () => 0 } })
  same((await r.status()).remembers, true)
  for (const name of ['story', 'diary', 'user']) same((await getText(r, name)).text, '', name)
  same([chosenMemory().id, chosenMemory().recall('anything'), chosenMemory().opening()], [r.ids[0], [], { greeting: '', diary: [] }])
  same(readdirSync(join(r.facesDir, r.ids[0])).sort(), ['baked', 'face.json', 'given.json', 'picture.jpg'], 'nothing was written')
  await r.dispose()
  same(chosenMemory(), undefined, 'without the avatars')
  await rig({ faces: 0 })
  same(chosenMemory(), undefined, 'without a face')
})
await check('the user writes the texts in the settings, and one that was edited by hand counts at the next lookup', async () => {
  const r = await rig({ faces: 2, clock: { now: () => NOW, random: () => 0 } })
  for (const [name, text] of [['story', STORY], ['diary', DIARY], ['user', USER]]) {
    const saved = await putText(r, name, text)
    same([saved.status, Object.keys(saved.json()).includes('remembers'), JSON.stringify(saved.json()).includes('lighthouse'), readFile(r, name), (await getText(r, name)).text], [200, true, false, text, text], name)
  }
  same([existsSync(memoryFile(r, 'story', 1)), readdirSync(r.facesDir).filter(name => name.endsWith('.tmp'))], [false, []])
  same(chosenMemory().recall('accordion').map(one => one.about), ['2020-12-20'])
  same(chosenMemory().opening(), {
    greeting: 'Short and warm. "Kettle\'s on. Sit down."',
    diary: ['2020-12-22: The user builds kites on Sundays; the paper one tore.', '2020-12-23: The user wants to be called Captain until spring.'],
  })
  writeFileSync(memoryFile(r, 'diary'), '\ufeff2020-12-24: The accordion was sold.\r\nA line by hand, without a day, about the accordion.\r\n')
  same(chosenMemory().recall('accordion').map(({ about, text }) => [about, text]).sort(), [['', 'A line by hand, without a day, about the accordion.'], ['2020-12-24', 'The accordion was sold.']])
  writeFileSync(memoryFile(r, 'user'), 'Collects accordions.')
  assert(chosenMemory().recall('accordion').some(({ from, text }) => from === 'user' && text === 'Collects accordions.'))
  // Another face knows the notes about the user and nothing of the first one.
  await r.post('select', { id: r.ids[1] })
  same(chosenMemory().recall('accordion lighthouse').map(one => one.from), ['user'])
  same([(await putText(r, 'story', '')).status, readFile(r, 'story')], [200, ''])
})
await check('a text is refused when it is too long, is none, names no face or two texts, and a page of somebody else gets neither', async () => {
  const r = await rig()
  const [{ version }, id] = [await getText(r, 'story'), r.ids[0]]
  for (const [name, cap] of Object.entries(MEMORY_CAPS)) {
    const whole = 'ü'.repeat(cap)
    same([(await putText(r, name, whole)).status, (await getText(r, name)).text.length], [200, cap], name)
    const over = await putText(r, name, `${whole}x`)
    same([over.status, /^This text is too long\. The most is \d+ characters\.$/.test(over.json().error), (await getText(r, name)).text.length], [413, true, cap], name)
  }
  for (const body of [{ id, story: 5, version }, { id, story: 'x' }, { id, story: 'x', version: 7 }, { id, story: null, version }, { id, clear: 'face.json' }, { id, clear: '../state.json' }, { id, clear: true }, { id, story: 'x', diary: 'y', version }, { story: 'x', clear: 'diary', id, version }]) {
    same((await r.post('look', body)).status, 400, JSON.stringify(body))
  }
  for (const bad of [undefined, 'x', '../..', `../${id}`, 'f'.repeat(12), `${id}/..`]) {
    same((await r.post('look', { id: bad, story: 'x', version })).status, 404, String(bad))
    same((await r.post('look', { id: bad, clear: 'diary' })).status, 404, String(bad))
    same((await r.send('GET', `/voice-face/file?name=story&id=${encodeURIComponent(bad ?? '')}`)).status, 404, String(bad))
  }
  for (const name of ['persona.txt', 'story.md', 'diary-old', 'look.json', '__proto__', 'constructor']) same((await r.send('GET', `/voice-face/file?id=${id}&name=${name}`)).status, 404, name)
  same((await r.send('GET', '/voice-face/file?name=user')).status, 200)
  same((await r.send('GET', '/voice-face/file?name=user', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  same((await r.post('look', { clear: 'user' }, { origin: 'http://evil.example' })).status, 403)
})
await check('a text is not saved over one that was changed meanwhile, but lines the avatar added stay', async () => {
  const r = await rig({ clock: { now: () => NOW, random: () => 0 } })
  await putText(r, 'diary', DIARY)
  const { version } = await getText(r, 'diary')
  same(await chosenMemory().remember('The kite got away.'), 'written')
  same((await r.post('look', { id: r.ids[0], diary: 'All new.', version })).status, 200)
  same(readFile(r, 'diary'), 'All new.\n2020-12-24: The kite got away.\n')
  const shown = await getText(r, 'diary')
  writeFileSync(memoryFile(r, 'diary'), 'By hand.\n')
  const late = await r.post('look', { id: r.ids[0], diary: 'x', version: shown.version })
  same([late.status, /was changed since/.test(late.json().error), readFile(r, 'diary')], [409, true, 'By hand.\n'])
  same((await r.post('look', { id: r.ids[0], diary: 'x', version: 'nonsense' })).status, 409)
})
await check('a line is written once under the day it is, and not when it is known, empty or a secret', async () => {
  const r = await rig({ clock: { now: () => NOW, random: () => 0 } })
  const write = line => chosenMemory().remember(line)
  same([await write('The goat ate the map.'), await write(' the GOAT ate the map. '), await write('2020-12-01: The goat ate the map.'), await write(' <> '), await write('The password is x'), await write('The kite flew.')],
    ['written', 'known', 'known', 'known', 'secret', 'written'])
  same(readFile(r, 'diary'), '2020-12-24: The goat ate the map.\n2020-12-24: The kite flew.\n')
  assert(!r.logs.some(line => /goat|password/.test(line)), r.logs.join('\n'))
  writeFileSync(memoryFile(r, 'diary'), 'By hand, no line break')
  same([await write('Next.'), readFile(r, 'diary')], ['written', 'By hand, no line break\n2020-12-24: Next.\n'])
})
await check('the diary keeps the newest lines, and the older ones go to a file of their own, none lost and none twice', async () => {
  const r = await rig({ clock: { now: () => NOW, random: () => 0 } })
  const older = join(r.facesDir, r.ids[0], 'diary-old.md')
  const line = at => `2020-11-01: Line ${at}.`
  writeFileSync(memoryFile(r, 'diary'), `# Mine\n\n${Array.from({ length: DIARY_LINES }, (_, at) => line(at)).join('\n')}\n`)
  await chosenMemory().remember('One more.')
  same([readFileSync(older, 'utf8'), readFile(r, 'diary').split('\n').slice(0, 3), readFile(r, 'diary').split('\n').filter(one => /^2020/.test(one)).length], [`${line(0)}\n`, ['# Mine', '', line(1)], DIARY_LINES])
  await chosenMemory().remember('And another.')
  // As if the app had been closed after the older lines were saved and before the diary was.
  fs.appendFileSync(older, `${line(2)}\n`)
  await chosenMemory().remember('A third.')
  same(readFileSync(older, 'utf8'), [0, 1, 2].map(at => `${line(at)}\n`).join(''))
  // By hand it can have become longer than that.
  writeFileSync(memoryFile(r, 'diary'), `${Array.from({ length: DIARY_LINES + 50 }, (_, at) => line(at + 1000)).join('\n')}`)
  await chosenMemory().remember('After that.')
  same([readFileSync(older, 'utf8').trim().split('\n').length, readFile(r, 'diary').trim().split('\n').length], [3 + 51, DIARY_LINES])
  assert(chosenMemory().recall('line 1001').some(({ text }) => text === 'Line 1001.'), 'what was moved is still found')
  await r.post('look', { id: r.ids[0], clear: 'diary' })
  same([readFile(r, 'diary'), existsSync(older)], ['', false], 'cleared')
})
await check('an edit by hand while a line is being written is not lost, and neither is the line', async () => {
  const r = await rig({ clock: { now: () => NOW, random: () => 0 } })
  writeFileSync(memoryFile(r, 'diary'), 'First.\n')
  const { writeFileSync: write } = fs
  let edits = 0
  // An editor saves the file in the very moment between the reading and the writing.
  fs.writeFileSync = (path, ...rest) => {
    write(path, ...rest)
    if (String(path).endsWith('diary.md.tmp') && edits < 2) write(memoryFile(r, 'diary'), `First.\nBy hand ${edits += 1}.\n`)
  }
  syncBuiltinESMExports()
  try {
    same(await chosenMemory().remember('By me.'), 'written')
  } finally {
    fs.writeFileSync = write
    syncBuiltinESMExports()
  }
  same([edits, readFile(r, 'diary')], [2, 'First.\nBy hand 2.\n2020-12-24: By me.\n'])
  same(await Promise.all(Array.from({ length: 12 }, (_, at) => chosenMemory().remember(`Many ${at}.`))), Array.from({ length: 12 }, () => 'written'))
  same(readFile(r, 'diary').trim().split('\n').length, 15, 'several at once')
})
await check('a file that cannot be read is blank, is not overwritten and stops nothing, and the log has no word of it', async () => {
  const r = await rig({ clock: { now: () => NOW, random: () => 0 } })
  const broken = Buffer.from([0x67, 0x6f, 0x61, 0x74, 0xff, 0xfe, 0x0a])
  writeFileSync(memoryFile(r, 'diary'), broken)
  writeFileSync(memoryFile(r, 'story'), STORY)
  same([chosenMemory().recall('goat lighthouse').map(one => one.from), chosenMemory().opening().diary, await chosenMemory().remember('A line.')], [['story'], [], 'failed'])
  same([readFileSync(memoryFile(r, 'diary')).equals(broken), (await r.send('GET', `/voice-face/file?id=${r.ids[0]}&name=diary`)).status], [true, 500])
  assert(r.logs.some(line => line.includes('diary of a face could not be read')) && !r.logs.some(line => /goat|A line/.test(line)), r.logs.join('\n'))
  rmSync(memoryFile(r, 'diary'))
  mkdirSync(memoryFile(r, 'user'))
  same([chosenMemory().recall('lighthouse').length, await chosenMemory().remember('A line.')], [1, 'written'], 'a folder in place of the notes')
})
await check('the memory stays that of its face when another one is chosen, and a deleted face is gone with its folder', async () => {
  const r = await rig({ faces: 2, clock: { now: () => NOW, random: () => 0 } })
  const first = chosenMemory()
  await r.post('select', { id: r.ids[1] })
  same([chosenMemory().id, await first.remember('Mine.'), readFile(r, 'diary'), readFile(r, 'diary', 1)], [r.ids[1], 'written', '2020-12-24: Mine.\n', undefined])
  const late = first.remember('On the way out.')
  same((await r.post('delete', { id: r.ids[0] })).status, 200)
  same([await late, existsSync(join(r.facesDir, r.ids[0])), await first.remember('Too late.'), existsSync(join(r.facesDir, r.ids[0])), first.recall('mine')], ['written', false, 'failed', false, []])
})
await check('a face with a damaged description is not thrown away with its memories, and one without any is', async () => {
  const r = await rig({ faces: 2 })
  writeFileSync(memoryFile(r, 'diary'), DIARY)
  for (const id of r.ids) writeFileSync(join(r.facesDir, id, 'face.json'), '{')
  await r.dispose()
  const next = await rig({ dir: r.facesDir })
  await until('the start to have tidied up', () => !existsSync(join(r.facesDir, r.ids[1])))
  same([readFile(r, 'diary'), (await next.status()).faces.length], [DIARY, 0])
})
await check('where a story still calls an avatar what it was called before, it is given with the name it has now', async () => {
  const r = await rig({ faces: 3 })
  await r.post('look', { id: r.ids[0], name: 'Edda' })
  const given = givenOf(r, 1).name
  writeFileSync(memoryFile(r, 'story'), `## The others\n${given} and Ann share your bench. Annabel never does. J. (Ann) laughs.\n`)
  writeFileSync(memoryFile(r, 'diary'), '2020-12-20: The bench was painted by Ann.\n')
  const others = () => Object.fromEntries(chosenMemory().recall('bench').map(({ from, text }) => [from, text]).sort())
  await r.post('look', { id: r.ids[2], name: 'Ann' })
  same(others().story, `${given} and Ann share your bench. Annabel never does. J. (Ann) laughs.`)
  await r.post('look', { id: r.ids[1], name: 'Bo Peep' })
  await r.post('look', { id: r.ids[2], name: 'Una' })
  await r.post('look', { id: r.ids[2], name: 'Uma' })
  same(others(), { diary: 'The bench was painted by Ann.', story: 'Bo Peep and Uma share your bench. Annabel never does. J. (Uma) laughs.' })
  assert(readFile(r, 'story').includes('Ann share'), 'the file is as it was')
  // A name that somebody has now means that one.
  await r.post('look', { id: r.ids[1], name: 'Ann' })
  same(others().story, 'Ann and Ann share your bench. Annabel never does. J. (Ann) laughs.')
  await r.dispose()
  const next = Object.assign(await rig({ dir: r.facesDir }), { ids: r.ids })
  await next.post('look', { id: r.ids[1], name: '' })
  same(others().story, `${given} and Uma share your bench. Annabel never does. J. (Uma) laughs.`, 'after a restart, and the first name again')
})

console.log('== 14. recorded sounds ==')
const { SOUND_KINDS } = await import('../../server/avatar/voice-avatar.ts')
const { SOUND_CAP } = await import('../../server/avatar/sounds.ts')
const getSound = (r, name, id = r.ids[0]) => r.send('GET', `/voice-face/file?id=${id}&name=${encodeURIComponent(name)}`)
await check('a face without recordings has none, and what is put in its folder or taken away counts at once', async () => {
  const r = await rig({ faces: 2 })
  const folder = join(r.facesDir, r.ids[0], 'sounds')
  same([chosenMemory().sounds(), (await getSound(r, 'chuckle-1.wav')).status, existsSync(folder)], [[], 404, false])
  mkdirSync(folder)
  for (const kind of SOUND_KINDS) writeFileSync(join(folder, `${kind}-1.wav`), `RIFF ${kind}`)
  same(chosenMemory().sounds().toSorted(), SOUND_KINDS.map(kind => `${kind}-1.wav`).toSorted())
  for (const kind of SOUND_KINDS) {
    const given = await getSound(r, `${kind}-1.wav`)
    same([given.status, given.headers['content-type'], given.raw.toString()], [200, 'audio/wav', `RIFF ${kind}`])
  }
  same((await getSound(r, 'sigh-1.wav', r.ids[1])).status, 404, 'they are those of one face')
  const mine = chosenMemory()
  await r.post('select', { id: r.ids[1] })
  same([chosenMemory().sounds(), mine.sounds().length], [[], SOUND_KINDS.length])
  rmSync(join(folder, 'sigh-1.wav'))
  same([(await getSound(r, 'sigh-1.wav')).status, mine.sounds().includes('sigh-1.wav')], [404, false])
  same([(await r.post('delete', { id: r.ids[0] })).status, existsSync(folder), mine.sounds(), (await getSound(r, 'oh-1.wav')).status], [200, false, [], 404])
})
await check('no other name is served or listed, nor a path, a folder, or a file over the cap', async () => {
  const r = await rig()
  const folder = join(r.facesDir, r.ids[0], 'sounds')
  mkdirSync(join(folder, 'oh-3.wav'), { recursive: true })
  for (const name of ['x.wav', 'cough-1.wav', 'chuckle.wav', 'chuckle-1.mp3', 'chuckle-1234.wav', 'chuckle-a.wav', 'Chuckle-1.wav']) writeFileSync(join(folder, name), 'RIFF')
  for (const place of [r.facesDir, join(r.facesDir, r.ids[0])]) for (const name of ['x.wav', 'chuckle-7.wav']) writeFileSync(join(place, name), 'RIFF')
  writeFileSync(join(folder, 'oh-1.wav'), Buffer.alloc(SOUND_CAP))
  writeFileSync(join(folder, 'oh-2.wav'), Buffer.alloc(SOUND_CAP + 1))
  same(chosenMemory().sounds(), ['oh-1.wav'])
  for (const name of [
    '../x.wav', '..\\x.wav', '../chuckle-7.wav', 'sounds/../chuckle-7.wav', '../../chuckle-7.wav', 'x.wav', 'cough-1.wav', 'chuckle.wav', 'chuckle-1.mp3', 'chuckle-1234.wav', 'chuckle-a.wav',
    'Chuckle-1.wav', 'sounds/oh-1.wav', 'oh-1.wav\n', 'oh-1.wav\0', 'oh-1.wav:x', 'oh-2.wav', 'oh-3.wav', 'chuckle-7.wav', '',
  ]) same((await getSound(r, name)).status, 404, JSON.stringify(name))
  for (const id of ['', '..', 'x', `../${r.ids[0]}`]) same((await getSound(r, 'oh-1.wav', encodeURIComponent(id))).status, 404, id)
  same((await getSound(r, 'oh-1.wav')).raw.length, SOUND_CAP)
})

console.log('== 15. Light mode ==')
const { IN_FLIGHT, LightFeed, receiptOf } = await import('../../server/avatar/light-feed.ts')
const { compressWav } = await import('../../server/voice/adpcm.ts')
const LIGHT = '?light=1'
const small = (r, id, name, light, more = '') => r.send('GET', `/voice-face/file?id=${id}&name=${name}&light=${light}${more}`)
/** The faces that have small files, with what names them, as the status says it. */
const lights = async r => Object.fromEntries((await r.status()).faces.filter(face => 'light' in face).map(({ id, light }) => [id, light]))
/** A rig with a clip that has moods, and a page in Light mode. */
const slim = async (options = {}, moods = ['smile', 'thinking']) => {
  const r = await rig({ shown: true, ...options })
  for (const id of r.ids) moody(r, id, moods)
  r.page = await r.listen(LIGHT)
  await until('ready', () => r.page.state() === 'ready')
  return r
}
const withLight = page => until('small files', () => page.of('state').at(-1).face?.light)
/** The body of a sentence as the page makes it: a second and a half of sound, small. */
const PCM = (() => {
  const wav = Buffer.alloc(44 + 36_000, 7)
  wav.write('RIFF', 0, 'latin1')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8, 'latin1')
  for (const [at, value, bytes] of [[16, 16, 4], [20, 1, 2], [22, 1, 2], [24, 12_000, 4], [28, 24_000, 4], [32, 2, 2], [34, 16, 2]]) wav.writeUIntLE(value, at, bytes)
  wav.write('data', 36, 'latin1')
  wav.writeUInt32LE(36_000, 40)
  return wav
})()
const ADPCM = Buffer.from(compressWav(PCM))

await check('the face that a page in Light mode shows gets its small files at once, and every page is told their name', async () => {
  const r = await slim({ faces: 2 })
  const name = await withLight(r.page)
  assert(/^[0-9a-f]{16}$/.test(name), name)
  same(await lights(r), { [r.ids[0]]: name }, 'the other one waits for its turn')
  same(r.shrinks().map(one => one.of), [r.ids[0], `${r.ids[0]} 1`, `${r.ids[0]} 2`])
  const [picture, first, second] = r.shrinks().map(({ args }) => args.join(' '))
  for (const args of [picture, first, second]) assert(args.includes('-vf scale=480:-2:flags=area'), args)
  for (const args of [first, second]) assert(args.includes('-threads 2') && args.includes('-c:v libvpx-vp9') && args.includes(` -b:v ${Math.floor(370_000 * 8 * 25 / 260)} `), args)
  assert(first.endsWith('-f null -') && second.includes('-f webm'), second)
  const [still, clip] = [await small(r, r.ids[0], 'picture', name), await small(r, r.ids[0], 'idle', name)]
  same([still.status, still.headers['content-type'], clip.status, clip.headers['content-type']], [200, 'image/webp', 200, 'video/webm'])
  same([still.headers['cache-control'], clip.headers['cache-control']], Array(2).fill('private, max-age=31536000, immutable'), 'the browser may keep them')
  assert(clip.raw.equals(Buffer.from(`small ${WEBM}`.repeat(30))) && still.raw.toString().startsWith('small '), 'the files')
  const other = await r.listen()
  same([other.of('hello')[0].light, other.of('state').at(-1).face.light], [undefined, name])
})
await check('the clip comes in pieces of any size, and a piece at its end is shorter', async () => {
  const r = await slim()
  const name = await withLight(r.page)
  const whole = (await small(r, r.ids[0], 'idle', name)).raw
  for (const bytes of [100, whole.length, whole.length + 1]) {
    const pieces = []
    for (let from = 0; ; from += bytes) {
      const { status, headers, raw } = await small(r, r.ids[0], 'idle', name, `&from=${from}&bytes=${bytes}`)
      same([status, Number(headers['content-length'])], [200, raw.length])
      pieces.push(raw)
      if (raw.length < bytes) break
    }
    assert(Buffer.concat(pieces).equals(whole), `in pieces of ${bytes}`)
  }
  for (const wrong of ['&from=-1&bytes=5', '&from=x&bytes=5', '&from=0&bytes=0', '&from=0.5&bytes=5', '&bytes=x']) same((await small(r, r.ids[0], 'idle', name, wrong)).status, 404, wrong)
})
await check('no other file and no other name is given, and never a large one in its place', async () => {
  const r = await slim({ faces: 2 })
  const name = await withLight(r.page)
  for (const [id, file, light] of [
    [r.ids[0], 'idle', ''], [r.ids[0], 'idle', '0123456789abcdef'], [r.ids[0], 'lids', name], [r.ids[0], 'life', name], [r.ids[0], 'light.json', name], [r.ids[0], '../idle', name],
    [r.ids[0], 'constructor', name], [r.ids[1], 'idle', name], [r.ids[1], 'picture', 'undefined'], ['..', 'idle', name],
  ]) same((await small(r, id, file, light)).status, 404, `${id} ${file} ${light}`)
  same((await r.send('GET', `/voice-face/file?id=${r.ids[0]}&name=idle`)).raw.length, WEBM.length, 'the normal one is what it was')
  same((await r.send('GET', `/voice-face/file?id=${r.ids[0]}&name=idle`)).headers['cache-control'], 'no-store')
})
await check('another face that is chosen gets them then, and what was being made for no page makes way', async () => {
  const r = await slim({ faces: 3 })
  await withLight(r.page)
  await r.post('select', { id: r.ids[2] })
  await until('the other one', () => r.page.of('state').at(-1).face.id === r.ids[2])
  await withLight(r.page)
  same(Object.keys(await lights(r)).sort(), [r.ids[0], r.ids[2]])
})
await check('those of a clip that was replaced do not count, and are made anew', async () => {
  const r = await slim()
  const before = await withLight(r.page)
  const folder = join(r.facesDir, r.ids[0])
  writeFileSync(join(folder, 'baked', 'clip.npz'), 'quite another clip')
  writeFileSync(join(folder, 'idle.webm'), 'another')
  same(await lights(r), {})
  same((await small(r, r.ids[0], 'idle', before)).status, 404)
  await r.post('select', { id: r.ids[0] })
  const after = await until('new ones', async () => (await lights(r))[r.ids[0]])
  assert(after !== before, after)
  assert((await small(r, r.ids[0], 'idle', after)).raw.toString().startsWith('small another'), 'of the new clip')
})
await check('half made ones are none, and what cannot be made is not tried over and over', async () => {
  // That it lost one is known after the second pass.
  for (const [ffmpeg, runs] of [['fails', 2], ['loses one', 3]]) {
    const r = await rig({ shown: true })
    moody(r, r.ids[0], [])
    r.how.ffmpeg = ffmpeg
    const page = await r.listen(LIGHT)
    await until('told in the log', () => r.logs.some(line => line.includes('no small files for Light mode')))
    for (const _ of [1, 2, 3]) await r.post('select', { id: r.ids[0] })
    await sleep(30)
    same([r.shrinks().length, await lights(r), page.of('state').at(-1).face.light], [runs, {}, undefined], ffmpeg)
    await r.dispose()
    // The next start tries again, over what lies there.
    const next = await rig({ dir: r.facesDir, faces: 1 })
    await withLight(await next.listen(LIGHT))
  }
})
await check('deleting the face while they are made ends that first, and so does stopping the app', async () => {
  const r = await rig({ shown: true, faces: 2 })
  for (const id of r.ids) moody(r, id, [])
  r.how.ffmpeg = 'slow'
  await r.listen(LIGHT)
  await until('at work', () => r.shrinks().length === 1)
  same((await r.post('delete', { id: r.ids[0] })).status, 200)
  same([existsSync(join(r.facesDir, r.ids[0])), r.shrinks()[0].terminated], [false, true])
  await r.post('select', { id: r.ids[1] })
  await until('at work on the other one', () => r.shrinks().length === 2)
  await r.dispose()
  same(r.shrinks()[1].terminated, true)
})
await check('in the background every face gets them, one after the other, and not while a page is there', async () => {
  const r = await rig({ faces: 3, lifeAfterMs: 15 })
  for (const id of r.ids) moody(r, id, [])
  const page = await r.listen()
  await sleep(60)
  same(r.shrinks().length, 0)
  page.close()
  await until('all of them', async () => Object.keys(await lights(r)).length === 3)
  same(r.shrinks().length, 9)
  const again = await rig({ dir: r.facesDir, lifeAfterMs: 15 })
  await sleep(60)
  same([again.shrinks().length, Object.keys(await lights(again)).length], [0, 3], 'once')
  const off = await rig({ faces: 1, lifeAfterMs: 5, ffmpeg: '' })
  moody(off, off.ids[0], [])
  await off.listen(LIGHT)
  await sleep(40)
  same([off.shrinks().length, await lights(off)], [0, {}], 'without ffmpeg')
})
await check('a sentence for Light mode comes small and in pieces, is drawn from its whole sound, and wears no mood', async () => {
  const r = await slim()
  const [service] = r.serving()
  const send = (job, part, of, body, more = '&base=9') => r.send('POST', `/voice-face/speak?stream=${r.page.id}&job=${job}&part=${part}&of=${of}${more}`, { body })
  const cuts = [ADPCM.subarray(0, 4000), ADPCM.subarray(4000, 8000), ADPCM.subarray(8000)]
  for (const [part, body] of cuts.entries()) {
    same(service.received.length, 0, `after ${part}`)
    same((await send(1, part, 3, body)).status, 202)
  }
  same((await r.speak(r.page.id, 2)).status, 202)
  await until('both', () => service.received.length === 2)
  same(service.received, [
    { type: 'speak', job: 1, base: 9, light: true, bytes: PCM.length },
    { type: 'speak', job: 2, light: true, bytes: WAV.length },
  ], 'one that is no small sound is taken as it is')
  for (const part of [2, 0, 1]) same((await send(3, part, 3, cuts[part])).status, 202, 'in any order')
  await until('the third', () => service.received.length === 3)
  same(service.received[2], { type: 'speak', job: 3, base: 9, light: true, bytes: PCM.length })
  await send(4, 0, 3, cuts[0])
  await send(5, 1, 3, cuts[1])
  same((await send(4, 1, 3, cuts[1])).status, 409, 'one that was given up for a later one')
  for (const [part, of] of [[3, 3], [-1, 3], [0.5, 3], [0, 100_000], [0, 2]]) same((await send(5, part, of, cuts[0])).status, 409, `piece ${part} of ${of}`)
  same((await send(7, 0, 2, 'no sound')).status, 400)
  same(service.received.length, 3)
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  same((await r.speak(page.id, 8, '&base=3&mood=smile&from=neutral')).status, 202)
  await until('the last', () => service.received.at(-1)?.job === 8)
  same(service.received.at(-1), { type: 'speak', job: 8, base: 3, mood: 'smile', bytes: WAV.length }, 'a page out of Light mode')
})

/** A picture of a mouth of so many bytes. */
const mouth = bytes => Buffer.alloc(bytes, 0x52)
await check('only what the page has received makes room for more pictures, and one of the normal feed never goes there', async () => {
  const r = await slim()
  r.how.silent = true
  await withLight(r.page)
  const [service] = r.serving()
  await r.speak(r.page.id, 1)
  service.send({ type: 'frame', job: 1, n: 1, base: 1, side: 640 }, JPEG)
  for (let n = 0; n < 60; n += 2) service.send({ type: 'frame', job: 1, n, base: n, side: 640, at: [1, 2, 3, 4] }, mouth(1500))
  service.send({ type: 'done', job: 1, frames: 60 })
  await until('done', () => r.page.of('done').length === 1)
  same(r.page.of('frame'), [0, 2, 4, 6].map(n => ({ type: 'frame', job: 1, n, base: n, side: 640, at: [1, 2, 3, 4], bytes: 1500 })), 'and no more than that')
  const tell = more => r.post('wake', { stream: r.page.id, at: { job: 1, n: 0 }, jobs: [1], last: 1, ...more })
  same((await tell({ got: 3000 })).status, 200)
  await until('two more', () => r.page.of('frame').length === 6)
  await r.post('cancel', { stream: r.page.id })
  await tell({ got: 9000, jobs: [], at: null })
  await sleep(20)
  same(r.page.of('frame').length, 6, 'nothing of what was dropped')
  same((await r.post('wake', { stream: 'x', got: 1, jobs: [], last: 0 })).status, 404)
})
await check('what the service says of brows, head and mood goes with each picture as it is, whole or light, and nothing is made up where it says nothing', async () => {
  const said = [{ brow: 0, pose: [0, 0, 0], level: 0 }, { brow: -0.42, pose: [3.1, -2, 0.4], level: 0.63 }, { level: 1 }, {}]
  for (const light of [false, true]) {
    const r = light ? await slim() : await ready()
    r.how.silent = true
    if (light) await withLight(r.page)
    await r.speak(r.page.id, 1)
    const plain = { type: 'frame', job: 1, base: 0, side: 640, ...(light ? { at: [1, 2, 3, 4] } : {}) }
    for (const [n, more] of said.entries()) r.serving()[0].send({ ...plain, n: 2 * n, ...more }, mouth(1000))
    await until('all of them', () => r.page.of('frame').length === said.length)
    same(r.page.of('frame'), said.map((more, n) => ({ ...plain, n: 2 * n, ...more, bytes: 1000 })))
  }
})
await check('what the page says of its pictures does not wake a face that sleeps, as asking for it does', async () => {
  const r = await slim({ idleMs: 40 })
  await until('asleep', () => r.page.state() === 'asleep')
  await r.post('wake', { stream: r.page.id, got: 0, at: null, jobs: [], last: 0 })
  await sleep(30)
  same([r.page.state(), r.alive().length], ['asleep', 0])
  await r.post('wake', { stream: r.page.id })
  await until('ready', () => r.page.state() === 'ready')
})

/** A feed with a clock of its own; `sent` has the pictures that went out, as job and number. */
const feed = () => {
  const self = { at: 0, sent: [] }
  const one = new LightFeed({ send: ({ job, n }) => { self.sent.push(`${job}/${n}`) }, now: () => self.at })
  let got = 0
  return Object.assign(self, {
    one,
    take: (job, from, to, bytes = 1500) => { for (let n = from; n < to; n += 2) one.take({ type: 'frame', job, n, at: [0, 0, 1, 1] }, mouth(bytes)) },
    /** `count` more pictures have arrived. */
    heard: (count, at, jobs, last = Math.max(0, ...jobs)) => { got += count * 1500; one.heard({ got, at, jobs, last }) },
    fresh: () => self.sent.splice(0),
  })
}
await check('a picture that would be too late never goes out, and after a standstill the first is one that is still to be seen', () => {
  const f = feed()
  f.take(1, 0, 400)
  same(f.fresh(), ['1/0', '1/2', '1/4', '1/6'])
  // On its way for 200 ms, which is five pictures.
  f.at = 200
  f.heard(2, { job: 1, n: 1 }, [1])
  same(f.fresh(), ['1/8', '1/10'])
  f.at = 400
  // The last of these had been on its way for 400 ms.
  f.heard(2, { job: 1, n: 11 }, [1])
  same(f.fresh(), ['1/22', '1/24'])
  // Ten seconds of nothing, in which the sound went on. A trip never counts for more than a second.
  f.at = 10_400
  f.heard(2, { job: 1, n: 261 }, [1])
  same(f.fresh(), ['1/286', '1/288'])
  f.at = 10_500
  f.heard(1, { job: 1, n: 263 }, [1])
  same(f.fresh(), ['1/290'], 'what was next is not left out for that')
})
await check('the sentence that is heard goes first, then those behind it in their order, and none that is over', () => {
  const f = feed()
  f.take(1, 0, 4)
  f.take(3, 0, 40)
  f.take(2, 0, 4)
  same(f.fresh(), ['1/0', '1/2', '3/0', '3/2'])
  f.at = 100
  f.heard(2, { job: 1, n: 0 }, [1, 2, 3])
  same(f.fresh(), ['2/0', '2/2'])
  f.heard(2, null, [3])
  same(f.fresh(), ['3/4', '3/6'])
  f.heard(1, null, [], 3)
  f.take(3, 40, 60)
  same(f.fresh(), [], 'also what is still being drawn of it')
  f.take(4, 0, 40)
  same(f.fresh(), ['4/0'], 'one that is newer than what the page has said')
  f.one.clear()
  f.heard(3, null, [4])
  same(f.fresh(), [])
  f.take(5, 0, 40)
  same(f.fresh(), ['5/0', '5/2', '5/4'], 'what was on its way before still is')
})
await check('never more is on its way than was settled, and one that says less than before is an old one', () => {
  const f = feed()
  f.take(1, 0, 400, 700)
  assert(f.sent.length * 700 < IN_FLIGHT + 700 && f.sent.length * 700 >= IN_FLIGHT, String(f.sent.length))
  f.fresh()
  f.one.heard({ got: 700, at: null, jobs: [1], last: 1 })
  same(f.fresh().length, 1)
  f.one.heard({ got: 0, at: { job: 1, n: 300 }, jobs: [], last: 1 })
  f.one.heard({ got: 1400, at: null, jobs: [1], last: 1 })
  same(f.fresh(), ['1/20'])
})
await check('what is no word about pictures is none', () => {
  same(receiptOf({ got: 1, at: { job: 2, n: -3 }, jobs: [2, 3], last: 3 }), { got: 1, jobs: [2, 3], last: 3, at: { job: 2, n: -3 } })
  for (const at of [undefined, null, 5, { job: 1 }, { job: 'x', n: 1 }, { job: 1, n: 0.5 }]) same(receiptOf({ got: 0, at, jobs: [], last: 0 }).at, null)
  for (const body of [{}, { got: -1, jobs: [], last: 0 }, { got: 1, jobs: 5, last: 0 }, { got: 1, jobs: ['a'], last: 0 }, { got: 1, jobs: [] }, { got: '1', jobs: [], last: 0 }, { got: 0, jobs: Array(201).fill(1), last: 1 }]) {
    same(receiptOf(body), undefined, JSON.stringify(body))
  }
})

console.log('== 16. two avatars ==')
const { drawBeside, drawOthers, drawPair, drawThree, voicesFor } = await import('../../server/avatar/pair.ts')
/** The voice of the second of two, and somebody for the second place. */
const voiceBeside = (...voices) => voicesFor(voices)[1]
const drawSecond = (faces, first, random) => { const second = drawBeside(faces, [first], random); return second === undefined ? undefined : [first, second] }
const { chosenPair, watchAvatars } = await import('../../server/avatar/voice-avatar.ts')
const DOUBLE = '?double=1'
/** The two places as a page that knows of them is told, by the number of the face; null for nobody. */
const places = (r, { selected, double: { on, second } }) => [on, ...[selected, second].map(id => id === '' ? null : r.ids.indexOf(id))]
const pick = async (r, body) => { const answer = await r.post(`select${DOUBLE}`, body); return answer.status === 200 ? places(r, answer.json()) : answer.status }
await check('a page that does not ask hears nothing of it, on Double too, and until then nothing of it is saved', async () => {
  const r = await rig({ faces: 3, clock: calendar(2020, 11, 24, 8) })
  const before = await r.status()
  same(['double' in before, (await r.send('GET', `/voice-face/status${DOUBLE}`)).json().double], [false, { on: false, second: '', voice: '', possible: true }])
  await r.post('select', { id: r.ids[0] })
  same(savedState(r), { version: 1, shown: false, selected: r.ids[0] })
  same(['double' in (await r.post('select', { double: true })).json(), await r.status()], [false, before])
  for (const [path, body] of [['select', { id: r.ids[0] }], ['show', { shown: false }], ['look', { id: r.ids[0], effect: '' }]]) same('double' in (await r.post(`${path}${DOUBLE}`, body)).json(), true, path)
})
await check('Double fills the empty place with another avatar, Single remembers it, and a restart changes neither', async () => {
  const clock = calendar(2020, 11, 24, 8)
  let r = await rig({ faces: 3, clock })
  const { ids, facesDir } = r
  const [on, first, second] = await pick(r, { double: true })
  assert(on && first === 0 && [1, 2].includes(second), JSON.stringify([on, first, second]))
  same(savedState(r), { version: 1, shown: false, selected: ids[0], second: ids[second], double: true })
  same([await pick(r, { double: false }), 'double' in savedState(r), savedState(r).second], [[false, 0, second], false, ids[second]])
  await r.dispose()
  r = Object.assign(await rig({ dir: facesDir, clock }), { ids })
  const asked = clock.asked
  same([await pick(r, { double: true }), clock.asked], [[true, 0, second], asked])
  same([await pick(r, { double: 'yes' }), await pick(r, { random: 1 }), await pick(r, { id: ids[0], place: 3 }), await pick(r, { id: 'nobody', place: 2 })], [404, 404, 404, 404])
})
await check('the same avatar is never in both places: the one that is in the other place changes places', async () => {
  const r = await rig({ faces: 3 })
  await pick(r, { double: true })
  same(await pick(r, { id: r.ids[1], place: 2 }), [true, 0, 1])
  same(await pick(r, { id: r.ids[1], place: 1 }), [true, 1, 0])
  same(await pick(r, { id: r.ids[1], place: 2 }), [true, 0, 1])
  same(await pick(r, { id: r.ids[0], place: 1 }), [true, 0, 1], 'nothing to change')
  // A page that knows only one place.
  same(await pick(r, { id: r.ids[1] }), [true, 1, 0])
  same(await pick(r, { id: r.ids[2] }), [true, 2, 0])
  // On Single as well, where the second is only remembered.
  await pick(r, { double: false })
  same(await pick(r, { id: r.ids[0] }), [false, 0, 2])
  same(await pick(r, { id: r.ids[1], place: 2 }), [false, 0, 1])
})
await check('by chance: two others on Double, another one on Single, and with two avatars they change places', async () => {
  const clock = calendar(2020, 11, 24, 8)
  const r = await rig({ faces: 5, clock })
  await pick(r, { double: true })
  let before = [0, 0]
  for (let at = 0; at < 30; at += 1) {
    clock.chance = (at % 10) / 10
    const [, ...now] = await pick(r, { random: true })
    assert(now[0] !== now[1] && now.every(one => at === 0 || !before.includes(one)), JSON.stringify([before, now]))
    before = now
  }
  await pick(r, { double: false })
  const [, first, second] = await pick(r, { random: true })
  assert(first !== before[0], 'the same one on Single')
  assert(second !== first, 'in both places')
  const two = await rig({ faces: 2, clock })
  await pick(two, { double: true })
  same([await pick(two, { random: true }), await pick(two, { random: true })], [[true, 1, 0], [true, 0, 1]])
})
await check('with one avatar, or none, there is no Double, and nothing changes', async () => {
  for (const faces of [1, 0]) {
    const r = await rig({ faces })
    const before = savedState(r)
    same([await pick(r, { double: true }), await pick(r, { random: true }), savedState(r)], [409, 409, before])
    same((await r.send('GET', `/voice-face/status${DOUBLE}`)).json().double.possible, false)
    same(await pick(r, { double: false }), [false, faces === 0 ? null : 0, null])
    await r.dispose()
  }
})
await check('an avatar that is deleted leaves its place: the second moves up on Double, and the talk goes on with one', async () => {
  const r = await rig({ faces: 3 })
  const gone = async (at) => { const status = (await r.post(`delete${DOUBLE}`, { id: r.ids[at] })).json(); return places(r, status) }
  await pick(r, { double: true })
  await pick(r, { id: r.ids[1], place: 2 })
  same([await gone(0), chosenPair()], [[true, 1, null], undefined])
  same(await pick(r, { double: true }), [true, 1, 2], 'the place is filled again')
  same(await gone(2), [true, 1, null])
  same(await pick(r, { random: true }), 409)
  // On Single the user has chosen only the first, so nobody takes its place.
  const single = await rig({ faces: 2 })
  await pick(single, { double: true })
  await pick(single, { double: false })
  same(places(single, (await single.post(`delete${DOUBLE}`, { id: single.ids[0] })).json()), [false, null, 1])
})
await check('the talk gets both, each with its own persona, voice and memory, and is told of every change', async () => {
  const r = await rig({ faces: 2 })
  await r.post('look', { id: r.ids[0], name: 'Ada', persona: 'A baker.', voice: 'bf_emma' })
  await r.post('look', { id: r.ids[1], name: 'Bo', persona: 'A sailor.', voice: 'am_puck' })
  let told = 0
  const withdraw = watchAvatars(() => { told += 1 })
  try {
    same(chosenPair(), undefined)
    await pick(r, { double: true })
    same(chosenPair().map(({ name, about, voice }) => [name, about, voice]), [['Ada', 'A baker.', 'bf_emma'], ['Bo', 'A sailor.', 'am_puck']])
    same(chosenPair().map(({ persona }) => persona.split('.')[0]), ['Your name is Ada', 'Your name is Bo'])
    await Promise.all(chosenPair().map(({ memory }, at) => memory.remember(`Line ${at}.`)))
    same(chosenPair().map(({ memory }) => [memory.id, memory.opening().diary.map(line => line.split(': ')[1])]), [[r.ids[0], ['Line 0.']], [r.ids[1], ['Line 1.']]])
    assert(told > 0, 'it was not told')
    const before = told
    await r.post('look', { id: r.ids[1], persona: 'A pilot.' })
    assert(told > before && chosenPair()[1].about === 'A pilot.', 'not told of another persona')
    await pick(r, { double: false })
    same(chosenPair(), undefined)
  } finally {
    withdraw()
  }
})
await check('two with the same voice: the second gets another one of its kind for the talk, and the saved one stays', async () => {
  const r = await rig({ faces: 2 })
  const beside = async () => (await r.send('GET', `/voice-face/status${DOUBLE}`)).json().double.voice
  await pick(r, { double: true })
  const saved = async () => (await r.status()).faces.map(({ voice }) => voice)
  same([await beside(), chosenPair()[1].voice, await saved()], ['af_bella', 'af_bella', ['', '']])
  for (const id of r.ids) await r.post('look', { id, voice: 'bm_george' })
  same([await beside(), chosenPair().map(({ voice }) => voice), await saved()], ['bm_fable', ['bm_george', 'bm_fable'], ['bm_george', 'bm_george']])
  same([voiceBeside('', 'af_heart'), voiceBeside('af_heart', ''), voiceBeside('af_bella', ''), voiceBeside('am_echo', 'bf_emma')], ['af_bella', 'af_bella', '', 'bf_emma'])
  same([voiceBeside('af_bella', 'af_bella'), voiceBeside('xx_odd', 'xx_odd')], ['af_heart', 'am_michael'])
})
await check('chance prefers new ones, then two voices, and says when there is nothing to choose from', () => {
  const face = (id, voice = '') => ({ id, voice })
  const all = random => [...Array(20).keys()].map(at => random(() => at / 20))
  const faces = [face('a'), face('b'), face('c', 'am_puck'), face('d', 'am_puck')]
  assert(all(random => drawPair(faces, ['', ''], random)).every(([one, other]) => (one < 'c') !== (other < 'c')), 'a pair with one voice')
  same([...new Set(all(random => drawPair(faces, ['a', 'c'], random)).map(pair => pair.toSorted().join('')))], ['bd'])
  same(all(random => drawSecond(faces, 'a', random)).every(([one, other]) => one === 'a' && other >= 'c'), true)
  same([drawSecond([face('a'), face('b')], 'a', () => 0), drawSecond([face('a')], 'a', () => 0), drawPair([face('a')], ['', ''], () => 0), drawPair([], ['', ''], () => 0)], [['a', 'b'], undefined, undefined, undefined])
})

console.log('== 17. two faces ==')
const TWO = '?double=1'
/** A rig on Double with the first two avatars, and a page that can draw both, or with another `query` one that cannot. */
const twoFaces = async ({ query = TWO, wait = true, how = {}, prepare, ...options } = {}) => {
  const r = await rig({ shown: true, faces: 3, ...options })
  Object.assign(r.how, how)
  prepare?.(r)
  await r.post('select', { double: true })
  await r.post('select', { id: r.ids[1], place: 2 })
  const page = await r.listen(query)
  Object.assign(r, { page }, pageOf(r, page))
  if (wait) await until('both', () => page.state() === 'ready' && (!query.includes('double') || page.second()?.state === 'ready'))
  return r
}
/** What a page with two faces was told. */
const pageOf = (r, page) => {
  page.second = () => page.of('state').at(-1)?.second
  /** Both faces by their number and where they stand, each time that was another one than before. */
  page.course = (from = 0) => page.of('state').slice(from).map(({ state, face, second }) => [[state, face], [second?.state, second?.face]]
    .map(([where, one]) => one === undefined || one === null ? '-' : `${r.ids.indexOf(one.id) + 1} ${where}`).join(', ')).filter((one, at, all) => one !== all[at - 1])
  /** The stream and the answers to requests are two connections: what a request brought about may arrive after its answer. */
  page.comes = course => until(course, () => page.course().at(-1) === course)
  return {
    choose: (id, place) => r.post('select', { id: r.ids[id - 1], place }),
    say: (job, avatar, more = '') => r.speak(page.id, job, `${avatar === undefined ? '' : `&avatar=${r.ids[avatar - 1]}`}${more}`),
  }
}
/** What the process was sent of a kind, with faces by their number. */
const sent = (r, type, at = -1) => r.serving().at(at).received.filter(one => one.type === type)
const askedFor = (r, at = -1) => sent(r, 'faces', at).map(({ asked, faces }) => [asked, ...faces.map(({ id }) => r.ids.indexOf(id) + 1)])
await check('a page that does not ask for two gets one, as ever: nothing in what it is told, nothing in what the service is sent, and only the first is loaded', async () => {
  const talk = async (double) => {
    const r = await rig({ shown: true, faces: 3 })
    if (double) {
      await r.post('select', { double: true })
      await r.post('select', { id: r.ids[1], place: 2 })
    }
    const page = await r.listen()
    await until('ready', () => page.state() === 'ready')
    same((await r.speak(page.id, 1, '&base=7')).status, 202)
    await until('done', () => page.of('done').length === 1)
    same((await r.speak(page.id, 2, `&avatar=${r.ids[1]}`)).status, 400, 'the second is not drawn for it')
    same((await r.speak(page.id, 3, `&avatar=${r.ids[0]}`)).status, 202, 'the first is')
    await until('done', () => page.of('done').length === 2)
    await r.post('select', { id: r.ids[2] })
    // The last `ready` may still be that of the one before.
    await until('another one', () => page.state() === 'ready' && page.of('state').at(-1).face.id === r.ids[2])
    await sleep(20)
    // When its files were made is not the same in two rigs.
    const plain = ({ stream: _stream, face, ...one }) => face === undefined ? one : { ...one, face: { ...face, version: 0 } }
    return { told: page.map(plain), services: r.serving().map(({ script, received }) => [script.replaceAll(r.facesDir.replaceAll('\\', '/').slice(3), ''), received]) }
  }
  const [single, double] = [await talk(false), await talk(true)]
  same(double, single)
  same(single.told[0], { type: 'hello', bytes: 0 })
  same(single.told.some(one => 'second' in one), false)
  same(single.services.map(([, received]) => received), [[{ type: 'speak', job: 1, base: 7, bytes: WAV.length }, { type: 'speak', job: 3, bytes: WAV.length }], []])
})
await check('one that asks has both, from one process: the first as always and the second beside it, and each says how it stands', async () => {
  const r = await twoFaces({ how: { besideMs: 60 } })
  same(r.page.of('hello')[0], { type: 'hello', stream: r.page.id, double: true, bytes: 0 })
  same(r.page.course(), ['1 loading, 2 loading', '1 ready, 2 loading', '1 ready, 2 ready'])
  same([r.serving().length, r.serving()[0].face.includes(r.ids[0]), askedFor(r)], [1, true, [[1, 1, 2]]])
  const { faces } = sent(r, 'faces')[0]
  same(faces.map(({ baked }) => baked), r.ids.slice(0, 2).map(id => linuxPath(join(r.facesDir, id, 'baked'))))
  same(r.serving()[0].beside, [r.ids[1]])
  const [state, status] = [r.page.of('state').at(-1), (await r.send('GET', `/voice-face/status${DOUBLE}`)).json()]
  same(Object.keys(state.second), ['face', 'state', 'message'])
  same(state.second, { face: { ...status.faces.find(({ id }) => id === r.ids[1]), voice: status.double.voice }, state: 'ready', message: '' })
  assert(status.double.voice !== '', 'both have the default voice, so the second gets another one')
  // On Single it is null, and there is one face again; chosen anew, it is loaded beside once more.
  const before = r.page.of('state').length
  await r.post('select', { double: false })
  await until('told', () => r.page.second() === null)
  await r.post('select', { double: true })
  await until('both again', () => r.page.second()?.state === 'ready')
  same([r.page.course(before), r.serving().length, askedFor(r)], [['1 ready, -', '1 ready, 2 loading', '1 ready, 2 ready'], 1, [[1, 1, 2], [2, 1], [3, 1, 2]]])
  // How the user wants the second is told as well.
  await r.post('look', { id: r.ids[1], effect: 'snow', voice: 'bm_george' })
  await until('told', () => r.page.second().face.effect === 'snow')
  same(r.page.second().face.voice, 'bm_george')
})
await check('a sentence is said by the avatar it names, in its moods, and by the first when it names none', async () => {
  const r = await twoFaces({ prepare: (r) => { moody(r, r.ids[0], ['smile']); moody(r, r.ids[1], ['thinking']) } })
  for (const [job, avatar] of [[1, 2], [2, 1], [3, undefined], [4, 2]]) same((await r.say(job, avatar, `&base=${job}&mood=smile&from=thinking`)).status, 202)
  await until('done', () => r.page.of('done').length === 4)
  const [one, two] = r.ids
  same(sent(r, 'speak'), [
    { type: 'speak', job: 1, face: two, base: 1, from: 'thinking', bytes: WAV.length },
    { type: 'speak', job: 2, face: one, base: 2, mood: 'smile', bytes: WAV.length },
    { type: 'speak', job: 3, face: one, base: 3, mood: 'smile', bytes: WAV.length },
    { type: 'speak', job: 4, face: two, base: 4, from: 'thinking', bytes: WAV.length },
  ])
  same(r.page.of('frame').map(({ job, n }) => [job, n]), [1, 2, 3, 4].flatMap(job => [0, 1, 2].map(n => [job, n])))
  same(Object.keys(r.page.of('frame')[0]), ['type', 'job', 'n', 'base', 'side', 'bytes'], 'nothing of whose it is')
  for (const avatar of [r.ids[2], '', 'nobody', '..']) same((await r.speak(r.page.id, 5, `&avatar=${avatar}`)).status, 400, avatar)
  await r.post('select', { double: false })
  same([(await r.say(6, 2)).status, (await r.say(7, 1)).status], [400, 202], 'on Single the second is in no place')
  same((await r.speak('x', 8, `&avatar=${one}`)).status, 404)
})
await check('one that is not ready answers 409 and the other one speaks, whichever of them it is', async () => {
  const r = await twoFaces({ wait: false, how: { besideMs: 100_000 } })
  same((await r.say(1, 1)).status, 409)
  await until('the first', () => r.page.state() === 'ready')
  same([(await r.say(2, 2)).status, (await r.say(3, 1)).status, r.page.second().state], [409, 202, 'loading'])
  // The places change while the second loads: the one that is ready is the second then, and the page waits for the first.
  await r.choose(2, 1)
  await r.page.comes('2 loading, 1 ready')
  same([(await r.say(4)).status, (await r.say(5, 2)).status, (await r.say(6, 1)).status], [409, 409, 202])
  same([r.serving().length, askedFor(r)], [1, [[1, 1, 2]]])
})
await check('changing one leaves the other as it is, in the middle of its sentence too, and changing places loads nothing', async () => {
  const r = await twoFaces()
  const [service] = r.serving()
  r.how.silent = true
  await r.say(1, 1)
  await r.say(2, 2)
  service.send({ type: 'frame', job: 1, n: 0, base: 0, side: 768 }, JPEG)
  await until('one picture', () => r.page.of('frame').length === 1)
  const before = r.page.of('state').length
  await r.choose(3, 2)
  await until('the new one', () => r.page.second().state === 'ready')
  service.draw(1, 2, 1)
  service.draw(2, 3)
  service.send({ type: 'done', job: 3 })
  await until('the rest of the sentence', () => r.page.of('done').length === 1)
  await sleep(20)
  same(r.page.of('frame').map(({ job, n }) => [job, n]), [[1, 0], [1, 1], [1, 2]], 'and nothing of the one that is gone')
  same([r.page.course(before), service.beside, askedFor(r)], [['1 ready, 3 loading', '1 ready, 3 ready'], [r.ids[1], r.ids[2]], [[1, 1, 2], [2, 1, 3]]])
  // The places.
  await r.choose(3, 1)
  await r.page.comes('3 ready, 1 ready')
  r.how.silent = false
  await r.say(4)
  await until('said by the new first', () => sent(r, 'speak').at(-1).job === 4)
  same([sent(r, 'speak').at(-1).face, askedFor(r).length], [r.ids[2], 2])
  // The first is changed, then both at once.
  await r.choose(2, 1)
  await r.page.comes('2 ready, 1 ready')
  same([r.serving().length, r.alive().length, service.cancels], [1, 1, 0])
  const five = await twoFaces({ faces: 5, clock: calendar(2020, 11, 24, 8) })
  await five.post('select', { random: true })
  await until('two others', () => five.page.state() === 'ready' && five.page.second().state === 'ready')
  const [, chosen] = askedFor(five)
  assert(chosen.length === 3 && chosen.slice(1).every(one => one > 2), JSON.stringify(chosen))
  same(five.serving().length, 1, 'the networks stay')
})
await check('an answer that is out of date counts for nothing, however fast avatars are chosen', async () => {
  const r = await twoFaces({ faces: 5, wait: false, how: { besideMs: 8 } })
  for (let at = 0; at < 40; at += 1) {
    await r.choose(at * 7 % 5 + 1, at % 3 === 0 ? 1 : 2)
    if (at % 6 === 0) await sleep(11)
    if (at % 11 === 0) await r.post('select', { double: at % 2 === 0 })
  }
  await r.post('select', { double: true })
  await until('both', () => r.page.state() === 'ready' && r.page.second()?.state === 'ready')
  await sleep(30)
  const [first, second] = [r.page.of('state').at(-1).face.id, r.page.second().face.id]
  const service = r.serving().at(-1)
  same([...service.up].map(baked => r.ids.findIndex(id => baked.includes(id))).sort(), [first, second].map(id => r.ids.indexOf(id)).sort())
  same([r.alive().length, r.most()], [1, 1])
})
await check('the second that cannot be loaded says why, the first goes on alone, and Show or another choice tries again', async () => {
  const r = await twoFaces({ wait: false, how: { broken: ['222222222222'] } })
  await until('failed', () => r.page.second()?.state === 'failed')
  same([r.page.state(), r.page.of('state').at(-1).message, r.page.second().message, (await r.status()).message], ['ready', '', 'This face could not be loaded.', ''])
  same([(await r.say(1, 2)).status, (await r.say(2, 1)).status], [409, 202])
  await until('said', () => r.page.of('done').length === 1)
  await r.post('wake', { stream: r.page.id })
  await sleep(40)
  same([r.serving().length, r.page.second().state, askedFor(r).length], [1, 'failed', 1], 'not by itself, nor when a page only wakes it')
  r.how.broken = []
  await r.post('show', { shown: true })
  await until('ready', () => r.page.second().state === 'ready')
  same([r.serving().length, askedFor(r)], [1, [[1, 1, 2], [2, 1, 2]]])
  r.how.broken = [r.ids[2]]
  await r.choose(3, 1)
  await r.page.comes('3 failed, 2 ready')
  same([r.page.of('state').at(-1).message, (await r.say(3)).status, (await r.say(4, 2)).status], ['This face could not be loaded.', 409, 202])
  await r.choose(1, 1)
  await r.page.comes('1 ready, 2 ready')
  same(r.serving().length, 1)
})
await check('a first with broken files does not take the second with it, at the start and after sleep', async () => {
  const r = await twoFaces({ wait: false, how: { broken: ['111111111111'] } })
  await r.page.comes('1 failed, 2 ready')
  same([r.serving().length, r.serving()[1].face.includes(r.ids[1]), askedFor(r)], [2, true, [[1, 1, 2]]])
  await r.say(1, 2)
  await until('said', () => r.page.of('done').length === 1)
  // On Single it is what it always was: two tries in a process of its own, and none is left.
  await r.post('select', { double: false })
  await until('failed', () => r.serving().length === 4 && r.page.state() === 'failed')
  await r.page.comes('1 failed, -')
  same([r.alive().length, r.page.of('state').at(-1).message], [0, 'this face has no pictures; add it again'])
})
await check('without room in memory for the second it is not loaded, and what makes room for it is counted', async () => {
  const kept = os.freemem
  let free = 40
  os.freemem = () => free * 2 ** 30
  syncBuiltinESMExports()
  try {
    const total = os.totalmem() / 2 ** 30
    // 1000 pictures of three clips, which is 4.2 GB for each, and 3 more for the first.
    const prepare = (r) => { for (const id of r.ids) moody(r, id, ['smile', 'thinking'], 1000) }
    const r = await twoFaces({ wait: false, prepare, maxMemoryGb: total - 20, how: { loadMs: 60 } })
    await until('begun', () => r.serving().length === 1)
    free = 24
    await until('refused', () => r.page.second()?.state === 'failed')
    assert(/^There is not enough free memory for another face: \d+ of \d+ GB are in use and it needs 4\. /.test(r.page.second().message), r.page.second().message)
    same([r.page.state(), askedFor(r), (await r.say(1, 1)).status], ['ready', [[1, 1]], 202])
    // One that was not loaded makes no room for another.
    await r.choose(3, 2)
    await r.page.comes('1 ready, 3 failed')
    free = 25
    await r.post('show', { shown: true })
    await r.page.comes('1 ready, 3 ready')
    // As many pictures go as come.
    free = 21
    await r.choose(2, 2)
    await r.page.comes('1 ready, 2 ready')
    same(r.serving().length, 1)
  } finally {
    os.freemem = kept
    syncBuiltinESMExports()
  }
})
await check('cancel is for both, and so are hiding, falling asleep, waking and giving way to a face that is prepared', async () => {
  const r = await twoFaces({ idleMs: 150 })
  r.how.silent = true
  await r.say(1, 1)
  await r.say(2, 2)
  same((await r.post('cancel', { stream: r.page.id })).status, 200)
  r.serving()[0].draw(1, 1)
  r.serving()[0].draw(2, 1)
  await sleep(20)
  same([r.page.of('frame').length, r.serving()[0].cancels], [0, 1])
  r.how.silent = false
  await r.say(3, 2)
  await until('asleep', () => r.page.state() === 'asleep')
  same([r.page.course().at(-1), (await r.say(4, 2)).status], ['1 asleep, 2 asleep', 409])
  await until('gone', () => r.alive().length === 0)
  // Neither changing places nor going over to one wakes them.
  await r.choose(2, 1)
  await r.post('select', { double: false })
  await r.page.comes('2 asleep, -')
  await sleep(20)
  same(r.alive().length, 0)
  // Another face does.
  await r.post('select', { double: true })
  await r.page.comes('2 ready, 1 ready')
  await r.page.comes('2 asleep, 1 asleep')
  await r.post('wake', { stream: r.page.id })
  await r.page.comes('2 ready, 1 ready')
  same(r.serving().length, 3)
  same((await r.post('show', { shown: false })).json().state, 'off')
  await r.page.comes('2 off, 1 off')
  same(r.page.of('state').at(-1).shown, false)
  await until('gone', () => r.alive().length === 0)
  await r.post('show', { shown: true })
  await r.page.comes('2 ready, 1 ready')
  // A new face is prepared in their place, and is the first then.
  const before = r.page.of('state').length
  await r.upload(PNG)
  await until('prepared', async () => (await r.status()).preparing === null)
  await until('both', () => r.page.state() === 'ready' && r.page.second().state === 'ready')
  assert(r.page.course(before).includes('2 off, 1 off'), r.page.course(before).join('; '))
  same([r.mostOnCard(), r.page.second().face.id], [1, r.ids[0]])
})
await check('when it dies it comes back with both, once, and then both have failed until they are asked for', async () => {
  const r = await twoFaces()
  r.how.silent = true
  await r.say(1, 2)
  r.serving()[0].exit(137)
  // The page hears of the end a moment after it, so its two `ready` may still be those of the one before.
  await until('back', () => r.serving().length === 2 && askedFor(r).length === 1 && r.page.state() === 'ready' && r.page.second().state === 'ready')
  same(r.page.course().some(one => one.includes('failed')), false)
  same(askedFor(r), [[1, 1, 2]])
  r.serving()[1].exit(1)
  await until('failed', () => r.page.course().at(-1) === '1 failed, 2 failed')
  await sleep(40)
  same([r.serving().length, r.page.second().message], [2, 'The face service stopped.'])
  await r.post('show', { shown: true })
  await until('both', () => r.page.course().at(-1) === '1 ready, 2 ready')
  same(r.serving().length, 3)
})
await check('there are no large pictures of two, and on Single the wish holds again', async () => {
  const r = await twoFaces({ prepare: (r) => { for (const id of r.ids) { moody(r, id, []); sharp(join(r.facesDir, id)) } } })
  const hd = () => r.page.of('hd').map(({ state, why }) => `${state}${why === '' ? '' : ` ${why}`}`)
  await r.post('hd', { stream: r.page.id, hd: true })
  await until('answered', () => hd().length === 1)
  same([hd(), sent(r, 'hd').length, r.page.of('hd')[0].message], [['off double'], 0, 'There is no sharp picture while two avatars are shown.'])
  await r.post('select', { double: false })
  await until('large', () => hd().at(-1) === 'ready')
  same(hd(), ['off double', 'loading', 'ready'])
  await r.post('select', { double: true })
  await until('small', () => hd().at(-1) === 'off double')
  await until('both', () => r.page.second()?.state === 'ready')
  const order = r.serving()[0].received.map(({ type, on, faces }) => type === 'hd' ? `large ${on}` : `${type} ${faces?.length}`)
  same(order, ['faces 2', 'faces 1', 'large true', 'large false', 'faces 2'], 'let go of before the second is loaded')
  // A page that draws one of the two has them, as ever.
  const old = await r.listen()
  await r.post('hd', { stream: old.id, hd: true })
  await until('large', () => old.of('hd').at(-1)?.state === 'ready')
})
await check('a stream that only dropped finds both still there, and one of a page that draws one lets go of the second', async () => {
  const r = await twoFaces({ leaveGraceMs: 150 })
  r.page.close()
  await sleep(40)
  const again = await r.listen(TWO)
  pageOf(r, again)
  await sleep(180)
  same([again.course(), r.serving().length, askedFor(r)], [['1 ready, 2 ready'], 1, [[1, 1, 2]]])
  const old = await r.listen()
  await until('told', () => askedFor(r).length === 2)
  same([again.at(-1).type, askedFor(r)[1], old.of('hello')[0].double, r.serving().length], ['taken', [2, 1], undefined, 1])
  old.close()
  await until('the end', () => r.alive().length === 0)
})
await check('an avatar that is deleted leaves the other one up, in the first place, and one whose mood is deleted stays as well', async () => {
  const r = await twoFaces()
  same((await r.post('delete', { id: r.ids[0] })).status, 200)
  await r.page.comes('2 ready, -')
  same(askedFor(r), [[1, 1, 2], [2, 2]])
  same([r.serving().length, (await r.say(1, 2)).status, existsSync(join(r.facesDir, r.ids[0]))], [1, 202, false])
  await r.choose(3, 2)
  await until('both', () => r.page.course().at(-1) === '2 ready, 3 ready')
  moody(r, r.ids[2], ['smile'])
  same((await r.post('moods/delete', { id: r.ids[2], mood: 'smile' })).status, 200)
  await sleep(40)
  same([r.serving().length, r.page.course().at(-1), r.page.second().face.moods], [1, '2 ready, 3 ready', []])
})
await check('in Light mode the small files of both are made at once, first those of the first, and both speak there', async () => {
  const r = await rig({ shown: true, faces: 3 })
  for (const id of r.ids) moody(r, id, ['smile'])
  await r.post('select', { double: true })
  await r.post('select', { id: r.ids[1], place: 2 })
  const page = await r.listen(`${TWO}&light=1`)
  Object.assign(r, { page }, pageOf(r, page))
  same(page.of('hello')[0], { type: 'hello', stream: page.id, light: true, double: true, bytes: 0 })
  await until('both', () => page.second()?.face.light !== undefined && page.second().state === 'ready')
  same([...new Set(r.shrinks().map(one => one.of.slice(0, 12)))], r.ids.slice(0, 2))
  same([page.of('state').at(-1).face.light, page.second().face.light], [(await lights(r))[r.ids[0]], (await lights(r))[r.ids[1]]])
  r.how.silent = true
  for (const [part, body] of [ADPCM.subarray(0, 9000), ADPCM.subarray(9000)].entries()) {
    same((await r.send('POST', `/voice-face/speak?stream=${page.id}&job=1&base=4&part=${part}&of=2&avatar=${r.ids[1]}`, { body })).status, 202)
  }
  same((await r.speak(page.id, 2, `&avatar=${r.ids[0]}`)).status, 202)
  await until('both sentences', () => sent(r, 'speak').length === 2)
  same(sent(r, 'speak').map(({ job, face, light, bytes }) => [job, face, light, bytes]), [[1, r.ids[1], true, PCM.length], [2, r.ids[0], true, WAV.length]])
  for (const job of [1, 2]) r.serving()[0].send({ type: 'frame', job, n: 0, base: 0, side: 640, at: [1, 2, 3, 4] }, mouth(1500))
  await until('a mouth of each', () => page.of('frame').length === 2)
  same(page.of('frame').map(({ job }) => job), [1, 2])
})
await check('what the service says of a picture or a face that is not known here goes to the page as it is, and into no log', async () => {
  const pose = { yaw: 0.125, brows: [1, 2], none: null }
  const r = await twoFaces({ how: { silent: true, says: { poses: 'v2', points: [6, 12] } } })
  same([r.page.of('state').at(-1).points, r.page.of('state').at(-1).poses, r.page.second().points], [[6, 12], 'v2', [6, 12]])
  same(r.page.of('state').filter(({ state }) => state === 'loading').some(one => 'poses' in one), false, 'only once it is there')
  await r.say(1, 2)
  r.serving()[0].send({ type: 'frame', job: 1, n: 0, base: 0, side: 640, pose, brows: 0.5 }, JPEG)
  await until('it', () => r.page.of('frame').length === 1)
  same(r.page.of('frame')[0], { type: 'frame', job: 1, n: 0, base: 0, side: 640, pose, brows: 0.5, bytes: JPEG.length })
  same(r.logs.filter(line => /pose|brow|yaw|points/.test(line)), [])
  const slow = await slim()
  slow.how.silent = true
  await slow.speak(slow.page.id, 1)
  slow.serving()[0].send({ type: 'frame', job: 1, n: 0, base: 0, side: 640, at: [1, 2, 3, 4], pose, brows: 0.5 }, mouth(1500))
  await until('it', () => slow.page.of('frame').length === 1)
  same(slow.page.of('frame')[0], { type: 'frame', job: 1, n: 0, base: 0, side: 640, at: [1, 2, 3, 4], pose, brows: 0.5, bytes: 1500 })
  same(slow.logs.filter(line => /pose|brow|yaw/.test(line)), [])
})

console.log('== 18. three avatars ==')
const TRIPLE = '?triple=1'
const statusOf = async (r, query = TRIPLE) => (await r.send('GET', `/voice-face/status${query}`)).json()
/** How many talk, and who is in the three places, by the number of the face; null for nobody. */
const seats = (r, { selected, double, triple }) =>
  [triple.on ? 3 : double.on ? 2 : 1, ...[selected, double.second, triple.third].map(id => id === '' ? null : r.ids.indexOf(id))]
const pickOf = async (r, body) => { const answer = await r.post(`select${TRIPLE}`, body); return answer.status === 200 ? seats(r, answer.json()) : answer.status }
/** A rig with so many avatars, the first three in the three places. */
const trio = async ({ faces = 4, count = 3, ...options } = {}) => {
  const r = await rig({ faces, ...options })
  for (const [at, id] of r.ids.slice(0, 3).entries()) await r.post(`select${TRIPLE}`, { id, place: at + 1 })
  same(await pickOf(r, { avatars: count }), [count, 0, 1, 2])
  return r
}
await check('only a page that asks for three hears of the third, and the other two answers are as they were', async () => {
  const r = await rig({ faces: 3 })
  await r.post('select', { double: true })
  const [plain, two] = [await r.status(), await statusOf(r, DOUBLE)]
  same((await statusOf(r)).triple, { on: false, third: '', voice: '', possible: true })
  same(Object.keys(await statusOf(r)), [...Object.keys(two), 'triple'])
  same(Object.keys(two), [...Object.keys(plain), 'double'])
  for (const [path, body] of [['select', { id: r.ids[0] }], ['show', { shown: false }], ['look', { id: r.ids[0], effect: '' }]]) same('triple' in (await r.post(`${path}${TRIPLE}`, body)).json(), true, path)
  same((await statusOf(await rig({ faces: 2 }))).triple.possible, false)
})
await check('1, 2 or 3 avatars: empty places are filled by chance, the others are remembered, and a restart changes nothing', async () => {
  const clock = calendar(2020, 11, 24, 8)
  let r = await rig({ faces: 5, clock })
  const { ids, facesDir } = r
  const [count, ...three] = await pickOf(r, { avatars: 3 })
  same([count, three[0], new Set(three).size, three.includes(null)], [3, 0, 3, false])
  const [, second, third] = three
  same(savedState(r), { version: 1, shown: false, selected: ids[0], second: ids[second], double: true, third: ids[third], triple: true })
  same(await pickOf(r, { avatars: 2 }), [2, ...three])
  same(savedState(r), { version: 1, shown: false, selected: ids[0], second: ids[second], double: true, third: ids[third] })
  same(await pickOf(r, { avatars: 1 }), [1, ...three])
  await r.dispose()
  r = Object.assign(await rig({ dir: facesDir, clock }), { ids })
  const { asked } = clock
  same([seats(r, await statusOf(r)), await pickOf(r, { avatars: 3 }), clock.asked], [[1, ...three], [3, ...three], asked])
  for (const avatars of [0, 4, '3', true, null]) same(await pickOf(r, { avatars }), 404, JSON.stringify(avatars))
  same((await r.post(`select${DOUBLE}`, { avatars: 1 })).status, 404, 'from a page that knows two only')
  same(seats(r, await statusOf(r)), [3, ...three])
})
await check('a page that knows two with Triple chosen: its Double is on and stays Triple, its Single is Single, and it reaches the first two places', async () => {
  const r = await trio()
  const two = async body => places(r, (await r.post(`select${DOUBLE}`, body)).json())
  same(places(r, await statusOf(r, DOUBLE)), [true, 0, 1])
  same([await two({ double: true }), seats(r, await statusOf(r))], [[true, 0, 1], [3, 0, 1, 2]])
  same([await two({ id: r.ids[3], place: 2 }), seats(r, await statusOf(r))], [[true, 0, 3], [3, 0, 3, 2]])
  same([await two({ id: r.ids[2], place: 1 }), seats(r, await statusOf(r))], [[true, 2, 3], [3, 2, 3, 0]], 'whoever is in the third place changes too')
  same((await r.post(`select${DOUBLE}`, { id: r.ids[1], place: 3 })).status, 404)
  same([await two({ double: false }), seats(r, await statusOf(r))], [[false, 2, 3], [1, 2, 3, 0]])
  same([await two({ double: true }), seats(r, await statusOf(r))], [[true, 2, 3], [2, 2, 3, 0]], 'a page that knows two turns on two')
  // One that knows of a single avatar.
  await pickOf(r, { avatars: 3 })
  await r.post('select', { id: r.ids[0] })
  same(seats(r, await statusOf(r)), [3, 0, 3, 2])
})
await check('the same avatar is never in two places: whoever has one already changes with the one that is there', async () => {
  const r = await trio()
  for (const [[id, place], want] of [
    [[2, 1], [2, 1, 0]], [[0, 2], [2, 0, 1]], [[1, 3], [2, 0, 1]], [[3, 3], [2, 0, 3]], [[0, 3], [2, 3, 0]], [[1, 1], [1, 3, 0]], [[1, 2], [3, 1, 0]],
  ]) {
    same(await pickOf(r, { id: r.ids[id], place }), [3, ...want], JSON.stringify([id, place]))
    const { selected, second, third } = savedState(r)
    same(new Set([selected, second, third]).size, 3)
  }
  // While fewer talk, as well.
  await pickOf(r, { avatars: 1 })
  same(await pickOf(r, { id: r.ids[0], place: 1 }), [1, 0, 1, 3])
  same(await pickOf(r, { id: r.ids[2], place: 3 }), [1, 0, 1, 2])
})
await check('there is never an empty place before one that is taken', async () => {
  const r = await rig({ faces: 4 })
  same(await pickOf(r, { id: r.ids[2], place: 3 }), [1, 0, 2, null], 'the second place was empty')
  same(await pickOf(r, { id: r.ids[2], place: 3 }), [1, 0, 2, null], 'and it can only stay there')
  same(await pickOf(r, { id: r.ids[3], place: 3 }), [1, 0, 2, 3])
  same(await pickOf(r, { id: r.ids[0], place: 3 }), [1, 3, 2, 0])
  for (const [saved, want] of [
    [{ third: 1 }, [3, 0, 1, null]], [{ second: 0, third: 1 }, [3, 0, 1, null]], [{ second: 1, third: 1 }, [3, 0, 1, null]], [{ second: 1, third: 2 }, [3, 0, 1, 2]], [{ second: 7, third: 'x' }, [3, 0, null, null]],
  ]) {
    const { ids, facesDir } = r
    writeFileSync(join(facesDir, 'state.json'), JSON.stringify({ version: 1, shown: false, selected: ids[0], double: true, triple: true, ...Object.fromEntries(Object.entries(saved).map(([key, at]) => [key, ids[at] ?? at])) }))
    const next = Object.assign(await rig({ dir: facesDir }), { ids })
    same(seats(next, await statusOf(next)), want, JSON.stringify(saved))
    await next.dispose()
  }
})
await check('by chance: three others on Triple, as far as there are so many, and never one twice', async () => {
  const clock = calendar(2020, 11, 24, 8)
  const r = await trio({ faces: 6, clock })
  let before = [0, 1, 2]
  for (let at = 0; at < 30; at += 1) {
    clock.chance = (at * 7 % 10) / 10
    const [count, ...now] = await pickOf(r, { random: true })
    assert(count === 3 && new Set(now).size === 3 && now.every(one => one !== null && !before.includes(one)), JSON.stringify([before, now]))
    before = now
  }
  const few = await trio({ faces: 3, clock })
  before = [0, 1, 2]
  for (let at = 0; at < 10; at += 1) {
    clock.chance = (at * 7 % 10) / 10
    const [, ...now] = await pickOf(few, { random: true })
    assert(now.toSorted().join() === '0,1,2' && now[0] !== before[0], JSON.stringify([before, now]))
    before = now
  }
  // Two and one are drawn as before, and the third is only remembered.
  await pickOf(r, { avatars: 2 })
  const [, first, second] = await pickOf(r, { random: true })
  same(new Set([first, second, ...before]).size >= 2, true)
  const { triple } = await statusOf(r)
  assert(triple.third !== '' && ![first, second].includes(r.ids.indexOf(triple.third)), 'in two places')
})
await check('with too few avatars the answer is 409 and nothing changes', async () => {
  for (const faces of [2, 1, 0]) {
    const r = await rig({ faces })
    await pickOf(r, { avatars: 2 })
    const before = savedState(r)
    const answer = await r.post(`select${TRIPLE}`, { avatars: 3 })
    same([answer.status, answer.json().error, savedState(r)], [409, 'There have to be three avatars for that.', before])
    same(await pickOf(r, { avatars: 2 }), faces === 2 ? [2, 0, 1, null] : 409)
    await r.dispose()
  }
})
await check('one that is deleted leaves its place, and those behind it move up; the talk goes on with the others', async () => {
  const names = () => chosenPair()?.map(({ memory }) => memory.id)
  for (const [gone, want] of [[0, [3, 1, 2, null]], [1, [3, 0, 2, null]], [2, [3, 0, 1, null]], [3, [3, 0, 1, 2]]]) {
    const r = await trio()
    const status = (await r.post(`delete${TRIPLE}`, { id: r.ids[gone] })).json()
    same([seats(r, status), names()], [want, want.slice(1).filter(at => at !== null).map(at => r.ids[at])], String(gone))
    if (gone === 1) {
      same(await pickOf(r, { avatars: 3 }), [3, 0, 2, 3], 'the place is filled again')
      for (const at of [0, 2]) await r.post('delete', { id: r.ids[at] })
      same([seats(r, await statusOf(r)), names()], [[3, 3, null, null], undefined])
      same([await pickOf(r, { avatars: 3 }), await pickOf(r, { avatars: 2 }), await pickOf(r, { double: true })], [409, 409, 409])
    }
    await r.dispose()
  }
  // With two of three left, a page that knows two can still say Double, and chance has them change places.
  const r = await trio({ faces: 3 })
  await r.post('delete', { id: r.ids[1] })
  same([places(r, (await r.post(`select${DOUBLE}`, { double: true })).json()), await pickOf(r, { random: true })], [[true, 0, 2], [3, 2, 0, null]])
  // On Single the first place stays empty.
  const single = await trio({ faces: 3, count: 1 })
  same(seats(single, (await single.post(`delete${TRIPLE}`, { id: single.ids[0] })).json()), [1, null, 1, 2])
})
await check('the talk gets all three, each with its own persona, voice and memory, and as many as are chosen', async () => {
  const r = await rig({ faces: 3 })
  for (const [at, [name, voice]] of [['Ada', 'bf_emma'], ['Bo', 'am_puck'], ['Cleo', 'af_nicole']].entries()) await r.post('look', { id: r.ids[at], name, persona: `Persona ${at}.`, voice })
  for (const [at, id] of r.ids.entries()) await pickOf(r, { id, place: at + 1 })
  const told = () => chosenPair()?.map(({ name, about, voice, memory }) => [name, about, voice, r.ids.indexOf(memory.id)])
  const all = [['Ada', 'Persona 0.', 'bf_emma', 0], ['Bo', 'Persona 1.', 'am_puck', 1], ['Cleo', 'Persona 2.', 'af_nicole', 2]]
  for (const [avatars, want] of [[3, all], [2, all.slice(0, 2)], [1, undefined], [3, all]]) {
    await pickOf(r, { avatars })
    same(told(), want)
  }
})
await check('three with the same voice: the later ones get others of its kind for the talk, all differ, and the saved ones stay', async () => {
  const r = await trio({ faces: 3 })
  const voices = async () => { const { double, triple } = await statusOf(r); return [double.voice, triple.voice] }
  const talking = () => chosenPair().map(({ voice }) => voice)
  same([await voices(), talking()], [['af_bella', 'af_nicole'], ['', 'af_bella', 'af_nicole']])
  for (const id of r.ids) await r.post('look', { id, voice: 'bm_george' })
  same([await voices(), talking()], [['bm_fable', 'bm_lewis'], ['bm_george', 'bm_fable', 'bm_lewis']])
  same((await r.status()).faces.map(({ voice }) => voice), ['bm_george', 'bm_george', 'bm_george'])
  // What the second gets instead is not the voice of the third, which keeps its own.
  await r.post('look', { id: r.ids[2], voice: 'bm_fable' })
  same([await voices(), talking()], [['bm_lewis', 'bm_fable'], ['bm_george', 'bm_lewis', 'bm_fable']])
  await r.post('look', { id: r.ids[1], voice: 'am_puck' })
  await r.post('look', { id: r.ids[2], voice: 'am_puck' })
  same(talking(), ['bm_george', 'am_puck', 'am_michael'])
  // A page that knows two hears of the same voice as the talk.
  same((await statusOf(r, DOUBLE)).double.voice, 'am_puck')
  for (const kind of ['af', 'am', 'bf', 'bm', 'xx']) {
    const given = voicesFor([`${kind}_same`, `${kind}_same`, `${kind}_same`])
    same(new Set(given).size, 3, given.join())
  }
  same(voicesFor(['', 'af_heart', 'af_bella']), ['', 'af_nicole', 'af_bella'])
})
await check('chance for three: new ones first, then another place, then a voice of its own, and undefined for too few', () => {
  const face = (id, voice = '') => ({ id, voice })
  const faces = [face('a'), face('b'), face('c', 'am_puck'), face('d', 'am_puck'), face('e', 'bm_lewis')]
  const all = draw => [...Array(20).keys()].map(at => draw(() => at / 20))
  same(all(random => drawThree(faces, ['', '', ''], random)).every(three => new Set(three.map(id => faces.find(one => one.id === id).voice)).size === 3), true)
  same(all(random => drawThree(faces, ['a', 'c', ''], random)).every(three => ['b', 'd', 'e'].every(id => three.includes(id))), true)
  same(all(random => drawBeside(faces, ['a', 'c'], random)).every(id => id === 'e'), true)
  same([drawBeside(faces.slice(0, 2), ['a', 'b'], () => 0), drawThree(faces.slice(0, 2), ['', '', ''], () => 0), drawOthers(faces.slice(0, 1), ['a'], () => 0)], [undefined, undefined, undefined])
  same([drawOthers(faces, ['a'], () => 0), drawOthers(faces.slice(0, 2), ['a', 'b', 'c'], () => 0)], [['b'], ['b', 'a']])
})

console.log('== 19. three faces ==')
const THREE = '?triple=1'
/** A rig on Triple with the first three avatars, and a page that can draw all, or with another `query` one that cannot. */
const threeFaces = async ({ query = THREE, wait = true, how = {}, prepare, ...options } = {}) => {
  const r = await rig({ shown: true, faces: 5, ...options })
  Object.assign(r.how, how)
  prepare?.(r)
  for (const at of [0, 1, 2]) await r.post(`select${TRIPLE}`, { id: r.ids[at], place: at + 1 })
  await r.post(`select${TRIPLE}`, { avatars: 3 })
  const page = await r.listen(query)
  Object.assign(r, { page }, pageOf3(r, page))
  if (wait) await r.comes('1 ready, 2 ready, 3 ready')
  return r
}
const pageOf3 = (r, page) => {
  const say = ({ state, face, second, third }) => [{ state, face }, second, third].map(one => one === undefined || one === null || one.face === null ? '-' : `${r.ids.indexOf(one.face.id) + 1} ${one.state}`).join(', ')
  page.third = () => page.of('state').at(-1)?.third
  page.second = () => page.of('state').at(-1)?.second
  const course = (from = 0) => page.of('state').slice(from).map(say).filter((one, at, all) => one !== all[at - 1])
  return {
    course, comes: what => until(`${what}, not ${course().at(-1)}`, () => course().at(-1) === what),
    put: (id, place) => r.post(`select${TRIPLE}`, { id: r.ids[id - 1], place }),
    count: avatars => r.post(`select${TRIPLE}`, { avatars }),
    say: (job, avatar, more = '') => r.speak(page.id, job, `&avatar=${r.ids[avatar - 1]}${more}`),
  }
}
await check('a page that can draw three has all, from one process, one loaded after the other, and each says how it stands', async () => {
  const r = await threeFaces({ how: { besideMs: 60 } })
  same(r.page.of('hello')[0], { type: 'hello', stream: r.page.id, double: true, triple: true, bytes: 0 })
  same([r.course()[0], r.course().at(-1)], ['1 loading, 2 loading, 3 loading', '1 ready, 2 ready, 3 ready'])
  assert(r.course().includes('1 ready, 2 ready, 3 loading'), r.course().join('; '))
  same([r.serving().length, r.serving()[0].face.includes(r.ids[0]), askedFor(r), r.serving()[0].beside], [1, true, [[1, 1, 2, 3]], [r.ids[1], r.ids[2]]])
  const [state, status] = [r.page.of('state').at(-1), await statusOf(r)]
  same(state.third, { face: { ...status.faces.find(({ id }) => id === r.ids[2]), voice: status.triple.voice }, state: 'ready', message: '' })
  same([state.second.face.voice, state.third.face.voice], ['af_bella', 'af_nicole'])
  // Two, one and three again: whoever is not needed is let go of, and the networks stay.
  await r.count(2)
  await r.comes('1 ready, 2 ready, -')
  same([r.page.third(), r.page.second().state], [null, 'ready'])
  await r.count(1)
  await r.comes('1 ready, -, -')
  await r.count(3)
  await r.comes('1 ready, 2 ready, 3 ready')
  same([r.serving().length, askedFor(r)], [1, [[1, 1, 2, 3], [2, 1, 2], [3, 1], [4, 1, 2, 3]]])
})
await check('a page that can draw two is told of two with Triple chosen, just as on Double, and one that draws one of one', async () => {
  const talk = async (query, avatars) => {
    const r = await threeFaces({ query, wait: false })
    await r.count(avatars)
    await until('ready', () => r.page.state() === 'ready' && (!query.includes('double') || r.page.second()?.state === 'ready'))
    same((await r.say(1, 1)).status, 202)
    same([(await r.say(2, 2)).status, (await r.say(3, 3)).status], [query === '' ? 400 : 202, 400])
    await sleep(40)
    // When its files were made is not the same in two rigs, and which face is told of in how many records is chance.
    const plain = ({ stream: _stream, ...one }) => JSON.stringify(one, (key, value) => key === 'version' ? 0 : value)
    return [[...new Set(r.page.map(plain))].at(-1), askedFor(r).at(-1)?.slice(1), r.page.of('hello').map(plain), Object.keys(r.page.of('state').at(-1)), r.serving().length]
  }
  for (const [query, avatars] of [[TWO, 2], ['', 1]]) {
    const [of3, plain] = [await talk(query, 3), await talk(query, avatars)]
    same(of3, plain, query)
    same(of3[3].includes('third'), false)
  }
})
await check('any of the three says a sentence, one that is in no place gets 400, and one that is not ready 409 while the others speak', async () => {
  const r = await threeFaces({ prepare: (r) => { moody(r, r.ids[2], ['smile']) } })
  for (const [job, avatar] of [[1, 3], [2, 1], [3, 2], [4, 3]]) same((await r.say(job, avatar, '&mood=smile')).status, 202)
  same((await r.speak(r.page.id, 5)).status, 202)
  await until('done', () => r.page.of('done').length === 5)
  same(sent(r, 'speak').map(({ job, face, mood }) => [job, r.ids.indexOf(face) + 1, mood]), [[1, 3, 'smile'], [2, 1, undefined], [3, 2, undefined], [4, 3, 'smile'], [5, 1, undefined]])
  same((await r.say(6, 4)).status, 400)
  await r.count(2)
  same([(await r.say(7, 3)).status, (await r.say(8, 2)).status], [400, 202])
  const slow = await threeFaces({ wait: false, how: { besideMs: 100_000 } })
  await until('the first', () => slow.page.state() === 'ready')
  same([(await slow.say(1, 3)).status, (await slow.say(2, 1)).status], [409, 202])
})
await check('changing one of three leaves the others as they are, in the middle of a sentence too, and changing places loads nothing', async () => {
  const r = await threeFaces()
  const [service] = r.serving()
  r.how.silent = true
  await r.say(1, 1)
  await r.say(2, 3)
  await r.put(4, 2)
  await r.comes('1 ready, 4 ready, 3 ready')
  for (const job of [1, 2]) { service.draw(job, 2); service.send({ type: 'done', job }) }
  await until('both sentences', () => r.page.of('done').length === 2)
  same([askedFor(r), service.beside], [[[1, 1, 2, 3], [2, 1, 4, 3]], r.ids.slice(1, 4)])
  await r.put(3, 1)
  await r.comes('3 ready, 4 ready, 1 ready')
  await r.put(4, 3)
  await r.comes('3 ready, 1 ready, 4 ready')
  same([r.serving().length, askedFor(r).length, service.cancels], [1, 2, 0])
})
await check('without room in memory for the third the two go on, the page is told why, and Show tries it again', async () => {
  const kept = os.freemem
  let free = 40
  os.freemem = () => free * 2 ** 30
  syncBuiltinESMExports()
  try {
    const total = os.totalmem() / 2 ** 30
    // 1000 pictures of three clips, which is 4.2 GB for each, and 3 more for the first.
    const prepare = (r) => { for (const id of r.ids) moody(r, id, ['smile', 'thinking'], 1000) }
    const r = await threeFaces({ wait: false, prepare, maxMemoryGb: total - 20, how: { loadMs: 60 } })
    await until('begun', () => r.serving().length === 1)
    // Enough for one more, and not for two.
    free = 25
    await r.comes('1 ready, 2 ready, 3 failed')
    assert(/^There is not enough free memory for another face: \d+ of \d+ GB are in use and it needs 8\. /.test(r.page.third().message), r.page.third().message)
    same([askedFor(r), (await r.say(1, 2)).status, (await r.say(2, 3)).status, (await r.say(3, 1)).status], [[[1, 1, 2]], 202, 409, 202])
    free = 30
    await r.post('show', { shown: true })
    await r.comes('1 ready, 2 ready, 3 ready')
    same(r.serving().length, 1)
  } finally {
    os.freemem = kept
    syncBuiltinESMExports()
  }
})
await check('one of three with broken files fails by itself, in whichever place, and the other two are there', async () => {
  for (const [at, course] of [[0, '1 failed, 2 ready, 3 ready'], [1, '1 ready, 2 failed, 3 ready'], [2, '1 ready, 2 ready, 3 failed']]) {
    const r = await threeFaces({ wait: false, how: { broken: [String(at + 1).repeat(12)] } })
    await r.comes(course)
    for (const place of [1, 2, 3]) same((await r.say(place, place)).status, place === at + 1 ? 409 : 202)
    r.how.broken = []
    await r.post('show', { shown: true })
    await r.comes('1 ready, 2 ready, 3 ready')
    await r.dispose()
  }
})
await check('cancel, hiding, falling asleep, waking and a process that dies are for all three', async () => {
  const r = await threeFaces({ idleMs: 150 })
  r.how.silent = true
  for (const job of [1, 2, 3]) await r.say(job, job)
  same((await r.post('cancel', { stream: r.page.id })).status, 200)
  for (const job of [1, 2, 3]) r.serving()[0].draw(job, 1)
  await sleep(20)
  same([r.page.of('frame').length, r.serving()[0].cancels], [0, 1])
  r.how.silent = false
  await r.say(4, 3)
  await r.comes('1 asleep, 2 asleep, 3 asleep')
  await r.post('wake', { stream: r.page.id })
  await r.comes('1 ready, 2 ready, 3 ready')
  await r.post('show', { shown: false })
  await r.comes('1 off, 2 off, 3 off')
  await r.post('show', { shown: true })
  await r.comes('1 ready, 2 ready, 3 ready')
  const { length } = r.serving()
  r.serving().at(-1).exit(137)
  await until('back', () => r.serving().length === length + 1 && askedFor(r).length === 1 && r.course().at(-1) === '1 ready, 2 ready, 3 ready')
  same([askedFor(r), r.alive().length], [[[1, 1, 2, 3]], 1])
})
await check('there are no large pictures of three, and one that is deleted leaves the other two up', async () => {
  const r = await threeFaces({ prepare: (r) => { for (const id of r.ids) { moody(r, id, []); sharp(join(r.facesDir, id)) } } })
  await r.post('hd', { stream: r.page.id, hd: true })
  await until('answered', () => r.page.of('hd').length === 1)
  const { state, why, message } = r.page.of('hd')[0]
  same([state, why, message, sent(r, 'hd').length], ['off', 'double', 'There is no sharp picture while three avatars are shown.', 0])
  same((await r.post('delete', { id: r.ids[1] })).status, 200)
  await r.comes('1 ready, 3 ready, -')
  same([askedFor(r).at(-1).slice(1), r.serving().length, (await r.say(1, 3)).status], [[1, 3], 1, 202])
})
await check('in Light mode the small files are made in the order of the places, and all three speak there', async () => {
  const r = await rig({ shown: true, faces: 4 })
  for (const id of r.ids) moody(r, id, ['smile'])
  for (const [at, face] of [3, 1, 2].entries()) await r.post(`select${TRIPLE}`, { id: r.ids[face], place: at + 1 })
  same((await r.post(`select${TRIPLE}`, { avatars: 3 })).status, 200)
  const page = await r.listen(`${THREE}&light=1`)
  Object.assign(r, { page }, pageOf3(r, page))
  same(page.of('hello')[0], { type: 'hello', stream: page.id, light: true, double: true, triple: true, bytes: 0 })
  await until('all', () => page.third()?.face.light !== undefined && page.third().state === 'ready' && page.second().state === 'ready')
  same([...new Set(r.shrinks().map(one => one.of.slice(0, 12)))], [3, 1, 2].map(at => r.ids[at]))
  for (const job of [1, 2, 3]) same((await r.speak(page.id, job, `&avatar=${r.ids[job]}`)).status, 202)
})

console.log('== 20. the faces are kept for a while ==')
/** A rig for one, two and three avatars whose faces are up, each with what its page asks the stream with. Nothing in here ends because time is over. */
const groups = [
  ['one', '', options => ready({ leaveGraceMs: 60_000, ...options })],
  ['two', TWO, options => twoFaces({ leaveGraceMs: 60_000, ...options })],
  ['three', THREE, options => threeFaces({ leaveGraceMs: 60_000, ...options })],
]
/** How all faces of a page stood, each time that was another way than before. */
const stood = page => page.of('state').map(({ shown, state, second, third }) => [shown ? 'shown' : 'hidden', state, second?.state, third?.state].filter(one => one !== undefined).join(' '))
  .filter((one, at, all) => one !== all[at - 1])
const allReady = { one: 'shown ready', two: 'shown ready ready', three: 'shown ready ready ready' }
/** A page opens its stream. Returns it when it has been told how things stand, and what comes right after that. */
const opens = async (r, query) => {
  const page = await r.listen(query)
  await until('told', () => page.of('state').length > 0)
  await sleep(40)
  return page
}
/** Hide and Show as the page does them: hidden, it closes its stream, and shown, it opens one once it has the answer. */
const hides = async (r) => {
  r.page.close()
  return (await r.post('show', { shown: false })).json()
}
const shows = async (r, query) => {
  const { state } = (await r.post('show', { shown: true })).json()
  return [state, await opens(r, query)]
}
await check('that is a minute', () => {
  same(new avatars.Config({}).leaveGraceMs, 60_000)
})
await check('hidden and shown again, one, two and three are ready at once, by the same process, and meanwhile nothing is drawn', async () => {
  for (const [name, query, open] of groups) {
    const r = await open()
    const [service] = r.serving()
    r.how.silent = true
    same((await r.speak(r.page.id, 1)).status, 202, name)
    same([(await hides(r)).state, (await r.status()).shown, (await r.status()).state], ['off', false, 'off'], name)
    await until('dropped', () => service.cancels === 1)
    service.draw(1, 3)
    await sleep(40)
    same([service.exited, r.page.of('frame').length], [false, 0], name)
    const before = service.received.length
    const [state, page] = await shows(r, query)
    same([state, stood(page), r.serving().length, r.alive().length], ['ready', [allReady[name]], 1, 1], name)
    same([service.received.length, page.of('frame').length], [before, 0], `${name}: it is told nothing anew`)
    r.how.silent = false
    const last = name === 'one' ? r.ids[0] : name === 'two' ? r.ids[1] : r.ids[2]
    same((await r.speak(page.id, 2, `&avatar=${last}`)).status, 202, name)
    await until('said', () => page.of('done').length === 1)
    await r.dispose()
  }
})
await check('the same for a page that keeps its stream, because another one hides them: it is told at once, and gets no picture', async () => {
  for (const [name, , open] of groups) {
    const r = await open()
    const [service] = r.serving()
    r.how.silent = true
    await r.speak(r.page.id, 1)
    await r.post('show', { shown: false })
    await until('told', () => r.page.of('state').at(-1).shown === false)
    same(stood(r.page).at(-1), allReady[name].replaceAll('ready', 'off').replace('shown', 'hidden'), name)
    await until('dropped', () => service.cancels === 1)
    service.draw(1, 3)
    same((await r.speak(r.page.id, 2)).status, 409, name)
    await sleep(20)
    await r.post('show', { shown: true })
    await until('ready', () => stood(r.page).at(-1) === allReady[name])
    same([stood(r.page).slice(-3), r.page.of('frame').length, r.serving().length], [[allReady[name], stood(r.page).at(-2), allReady[name]], 0, 1], name)
    same(service.received.filter(({ type }) => type === 'speak').length, 1, name)
    await r.dispose()
  }
})
await check('a page that is away for longer than a stream that dropped finds all of them ready', async () => {
  const rigs = await Promise.all(groups.map(async ([name, query, open]) => [name, query, await open()]))
  for (const [, , r] of rigs) r.page.close()
  await sleep(3_300)
  for (const [name, query, r] of rigs) {
    same([(await r.status()).state, r.alive().length], ['ready', 1], name)
    same([stood(await opens(r, query)), r.serving().length], [[allReady[name]], 1], name)
  }
})
await check('when the time is over the process ends, and it counts from hiding, whatever the page does then', async () => {
  const r = await threeFaces({ leaveGraceMs: 600 })
  const begun = Date.now()
  await r.post('show', { shown: false })
  await sleep(300)
  same(r.alive().length, 1)
  r.page.close()
  await r.post('show', { shown: false })
  await opens(r, THREE)
  await until('gone', () => r.alive().length === 0)
  const took = Date.now() - begun
  assert(took >= 590 && took < 850, `${took} ms`)
  const [state, page] = await shows(r, THREE)
  same(state, 'loading')
  await until('all', () => stood(page).at(-1) === allReady.three)
  same([r.serving().length, r.most()], [2, 1])
  // The same for a page that does not come back.
  page.close()
  await until('gone', () => r.alive().length === 0)
})
await check('Show just before the time is over is in time, though the page opens its stream after it', async () => {
  const r = await twoFaces({ leaveGraceMs: 400 })
  await hides(r)
  await sleep(250)
  same((await r.post('show', { shown: true })).json().state, 'ready')
  await sleep(250)
  same([stood(await opens(r, TWO)), r.serving().length], [[allReady.two], 1])
})
await check('hidden while they are on their way, all of them come, and are there when they are shown', async () => {
  const r = await threeFaces({ wait: false, leaveGraceMs: 60_000, how: { loadMs: 60 } })
  await until('begun', () => r.serving().length === 1)
  await hides(r)
  await until('all loaded', () => r.serving()[0].up.size === 3)
  same((await r.status()).state, 'off')
  const [state, page] = await shows(r, THREE)
  same([state, stood(page), askedFor(r), r.serving().length], ['ready', [allReady.three], [[1, 1, 2, 3]], 1])
})
await check('whatever needs their place has it at once, hidden or without a page, and none of them comes back for nobody', async () => {
  const ways = {
    'a face is prepared': async (r) => {
      same((await r.upload(PNG)).status, 202)
      await until('prepared', async () => (await r.status()).preparing === null)
      same([(await r.status()).problem, (await r.status()).faces.length], ['', r.ids.length + 1])
    },
    'one is deleted': async (r) => {
      same((await r.post('delete', { id: r.ids[1] })).status, 200)
      same([r.alive().length, existsSync(join(r.facesDir, r.ids[1]))], [0, false])
    },
  }
  for (const [what, way] of Object.entries(ways)) {
    for (const hidden of [true, false]) {
      const label = `${what}, ${hidden ? 'hidden' : 'without a page'}`
      const r = await threeFaces({ leaveGraceMs: 60_000, prepare: (r) => { for (const id of r.ids) moody(r, id, []) } })
      r.page.close()
      if (hidden) await r.post('show', { shown: false })
      else await until('noticed', async () => (await r.speak(r.page.id, 1)).status === 404)
      same(r.alive().length, 1, label)
      await way(r)
      await sleep(40)
      same([r.serving().length, r.alive().length, r.mostOnCard()], [1, 0, 1], label)
      const [, page] = await shows(r, THREE)
      await until('all', () => stood(page).at(-1) === (what === 'one is deleted' ? allReady.three.replace(/ ready$/, '') : allReady.three))
      same([r.serving().length, r.mostOnCard()], [2, 1], label)
      await r.dispose()
    }
  }
})
await check('other avatars chosen meanwhile are not loaded for nobody: those that were there stay, and the others come when they are shown', async () => {
  const r = await threeFaces({ leaveGraceMs: 60_000 })
  const [service] = r.serving()
  await hides(r)
  await r.put(4, 2)
  await until('let go', () => askedFor(r).length === 2)
  await sleep(60)
  same([askedFor(r)[1], service.beside, (await r.status()).state], [[2, 1, 3], r.ids.slice(1, 3), 'off'])
  // Another first one, which is not there: what the answer to Show says is about that one.
  await r.put(5, 1)
  const [state, page] = await shows(r, THREE)
  same(state, 'loading')
  await until('all', () => stood(page).at(-1) === allReady.three)
  same([stood(page)[0], r.serving().length, askedFor(r).at(-1).slice(1)], ['shown loading loading ready', 1, [5, 4, 3]])
  // One alone is another process, which begins when it is shown.
  const one = await ready({ faces: 2, leaveGraceMs: 60_000 })
  await hides(one)
  await one.post('select', { id: one.ids[1] })
  await until('gone', () => one.alive().length === 0)
  await sleep(40)
  same(one.serving().length, 1)
  const [, shown] = await shows(one, '')
  await until('ready', () => shown.state() === 'ready')
  same([one.serving().length, one.serving()[1].face.includes(one.ids[1])], [2, true])
})
await check('fewer avatars chosen meanwhile are there at once, and the others are let go of', async () => {
  const r = await threeFaces({ leaveGraceMs: 60_000 })
  await hides(r)
  await r.count(1)
  await until('let go', () => askedFor(r).length === 2)
  const [state, page] = await shows(r, THREE)
  same([state, page.state(), page.of('state').at(-1).second, askedFor(r), r.serving().length], ['ready', 'ready', null, [[1, 1, 2, 3], [2, 1]], 1])
})
await check('stopping the app ends what is only kept', async () => {
  for (const hidden of [true, false]) {
    const r = await threeFaces({ leaveGraceMs: 60_000 })
    if (hidden) await hides(r)
    else {
      r.page.close()
      await until('noticed', async () => (await r.speak(r.page.id, 1)).status === 404)
    }
    same(r.alive().length, 1)
    await r.dispose()
    same([r.alive().length, r.serving().length], [0, 1])
  }
})
await check('it falls asleep in that time as ever, or fails, and whoever comes back has it loaded anew', async () => {
  const r = await twoFaces({ leaveGraceMs: 60_000, idleMs: 150 })
  await hides(r)
  await until('asleep', () => r.alive().length === 0)
  const [, page] = await shows(r, TWO)
  await until('both', () => stood(page).at(-1) === allReady.two)
  same(r.serving().length, 2)
  const broken = await twoFaces({ leaveGraceMs: 60_000 })
  broken.page.close()
  await until('noticed', async () => (await broken.speak(broken.page.id, 1)).status === 404)
  broken.serving()[0].exit(137)
  await until('its second try', () => broken.serving().length === 2 && broken.alive().length === 1)
  broken.serving()[1].exit(137)
  await until('given up', async () => (await broken.status()).state === 'off')
  await sleep(40)
  same(broken.serving().length, 2)
  const back = await opens(broken, TWO)
  await until('both', () => stood(back).at(-1) === allReady.two)
  same([broken.serving().length, stood(back).some(one => one.includes('failed'))], [3, false])
})
await check('a sentence that was dropped keeps it from falling asleep no longer than one that was said', async () => {
  const r = await ready({ idleMs: 80 })
  r.how.silent = true
  await r.speak(r.page.id, 1)
  await r.post('cancel', { stream: r.page.id })
  await until('asleep', () => r.page.state() === 'asleep')
})
await check('large pictures are not drawn for a hidden face, and come back with it', async () => {
  const r = await clipRig([], { shown: true, leaveGraceMs: 60_000 })
  sharp(r.folder)
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  await r.post('hd', { stream: page.id, hd: true })
  await until('large', () => page.of('hd').at(-1)?.state === 'ready')
  await r.post('show', { shown: false })
  await until('told', () => page.of('hd').at(-1).state === 'off')
  await r.post('show', { shown: true })
  await until('large again', () => page.of('hd').at(-1).state === 'ready')
  same([page.of('hd').map(({ state, why }) => `${state}${why}`), sent(r, 'hd').map(({ on }) => on), r.serving().length], [['loading', 'ready', 'off', 'loading', 'ready'], [true, false, true], 1])
})

console.log('== 21. the setup of the app ==')
/** A gate that says what the check has it say. */
const setupGate = (why = '') => {
  const now = { why }
  const gate = new EngineGate(() => now.why)
  return { gate, says: (next) => { now.why = next; gate.tell() }, works: (next) => { now.why = next; return gate.clear() } }
}
const NOT_THERE = 'The face is not installed yet. The setup does that.'
const AT_WORK = 'The face is being installed. The setup shows how far it is.'
await check('while the setup says that the face is not there, nothing is started in WSL, whatever is asked; then it comes by itself', async () => {
  const setup = setupGate(NOT_THERE)
  const r = await rig({ shown: true, gate: setup.gate, faces: 2, lifeAfterMs: 5 })
  moody(r, r.ids[1], [])
  const page = await r.listen()
  await until('told', () => page.state() === 'failed')
  assert(page.of('state').every(({ state, message, setup: why }) => state === 'failed' && message === NOT_THERE && why === NOT_THERE), JSON.stringify(page))
  await r.post('show', { shown: false })
  await until('hidden', () => page.of('state').at(-1).shown === false)
  same(page.of('state').at(-1).setup, NOT_THERE, 'the page has to know it also while the face is hidden')
  await r.post('show', { shown: true })
  await r.post('select', { id: r.ids[1] })
  const refused = await r.upload(PNG)
  same([refused.status, refused.json().error], [409, NOT_THERE])
  const { state, message, setup: why, faces, preparing } = await r.status()
  same([state, message, why, faces.length, preparing], ['failed', NOT_THERE, NOT_THERE, 2, null])
  await sleep(60)
  same(r.all.length, 0)
  setup.says('')
  await until('ready', () => page.state() === 'ready')
  same([page.of('state').at(-1).setup, (await r.status()).setup, r.serving().length], ['', '', 1])
})
await check('without an avatar the page hears of it as well', async () => {
  const setup = setupGate(NOT_THERE)
  const r = await rig({ shown: true, gate: setup.gate, faces: 0 })
  const page = await r.listen()
  await until('told', () => page.state() !== undefined)
  same([page.of('state').at(-1).face, page.of('state').at(-1).setup], [null, NOT_THERE])
  setup.says('')
  await until('open', () => page.of('state').at(-1).setup === '')
})
await check('before the setup works on it, the service has ended, also when it is only kept warm; and it comes back when that is over', async () => {
  for (const isWarm of [false, true]) {
    const setup = setupGate()
    const r = await rig({ shown: true, gate: setup.gate, leaveGraceMs: 60_000 })
    const page = await r.listen()
    await until('ready', () => page.state() === 'ready')
    if (isWarm) {
      page.close()
      await until('left', () => page.closed)
      await sleep(30)
    }
    same(r.alive().length, 1)
    await setup.works(AT_WORK)
    same([r.alive().length, r.serving().length], [0, 1], `warm: ${isWarm}`)
    const next = isWarm ? await r.listen() : page
    await until('told', () => next.of('state').at(-1)?.message === AT_WORK)
    await r.post('show', { shown: true })
    await sleep(40)
    same(r.alive().length, 0)
    setup.says('')
    await until('ready again', () => next.state() === 'ready')
    same([r.serving().length, r.most()], [2, 1])
  }
})
await check('a service that does not listen is killed first, and only then the setup goes on', async () => {
  const setup = setupGate()
  const r = await rig({ shown: true, gate: setup.gate })
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  r.how.deaf = true
  await setup.works(AT_WORK)
  same([r.alive().length, r.all.filter(({ kind }) => kind === 'killer').length], [0, 1])
})
await check('an avatar that is being made is given up, with a sentence', async () => {
  const setup = setupGate()
  const r = await rig({ gate: setup.gate })
  r.how.prepare = 'slow'
  same((await r.upload(PNG)).status, 202)
  await until('at it', () => r.alive().length === 1)
  await setup.works(AT_WORK)
  const { preparing, problem, faces } = await r.status()
  same([r.alive().length, preparing, faces.length], [0, null, 1])
  assert(problem.includes('not finished') && problem.endsWith('.'), problem)
  setup.says('')
  r.how.prepare = 'good'
  await r.upload(PNG)
  await until('made', async () => (await r.status()).faces.length === 2)
  same((await r.status()).problem, '')
})
await check('an avatar whose file is still on its way when the setup begins is not begun with, and that is said', async () => {
  const setup = setupGate()
  const r = await rig({ gate: setup.gate })
  const answer = new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: r.port, method: 'POST', path: '/voice-face/faces?generated=yes', headers: { 'content-length': PNG.length }, agent: false }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.write(PNG.subarray(0, 20))
    setTimeout(async () => {
      await setup.works(AT_WORK)
      req.end(PNG.subarray(20))
    }, 40)
  })
  await answer
  await until('given up', async () => (await r.status()).preparing === null)
  const { problem, faces } = await r.status()
  same([problem, faces.length, r.all.length], [AT_WORK, 1, 0])
})
await check('an engine in a Linux of the user\'s has nothing to do with the setup', async () => {
  const setup = setupGate(NOT_THERE)
  const r = await rig({ shown: true, gate: setup.gate, distro: 'Debian' })
  const page = await r.listen()
  await until('ready', () => page.state() === 'ready')
  await setup.works(AT_WORK)
  same([page.state(), page.of('state').at(-1).setup, r.alive().length], ['ready', '', 1])
})

console.log('== 22. the HD version of a clip ==')
/** A face with a clip and two moods, shown and ready, beside a second with a picture. */
const clipped = async (options) => {
  const r = await ready({ faces: 2, ...options })
  moody(r, r.ids[0], ['smile', 'amused'])
  const made = () => r.all.filter(one => one.kind === 'prepare')
  const one = async () => (await r.status()).faces.find(({ id }) => id === r.ids[0])
  return Object.assign(r, { made, one, over: () => until('its end', async () => ((await r.status()).sharp?.percent ?? null) === null) })
}
await check('the status says what it would take, for each clip that has none, and nothing for a picture', async () => {
  const r = await clipped()
  const cost = await r.one()
  // 'neutral clip.npz', 'smile clip.npz' and 'amused clip.npz' with 1.15 for each byte, and a quarter of a second for each picture.
  same([cost.hd, cost.sharpen, (await r.status()).faces[1].sharpen], [false, { bytes: Math.round(1.15 * (16 + 14 + 15)), seconds: Math.round(3 * 130 * .25), isBegun: false }, undefined])
  sharp(join(r.facesDir, r.ids[0]))
  same((await r.one()).sharpen, { bytes: Math.round(1.15 * 29), seconds: 65, isBegun: true })
})
await check('it is made of each clip in turn while no face is drawn, and the face comes back and has it, without a restart', async () => {
  const r = await clipped()
  const { status, json } = await r.post('sharp', { id: r.ids[0] })
  same([status, json().sharp], [202, { id: r.ids[0], percent: 0, problem: '' }])
  await until('told', () => r.page.state() === 'off')
  assert(r.page.of('state').at(-1).message.endsWith('the talk goes on.'), 'why there is no face')
  await until('on its way', async () => ((await r.status()).sharp?.percent ?? 0) >= 40)
  await r.over()
  same([r.made().map(one => one.of), r.mostOnCard()], [[r.ids[0], 'smile', 'amused'], 1])
  const { hd, sharpen } = await r.one()
  same([hd, sharpen, (await r.status()).sharp], [true, undefined, null])
  await until('back', () => r.page.state() === 'ready')
  same([r.page.of('state').at(-1).face.hd, r.page.closed, r.serving().length], [true, undefined, 2])
  await r.post('hd', { stream: r.page.id, hd: true })
  await until('large', () => r.page.of('hd').at(-1)?.state === 'ready')
  same((await r.send('GET', `/voice-face/file?id=${r.ids[0]}&name=idle&mood=smile&hd=1`)).status, 200)
})
await check('stopped, what is finished stays, and the next press makes the rest', async () => {
  const r = await clipped()
  sharp(join(r.facesDir, r.ids[0]))
  r.how.prepare = 'slow'
  await r.post('sharp', { id: r.ids[0] })
  await until('at it', () => r.made().length === 1 && !r.made()[0].exited)
  await sleep(10)
  const stopped = await r.post('sharp', { stop: true })
  same([stopped.status, stopped.json().sharp, r.made()[0].exited, (await r.one()).sharpen.isBegun], [200, null, true, true])
  await until('back', () => r.page.state() === 'ready')
  r.how.prepare = 'good'
  await r.post('sharp', { id: r.ids[0] })
  await r.over()
  same([r.made().map(one => one.of), (await r.one()).hd], [['smile', 'smile', 'amused'], true])
  same((await r.post('sharp', { stop: true })).status, 200, 'nothing to stop')
})
await check('one that fails says why, and that goes with the next try', async () => {
  const r = await clipped()
  r.how.prepare = 'refuse'
  await r.post('sharp', { id: r.ids[0] })
  await r.over()
  same([(await r.status()).sharp, (await r.one()).hd], [{ id: r.ids[0], percent: null, problem: 'There is not enough memory.' }, false])
  await until('back', () => r.page.state() === 'ready')
  r.how.prepare = 'good'
  await r.post('sharp', { id: r.ids[0] })
  await r.over()
  same([(await r.status()).sharp, (await r.one()).hd], [null, true])
})
await check('what cannot be made, and what else would need the card meanwhile, is refused with a sentence', async () => {
  const r = await clipped()
  const refused = async (answer, status = 409) => {
    const { status: code, json } = await answer
    assert(code === status && (status === 404 || /^[A-Z].*\.$/.test(json().error)), `${code} ${JSON.stringify(json())}`)
  }
  await refused(r.post('sharp', { id: r.ids[1] }))
  await refused(r.post('sharp/delete', { id: r.ids[1] }))
  await refused(r.post('sharp', { id: 'nobody' }), 404)
  r.how.prepare = 'slow'
  await r.post('sharp', { id: r.ids[0] })
  await refused(r.post('sharp', { id: r.ids[0] }))
  await refused(r.post('moods/delete', { id: r.ids[0], mood: 'smile' }))
  await refused(r.post('sharp/delete', { id: r.ids[0] }))
  await refused(r.upload(PNG))
  await r.post('sharp', { stop: true })
  await r.upload(PNG)
  await refused(r.post('sharp', { id: r.ids[0] }))
  // It was slow, and is not waited for.
})
await check('a face that is deleted meanwhile takes that with it, and another one can be drawn', async () => {
  const r = await clipped()
  r.how.prepare = 'slow'
  await r.post('sharp', { id: r.ids[0] })
  await until('at it', () => r.made().length === 1)
  await r.post('delete', { id: r.ids[0] })
  await until('gone', () => !existsSync(join(r.facesDir, r.ids[0])))
  const { sharp: work, faces } = await r.status()
  same([r.made()[0].exited, work?.percent ?? null, faces.map(({ id }) => id)], [true, null, [r.ids[1]]])
  await r.post('select', { id: r.ids[1] })
  await until('the other', () => r.page.state() === 'ready')
})
await check('deleted again, the small one stays and is drawn on', async () => {
  const r = await clipped()
  await r.post('sharp', { id: r.ids[0] })
  await r.over()
  await until('back', () => r.page.state() === 'ready')
  const service = r.serving().at(-1)
  same((await r.post('sharp/delete', { id: r.ids[0] })).json().faces[0].hd, false)
  same([existsSync(join(r.facesDir, r.ids[0], 'hd')), existsSync(join(r.facesDir, r.ids[0], 'moods', 'smile', 'hd')), existsSync(join(r.facesDir, r.ids[0], 'moods', 'smile', 'idle.webm'))], [false, false, true])
  await until('told', () => r.page.of('state').at(-1).face.hd === false)
  same([r.page.state(), service.exited], ['ready', false])
})
await check('when the setup begins it is given up with a sentence, and before that is over none begins', async () => {
  const setup = setupGate()
  const r = await clipped({ gate: setup.gate })
  r.how.prepare = 'slow'
  await r.post('sharp', { id: r.ids[0] })
  await until('at it', () => r.made().length === 1)
  await setup.works(AT_WORK)
  const { percent, problem } = (await r.status()).sharp
  same([percent, problem.endsWith('.'), r.alive().length], [null, true, 0])
  same((await r.post('sharp', { id: r.ids[0] })).status, 409)
})

console.log('== 23. an avatar that comes with the app ==')
/** What the setup gives the avatars to, and a sample with its films. */
const withSamples = () => {
  const samples = {
    join: (home) => { samples.home = home; return () => { samples.home = undefined } },
    // Its HD comes ready-made only in the checks that say how that stands.
    hd: undefined, hdOf: (id, face) => id === 'ada' && face.isOriginal ? face.hd ? samples.hd && { state: 'there' } : samples.hd : undefined,
    pressed: [], refusal: '', bring: async (id) => { samples.pressed.push(id); return samples.refusal },
  }
  const film = join(tmpdir(), `verify-voice-face-film-${process.pid}`)
  writeFileSync(film, 'films')
  const sample = { id: 'ada', name: 'Ada', voice: 'af_heart', effect: 'embers', colour: '#aa33bb', line: 'Somebody.', persona: 'Made up.', story: '# Who' }
  samples.take = (signal = new AbortController().signal) => samples.home.take(sample, film, { signal, onPercent: (percent) => { samples.percent = percent } })
  samples.sharpen = (signal = new AbortController().signal) => samples.home.sharpen(sample, film, {
    signal, onPercent: (percent) => { samples.percent = percent }, onWait: (why) => { samples.waits = why },
  })
  cleanups.push(() => { rmSync(film, { force: true }) })
  return samples
}
await check('during a talk it is taken in beside it: the same service draws on, the choice stays, and the new one can be chosen', async () => {
  const samples = withSamples()
  const r = await ready({ samples })
  await samples.take()
  const { faces, selected } = await r.status()
  const ada = faces.find(({ name }) => name === 'Ada')
  same([faces.length, selected, ada.persona, ada.effect, ada.voice, samples.percent], [2, r.ids[0], 'Made up.', 'embers', 'af_heart', 40])
  same([r.page.state(), r.serving().length, r.page.of('state').some(({ state }) => state === 'off')], ['ready', 1, false])
  await r.post('select', { id: ada.id })
  await until('chosen', () => r.page.state() === 'ready' && r.page.of('state').at(-1).face.id === ada.id)
})
await check('the first avatar there is is chosen, shown, and drawn for the page that waits, without a press', async () => {
  const samples = withSamples()
  const r = await rig({ faces: 0, samples })
  const page = await r.listen()
  await samples.take()
  await until('drawn', () => page.state() === 'ready')
  same([(await r.status()).shown, page.of('state').at(-1).face.name, samples.home.there().has('ada')], [true, 'Ada', true])
})
await check('it waits for a face that is being prepared, and is given up when the setup, the app or the user ends it', async () => {
  const [setup, samples] = [setupGate(), withSamples()]
  const r = await rig({ gate: setup.gate, samples })
  r.how.prepare = 'slow'
  await r.upload(PNG)
  const brought = () => r.all.filter(({ kind }) => kind === 'bring')
  const waiting = samples.take()
  await sleep(60)
  same(brought().length, 0)
  r.all.find(({ kind }) => kind === 'prepare').exit(1)
  await waiting
  same(brought().length, 1)

  r.how.bring = 'slow'
  const folders = () => readdirSync(r.facesDir).filter(name => /^[0-9a-f]{12}$/.test(name)).length
  const before = folders()
  const user = new AbortController()
  const ends = { user: () => user.abort(new Error('Stopped.')), setup: () => setup.works(AT_WORK), app: () => r.dispose() }
  for (const [who, end] of Object.entries(ends)) {
    const count = brought().length
    const over = samples.take(user.signal.aborted ? undefined : user.signal).then(() => 'made', error => error)
    await until('at it', () => brought().length === count + 1)
    same(folders(), before + 1)
    await end()
    assert(await over instanceof Error, who)
    same([brought().at(-1).exited, folders()], [true, before], who)
    setup.says('')
  }
})
/** An avatar of a sample that is shown and ready, without its HD. */
const taken = async (options = {}) => {
  const samples = withSamples()
  const r = await rig({ faces: 0, samples, ...options })
  const page = await r.listen()
  await samples.take()
  await until('drawn', () => page.state() === 'ready')
  const ada = async () => (await r.status()).faces.find(({ name }) => name === 'Ada')
  return { r, page, samples, ada, id: (await ada()).id, folder: join(r.facesDir, (await ada()).id) }
}
await check('its HD is unpacked while it goes on talking, without the graphics card, and is asked for large as soon as it is there', async () => {
  const { r, page, samples, ada, id } = await taken()
  await r.post('hd', { stream: page.id, hd: true })
  await until('small', () => page.of('hd').at(-1)?.why === 'none')
  r.how.hd = 'slow'
  const over = samples.sharpen()
  await until('at it', () => r.alive().some(({ isHd }) => isHd))
  same([page.state(), r.serving().length, r.mostOnCard()], ['ready', 1, 1])
  await r.speak(page.id, 1)
  await until('said', () => page.of('done').some(({ job }) => job === 1))
  // A mood cannot go while it is written.
  mkdirSync(join(r.facesDir, id, 'moods', 'smile'), { recursive: true })
  for (const file of ['idle.webm', 'clip.npz']) writeFileSync(join(r.facesDir, id, 'moods', 'smile', file), file)
  same((await r.post('moods/delete', { id, mood: 'smile' })).status, 409)
  rmSync(join(r.facesDir, id, 'moods'), { recursive: true })
  const unpacking = r.alive().find(({ isHd }) => isHd)
  sharp(unpacking.out)
  unpacking.stdout.write('{"type":"done"}\n')
  unpacking.exit(0)
  await over
  await until('large', () => page.of('hd').at(-1).state === 'ready')
  same([(await ada()).hd, page.of('state').at(-1).face.hd, r.serving().length, readdirSync(join(r.facesDir, id)).includes('hd.zip')], [true, true, 1, false])
})
await check('its HD does not begin while somebody talks: it says that it waits for a pause', async () => {
  const { r, page, samples } = await taken()
  await r.speak(page.id, 1)
  await until('said', () => page.of('done').some(({ job }) => job === 1))
  const end = new AbortController()
  const over = samples.sharpen(end.signal).then(() => 'made', () => 'ended')
  await until('waiting', () => samples.waits?.includes('pause'))
  same(r.alive().some(({ isHd }) => isHd), false)
  end.abort()
  same(await over, 'ended')
})
await check('the status says how the HD stands that comes ready-made, and neither offers to make it nor to delete it; one made for an avatar of the user\'s stays theirs', async () => {
  const { r, samples, ada, id, folder } = await taken()
  same([(await ada()).ready, (await ada()).sharpen?.isBegun], [undefined, false], 'one that has none')
  samples.hd = { state: 'failed', error: 'The drive is full.' }
  same([(await ada()).ready, (await ada()).sharpen], [samples.hd, undefined])
  // The press goes to the setup, and nothing is made on the graphics card.
  same([(await r.post('sharp', { id })).status, samples.pressed], [202, ['ada']])
  samples.refusal = 'The drive C: has 1 GB free, and 2 GB are needed.'
  const refused = await r.post('sharp', { id })
  same([refused.status, refused.json().error, r.all.some(({ kind }) => kind === 'prepare')], [409, samples.refusal, false])
  sharp(folder)
  same([(await ada()).ready, (await r.post('sharp/delete', { id })).status, (await ada()).hd], [{ state: 'there' }, 409, true])
  // With another clip it is the user's own, and so is its HD.
  writeFileSync(join(folder, 'baked', 'clip.npz'), 'another clip')
  utimesSync(join(folder, 'baked', 'clip.npz'), new Date(), new Date(Date.now() + 60_000))
  sharp(folder)
  same([(await ada()).ready, (await r.post('sharp/delete', { id })).status, (await ada()).hd], [undefined, 200, false])
})
await check('deleted while its HD is unpacked it goes at once, and the setup, the app and the user end that too', async () => {
  const setup = setupGate()
  const { r, samples, id } = await taken({ gate: setup.gate })
  r.how.hd = 'slow'
  const atIt = () => until('at it', () => r.alive().some(({ isHd }) => isHd))
  const user = new AbortController()
  const byUser = samples.sharpen(user.signal).then(() => 'made', error => error)
  await atIt()
  user.abort(new Error('Stopped.'))
  assert(await byUser instanceof Error && existsSync(join(r.facesDir, id, 'face.json')), 'the user')
  const bySetup = samples.sharpen().then(() => 'made', error => error)
  await atIt()
  await setup.works(AT_WORK)
  assert(await bySetup instanceof Error, 'the setup')
  setup.says('')
  const gone = samples.sharpen().then(() => 'made', error => error)
  await atIt()
  same((await r.post('delete', { id })).status, 200)
  assert(await gone instanceof Error, 'deleted')
  same([existsSync(join(r.facesDir, id)), r.alive().some(({ isHd }) => isHd)], [false, false])
  await samples.take()
  const last = samples.sharpen().then(() => 'made', error => error)
  await atIt()
  await r.dispose()
  assert(await last instanceof Error, 'the app')
})
await check('without enough free memory it waits, says so, and holds up nothing', async () => {
  const { r, samples, ada } = await taken()
  const kept = os.freemem
  os.freemem = () => -2e15
  syncBuiltinESMExports()
  const user = new AbortController()
  const over = samples.sharpen(user.signal).then(() => 'made', error => error)
  try {
    await until('waiting', () => samples.waits !== undefined)
    same([samples.waits, r.alive().some(({ isHd }) => isHd), (await ada()).hd], ['HD waits until there is enough free memory, and goes on by itself.', false, false])
  } finally {
    os.freemem = kept
    syncBuiltinESMExports()
  }
  user.abort(new Error('Stopped.'))
  assert(await over instanceof Error, 'its end')
})

for (const cleanup of cleanups) await cleanup()
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
