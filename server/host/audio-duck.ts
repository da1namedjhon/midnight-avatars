/**
 * Turning other programs down while the voice speaks: every OTHER program's sound
 * on the default speaker drops to a background level, and comes
 * back when it stops. Two routes, one native helper, no state that outlives the
 * app.
 *
 * ## The routes
 *
 * - `GET /audio/status` → `{ available, ducked, sessions }` — whether the
 *   helper is built, how many pids are currently held down, and the live
 *   session list. The list is cached for {@link STATUS_CACHE_MS} because the
 *   client polls this while a settings panel is open and each call is a process
 *   spawn.
 * - `POST /audio/duck`, body `{ active: boolean, level?: number, except?: string[] }`
 *   → `{ ducked }` or `{ restored }`. `active: true` ducks and (re)arms the
 *   hold; `active: false` puts every held session back where it was.
 *
 * A helper that is not built is `503 { available: false, error }` on both, not
 * a failure at the start: the app has to run on a PC where `audio-duck.exe` was
 * never compiled. A helper that fails at runtime is `502 { error }`, and a request
 * that did not come from this PC gets 403.
 *
 * ## Why a hold timer
 *
 * The client refcounts speech and heartbeats `active: true` every 15 s while it
 * lasts, so a browser that navigates away mid-utterance never sends the closing
 * `active: false`. {@link Config.holdMs} is that dead-man's switch — three
 * heartbeats of slack — and the end of the app is the other one. Without either,
 * the user's music would stay at 15 % until they found the mixer.
 *
 * ## Why the prior volume is remembered once
 *
 * Only the FIRST duck that touches a pid records its volume; a heartbeat that
 * re-ducks an already-held pid must not overwrite the remembered value with the
 * ducked one, or restoring would put the app back at the background level
 * forever. The same reason `duckTargets` skips sessions already at or below the
 * target: an app the user had turned down by hand is left alone.
 *
 * ## Why a native helper at all
 *
 * The volume of a single program can only be reached through Core Audio COM, for
 * which Windows has no command of its own. `native/audio-duck.cs` declares the
 * interop by hand and is built with the C# compiler that comes with Windows; this
 * module only ever spawns it argv-only with `windowsHide`, bounded by
 * {@link Config.timeoutMs}, and parses one line of JSON.
 *
 * @module host/audio-duck
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isLocalRequest } from './local-request.ts'
import { AUDIO_DUCK_PATH } from './places.ts'
import { scrubbedParentEnv } from './platform.ts'
import type { Context, WebRoute } from './platform.ts'
import z from './schema.ts'

export const name = 'audio-duck'

/** Required service: the HTTP carrier both audio routes are registered on. */
export const inject = ['webServer']

/** Where the helper lives and how long it may take. */
export interface Config {
  /** The built `audio-duck.exe`; its absence is reported, never thrown. */
  exe: string
  /** How long a duck survives without a heartbeat before it restores itself. */
  holdMs: number
  /** Budget for one helper spawn; a slower one is killed and answered 502. */
  timeoutMs: number
}

/** Dead-man's switch for a client that stopped heartbeating: three beats plus slack. */
export const AUDIO_DUCK_DEFAULT_HOLD_MS = 45000

/** Budget for one helper spawn. Enumerating a handful of sessions is milliseconds. */
export const AUDIO_DUCK_DEFAULT_TIMEOUT_MS = 3000

/** Background level used when a request names none. */
export const AUDIO_DUCK_DEFAULT_LEVEL = 0.15

/** How long `GET /audio/status` reuses one enumeration, in ms. */
export const STATUS_CACHE_MS = 2000

/** What a request is told that did not come from this PC. */
const NOT_LOCAL = 'audio-duck: only requests made on this PC are served'

/** Body ceiling on one `/audio/duck` request; the envelope is a few hundred bytes. */
export const DUCK_BODY_CAP = 64 * 1024

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  exe: z.string().min(1).default(AUDIO_DUCK_PATH)
    .description('Path to the built audio-duck.exe helper.'),
  holdMs: z.natural().min(1000).default(AUDIO_DUCK_DEFAULT_HOLD_MS)
    .description('How long a duck survives without a heartbeat before restoring itself.'),
  timeoutMs: z.natural().min(100).default(AUDIO_DUCK_DEFAULT_TIMEOUT_MS)
    .description('Budget for one audio-duck.exe spawn.'),
})

