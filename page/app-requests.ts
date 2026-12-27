/**
 * The page's way to the app: every request, stream and WebSocket of the page is made here, because each has to show the secret of the page.
 * What makes one without that is answered with 401, except for the few things that a browser loads by itself (`server/app/web-server.ts`).
 *
 * The browser shows the app a cookie as well. But it shows that to every server at 127.0.0.1, whatever its port, so the cookie alone says
 * little. The secret is in `localStorage`, which browsers do keep apart by port, and where every tab finds it. How it gets there is in
 * `shut-out.ts`.
 *
 * Every address given to these functions is a path of the app.
 */

/** The names that the server knows it by (`server/app/page-key.ts`). */
const HEADER = 'x-page-secret'
export const SECRET = 'secret'
/** Where the page keeps it. */
const KEPT_AS = 'voice.page-secret'
/** What one looks like. Other programs have had this port before, and may have left anything here. */
const SHAPE = /^[\w-]{43}$/

/**
 * The secret as it is kept now. It is looked up each time, because the app may have been started again, and has then given a new one to another tab.
 * @returns it; '' when there is none.
 */
export function keptSecret(): string {
  try {
    const kept = window.localStorage.getItem(KEPT_AS) ?? ''
    return SHAPE.test(kept) ? kept : ''
  } catch {
    // The browser keeps nothing for this page.
    return ''
  }
}

/**
 * Keep a secret in the place of the one there is.
 * @throws where the browser keeps nothing for this page.
 */
export function keepSecret(secret: string): void {
  window.localStorage.setItem(KEPT_AS, secret)
}

/**
 * Add a secret to the headers of a request.
 * @param headers - the others.
 * @param secret - what to show; nothing is added for one that cannot be right.
 * @returns all of them.
 */
export function withSecret(headers: HeadersInit | undefined, secret: string): Headers {
  const all = new Headers(headers)
  if (SHAPE.test(secret)) all.set(HEADER, secret)
  return all
}

/** The address of something for which a page can set no headers. */
function addressOf(path: string): string {
  const secret = keptSecret()
  return secret === '' ? path : `${path}${path.includes('?') ? '&' : '?'}${SECRET}=${secret}`
}

/**
 * `fetch`, for the app. Once the app does not let this page in any more, which it says with 401, the page is loaded anew, and with the old one end all
 * its tries to reach the app; what comes in its place is up to `shut-out.ts`. Streams and WebSockets do not say why they were refused, but every part of the
 * page that uses one also asks in the usual way.
 */
export const appFetch: typeof fetch = async (input, init) => {
  const secret = keptSecret()
  const response = await fetch(input, secret === '' ? init : { ...init, headers: withSecret(init?.headers, secret) })
  if (response.status === 401) window.location.reload()
  return response
}

/** `EventSource`, for the app. */
export const appEvents = (path: string): EventSource => new EventSource(addressOf(path))

/** `WebSocket`, for the app. */
export function appSocket(path: string): WebSocket {
  const url = new URL(addressOf(path), window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return new WebSocket(url)
}
