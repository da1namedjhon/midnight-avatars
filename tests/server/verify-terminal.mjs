// Checks of `server/host/terminal.ts` and `server/host/local-request.ts` without a program and without a connection: the
// routes are called with made-up requests, and a terminal is an object that writes down what is done to it. What goes over a real
// connection is in verify-terminal-socket.mjs, and real terminals are in verify-terminal-pty.mjs.
import { Readable } from 'node:stream'
import { startHostedTerminal } from '../../server/host/hosted-terminals.ts'
import { isLocalRequest } from '../../server/host/local-request.ts'
import { APP_NAME } from '../../server/host/places.ts'
import * as terminal from '../../server/host/terminal.ts'
import { madeUpPty } from './fixtures/terminal-server.mjs'

let [passes, failures] = [0, 0]
const check = async (label, fn) => {
  try {
    await fn()
    passes += 1
    console.log(`  PASS  ${label}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error?.message ?? error}`)
  }
}
const assert = (cond, message) => { if (!cond) throw new Error(message ?? 'not so') }
const same = (actual, expected, what = '') => {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
  assert(a === b, `${what}: got ${a}, want ${b}`)
}
const thrown = (fn) => { try { fn() } catch (error) { return String(error.message) } return undefined }

/** The part on made-up services. */
const load = (pty) => {
  const [routes, disposers] = [new Map(), []]
  terminal.apply({
    logger: { info: () => {}, warn: () => {} },
    effect: (start) => { disposers.push(start()) },
    webServer: { register: (route) => { routes.set(route.path, route); return () => { routes.delete(route.path) } } },
  }, new terminal.Config({}), pty)
  return { routes, dispose: () => { for (const undo of disposers.splice(0).reverse()) undo() } }
}
/** What Node says of a request from a page of the app on this PC. */
const LOCAL = { host: '127.0.0.1:3080' }
const call = async (routes, path, { method = 'GET', body, query = '', headers = LOCAL, remoteAddress = '127.0.0.1' } = {}) => {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  Object.assign(req, { method, url: path + query, headers: { ...headers }, socket: { remoteAddress } })
  const res = {
    status: 0, headers: {}, body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers },
    end(text) { this.body = text ?? '' },
  }
  await routes.get(path).handler(req, res)
  return { status: res.status, headers: res.headers, json: res.body === '' ? undefined : JSON.parse(res.body) }
}
const post = (routes, path, body, more) => call(routes, path, { method: 'POST', body, ...more })
const run = (options = {}) => {
  const [typed, exits] = [[], []]
  const hosted = startHostedTerminal({ file: 'claude.exe', args: ['--resume'], cwd: 'C:\\Users\\me\\project', env: {}, onInput: (data) => { typed.push(data) }, onExit: (code) => { exits.push(code) }, ...options })
  return { hosted, id: hosted.id, typed, exits }
}