/** One audio session on the default render endpoint, as the helper reports it. */
export interface AudioSession {
  /** Owning process id; the helper never reports 0 (system sounds). */
  pid: number
  /** Image name of the owning process, or `?` once it has exited. */
  name: string
  /** Session master volume, 0..1. */
  volume: number
  muted: boolean
  /** Whether the session is currently rendering audio. */
  active: boolean
}

/** A status code and JSON body for a route to answer with. */
export interface RouteReply {
  status: number
  body: unknown
}

/** Options every helper spawn is made with; matches node's `execFile`. */
export interface HelperRunOptions {
  windowsHide: boolean
  timeout: number
  encoding: 'utf8'
}

/**
 * The helper spawn seam. Resolves with stdout; rejects on a non-zero exit, the
 * timeout, or a missing binary — the core never inspects the failure beyond
 * naming it in a 502.
 */
export type ExecFileFn = (file: string, args: readonly string[], options: HelperRunOptions) => Promise<string>

/** An opaque timer handle; the core only ever hands one straight back. */
export type DuckTimer = unknown

/** Everything the core reaches the outside world through, so it can be driven offline. */
export interface AudioDuckDeps {
  execFile: ExecFileFn
  /** Whether the helper binary is on disk; read once, at construction. */
  exists: (file: string) => boolean
  setTimeout: (handler: () => void, ms: number) => DuckTimer
  clearTimeout: (timer: DuckTimer) => void
  now: () => number
  warn: (message: string) => void
}

/** The two routes' logic, free of node's http types. */
export interface AudioDuckCore {
  status(): Promise<RouteReply>
  /** @param body - the parsed request body, or anything at all; a bad one is a 400. */
  duck(body: unknown): Promise<RouteReply>
  /** Restore every held session without waiting for it. */
  dispose(): void
}

/** A validated `/audio/duck` body. */
export interface DuckRequest {
  active: boolean
  /** Target background level, 0..1. */
  level: number
  /** Process names never ducked, as given; matching is case-insensitive. */
  except: string[]
}

/**
 * Clamp a requested level into 0..1.
 * @param value - the raw field off the request body.
 * @param fallback - used when the field is absent or not a finite number.
 * @returns a level safe to hand the helper.
 */
export function clampLevel(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(1, Math.max(0, value))
}

/**
 * Render a level as the helper's `set` argument. Four decimals is exactly what
 * `audio-duck.exe list` prints, so a volume read from it round-trips back
 * unchanged; `toFixed` is locale-independent, unlike a plain `String(level)`
 * would be for a future formatter.
 * @param level - a level, clamped here as well as at parse time.
 * @returns the decimal text for `<pid>=<level>`.
 */
export function formatLevel(level: number): string {
  return clampLevel(level, 0).toFixed(4)
}

/**
 * Validate one `/audio/duck` body.
 * @param body - the parsed JSON body.
 * @returns the request, or the message the 400 carries.
 */
export function parseDuckRequest(body: unknown): DuckRequest | { error: string } {
  const row = body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {}
  if (typeof row.active !== 'boolean') {
    return { error: 'audio-duck: expected { active: boolean, level?: number, except?: string[] }' }
  }
  return {
    active: row.active,
    level: clampLevel(row.level, AUDIO_DUCK_DEFAULT_LEVEL),
    except: Array.isArray(row.except) ? row.except.filter((entry): entry is string => typeof entry === 'string') : [],
  }
}

/**
 * The helper's `list` output as owned rows. Malformed entries are dropped
 * rather than failing the call — a session that vanished mid-enumeration is
 * not a reason to refuse to duck the rest.
 * @param stdout - one line of JSON from `audio-duck.exe list`.
 * @returns the sessions.
 * @throws when stdout is not JSON, or is JSON but not an array.
 */
