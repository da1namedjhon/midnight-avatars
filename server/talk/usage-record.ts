/**
 * The local record of what the talk costs in tokens: one line for each message of a front model, whatever it was for. Claude Code
 * keeps no transcript of a front process, so without this nobody could count them.
 *
 * Nothing of what was said is in it. A line has when and in which session it was, which avatar spoke, the full name of the
 * model, the id of the message, and four counts; see {@link Used}.
 *
 * ## Counting
 *
 * What Claude Code tells of a message are running totals and not steps: at its beginning, with each of its blocks, and once more at its
 * end. So the highest of each count is taken, and a message is written once, when it is over. One that was cut off is written with what was
 * told until then. That is all that was read, but of what it had written only the first few tokens, because Claude Code tells the rest of
 * that at the end alone. What a search on the web uses by itself is no message, so it is missing.
 *
 * The background worker has transcripts and is not written here.
 *
 * @module talk/usage-record
 */

import type { ClaudeMessage } from './claude-process.ts'
import type { Place } from './two-voices.ts'

/** Which avatar a message belongs to. */
export interface Who {
  /** Which of several it is; absent with one. */
  place?: Place
  /** Its id; '' for none. */
  avatar: string
  /** What it is called by then, so that a line can still be told when it is deleted; '' when that is not known. */
  name: string
}

/** What one message has used. */
export interface Used extends Who {
  /** Epoch ms it began. */
  at: number
  /** The full name of the model, and not the alias it was asked for by. */
  model: string
  /** The id of the message, by which nothing is counted twice. */
  message: string
  /** Read at the full price; what the cache had or took is not in it. */
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** It was cut off, so more was written than `outputTokens` says. */
  cut?: true
}

/** The counts, with their names in a message. */
const COUNTS = {
  inputTokens: 'input_tokens', outputTokens: 'output_tokens', cacheReadTokens: 'cache_read_input_tokens', cacheWriteTokens: 'cache_creation_input_tokens',
} as const
const COUNT_NAMES = Object.keys(COUNTS) as (keyof typeof COUNTS)[]

const recordIn = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/** What the first line of a persona is; `characterOf` in `avatar/faces.ts` writes it. */
const NAMED = /^Your name is (.+?)\.(?: This name counts\b.*)?$/

/**
 * What an avatar is called that talks alone. The session knows only its persona then, which begins with the name.
 * @param persona - its persona.
 * @returns the name; '' when the persona does not say.
 */
export function nameIn(persona: string): string {
  return NAMED.exec(persona.split('\n', 1)[0] ?? '')?.[1] ?? ''
}

/** Adds up the messages of one front process out of what it prints. */
export class UsageReader {
  private readonly who: () => Who
  private readonly write: (used: Used) => void
  /** The message under way. */
  private open: Used | undefined
  /** The id of the last one that was written. */
  private written = ''

  /**
   * @param who - who is speaking, asked when a message begins.
   * @param write - takes each message that is over. It must not hold anything up.
   */
  constructor(who: () => Who, write: (used: Used) => void) {
    this.who = who
    this.write = write
  }

  /**
   * Take in a line that the process has printed.
   * @param line - any of them.
   */
  read(line: ClaudeMessage): void {
    switch (line['type']) {
      case 'stream_event': {
        const event = recordIn(line['event'])
        if (event?.['type'] === 'message_start') this.take(recordIn(event['message']))
        else if (event?.['type'] === 'message_delta') {
          this.count(event['usage'])
          this.stopped(recordIn(event['delta']))
        } else if (event?.['type'] === 'message_stop') this.end()
        break
      }
      case 'assistant':
        // It repeats a message that was streamed, and is all there is of one that was not.
        this.take(recordIn(line['message']))
        break
      case 'result':
        this.end()
        break
      default:
        break
    }
  }

  /** The message under way is over, also because the process is gone. */
  end(): void {
    const { open } = this
    if (open === undefined) return
    this.open = undefined
    this.written = open.message
    // What Claude Code says itself, such as that there is no login, has cost nothing.
    if (COUNT_NAMES.some(name => open[name] > 0)) this.write(open)
  }

  /** Take in what is told of a message, which is another one than before if it has another id. */
  private take(message: Record<string, unknown> | undefined): void {
    const { id, model, usage } = message ?? {}
    if (typeof id !== 'string' || typeof model !== 'string' || id === this.written) return
    if (this.open?.message !== id) {
      this.end()
      this.open = { at: Date.now(), ...this.who(), model, message: id, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cut: true }
    }
    this.count(usage)
    this.stopped(message)
  }

  private count(usage: unknown): void {
    const { open } = this
    const told = recordIn(usage)
    if (open === undefined || told === undefined) return
    for (const name of COUNT_NAMES) {
      const count = told[COUNTS[name]]
      if (typeof count === 'number' && count > open[name]) open[name] = count
    }
  }

  /** A message that came to its end says why it stopped; one that was cut off does not. */
  private stopped(message: Record<string, unknown> | undefined): void {
    if (typeof message?.['stop_reason'] === 'string') delete this.open?.cut
  }
}
