// Requests as others would send them: `fetch` does not let anybody say another host name, or that a page of another site asks.
//
// Each shows the cookie and the secret of the page, as the page itself does, so that a check can say of a request what it is about: `key` gives those
// of another key, and `null` leaves both out. `secret` gives another secret, and `null` leaves it alone out. The key is looked for in the home
// folders of the check (`home.mjs`).
import { request } from 'node:http'
import { keyAt } from './home.mjs'

/** What a request shows the app at a port: the cookie and the secret; nothing for one that was not started with a home folder of this check. */
async function shownOf(port, key = keyAt(port), secret = undefined) {
  if (key === undefined || key === null) return { secret }
  // Not before it is needed: the app looks for its folders when it is loaded.
  const { PageKey } = await import('../../../server/app/page-key.ts')
  const right = new PageKey(key)
  return { cookie: right.cookie(port).split(';')[0], secret: secret === undefined ? right.secret(port) : secret }
}

/** The same as headers. */
export async function headersOf(port, key = undefined, wanted = undefined) {
  const { cookie, secret } = await shownOf(port, key, wanted)
  return { ...cookie === undefined ? {} : { cookie }, ...secret === undefined || secret === null ? {} : { 'x-page-secret': secret } }
}

/** Send a request with any headers. Gives the status, the headers and the text. An answer that stays open is cut off after its head. */
export async function send(port, path, { method = 'GET', headers = {}, body, host = '127.0.0.1', key, secret } = {}) {
  const shown = await headersOf(port, key, secret)
  return new Promise((resolve, reject) => {
    const req = request({ host, port, path, method, headers: { host: `127.0.0.1:${port}`, ...shown, ...headers }, agent: false }, (res) => {
      const isStream = String(res.headers['content-type']).startsWith('text/event-stream')
      let text = ''
      const over = () => { resolve({ status: res.statusCode, headers: res.headers, text }) }
      if (isStream) { over(); res.destroy(); return }
      res.setEncoding('utf8').on('data', (chunk) => { text += chunk }).on('end', over).on('error', reject)
    })
    req.on('error', reject)
    req.end(body)
  })
}

/** Ask for a WebSocket. The secret is in its address, for a page can set no headers there. Gives 101 when it was agreed, or the status of the refusal. */
export async function askForSocket(port, path, headers = {}, key = undefined, wanted = undefined) {
  const { cookie, secret } = await shownOf(port, key, wanted)
  const address = secret === undefined || secret === null ? path : `${path}${path.includes('?') ? '&' : '?'}secret=${secret}`
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path: address, agent: false,
      headers: { 'host': `127.0.0.1:${port}`, 'connection': 'Upgrade', 'upgrade': 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==', ...cookie === undefined ? {} : { cookie }, ...headers },
    })
    req.on('upgrade', (_res, socket) => { socket.destroy(); resolve(101) })
    req.on('response', (res) => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    req.end()
  })
}

/** The ways in which a request can come from somewhere else than a page of the app on this PC. */
export const STRANGERS = {
  'a foreign host name': { host: 'avatars.example' },
  'a foreign origin': { origin: 'https://elsewhere.example' },
  'the page of another program on this PC': { origin: 'http://127.0.0.1:9999' },
  'what a browser says of another site': { 'sec-fetch-site': 'cross-site' },
  'a proxy': { 'x-forwarded-for': '10.0.0.7' },
  'another kind of proxy': { forwarded: 'for=10.0.0.7' },
}