export function parseSessions(stdout: string): AudioSession[] {
  const parsed: unknown = JSON.parse(stdout)
  if (!Array.isArray(parsed)) throw new Error('audio-duck: `list` did not answer a JSON array')
  const sessions: AudioSession[] = []
  for (const entry of parsed) {
    if (entry === null || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    if (typeof row.pid !== 'number' || !Number.isFinite(row.pid)) continue
    sessions.push({
      pid: row.pid,
      name: typeof row.name === 'string' ? row.name : '?',
      volume: typeof row.volume === 'number' && Number.isFinite(row.volume) ? row.volume : 0,
      muted: row.muted === true,
      active: row.active === true,
    })
  }
  return sessions
}

/**
 * Which sessions a duck should turn down. Silent (`!active`), system (`pid 0`),
 * excluded and already-quiet sessions are all left alone, and only the first
 * session of a pid is kept — a browser with two tabs playing is one process and
 * one `set` argument.
 * @param sessions - the helper's enumeration.
 * @param level - the target background level.
 * @param except - process names to skip, matched case-insensitively.
 * @returns one row per pid to duck, in enumeration order.
 */
export function duckTargets(
  sessions: readonly AudioSession[],
  level: number,
  except: readonly string[],
): AudioSession[] {
  const skip = new Set(except.map(entry => entry.toLowerCase()))
  const seen = new Set<number>()
  const targets: AudioSession[] = []
  for (const session of sessions) {
    if (!session.active || session.pid === 0) continue
    if (skip.has(session.name.toLowerCase())) continue
    if (session.volume <= level) continue
    if (seen.has(session.pid)) continue
    seen.add(session.pid)
    targets.push(session)
  }
  return targets
}

/**
 * The duck/restore state machine over an injected helper.
 *
 * Every mutation runs through one promise chain, so a heartbeat arriving while
 * a restore is still spawning cannot interleave with it and lose the prior
 * volumes. Reads (`status`) are outside the chain: they only ever report.
 * @param deps - the helper spawn, the timers, the clock and the log sink.
 * @param config - the validated helper path and budgets.
 * @returns the core the routes and the teardown drive.
 */
export function createAudioDuck(deps: AudioDuckDeps, config: Config): AudioDuckCore {
  const available = deps.exists(config.exe)
  if (!available) {
    deps.warn(`audio-duck: helper not built (${config.exe}) — /audio/status and /audio/duck answer 503 until it is`)
  }
  const unavailable = (): RouteReply => ({
    status: 503,
    body: { available: false, error: `audio-duck: helper not built (${config.exe})` },
  })

  /** pid → the master volume it had before the duck that first held it. */
  const held = new Map<number, number>()
  let holdTimer: DuckTimer | undefined
  let cache: { at: number; sessions: AudioSession[] } | undefined
  let chain: Promise<unknown> = Promise.resolve()

  const options = (): HelperRunOptions => ({ windowsHide: true, timeout: config.timeoutMs, encoding: 'utf8' })

  const setArgs = (levels: ReadonlyMap<number, number>): string[] =>
    ['set', ...[...levels].map(([pid, level]) => `${pid}=${formatLevel(level)}`)]

  const list = async (): Promise<AudioSession[]> => {
    const sessions = parseSessions(await deps.execFile(config.exe, ['list'], options()))
    cache = { at: deps.now(), sessions }
    return sessions
  }

  const applyLevels = async (levels: ReadonlyMap<number, number>): Promise<void> => {
    if (levels.size === 0) return
    const stdout = await deps.execFile(config.exe, setArgs(levels), options())
    const parsed: unknown = JSON.parse(stdout)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('audio-duck: `set` did not answer a JSON object')
    }
    // Volumes just moved; a status poll must re-enumerate rather than report
    // the levels this call replaced.
    cache = undefined
  }

  const clearHold = (): void => {
    if (holdTimer === undefined) return
    deps.clearTimeout(holdTimer)
    holdTimer = undefined
  }

  const restore = async (): Promise<number> => {
    clearHold()
    if (held.size === 0) return 0
    const levels = new Map(held)
    held.clear()
    try {
      await applyLevels(levels)
    } catch (error: unknown) {
      // Remember them again: a restore that forgot the prior volumes because
      // the helper hiccuped would strand every ducked app at the background
      // level with nothing left to put it back.
      for (const [pid, level] of levels) if (!held.has(pid)) held.set(pid, level)
      throw error
    }
    return levels.size
  }

  const engage = async (level: number, except: readonly string[]): Promise<number> => {
    const targets = duckTargets(await list(), level, except)
    const levels = new Map<number, number>()
    const added: number[] = []
    for (const target of targets) {
      if (!held.has(target.pid)) {
        held.set(target.pid, target.volume)
        added.push(target.pid)
      }
      levels.set(target.pid, level)
    }
    try {
      await applyLevels(levels)
    } catch (error: unknown) {
      for (const pid of added) held.delete(pid)
      throw error
    }
    clearHold()
    holdTimer = deps.setTimeout(() => {
      holdTimer = undefined
      void serialize(restore).catch((failure: unknown) => {
        deps.warn(`audio-duck: hold expiry restore failed — ${String(failure)}`)
      })
    }, config.holdMs)
    return held.size
  }

  /**
   * Run one mutation after every mutation already queued.
   * @param work - the mutation to start when the chain is free.
   * @returns what `work` settled with; a rejection is absorbed by the chain so
   * it neither blocks nor fails whatever queued behind it.
   */
  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = chain.then(work)
    chain = result.then(() => undefined, () => undefined)
    return result
  }

  const failed = (error: unknown): RouteReply => {
    const message = `audio-duck: helper failed — ${String(error)}`
    deps.warn(message)
    return { status: 502, body: { error: message } }
  }

  return {
    async status(): Promise<RouteReply> {
      if (!available) return unavailable()
      try {
        const fresh = cache !== undefined && deps.now() - cache.at < STATUS_CACHE_MS
          ? cache.sessions
          : await list()
        return { status: 200, body: { available: true, ducked: held.size, sessions: fresh } }
      } catch (error: unknown) {
        return failed(error)
      }
    },

    async duck(body: unknown): Promise<RouteReply> {
      if (!available) return unavailable()
      const request = parseDuckRequest(body)
      if ('error' in request) return { status: 400, body: { error: request.error } }
      try {
        if (request.active) {
          return { status: 200, body: { ducked: await serialize(() => engage(request.level, request.except)) } }
        }
        return { status: 200, body: { restored: await serialize(restore) } }
      } catch (error: unknown) {
        return failed(error)
      }
    },

    dispose(): void {
      clearHold()
      if (!available || held.size === 0) return
      const levels = new Map(held)
      held.clear()
      // Teardown cannot await — the process may be on its way out — so the
      // spawn is fired and only its failure is logged. The helper's own
      // timeout bounds it.
      void deps.execFile(config.exe, setArgs(levels), options()).then(
        () => undefined,
        (error: unknown) => { deps.warn(`audio-duck: restore on dispose failed — ${String(error)}`) },
      )
    },
  }
}

