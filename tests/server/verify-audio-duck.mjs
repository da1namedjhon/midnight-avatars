// Checks of `server/host/audio-duck.ts`, all of them offline: every export is
// driven directly, and the duck/restore state machine runs against a stubbed
// helper, a fake clock and fake timers.
//
// NOTHING HERE SPAWNS audio-duck.exe OR TOUCHES A REAL AUDIO SESSION. The
// helper's own behaviour is checked by hand with `audio-duck.exe list` and one
// set/restore round trip on a program you started yourself; these checks are only
// about what the server does with that output. apply() is driven with an exe path
// that does not exist, so the routes take the 503 branch and never spawn.
import { Readable } from 'node:stream'
import { AUDIO_DUCK_PATH } from '../../server/host/places.ts'

const EXE = 'C:\\Users\\me\\tools\\audio-duck.exe'
const MISSING_EXE = 'C:\\no such folder\\not-built.exe'

let failures = 0
let passes = 0
const check = (label, fn) => {
  try {
    fn()
    passes += 1
    console.log(`  PASS  ${label}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error?.message ?? error}`)
  }
}
const checkAsync = async (label, fn) => {
  try {
    await fn()
    passes += 1
    console.log(`  PASS  ${label}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error?.message ?? error}`)
  }
}
const assert = (cond, message) => { if (!cond) throw new Error(message) }
const same = (actual, expected, what) => {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  assert(a === b, `${what}: expected ${b}, got ${a}`)
}
/** Drain every pending microtask by crossing one macrotask boundary. */
const settle = () => new Promise(resolve => setImmediate(resolve))

// A stubbed helper. `script(args)` returns the stdout for one spawn, or an
// Error to reject with; every call is recorded so the suite can assert the
// exact argv the core built.
const stubHelper = (script) => {
  const calls = []
  const execFile = async (file, args, options) => {
    calls.push({ file, args: [...args], options })
    const reply = script([...args], calls.length)
    if (reply instanceof Error) throw reply
    return reply
  }
  return { calls, execFile, argvOf: i => calls[i].args }
}

// A clock the suite advances by hand, with timers that fire only when told.
const fakeClock = () => {
  let now = 1_000_000
  let nextId = 1
  const timers = new Map()
  return {
    now: () => now,
    advance: (ms) => { now += ms },
    pending: () => timers.size,
    setTimeout: (handler, ms) => {
      const id = nextId
      nextId += 1
      timers.set(id, { handler, at: now + ms })
      return id
    },
    clearTimeout: (id) => { timers.delete(id) },
    /** Fire every timer whose deadline has passed; returns how many ran. */
    fire: () => {
      const due = [...timers].filter(([, timer]) => timer.at <= now)
      for (const [id, timer] of due) {
        timers.delete(id)
        timer.handler()
      }
      return due.length
    },
  }
}

const session = (pid, name, volume, active = true, muted = false) => ({ pid, name, volume, muted, active })
const listOf = (...sessions) => JSON.stringify(sessions)

const duck = await import('../../server/host/audio-duck.ts')

console.log('== 1. the settings ==')
check('settings that are given are taken as they are', () => {
  const validated = new duck.Config({ exe: EXE, holdMs: 45000, timeoutMs: 3000 })
  same(
    [validated.exe, validated.holdMs, validated.timeoutMs],
    [EXE, 45000, 3000],
    'settings',
  )
})
check('an empty config takes every documented default', () => {
  const validated = new duck.Config({})
  same(
    [validated.exe, validated.holdMs, validated.timeoutMs],
    [AUDIO_DUCK_PATH, duck.AUDIO_DUCK_DEFAULT_HOLD_MS, duck.AUDIO_DUCK_DEFAULT_TIMEOUT_MS],
    'defaults',
  )
})
check('a sub-second holdMs is rejected: it would restore mid-utterance', () => {
  let thrown
  try { new duck.Config({ holdMs: 500 }) } catch (error) { thrown = error }
  assert(thrown !== undefined, 'expected a throw')
})
check('a timeoutMs under 100ms is rejected', () => {
  let thrown
  try { new duck.Config({ timeoutMs: 10 }) } catch (error) { thrown = error }
  assert(thrown !== undefined, 'expected a throw')
})

