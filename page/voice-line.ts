/**
 * Getting a request of the voice across a mobile line that loses things. Only Light mode (`voice-settings.ts`) asks for it.
 *
 * **What goes wrong there.** A request can fail at once. More often it hangs: the phone changes cells, or the network its path, and
 * nobody is told, so the browser waits for up to a minute. Or the host has done what it was asked and its answer is lost. So each
 * attempt has a time, by the size of what it carries, after which it is given up and made again ({@link persevere}). That goes on
 * for {@link GIVE_UP_MS}, and begins anew when the browser is online again or the page is seen again, because whatever was on its
 * way then is lost.
 *
 * **Another connection.** The page's requests share one connection (HTTP/2), and giving a request up does not end that. After it has
 * stood still it carries again only when TCP next tries, which it does ever more rarely, so the next request would wait there as well.
 * Browsers keep requests without credentials on connections of their own, by the source of Safari's engine and by the standard, and
 * nothing here needs any. So after a failure the next attempt goes the other of the
 * two ways, and what gets through stays there. A browser that kept to one connection would be no worse off than without this.
 *
 * An answer of the host is an answer whatever it says, and is not asked for again. What must not be done twice is the caller's to
 * see to, as `say` in `voice-live-host.ts` does.
 *
 * `fetch` arrives as an argument, and a page is only listened to where there is one, so that a test needs no browser.
 */

type Fetch = typeof fetch

/**
 * For how long something is tried again, from when it was wanted. An attempt that has begun by then still gets its time. Browsers
 * give a connection up after a minute without an answer, and the next attempt then has a new one.
 */
const GIVE_UP_MS = 75_000
/** What an attempt may take beside its size: the way there and back, a new connection, and the host's work. */
const ANSWER_MS = 4_000
/** The slowest line that is waited for, in bytes per ms: 0.1 Mbit/s, which is little even on a phone. */
const SLOWEST = 12.5
/** Each attempt gets this much more time than the one before that ran out of it, should the PC need long and not the line. */
const MORE_TIME = 1.5
/** The pauses after attempts that failed at once, and the one after all further ones. The first is short: the connection may be old. */
const PAUSES_MS: readonly number[] = [300, 1_000, 2_000]
const LAST_PAUSE_MS = 3_000

/** What the user is told while something has to go again. */
export const SLOW_LINE = 'The connection is slow. Trying again…'
const NO_LINE = 'there was no connection to the PC for more than a minute.'
const NO_SERVER = 'The app does not answer on the PC.'

/** Nothing came back from the host: the request failed, took too long, or did not reach the server. */
export class LineError extends Error {
  /** @param message - why, in words for the user, should it have been the last attempt. */
  constructor(message = NO_LINE) {
    super(message)
    this.name = 'LineError'
  }
}

/** What each attempt adds to its request: what ends it, and which way it goes. */
export type Attempt = Pick<RequestInit, 'signal' | 'credentials'>

/** What {@link persevere} has to know. */
export interface Effort {
  /** How much one attempt carries, in bytes, up and down. */
  readonly bytes: number
  /** Gives it up for good. */
  readonly signal?: AbortSignal | undefined
  /** When it was wanted, in epoch ms; now when left out. */
  readonly since?: number
}

/** Whether requests go without credentials at the moment, which is the other way. */
let isOther = false
/** How many are being tried again right now. */
let struggling = 0
const listeners = new Set<() => void>()

/**
 * Whether something is being tried again right now.
 * @returns false again as soon as it has got through or was given up.
 */
export function isLineSlow(): boolean {
  return struggling > 0
}

/**
 * Subscribe to {@link isLineSlow}.
 * @param listener - called when it changes.
 * @returns the unsubscribe.
 */
