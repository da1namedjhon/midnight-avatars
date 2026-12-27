// What the checks of the talk share, all of it offline: `voice-agent.ts` behind
// a real loopback HTTP server, and a fake of the `claude -p` process that speaks
// the stream-json protocol as Claude Code 2.1.355 does.
import { writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
// First of all, because it chooses the home folder.
import { divertLookups, isWsl, ON, scriptOf, SRC, temp, WAY_CONFIG, WORK } from './claude-way.mjs'

export { SRC, temp }
console.log(`(Claude Code ${isWsl ? 'in WSL' : 'on Windows'})`)
divertLookups()
export const voiceAgent = await import(`${SRC}/talk/voice-agent.ts`)

/** What {@link check} has counted. */
export const tally = { passes: 0, failures: 0 }
export const check = async (label, fn) => {
  try {
    await fn()
    tally.passes += 1
    console.log(`  PASS  ${label}`)
  } catch (error) {
    tally.failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error}`)
  }
}
export const assert = (cond, message) => { if (!cond) throw new Error(message ?? 'assertion failed') }
export const same = (actual, expected, what = '') => {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
  assert(a === b, `${what}\n          got  ${a}\n          want ${b}`)
}
/** Poll until `read` gives a truthy value; the fakes answer within a few ms. */
export const until = async (label, read, ms = 2000) => {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(3)
  }
}

/** One fake CLI process behind a subprocess handle. */
export class FakeCli {
  constructor(spec) {
    this.script = scriptOf(spec)
    /** The folder it was started in. */
    this.cwd = isWsl ? spec.argv[spec.argv.indexOf('--cd') + 1] : spec.cwd
    this.kind = this.script.includes('--no-session-persistence') ? 'front' : isWsl && this.script.startsWith('p=') ? 'reaper' : 'worker'
    this.received = []
    this.stubborn = false
    this.exited = false
    this.terminated = false
    this.stdin = new PassThrough()
    this.stdout = new PassThrough()
    this.done = new Promise((resolve) => { this.resolveDone = resolve })
    let buffer = ''
    this.stdin.setEncoding('utf8')
    this.stdin.on('data', (chunk) => {
      buffer += chunk
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const message = JSON.parse(buffer.slice(0, at))
        buffer = buffer.slice(at + 1)
        this.received.push(message)
        this.onMessage?.(message)
      }
    })
    this.stdin.on('end', () => { if (!this.stubborn) this.exit(0) })
    this.handle = {
      pid: isWsl ? 1 : 4242,
      stdin: this.stdin,
      stdout: this.stdout,
      collected: { stderr: { readFrom: () => ({ text: this.stderr ?? '' }) } },
      done: this.done,
      terminate: () => { this.terminated = true; this.exit(null) },
    }
    if (this.kind === 'reaper') this.exit(0)
    else if (isWsl) this.emit({ type: 'host_pid', pid: 4242 })
  }

  emit(message) { if (!this.exited) this.stdout.write(`${JSON.stringify(message)}\n`) }

  exit(exitCode) {
    if (this.exited) return
    this.exited = true
    this.stdout.end()
    this.resolveDone({ exitCode, signal: null })
  }

  get users() { return this.received.filter(message => message.type === 'user') }
  requests(subtype) { return this.received.filter(message => message.type === 'control_request' && message.request.subtype === subtype) }
  answers() { return this.received.filter(message => message.type === 'control_response').map(message => message.response) }
}

/** The front fake: text and turn ends on command, interrupts obeyed like the CLI does. */
export const playFront = (front) => {
  let running = false
  front.onMessage = (message) => {
    if (message.type === 'user') running = true
    if (message.type !== 'control_request' || front.deaf) return
    front.emit({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } })
    if (running) front.finish({ subtype: 'error_during_execution', is_error: true })
  }
  front.text = (...deltas) => { for (const text of deltas) front.emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }) }
  front.finish = (extra = {}) => { running = false; front.emit({ type: 'result', subtype: 'success', is_error: false, result: '', ...extra }) }
  /**
   * A message with its tokens, as Claude Code 2.1.355 prints one: running totals at its start, again with its block, and at its end, where
   * alone all that was written is in them. The counts are what was read, written, and what the cache had and took.
   */
  front.message = (id, model, [input, output, cacheRead, cacheWrite], text) => {
    const usage = written => ({ input_tokens: input, output_tokens: written, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite })
    const event = (type, more = {}) => { front.emit({ type: 'stream_event', event: { type, ...more } }) }
    event('message_start', { message: { id, model, usage: usage(2) } })
    front.text(text)
    front.emit({ type: 'assistant', message: { id, model, usage: usage(2), stop_reason: null, content: [{ type: 'text', text }] } })
    const end = (stop_reason, written) => { event('message_delta', { delta: { stop_reason }, usage: usage(written) }); event('message_stop') }
    return { end: (why = 'end_turn') => { end(why, output) }, cutOff: () => { end(null, 2) } }
  }
  front.reply = (...deltas) => { front.text(...deltas); front.finish() }
  return front
}
/** The session a worker's command line has it go on with, the one it begins, and whether that is a copy. */
export const sessionOf = ({ script }) => ({
  resumed: /--resume (\S+)/.exec(script)?.[1], created: /--session-id (\S+)/.exec(script)?.[1], isCopy: script.includes('--fork-session'),
})
/** The worker fake: accepts tasks as the CLI does, and ends turns on command. `newSession` names a session that the command line does not. */
export const playWorker = (worker, newSession = 'sess-1') => {
  let running = false
  const { resumed, created } = sessionOf(worker)
  worker.session = created ?? resumed ?? newSession
  worker.begin = () => {
    running = true
    worker.emit({ type: 'system', subtype: 'init', session_id: worker.session, model: /--model (\S+)/.exec(worker.script)?.[1] ?? 'claude-own-default' })
  }
  worker.onMessage = (message) => {
    if (message.type === 'user' && worker.refuses) {
      // It has no such session: it says so without an `init` line, and ends.
      worker.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${resumed}`] })
      if (worker.refuses !== 'and stays') worker.exit(1)
      return
    }
    if (message.type === 'user' && !worker.slow) {
      if (!running) worker.begin()
      worker.emit({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message })
    }
    if (message.type === 'control_request' && message.request.subtype === 'interrupt') {
      worker.emit({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } })
      if (running) worker.finish('', { subtype: 'error_during_execution', is_error: true })
    }
    if (message.type === 'control_request' && message.request.subtype === 'cancel_async_message') {
      worker.emit({ type: 'command_lifecycle', command_uuid: message.request.message_uuid, state: 'cancelled' })
    }
  }
  worker.tool = (name, input) => { worker.emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } }) }
  worker.says = (text, extra = {}) => { worker.emit({ type: 'assistant', message: { content: [{ type: 'text', text }] }, ...extra }) }
  worker.output = (content, extra = {}) => { worker.emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content, ...extra }] } }) }
  worker.ask = (id, tool_name, input) => { worker.emit({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name, input } }) }
  worker.finish = (result, extra = {}) => { running = false; worker.emit({ type: 'result', subtype: 'success', is_error: false, result, ...extra }) }
  return worker
}