console.log('== 2. parseSessions ==')
check('a well-formed list is owned row by row', () => {
  const parsed = duck.parseSessions(listOf(session(1234, 'Spotify.exe', 1)))
  same(parsed, [{ pid: 1234, name: 'Spotify.exe', volume: 1, muted: false, active: true }], 'parsed')
})
check('malformed entries are dropped, not fatal', () => {
  const parsed = duck.parseSessions('[{"pid":"x"},null,7,{"pid":9}]')
  same(parsed, [{ pid: 9, name: '?', volume: 0, muted: false, active: false }], 'parsed')
})
check('JSON that is not an array throws', () => {
  let thrown
  try { duck.parseSessions('{"pid":1}') } catch (error) { thrown = error }
  assert(thrown !== undefined, 'expected a throw')
})
check('output that is not JSON throws', () => {
  let thrown
  try { duck.parseSessions('audio-duck: GetSessionEnumerator failed') } catch (error) { thrown = error }
  assert(thrown !== undefined, 'expected a throw')
})

console.log('== 3. level handling ==')
check('clampLevel bounds into 0..1 and falls back on non-numbers', () => {
  same(
    [duck.clampLevel(0.4, 0.15), duck.clampLevel(-3, 0.15), duck.clampLevel(9, 0.15), duck.clampLevel('x', 0.15), duck.clampLevel(NaN, 0.15)],
    [0.4, 0, 1, 0.15, 0.15],
    'clampLevel',
  )
})
check('formatLevel emits the four decimals audio-duck.exe list prints', () => {
  same([duck.formatLevel(0.15), duck.formatLevel(1), duck.formatLevel(0), duck.formatLevel(2)], ['0.1500', '1.0000', '0.0000', '1.0000'], 'formatLevel')
})

console.log('== 4. parseDuckRequest ==')
check('a body without a boolean active is a 400 message', () => {
  assert('error' in duck.parseDuckRequest({}), 'expected an error')
  assert('error' in duck.parseDuckRequest({ active: 'yes' }), 'expected an error')
  assert('error' in duck.parseDuckRequest(undefined), 'expected an error')
  assert('error' in duck.parseDuckRequest([{ active: true }]), 'expected an error')
})
check('active alone takes the default level and no exclusions', () => {
  same(duck.parseDuckRequest({ active: true }), { active: true, level: duck.AUDIO_DUCK_DEFAULT_LEVEL, except: [] }, 'request')
})
check('level is clamped and except keeps only strings', () => {
  same(
    duck.parseDuckRequest({ active: false, level: 4, except: ['msedge.exe', 7, null, 'Spotify.exe'] }),
    { active: false, level: 1, except: ['msedge.exe', 'Spotify.exe'] },
    'request',
  )
})

console.log('== 5. duckTargets ==')
const roster = [
  session(100, 'Spotify.exe', 0.8),
  session(200, 'msedge.exe', 1),
  session(300, 'chrome.exe', 0.9, false),
  session(0, 'System.exe', 1),
  session(400, 'quiet.exe', 0.15),
  session(500, 'low.exe', 0.05),
  session(100, 'Spotify.exe', 0.6),
]
check('except matches case-insensitively', () => {
  const pids = duck.duckTargets(roster, 0.15, ['MSEDGE.EXE']).map(target => target.pid)
  assert(!pids.includes(200), `expected 200 excluded, got ${JSON.stringify(pids)}`)
})
check('pid 0, inactive sessions and sessions already at or below the level are skipped', () => {
  const pids = duck.duckTargets(roster, 0.15, ['msedge.exe']).map(target => target.pid)
  same(pids, [100], 'targets')
})
check('a pid owning several sessions is targeted once, at its first reported volume', () => {
  const targets = duck.duckTargets(roster, 0.15, ['msedge.exe'])
  same(targets.map(target => [target.pid, target.volume]), [[100, 0.8]], 'targets')
})
check('an empty except list ducks everything else that qualifies', () => {
  same(duck.duckTargets(roster, 0.15, []).map(target => target.pid), [100, 200], 'targets')
})

