/**
 * The key of the page: what tells the user's own browser from everybody else who can reach the app.
 *
 * The app listens on this PC only, but every user who is signed in to this PC can reach that, with a browser or with a program of theirs,
 * and the app works with the rights of the one who has started it. So each start makes a new random key. It is in `running.json`, in the
 * user's own folder, which Windows keeps from other users who are no administrators. Nobody sees or types it, and it never leaves the
 * app and that file. What does leave is made from it, and of no use for anything else:
 *
 * - **a ticket**, in the address that the app opens in the browser. It lets one browser in, once, so it does no harm where addresses
 *   are kept, as in the history. Whoever can read the key can make one: a second start does, to open the page of the app that runs.
 * - **a cookie**, which the browser gets for the ticket and shows with every request from then on, also for pictures.
 * - **a secret**, which the page gets for the same ticket and shows by itself (`page/app-requests.ts`): in a header, or in the address of a stream and
 *   of a WebSocket, for which a page can set no header. Both count until the app ends.
 * - **a proof**, with which the app shows a second start that it is not another program at the same port (`running.ts`).
 *
 * Each of them has the port in it, and so has the name of the cookie: browsers do not tell the ports of an address apart in cookies.
 * For the same reason any other server at 127.0.0.1 gets to see the cookie, and any website can send the browser there. That is why the
 * cookie alone opens next to nothing. What a page keeps in its storage, as it does with the secret, browsers do keep apart by port.
 *
 * Only the web server asks for the two, at one place for all routes (`web-server.ts`).
 * @module app/page-key
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { APP_NAME } from '../host/places.ts'

/** Bytes of chance in the key, and in what is only used once. */
const [KEY_BYTES, ONCE_BYTES] = [32, 16]
/** How long the browser keeps the cookie, in seconds; it counts only as long as the app runs. Without this it would be gone with the browser's last window. */
const KEPT_S = 30 * 24 * 60 * 60

/** The name of the ticket in the address. */
export const TICKET = 'open'
/** The name of the secret, behind the `#` of the page's address and in the address of a stream or a WebSocket. */
export const SECRET = 'secret'
/** The header in which the page shows the secret with everything else. */
export const SECRET_HEADER = 'x-page-secret'

/** Compare without telling by the time it takes how much of it was right. */
function isSame(shown: string, right: string): boolean {
  const [a, b] = [Buffer.from(shown), Buffer.from(right)]
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The key of one run of the app. */
export class PageKey {
  /** The key itself, for `running.json` and for nothing else. */
  readonly text: string
  /** Tickets that have been used. */
  private readonly used = new Set<string>()

  /** @param text - the key of an app that runs; left out, a new one is made. */
  constructor(text: string = randomBytes(KEY_BYTES).toString('base64url')) {
    this.text = text
  }

  /**
   * Make a ticket.
   * @param port - of the app.
   * @returns it, for the address.
   */
  ticket(port: number): string {
    const once = randomBytes(ONCE_BYTES).toString('base64url')
    return `${once}.${this.made('ticket', port, once)}`
  }

  /**
   * Take a ticket. The same one is not taken again.
   * @param ticket - as it was in the address.
   * @param port - of the app.
   * @returns whether it lets a browser in.
   */
  take(ticket: string, port: number): boolean {
    const [once = '', mark = ''] = ticket.split('.')
    if (this.used.has(once) || !isSame(mark, this.made('ticket', port, once))) return false
    this.used.add(once)
    return true
  }

  /**
   * What the browser gets for a ticket. No script can read it, and no page of another site can have it sent along.
   * @param port - of the app.
   * @returns the value of `Set-Cookie`.
   */
  cookie(port: number): string {
    return `${this.cookieName(port)}=${this.made('cookie', port)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${KEPT_S}`
  }

  /**
   * Whether a request shows the cookie.
   * @param cookies - its `Cookie` header.
   * @param port - of the app.
   * @returns true when one of them is it. There can be several with the name, from another server at this address.
   */
  isShown(cookies: string | undefined, port: number): boolean {
    const [name, right] = [`${this.cookieName(port)}=`, this.made('cookie', port)]
    return (cookies ?? '').split(';').some((cookie) => {
      const one = cookie.trim()
      return one.startsWith(name) && isSame(one.slice(name.length), right)
    })
  }

  /**
   * What the page gets for a ticket, besides the cookie. It never goes into the page as text, a log or a message.
   * @param port - of the app.
   * @returns the secret.
   */
  secret(port: number): string {
    return this.made('secret', port)
  }

  /** Whether something is the secret. */
  isSecret(shown: string, port: number): boolean {
    return isSame(shown, this.secret(port))
  }

  /**
   * Show that one has the key, without giving it away.
   * @param port - of the app.
   * @param question - chance from whoever wants to know.
   * @returns the proof.
   */
  proof(port: number, question: string): string {
    return this.made('proof', port, question)
  }

  /** Whether a proof is right. */
  isProof(shown: string, port: number, question: string): boolean {
    return isSame(shown, this.proof(port, question))
  }

  private cookieName(port: number): string {
    return `${APP_NAME}-${port}`
  }

  /** Something that only who has the key can make, for one purpose and one port. */
  private made(what: 'ticket' | 'cookie' | 'secret' | 'proof', port: number, more = ''): string {
    return createHmac('sha256', this.text).update(`${what} ${port} ${more}`).digest('base64url')
  }
}
