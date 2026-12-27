// Checks of the stream of a terminal, `/terminal/stream` of `server/host/terminal.ts`, which the page follows a program
// with: over a WebSocket, and as server-sent events. Every request goes over a real connection to a web server on a port of
// its own; only the program in the terminal is made up.
import { connect } from 'node:net'
import { once } from 'node:events'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import WebSocket from 'ws'
import { madeUpPty, serveTerminals } from './fixtures/terminal-server.mjs'

setFlagsFromString('--expose-gc')
const collectGarbage = runInNewContext('gc')

const began = Date.now()
let failures = 0
let passes = 0
const check = async (label, fn) => {
  try {
    const detail = await fn()
    passes += 1
    console.log(`  PASS  ${label}${typeof detail === 'string' ? `\n        ${detail}` : ''}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error?.message ?? error}`)
  }
}
const assert = (cond, message) => { if (!cond) throw new Error(message) }
const same = (actual, expected, what) => {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
  assert(a === b, `${what}: got ${a.slice(0, 400)}, want ${b.slice(0, 400)}`)
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const until = async (fn, what, timeoutMs = 5000) => {
  for (const deadline = Date.now() + timeoutMs; ;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await delay(5)
  }
}

/** Characters of output that are kept of each terminal. */
const RAW_CAP = 524288
const ESC = '\u001b'

/** The terminals on a server of their own. `spawn` starts one and gives its id, its program and its end. */
const startServer = async () => {
  const pty = madeUpPty()
  const server = await serveTerminals(pty)
  return {
    ...server,
    spawn: () => {
      const { id, hosted, typed } = server.start()
      return { id, typed, program: pty.programs.at(-1), end: () => { hosted.release() } }
    },
  }
}

/** Follow a session over a WebSocket, as the page does. */
const follow = (app, session, offset, options = {}) => {
  const query = offset === undefined ? '' : `&offset=${offset}`
  const socket = new WebSocket(`ws://127.0.0.1:${app.port}/terminal/stream?session=${session}${query}`, { origin: app.own, ...options })
  const client = {
    socket, heard: [], closed: null, pings: 0,
    /** All events but the heartbeat. */
    events: () => client.heard.filter(one => one.event !== 'ping'),
    text: () => client.heard.filter(one => one.event === 'output').map(one => one.data).join(''),
    /** Where the client would go on from. */
    seq: () => client.heard.filter(one => one.event === 'output').at(-1)?.seq,
  }
  socket.on('message', (data) => { client.heard.push(JSON.parse(String(data))) })
  socket.on('close', (code, reason) => { client.closed = { code, reason: String(reason) } })
  socket.on('error', (error) => { client.error = error })
  return client
}
const opened = async (...args) => {
  const client = follow(...args)
  await until(() => client.heard.length > 0, 'the first message')
  return client
}

/** The same session over the event stream, as the same events. */
const followEvents = async (app, session, offset) => {
  const query = offset === undefined ? '' : `&offset=${offset}`
  const abort = new AbortController()
  const response = await fetch(`${app.own}/terminal/stream?session=${session}${query}`, { signal: abort.signal })
  const events = []
  void (async () => {
    let buffer = ''
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const lines = buffer.slice(0, end).split('\n')
        buffer = buffer.slice(end + 2)
        const field = name => lines.find(line => line.startsWith(`${name}: `))?.slice(name.length + 2)
        const data = field('data')
        if (data === undefined) continue
        const event = field('event')
        events.push(event === undefined ? { event: 'output', seq: Number(field('id')), data: JSON.parse(data) } : { event, ...JSON.parse(data) })
      }
    }
  })().catch(() => {})
  return { events, close: () => { abort.abort() } }
}

/** Send bytes as they are, and read whatever comes back until the other side hangs up. */
const raw = (port, lines) => new Promise((resolve) => {
  const socket = connect(port, '127.0.0.1')
  let data = ''
  socket.setTimeout(4000, () => { resolve({ data, how: 'timeout' }); socket.destroy() })
  socket.on('data', (chunk) => { data += chunk.toString('latin1') })
  socket.on('error', () => {})
  socket.on('close', () => { resolve({ data, how: 'closed' }) })
  socket.write([...lines, '', ''].join('\r\n'))
})
const upgradeTo = (path, headers) => [
  `GET ${path} HTTP/1.1`, ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
  'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
]

