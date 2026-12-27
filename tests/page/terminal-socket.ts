/**
 * The WebSocket a terminal's output comes over, for the specs that draw one: what
 * the page opened, and what a host sends on it, in the messages of
 * `server/host/terminal.ts`.
 */

/** What a case can have happen on a socket. */
export type SocketEvent = 'open' | 'message' | 'reset' | 'exit' | 'error'

/** One socket the page opened. */
export class FakeSocket {
  /** Every socket since the case began, the newest last. */
  static all: FakeSocket[] = []
  /** Whether the page has closed it. */
  closed = false
  /** Its address without the host. */
  readonly url: string
  readonly protocol: string
  private readonly listeners = new Map<string, ((event: Event) => void)[]>()

  constructor(url: URL) {
    this.url = url.pathname + url.search
    this.protocol = url.protocol
    FakeSocket.all.push(this)
  }

  addEventListener(kind: string, handler: (event: Event) => void): void {
    this.listeners.set(kind, [...this.listeners.get(kind) ?? [], handler])
  }

  close(): void { this.closed = true }

  /**
   * Have the host do something.
   * @param kind - `open` says that it serves the session, `error` drops the connection,
   *   and the others are what they say.
   * @param data - the output, or what comes with an exit; for `open`, when the session
   *   started, and for `error`, the code it is closed with.
   * @param offset - where the output ends.
   */
  emit(kind: SocketEvent, data?: unknown, offset = '1'): void {
    switch (kind) {
      case 'open': this.send({ event: 'start', createdAt: data ?? 1 }); return
      case 'message': this.send({ event: 'output', seq: Number(offset), data }); return
      case 'reset': this.send({ event: 'reset', offset: 0 }); return
      case 'exit': this.send({ event: 'exit', ...data as object }); return
      case 'error': this.tell('close', { code: data ?? 1006 })
    }
  }

  /** Deliver one message. */
  send(message: object): void { this.tell('message', { data: JSON.stringify(message) }) }

  private tell(kind: string, event: object): void {
    for (const handler of this.listeners.get(kind) ?? []) handler(event as Event)
  }
}
