/**
 * Whether the page is drawn for in large pictures: it asks, and this sees to it that the service
 * draws them while there is a sharp version and memory for it, and tells the page how it stands.
 *
 * Only what the page has to know is said: `loading`, `ready` and `off`, with the reason. The
 * service decides about its own speed and the graphics card, and tries again by itself; the
 * memory of the computer is watched from here, where all of it can be seen.
 *
 * @module avatar/large
 */
import type { Header } from './wire.ts'

/** Why there are only small pictures; '' when no large ones are asked for, or the face is not up; `double` when there is more than one face. */
export interface NotLarge {
  readonly why: '' | 'none' | 'slow' | 'memory' | 'failed' | 'double'
  /** The same in words for the user. */
  readonly message: string
}

export interface LargeOptions {
  /**
   * Whether something is in the way.
   * @param loaded - whether the large pictures are in memory already.
   * @returns what it is; undefined when they can be had.
   */
  readonly obstacle: (loaded: boolean) => NotLarge | undefined
  /**
   * Tell the service whether to draw large pictures. It answers through {@link LargePictures.heard}.
   * @param on - whether.
   * @returns false when there is none that could hear it.
   */
  readonly ask: (on: boolean) => boolean
  /** Tell the page. */
  readonly tell: (header: Header) => void
  /** How often the memory is looked at while they are asked for. */
  readonly watchMs: number
}

const NOT_ASKED: NotLarge = { why: '', message: '' }

export class LargePictures {
  private readonly options: LargeOptions
  private wanted = false
  /** Whether the service was told to draw them. */
  private asked = false
  private told = ''
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(options: LargeOptions) {
    this.options = options
  }

  /**
   * What the page asks for. It is answered each time.
   * @param on - whether it wants large pictures.
   */
  want(on: boolean): void {
    this.wanted = on
    this.told = ''
    clearInterval(this.timer)
    if (on) {
      this.timer = setInterval(() => { this.look() }, this.options.watchMs)
      this.timer.unref()
      this.look(true)
      return
    }
    this.stop()
    this.say('off', NOT_ASKED)
  }

  /** The page has gone, and the next one has not asked for anything. */
  leave(): void {
    clearInterval(this.timer)
    this.wanted = false
    this.told = ''
    this.stop()
  }

  /**
   * Look again whether they can be had: the service, the face or the memory may have changed.
   * @param again - whether to ask a service that was asked already, which says once more how it stands.
   */
  look(again = false): void {
    if (!this.wanted) return
    const obstacle = this.options.obstacle(this.asked)
    if (obstacle === undefined) {
      if (!again && this.asked) return
      // Set first: it may answer at once.
      this.asked = true
      if (!this.options.ask(true)) this.asked = false
      return
    }
    this.stop()
    this.say('off', obstacle)
  }

  /**
   * What the service says about them.
   * @param header - its record.
   */
  heard(header: Header): void {
    if (!this.asked) return
    this.say(String(header['state']), { why: String(header['why']) as NotLarge['why'], message: String(header['message']) })
  }

  private stop(): void {
    const { asked } = this
    // First: its answer to that is no news.
    this.asked = false
    if (asked) this.options.ask(false)
  }

  private say(state: string, { why, message }: NotLarge): void {
    // Not by the message: how much memory is free changes all the time.
    const now = `${state} ${why}`
    if (now === this.told) return
    this.told = now
    this.options.tell({ type: 'hd', state, why, message })
  }
}