console.log('== 6. a missing helper is 503 on both routes, warned once ==')
await checkAsync('status and duck answer 503 { available: false, error } and nothing is spawned', async () => {
  const helper = stubHelper(() => { throw new Error('must not spawn') })
  const warnings = []
  const core = duck.createAudioDuck({
    execFile: helper.execFile,
    exists: () => false,
    setTimeout: () => 0,
    clearTimeout: () => {},
    now: () => 0,
    warn: message => warnings.push(message),
  }, new duck.Config({ exe: MISSING_EXE }))
  const status = await core.status()
  const ducked = await core.duck({ active: true })
  assert(status.status === 503, `status ${status.status}`)
  assert(ducked.status === 503, `duck ${ducked.status}`)
  assert(status.body.available === false, JSON.stringify(status.body))
  assert(String(status.body.error).includes(MISSING_EXE), status.body.error)
  assert(String(ducked.body.error).includes(MISSING_EXE), ducked.body.error)
  assert(helper.calls.length === 0, `spawned ${helper.calls.length} times`)
  assert(warnings.length === 1, `warned ${warnings.length} times: ${JSON.stringify(warnings)}`)
  core.dispose()
  assert(helper.calls.length === 0, 'dispose spawned with no helper on disk')
})

// One live core plus its stubs, wired the way every remaining section wants it.
const liveCore = (script, config = {}) => {
  const helper = stubHelper(script)
  const clock = fakeClock()
  const warnings = []
  const core = duck.createAudioDuck({
    execFile: helper.execFile,
    exists: () => true,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
    warn: message => warnings.push(message),
  }, new duck.Config({ exe: EXE, ...config }))
  return { core, helper, clock, warnings }
}

console.log('== 7. duck, remember once, restore ==')
await checkAsync('active:true lists, then sets every target to the level', async () => {
  const { core, helper } = liveCore(args => (args[0] === 'list'
    ? listOf(session(100, 'Spotify.exe', 0.8), session(200, 'msedge.exe', 1))
    : '{"100":true}'))
  const reply = await core.duck({ active: true, level: 0.15, except: ['MSEDGE.EXE'] })
  same(reply, { status: 200, body: { ducked: 1 } }, 'reply')
  same(helper.argvOf(0), ['list'], 'first spawn')
  same(helper.argvOf(1), ['set', '100=0.1500'], 'second spawn')
  same(helper.calls[1].options, { windowsHide: true, timeout: 3000, encoding: 'utf8' }, 'spawn options')
})
await checkAsync('nothing to duck spawns no set at all', async () => {
  const { core, helper } = liveCore(() => listOf(session(100, 'Spotify.exe', 0.1)))
  same(await core.duck({ active: true, level: 0.15 }), { status: 200, body: { ducked: 0 } }, 'reply')
  assert(helper.calls.length === 1, `expected one spawn, got ${helper.calls.length}`)
})
await checkAsync('a repeat active:true never overwrites a prior volume already held', async () => {
  let volume = 0.8
  const { core, helper } = liveCore(args => (args[0] === 'list' ? listOf(session(100, 'Spotify.exe', volume)) : '{"100":true}'))
  await core.duck({ active: true, level: 0.15 })
  volume = 0.15
  // A second duck at a lower level makes pid 100 a target AGAIN; the prior
  // volume must still be the 0.8 it had before the first duck, never 0.15.
  await core.duck({ active: true, level: 0.05 })
  same(helper.argvOf(3), ['set', '100=0.0500'], 'second duck')
  const restored = await core.duck({ active: false })
  same(restored, { status: 200, body: { restored: 1 } }, 'restore reply')
  same(helper.argvOf(4), ['set', '100=0.8000'], 'restore spawn')
})
await checkAsync('active:false restores exactly the prior values and clears the hold', async () => {
  const { core, helper, clock } = liveCore(args => (args[0] === 'list'
    ? listOf(session(100, 'a.exe', 0.8), session(200, 'b.exe', 0.35))
    : '{"100":true,"200":true}'))
  await core.duck({ active: true, level: 0.15 })
  assert(clock.pending() === 1, 'expected the hold timer armed')
  same(await core.duck({ active: false }), { status: 200, body: { restored: 2 } }, 'reply')
  same(helper.argvOf(2), ['set', '100=0.8000', '200=0.3500'], 'restore spawn')
  assert(clock.pending() === 0, 'expected the hold timer cleared')
  same(await core.duck({ active: false }), { status: 200, body: { restored: 0 } }, 'second restore is a no-op')
  assert(helper.calls.length === 3, `expected no further spawn, got ${helper.calls.length}`)
})

