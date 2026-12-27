/**
 * The pictures of speech on their way to a page on a slow line, which has asked for Light mode.
 *
 * Its line may carry 0.3 Mbit/s at times and nothing at all for seconds, and it is the line of the voice as well.
 * Whatever has been written waits in front of the next sentence, in this process and all along the line, where
 * nobody can take it back or even see it. So no more than {@link IN_FLIGHT} bytes of
 * pictures are ever on their way: the page says what has arrived ({@link Receipt}), and only then the next ones go.
 * Everything else waits here, where it can be left out. A picture that could not arrive before its moment in the
 * sound is never sent, so on a line that is too slow there are fewer pictures, and after a standstill the first one
 * that goes out is one that is still to be seen.
 *
 * @module avatar/light-feed
 */
import type { Header } from './wire.ts'

/** Pictures a second, as the service counts them; of these it draws every second one. */
const FPS = 25
/** How many bytes of pictures may be on their way: a sentence that comes behind them waits 0.17 s on 0.3 Mbit/s. */
export const IN_FLIGHT = 6_000
/** The longest a picture is taken to be on its way, whatever it took the last one: that may have been a standstill. */
const LONGEST_TRIP_MS = 1_000
/** The most sentences the page can name. */
const MOST_JOBS = 200

/** What the page says of the pictures it was sent. */
export interface Receipt {
  /** How many bytes of them have arrived since the stream began. */
  readonly got: number
  /** What is heard at this moment: which sentence, and at which of its pictures it is, which is below 0 just before it. */
  readonly at: { readonly job: number; readonly n: number } | null
  /** The sentences whose pictures it still wants, in the order they are heard. */
  readonly jobs: readonly number[]
  /** The last sentence it had made when it said this: the ones after it are not in `jobs`, and wanted all the same. */
  readonly last: number
}

/** One picture that waits. */
interface Waiting {
  readonly n: number
  readonly header: Header
  readonly body: Buffer
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/**
 * Read what a page says.
 * @param body - the request.
 * @returns that; undefined when it says nothing of pictures.
 */
export function receiptOf(body: Readonly<Record<string, unknown>>): Receipt | undefined {
  const { got, at, jobs, last } = body
  if (!isCount(got) || !isCount(last) || !Array.isArray(jobs) || jobs.length > MOST_JOBS || !jobs.every(isCount)) return undefined
  const { job, n } = (typeof at === 'object' && at !== null ? at : {}) as { job?: unknown; n?: unknown }
  return { got, jobs, last, at: isCount(job) && Number.isSafeInteger(n) ? { job, n: n as number } : null }
}

export interface LightFeedOptions {
  /** Give a picture to the stream. */
  readonly send: (header: Header, body: Buffer) => void
  /** Milliseconds on any steady clock. */
  readonly now: () => number
}

export class LightFeed {
  private readonly options: LightFeedOptions
  /** The pictures that wait, by their sentence. */
  private readonly waiting = new Map<number, Waiting[]>()
  /** What was sent and has not arrived: how many bytes there had been with each picture, and when it went. */
  private sent: { readonly end: number; readonly at: number }[] = []
  private total = 0
  private got = 0
  private tripMs = 0
  private receipt: (Receipt & { readonly heardAt: number }) | undefined

  constructor(options: LightFeedOptions) {
    this.options = options
  }

  /**
   * Take a picture from the service.
   * @param header - its record. One that is not of the light feed is left out: it is fifty times as large.
   * @param body - the picture.
   */
  take(header: Header, body: Buffer): void {
    const { job, n, at } = header
    if (at === undefined || typeof job !== 'number' || typeof n !== 'number' || this.isOver(job)) return
    const pictures = this.waiting.get(job)
    if (pictures === undefined) this.waiting.set(job, [{ n, header, body }])
    else pictures.push({ n, header, body })
    this.pump()
  }

  /**
   * The page has said how far it is.
   * @param receipt - what it said.
   */
  heard(receipt: Receipt): void {
    const now = this.options.now()
    // Of two that overtook each other the later one holds.
    if (receipt.got < this.got) return
    this.got = receipt.got
    const arrived = this.sent.findLast(({ end }) => end <= receipt.got)
    if (arrived !== undefined) {
      this.tripMs = Math.min(LONGEST_TRIP_MS, now - arrived.at)
      this.sent = this.sent.filter(({ end }) => end > receipt.got)
    }
    this.receipt = { ...receipt, heardAt: now }
    for (const job of this.waiting.keys()) if (this.isOver(job)) this.waiting.delete(job)
    this.pump()
  }

  /** Every sentence was dropped. What is on its way still is. */
  clear(): void {
    this.waiting.clear()
  }

  /** Whether the page has heard this sentence or given it up. */
  private isOver(job: number): boolean {
    return this.receipt !== undefined && job <= this.receipt.last && !this.receipt.jobs.includes(job)
  }

  /** The next picture there is still time for, taken out of those that wait. */
  private next(): Waiting | undefined {
    const { receipt } = this
    const named = receipt?.jobs ?? []
    for (const job of [...named, ...[...this.waiting.keys()].filter(one => !named.includes(one))]) {
      const pictures = this.waiting.get(job)
      if (pictures === undefined) continue
      // Where the sound will be when the picture arrives. The page has said it some time after the sound was there.
      const from = receipt?.at?.job === job
        ? receipt.at.n + (this.options.now() - receipt.heardAt + this.tripMs) * FPS / 1_000
        : -Infinity
      while (pictures.length > 0) {
        const picture = pictures.shift()
        if (picture !== undefined && picture.n >= from) return picture
      }
      this.waiting.delete(job)
    }
    return undefined
  }

  private pump(): void {
    while (this.total - this.got < IN_FLIGHT) {
      const picture = this.next()
      if (picture === undefined) return
      this.total += picture.body.length
      this.sent.push({ end: this.total, at: this.options.now() })
      this.options.send(picture.header, picture.body)
    }
  }
}