/** Have a file say that Claude Code has started in its terminal in the folder of the work, so that it needs no terminal there any more. */
export const noteFolder = (path, folder = WORK) => {
  writeFileSync(path, JSON.stringify({ started: [{ folder, on: ON, at: '2020-12-22T00:00:00.000Z' }] }))
  return path
}

let rigs = 0
/** Short waits, and the worker without a terminal, which most checks drive, in a folder it may work in. */
export const FAST = { ...WAY_CONFIG, workerView: 'log', foldersPath: noteFolder(join(temp, 'folders.json')), frontCwd: temp, modelsPath: join(temp, 'no-choices.json'), stopGraceMs: 60, turnTimeoutMs: 1500, newsHoldMs: 80, approvalMinDelayMs: 60, activityIntervalMs: 60 }

/** A short program that has printed something and ended. */
export const over = text => ({
  pid: 3, collected: { stdout: { readFrom: () => ({ text }) } }, done: Promise.resolve({ exitCode: 0, signal: null }), terminate: () => {},
})
/**
 * `voice-agent.ts` behind a real HTTP server, with a client for its routes. `spawnOther`
 * may take a spawn that is no `claude -p`. `claude` says how things stand with Claude Code:
 * `look` gives what a lookup of a conversation in WSL prints, or a promise of it;
 * `newSession` names the session of a worker that begins one; `onWorker` gets
 * every worker process before it is given anything. With `isReal` nothing is made up,
 * and `spawnOther` starts all programs. `config` of what it gives are the settings, which the app changes while it runs, and `takenBack` how often
 * the talk has had the app forget that the folder is trusted.
 */