console.log('== 8. the hold timer is the dead-man\'s switch ==')
await checkAsync('the hold expiring restores everything held', async () => {
  const { core, helper, clock } = liveCore(args => (args[0] === 'list' ? listOf(session(100, 'a.exe', 0.9)) : '{"100":true}'))
  await core.duck({ active: true, level: 0.15 })
  clock.advance(44999)
  assert(clock.fire() === 0, 'fired before the hold elapsed')
  clock.advance(2)
  assert(clock.fire() === 1, 'the hold did not fire')
  await settle()
  same(helper.argvOf(2), ['set', '100=0.9000'], 'expiry restore')
  const status = await core.status()
  assert(status.body.ducked === 0, `ducked ${status.body.ducked}`)
})
await checkAsync('a heartbeat re-arms the hold instead of stacking timers', async () => {
  const { core, clock } = liveCore(args => (args[0] === 'list' ? listOf(session(100, 'a.exe', 0.9)) : '{"100":true}'))
  await core.duck({ active: true, level: 0.15 })
  clock.advance(30000)
  await core.duck({ active: true, level: 0.15 })
  assert(clock.pending() === 1, `expected one timer, got ${clock.pending()}`)
  clock.advance(20000)
  assert(clock.fire() === 0, 'the re-armed hold fired on the original deadline')
  await settle()
})

console.log('== 9. dispose ==')
await checkAsync('dispose fires the restore without awaiting it and clears the hold', async () => {
  const { core, helper, clock } = liveCore(args => (args[0] === 'list' ? listOf(session(100, 'a.exe', 0.7)) : '{"100":true}'))
  await core.duck({ active: true, level: 0.15 })
  core.dispose()
  assert(clock.pending() === 0, 'expected the hold timer cleared')
  same(helper.argvOf(2), ['set', '100=0.7000'], 'dispose restore')
  await settle()
  const status = await core.status()
  assert(status.body.ducked === 0, `ducked ${status.body.ducked}`)
})
await checkAsync('dispose with nothing held spawns nothing', async () => {
  const { core, helper } = liveCore(() => listOf(session(100, 'a.exe', 0.1)))
  await core.duck({ active: true, level: 0.15 })
  core.dispose()
  assert(helper.calls.length === 1, `expected one spawn, got ${helper.calls.length}`)
})

console.log('== 10. a failing helper is 502, a bad body is 400 ==')
await checkAsync('a rejected spawn answers 502 { error } and is warned', async () => {
  const { core, warnings } = liveCore(() => new Error('spawn ENOENT'))
  const reply = await core.duck({ active: true, level: 0.15 })
  assert(reply.status === 502, `status ${reply.status}`)
  assert(String(reply.body.error).includes('spawn ENOENT'), reply.body.error)
  assert(warnings.length === 1, JSON.stringify(warnings))
  const status = await core.status()
  assert(status.status === 502, `status route ${status.status}`)
})
await checkAsync('stdout that is not JSON answers 502 and holds nothing', async () => {
  const { core } = liveCore(() => 'audio-duck: GetDefaultAudioEndpoint failed, HRESULT 0x80070490')
  const reply = await core.duck({ active: true, level: 0.15 })
  assert(reply.status === 502, `status ${reply.status}`)
})
await checkAsync('a failed restore keeps the prior volumes for the next attempt', async () => {
  let failNext = false
  const { core, helper } = liveCore(args => {
    if (args[0] === 'list') return listOf(session(100, 'a.exe', 0.6))
    if (failNext) { failNext = false; return new Error('helper timed out') }
    return '{"100":true}'
  })
  await core.duck({ active: true, level: 0.15 })
  failNext = true
  assert((await core.duck({ active: false })).status === 502, 'expected a 502')
  same(await core.duck({ active: false }), { status: 200, body: { restored: 1 } }, 'retry')
  same(helper.argvOf(3), ['set', '100=0.6000'], 'retried restore')
})
await checkAsync('a body without active is 400 and never spawns', async () => {
  const { core, helper } = liveCore(() => listOf())
  const reply = await core.duck({ level: 0.15 })
  assert(reply.status === 400, `status ${reply.status}`)
  assert(String(reply.body.error).includes('active: boolean'), reply.body.error)
  assert(helper.calls.length === 0, `spawned ${helper.calls.length} times`)
})

