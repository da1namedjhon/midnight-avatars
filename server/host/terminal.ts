/**
 * The terminal that the talk's Claude Code runs in, for the page to show and to type into.
 *
 * It is a real terminal, a pseudoconsole of Windows. A program behind plain pipes sees that nobody is looking: it draws
 * nothing, uses no colours and asks no questions. The terminal lives here and not in the page, so closing or reloading the
 * page does not end the program, and a page that comes back goes on where it was.
 *
 * Terminals are started through `hosted-terminals.ts` alone, never by a request: no route here starts a program. What a page
 * types goes to whoever started the terminal, who passes it on. Only they end it, and then it is gone from here.
 *
 * ## What a page gets
 *
 * `GET /terminal/stream` passes on what the program prints exactly as it came, because the page draws it with a real terminal
 * emulator (xterm.js), which needs every control character. It comes over a WebSocket or as server-sent events, with the same
 * content under the same rules ({@link RawEvent}). The page takes the WebSocket: a browser opens six connections to one host
 * for all its tabs together, and an event stream keeps one of them for as long as it is open. The event stream is for a server
 * that has no WebSockets, and for scripts; `/terminal/sessions` says `socket: true` where there are WebSockets, because a page is
 * not told why one did not open. A WebSocket carries output only. Everything a page sends is a POST.
 *
 * The last {@link RAW_CAP} characters are kept. A page that lost its connection names the place it had come to and gets what
 * followed; when that is not kept any more it is told to clear its screen, and gets all there is.
 *
 * In an event stream the output is written as JSON: it is full of line ends, which would end the event early.
 *
 * A page that reads more slowly than the program prints is dropped rather than its output being held in memory without a
 * limit. It comes back at the place it had come to.
 *
 * A page that comes when the beginning is no longer kept misses the modes that a full-screen program has set there, and most of
 * the screen it has drawn. So while such a program is on the alternate screen, its modes are sent first and it is made to draw
 * everything again, by making the terminal a column narrower for a moment. Any other program is never resized for that.
 *
 * ## Who is let in
 *
 * Every route answers 403 to a request that did not come straight from this PC ({@link isLocalRequest}), before it does anything
 * else. A browser lets any site open a WebSocket to any host, so one of those must also come from the app's own page
 * ({@link isOwnPage}); it is refused before the protocol is agreed.
 *
 * Routes:
 *  - `GET  /terminal/sessions` -> `{ sessions, socket }`
 *  - `GET  /terminal/stream?session=&offset=` -> the output, as server-sent events, or over a WebSocket when asked to upgrade
 *  - `POST /terminal/input` `{ session, data }` -> `{ ok }`: the bytes a keyboard or a mouse would send
 *  - `POST /terminal/resize` `{ session, rows, cols }` -> `{ ok }`
 *
 * @module host/terminal
 */
import { createRequire } from 'node:module'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex, Writable } from 'node:stream'
import { provideTerminals } from './hosted-terminals.ts'
import type { HostedTerminal, HostedTerminalOptions, TerminalSize } from './hosted-terminals.ts'
import { isLocalRequest } from './local-request.ts'
import { scrubbedParentEnv } from './platform.ts'
import type { Context, WebRoute } from './platform.ts'
import z from './schema.ts'
import { ModeTracker } from './terminal-modes.ts'

export const name = 'terminal'

/** Required services: the web server only. The terminals come from node-pty, not from `ctx.subprocess`, which starts programs behind pipes. */
export const inject = ['webServer']

/** Nothing about it can be set. */
export type Config = object

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({})

/** Loads what is not needed before the first terminal, or the first WebSocket. */
const load = createRequire(import.meta.url)

/** One listener on a node-pty terminal. */
interface PtyDisposable {
  dispose(): void
}

/** The part of a node-pty terminal that is used here. */
export interface PtyProcess {
  /** Process id of the program. */
  readonly pid: number
  /** Listen to the output, which arrives as text: characters of several bytes are put together already. */
  onData(listener: (data: string) => void): PtyDisposable
  /** Hear once that the program has ended. */
  onExit(listener: (event: { exitCode: number }) => void): PtyDisposable
  /** Write to the program's input. */
  write(data: string): void
  /** Change the size. node-pty takes the columns first. */
  resize(columns: number, rows: number): void
  /** Close the terminal, which ends the program and what it started in it, except what the user can see beside it. */
  kill(): void
}

