/**
 * How much of a talk the front process carries along, which is what every one of its replies costs: Claude reads
 * all of it again each time. `session.ts` puts a fresh process in its place when that has grown far, or when the
 * prompt cache has run out and all of it would have to be written there anew.
 *
 * Pure: it is fed the events of the CLI's stream.
 *
 * @module talk/front-context
 */

/**
 * Why a front process took the place of another. The record of the turns has these words too.
 *
 * - `long`: the talk had grown by more than the limit;
 * - `cold`: nothing was said for so long that the prompt cache had run out, or was about to;
 * - `choice`: the user chose another model or effort;
 * - `ended`: the one before had stopped by itself.
 */
export type FreshWhy = 'long' | 'cold' | 'choice' | 'ended'

/** The tokens Claude read for one message, however they were paid for. */
const READ_FIELDS = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const

/** The size of what one front process has been sent so far, in tokens. */
export class FrontContext {
  private first: number | undefined
  private last: number | undefined

  /** How large it was at the last message; undefined before the first one, or when the CLI does not tell. */
  get tokens(): number | undefined {
    return this.last
  }

  /**
   * By how much it has grown since the first message. What that one brought along, such as a long recap, does not
   * count, so a fresh process is never replaced for what it began with.
   */
  get grown(): number {
    return this.last === undefined || this.first === undefined ? 0 : this.last - this.first
  }

  /**
   * Take in an event of the stream.
   * @param event - any of them; only a `message_start` with its `usage` says something.
   * @returns whether it did.
   */
  read(event: Record<string, unknown> | undefined): boolean {
    if (event?.['type'] !== 'message_start') return false
    const usage = (event['message'] as { usage?: Record<string, unknown> } | undefined)?.usage
    const counts = READ_FIELDS.map(name => usage?.[name]).filter(count => typeof count === 'number')
    if (counts.length === 0) return false
    this.last = counts.reduce((sum, count) => sum + count, 0)
    this.first ??= this.last
    return true
  }
}
