/**
 * Sees to it that the faces go on by themselves where the browser has stopped them.
 *
 * From a page that nobody sees a browser takes what it likes, and after the PC has slept, or its graphics driver was started
 * again, not all is there that was: the graphics are gone, a clip stands still, or the stream says nothing any more. Some
 * browsers do not have a clip play before the page is used. Not all of that is told. So the page itself looks, for as long as
 * somebody sees it, whether what is to move moves ({@link Going}).
 *
 * What has stood still for too long ({@link PATIENCE_MS}) is told to play again first, and is then begun anew. The pauses between
 * two tries grow ({@link PAUSES_MS}), and after the last one nothing more is tried by itself. A press and a return to the page
 * each allow one more try. The press has the clips play right away as well, since the browser may allow that only then. Where it
 * says so, nothing is begun anew before that: a new clip would be refused as well.
 *
 * Nothing is done for what waits for its turn, for its files or for the user, and none of the others is touched when one stands
 * still. After the page was away the patience begins anew.
 *
 * The clock, the timers and the page arrive as arguments; no DOM.
 */

/** How something is that is watched. */
export type Going =
  /** There is nothing to be seen of it for now, or it tries again by itself. */
  | { readonly is: 'resting' }
  /** A file was asked for: `at` is another one whenever something of it has come. */
  | { readonly is: 'asking'; readonly at: unknown }
  /** The browser has a clip, and is to open it. */
  | { readonly is: 'opening'; readonly play: () => Promise<void> }
  /** It is drawn: `at` is another one from one look to the next. */
  | { readonly is: 'moving'; readonly at: unknown; readonly play: () => Promise<void> }
  /** It could not be begun. */
  | { readonly is: 'failed' }
  /** The browser has taken the graphics away. */
  | { readonly is: 'lost' }
  /** The stream was asked for, and nothing has come back yet. */
  | { readonly is: 'calling' }
  /** The stream is there: `at` is another one whenever something has come on it. */
  | { readonly is: 'hearing'; readonly at: unknown }

/**
 * How long each may last without a change, in milliseconds. A clip that the page has opens in a moment, and the server says at
 * once that it is there. On a stream it says every 15 s that it still is.
 */
export const PATIENCE_MS: Readonly<Record<Going['is'], number>> = {
  resting: Infinity, asking: 20_000, opening: 4_000, moving: 2_000, failed: 2_000, lost: 0, calling: 8_000, hearing: 35_000,
}
/** How long to wait after each try before the next one. */
export const PAUSES_MS: readonly [number, ...number[]] = [2_000, 4_000, 8_000, 16_000, 30_000]
/** What has gone on for so long since the last try is well again, and a new trouble is a new one. */
export const CALM_MS = 30_000
/** How often to look. */
export const LOOK_MS = 500
/** After a longer gap between two looks the page was away, also when nobody has said so. */
const AWAY_MS = 3_000
/** What has not moved for this long is told to play by a press. */
const STILL_MS = 1_000

/** Something to watch. */
export interface Watched {
  /** What it is called in what is told of it. */
  readonly name: string
  look(): Going
  /** Begin it anew. */
  anew(): void
  /** Whether that costs next to nothing, so that it is tried for as long as it takes. */
  readonly isCheap?: boolean
}

/** What was done about something that stood still, or what came of it. */
export interface Rescue {
  readonly name: string
  /** What it was found as; `refused` when it was told to play, and the browser wants a press for that. */
  readonly was: Going['is'] | 'refused'
  /** How long it had been so, in milliseconds, since the page was seen again at the most. */
  readonly stillMs: number
  /** Which try to begin it anew that is, from 1 on; 0 when it was only told to play. When that was refused, how many there were before. */
  readonly tries: number
}

export interface FaceWatchDeps {
  now(): number
  setTimer(handler: () => void, delayMs: number): number
  clearTimer(id: number): void
  /** Whether anybody can see the page. */
  visible(): boolean
  /**
   * Hear of the page for as long as there is something to watch.
   * @param events - `onBack` when it may be seen again, and `onPress` inside each press on it.
   * @returns the end of that.
   */
  follow(events: { readonly onBack: () => void; readonly onPress: () => void }): () => void
  /** Told of everything that is done, and when the browser refuses it. */
  onRescue(rescue: Rescue): void
}

export interface FaceWatch {
  /**
   * Watch something.
   * @param watched - it.
   * @returns the end of that.
   */
  add(watched: Watched): () => void
  /** Look right now, because something is known to have stopped. */
  look(): void
}

