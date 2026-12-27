// The music duck's own decisions: the refcount, the release delay that keeps a
// sentence gap from flapping the music, the heartbeat, the switch that turns
// the whole thing off, and the one answer that puts it to sleep for good.
// It takes no page: fetch, both timers and the preferences are injected, so no
// request is ever made and no real timer ever runs.
import { describe, expect, it } from 'vitest'
import { HEARTBEAT_MS, RELEASE_MS, browserProcessName, createDuck } from '../../page/voice-duck.ts'
import type { Duck } from '../../page/voice-duck.ts'
import type { Fetch } from '../../page/voice-local.ts'
import type { VoiceSettings } from '../../page/voice-settings.ts'

/** An Edge user agent: `Edg/` last, exactly as Edge writes it, and `Chrome/` present too. */
const EDGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)'
  + ' Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0'

const SETTINGS: VoiceSettings = {
  stt: 'browser',
  tts: 'browser',
  pause: 'normal',
  startWithPage: true, lightMode: false, lipPictures: 'auto',
  volume: 0.85,
  duck: { enabled: true, level: 0.15, except: ['msedge.exe'] },
}

/** One POSTed body, as the host would read it. */
interface DuckPost {
  active: boolean
  level?: number
  except?: string[]
}

/** A timer the controller armed and nobody has run yet. */
interface PendingTimer {
  handle: number
  run: () => void
  ms: number
}

interface Rig {
  duck: Duck
  /** Every body POSTed to `/audio/duck`, in order. */
  posts: DuckPost[]
  /** Every route the controller asked for, so an accidental second one shows up. */
  routes: string[]
  timers: PendingTimer[]
  /** Run the one armed timer of that delay; throws when none is armed. */
  fire(ms: number): void
  /** True while a timer of that delay is armed. */
  armed(ms: number): boolean
  settings: VoiceSettings
}

/**
 * A controller over fakes.
 * @param options - the preferences to answer with, and how the route answers:
 * `json` (the app's server), `html` (an unclaimed route), `error` (a 500 with a
 * JSON body) or `throw` (a dead host).
 * @returns the controller with everything that was recorded.
 */
function rig(options: {
  settings?: VoiceSettings
  answer?: 'json' | 'html' | 'error' | 'throw'
  userAgent?: string
} = {}): Rig {
  const posts: DuckPost[] = []
  const routes: string[] = []
  const timers: PendingTimer[] = []
  const answer = options.answer ?? 'json'
  let nextHandle = 0
  const state: Rig = {
    posts,
    routes,
    timers,
    settings: options.settings ?? SETTINGS,
    fire: (ms) => {
      const index = timers.findIndex(timer => timer.ms === ms)
      const timer = timers[index]
      if (timer === undefined) throw new Error('no timer armed for ' + String(ms) + 'ms')
      timers.splice(index, 1)
      timer.run()
    },
    armed: ms => timers.some(timer => timer.ms === ms),
    duck: createDuck({
      // Narrowed to what the controller actually sends — a relative route and
      // a JSON string body — rather than the whole of `fetch`'s input union.
      fetchFn: ((route: string, init?: { body?: string }): Promise<Response> => {
        routes.push(route)
        posts.push(JSON.parse(init?.body ?? '{}') as DuckPost)
        if (answer === 'throw') return Promise.reject(new Error('connection refused'))
        const html = answer === 'html'
        return Promise.resolve({
          ok: answer !== 'error',
          headers: { get: () => (html ? 'text/html; charset=utf-8' : 'application/json') },
        } as unknown as Response)
      }) as unknown as Fetch,
      settings: () => state.settings,
      userAgent: options.userAgent ?? EDGE_UA,
      setTimer: (run, ms) => {
        nextHandle += 1
        timers.push({ handle: nextHandle, run, ms })
        return nextHandle
      },
      clearTimer: (handle) => {
        const index = timers.findIndex(timer => timer.handle === handle)
        if (index >= 0) timers.splice(index, 1)
      },
    }),
  }
  return state
}