/** The part of the node-pty module that is used here. */
export interface PtyModule {
  /**
   * Start a program in a terminal of its own.
   * @param file - the program.
   * @param args - its arguments.
   * @param options - name of the terminal, size, folder and environment.
   * @returns the terminal.
   */
  spawn(
    file: string,
    args: string[],
    options: { name: string; rows: number; cols: number; cwd: string; env: Record<string, string> },
  ): PtyProcess
}

/** The part of a `ws` connection that is used here. */
interface SocketClient {
  /** Send one text message; ignored once the connection is closing. */
  send(message: string): void
  /** Start the closing handshake. */
  close(code: number, reason: string): void
  on(event: 'message' | 'error', listener: () => void): void
}

/** The part of the `ws` module that is used here. */
interface SocketModule {
  WebSocketServer: new (options: { noServer: true; clientTracking: false; maxPayload: number }) => {
    /** Agree the protocol on an upgrade request; a malformed one is answered 400 and never calls back. */
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, ready: (client: SocketClient) => void): void
  }
}

/** How much of a terminal's output is kept (characters). */
const RAW_CAP = 524288
/** How long a terminal stays a column narrower to have its program draw everything again. A program that answers a size change late draws once per step. */
const REDRAW_STEP_MS = 150
/** Interval between heartbeats, which keep a stream open while nothing is printed. */
const STREAM_PING_MS = 15000
/** Largest message read from a WebSocket client (bytes); any message at all ends its connection. */
const SOCKET_MESSAGE_CAP = 1024
/** Where the output is served, both as an event stream and as a WebSocket. */
const STREAM_PATH = '/terminal/stream'
/** Closes a WebSocket that asked for a terminal that is not there, which the event stream answers 404. */
const SOCKET_NO_SESSION = 4404
/** Closes a WebSocket that sent something (RFC 6455: policy violation). */
const SOCKET_OUTPUT_ONLY = 1008
/** What a request is told that did not come from this PC. */
const NOT_LOCAL = 'terminal: only requests made on this PC are served'
/** Largest request body accepted (bytes). */
const BODY_CAP = 65536
/** Size of a terminal that is started without one. */
const DEFAULT_ROWS = 30
const DEFAULT_COLS = 100
/** The most rows, or columns, that a page can ask for. */
const MOST_CELLS = 1000

/**
 * Lay entries over an environment. Windows does not tell `Path` from `PATH`, so an entry replaces one that differs only in
 * that; otherwise the program would get both.
 *
 * @param base - the environment underneath; not changed.
 * @param extra - the entries that win.
 * @returns a new environment.
 */
function layerEnv(
  base: Readonly<Record<string, string>>,
  extra: Readonly<Record<string, string>>,
): Record<string, string> {
  const merged: Record<string, string> = { ...base }
  for (const [key, value] of Object.entries(extra)) {
    if (process.platform === 'win32') {
      const normalized = key.toUpperCase()
      for (const existing of Object.keys(merged)) {
        if (existing !== key && existing.toUpperCase() === normalized) delete merged[existing]
      }
    }
    merged[key] = value
  }
  return merged
}

/** The environment of a program in a terminal: what every program gets, its own entries, and last what tells it that it may use colours. */
function terminalEnv(own: Readonly<Record<string, string>>): Record<string, string> {
  return layerEnv(layerEnv(scrubbedParentEnv(), own), {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: 'C.UTF-8',
  })
}

