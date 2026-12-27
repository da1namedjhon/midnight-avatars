// Tries each way out that a Node program has, for the check whether `net-watch.mjs` sees them. The names are reserved for examples.
import dgram from 'node:dgram'
import { lookup, resolve4 } from 'node:dns/promises'
import { get } from 'node:http'
import { get as getSafely } from 'node:https'
import { connect } from 'node:net'
import { connect as connectSafely } from 'node:tls'

const failing = start => new Promise((resolve) => { start().on('error', resolve) })
await Promise.allSettled([
  fetch('https://fetch.example/'),
  failing(() => get('http://http.example/')),
  failing(() => getSafely('https://https.example/')),
  failing(() => connect(443, '192.0.2.1')),
  failing(() => connectSafely({ host: 'tls.example', port: 443 })),
  new Promise((resolve) => { new WebSocket('wss://socket.example/').addEventListener('error', resolve) }),
  lookup('lookup.example'),
  resolve4('resolve.example'),
  fetch(process.argv[2]).then(response => response.text()),
])
try {
  dgram.createSocket('udp4').send('x', 53, '192.0.2.1')
} catch {
  // It was seen.
}
process.exit()