console.log('== 11. the status cache ==')
await checkAsync('two status calls inside the cache window share one enumeration', async () => {
  const { core, helper, clock } = liveCore(() => listOf(session(100, 'a.exe', 0.9)))
  const first = await core.status()
  same(first.body, { available: true, ducked: 0, sessions: [{ pid: 100, name: 'a.exe', volume: 0.9, muted: false, active: true }] }, 'body')
  clock.advance(duck.STATUS_CACHE_MS - 1)
  await core.status()
  assert(helper.calls.length === 1, `expected one spawn, got ${helper.calls.length}`)
  clock.advance(2)
  await core.status()
  assert(helper.calls.length === 2, `expected a re-enumeration, got ${helper.calls.length}`)
})
await checkAsync('a set invalidates the cache, so status never reports the volumes it replaced', async () => {
  const { core, helper, clock } = liveCore(args => (args[0] === 'list' ? listOf(session(100, 'a.exe', 0.9)) : '{"100":true}'))
  await core.status()
  await core.duck({ active: true, level: 0.15 })
  assert(helper.calls.length === 3, `expected list, list, set; got ${JSON.stringify(helper.calls.map(call => call.args))}`)
  clock.advance(1)
  await core.status()
  assert(helper.calls.length === 4, `expected a fresh enumeration after the set, got ${helper.calls.length}`)
})

console.log('== 12. overlapping posts are serialized ==')
await checkAsync('a restore queued behind a duck never interleaves with it', async () => {
  const gates = []
  const helper = stubHelper(args => args)
  const clock = fakeClock()
  const order = []
  const core = duck.createAudioDuck({
    execFile: async (file, args) => {
      order.push(`start:${args.join(' ')}`)
      await new Promise(resolve => { gates.push(resolve) })
      order.push(`end:${args.join(' ')}`)
      return args[0] === 'list' ? listOf(session(100, 'a.exe', 0.9)) : '{"100":true}'
    },
    exists: () => true,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
    warn: () => {},
  }, new duck.Config({ exe: EXE }))
  const ducking = core.duck({ active: true, level: 0.15 })
  const restoring = core.duck({ active: false })
  // Release the spawns one at a time; the restore must not have started a
  // single one until the duck's list AND set have both finished.
  for (let i = 0; i < 4; i += 1) {
    await settle()
    const release = gates.shift()
    if (release !== undefined) release()
  }
  await settle()
  same(await ducking, { status: 200, body: { ducked: 1 } }, 'duck reply')
  same(await restoring, { status: 200, body: { restored: 1 } }, 'restore reply')
  same(order, ['start:list', 'end:list', 'start:set 100=0.1500', 'end:set 100=0.1500', 'start:set 100=0.9000', 'end:set 100=0.9000'], 'spawn order')
  assert(helper.calls.length === 0, 'unused stub')
})