console.log('== 1. starting a program ==')
await check('without the part there are no terminals, and that is said', () => {
  same(thrown(() => run()), 'terminals are not available')
})
await check('one that cannot be started throws where it was asked for, and leaves nothing', async () => {
  const other = load({ spawn: () => { throw new Error('no terminal for you') } })
  same(thrown(() => run()), 'no terminal for you')
  same((await call(other.routes, '/terminal/sessions')).json.sessions, [])
  other.dispose()
  same(thrown(() => run()), 'terminals are not available', 'the offer goes with its part')
})
// Set before the first program is started, to be looked for in what that is given.
process.env.VERIFY_API_KEY = 'a key'
const OWN_NAMES = `${APP_NAME.replaceAll('-', '_').toUpperCase()}_`
process.env[`${OWN_NAMES}VERIFY`] = 'the app\'s own'
process.env.VERIFY_PLAIN = 'kept'
process.env.VERIFY_BOTH = 'of the app'
const pty = madeUpPty()
const { routes, dispose } = load(pty)
await check('the module exports what the server binds, and there is no route that starts a program', () => {
  same([terminal.name, terminal.inject, typeof terminal.apply], ['terminal', ['webServer'], 'function'])
  same([...routes.keys()].sort(), ['/terminal/input', '/terminal/resize', '/terminal/sessions', '/terminal/stream'])
  assert([...routes.values()].every(route => route.kind === 'exact'))
})
const first = run({ env: { EXTRA: 'its own', TERM: 'dumb', verify_both: 'its own' }, size: { rows: 40, cols: 120 } })
await check('it gets its arguments, its folder and its size as they are', () => {
  const { file, args, options } = pty.programs[0]
  same([file, args, options.cwd, options.rows, options.cols, options.name], ['claude.exe', ['--resume'], 'C:\\Users\\me\\project', 40, 120, 'xterm-256color'])
  same([first.id, first.hosted.size], ['t1', { rows: 40, cols: 120 }])
})
await check('it gets the environment of the app without keys and without the app\'s own names', () => {
  const { env } = pty.programs[0].options
  same([env.VERIFY_PLAIN, env.VERIFY_API_KEY], ['kept', undefined])
  for (const name of Object.keys(env)) assert(!/KEY|PASSWORD|SECRET|TOKEN/i.test(name) && !name.toUpperCase().startsWith(OWN_NAMES), name)
})
await check('its own entries go over that, whatever case they have on Windows, and over them what says that there are colours', () => {
  const { env } = pty.programs[0].options
  same([env.EXTRA, env.TERM, env.COLORTERM, env.LANG], ['its own', 'xterm-256color', 'truecolor', 'C.UTF-8'])
  same([env.verify_both, env.VERIFY_BOTH], ['its own', process.platform === 'win32' ? undefined : 'of the app'])
})
const second = run()
await check('one without a size has the usual one', () => {
  same([second.id, second.hosted.size, pty.programs[1].options.rows, pty.programs[1].options.cols], ['t2', { rows: 30, cols: 100 }, 30, 100])
})

