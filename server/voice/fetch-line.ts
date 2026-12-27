/**
 * Lets one download at a time have the connection of this PC, also when several parts of the app fetch something: two at once would only slow each
 * other down. Whoever asks first has it first.
 * @module voice/fetch-line
 */

/** The connection, and who waits for it. */
export class FetchLine {
  /** Settles when all who have asked so far have given it back. */
  private last: Promise<void> = Promise.resolve()

  /**
   * Wait until nobody else has it, and take it.
   * @param signal - ends the waiting.
   * @returns how to give it back; more than once does nothing.
   */
  async take(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted()
    const before = this.last
    const { promise, resolve: giveBack } = Promise.withResolvers<void>()
    this.last = before.then(() => promise)
    await Promise.race([before, new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })])
    if (!signal.aborted) return giveBack
    giveBack()
    throw signal.reason
  }
}