const app = await startServer()
const early = app.spawn()
/** Open from the start of this script to its end, for the heartbeat. */
const patient = await opened(app, early.id)

console.log('== 1. what a client is told ==')
await check('the listing says that the socket is served', async () => {
  same((await app.request('/terminal/sessions')).body.socket, true, 'socket')
})
await check('the first message is the start stamp the listing has, before anything was printed', async () => {
  const [session] = (await app.request('/terminal/sessions')).body.sessions
  same(patient.events(), [{ event: 'start', createdAt: session.createdAt }], 'messages')
})
await check('output arrives untouched: control bytes, line ends, wide characters and half of a pair', async () => {
  const { id, program, end } = app.spawn()
  const client = await opened(app, id)
  const chunks = [`${ESC}[?1049h${ESC}[2J`, 'a\r\nb\u0000\u0007', '\u20AC \u{1F600}', '\uD83D', '\uDE00"\\']
  for (const chunk of chunks) program.print(chunk)
  await until(() => client.text() === chunks.join(''), 'the output')
  same(client.events().slice(1).map(one => one.seq), chunks.map((_, at) => chunks.slice(0, at + 1).join('').length), 'the cursor after each chunk')
  client.socket.close()
  await until(() => client.closed, 'the close')
  end()
})

console.log('== 2. resume, reset, replay ==')
await check('a client that goes away and comes back at its offset has everything once', async () => {
  const { id, program, end } = app.spawn()
  let line = 0
  const print = () => { line += 1; program.print(`line ${line}\r\n`) }
  let text = ''
  let offset
  for (let visit = 0; visit < 5; visit += 1) {
    const client = await opened(app, id, offset)
    for (let count = 0; count < 20; count += 1) print()
    if (visit % 2 === 0) await delay(20)
    if (visit % 2 === 0) client.socket.terminate()
    else client.socket.close()
    await until(() => client.closed, 'the close')
    text += client.text()
    offset = client.seq() ?? offset
    for (let count = 0; count < 20; count += 1) print()
  }
  const last = await opened(app, id, offset)
  await until(() => (text + last.text()).endsWith(`line ${line}\r\n`), 'the last line')
  same(text + last.text(), Array.from({ length: line }, (_, at) => `line ${at + 1}\r\n`).join(''), 'all visits together')
  assert(last.events().every(one => one.event !== 'reset'), 'a reset for an offset that is kept')
  last.socket.terminate()
  end()
  return `${line} lines over 6 connections`
})
const flooded = app.spawn()
await check('an offset that is no longer kept: reset with the floor, then the whole tail', async () => {
  const { id, program } = flooded
  for (let at = 0; at < 80; at += 1) program.print(String(at % 10).repeat(9999) + '\n')
  const client = await opened(app, id, 5)
  await until(() => client.events().length === 3, 'three messages')
  const [, reset, tail] = client.events()
  same(reset, { event: 'reset', offset: 800_000 - RAW_CAP }, 'the reset')
  same([tail.event, tail.seq, tail.data.length], ['output', 800_000, RAW_CAP], 'the tail')
  client.socket.terminate()
})
await check('a full-screen program whose start is gone: its modes first, and it is made to draw again', async () => {
  const { id, program, end } = app.spawn()
  program.print(`${ESC}[?1049h${ESC}[?25l${ESC}[?1006h`)
  for (let at = 0; at < 60; at += 1) program.print('x'.repeat(10_000))
  program.sizes.length = 0
  const client = await opened(app, id)
  await until(() => client.events().length === 2, 'the tail')
  const [, { data, seq }] = client.events()
  const modes = `${ESC}[?1049h${ESC}[?25l${ESC}[?1006h`
  assert(data.startsWith(`${modes}x`) && data.length === RAW_CAP + modes.length, `the tail starts with ${JSON.stringify(data.slice(0, 40))}`)
  same(seq, 600_000 + modes.length, 'the cursor counts the program\'s output and not the modes')
  await until(() => program.sizes.length === 2, 'the redraw')
  same(program.sizes, [[99, 30], [100, 30]], 'a column narrower, and back')
  client.socket.terminate()
  end()
})
await check('the event stream says the same, event for event', async () => {
  const { id } = flooded
  const told = []
  for (const offset of [undefined, 800_000 - RAW_CAP, 799_990, 800_000, 0, -1, 'x', 900_000]) {
    const [socket, stream] = [await opened(app, id, offset), await followEvents(app, id, offset)]
    await delay(60)
    const events = socket.events()
    same(events.shift().event, 'start', 'the first message')
    same(stream.events, events, `offset ${offset}`)
    told.push(`${offset}: ${events.map(one => one.event).join('+') || 'nothing'}`)
    socket.socket.terminate()
    stream.close()
  }
  return told.join(', ')
})