/** A terminal, running or ended. */
interface TermSession {
  /** What the page calls it by (`t1`, `t2`, ...). */
  id: string
  /** The folder the program was started in. */
  cwd: string
  pty: PtyProcess
  /** True until the program has ended. */
  live: boolean
  /** What it ended with; null while it runs. */
  exitCode: number | null
  /** When it ended, in epoch milliseconds; null while it runs. A page that comes later has no other way to know. */
  exitedAt: number | null
  /** Epoch milliseconds when it was started. */
  createdAt: number
  /** The end of its output, as it came. */
  raw: string
  /** How many characters it has printed in all, which is the place just past {@link TermSession.raw}. */
  rawSeq: number
  /** The modes set by the output that has fallen off the front of {@link TermSession.raw}. */
  modes: ModeTracker
  /** The size a page last asked for. */
  size: TerminalSize
  /** Widens the terminal again after a forced redraw. */
  redrawTimer: ReturnType<typeof setTimeout> | undefined
  /** Takes what a page types. */
  onInput: (data: string) => void
}

/**
 * What a page is told. A WebSocket carries each as one JSON message, a server-sent event stream as {@link sseFrame} has it.
 */
type RawEvent =
  /** The stream is open. The time tells the terminal from a later one of the same id. */
  | { event: 'start'; createdAt: number }
  /** Untouched output, and the place just past it, from which a page goes on. */
  | { event: 'output'; seq: number; data: string }
  /** The place asked for is no longer kept: clear the screen, everything that is kept follows. */
  | { event: 'reset'; offset: number }
  /** The program has ended; nothing follows. */
  | { event: 'exit'; exitCode: number | null; exitedAt: number | null }
  | { event: 'ping' }

/** One page that follows a terminal. */
interface RawStream {
  /** The terminal it follows. */
  sessionId: string
  /** The held-open response, or the connection under a WebSocket: its `drain` and `close` are the stream's. */
  sink: Writable
  /** Put an event into the protocol. */
  frame: (event: RawEvent) => string
  /** Write one frame. @returns false when the sink holds enough and will emit `drain`. */
  write: (frame: string) => boolean
  /** Frames held back while the sink is backed up, sent in order on `drain`. */
  pending: string[]
  /** Characters in {@link RawStream.pending}. */
  pendingSize: number
  /** True while a `drain` is awaited, so later frames wait instead of filling the socket's buffer. */
  blocked: boolean
}

/** Write a JSON response body and end the request. */
function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * Put one event into a server-sent event stream.
 * @param event - the event. Output is JSON, so that its line ends and control bytes cannot end the frame, and its place is
 *   the `id` that a browser sends back as `Last-Event-ID`.
 * @returns the text to write.
 */
function sseFrame(event: RawEvent): string {
  switch (event.event) {
    // Comment lines, which an `EventSource` skips. The first shows that the stream is open before anything was printed.
    case 'start': return ': connected\n\n'
    case 'ping': return ': ping\n\n'
    case 'output': return `id: ${event.seq}\ndata: ${JSON.stringify(event.data)}\n\n`
    case 'reset':
    case 'exit': {
      const { event: kind, ...payload } = event
      return `event: ${kind}\ndata: ${JSON.stringify(payload)}\n\n`
    }
  }
}

/**
 * Whether an upgrade request comes from the app's own page. The rules between sites do not cover WebSockets, so nothing but
 * this keeps another site's page, or one that another program serves on this PC, from reading a terminal.
 * @param req - the request.
 * @returns true when `Origin` is exactly the address the page was opened at. It may also be missing, which the POST routes allow
 *   as well: then the caller is no browser.
 */
function isOwnPage(req: IncomingMessage): boolean {
  const { origin, host } = req.headers
  return isLocalRequest(req) && (origin === undefined || origin === `http://${host}`)
}

/**
 * Refuse an upgrade before any protocol is agreed, and hang up.
 * @param socket - the connection the request came on.
 */
function refuseUpgrade(socket: Duplex): void {
  const body = JSON.stringify({ error: NOT_LOCAL })
  socket.end([
    'HTTP/1.1 403 Forbidden',
    'Connection: close',
    'Content-Type: application/json',
    `Content-Length: ${Buffer.byteLength(body)}`,
    '',
    body,
  ].join('\r\n'), () => { socket.destroy() })
}

/** A text field of a request body; undefined when there is none. */
function strField(body: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = body[key]
  return typeof value === 'string' ? value : undefined
}

