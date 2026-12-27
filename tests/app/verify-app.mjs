// The app as a whole, in this process, with a home folder of its own: whether every address the page uses is there, whether each of
// them refuses strangers, and what the app's own routes do.
//   node tests/app/verify-app.mjs
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { answers, assert, check, finish, same, temp, thrownBy } from './fixtures/checks.mjs'
import { askForSocket, send, STRANGERS } from './fixtures/requests.mjs'
import { keyAt, useHome } from './fixtures/home.mjs'

registerHooks({
  resolve: (name, context, next) => name.endsWith('/talk/voice-agent.ts') && context.parentURL?.endsWith('/server/app/app.ts')
    ? next('./fixtures/seen-talk.mjs', { ...context, parentURL: import.meta.url })
    : next(name, context),
})
await useHome(join(temp, 'home'))
const { given } = await import('./fixtures/seen-talk.mjs')
const { PageKey, SECRET, SECRET_HEADER } = await import('../../server/app/page-key.ts')
const { LocalWebServer } = await import('../../server/app/web-server.ts')
const { startApp } = await import('../../server/app/app.ts')
const { runningAt, runningApp } = await import('../../server/app/running.ts')

/** Every address the parts register, as they do it. */
const [routes, sockets] = [[], []]
/**
 * While others knock, nobody is at home: should the server let one in, that is written down here, and the route itself does not run. Some of them
 * open windows, fetch files or start programs.
 */
let reached
for (const [method, list] of [['register', routes], ['registerUpgrade', sockets]]) {
  const real = LocalWebServer.prototype[method]
  LocalWebServer.prototype[method] = function register(route) {
    list.push(route)
    return real.call(this, {
      ...route,
      handler: (req, answer, ...more) => {
        if (reached === undefined) return route.handler(req, answer, ...more)
        reached.push(`${req.method} ${req.url}`)
        return answer.end()
      },
    })
  }
}
const knock = async (body) => {
  reached = []
  try {
    await body()
    same(reached, [], 'let in')
  } finally {
    reached = undefined
  }
}
const [said, logs] = [[], []]
const options = { port: 4900, say: (message) => { said.push(message) }, logger: { info: () => {}, warn: (message) => { logs.push(message) } } }
const app = await startApp(options)
const port = Number(new URL(app.url).port)
const json = async (path, body) => {
  const { status, text } = await send(port, path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  return { status, body: JSON.parse(text) }
}

console.log('== 1. the page and what it asks for ==')
await check('the address gives the page, with its script, its style and its icon', async () => {
  const { status, text } = await send(port, '/')
  assert(status === 200 && text.includes('<title>Midnight Avatars</title>'), text.slice(0, 300))
  const assets = [...text.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1])
  same(await Promise.all(assets.map(async path => (await send(port, path)).status)), [200, 200, 200], assets.join())
  assert(assets.every(path => path.startsWith('/')), assets.join())
})
await check('every part has started', () => {
  same(logs.filter(line => line.includes('could not be started')), [])
  for (const start of ['/voice/', '/voice-face/', '/voice-agent/', '/terminal/', '/audio/', '/app/', '/setup/']) assert(routes.some(({ path }) => path.startsWith(start)), start)
})

await check('what the setup has fetched is written down from the first start on, when that is still nothing', () => {
  same(JSON.parse(readFileSync(join(process.env.USERPROFILE, '.midnight-avatars', 'fetched.json'), 'utf8')).files, [])
})

