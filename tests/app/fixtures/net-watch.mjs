// Loaded into a program with `--import`, and through NODE_OPTIONS into every Node program that it starts: writes down where they connect to, and
// lets nothing out that is not for this PC. So a check can say that nothing was fetched, and nothing is fetched when that check fails.
// Lines in the file NET_WATCH_FILE: `watching <pid> <program>`, `here <address>` and `OUT <pid> <address>`.
import dgram from 'node:dgram'
import dns from 'node:dns'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import { basename } from 'node:path'

const note = (line) => { appendFileSync(process.env.NET_WATCH_FILE, `${line}\n`) }
const isHere = host => /^(?:127(?:\.\d+){3}|::1|localhost)$/i.test(host)
/** Note a way out and give the fault that whoever wanted it gets. */
const stopped = (where) => {
  note(`OUT ${process.pid} ${where}`)
  return Object.assign(new Error(`${where} is not reached in a check`), { code: 'ECONNREFUSED' })
}

// Every connection of net, tls, http, https, fetch and WebSocket goes through here.
const { connect } = net.Socket.prototype
net.Socket.prototype.connect = function watched(...args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args
  const { path, host, port } = typeof first === 'object' ? first : typeof first === 'string' && Number.isNaN(Number(first)) ? { path: first } : { port: first, host: second }
  // A pipe between two programs.
  if (path) return connect.apply(this, args)
  const name = typeof host === 'string' && host !== '' ? host : 'localhost'
  if (isHere(name)) {
    note(`here ${name}:${port}`)
    return connect.apply(this, args)
  }
  const fault = stopped(`${name}:${port}`)
  process.nextTick(() => { this.destroy(fault) })
  return this
}
for (const where of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const name of Object.getOwnPropertyNames(where).filter(one => /^(?:lookup|resolve|reverse)/.test(one) && typeof where[one] === 'function')) {
    const real = where[name]
    const isPromised = where === dns.promises || where === dns.promises.Resolver.prototype
    where[name] = function watched(host, ...rest) {
      if (isHere(host)) return real.call(this, host, ...rest)
      const fault = stopped(`${host} by dns.${name}`)
      if (isPromised) return Promise.reject(fault)
      process.nextTick(rest.at(-1), fault)
    }
  }
}
for (const name of ['send', 'connect']) dgram.Socket.prototype[name] = function watched() { throw stopped(`somebody by UDP, ${name}`) }
syncBuiltinESMExports()
note(`watching ${process.pid} ${basename(process.argv[1] ?? 'node')}`)
