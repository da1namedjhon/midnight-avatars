/**
 * A mobile line for a test to play: so many bits a second in each direction, shared by all that is on its way there, a
 * round trip, and what goes wrong on one. It runs on the clock of the test, so that has to be a fake one.
 *
 * As a browser does it, all requests go over one connection, and giving one up does not end that. One without credentials
 * goes over another, unless the browser is said to have only one. When the line has been dead, the connections that were open
 * then are not simply back with it: {@link Trouble.how} says what becomes of them.
 */
import type { Fetch } from '../../page/voice-local.ts'

/** Some time in which nothing gets through, in ms on the test's clock. */
export interface Trouble {
  readonly from: number
  readonly to: number
  /**
   * What the connections do that were open when it began. `late`: they go on when TCP tries again by itself, which it does ever
   * more rarely. `gone`: never again, which the browser only finds out after a minute. `refused`: every request fails at once for
   * as long as it lasts.
   */
  readonly how: 'late' | 'gone' | 'refused'
}

/** What a request and an answer weigh beside their bodies. */
const HEAD_BYTES = 500
/** After how long without an answer the browser gives a connection up, with all that is on it. */
const BROWSER_GIVES_UP_MS = 60_000
/** When TCP sends again what was not acknowledged, in ms after the first time. */
const TCP_AGAIN_MS = [500, 1_500, 3_500, 7_500, 15_500, 31_500, 63_500]
/** How often it knocks for a new connection. */
const KNOCK_MS = 1_000
const STEP_MS = 5

const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

/** One connection. What is on it stands still until {@link from}, and fails once it is over. */
interface Connection { from: number; readonly over: AbortController }

class Freight {
  arrived: () => void = () => undefined
  constructor(private left: number, readonly over: Connection, private readonly count: (bytes: number) => void) {}
  move(bytes: number): void {
    const moved = Math.min(bytes, this.left)
    this.left -= moved
    this.count(moved)
    if (this.left <= 0) this.arrived()
  }
}

export class Line {
  /** Bytes that have gone up, by path. */
  readonly sent = new Map<string, number>()
  /** Every request, with when it was made. */
  readonly requests: { readonly path: string; readonly at: number; readonly init: RequestInit | undefined }[] = []
  private readonly up = new Set<Freight>()
  private readonly down = new Set<Freight>()
  private readonly connections = new Map<string, Connection>()
  private readonly troubles: Trouble[] = []

  constructor(
    rates: { up: number; down: number },
    private readonly tripMs: number,
    private readonly host: (url: string, init: RequestInit | undefined) => Promise<Response>,
    private readonly hasOnlyOne = false,
  ) {
    this.connections.set('usual', { from: 0, over: new AbortController() })
    setInterval(() => {
      const now = Date.now()
      for (const [freights, rate] of [[this.up, rates.up], [this.down, rates.down]] as const) {
        const moving = [...freights].filter(one => one.over.from <= now)
        for (const freight of moving) freight.move(rate * 1_000_000 / 8 * STEP_MS / 1_000 / moving.length)
      }
    }, STEP_MS)
  }

  /** Have the line fail for a while that begins now or later. */
  fail(trouble: Trouble): void {
    this.troubles.push(trouble)
    const { from, to, how } = trouble
    const again = from + (TCP_AGAIN_MS.find(ms => from + ms >= to) ?? Infinity)
    setTimeout(() => {
      for (const one of [...this.connections.values()]) {
        if (how === 'refused') this.close(one)
        else one.from = how === 'gone' ? Infinity : again
        if (how === 'gone') setTimeout(() => { this.close(one) }, BROWSER_GIVES_UP_MS)
      }
    }, from - Date.now())
  }

  private close(connection: Connection): void {
    for (const [name, one] of this.connections) if (one === connection) this.connections.delete(name)
    connection.over.abort(new TypeError('Load failed'))
  }

  readonly fetchFn = (async (url: string, init?: RequestInit): Promise<Response> => {
    const body = init?.body as string | ArrayBuffer | Uint8Array | undefined
    const path = url.split('?')[0] ?? ''
    this.requests.push({ path, at: Date.now(), init })
    init?.signal?.throwIfAborted()
    const now = Date.now()
    const trouble = this.troubles.find(one => one.from <= now && now < one.to)
    if (trouble?.how === 'refused') {
      await wait(50)
      throw new TypeError('Load failed')
    }
    const name = init?.credentials === 'omit' && !this.hasOnlyOne ? 'other' : 'usual'
    // A new one is there after a knock that gets through and two round trips.
    const over = this.connections.get(name) ?? {
      from: now + 2 * this.tripMs + (trouble === undefined ? 0 : Math.ceil((trouble.to - now) / KNOCK_MS) * KNOCK_MS),
      over: new AbortController(),
    }
    this.connections.set(name, over)
    const lost = new AbortController()
    for (const signal of [over.over.signal, init?.signal]) signal?.addEventListener('abort', () => { lost.abort(signal.reason) })
    const timer = setTimeout(() => { this.close(over) }, BROWSER_GIVES_UP_MS)
    const size = body === undefined ? 0 : typeof body === 'string' ? body.length : body.byteLength
    try {
      await this.carry(this.up, HEAD_BYTES + size, over, lost.signal, (bytes) => {
        this.sent.set(path, (this.sent.get(path) ?? 0) + bytes)
      })
      await wait(this.tripMs / 2)
      // The host does its part whether or not somebody still waits for it.
      const answer = await this.host(url, init)
      const bytes = await answer.arrayBuffer()
      lost.signal.throwIfAborted()
      await wait(this.tripMs / 2)
      await this.carry(this.down, HEAD_BYTES + bytes.byteLength, over, lost.signal)
      return new Response(bytes, answer)
    } finally {
      clearTimeout(timer)
    }
  }) as Fetch

  private async carry(
    way: Set<Freight>, bytes: number, over: Connection, signal: AbortSignal, count: (bytes: number) => void = () => undefined,
  ): Promise<void> {
    signal.throwIfAborted()
    const freight = new Freight(bytes, over, count)
    way.add(freight)
    try {
      await new Promise<void>((resolve, reject) => {
        freight.arrived = resolve
        signal.addEventListener('abort', () => { reject(signal.reason as Error) })
      })
    } finally {
      way.delete(freight)
    }
  }
}

/** A line as it was once measured on a phone out of doors. */
export const MOBILE = { rates: { up: 0.2, down: 0.3 }, tripMs: 80 }