/** The addresses in the sources of the page: whole ones, and those its three hosts put together from a word. */
const wanted = new Set()
const pageDir = join(import.meta.dirname, '..', '..', 'page')
const isRoute = path => routes.some(route => route.kind === 'exact' ? route.path === path : path === route.path || path.startsWith(route.path.replace(/\/?$/, '/')))
for (const file of readdirSync(pageDir).filter(name => /\.tsx?$/.test(name))) {
  const code = readFileSync(join(pageDir, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
  for (const [, path] of code.matchAll(/['"`](\/(?:voice|voice-face|voice-agent|terminal|audio|app)\/[a-z/-]*)/g)) wanted.add(path)
  const base = { 'voice-live-host.ts': '/voice-agent/', 'voice-face-host.ts': '/voice-face/', 'setup-host.ts': '/setup/' }[file]
  if (base === undefined) continue
  for (const [, word] of code.matchAll(/\b(?:ask|askOnce|post|tellOfTurn|change|statusOf|press)\((?:fetchFn, )?['`]([a-z][a-z/-]*)/g)) wanted.add(base + word)
  wanted.delete(base)
}
await check('every address the page uses is there', () => {
  const all = [...wanted].sort()
  console.log(`        ${all.length}: ${all.join(' ')}`)
  for (const path of ['/voice-agent/start', '/voice-agent/interrupt', '/voice-face/status', '/voice/tts', '/terminal/stream', '/app/settings', '/setup/state', '/setup/claude/window']) assert(wanted.has(path), `${path} was not found in the page`)
  same(all.filter(path => !isRoute(path)), [], 'addresses without a route')
  same(sockets.map(({ path }) => path), ['/terminal/stream'])
})

console.log('== 2. strangers ==')
for (const [who, headers] of Object.entries(STRANGERS)) {
  await check(`${who}: 403 on each of the ${routes.length} routes, on the page and on the WebSocket`, () => knock(async () => {
    const wrong = []
    for (const path of ['/', ...routes.map(route => route.path)]) {
      for (const method of ['GET', 'POST']) {
        const { status } = await send(port, path, { method, headers })
        if (status !== 403) wrong.push(`${method} ${path}: ${status}`)
      }
    }
    same(wrong, [])
    same(await askForSocket(port, '/terminal/stream', headers), 403)
  }))
}
await check('no other address of this PC reaches it', async () => {
  const others = Object.values(networkInterfaces()).flat().filter(one => !one.internal && one.family === 'IPv4').map(({ address }) => address)
  same((await Promise.all(others.map(address => answers(address, port)))).filter(Boolean), [], others.join())
  console.log(`        refused at ${others.length} addresses`)
})

await check(`without the key: 401 on each of the ${routes.length} routes and what lies below them, on the page, its files and the WebSocket, whatever is asked`, () => knock(async () => {
  const { text } = await send(port, '/')
  const files = [...text.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1])
  const paths = ['/', ...files, '/nothing', ...routes.flatMap(({ kind, path }) => kind === 'exact' ? [path, `${path}?x=1`] : [path, `${path}/x`])]
  const wrong = []
  for (const key of [null, new PageKey().text]) {
    for (const path of paths) {
      for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
        const { status, headers } = await send(port, path, { method, key })
        if (status !== 401 || headers['set-cookie'] !== undefined) wrong.push(`${method} ${path}: ${status}`)
      }
    }
    for (const { path } of sockets) if (await askForSocket(port, path, {}, key) !== 401) wrong.push(`WebSocket ${path}`)
  }
  same(wrong, [])
  console.log(`        ${paths.length} addresses, six ways each, without a key and with another one`)
}))

await check(`with the cookie alone, or with a wrong secret: 401 on each of the ${routes.length} routes and the WebSocket, but for what a browser loads by itself, and that only to read`, async () => {
  const { text } = await send(port, '/')
  const files = ['/', ...[...text.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1])]
  const names = ['picture', 'idle', 'lids', 'life', 'depth', 'diary', 'story', 'user', 'chuckle-1.wav']
  const paths = [
    ...files, '/nothing', ...routes.flatMap(({ kind, path }) => kind === 'exact' ? [path, `${path}?name=x`] : [path, `${path}/x`]),
    ...names.map(name => `/voice-face/file?id=x&name=${name}`), ...['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'silero_vad.onnx'].map(name => `/voice/vad/${name}`),
  ]
  reached = []
  try {
    for (const secret of [null, new PageKey().secret(port)]) {
      const letIn = []
      for (const path of paths) {
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
          if ((await send(port, path, { method, secret })).status !== 401) letIn.push(`${method} ${path}`)
        }
      }
      for (const { path } of sockets) same(await askForSocket(port, `${path}?session=x`, {}, undefined, secret), 401, `WebSocket ${path}`)
      const given = [
        ...files, '/setup/picture', '/setup/picture?name=x', '/voice-face/file?id=x&name=picture', '/voice/vad/ort.wasm.min.mjs', '/voice/vad/ort-wasm-simd-threaded.mjs', '/voice/vad/ort-wasm-simd-threaded.wasm', '/voice/vad/silero_vad.onnx',
      ]
      same(letIn, given.flatMap(path => [`GET ${path}`, `HEAD ${path}`]))
    }
    reached = []
    for (const { path } of routes) await send(port, path)
    for (const { path } of sockets) await askForSocket(port, path).catch(() => undefined)
    same(reached.map(one => one.split('?')[0]), [...routes, ...sockets].map(({ path }) => `GET ${path}`), 'with both')
  } finally {
    reached = undefined
  }
  console.log(`        ${paths.length} addresses, six ways each, without a secret and with another one`)
})
await check('the output of a terminal can be followed with the secret in the address, as a stream and over a WebSocket', async () => {
  const secret = new PageKey(keyAt(port)).secret(port)
  const stream = async at => (await send(port, `/terminal/stream?session=x${at}`, { secret: null, headers: { accept: 'text/event-stream' } })).status
  same([await stream(''), await stream(`&secret=${secret}`), await askForSocket(port, '/terminal/stream?session=x')], [401, 404, 101])
})
await check('every request of the page is made in one place, which knows the secret by the names that the server has for it', () => {
  const here = readFileSync(join(pageDir, 'app-requests.ts'), 'utf8')
  assert(here.includes(`const HEADER = '${SECRET_HEADER}'`) && here.includes(`const SECRET = '${SECRET}'`), 'other names')
  const others = readdirSync(pageDir, { recursive: true, encoding: 'utf8' }).filter(name => /\.tsx?$/.test(name) && name !== 'app-requests.ts').flatMap((name) => {
    const code = readFileSync(join(pageDir, name), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
    // `fetch(from: number` is the name of something else, and `shut-out.ts` asks before the page has a secret.
    return [...code.matchAll(/(?<![\w.])fetch\((?!from: )|window\.fetch|new (?:EventSource|WebSocket|XMLHttpRequest)\b|sendBeacon/g)].map(([call]) => `${name}: ${call}`)
  })
  same(others, ['shut-out.ts: fetch('])
})

console.log('== 3. the settings ==')
const work = join(temp, 'work')
mkdirSync(work)
await check('without a folder voice says so, and the page is told what is wrong', async () => {
  const { body } = await json('/app/settings')
  const chosen = { workFolder: '', listening: 'whisper', workerMode: 'auto', approveByVoice: true, useOwnKey: false, trustedFolder: '' }
  same(body, { ...chosen, workFolderProblem: 'No folder has been chosen yet.' })
  const { status, body: { error } } = await json('/voice-agent/start', {})
  assert(status === 503 && /folder/i.test(error), `${status} ${error}`)
})
await check('a folder that is not there is refused with a sentence, and nothing is kept of it', async () => {
  const { status, body } = await json('/app/settings', { workFolder: join(work, 'none') })
  assert(status === 400 && body.error.startsWith('There is no folder'), JSON.stringify(body))
  same((await json('/app/settings')).body.workFolder, '')
})
await check('a folder counts at once: from then on something else is in the way of voice', async () => {
  const { status, body } = await json('/app/settings', { workFolder: `"${work}"` })
  same([status, body], [200, { workFolder: work, listening: 'whisper', workerMode: 'auto', approveByVoice: true, useOwnKey: false, trustedFolder: '' }])
  const { error } = (await json('/voice-agent/start', {})).body
  assert(typeof error === 'string' && !/needs a folder/i.test(error), error)
  console.log(`        now: ${error}`)
})
await check('that the user trusts the folder reaches the talk, and is gone with another folder', async () => {
  const other = join(temp, 'another')
  mkdirSync(other)
  const trust = async (change) => {
    const { body } = await json('/app/settings', change)
    return [given.config.workerCwd, given.config.trustedCwd, body.trustedFolder]
  }
  same([given.config.workerCwd, given.config.trustedCwd], [work, ''])
  same(await trust({ trustedFolder: work }), [work, work, work])
  same(await trust({ listening: 'whisper' }), [work, work, work], 'another choice')
  same(await trust({ workFolder: other }), [other, '', ''], 'another folder')
  same(await trust({ workFolder: work }), [work, '', ''], 'the first one again')
  same(await trust({ workFolder: work, trustedFolder: work }), [work, work, work], 'both at once')
  same(await trust({ trustedFolder: '' }), [work, '', ''], 'taken back')
})
await check('after a no in the terminal, for which the talk takes it back, it is gone from the settings file as well', async () => {
  const kept = () => JSON.parse(readFileSync(join(process.env.USERPROFILE, '.midnight-avatars', 'settings.json'), 'utf8')).trustedFolder
  await json('/app/settings', { trustedFolder: work })
  same(kept(), work)
  given.takeBackTrust()
  same([kept(), (await json('/app/settings')).body.trustedFolder], ['', ''])
})
await check('a path to a device is refused with a sentence, and so is a folder in another Linux than that of Claude Code', async () => {
  for (const workFolder of ['\\\\.\\C:\\', '\\\\?\\C:\\', '//./C:/', 'C:\\a\0b']) {
    const { status, body } = await json('/app/settings', { workFolder })
    assert(status === 400 && /^(Give the whole path|Windows cannot open)/.test(body.error), `${workFolder}: ${status} ${JSON.stringify(body)}`)
  }
  const { claudeOn, distro } = given.config
  Object.assign(given.config, { claudeOn: 'wsl', distro: 'Mine' })
  const { status, body: { error } } = await json('/app/settings', { workFolder: '\\\\wsl.localhost\\Other\\home\\me' })
  Object.assign(given.config, { claudeOn, distro })
  same([status, error, (await json('/app/settings')).body.workFolder], [400, 'This folder is in the Linux called Other, but Claude Code runs in the one called Mine.', work])
})
await check('a spoken yes counts at first, turning that off reaches the talk at once, and what is neither yes nor no changes nothing', async () => {
  const allow = async (change) => {
    const { status, body } = await json('/app/settings', change)
    return [status, body.approveByVoice, given.config.approveByVoice]
  }
  same(given.config.approveByVoice, true)
  same(await allow({ approveByVoice: false }), [200, false, false])
  same(await allow({ listening: 'whisper' }), [200, false, false], 'another choice')
  for (const approveByVoice of ['false', 'true', 0, 1, null, {}]) {
    const { status, body } = await json('/app/settings', { approveByVoice })
    same([status, body, given.config.approveByVoice], [400, { error: 'Allow by voice has to be on or off.' }, false], JSON.stringify(approveByVoice))
    same((await json('/app/settings')).body.approveByVoice, false, JSON.stringify(approveByVoice))
  }
  same(await allow({ approveByVoice: true }), [200, true, true])
})
await check('a key of the user\'s own is left out at first, choosing it reaches the settings of the talk at once, and nothing but yes or no is taken for it', async () => {
  const use = async (change) => {
    const { status, body } = await json('/app/settings', change)
    return [status, body.useOwnKey, given.config.useOwnKey]
  }
  same(given.config.useOwnKey, false)
  for (const useOwnKey of ['made-up-key', 'true', 1, null, {}]) {
    const { status, body } = await json('/app/settings', { useOwnKey })
    same([status, body, given.config.useOwnKey], [400, { error: 'Use my own key has to be on or off.' }, false], JSON.stringify(useOwnKey))
  }
  same(await use({ useOwnKey: true }), [200, true, true])
  same(await use({ listening: 'whisper' }), [200, true, true], 'another choice')
  same(await use({ useOwnKey: false }), [200, false, false])
})
await check('what is no JSON object, too large, or sent in another way is refused', async () => {
  same([(await json('/app/settings', [1])).status, (await json('/app/settings', { workFolder: 'x'.repeat(70_000) })).status], [400, 400])
  same((await send(port, '/app/settings', { method: 'DELETE' })).status, 405)
})

console.log('== 4. starting twice, and a port that is taken ==')
await check('while it runs a second start finds it, also when another port is wanted, and starts nothing', async () => {
  const before = routes.length
  for (const wantedPort of [port, port + 30]) same(await startApp({ ...options, port: wantedPort }).then(({ url, isNew }) => [url, isNew]), [app.url, false])
  same(routes.length, before)
})
await check('its address for the browser lets one in, and is another one each time; the address it says does not, and nothing has the key in it', async () => {
  const [one, two] = [app.openAddress(), (await startApp(options)).openAddress()]
  const { key } = JSON.parse(readFileSync(join(process.env.USERPROFILE, '.midnight-avatars', 'running.json'), 'utf8'))
  assert(one !== two && ![one, two, app.url, ...logs, ...said].some(text => text.includes(key)), `${one} ${two}`)
  const statuses = []
  for (const address of [app.url, one, two, one]) statuses.push((await send(port, address.slice(app.url.length - 1), { key: null })).status)
  same(statuses, [401, 303, 303, 401])
  const secret = new PageKey(key).secret(port)
  assert(![one, two, app.url, ...logs, ...said].some(text => text.includes(secret)), 'the secret was said')
})
await check('a program that answers as the app does, or passes the question on to the app, is not taken for it', async () => {
  const file = join(process.env.USERPROFILE, '.midnight-avatars', 'running.json')
  const note = readFileSync(file, 'utf8')
  const real = (await runningApp())?.port
  const asked = []
  const answers = [
    async (path) => await (await fetch(`http://127.0.0.1:${port}${path}`)).text(),
    () => JSON.stringify({ app: 'midnight-avatars', proof: 'x' }),
    () => JSON.stringify({ app: 'midnight-avatars', user: 'x', ready: true }),
    () => 'null',
  ]
  const found = []
  for (const answer of answers) {
    const other = createServer(async (req, res) => {
      asked.push(req.url + JSON.stringify(req.headers))
      res.end(await answer(req.url))
    })
    await new Promise((resolve) => { other.listen(0, '127.0.0.1', resolve) })
    const { port: there } = other.address()
    found.push(await runningAt(there))
    // Even if the note led to it.
    writeFileSync(file, JSON.stringify({ ...JSON.parse(note), port: there }))
    found.push(await runningAt(there), await runningApp())
    writeFileSync(file, note)
    other.closeAllConnections()
    await new Promise((resolve) => { other.close(resolve) })
  }
  same([real, found], [port, Array(12).fill(undefined)])
  assert(asked.length === 12 && !asked.some(text => text.includes(JSON.parse(note).key) || /cookie|open=/.test(text)), asked.join())
})
await check('the end takes the note of its port away, and is the same for everyone who asks for it', async () => {
  await Promise.all([app.stop(), app.stop()])
  assert(!await answers('127.0.0.1', port))
  assert(!readdirSync(join(process.env.USERPROFILE, '.midnight-avatars')).includes('running.json'))
})
await check('a port that another program has is told, and the next one taken; a note of an earlier end does not matter', async () => {
  // It answers as the app does, but cannot have its key.
  const other = new LocalWebServer(() => {}, new PageKey())
  await other.listen(port)
  writeFileSync(join(process.env.USERPROFILE, '.midnight-avatars', 'running.json'), JSON.stringify({ port, key: new PageKey().text }))
  said.length = 0
  const next = await startApp(options)
  same([next.url, next.isNew], [`http://127.0.0.1:${port + 1}/`, true])
  assert(said.some(line => line.includes(String(port)) && line.includes('another program')), said.join())
  await next.stop()
  await other.close()
})
await check('a spoken yes turned off under "parts", and a key turned on there, stay so as long as the user has chosen nothing, and after that their choice counts', async () => {
  const file = join(process.env.USERPROFILE, '.midnight-avatars', 'settings.json')
  const { approveByVoice: _, useOwnKey: __, ...kept } = JSON.parse(readFileSync(file, 'utf8'))
  Object.assign(kept.parts['voice-agent'], { approveByVoice: false, useOwnKey: true })
  writeFileSync(file, JSON.stringify(kept))
  const first = await startApp(options)
  same([first.url, first.isNew, given.config.approveByVoice], [app.url, true, false])
  await json('/app/settings', { listening: 'browser' })
  same([given.config.approveByVoice, given.config.useOwnKey], [false, true], 'another choice')
  await json('/app/settings', { approveByVoice: true, useOwnKey: false })
  same([given.config.approveByVoice, given.config.useOwnKey], [true, false])
  await first.stop()
  given.config = undefined
  const second = await startApp(options)
  same([given.config.approveByVoice, given.config.useOwnKey], [true, false], 'after a new start')
  await second.stop()
})
await check('a settings file that cannot be read stops it with a sentence', async () => {
  const file = join(process.env.USERPROFILE, '.midnight-avatars', 'settings.json')
  writeFileSync(file, '{')
  assert((await thrownBy(() => startApp(options))).message.includes(file))
})
await finish()