console.log('== 2. the routes ==')
await check('the list has every terminal, the oldest first, and says that there are no WebSockets here', async () => {
  const { status, headers, json } = await call(routes, '/terminal/sessions')
  same([status, headers['Content-Type'], json.socket], [200, 'application/json', false])
  same(json.sessions.map(({ createdAt, ...rest }) => [typeof createdAt, rest]), ['t1', 't2'].map(id => ['number', { id, cwd: 'C:\\Users\\me\\project', live: true, exitCode: null, exitedAt: null }]))
})
await check('what a page types goes to whoever started the terminal, as it is, and not to the program', async () => {
  for (const data of ['a', '\u001b[A', '\u0003', 'l\u00edne\r', '\u001b[200~two\nlines\u001b[201~']) same((await post(routes, '/terminal/input', { session: 't1', data })).json, { ok: true })
  same([first.typed, pty.programs[0].writes, second.typed], [['a', '\u001b[A', '\u0003', 'l\u00edne\r', '\u001b[200~two\nlines\u001b[201~'], [], []])
  first.hosted.write('hello\r')
  same(pty.programs[0].writes, ['hello\r'], 'what that passes on')
})
await check('what a program prints goes to whoever started the terminal and wants it, piece by piece and unchanged, and nothing of it to a page by another way than before', async () => {
  const printed = []
  const heard = run({ onOutput: (data) => { printed.push(data) } })
  const quiet = run()
  const [program, other] = pty.programs.splice(2)
  const pieces = ['\u001b[1mDo you', ' trust\u001b[0m', '\r\n', 'l\u00edne']
  for (const piece of pieces) { program.print(piece); other.print(piece) }
  same(printed, pieces)
  const { json } = await call(routes, '/terminal/sessions')
  same(Object.keys(json.sessions[2]).sort(), ['createdAt', 'cwd', 'exitCode', 'exitedAt', 'id', 'live'])
  assert(!JSON.stringify(json).includes('trust'), 'the list has something of the screen')
  for (const { hosted } of [heard, quiet]) hosted.release()
  same([program.kills, other.kills], [1, 1])
})
await check('a size goes to the terminal, columns first, and at most a thousand of each', async () => {
  same((await post(routes, '/terminal/resize', { session: 't1', rows: 44, cols: 132 })).json, { ok: true })
  same([pty.programs[0].sizes, first.hosted.size], [[[132, 44]], { rows: 44, cols: 132 }])
  await post(routes, '/terminal/resize', { session: 't1', rows: 9999, cols: 9999.9 })
  same(pty.programs[0].sizes.at(-1), [1000, 1000])
})
await check('no size that is none, no terminal that is not there, no other method, and no body that is too long', async () => {
  for (const size of [{}, { rows: 0, cols: 80 }, { rows: 24, cols: -1 }, { rows: '24', cols: 80 }, { rows: null, cols: 80 }]) {
    const { status, json } = await post(routes, '/terminal/resize', { session: 't1', ...size })
    same([status, /rows and cols/.test(json.error)], [400, true], JSON.stringify(size))
  }
  same(pty.programs[0].sizes.length, 2, 'none of them got there')
  for (const path of ['/terminal/input', '/terminal/resize']) {
    for (const body of [{ session: 't99', data: 'x', rows: 5, cols: 5 }, { session: 7 }, {}, '', '{{{', '[]', 'null']) same((await post(routes, path, body)).status, 404, `${path} ${JSON.stringify(body)}`)
    same((await call(routes, path)).status, 405, path)
    same((await post(routes, path, { session: 't1', data: 'x'.repeat(70_000), rows: 5, cols: 5 })).status, 400, `${path}, too long`)
  }
  same((await call(routes, '/terminal/stream', { query: '?session=t99' })).status, 404)
  same((await post(routes, '/terminal/stream', {}, { query: '?session=t1' })).status, 405)
  same(first.typed.length, 5, 'nothing of it was typed')
})
await check('one that has ended says with what and when, whoever started it hears of it once, and it takes nothing more', async () => {
  const before = Date.now()
  pty.programs[1].exit(3)
  const [alive, dead] = (await call(routes, '/terminal/sessions')).json.sessions
  same([alive.live, alive.exitedAt, dead.live, dead.exitCode, second.exits], [true, null, false, 3, [3]])
  assert(dead.exitedAt >= before && dead.exitedAt <= Date.now(), String(dead.exitedAt))
  same([(await post(routes, '/terminal/input', { session: 't2', data: 'x' })).status, (await post(routes, '/terminal/resize', { session: 't2', rows: 5, cols: 5 })).status], [410, 410])
  second.hosted.write('x')
  same([second.typed, pty.programs[1].writes], [[], []])
})
await check('one that is let go of is ended if it still runs, and gone from the list', async () => {
  second.hosted.release()
  same([pty.programs[1].kills, (await call(routes, '/terminal/sessions')).json.sessions.map(({ id }) => id)], [0, ['t1']], 'one that had ended')
  const third = run()
  third.hosted.release()
  same([third.id, pty.programs[2].kills, third.exits, (await call(routes, '/terminal/sessions')).json.sessions.length], ['t5', 1, [0], 1], 'one that ran')
})

