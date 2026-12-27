// The web server by itself: who is let in, which route answers, and what is sent of the page.
//   node tests/app/verify-web-server.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { PageKey } from '../../server/app/page-key.ts'
import { LocalWebServer } from '../../server/app/web-server.ts'
import { answers, assert, check, finish, same, temp, thrownBy } from './fixtures/checks.mjs'
import { askForSocket as askWith, send as sendWith, STRANGERS } from './fixtures/requests.mjs'

const told = []
const key = new PageKey()
const server = new LocalWebServer((message) => { told.push(message) }, key)
const send = (at, path, options = {}) => sendWith(at, path, { key: key.text, ...options })
const askForSocket = (at, path, headers = {}, secret = undefined) => askWith(at, path, headers, key.text, secret)
await server.listen(0)
const { port } = server
const say = text => (_req, res) => { res.end(text) }

console.log('== 1. where it listens ==')
await check('at 127.0.0.1 and at no other address of this PC', async () => {
  assert(await answers('127.0.0.1', port))
  const others = Object.values(networkInterfaces()).flat().filter(one => !one.internal).map(({ address, family, scopeid }) => (family === 'IPv6' && scopeid ? `${address}%${scopeid}` : address))
  const reached = await Promise.all(['::1', ...others].map(async address => [address, await answers(address, port)]))
  same(reached.filter(([, is]) => is), [], 'reached')
  console.log(`        refused at ${others.length} other addresses and at ::1`)
})
await check('a port that is taken is refused with EADDRINUSE', async () => {
  const second = new LocalWebServer(() => {}, new PageKey())
  same((await thrownBy(() => second.listen(port))).code, 'EADDRINUSE')
})

console.log('== 2. routes ==')
await check('a path of its own comes before a beginning, and the longest beginning before the others', async () => {
  server.register({ kind: 'prefix', path: '/a', handler: say('a') })
  server.register({ kind: 'prefix', path: '/a/b', handler: say('a/b') })
  server.register({ kind: 'exact', path: '/a/b/c', handler: say('exact') })
  const texts = await Promise.all(['/a', '/a/x?y=/a/b', '/a/b/x/y', '/a/b/c?z', '/a/b/c/d'].map(async path => (await send(port, path)).text))
  same(texts, ['a', 'a', 'a/b', 'exact', 'a/b'])
  same((await send(port, '/ab')).status, 404)
})
await check('a path that is taken throws, and one that was given back can be taken again', async () => {
  const giveBack = server.register({ kind: 'exact', path: '/once', handler: say('1') })
  assert((await thrownBy(() => server.register({ kind: 'exact', path: '/once', handler: say('2') }))).message.includes('/once'))
  giveBack()
  same((await send(port, '/once')).status, 404)
  server.register({ kind: 'exact', path: '/once', handler: say('3') })
  same((await send(port, '/once')).text, '3')
})
await check('a route that fails is a 500 without its reason, which the log has', async () => {
  server.register({ kind: 'exact', path: '/fails', handler: async () => { throw new Error('secret reason') } })
  const { status, text } = await send(port, '/fails')
  assert(status === 500 && !text.includes('secret'), text)
  assert(told.some(line => line.includes('/fails') && line.includes('secret reason')), told.join())
})