console.log('== 3. exit ==')
await check('the end of the program is told with its code and time, after the last of its output', async () => {
  const { id, program } = app.spawn()
  const [client, stream] = [await opened(app, id), await followEvents(app, id)]
  program.print('bye')
  program.exit(3)
  await until(() => client.events().length === 3 && stream.events.length === 2, 'the exit')
  const [, output, exit] = client.events()
  same([output.data, exit.event, exit.exitCode, Math.abs(exit.exitedAt - Date.now()) < 5000], ['bye', 'exit', 3, true], 'output, then exit')
  same(stream.events, [output, exit], 'the event stream')
  const late = await opened(app, id)
  await until(() => late.events().length === 3, 'the exit of a session that had ended before')
  same(late.events().slice(1), [output, exit], 'a later client')
  for (const one of [client, late]) one.socket.terminate()
  stream.close()
})
await check('a session the table does not have closes with 4404, which the event stream answers 404', async () => {
  for (const session of ['t99', '']) {
    const client = follow(app, session)
    await until(() => client.closed, 'the close')
    same([client.heard, client.closed], [[], { code: 4404, reason: 'no such session' }], session)
  }
  same((await fetch(`${app.own}/terminal/stream?session=t99`)).status, 404, 'the event stream')
})

console.log('== 4. several clients, slow ones, and ones that talk ==')
await check('two clients of one session each hear everything, and one leaving does not disturb the other', async () => {
  const { id, program, end } = app.spawn()
  const [one, two] = [await opened(app, id), await opened(app, id)]
  program.print('first ')
  await until(() => one.text() === 'first ', 'the first output')
  one.socket.terminate()
  await until(() => one.closed, 'the close')
  program.print('second')
  await until(() => two.text() === 'first second', 'the second output')
  two.socket.terminate()
  end()
})
await check('a client that stops reading is dropped, the memory stays where it was, and it goes on at its offset', async () => {
  const { id, program, end } = app.spawn()
  const [slow, good] = [await opened(app, id), await opened(app, id)]
  program.print('before ')
  await until(() => slow.text() === 'before ', 'the first output')
  const all = app.connections()
  slow.socket.pause()
  /** What is really held. What only waits to be cleared away depends on how busy the PC is. */
  const held = () => {
    collectGarbage()
    const { heapUsed, external } = process.memoryUsage()
    return heapUsed + external
  }
  const memory = held()
  const chunk = 'y'.repeat(65_536)
  let printed = 0
  let read = 0
  good.socket.on('message', () => { read = good.seq() ?? read; good.heard.length = 0 })
  let droppedAt = null
  // More than the kernel's buffers and those of the app take together, many times over,
  // as fast as the client that reads keeps up.
  while (printed < 200 * 1024 * 1024) {
    program.print(chunk)
    printed += chunk.length
    await until(() => read >= printed - chunk.length * 4, 'the client that reads')
    if (droppedAt === null && app.connections() < all) droppedAt = printed
  }
  const grown = held() - memory
  assert(droppedAt !== null, 'the client was never dropped')
  assert(droppedAt < 16 * 1024 * 1024, `dropped only after ${droppedAt} characters`)
  assert(grown < 64 * 1024 * 1024, `the process grew by ${Math.round(grown / 1048576)} MB for 200 MB printed`)
  program.print('END')
  await until(() => read === 'before '.length + printed + 'END'.length, 'the last of it')
  assert(good.closed === null, 'the client that reads was dropped too')
  slow.socket.resume()
  await until(() => slow.closed, 'the slow client to hear of it')
  const back = await opened(app, id, slow.seq())
  await until(() => back.text().endsWith('END'), 'the tail')
  same(back.events().map(one => one.event), ['start', 'reset', 'output'], 'what it hears')
  for (const one of [good, back]) one.socket.terminate()
  end()
  return `dropped after ${(droppedAt / 1048576).toFixed(1)} MB; 200 MB printed, the process grew by ${Math.round(grown / 1048576)} MB`
})
await check('one that is slow for a moment only misses nothing', async () => {
  const { id, program, end } = app.spawn()
  const client = await opened(app, id)
  client.socket.pause()
  let expected = ''
  for (let at = 0; at < 100; at += 1) {
    const text = `${at} ${'z'.repeat(5000)}\n`
    expected += text
    program.print(text)
  }
  await delay(100)
  client.socket.resume()
  await until(() => client.text().length >= expected.length, 'all of it')
  assert(client.text() === expected && client.closed === null, 'something is missing or out of order')
  client.socket.terminate()
  end()
})
await check('output only: a message ends the connection, and none of it gets to the program', async () => {
  for (const [what, message, code] of [['a message', '{"data":"rm -rf /"}', 1008], ['bytes', Buffer.from([1, 2]), 1008], ['a megabyte', 'x'.repeat(1048576), 1009]]) {
    const client = await opened(app, early.id)
    client.socket.send(message)
    await until(() => client.closed, `the close after ${what}`)
    same(client.closed.code, code, what)
  }
  same([early.program.writes, early.typed], [[], []], 'what the program was given')
})
await check('a malformed frame ends that connection and nothing else', async () => {
  const socket = connect(app.port, '127.0.0.1')
  socket.on('error', () => {})
  socket.write([...upgradeTo(`/terminal/stream?session=${early.id}`, { Host: `127.0.0.1:${app.port}` }), '', ''].join('\r\n'))
  await once(socket, 'data')
  const closed = once(socket, 'close')
  socket.write(Buffer.from([0xFF, 0xFF, 0xFF, 0xFF]))
  await closed
  same((await app.request('/terminal/sessions')).status, 200, 'the app')
})