console.log('== 3. who is let in ==')
const from = (headers, remoteAddress) => ({ headers, socket: { remoteAddress } })
await check('a request from this PC is local, under each of its names and addresses', () => {
  for (const host of ['127.0.0.1', '127.0.0.1:3080', 'localhost', 'localhost:3080', 'LOCALHOST:3080', '[::1]', '[::1]:3080']) assert(isLocalRequest(from({ host }, '127.0.0.1')), host)
  for (const address of ['127.0.0.1', '127.0.0.2', '::1', '::ffff:127.0.0.1']) assert(isLocalRequest(from(LOCAL, address)), address)
})
await check('one with a foreign host, from another address or with a header of a proxy is not', () => {
  for (const host of [undefined, '', 'pc.example', '10.0.0.7:3080', '192.168.1.20:3080', '127.0.0.1.pc.example', 'localhost.evil.example', '127.0.0.1:3080@evil.example', '127.0.0.1:', '[::1]x', '0.0.0.0:3080']) {
    assert(!isLocalRequest(from(host === undefined ? {} : { host }, '127.0.0.1')), String(host))
  }
  for (const address of [undefined, '', '10.0.0.7', '192.168.1.20', '::ffff:192.168.1.20', 'fe80::1']) assert(!isLocalRequest(from(LOCAL, address)), String(address))
  for (const header of ['forwarded', 'via', 'x-real-ip', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port']) {
    for (const value of ['x', '', LOCAL.host]) assert(!isLocalRequest(from({ ...LOCAL, [header]: value }, '127.0.0.1')), header)
  }
  assert(!isLocalRequest({ headers: LOCAL }), 'without a connection')
})
await check('one that a browser says another site has sent is not', () => {
  for (const marks of [
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { 'sec-fetch-site': 'same-ish' },
    { 'sec-fetch-site': 'cross-site', 'origin': 'http://127.0.0.1:3080' },
    { origin: 'https://evil.example' },
    { origin: 'null' },
    { origin: '' },
    { origin: 'http://localhost:3080' },
    { origin: 'http://127.0.0.1:4000' },
  ]) assert(!isLocalRequest(from({ ...LOCAL, ...marks }, '127.0.0.1')), JSON.stringify(marks))
})
await check('the app\'s own page is, and a caller that is no browser', () => {
  for (const headers of [
    { ...LOCAL, 'sec-fetch-site': 'same-origin', 'origin': 'http://127.0.0.1:3080' },
    { ...LOCAL, 'sec-fetch-site': 'none' },
    { ...LOCAL, origin: 'http://127.0.0.1:3080' },
    { 'host': 'localhost:3080', 'sec-fetch-site': 'same-origin', 'origin': 'http://localhost:3080' },
    { host: '[::1]:3080', origin: 'http://[::1]:3080' },
    { host: '127.0.0.1:80', origin: 'http://127.0.0.1' },
    LOCAL,
  ]) assert(isLocalRequest(from(headers, '127.0.0.1')), JSON.stringify(headers))
})
const everyRoute = [
  ['/terminal/sessions', {}],
  ['/terminal/stream', { query: '?session=t1' }],
  ['/terminal/input', { method: 'POST', body: { session: 't1', data: 'id\r' } }],
  ['/terminal/resize', { method: 'POST', body: { session: 't1', rows: 50, cols: 150 } }],
]
await check('the routes below are all there are', () => { same(everyRoute.map(([path]) => path).sort(), [...routes.keys()].sort()) })
const done = () => JSON.stringify([pty.programs.length, first.typed.length, pty.programs[0].writes.length, pty.programs[0].sizes.length, pty.programs[0].kills])
for (const [what, foreign] of [
  ['another name as host', { headers: { host: 'pc.example' } }],
  ['X-Forwarded-For', { headers: { ...LOCAL, 'x-forwarded-for': '10.0.0.7' } }],
  ['Forwarded', { headers: { ...LOCAL, forwarded: 'for=10.0.0.7' } }],
  ['a name made to lead to this PC', { headers: { 'host': 'evil.example:3080', 'origin': 'http://evil.example:3080', 'sec-fetch-site': 'same-origin' } }],
  ['the address of another computer', { remoteAddress: '192.168.1.20' }],
  ['Sec-Fetch-Site: cross-site', { headers: { ...LOCAL, 'sec-fetch-site': 'cross-site' } }],
  ['the origin of another site', { headers: { ...LOCAL, origin: 'https://evil.example' } }],
]) {
  await check(`${what}: every route answers 403 and does nothing`, async () => {
    const before = done()
    for (const [path, options] of everyRoute) {
      const { status, json } = await call(routes, path, { ...options, ...foreign })
      same([status, json.error], [403, 'terminal: only requests made on this PC are served'], path)
    }
    same(done(), before)
  })
}
await check('the same from the app\'s own page, and from a caller that is no browser, is done', async () => {
  for (const headers of [{ ...LOCAL, 'sec-fetch-site': 'same-origin', 'origin': 'http://127.0.0.1:3080' }, { host: 'localhost:3080' }, { host: '[::1]:3080' }]) {
    const before = [first.typed.length, pty.programs[0].sizes.length]
    same((await call(routes, '/terminal/sessions', { headers })).status, 200)
    same((await post(routes, '/terminal/input', { session: 't1', data: 'q' }, { headers })).status, 200)
    same((await post(routes, '/terminal/resize', { session: 't1', rows: 41, cols: 121 }, { headers })).status, 200)
    same([first.typed.length, pty.programs[0].sizes.length], before.map(count => count + 1))
  }
})

console.log('== 4. the end ==')
await check('stopping the part ends what still runs, and takes the routes and the offer back', () => {
  dispose()
  same([pty.programs.map(({ kills }) => kills), routes.size, thrown(() => run())], [[1, 0, 1], 0, 'terminals are not available'])
})

console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