/** Something that is watched, with what was seen of it. */
interface Entry {
  readonly watched: Watched
  was: Going
  /** Since when it has been like that, or since the page was seen again. */
  since: number
  /** Whether it was told to play since it moved last, and whether the browser has refused that. */
  isTold: boolean
  isRefused: boolean
  /** How often it was begun anew since it was well, when that was last, and when it may be next. */
  tries: number
  triedAt: number
  nextAt: number
  /** Until when it has time to move after a press. */
  pressedTill: number
}

/** Whether nothing has changed from one look to the next. */
const isSame = (one: Going, other: Going): boolean =>
  one.is === other.is && ('at' in one ? one.at : undefined) === ('at' in other ? other.at : undefined)

/**
 * Build the watch.
 * @param deps - the clock, the timers and the page.
 * @returns the watch, with nothing to watch yet.
 */
export function createFaceWatch(deps: FaceWatchDeps): FaceWatch {
  const entries = new Set<Entry>()
  let timer: number | undefined
  let lookedAt = deps.now()
  let isAway = false
  let unfollow: (() => void) | null = null

  /** Allow one more try, though not right behind the last one. */
  const allow = (one: Entry): void => {
    one.tries = Math.min(one.tries, PAUSES_MS.length - 1)
    one.nextAt = Math.min(one.nextAt, one.triedAt + PAUSES_MS[0])
  }

  /** The mild way: have its clip play. */
  const tell = (one: Entry, going: Going): void => {
    if (!('play' in going)) return
    one.isTold = true
    one.isRefused = false
    const stillMs = deps.now() - one.since
    going.play().catch((error: unknown) => {
      one.isRefused = typeof error === 'object' && error !== null && 'name' in error && error.name === 'NotAllowedError'
      if (one.isRefused) deps.onRescue({ name: one.watched.name, was: 'refused', stillMs, tries: one.tries })
    })
  }

  const rescue = (one: Entry, going: Going, now: number): void => {
    const { watched, since } = one
    if ('play' in going && !one.isTold) {
      one.nextAt = now + PAUSES_MS[0]
      deps.onRescue({ name: watched.name, was: going.is, stillMs: now - since, tries: 0 })
      tell(one, going)
      return
    }
    if (one.isRefused || (one.tries >= PAUSES_MS.length && watched.isCheap !== true)) return
    const pause = PAUSES_MS[Math.min(one.tries, PAUSES_MS.length - 1)] ?? 0
    Object.assign(one, { tries: one.tries + 1, triedAt: now, nextAt: now + pause, since: now, isTold: false })
    watched.anew()
    deps.onRescue({ name: watched.name, was: going.is, stillMs: now - since, tries: one.tries })
  }

  const see = (one: Entry, now: number, wasAway: boolean): void => {
    const going = one.watched.look()
    if (!isSame(going, one.was)) {
      if (going.is === one.was.is && now - one.triedAt >= CALM_MS) one.tries = 0
      Object.assign(one, { was: going, since: now, isTold: false, isRefused: false })
    }
    if (wasAway) {
      Object.assign(one, { since: now, isTold: false, isRefused: false })
      allow(one)
    }
    if (now - one.since >= PATIENCE_MS[going.is] && now >= one.nextAt) rescue(one, going, now)
  }

  const look = (): void => {
    if (timer !== undefined) deps.clearTimer(timer)
    timer = undefined
    if (!deps.visible()) {
      isAway = true
      return
    }
    const now = deps.now()
    const wasAway = isAway || now - lookedAt > AWAY_MS
    isAway = false
    lookedAt = now
    for (const one of [...entries]) see(one, now, wasAway)
    if (entries.size > 0) timer = deps.setTimer(look, LOOK_MS)
  }

  const onBack = (): void => {
    for (const one of entries) allow(one)
    look()
  }
  const onPress = (): void => {
    const now = deps.now()
    for (const one of entries) {
      const going = one.watched.look()
      if (now - one.since < STILL_MS || !isSame(going, one.was)) continue
      allow(one)
      // It is given the time to move before it is begun anew, but not once more with every press.
      if (now >= one.pressedTill) one.pressedTill = now + PAUSES_MS[0]
      one.nextAt = Math.max(one.nextAt, one.pressedTill)
      tell(one, going)
    }
  }

  return {
    look,
    add(watched: Watched): () => void {
      const now = deps.now()
      const entry: Entry = {
        watched, was: watched.look(), since: now, isTold: false, isRefused: false,
        tries: 0, triedAt: -Infinity, nextAt: -Infinity, pressedTill: -Infinity,
      }
      entries.add(entry)
      if (unfollow === null) {
        lookedAt = now
        unfollow = deps.follow({ onBack, onPress })
        look()
      }
      return () => {
        entries.delete(entry)
        if (entries.size > 0) return
        unfollow?.()
        unfollow = null
        if (timer !== undefined) deps.clearTimer(timer)
        timer = undefined
      }
    },
  }
}