console.log('== 3. who is let in ==')
const dir = join(temp, 'page')
mkdirSync(join(dir, 'assets'), { recursive: true })
writeFileSync(join(dir, 'index.html'), '<title>x</title>')
writeFileSync(join(dir, 'assets', 'a-123.js'), 'x')
writeFileSync(join(dir, 'made-from.txt'), 'mark')
writeFileSync(join(temp, 'outside.txt'), 'outside')
server.registerUpgrade({ path: '/socket', handler: (_req, socket) => { socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n') } })
await check('before the page is there, its address says that the app starts, and asks again by itself', async () => {
  const { status, headers, text } = await send(port, '/')
  same([status, headers.refresh, text.includes('is starting')], [503, '1', true])
})
const early = `/?open=${key.ticket(port)}`
await check('a ticket that comes that early is asked for again as well, and not taken yet', async () => {
  const { status, headers, text } = await sendWith(port, early, { key: null })
  same([status, headers.refresh, headers.location, headers['set-cookie'], text.includes('is starting')], [503, '1', undefined, undefined, true])
})
server.servePage(dir)
await check('and once the page is there it still counts', async () => { same((await sendWith(port, early, { key: null })).status, 303) })
for (const [who, headers] of Object.entries(STRANGERS)) {
  await check(`${who}: 403 for the page, a route, a path that is not there, and a WebSocket`, async () => {
    const statuses = await Promise.all(['/', '/a', '/nothing'].map(async path => (await send(port, path, { headers })).status))
    same([...statuses, await askForSocket(port, '/socket', headers)], [403, 403, 403, 403])
  })
}
await check('the app’s own page, and what is no browser, are let in, also by the name localhost', async () => {
  const own = { 'origin': `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' }
  same([(await send(port, '/a', { headers: own })).status, (await send(port, '/a', { headers: { host: `localhost:${port}` } })).status], [200, 200])
  same([await askForSocket(port, '/socket', own), await askForSocket(port, '/a')], [101, 404])
})

console.log('== 4. the key ==')
const PERSON = { 'accept': 'text/html,application/xhtml+xml,*/*;q=0.8', 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' }
const cookieOf = value => ({ cookie: value })
const right = key.cookie(port).split(';')[0]
const secret = key.secret(port)
await check('without it: 401 for the page, its files, a route, a path that is not there, and a WebSocket', async () => {
  for (const wrong of [undefined, new PageKey().text]) {
    const statuses = await Promise.all(['/', '/assets/a-123.js', '/a', '/nothing', '/app/status', '/?open=', '/a?open=x'].map(async path => (await sendWith(port, path, { key: wrong ?? null })).status))
    same([...statuses, await askWith(port, '/socket', {}, wrong ?? null)], Array(8).fill(401))
  }
})
await check('a cookie that is another one, cut, longer, of another port or under another name is none; the right one is found among others', async () => {
  const { text } = key
  const wrong = [
    `${right}x`, right.slice(0, -1), right.toUpperCase(), right.replace('=', ''), right.replace(String(port), String(port + 1)),
    new PageKey(text).cookie(port + 1).split(';')[0].replace(String(port + 1), String(port)), `midnight-avatars-${port}=${text}`, `midnight-avatars-${port}=`, 'x', ';;=;',
  ]
  for (const cookie of wrong) same((await sendWith(port, '/a', { key: null, secret, headers: cookieOf(cookie) })).status, 401, cookie)
  same((await sendWith(port, '/a', { key: null, secret, headers: cookieOf(`a=b; midnight-avatars-${port}=other; ${right}; c=d`) })).status, 200)
})
await check('a person gets a page that says what to do, a program a sentence as JSON; neither has anything of the key', async () => {
  const page = await sendWith(port, '/', { key: null, headers: PERSON })
  assert(page.status === 401 && page.text.includes('Start Midnight Avatars again') && !/<script|https?:/.test(page.text), page.text)
  same([page.headers['content-type'], page.headers['cache-control'], page.headers['content-security-policy'].startsWith("default-src 'none'")], ['text/html; charset=utf-8', 'no-store', true])
  const { text } = await sendWith(port, '/a', { key: null })
  assert(JSON.parse(text).error.includes('it opens the page'), text)
})
await check('a ticket lets one browser in, once: it gets a cookie that no script can read, and an address without the ticket and with the secret', async () => {
  const path = `/?open=${key.ticket(port)}`
  const first = await sendWith(port, path, { key: null, headers: PERSON })
  same([first.status, first.headers.location, first.text, first.headers['cache-control'], first.headers['referrer-policy']], [303, `/#secret=${secret}`, '', 'no-store', 'no-referrer'])
  same(first.headers['set-cookie'], [`${right}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`])
  assert(!JSON.stringify([first.headers, path]).includes(key.text), 'the key itself was sent')
  const again = await sendWith(port, path, { key: null, headers: PERSON })
  same([again.status, again.headers.location, again.headers['set-cookie']], [401, undefined, undefined], 'a second time')
  // Whoever has only the cookie, from the browser of the user, must not get the secret for it.
  for (const old of [path, '/?open=', '/?open=x', '/?open=x.y']) {
    const known = await send(port, old, { headers: PERSON, secret: null })
    same([known.status, known.headers.location, known.headers['set-cookie']], [303, '/', undefined], `${old}, with the cookie`)
  }
})
await check('a ticket of another key, of another port, made up or cut is none, and so is one from another site', async () => {
  const ticket = key.ticket(port)
  const wrong = [new PageKey().ticket(port), key.ticket(port + 1), ticket.slice(0, -1), `x${ticket}`, ticket.split('.')[0], '.', `x.${key.proof(port, 'x')}`]
  for (const one of wrong) same((await sendWith(port, `/?open=${one}`, { key: null, headers: PERSON })).status, 401, one)
  for (const headers of Object.values(STRANGERS)) same((await sendWith(port, `/?open=${ticket}`, { key: null, headers })).status, 403)
  same((await sendWith(port, `/?open=${ticket}`, { key: null, method: 'POST' })).status, 401)
  same((await sendWith(port, `/?open=${ticket}`, { key: null })).status, 303, 'the right one after all that')
})
await check('whoever asks gets the proof that the app has the key, and nothing else; it is for this port, and no ticket and no cookie', async () => {
  const question = 'q'.repeat(43)
  const { status, text } = await sendWith(port, `/app/status?ask=${question}`, { key: null })
  const { app, proof, ...more } = JSON.parse(text)
  same([status, app, more], [200, 'midnight-avatars', {}])
  same([key.isProof(proof, port, question), key.isProof(proof, port + 1, question), key.isProof(proof, port, `${question}q`), new PageKey().isProof(proof, port, question)], [true, false, false, false])
  same((await sendWith(port, `/?open=${question}.${proof}`, { key: null })).status, 401)
  same((await sendWith(port, '/a', { key: null, secret, headers: cookieOf(`midnight-avatars-${port}=${proof}`) })).status, 401)
  for (const short of ['', 'x', '%0a'.repeat(30)]) same((await sendWith(port, `/app/status?ask=${short}`, { key: null })).status, 401, short)
  for (const headers of Object.values(STRANGERS)) same((await sendWith(port, `/app/status?ask=${question}`, { key: null, headers })).status, 403)
})

console.log('== 5. the secret of the page ==')
/** Every request that a route got to see: its address, its headers, and the name in the address as the routes read it. */
const seen = []
const note = (req, res) => {
  seen.push({ url: req.url, headers: JSON.stringify(req.headers), name: new URL(req.url, 'http://x').searchParams.get('name') })
  res.end('reached')
}
for (const path of ['/order', '/voice-face/file', '/made-from.txt']) server.register({ kind: 'exact', path, handler: note })
server.register({ kind: 'prefix', path: '/voice/vad', handler: note })
const alone = async (path, method, more = null) => (await send(port, path, { method, secret: more })).status
await check('the cookie alone gives the page and its files, to read and nothing else', async () => {
  for (const path of ['/', '/index.html', '/assets/a-123.js', '/?x']) {
    const statuses = await Promise.all(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'].map(method => alone(path, method)))
    same(statuses, [200, 200, 401, 401, 401, 401, 401], path)
  }
})
await check('with the cookie alone, a route, what is below it, a path that is not there and a WebSocket are 401, however they are asked for', async () => {
  for (const path of ['/a', '/a/x', '/a/b/c', '/order', '/order?name=picture', '/nothing', '/app/status', '//', '//order', '/a/../', '/voice/vad', '/voice/vad/x']) {
    for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) same(await alone(path, method), 401, `${method} ${path}`)
  }
  same(await Promise.all(['/socket', '//', '/', '/index.html'].map(path => askForSocket(port, path, {}, null))), [401, 401, 401, 401], 'as a WebSocket')
  same(await alone('/made-from.txt', 'GET'), 401, 'a route with the name of a file of the page')
  same(seen, [])
})
await check('besides the page it gives the still picture of an avatar and what hears speech begin, and at the same address nothing else', async () => {
  const [file, vad] = ['/voice-face/file?id=x&name=', '/voice/vad/']
  const given = [`${file}picture`, `${file}picture&light=1`, `${file}picture&name=diary`, ...['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'silero_vad.onnx'].map(name => vad + name)]
  for (const path of given) same([await alone(path, 'GET'), await alone(path, 'HEAD'), await alone(path, 'POST'), await alone(path, 'OPTIONS')], [200, 200, 401, 401], path)
  assert(seen.splice(0).every(({ url, name }) => url.startsWith(vad) || name === 'picture'), 'another name than the one that was looked at')
  const kept = [...['diary', 'story', 'user', 'life', 'depth', 'idle', 'lids', 'sigh-1.wav', '', 'Picture', 'picture%20', 'diary&name=picture'].map(name => file + name), '/voice-face/file', '/voice-face/file/', '/voice-face/file/x?name=picture']
  for (const path of kept) same(await alone(path, 'GET'), 401, path)
  same(seen, [])
})
await check('an address that is written so that it can be read in two ways is read as the route reads it', async () => {
  const raw = target => new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => { socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: ${right}\r\nConnection: close\r\n\r\n`) })
    let text = ''
    socket.on('data', (chunk) => { text += chunk }).on('end', () => { resolve(Number(text.split(' ')[1])) }).on('error', reject)
  })
  const targets = ['?na\tme=diary&name=picture', '?name=diary#&name=picture', '?x=#&name=picture', '?name=pic\tture', '?name=picture#?name=diary', '?%6eame=diary&name=picture', '?name=diary%26name=picture']
  const statuses = await Promise.all(targets.map(target => raw(`/voice-face/file${target}`)))
  assert(statuses.every(status => [200, 400, 401].includes(status)) && seen.splice(0).every(({ name }) => name === 'picture'), `${statuses} ${JSON.stringify(seen)}`)
  same([await raw('http://x/voice-face/file?name=picture'), await raw('//voice-face/file?name=picture'), await raw('/order#/voice-face/file?name=picture')], [401, 401, 401])
})
const wrongSecrets = { 'another key': new PageKey().secret(port), 'another port': key.secret(port + 1), 'cut': secret.slice(0, -1), 'longer': `${secret}x`, 'the cookie': right.split('=')[1], 'a proof': key.proof(port, ''), 'a ticket': key.ticket(port), 'the key': key.text, 'nothing': '' }
await check('a wrong secret is as good as none', async () => {
  for (const [what, one] of Object.entries(wrongSecrets)) {
    same([await alone('/order', 'GET', one), await alone('/order', 'POST', one), await askForSocket(port, '/socket', {}, one)], [401, 401, 401], what)
    same((await send(port, `/order?secret=${one}`, { secret: null, headers: { accept: 'text/event-stream' } })).status, 401, `${what}, for a stream`)
  }
  same(seen, [])
})
await check('the right one alone, without the cookie, opens nothing either', async () => {
  same([(await sendWith(port, '/order', { key: null, secret })).status, (await sendWith(port, '/', { key: null, secret })).status, await askWith(port, '/socket', { }, null, secret)], [401, 401, 401])
})
await check('it counts in the header, and in the address of a stream and of a WebSocket, and nowhere else', async () => {
  const [inAddress, stream] = [`/order?secret=${secret}`, { accept: 'text/event-stream' }]
  same([await alone('/order', 'GET', secret), (await send(port, inAddress, { secret: null, headers: stream })).status, await askForSocket(port, '/socket', {}, secret)], [200, 200, 101])
  const elsewhere = {
    'the address of anything else': [inAddress, {}],
    'the address of a page for a person': [inAddress, { headers: PERSON }],
    'the address of something sent': [inAddress, { method: 'POST', headers: stream }],
    'the header of a stream': ['/order', { headers: { ...stream, 'x-page-secret': secret } }],
    'the cookie': ['/order', { headers: { cookie: `${right}; secret=${secret}` } }],
    'another header': ['/order', { headers: { authorization: `Bearer ${secret}`, secret } }],
    'what is sent': ['/order', { method: 'POST', body: `secret=${secret}` }],
    'the path': [`/order/${secret}`, {}],
  }
  for (const [where, [path, options]] of Object.entries(elsewhere)) same((await send(port, path, { secret: null, ...options })).status, 401, where)
  same(await askForSocket(port, '/socket', { 'x-page-secret': secret }, null), 401, 'the header of a WebSocket')
})
await check('no route gets to see it, and the rest of the address stays as it was', async () => {
  seen.length = 0
  await send(port, '/order?a=1')
  await send(port, `/order?a=1&secret=${secret}&b=x%20y%26z`, { secret: null, headers: { accept: 'text/event-stream' } })
  same(seen.map(({ url }) => url), ['/order?a=1', '/order?a=1&b=x+y%26z'])
  assert(!JSON.stringify(seen).includes(secret), JSON.stringify(seen))
})
await check('nothing of all this is in the log, also when a route fails', async () => {
  same([(await send(port, '/fails')).status, (await send(port, `/fails?secret=${secret}`, { secret: null, headers: { accept: 'text/event-stream' } })).status], [500, 500])
  same(told.filter(line => [key.text, right.split('=')[1], secret, 'open=', 'secret='].some(one => line.includes(one))), [])
})

console.log('== 6. the page ==')
await check('it may load nothing from any other site, and what changes its name with its content is kept by the browser', async () => {
  const page = await send(port, '/?x')
  same([page.status, page.text, page.headers['content-type'], page.headers['cache-control']], [200, '<title>x</title>', 'text/html; charset=utf-8', 'no-cache'])
  assert(page.headers['content-security-policy'].startsWith("default-src 'self';") && !/https?:|\*/.test(page.headers['content-security-policy']))
  const script = await send(port, '/assets/a-123.js')
  same([script.headers['content-type'], script.headers['cache-control']], ['text/javascript; charset=utf-8', 'public, max-age=31536000, immutable'])
  same([script.headers['x-content-type-options'], script.headers['cross-origin-resource-policy']], ['nosniff', 'same-origin'])
  same([(await send(port, '/', { method: 'HEAD' })).text, (await send(port, '/', { method: 'POST' })).status], ['', 405])
})
await check('no address leads out of its folder', async () => {
  const paths = ['/../outside.txt', '/assets/../../outside.txt', '/..%2Foutside.txt', '/%2e%2e/outside.txt', '/..\\outside.txt', '//outside.txt']
  same(await Promise.all(paths.map(async path => (await send(port, path)).status)), paths.map(() => 404))
})

console.log('== 7. the end ==')
await check('closing hangs up on everyone, also on an open answer and on a WebSocket', async () => {
  server.register({ kind: 'exact', path: '/open', handler: (_req, res) => { res.write('x') } })
  const open = send(port, '/open').catch(error => error.code)
  await new Promise((resolve) => { setTimeout(resolve, 100) })
  await server.close()
  same(await open, 'ECONNRESET')
  assert(!await answers('127.0.0.1', port), 'it still listens')
})
await finish()