export const rig = async (overrides = {}, spawnOther = undefined, claude = {}) => {
  const routes = new Map()
  const disposers = []
  const spawned = []
  /** The conversations that were looked up. */
  const lookups = []
  const logs = []
  const log = (line) => { logs.push(line) }
  /** A lookup of a conversation, as the program that does it in WSL. */
  const lookUp = (id, signal) => {
    lookups.push(id)
    const printed = claude.look?.(id) ?? 'conversation free\n'
    if (typeof printed === 'string') return over(printed)
    let text = ''
    const aborted = new Promise((resolve) => { signal?.addEventListener('abort', () => { resolve() }) })
    const done = Promise.race([printed.then((answer) => { text = answer }), aborted]).then(() => ({ exitCode: 0, signal: null }))
    return { ...over(''), collected: { stdout: { readFrom: () => ({ text }) } }, done }
  }
  const config = new voiceAgent.Config({ ...FAST, conversationPath: join(temp, `conversation-of-rig-${rigs += 1}.json`), ...overrides })
  let takenBack = 0
  voiceAgent.apply({
    logger: { info: log, warn: log, error: log },
    effect: (factory) => { disposers.push(factory()) },
    webServer: { register: (route) => { routes.set(route.path, route); return () => { routes.delete(route.path) } } },
    subprocess: {
      spawn: (spec) => {
        const other = spawnOther?.(spec)
        if (other !== undefined) return other
        if (spec.argv.some(arg => arg.includes('CLAUDE_CONFIG_DIR'))) return lookUp(spec.argv.at(-1), spec.signal)
        // Nothing runs that came from a fake.
        if (spec.argv[0].endsWith('powershell.exe')) return over('')
        const fake = new FakeCli(spec)
        if (fake.kind === 'front') playFront(fake)
        if (fake.kind === 'worker') {
          playWorker(fake, claude.newSession)
          claude.onWorker?.(fake)
        }
        spawned.push(fake)
        return fake.handle
      },
      // On Windows these are no programs; see `divertLookups`. What a lookup says there is what the script in WSL would print.
      ...claude.isReal ? {} : {
        lookUp: async (id, signal) => {
          const { done, collected } = lookUp(id, signal)
          await done
          return /^conversation (free|held|missing)$/m.exec(collected.stdout.readFrom(0).text)?.[1] ?? 'unknown'
        },
        forget: async (id) => { claude.onForget?.(id) },
      },
    },
  }, config, () => { takenBack += 1 })
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname
    const route = routes.get(path) ?? [...routes.values()].find(entry => entry.kind === 'prefix' && path.startsWith(`${entry.path}/`))
    if (route === undefined) { res.writeHead(404); res.end('{}'); return }
    Promise.resolve(route.handler(req, res)).catch((error) => { console.log('  handler threw', error); res.destroy() })
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address()
  const send = (method, path, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks = []
      res.on('data', (chunk) => { chunks.push(chunk) })
      res.on('end', () => {
        const raw = Buffer.concat(chunks)
        resolve({ status: res.statusCode, headers: res.headers, raw, json: () => JSON.parse(raw.toString('utf8')) })
      })
    })
    req.on('error', reject)
    req.end(body)
  })
  const self = {
    routes, spawned, lookups, logs, send, port, config, takenBack: () => takenBack,
    post: (path, body, headers) => send('POST', path, { body: typeof body === 'string' ? body : JSON.stringify(body), headers }),
    kind: name => spawned.filter(fake => fake.kind === name),
    /** Open the event stream; the returned list grows as events arrive. */
    listen: session => new Promise((resolve, reject) => {
      const events = []
      const req = httpRequest({ host: '127.0.0.1', port, path: `/voice-agent/stream?session=${session}`, agent: false }, (res) => {
        let buffer = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          buffer += chunk
          for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
            const name = /^event: (.+)$/m.exec(buffer.slice(0, at))?.[1]
            // When it came is no part of it, so that a check can compare the whole.
            if (name !== undefined) events.push(Object.defineProperty({ event: name, ...JSON.parse(/^data: (.+)$/m.exec(buffer.slice(0, at))[1]) }, 'cameAt', { value: Date.now() }))
            buffer = buffer.slice(at + 2)
          }
        })
        res.on('close', () => { events.closed = true })
        events.of = name => events.filter(entry => entry.event === name)
        events.said = turn => events.filter(entry => entry.event === 'sentence' && (turn === undefined || entry.turn === turn)).map(entry => entry.text)
        events.status = res.statusCode
        events.close = () => { req.destroy() }
        events.response = res
        resolve(events)
      })
      req.on('error', (error) => { if (!req.destroyed) reject(error) })
      req.end()
    }),
    dispose: async () => {
      for (const disposer of disposers.splice(0).reverse()) await disposer()
      server.closeAllConnections()
      server.close()
    },
  }
  return self
}
/** The header in which a page says that it has played all that has come, each turn as soon as it came. A turn is told once. */
export const playedAll = (events) => {
  events.played ??= new Set()
  const lines = events.of('sentence').filter(({ turn }) => !events.played.has(turn) && events.played.add(turn)).map(({ turn, cameAt }) => ({ kind: 'sound', turn, ago: Date.now() - cameAt }))
  return { 'x-voice-record': JSON.stringify({ lines }) }
}
/** A started session with a connected client. `claude` is as for {@link rig}, and `start` the body of the request that starts it. */
export const conversation = async (overrides, spawnOther, claude, start = {}) => {
  const r = await rig(overrides, spawnOther, claude)
  const { session } = (await r.post('/voice-agent/start', start)).json()
  const events = await r.listen(session)
  const [front] = r.kind('front')
  /** What the page has seen of the turns and tells with its next words, as `{ kind, turn, at }`. */
  const seen = []
  const tells = (kind, turn) => { seen.push({ kind, turn, at: Date.now() }) }
  const told = () => ({ 'x-voice-record': JSON.stringify({ lines: seen.splice(0).map(({ at, ...line }) => ({ ...line, ago: Date.now() - at })) }) })
  const say = async (text, heard) => (await r.post('/voice-agent/say', { session, text, ...(heard === undefined ? {} : { heard }) }, told())).json().turn
  /** Hand a task over and return the running worker. */
  const work = async (task = 'do the thing') => {
    const before = front.users.length
    await say('do the thing')
    await until('the say to reach the model', () => front.users.length > before)
    front.reply(`On it. <task>${task}</task>`)
    return until('the worker', () => r.kind('worker').find(fake => !fake.exited && fake.users.length > 0))
  }
  /** The next announcement of a permission that the host sends, from the event with this number on. */
  const announcement = (from = events.length) =>
    until('the announcement', () => events.slice(from).find(({ event, text }) => event === 'sentence' && text.startsWith('Claude Code wants to ')))
  /** Raise a permission and have it heard to its end. Returns the turn in which it was announced. */
  const askPermission = async (worker, id = 'p1', command = 'rm -rf build') => {
    const from = events.length
    worker.ask(id, 'Bash', { command })
    const { turn } = await announcement(from)
    tells('sound', turn)
    return turn
  }
  return { ...r, session, events, front, say, work, askPermission, announcement, tells, told }
}
export const last = list => list.at(-1)
/** What a message says, without the number the host puts before a task of the worker's. */
export const content = message => typeof message.message.content === 'string' ? message.message.content.replace(/^\[voice task \d+\] /, '') : message.message.content