/** Write a JSON response body and end the request. */
function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * Read a request body, giving up on anything past `cap`. An oversized body
 * reads as empty, which {@link parseDuckRequest} answers with a 400 — the
 * envelope this route accepts is a few hundred bytes and nothing legitimate
 * comes close.
 */
function readBody(req: IncomingMessage, cap: number): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    let oversized = false
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > cap) {
        oversized = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => { resolvePromise(oversized ? '' : Buffer.concat(chunks).toString('utf8')) })
    req.on('error', reject)
  })
}

/** Parse a JSON body; an empty or unparsable body is `undefined`, which is a 400. */
function jsonBody(raw: string): unknown {
  if (raw === '') return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/**
 * Install the status and duck routes, and the teardown that undoes a duck the
 * client never closed.
 * @param ctx - context carrying the web server service.
 * @param config - the validated helper path and budgets.
 */
export function apply(ctx: Context, config: Config): void {
  const core = createAudioDuck({
    execFile: (file, args, runOptions) => new Promise<string>((resolvePromise, reject) => {
      execFile(file, args, { ...runOptions, env: scrubbedParentEnv() }, (error, stdout) => {
        if (error !== null) reject(error)
        else resolvePromise(stdout)
      })
    }),
    exists: file => existsSync(file),
    setTimeout: (handler, ms) => {
      const timer = setTimeout(handler, ms)
      timer.unref?.()
      return timer
    },
    clearTimeout: timer => { clearTimeout(timer as ReturnType<typeof setTimeout>) },
    now: () => Date.now(),
    warn: message => { ctx.logger.warn(message) },
  }, config)

  const statusHandler: WebRoute['handler'] = async (req, res) => {
    if (!isLocalRequest(req)) {
      sendJson(res, 403, { error: NOT_LOCAL })
      return
    }
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'audio-duck: use GET /audio/status' })
      return
    }
    const reply = await core.status()
    sendJson(res, reply.status, reply.body)
  }

  const duckHandler: WebRoute['handler'] = async (req, res) => {
    if (!isLocalRequest(req)) {
      sendJson(res, 403, { error: NOT_LOCAL })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'audio-duck: use POST /audio/duck' })
      return
    }
    const reply = await core.duck(jsonBody(await readBody(req, DUCK_BODY_CAP)))
    sendJson(res, reply.status, reply.body)
  }

  ctx.effect(() => () => { core.dispose() }, 'audio-duck: restore ducked sessions')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/audio/status',
    handler: statusHandler,
  }), 'audio-duck: /audio/status')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/audio/duck',
    handler: duckHandler,
  }), 'audio-duck: /audio/duck')

  ctx.logger.info(`audio-duck: helper ${config.exe}, hold ${config.holdMs}ms, spawn budget ${config.timeoutMs}ms`)
}