/** Let the POST's own promise settle, so a route that went quiet has said so. */
function flush(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0) })
}

describe('the duck refcount', () => {
  it('posts the level and the exclusions on the first begin', () => {
    const live = rig()
    live.duck.begin()
    expect(live.routes).toEqual(['/audio/duck'])
    expect(live.posts).toEqual([{ active: true, level: 0.15, except: ['msedge.exe'] }])
  })

  it('posts nothing more while further sounds begin', () => {
    const live = rig()
    live.duck.begin()
    live.duck.begin()
    live.duck.begin()
    expect(live.posts).toHaveLength(1)
  })

  it('holds the music down until the LAST sound has ended', () => {
    const live = rig()
    live.duck.begin()
    live.duck.begin()
    live.duck.end()
    expect(live.armed(RELEASE_MS)).toBe(false)
    live.duck.end()
    expect(live.armed(RELEASE_MS)).toBe(true)
    live.fire(RELEASE_MS)
    expect(live.posts[1]).toEqual({ active: false })
  })

  it('releases nothing for an end that no begin paid for', () => {
    const live = rig()
    live.duck.end()
    live.duck.end()
    expect(live.posts).toEqual([])
    expect(live.timers).toEqual([])
  })
})

describe('the release delay', () => {
  it('waits it out before letting the music back up', () => {
    const live = rig()
    live.duck.begin()
    live.duck.end()
    expect(live.posts).toHaveLength(1)
    live.fire(RELEASE_MS)
    expect(live.posts).toEqual([
      { active: true, level: 0.15, except: ['msedge.exe'] },
      { active: false },
    ])
  })

  it('keeps the duck it already holds when a new sound starts inside the window', () => {
    const live = rig()
    live.duck.begin()
    live.duck.end()
    live.duck.begin()
    expect(live.armed(RELEASE_MS)).toBe(false)
    expect(live.posts).toHaveLength(1)
    live.duck.end()
    live.fire(RELEASE_MS)
    expect(live.posts).toHaveLength(2)
    expect(live.posts[1]).toEqual({ active: false })
  })

  it('arms one release, not one per end', () => {
    const live = rig()
    live.duck.begin()
    live.duck.end()
    live.duck.begin()
    live.duck.end()
    expect(live.timers.filter(timer => timer.ms === RELEASE_MS)).toHaveLength(1)
  })
})

describe('the heartbeat', () => {
  it('re-posts while the duck is held', () => {
    const live = rig()
    live.duck.begin()
    live.fire(HEARTBEAT_MS)
    expect(live.posts).toHaveLength(2)
    expect(live.posts[1]).toEqual({ active: true, level: 0.15, except: ['msedge.exe'] })
    live.fire(HEARTBEAT_MS)
    expect(live.posts).toHaveLength(3)
  })

  it('carries the level the preferences hold NOW, not the one the read began with', () => {
    const live = rig()
    live.duck.begin()
    live.settings = { ...SETTINGS, duck: { enabled: true, level: 0.5, except: [] } }
    live.fire(HEARTBEAT_MS)
    // The empty list still carries this browser: see the exclusions describe below.
    expect(live.posts[1]).toEqual({ active: true, level: 0.5, except: ['msedge.exe'] })
  })

  it('stops once the music has been let back up', () => {
    const live = rig()
    live.duck.begin()
    live.duck.end()
    live.fire(RELEASE_MS)
    expect(live.armed(HEARTBEAT_MS)).toBe(false)
  })
})

