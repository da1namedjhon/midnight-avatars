// The terminals of `server/host/terminal.ts` on a web server of their own, for the checks: it listens on a free
// port of this PC, and knows routes and upgrades as `server/host/platform.ts` says.
import { createServer } from 'node:http'
import { startHostedTerminal } from '../../../server/host/hosted-terminals.ts'
import * as terminal from '../../../server/host/terminal.ts'

/**
 * Start it.
 * @param pty - what makes terminals; node-pty when left out.
 * @returns its address, and what the checks do with it.
 */
export async function serveTerminals(pty) {
  const [routes, upgrades, disposers, sockets] = [new Map(), new Map(), [], new Set()]
  const put = (table, route) => {
    if (table.has(route.path)) throw new Error(`${route.path} is taken`)
    table.set(route.path, route.handler)
    return () => { table.delete(route.path) }
  }
  terminal.apply({
    logger: { info: () => {}, warn: (line) => { console.log(`        warning: ${line}`) } },
    effect: (start) => { disposers.push(start()) },
    webServer: { register: route => put(routes, route), registerUpgrade: route => put(upgrades, route) },
  }, new terminal.Config({}), pty)

  const pathOf = req => new URL(req.url, 'http://x').pathname
  const server = createServer((req, res) => {
    const handler = routes.get(pathOf(req))
    if (handler === undefined) { res.writeHead(404).end(); return }
    Promise.resolve(handler(req, res)).catch(() => { res.destroy() })
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => { sockets.delete(socket) })
  })
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {})
    const handler = upgrades.get(pathOf(req))
    if (handler === undefined) socket.destroy()
    else void handler(req, socket, head)
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address()
  const own = `http://127.0.0.1:${port}`
  /** Stop the terminals, and leave the web server as it is. */
  const dispose = async () => { for (const undo of disposers.splice(0).reverse()) await undo() }
  return {
    port, own, routes, upgrades, dispose,
    /** How many connections are open. */
    connections: () => sockets.size,
    request: async (path, body) => {
      const response = await fetch(own + path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
      return { status: response.status, body: await response.json() }
    },
    /** Start a program as the talk does. `typed` and `exits` collect what it is told of it. */
    start: (options = {}) => {
      const [typed, exits] = [[], []]
      const hosted = startHostedTerminal({
        file: 'program.exe', args: [], cwd: process.cwd(), env: {}, onInput: (data) => { typed.push(data) }, onExit: (code) => { exits.push(code) }, ...options,
      })
      return { hosted, id: hosted.id, typed, exits }
    },
    stop: async () => {
      await dispose()
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => { server.close(resolve) })
    },
  }
}

/** Terminals without a program in them. `programs` has each, with what was done to it and what it can be made to do. */
export function madeUpPty() {
  const programs = []
  return {
    programs,
    spawn: (file, args, options) => {
      const program = {
        file, args, options, sizes: [], writes: [], kills: 0,
        print: () => {}, exit: () => {},
        pid: 7,
        onData: (listener) => { program.print = listener; return { dispose: () => {} } },
        onExit: (listener) => { program.exit = (exitCode) => { listener({ exitCode }) }; return { dispose: () => {} } },
        write: (data) => { program.writes.push(data) },
        resize: (cols, rows) => { program.sizes.push([cols, rows]) },
        kill: () => { program.kills += 1; program.exit(0) },
      }
      programs.push(program)
      return program
    },
  }
}