console.log('== 13. apply() registers both routes ==')
const stubContext = () => {
  const routes = new Map()
  const disposers = []
  const logs = []
  const ctx = {
    logger: {
      info: message => { logs.push(message) },
      warn: message => { logs.push(message) },
      error: message => { logs.push(message) },
      debug: () => {},
    },
    effect: (factory) => { disposers.push(factory()) },
    webServer: {
      register: (route) => {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
  }
  return { ctx, routes, logs, dispose: () => { for (const disposer of disposers.reverse()) disposer() } }
}
const fakeRequest = (method, url, body, headers = {}) => {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  request.method = method
  request.url = url
  // What Node says of a request from a page of the app on this PC.
  request.headers = { host: '127.0.0.1:3080', ...headers }
  request.socket = { remoteAddress: '127.0.0.1' }
  return request
}
const fakeResponse = () => {
  const chunks = []
  const captured = { status: 0, headers: {} }
  captured.writeHead = (status, headers) => { captured.status = status; captured.headers = headers ?? {} }
  captured.end = (chunk) => { if (chunk !== undefined) chunks.push(Buffer.from(chunk)) }
  captured.json = () => JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return captured
}
const call = async (routes, path, request) => {
  const route = routes.get(path)
  assert(route !== undefined, `no route registered at ${path}`)
  const response = fakeResponse()
  await route.handler(request, response)
  return response
}

// The exe does not exist, so both routes take the 503 branch and apply() never
// spawns anything on the machine running this suite.
const applied = stubContext()
duck.apply(applied.ctx, new duck.Config({ exe: MISSING_EXE }))
check('both routes are registered as exact paths', () => {
  same([...applied.routes.keys()].sort(), ['/audio/duck', '/audio/status'], 'routes')
  for (const route of applied.routes.values()) assert(route.kind === 'exact', route.kind)
})
await checkAsync('GET /audio/status answers the 503 envelope as JSON', async () => {
  const response = await call(applied.routes, '/audio/status', fakeRequest('GET', '/audio/status'))
  assert(response.status === 503, `status ${response.status}`)
  assert(response.headers['Content-Type'] === 'application/json', JSON.stringify(response.headers))
  assert(response.json().available === false, JSON.stringify(response.json()))
})
await checkAsync('POST /audio/status is 405', async () => {
  const response = await call(applied.routes, '/audio/status', fakeRequest('POST', '/audio/status', '{}'))
  assert(response.status === 405, `status ${response.status}`)
  assert(String(response.json().error).includes('GET /audio/status'), response.json().error)
})
await checkAsync('GET /audio/duck is 405', async () => {
  const response = await call(applied.routes, '/audio/duck', fakeRequest('GET', '/audio/duck'))
  assert(response.status === 405, `status ${response.status}`)
  assert(String(response.json().error).includes('POST /audio/duck'), response.json().error)
})
await checkAsync('POST /audio/duck reads the body and answers the 503 envelope', async () => {
  const response = await call(applied.routes, '/audio/duck', fakeRequest('POST', '/audio/duck', '{"active":true,"level":0.15}'))
  assert(response.status === 503, `status ${response.status}`)
  assert(String(response.json().error).includes(MISSING_EXE), response.json().error)
})
check('apply() logs the helper it was pointed at, and warns once that it is absent', () => {
  assert(applied.logs.some(line => line.includes(MISSING_EXE) && line.includes('503')), JSON.stringify(applied.logs))
  assert(applied.logs.some(line => line.includes('hold 45000ms')), JSON.stringify(applied.logs))
})
await checkAsync('a request that another site sent, or that came through a proxy, is 403 on both routes', async () => {
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'http://elsewhere.example' }, { host: 'elsewhere.example' }, { 'x-forwarded-for': '10.0.0.7' }]) {
    const responses = [
      await call(applied.routes, '/audio/status', fakeRequest('GET', '/audio/status', undefined, headers)),
      await call(applied.routes, '/audio/duck', fakeRequest('POST', '/audio/duck', '{"active":true}', headers)),
    ]
    same(responses.map(response => response.status), [403, 403], JSON.stringify(headers))
  }
})
check('stopping it takes both routes off again and does not throw', () => {
  applied.dispose()
  assert(applied.routes.size === 0, `${applied.routes.size} routes left`)
})

console.log(`\n${passes} passed, ${failures} failed`)
if (failures > 0) {
  console.log('CHECKS FAILED')
  process.exit(1)
}
console.log('ALL CHECKS PASSED')