describe('browserProcessName', () => {
  it('names Edge, which carries a Chrome token too', () => {
    expect(browserProcessName(EDGE_UA)).toBe('msedge.exe')
  })

  it('names Opera, which carries a Chrome token too', () => {
    expect(browserProcessName('Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36 OPR/125.0.0.0')).toBe('opera.exe')
  })

  it('names Firefox', () => {
    expect(browserProcessName('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0'))
      .toBe('firefox.exe')
  })

  it('names Chrome only once the derivatives are ruled out', () => {
    expect(browserProcessName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0.0.0 Safari/537.36'))
      .toBe('chrome.exe')
  })

  it('names nothing for a browser it cannot place', () => {
    expect(browserProcessName('Mozilla/5.0 (Macintosh) Version/18.0 Safari/605.1.15')).toBeUndefined()
    expect(browserProcessName('')).toBeUndefined()
  })
})

describe('the browser the page is running in', () => {
  it('is excluded even when the user’s own list leaves it out', () => {
    const live = rig({ settings: { ...SETTINGS, duck: { enabled: true, level: 0.2, except: ['spotify.exe'] } } })
    live.duck.begin()
    expect(live.posts[0]).toEqual({ active: true, level: 0.2, except: ['spotify.exe', 'msedge.exe'] })
  })

  it('is not repeated when the list already names it', () => {
    const live = rig()
    live.duck.begin()
    expect(live.posts[0]).toEqual({ active: true, level: 0.15, except: ['msedge.exe'] })
  })

  it('adds nothing for a user agent it cannot place', () => {
    const live = rig({ userAgent: 'Mozilla/5.0 (Macintosh) Version/18.0 Safari/605.1.15' })
    live.duck.begin()
    expect(live.posts[0]).toEqual({ active: true, level: 0.15, except: ['msedge.exe'] })
  })
})

describe('the ducking switch', () => {
  it('does nothing at all while it is off', () => {
    const live = rig({ settings: { ...SETTINGS, duck: { enabled: false, level: 0.15, except: [] } } })
    live.duck.begin()
    live.duck.end()
    expect(live.posts).toEqual([])
    expect(live.timers).toEqual([])
  })

  it('leaves nothing behind when it is turned off mid-read', () => {
    const live = rig()
    live.duck.begin()
    live.settings = { ...SETTINGS, duck: { enabled: false, level: 0.15, except: [] } }
    live.duck.end()
    live.fire(RELEASE_MS)
    expect(live.posts[1]).toEqual({ active: false })
  })
})

describe('a route that the app’s server does not have', () => {
  it('goes quiet after an answer that is not JSON, and stays quiet', async () => {
    const live = rig({ answer: 'html' })
    live.duck.begin()
    await flush()
    expect(live.timers).toEqual([])
    live.duck.end()
    live.duck.begin()
    live.duck.end()
    expect(live.posts).toHaveLength(1)
  })

  it('goes quiet on a non-2xx answer', async () => {
    const live = rig({ answer: 'error' })
    live.duck.begin()
    await flush()
    live.duck.begin()
    expect(live.posts).toHaveLength(1)
  })

  it('goes quiet on a fetch that threw', async () => {
    const live = rig({ answer: 'throw' })
    live.duck.begin()
    await flush()
    live.duck.begin()
    expect(live.posts).toHaveLength(1)
  })

  it('never posts the restore it could not have ducked with', async () => {
    const live = rig({ answer: 'html' })
    live.duck.begin()
    await flush()
    live.duck.dispose()
    expect(live.posts).toHaveLength(1)
  })
})

describe('dispose', () => {
  it('lets the music back up at once when the duck is still held', () => {
    const live = rig()
    live.duck.begin()
    live.duck.dispose()
    expect(live.posts[1]).toEqual({ active: false })
    expect(live.timers).toEqual([])
  })

  it('drops a release that had not fired yet, restoring in its place', () => {
    const live = rig()
    live.duck.begin()
    live.duck.end()
    expect(live.armed(RELEASE_MS)).toBe(true)
    live.duck.dispose()
    expect(live.timers).toEqual([])
    expect(live.posts).toEqual([
      { active: true, level: 0.15, except: ['msedge.exe'] },
      { active: false },
    ])
  })

  it('posts nothing for a controller that was holding nothing', () => {
    const live = rig()
    live.duck.dispose()
    expect(live.posts).toEqual([])
  })

  it('stays disposed', () => {
    const live = rig()
    live.duck.dispose()
    live.duck.begin()
    expect(live.posts).toEqual([])
  })
})
