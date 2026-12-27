/**
 * The web server: gives the browser the page, and hands every other request to the part that put a route there.
 *
 * It listens on 127.0.0.1 and on nothing else, so no other computer reaches it, and there is no setting for that. Before
 * anything is looked up, every request has to pass one check ({@link LocalWebServer.refusal}): it has come straight from this PC and from
 * no other site's page (`host/local-request.ts`), and it shows the cookie and the secret of the page (`page-key.ts`). That is asked here and
 * nowhere else, so no route can forget it; the parts ask the first once more by themselves.
 *
 * The cookie alone is enough for the files of the page and for the few things in {@link COOKIE_IS_ENOUGH}, which a browser loads by itself, and only
 * to read them. A route that is new needs both.
 *
 * Two things can be had with neither, both only from this PC:
 *
 * - `GET /?open=<ticket>` gives the browser the cookie for a ticket, and sends it on to `/#secret=<secret>`. So the ticket is gone from the
 *   address, and the page takes the secret out of it (`page/shut-out.ts`). What follows the `#` is sent to no server.
 * - `GET /app/status?ask=<chance>` -> `{ app, proof }`: the proof that this app has the key, for a second start (`running.ts`).
 *
 * Everyone else gets 401, a person with a page that says what to do.
 * @module app/web-server
 */

import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import type { Duplex } from 'node:stream'
import { isLocalRequest } from '../host/local-request.ts'
import { APP_NAME } from '../host/places.ts'
import type { WebRoute, WebServer, WebUpgradeRoute } from '../host/platform.ts'
import { sendJson } from './json.ts'
import { SECRET, SECRET_HEADER, TICKET } from './page-key.ts'
import type { PageKey } from './page-key.ts'

/** The one address it listens on. */
export const HOST = '127.0.0.1'

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

/**
 * What the page may load, and from where: from here, and nothing from any other site. Styles in the page itself are needed by
 * the terminal, `blob:` by the microphone and the pictures of a face, WebAssembly by the model that hears speech begin.
 */