console.log('== 5. who is let in ==')
const secret = 'WHAT THE PROGRAM SAYS'
early.program.print(secret)
const here = `127.0.0.1:${app.port}`
const refusals = [
  ['the origin of another site', { Host: here, Origin: 'https://evil.example' }],
  ['a page another program serves on this PC', { Host: here, Origin: `http://127.0.0.1:${app.port + 1}` }],
  ['the app under its other name', { Host: here, Origin: `http://localhost:${app.port}` }],
  ['the right address with another scheme', { Host: here, Origin: `https://${here}` }],
  ['an origin that only starts like the app', { Host: here, Origin: `http://${here}.evil.example` }],
  ['an opaque origin', { Host: here, Origin: 'null' }],
  ['an empty origin', { Host: here, Origin: '' }],
  ['a foreign origin that calls itself same-origin', { Host: here, 'Origin': 'https://evil.example', 'Sec-Fetch-Site': 'same-origin' }],
  ['the own origin marked cross-site', { Host: here, 'Origin': app.own, 'Sec-Fetch-Site': 'cross-site' }],
  ['no origin, marked same-site', { Host: here, 'Sec-Fetch-Site': 'same-site' }],
  ['a rebound name as host and origin', { Host: `evil.example:${app.port}`, Origin: `http://evil.example:${app.port}` }],
  ['the name of a proxy as host and origin', { Host: 'pc.example', Origin: 'https://pc.example' }],
  ['a host that is no address', { Host: '' }],
  ['Forwarded', { Host: here, Forwarded: 'for=10.0.0.7' }],
  ['X-Forwarded-For', { Host: here, 'X-Forwarded-For': '10.0.0.7' }],
  ['X-Forwarded-Host', { Host: here, 'X-Forwarded-Host': here }],
  ['X-Forwarded-Proto', { Host: here, 'X-Forwarded-Proto': 'https' }],
  ['Via', { Host: here, Via: '1.1 pc.example' }],
]
await check(`refused with 403 before the protocol is agreed, for each of ${refusals.length} requests`, async () => {
  for (const [what, headers] of refusals) {
    const { data, how } = await raw(app.port, upgradeTo(`/terminal/stream?session=${early.id}`, headers))
    assert(data.startsWith('HTTP/1.1 403 '), `${what}: ${JSON.stringify(data.slice(0, 80))}`)
    assert(how === 'closed', `${what}: the connection was left open`)
    assert(!data.includes('101') && !data.includes(secret), `${what}: ${JSON.stringify(data)}`)
  }
  return refusals.map(([what]) => what).join('; ')
})
await check('the event stream is refused to them as well', async () => {
  for (const [what, headers] of refusals) {
    // Two are for the WebSocket alone, which another site's page may open. An event stream it may not read, and a browser does
    // not let it write `Sec-Fetch-Site` itself, so that is believed here.
    if (['the right address with another scheme', 'a foreign origin that calls itself same-origin'].includes(what)) continue
    const { data } = await raw(app.port, [`GET /terminal/stream?session=${early.id} HTTP/1.1`, ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`), 'Connection: close'])
    assert(data.startsWith('HTTP/1.1 403 ') && !data.includes(secret), `${what}: ${JSON.stringify(data.slice(0, 80))}`)
  }
})
await check('refused as well when the connection does not come from this PC', async () => {
  const route = app.upgrades.get('/terminal/stream')
  for (const remoteAddress of ['192.168.1.20', '10.0.0.7', '::ffff:10.0.0.2', undefined]) {
    let answer = ''
    const socket = { remoteAddress, end: (text) => { answer += text }, destroy: () => {} }
    await route({ headers: { host: here, origin: app.own }, socket, url: `/terminal/stream?session=${early.id}` }, socket, Buffer.alloc(0))
    assert(answer.startsWith('HTTP/1.1 403 '), `${remoteAddress}: ${answer}`)
  }
})
await check('let in: the app\'s own page under either name, and a caller that names no origin', async () => {
  for (const [what, headers] of [
    ['127.0.0.1', { Host: here, Origin: app.own }],
    ['localhost', { Host: `localhost:${app.port}`, Origin: `http://localhost:${app.port}` }],
    ['a page that says so', { Host: here, 'Origin': app.own, 'Sec-Fetch-Site': 'same-origin' }],
    ['no origin', { Host: here }],
  ]) {
    const socket = connect(app.port, '127.0.0.1')
    let data = ''
    socket.on('data', (chunk) => { data += chunk.toString('latin1') })
    socket.write([...upgradeTo(`/terminal/stream?session=${early.id}`, headers), '', ''].join('\r\n'))
    await until(() => data.includes(secret), `${what}: ${JSON.stringify(data.slice(0, 80))}`)
    assert(data.startsWith('HTTP/1.1 101 '), what)
    socket.destroy()
  }
})
await check('an upgrade to anything but a WebSocket is not taken for one', async () => {
  const lines = upgradeTo(`/terminal/stream?session=${early.id}`, { Host: here }).map(line => line === 'Upgrade: websocket' ? 'Upgrade: h2c' : line)
  const { data } = await raw(app.port, lines)
  assert(data.startsWith('HTTP/1.1 400 ') && !data.includes(secret), JSON.stringify(data.slice(0, 80)))
})

console.log('== 6. heartbeat, and the end ==')
await check('a heartbeat every 15 seconds', async () => {
  await until(() => patient.heard.some(one => one.event === 'ping'), 'the heartbeat', 17_000 - (Date.now() - began) + 1000)
  return `after ${((Date.now() - began) / 1000).toFixed(1)} s`
})
await check('the terminals end their connections with themselves, and give the route back', async () => {
  const [socket, stream] = [await opened(app, early.id), await followEvents(app, early.id)]
  await app.dispose()
  await until(() => socket.closed && patient.closed, 'both to close')
  assert(socket.closed.code !== 4404, 'an ordinary drop, after which a client tries again')
  const { data } = await raw(app.port, upgradeTo(`/terminal/stream?session=${early.id}`, { Host: here }))
  same(data, '', 'an upgrade after that')
  stream.close()
})
await app.stop()
await check('after a restart the same id has another start stamp', async () => {
  const next = await startServer()
  const { id } = next.spawn()
  const client = await opened(next, id, 12)
  same(id, early.id, 'the id')
  assert(client.heard[0].createdAt > patient.heard[0].createdAt, 'the stamp')
  client.socket.terminate()
  await next.stop()
})

console.log(`\n${passes} passed, ${failures} failed, ${((Date.now() - began) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
