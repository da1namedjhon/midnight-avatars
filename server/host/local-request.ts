/**
 * Whether an HTTP request came straight from this PC, and not through a proxy or from another site's page.
 *
 * The app can start programs and work on the user's files. The web server listens on this PC only, but that alone does not keep others
 * out:
 *
 * - A proxy or a tunnel on this PC passes on what comes from outside, and to the server that looks like a program on this PC.
 * - Any page that is open in a browser on this PC, from any site, can send a simple POST to an address on this PC.
 * - The name of a foreign site can be made to lead to 127.0.0.1. A browser then takes its page for one of this app's own.
 *
 * So a request counts as local only when all of this holds: the connection comes from a loopback address, `Host` names one
 * (`127.0.0.1`, `localhost` or `[::1]`, with or without a port), there is none of the headers that a proxy adds, and no browser
 * says that another site's page sent it. A request that lacks one of these facts is not local. Every route of the app asks
 * {@link isLocalRequest} before it does anything, and answers 403 when it says no.
 *
 * Browsers say where a request comes from in `Sec-Fetch-Site`, and those that do not know it in `Origin`. A request with neither
 * does not come from a browser but from a program on this PC, and counts as local. That says nothing about whose program it is: every user who is
 * signed in to this PC can reach the app like this. What keeps them out is the key of the page, which the web server asks for before
 * any route is reached (`../app/page-key.ts`). It keeps out no program that runs with the user's own rights, which can read that key, and could
 * do without the app whatever the app can.
 * @module host/local-request
 */
import type { IncomingMessage } from 'node:http'

const LOOPBACK_ADDRESS = /^(?:127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3})$/

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

/** What proxies and tunnels add to a request that they pass on, in lower case, as Node has them. */
const PROXY_HEADER = /^(?:forwarded|via|x-real-ip|x-forwarded-.+)$/

/** `Sec-Fetch-Site` when the app's own page sent it, or the user did, with the address bar or a bookmark. */
const SAME_APP_FETCH_SITES = new Set(['same-origin', 'none'])

/** Whether a browser marked a request as sent by a page that is not this app's own. */
function isCrossSite({ headers }: Pick<IncomingMessage, 'headers'>): boolean {
  const fetchSite = headers['sec-fetch-site']
  if (fetchSite !== undefined) return !SAME_APP_FETCH_SITES.has(String(fetchSite))
  if (headers.origin === undefined) return false
  try {
    // Both as a URL has them, so that neither upper case nor a port that goes without saying makes a difference.
    return new URL(headers.origin).host !== new URL(`http://${headers.host}`).host
  } catch {
    return true
  }
}

/**
 * Decide whether a request came straight from this PC.
 * @param req - the request; only the address of its connection and its headers are read.
 * @returns true when nothing speaks against it, see above.
 */
export function isLocalRequest(req: IncomingMessage): boolean {
  if (!LOOPBACK_ADDRESS.test(req.socket?.remoteAddress ?? '')) return false
  if (!LOOPBACK_HOST.test(req.headers.host ?? '')) return false
  if (Object.keys(req.headers).some(header => PROXY_HEADER.test(header))) return false
  return !isCrossSite(req)
}