/** A number of rows or columns, at most {@link MOST_CELLS}; undefined when it is missing or is none. */
function sizeField(body: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = body[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return undefined
  return Math.min(Math.floor(value), MOST_CELLS)
}

/** Read the full request body as text, rejecting past the cap. */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > BODY_CAP) {
        reject(new Error('terminal: request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** Parse a JSON object body; an empty or non-object body is `{}`. */
function jsonBody(raw: string): Record<string, unknown> {
  if (raw === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** A terminal as the page is told of it. */
function sessionView({ id, cwd, live, exitCode, exitedAt, createdAt }: TermSession): Record<string, unknown> {
  return { id, cwd, live, exitCode, exitedAt, createdAt }
}

/**
 * Install the routes, and offer terminals to the talk.
 * @param ctx - context carrying the web server.
 * @param _config - nothing can be set.
 * @param pty - what makes terminals; node-pty when left out, loaded for the first one, so that a fault in it is told as a
 *   terminal that could not be started and nothing else is lost. The checks have their own.
 */
export function apply(ctx: Context, _config: Config, pty?: PtyModule): void {
  const sessions = new Map<string, TermSession>()
  const streams = new Set<RawStream>()
  let counter = 0

  /**
   * Write one frame to a stream, and wait while its socket is backed up. A program can print faster than a page in the background
   * reads, so one that falls more than a whole buffer behind is disconnected: it comes back and goes on from what is kept,
   * as after any other drop.
   */
  const write = (stream: RawStream, frame: string): void => {
    if (stream.sink.destroyed) return
    if (stream.blocked) {
      stream.pending.push(frame)
      stream.pendingSize += frame.length
      if (stream.pendingSize > RAW_CAP) stream.sink.destroy()
      return
    }
    if (stream.write(frame)) return
    stream.blocked = true
    stream.sink.once('drain', () => {
      const held = stream.pending
      stream.pending = []
      stream.pendingSize = 0
      stream.blocked = false
      for (const one of held) write(stream, one)
    })
  }

  /** Tell one stream of an event. */
  const push = (stream: RawStream, event: RawEvent): void => { write(stream, stream.frame(event)) }

  /** Tell every stream that follows a terminal of an event. */
  const broadcast = (sessionId: string, event: RawEvent): void => {
    for (const stream of streams) {
      if (stream.sessionId === sessionId) push(stream, event)
    }
  }

  /** Keep what was printed, and pass it on. */
  const append = (session: TermSession, chunk: string): void => {
    if (chunk === '') return
    session.raw += chunk
    session.rawSeq += chunk.length
    if (session.raw.length > RAW_CAP) {
      const from = session.raw.length - RAW_CAP
      session.modes.push(session.raw.slice(0, from))
      session.raw = session.raw.slice(from)
    }
    broadcast(session.id, { event: 'output', seq: session.rawSeq, data: chunk })
  }

  /** Set the size, which is also the one that a forced redraw goes back to. */
  const resize = (session: TermSession, size: TerminalSize): void => {
    session.size = size
    clearTimeout(session.redrawTimer)
    session.redrawTimer = undefined
    session.pty.resize(size.cols, size.rows)
  }

  /** Have a full-screen program draw everything again; it does so when its size changes. */
  const redraw = (session: TermSession): void => {
    if (!session.live || session.redrawTimer !== undefined) return
    const { rows, cols } = session.size
    session.pty.resize(Math.max(1, cols - 1), rows)
    session.redrawTimer = setTimeout(() => { if (session.live) resize(session, session.size) }, REDRAW_STEP_MS)
    session.redrawTimer.unref()
  }

  /**
   * Send everything that is kept to a page that has none of it. For a full-screen program whose beginning is gone, send its
   * modes first and have it draw everything again; any other just gets what there is.
   */
  const replay = (stream: RawStream, session: TermSession): void => {
    if (session.raw === '') return
    const now = session.modes.copy()
    now.push(session.raw)
    const isIncomplete = session.rawSeq > session.raw.length && now.isAlternateScreen
    push(stream, { event: 'output', seq: session.rawSeq, data: (isIncomplete ? session.modes.preamble() : '') + session.raw })
    if (isIncomplete) redraw(session)
  }

  /** Close a terminal, which ends its program with what it started in it, except what the user can see beside it. */
  const close = (session: TermSession): void => {
    try {
      session.pty.kill()
    } catch (error) {
      ctx.logger.warn(`terminal: ${session.id} did not stop cleanly: ${String(error)}`)
    }
  }

  const start = ({ file, args, cwd, env, size, onInput, onOutput, onExit }: HostedTerminalOptions): HostedTerminal => {
    const { rows, cols } = size ?? { rows: DEFAULT_ROWS, cols: DEFAULT_COLS }
    const terminal = (pty ?? load('node-pty') as PtyModule).spawn(file, [...args], { name: 'xterm-256color', rows, cols, cwd, env: terminalEnv(env) })
    counter += 1
    const session: TermSession = {
      id: `t${counter}`,
      cwd,
      pty: terminal,
      live: true,
      exitCode: null,
      exitedAt: null,
      createdAt: Date.now(),
      raw: '',
      rawSeq: 0,
      modes: new ModeTracker(),
      size: { rows, cols },
      redrawTimer: undefined,
      onInput,
    }
    sessions.set(session.id, session)
    terminal.onData((chunk) => {
      append(session, chunk)
      onOutput?.(chunk)
    })
    terminal.onExit(({ exitCode }) => {
      session.live = false
      session.exitCode = exitCode
      session.exitedAt = Date.now()
      clearTimeout(session.redrawTimer)
      broadcast(session.id, { event: 'exit', exitCode, exitedAt: session.exitedAt })
      onExit(exitCode)
    })
    return {
      id: session.id,
      get size() { return session.size },
      write: (data) => { if (session.live) terminal.write(data) },
      release: () => {
        if (session.live) close(session)
        sessions.delete(session.id)
      },
    }
  }

  ctx.effect(() => provideTerminals(start), 'terminal: terminals for the talk')

  ctx.effect(() => () => {
    for (const session of sessions.values()) {
      if (!session.live) continue
      session.live = false
      session.exitedAt = Date.now()
      close(session)
    }
    sessions.clear()
  }, 'terminal: the terminals')

  /** Register one route whose handler runs only for requests from this PC; anything else is 403 before any other work. */
  const register = (path: string, handler: WebRoute['handler']): (() => void) => ctx.webServer.register({
    kind: 'exact',
    path,
    handler: (req, res) => isLocalRequest(req) ? handler(req, res) : sendJson(res, 403, { error: NOT_LOCAL }),
  })

  /** A route that does something to a running terminal, with a JSON object as body. */
  const post = (path: string, handler: (session: TermSession, body: Readonly<Record<string, unknown>>, res: ServerResponse) => void): void => {
    ctx.effect(() => register(path, async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: `terminal: use POST ${path}` })
        return
      }
      try {
        const body = jsonBody(await readBody(req))
        const session = sessions.get(strField(body, 'session') ?? '')
        if (session === undefined) sendJson(res, 404, { error: 'terminal: no such session' })
        else if (!session.live) sendJson(res, 410, { error: 'terminal: session has exited' })
        else handler(session, body, res)
      } catch (error) {
        sendJson(res, 400, { error: `terminal: ${String(error)}` })
      }
    }), `terminal: ${path}`)
  }

  ctx.effect(() => register('/terminal/sessions', (_req, res) => {
    const list = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt).map(sessionView)
    sendJson(res, 200, { sessions: list, socket: ctx.webServer.registerUpgrade !== undefined })
  }), 'terminal: /terminal/sessions')

  /**
   * Have a page follow a terminal, from the place it names on, or with everything that is kept when it names none. When the
   * place is no longer kept, the page is told to clear its screen and gets everything instead.
   */
  const follow = (
    session: TermSession,
    resumeText: string | null,
    client: Pick<RawStream, 'sink' | 'frame' | 'write'>,
  ): void => {
    const stream: RawStream = { ...client, sessionId: session.id, pending: [], pendingSize: 0, blocked: false }
    streams.add(stream)
    push(stream, { event: 'start', createdAt: session.createdAt })

    const floor = session.rawSeq - session.raw.length
    if (resumeText === null || resumeText === '') {
      replay(stream, session)
    } else {
      const requested = Number(resumeText)
      if (Number.isFinite(requested) && requested >= floor) {
        const unseen = session.raw.slice(requested - floor)
        if (unseen !== '') push(stream, { event: 'output', seq: session.rawSeq, data: unseen })
      } else {
        push(stream, { event: 'reset', offset: floor })
        replay(stream, session)
      }
    }
    // With the time, or a page that comes later would take the moment it came for the end.
    if (!session.live) push(stream, { event: 'exit', exitCode: session.exitCode, exitedAt: session.exitedAt })

    const ping = setInterval(() => { push(stream, { event: 'ping' }) }, STREAM_PING_MS)
    ping.unref()
    // On the response: the request itself closes as soon as its body is read, which for a GET is at once.
    stream.sink.on('close', () => {
      clearInterval(ping)
      streams.delete(stream)
    })
  }

  /** Follow a terminal as server-sent events; `Last-Event-ID` is what a browser comes back with by itself. */
  const openStream = (session: TermSession, req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const lastEventId = req.headers['last-event-id']
    const resumeText = typeof lastEventId === 'string' && lastEventId !== ''
      ? lastEventId
      : new URL(req.url ?? '/', 'http://x').searchParams.get('offset')
    follow(session, resumeText, { sink: res, frame: sseFrame, write: frame => res.write(frame) })
  }

  ctx.effect(() => {
    const disposeRoute = register(STREAM_PATH, (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: `terminal: use GET ${STREAM_PATH}` })
        return
      }
      const session = sessions.get(new URL(req.url ?? '/', 'http://x').searchParams.get('session') ?? '')
      if (session === undefined) sendJson(res, 404, { error: 'terminal: no such session' })
      else openStream(session, req, res)
    })
    return () => {
      disposeRoute()
      for (const stream of streams) stream.sink.destroy()
      streams.clear()
    }
  }, `terminal: ${STREAM_PATH}`)

  /** Follow a terminal over a WebSocket, once the request has been let in. */
  const openSocket = (req: IncomingMessage, socket: Duplex, client: SocketClient): void => {
    // Without a listener a malformed frame would be an uncaught error and end the app; `ws` closes the connection by itself.
    client.on('error', () => undefined)
    client.on('message', () => { client.close(SOCKET_OUTPUT_ONLY, 'output only') })
    const { searchParams } = new URL(req.url ?? '/', 'http://x')
    const session = sessions.get(searchParams.get('session') ?? '')
    if (session === undefined) {
      client.close(SOCKET_NO_SESSION, 'no such session')
      return
    }
    follow(session, searchParams.get('offset'), {
      sink: socket,
      frame: event => JSON.stringify(event),
      write: (frame) => {
        client.send(frame)
        return !socket.writableNeedDrain
      },
    })
  }

  if (ctx.webServer.registerUpgrade !== undefined) {
    ctx.effect(() => {
      const { WebSocketServer } = load('ws') as SocketModule
      const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: SOCKET_MESSAGE_CAP })
      return ctx.webServer.registerUpgrade?.({
        path: STREAM_PATH,
        handler: (req, socket, head) => {
          if (!isOwnPage(req)) {
            refuseUpgrade(socket)
            return
          }
          server.handleUpgrade(req, socket, head, (client) => { openSocket(req, socket, client) })
        },
      }) ?? (() => {})
    }, `terminal: ${STREAM_PATH} WebSocket`)
  }

  // As it is: these are the emulator's own bytes, so Escape, Tab, the arrows and a paste arrive the way the program reads them.
  post('/terminal/input', (session, body, res) => {
    session.onInput(strField(body, 'data') ?? '')
    sendJson(res, 200, { ok: true })
  })

  post('/terminal/resize', (session, body, res) => {
    const [rows, cols] = [sizeField(body, 'rows'), sizeField(body, 'cols')]
    if (rows === undefined || cols === undefined) {
      sendJson(res, 400, { error: 'terminal: resize needs positive rows and cols' })
      return
    }
    resize(session, { rows, cols })
    sendJson(res, 200, { ok: true })
  })
}