const CONTENT_POLICY = [
  "default-src 'self'",
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

/**
 * What the cookie alone opens besides the files of the page, by its path and what follows the `?`. **Any server at 127.0.0.1 that the browser gets
 * to can read this**, so nothing belongs here that the user has said or written, that tells what they do, or that does anything. What a script
 * of the page can fetch does not need to be here.
 */
const COOKIE_IS_ENOUGH: Readonly<Record<string, (query: URLSearchParams) => boolean>> = {
  // The still picture of an avatar, for `<img>`. Its diary, its story and what it knows of the user are at the same address, by other names.
  '/voice-face/file': query => query.get('name') === 'picture',
  // The pictures for choosing one of the app's own avatars, which are the same for everybody.
  '/setup/picture': () => true,
  // What hears speech begin: published files, the same for everybody, which are loaded as modules and by one another (`talk/vad-files.ts`).
  '/voice/vad/ort.wasm.min.mjs': () => true,
  '/voice/vad/ort-wasm-simd-threaded.mjs': () => true,
  '/voice/vad/ort-wasm-simd-threaded.wasm': () => true,
  '/voice/vad/silero_vad.onnx': () => true,
}

/** The question for the proof: chance, and long enough that nobody has asked it before. */
const QUESTION = /^[\w-]{20,200}$/

/** A page with a few sentences and nothing else, which needs no file. */
const plainPage = (...says: readonly string[]): string => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Midnight Avatars</title>
<style>body { max-width: 34rem; margin: 20vh auto; padding: 0 1rem; font: 1.1rem/1.5 system-ui, sans-serif }</style>
<h1>Midnight Avatars</h1>
${says.map(text => `<p>${text}</p>`).join('\n')}
</html>
`
const PLAIN_POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const NO_KEY = 'This page has to be opened by the app. Start Midnight Avatars again, also when it is still running: it opens the page.'
const EACH_TIME = 'If you see this each time, this is not the browser that Windows opens pages in, or it keeps no cookies for 127.0.0.1.'
const STARTING = 'Midnight Avatars is starting. The page comes by itself in a moment.'

/** Why a request is not let in. */
interface Refusal {
  status: 401 | 403
  error: string
}

/** One file of the page. */
interface PageFile {
  path: string
  type: string
  /** Whether its name changes with what is in it, so that a browser may keep it. */
  isLasting: boolean
}

/**
 * List the files of the built page. Only what is in this list is ever sent, so no address leads to another file.
 * @param dir - where the page was built; a folder that is not there has no files.
 * @returns the files by their path in an address.
 */
function pageFiles(dir: string): Map<string, PageFile> {
  const files = new Map<string, PageFile>()
  if (!existsSync(dir)) return files
  for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const path = join(dir, entry)
    const type = MEDIA_TYPES[extname(entry)]
    if (type === undefined || !statSync(path).isFile()) continue
    const address = `/${entry.replaceAll('\\', '/')}`
    files.set(address, { path, type, isLasting: address.startsWith('/assets/') })
  }
  const index = files.get('/index.html')
  if (index !== undefined) files.set('/', index)
  return files
}

/** Answer with a JSON error. */
const refuse = (res: ServerResponse, status: number, error: string): void => { sendJson(res, status, { error }) }

/** Answer a person with a few sentences. */
function say(res: ServerResponse, status: number, headers: Readonly<Record<string, string>>, ...says: readonly string[]): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': PLAIN_POLICY, ...headers })
  res.end(plainPage(...says))
}

/** Whether a browser asks for something to show in its window. */
const isForPerson = ({ headers }: IncomingMessage): boolean => headers.accept?.includes('text/html') === true

/** Refuse to upgrade a connection, and hang up. */
function refuseUpgrade(socket: Duplex, status: string, error: string): void {
  const body = JSON.stringify({ error })
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    () => { socket.destroy() })
}

/** The path of a request without what follows the `?`. */
const pathOf = (req: IncomingMessage): string => (req.url ?? '/').split('?', 1)[0] as string

/** What follows the `?`, read as the routes read it: otherwise something else could be looked at here than is given there. */
const queryOf = (req: IncomingMessage): URLSearchParams => URL.parse(req.url ?? '/', 'http://x')?.searchParams ?? new URLSearchParams()

/** The server of the app. */
export class LocalWebServer implements WebServer {
  private readonly warn: (message: string) => void
  private readonly key: PageKey
  private readonly server: Server
  private readonly exact = new Map<string, WebRoute['handler']>()
  private readonly prefixes = new Map<string, WebRoute['handler']>()
  private readonly upgrades = new Map<string, WebUpgradeRoute['handler']>()
  /** Connections that were upgraded: the server itself does not know them any more. */
  private readonly upgraded = new Set<Duplex>()
  private page = new Map<string, PageFile>()

  /**
   * @param warn - hears of a route that failed.
   * @param key - what a browser has to show.
   */
  constructor(warn: (message: string) => void, key: PageKey) {
    this.warn = warn
    this.key = key
    this.server = createServer((req, res) => { void this.answer(req, res) })
    this.server.on('upgrade', (req, socket, head) => { void this.upgrade(req, socket, head) })
  }

  /**
   * Begin to listen.
   * @param port - the port.
   * @returns when it does; rejects with `EADDRINUSE` when another program has the port.
   */
  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen({ host: HOST, port, exclusive: true }, () => {
        this.server.off('error', reject)
        // One connection that fails is no reason to end the app.
        this.server.on('error', (error) => { this.warn(`web server: ${String(error)}`) })
        resolve()
      })
    })
  }

  /** The port it has; 0 while it does not listen. */
  get port(): number {
    const address = this.server.address()
    return address !== null && typeof address === 'object' ? address.port : 0
  }

  /**
   * Say where the page is. Until then the address of the page says that the app starts.
   * @param dir - the folder of the built page.
   */
  servePage(dir: string): void {
    this.page = pageFiles(dir)
  }

  register({ kind, path, handler }: WebRoute): () => void {
    const routes = kind === 'exact' ? this.exact : this.prefixes
    if (routes.has(path)) throw new Error(`the path ${path} is taken`)
    routes.set(path, handler)
    return () => { if (routes.get(path) === handler) routes.delete(path) }
  }

  registerUpgrade({ path, handler }: WebUpgradeRoute): () => void {
    if (this.upgrades.has(path)) throw new Error(`the path ${path} is taken`)
    this.upgrades.set(path, handler)
    return () => { if (this.upgrades.get(path) === handler) this.upgrades.delete(path) }
  }

  /** Stop listening, and hang up on everyone. */
  async close(): Promise<void> {
    for (const socket of this.upgraded) socket.destroy()
    const closed = new Promise<void>((resolve) => { this.server.close(() => { resolve() }) })
    this.server.closeAllConnections()
    await closed
  }

  /** The handler of a path: its own, or that of the longest beginning that has one. */
  private handlerOf(path: string): WebRoute['handler'] | undefined {
    const own = this.exact.get(path) ?? this.prefixes.get(path)
    if (own !== undefined) return own
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      const handler = this.prefixes.get(path.slice(0, end))
      if (handler !== undefined) return handler
    }
    return undefined
  }

  /**
   * The one check that every request goes through, whatever it wants and before anything is looked up for it.
   * @param isUpgrade - whether it is for a WebSocket.
   * @returns why it is not let in; undefined when it is.
   */
  private refusal(req: IncomingMessage, isUpgrade: boolean): Refusal | undefined {
    if (!isLocalRequest(req)) return { status: 403, error: 'only pages of this app on this PC can use this' }
    const isKnown = this.takeSecret(req, isUpgrade) || (!isUpgrade && this.isCookieEnough(req))
    return isKnown && this.key.isShown(req.headers.cookie, this.port) ? undefined : { status: 401, error: NO_KEY }
  }

  /**
   * Whether a request shows the secret of the page, where it has to: in the address when it is for a WebSocket or a stream of events, and in
   * the header otherwise. It is taken out of the request, so that no route can pass it on or write it down.
   */
  private takeSecret(req: IncomingMessage, isUpgrade: boolean): boolean {
    if (!isUpgrade && !(req.method === 'GET' && req.headers.accept === 'text/event-stream')) {
      const shown = req.headers[SECRET_HEADER]
      delete req.headers[SECRET_HEADER]
      return typeof shown === 'string' && this.key.isSecret(shown, this.port)
    }
    const query = queryOf(req)
    const shown = query.get(SECRET)
    if (shown === null) return false
    query.delete(SECRET)
    req.url = `${pathOf(req)}?${query.toString()}`
    return this.key.isSecret(shown, this.port)
  }

  /** Whether a request is for something that the cookie alone opens. */
  private isCookieEnough(req: IncomingMessage): boolean {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false
    const path = pathOf(req)
    if (Object.hasOwn(COOKIE_IS_ENOUGH, path)) return COOKIE_IS_ENOUGH[path]?.(queryOf(req)) === true
    // The page itself is not there yet while the app starts. A route is no file of the page, whatever it is called.
    return this.handlerOf(path) === undefined && (path === '/' || this.page.has(path))
  }

  /**
   * Answer the two requests from this PC that need neither cookie nor secret, see above.
   * @param isIn - whether the browser has the cookie already.
   * @returns whether it was one of them.
   */
  private answerFirst(req: IncomingMessage, res: ServerResponse, isIn: boolean): boolean {
    if (req.method !== 'GET') return false
    const path = pathOf(req)
    const asked = new URLSearchParams((req.url ?? '').slice(path.length))
    const question = path === '/app/status' ? asked.get('ask') : null
    if (question !== null && QUESTION.test(question)) {
      sendJson(res, 200, { app: APP_NAME, proof: this.key.proof(this.port, question) })
      return true
    }
    const ticket = path === '/' ? asked.get(TICKET) : null
    if (ticket === null) return false
    if (this.page.size === 0) {
      // Not taken yet: this address is asked for again, and the secret has to go to the page itself.
      say(res, 503, { Refresh: '1' }, STARTING)
      return true
    }
    const isTaken = this.key.take(ticket, this.port)
    // Whoever is in already may come with an old one, which the browser has kept. For that there is no secret: a cookie is all they have shown.
    if (!isTaken && !isIn) return false
    const given = isTaken ? { 'Location': `/#${SECRET}=${this.key.secret(this.port)}`, 'Set-Cookie': this.key.cookie(this.port) } : { Location: '/' }
    res.writeHead(303, { 'Cache-Control': 'no-store', ...given })
    res.end()
    return true
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Nothing of this app is to be read by, or shown inside, another site's page.
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const refused = this.refusal(req, false)
    if (refused?.status !== 403 && this.answerFirst(req, res, refused === undefined)) return
    if (refused !== undefined) {
      if (refused.status === 401 && isForPerson(req)) say(res, refused.status, {}, NO_KEY, EACH_TIME)
      else refuse(res, refused.status, refused.error)
      return
    }
    const path = pathOf(req)
    const handler = this.handlerOf(path)
    try {
      if (handler === undefined) this.sendPage(path, req, res)
      else await handler(req, res)
    } catch (error) {
      this.warn(`${req.method ?? ''} ${path}: ${error instanceof Error ? error.stack ?? String(error) : String(error)}`)
      if (res.headersSent) res.destroy()
      else refuse(res, 500, 'something went wrong; the window of the app says what')
    }
  }

  private sendPage(path: string, req: IncomingMessage, res: ServerResponse): void {
    const file = this.page.get(path)
    if (file === undefined) {
      if (path === '/') say(res, 503, { Refresh: '1' }, STARTING)
      else refuse(res, 404, 'there is nothing here')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      refuse(res, 405, 'use GET')
      return
    }
    res.writeHead(200, {
      'Content-Type': file.type,
      'Cache-Control': file.isLasting ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...file.type.startsWith('text/html') ? { 'Content-Security-Policy': CONTENT_POLICY } : {},
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    const stream = createReadStream(file.path)
    // The headers are out, so a read failure can only cut the answer short.
    stream.on('error', () => { res.destroy() })
    res.on('close', () => { stream.destroy() })
    stream.pipe(res)
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on('error', () => { socket.destroy() })
    const refused = this.refusal(req, true)
    if (refused !== undefined) {
      refuseUpgrade(socket, refused.status === 401 ? '401 Unauthorized' : '403 Forbidden', refused.error)
      return
    }
    const handler = this.upgrades.get(pathOf(req))
    if (handler === undefined) {
      refuseUpgrade(socket, '404 Not Found', 'there is nothing here')
      return
    }
    this.upgraded.add(socket)
    socket.on('close', () => { this.upgraded.delete(socket) })
    try {
      await handler(req, socket, head)
    } catch (error) {
      this.warn(`${pathOf(req)}: ${String(error)}`)
      socket.destroy()
    }
  }
}