export function subscribeLine(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function struggle(by: 1 | -1): void {
  const wasSlow = isLineSlow()
  struggling += by
  if (isLineSlow() !== wasSlow) for (const listener of [...listeners]) listener()
}

/** Call back when the browser is online again, and when the page is seen again. */
function onReturn(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const turned = (): void => { if (document.visibilityState === 'visible') handler() }
  window.addEventListener('online', handler)
  document.addEventListener('visibilitychange', turned)
  return () => {
    window.removeEventListener('online', handler)
    document.removeEventListener('visibilitychange', turned)
  }
}

/**
 * Whether a refusal was written on the way and not by the server, which always answers in JSON: a proxy says in
 * words that it cannot reach what is behind it.
 */
function isFromTheWay(response: Response): boolean {
  return (response.status === 502 || response.status === 504)
    && response.headers.get('content-type')?.includes('application/json') !== true
}

/**
 * Make a request once, and have all of its answer.
 * @param fetchFn - the page's fetch.
 * @param url - what is asked.
 * @param init - the request, with what the {@link Attempt} adds to it.
 * @returns the answer of the host, whatever it says, with nothing of it still on its way.
 * @throws {@link LineError} when there is none.
 */
export async function fetchWhole(fetchFn: Fetch, url: string, init: RequestInit): Promise<Response> {
  let isThere = true
  try {
    const response = await fetchFn(url, init)
    isThere = !isFromTheWay(response)
    const body = await response.arrayBuffer()
    if (isThere) return new Response(body.byteLength === 0 ? null : body, response)
  } catch {
    // What a browser says of it differs from one to the next, and tells the user nothing.
  }
  throw new LineError(isThere ? NO_LINE : NO_SERVER)
}

/**
 * Do something over the line again and again until the host has answered. One attempt is over before the next begins, and one
 * answer ends it, so there is never more than one.
 * @param attempt - does it once, and rejects with a {@link LineError} when nothing came back; anything else is the host's answer.
 * @param effort - how much it carries, and what gives it up.
 * @returns what the first attempt that got through came to.
 * @throws what the host answered; the last {@link LineError} once it has been tried for long enough; the signal's reason once
 *   that gives it up.
 */
export async function persevere<T>(attempt: (how: Attempt) => Promise<T>, { bytes, signal, since = Date.now() }: Effort): Promise<T> {
  let from = since
  /** How many attempts have run out of time, and how many have failed before that. */
  let late = 0
  let failed = 0
  let isAgain = false
  /** Ends what is on: an attempt, or the pause before the next. */
  let cut: () => void = () => undefined
  const forget = onReturn(() => {
    from = Date.now()
    late = 0
    failed = 0
    cut()
  })
  const giveUp = (): void => { cut() }
  signal?.addEventListener('abort', giveUp)
  try {
    for (;;) {
      signal?.throwIfAborted()
      const way = isOther
      const over = new AbortController()
      // A request that does not heed its signal must not hold this up.
      const cutShort = Promise.withResolvers<never>()
      cutShort.promise.catch(() => undefined)
      cut = () => {
        over.abort()
        cutShort.reject(new LineError())
      }
      const timer = setTimeout(() => {
        late += 1
        cut()
      }, (ANSWER_MS + bytes / SLOWEST) * MORE_TIME ** late)
      let problem: LineError
      try {
        return await Promise.race([attempt({ signal: over.signal, ...way ? { credentials: 'omit' } : {} }), cutShort.promise])
      } catch (error) {
        if (!(error instanceof LineError)) throw error
        problem = error
      } finally {
        clearTimeout(timer)
      }
      signal?.throwIfAborted()
      // Unless another request has found that out already.
      if (isOther === way) isOther = !way
      if (Date.now() - from >= GIVE_UP_MS) throw problem
      if (!isAgain) struggle(1)
      isAgain = true
      if (over.signal.aborted) continue
      const pause = Promise.withResolvers<undefined>()
      cut = () => { pause.resolve(undefined) }
      const rest = setTimeout(cut, PAUSES_MS[failed] ?? LAST_PAUSE_MS)
      failed += 1
      await pause.promise
      clearTimeout(rest)
    }
  } finally {
    forget()
    signal?.removeEventListener('abort', giveUp)
    if (isAgain) struggle(-1)
  }
}
