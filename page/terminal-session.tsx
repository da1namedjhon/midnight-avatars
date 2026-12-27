/**
 * One terminal of the server on an xterm.js screen: the emulator and its addons, the
 * output stream, the keystrokes on their way back, and the size the two agree on. The
 * live voice session has its Claude Code on it (`VoiceTerminal.tsx`).
 *
 * The session belongs to the host and outlives the screen. Raw bytes arrive over
 * `/terminal/stream` ({@link followOutput}), and everything the emulator produces -
 * arrows, Tab, Ctrl-D, a bracketed paste, mouse reports - goes back verbatim
 * through `/terminal/input`. Whoever uses this says which session is on the screen
 * ({@link TerminalSession.attach}) and draws everything around it.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MutableRefObject, ReactElement } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import type { ITheme } from '@xterm/xterm'
import { appEvents, appFetch, appSocket } from './app-requests.ts'
import { isRemotePage } from './remote-page.ts'
import { scrollByTouch } from './terminal-touch.ts'

/**
 * State of the raw output stream: `absent` is a host that does not serve this
 * session's stream, which no reconnect can repair; `retry` is a drop that is being
 * worked on, and `lost` one that has gone on for long, or that nothing can mend
 * because the host has started anew without the session.
 */
export type TermStream = 'idle' | 'open' | 'retry' | 'lost' | 'absent'

/** Quiet period a resize must survive before the host is told, in milliseconds. */
const TERM_RESIZE_MS = 300
/** Quiet period keystrokes coalesce over, so a paste costs one request rather than one per byte. */
const TERM_INPUT_MS = 8
/**
 * For how long a screen has to be left alone before a key or a press in it counts as
 * working there again, in milliseconds. Another page can only have given the session its
 * own size in such a pause, because one person types in one place.
 */
export const TERM_AGAIN_MS = 3_000
/** Text size of a screen, in CSS pixels, and that on the phone, where it gives about 53 columns. */
const TERM_FONT_PX = 13
const TERM_PHONE_FONT_PX = 12
/** Scrollback the emulator keeps, in lines. */
const TERM_SCROLLBACK = 10000
/** Cell font: the Windows Terminal faces first, then the platform monospace. */
const TERM_FONT = "'Cascadia Mono', 'Cascadia Code', Consolas, 'Courier New', ui-monospace, monospace"
/** What is said when a request does not get through. What the browser says of it names itself and not what is down. */
export const TERM_UNREACHABLE = 'The app\u2019s server does not answer. Is it still running?'
/** What a rejected `/terminal/resize` says, naming the gesture that retries it. */
const TERM_RESIZE_FAILED = 'The terminal kept its old size. Change the size of the window to try again.'
/** Consecutive stream drops before it stops counting as a reconnect. */
const TERM_STREAM_RETRIES = 5
/** Wait before the first attempt to reconnect, in milliseconds; each further one waits twice as long. */
const TERM_RECONNECT_MS = 1000
/** The longest such wait. */
const TERM_RECONNECT_MAX_MS = 5000
/** What the host closes a WebSocket with whose session it does not have (`server/host/terminal.ts`). */
const TERM_NO_SESSION = 4404

/**
 * VS Code Dark+, with exactly three entries lifted for contrast: `brightBlack`
 * (prompts, comments, `git status` hints) has only 2.90:1 there on the emulator's own
 * `#1e1e1e`, `blue` (directories in `ls`) 3.43:1 and `red` 3.24:1. The lifted values are
 * VS Code's own bright variants, so that a program still reads as the palette it was
 * drawn against. Everything else is Dark+ verbatim: the palette of a terminal belongs to
 * the programs in it, and only what is around it is in the colours of the page.
 */
const TERM_THEME: ITheme = {
  background: '#1e1e1e',
  foreground: '#cccccc',
  cursor: '#aeafad',
  cursorAccent: '#1e1e1e',
  selectionBackground: '#264f78',
  black: '#000000',
  red: '#f14c4c',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#3b8eea',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#7f7f7f',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#e5e5e5',
}

/** POST a JSON body to one terminal route. */
export function termPost(path: string, body: unknown): Promise<Response> {
  return appFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

/**
 * Decode what the host sent. It JSON-encodes everything, which is what lets control
 * bytes and newlines survive the framing of server-sent events.
 * @param event - the delivered message, whose `data` carries the encoded payload.
 * @returns the decoded value, or undefined for a frame that will not parse.
 */
function eventJson(event: Event): unknown {
  try {
    return JSON.parse((event as MessageEvent<string>).data) as unknown
  } catch {
    // A truncated frame is dropped rather than taking the pane down with it.
    return undefined
  }
}

/**
 * Read the exit status the host reports.
 * @param payload - what came with the exit.
 * @returns the code, or null for a signal death and for an unreadable frame.
 */
function exitCodeOf(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null || !('exitCode' in payload)) return null
  return typeof payload.exitCode === 'number' ? payload.exitCode : null
}

/** How far a screen has got with its session, which is where the next connection goes on. */
interface Progress {
  /** Cursor just past the newest output it has; null before any. */
  offset: string | null
  /** When the session started, by which it is told from a later one under the same id; null while the host has not said. */
  createdAt: number | null
}

/** What becomes of a session's output, whichever way it comes. */
interface OutputListener {
  /** A connection is open, and goes on from the offset there was, or with everything the host keeps when there was none. */
  onOpen: () => void
  onOutput: (data: string) => void
  /** The host no longer keeps what follows the offset: everything it does keep comes next. */
  onReset: () => void
  /** The program has ended, and the host says so with this. No connection is open after it. */
  onExit: (payload: unknown) => void
  /** There is no connection now. @param isFinal - whether none will be tried any more. */
  onDown: (state: 'retry' | 'lost' | 'absent', isFinal: boolean) => void
}

/**
 * Ask a host that did not open a WebSocket whether it would; the page is not told
 * why one failed.
 * @returns `socket` when it serves them, `events` when it is older and has only the
 *   event stream, `none` when it has no terminals for this page, and `down` when it
 *   does not answer.
 */
async function askHost(): Promise<'socket' | 'events' | 'none' | 'down'> {
  try {
    const response = await appFetch('/terminal/sessions')
    // A web server may answer a path it does not know with the page itself.
    if (!response.ok || !(response.headers.get('content-type') ?? '').includes('application/json')) return 'none'
    const { socket } = (await response.json()) as { socket?: boolean }
    return socket === true ? 'socket' : 'events'
  } catch {
    return 'down'
  }
}

/**
 * Follow a session's output, and go on from the same byte after a drop, for as long
 * as it takes. The output comes over a WebSocket: those are not among the six
 * connections a browser opens to one host for all its tabs together, so any number of
 * terminals can be followed at once. A host from before that has server-sent events,
 * each of which does take one of the six.
 * @param session - the session.
 * @param progress - how far the screen is; moved on as output arrives.
 * @param listener - what becomes of it.
 * @returns stops following.
 */
function followOutput(session: string, progress: Progress, listener: OutputListener): () => void {
  let stopped = false
  let close = (): void => undefined
  let timer = 0
  let drops = 0

  const stop = (): void => {
    stopped = true
    window.clearTimeout(timer)
    close()
  }
  const opened = (): void => {
    drops = 0
    listener.onOpen()
  }
  const dropped = (): void => {
    drops += 1
    listener.onDown(drops >= TERM_STREAM_RETRIES ? 'lost' : 'retry', false)
  }
  const reconnect = (): void => {
    dropped()
    timer = window.setTimeout(connect, Math.min(TERM_RECONNECT_MS * 2 ** (drops - 1), TERM_RECONNECT_MAX_MS))
  }
  /** Whether the screen has shown this session already. */
  const isKnown = (): boolean => progress.offset !== null || progress.createdAt !== null
  const giveUp = (): void => {
    stop()
    listener.onDown(isKnown() ? 'lost' : 'absent', true)
  }
  const ended = (payload: unknown): void => {
    stop()
    listener.onExit(payload)
  }
  const output = (data: unknown, offset: string): void => {
    progress.offset = offset
    if (typeof data === 'string') listener.onOutput(data)
  }
  const address = (): string => '/terminal/stream?session=' + encodeURIComponent(session)
    + (progress.offset === null ? '' : '&offset=' + encodeURIComponent(progress.offset))

  /** One WebSocket. What it says is `RawEvent` in `server/host/terminal.ts`. */
  function connect(): void {
    const socket = appSocket(address())
    let isOpen = false
    close = () => { socket.close() }
    socket.addEventListener('message', (event: MessageEvent) => {
      if (stopped) return
      const message = (eventJson(event) ?? {}) as { event?: string; createdAt?: number; data?: string; seq?: number }
      switch (message.event) {
        case 'start': {
          const createdAt = message.createdAt ?? null
          // A host that was started anew counts its sessions from the start again.
          if (isKnown() && createdAt !== progress.createdAt) { giveUp(); return }
          progress.createdAt = createdAt
          isOpen = true
          opened()
          return
        }
        case 'output': output(message.data, String(message.seq)); return
        case 'reset': listener.onReset(); return
        case 'exit': ended(message); return
        default: return // The heartbeat.
      }
    })
    socket.addEventListener('close', ({ code }: CloseEvent) => {
      if (stopped) return
      if (code === TERM_NO_SESSION) giveUp()
      else if (isOpen) reconnect()
      else {
        void askHost().then((answer) => {
          if (stopped) return
          if (answer === 'events') followEvents()
          // A host that is starting has no terminals yet.
          else if (answer === 'none' && !isKnown()) giveUp()
          else reconnect()
        })
      }
    })
  }

  /** The event stream, which the browser itself connects again after a drop, from the last `id:` it has seen. */
  function followEvents(): void {
    const source = appEvents(address())
    let isOpen = false
    close = () => { source.close() }
    source.addEventListener('open', () => { isOpen = true; opened() })
    source.addEventListener('message', (event: MessageEvent<string>) => { output(eventJson(event), event.lastEventId) })
    source.addEventListener('reset', () => { listener.onReset() })
    source.addEventListener('exit', (event: Event) => { ended(eventJson(event)) })
    source.addEventListener('error', () => {
      if (source.readyState === EventSource.CLOSED) {
        // It was refused. A host that did serve it is another one by now.
        if (isOpen) reconnect()
        else giveUp()
      } else if (isOpen) dropped()
    })
  }

  connect()
  return stop
}

const subscribeVisibility = (listener: () => void): () => void => {
  document.addEventListener('visibilitychange', listener)
  return () => { document.removeEventListener('visibilitychange', listener) }
}
/** Whether the page is out of sight: another tab is in front, or the window is minimized. */
const isPageHidden = (): boolean => document.hidden

/** A size in cells. */
export interface TermSize { rows: number; cols: number }

/** The keys a phone's keyboard does not have. */
export type TermKey = 'escape' | 'tab' | 'backTab' | 'interrupt' | 'up' | 'down' | 'left' | 'right'

/** The letter that ends an arrow's sequence. */
const ARROWS: Partial<Record<TermKey, string>> = { up: 'A', down: 'B', right: 'C', left: 'D' }

/**
 * What a key sends.
 * @param key - the key.
 * @param application - whether the program has asked for the arrows' other form, as full-screen ones do.
 * @returns the bytes.
 */
export function termKeyBytes(key: TermKey, application: boolean): string {
  switch (key) {
    case 'escape': return '\x1b'
    case 'tab': return '\t'
    case 'backTab': return '\x1b[Z'
    case 'interrupt': return '\x03'
    default: return `\x1b${application ? 'O' : '['}${ARROWS[key] ?? ''}`
  }
}

/**
 * Fit the emulator to its container and report the size it settled on. A
 * container the browser has not laid out yet is skipped rather than fitted to
 * a collapsed box, which would leave the PTY on a wrong column count.
 * @param term - the emulator, once it exists.
 * @param fit - the emulator's fit addon.
 * @param host - the element the emulator was opened into.
 * @returns the emulator's size in cells, or null when it cannot be fitted.
 */
function fitTerminal(term: Terminal | null, fit: FitAddon | null, host: HTMLDivElement | null): TermSize | null {
  if (term === null || fit === null || host === null) return null
  if (host.clientWidth === 0 || host.clientHeight === 0) return null
  try {
    fit.fit()
  } catch {
    // Fitting is an optimization: the session keeps the size it was spawned
    // with, and a pane that cannot be measured must not take the page down.
    return null
  }
  return { rows: term.rows, cols: term.cols }
}

/**
 * What whoever uses a screen decides about it. The callbacks are read once, when
 * the emulator is made, so they may use only what stays the same.
 */
export interface TerminalSessionOptions {
  /** Whether the screen is out of sight with its page: it then has no size, and its output can wait. */
  hidden: boolean
  /** Say what went wrong. */
  report: (message: string) => void
  /** The stream has opened, or it is known that it will not. */
  onAnswer?: () => void
  /** F6: hand the keyboard on. Without it the program gets the key. */
  onLeave?: () => void
}

/** A session on its screen. */
export interface TerminalSession {
  /** The box the emulator is opened into; {@link TerminalScreen} draws it. */
  readonly hostRef: MutableRefObject<HTMLDivElement | null>
  /** The session on the screen; null before the first. */
  readonly sessionId: string | null
  readonly live: boolean
  readonly exitCode: number | null
  readonly stream: TermStream
  /** Lines written while the viewport was scrolled up, for the button that goes to the newest output. */
  readonly unseenLines: number
  /** Put a session on the screen and clear everything the one before left behind. */
  attach(id: string): void
  /** Send bytes as though they had been typed. */
  type(data: string): void
  /** Press a key the keyboard does not have. */
  press(key: TermKey): void
  /**
   * Fit it, and tell the host if that changed anything.
   * @param again - tell it in any case, because another page may have given the session its own size.
   */
  sync(again?: boolean): void
  /** Scroll to the newest output. */
  jump(): void
}

/**
 * Run one emulator for as long as the component is there.
 * @param options - what whoever uses it decides.
 * @returns the session, with nothing on the screen until something is attached.
 */
export function useTerminalSession(options: TerminalSessionOptions): TerminalSession {
  const { hidden, report, onAnswer, onLeave } = options
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [live, setLive] = useState(true)
  const [exitCode, setExitCode] = useState<number | null>(null)
  const [stream, setStream] = useState<TermStream>('idle')
  const [unseenLines, setUnseenLines] = useState(0)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  // Set while the replayed scrollback tail is being parsed. The tail carries
  // the cursor-position, device-attribute and OSC queries the program has
  // had answered once, and an emulator that answers them again writes bytes
  // that nobody typed into it.
  const replayingRef = useRef(false)
  // The emulator is wired once, so the input path reads the attached session
  // from a ref rather than from the closure the first render captured.
  const sessionRef = useRef<string | null>(null)
  // Keystrokes coalesce here between flushes; the timer id is 0 while idle.
  const pendingRef = useRef('')
  const flushRef = useRef(0)
  // Last size the host was told about, so a resize that changes nothing costs
  // no request. A ref, because nothing renders from it.
  const sizeRef = useRef<TermSize | null>(null)
  // When this screen was last worked in, or last got a session.
  const workedRef = useRef(0)
  // Resume point for the next connection, for a stream that is reopened after
  // being hidden. A ref, because recording it must not itself trigger a render.
  const progressRef = useRef<Progress>({ offset: null, createdAt: null })

  /** Write everything typed since the last flush to the PTY as one request. */
  const flushInput = (): void => {
    flushRef.current = 0
    const data = pendingRef.current
    const session = sessionRef.current
    pendingRef.current = ''
    if (data === '' || session === null) return
    void termPost('/terminal/input', { session, data }).then(async (response) => {
      // A web server may answer a route it does not have with the page itself (200, text/html),
      // so the content type, not the status, is what says the route is missing.
      if (!(response.headers.get('content-type') ?? '').includes('application/json')) { setStream('absent'); return }
      if (response.ok) return
      const body = (await response.json()) as { error?: string }
      report(body.error ?? 'What you typed did not reach Claude Code.')
    }).catch(() => { report(TERM_UNREACHABLE) })
  }

  /**
   * Queue one emulator-produced chunk for the next flush, unless the emulator
   * is producing it in answer to the replayed tail rather than to a keystroke.
   */
  const queueInput = (data: string): void => {
    if (replayingRef.current) return
    pendingRef.current += data
    if (flushRef.current !== 0) return
    flushRef.current = window.setTimeout(flushInput, TERM_INPUT_MS)
  }

  const fit = (): TermSize | null => fitTerminal(termRef.current, fitRef.current, hostRef.current)

  /**
   * Fit the emulator to its pane and tell the host, skipping a size it already
   * has. The size is recorded as sent only once the host has taken it: the
   * emulator has already reflowed to the new column count by the time this
   * runs, so a rejection that still counted as sent would leave the PTY
   * wrapping at the old width with no later fit ever retrying.
   */
  const syncSize = (): void => {
    const size = fit()
    const session = sessionRef.current
    if (size === null || session === null) return
    const last = sizeRef.current
    if (last !== null && last.rows === size.rows && last.cols === size.cols) return
    void termPost('/terminal/resize', { session, rows: size.rows, cols: size.cols }).then((response) => {
      // An answer about the session before says nothing about this one.
      if (sessionRef.current !== session) return
      // Without this route the session simply keeps the size it was started with:
      // there is nothing for a retry to reach, so the size counts as settled.
      if (!(response.headers.get('content-type') ?? '').includes('application/json')) { sizeRef.current = size; return }
      if (!response.ok) { report(TERM_RESIZE_FAILED); return }
      sizeRef.current = size
    }).catch(() => { report(TERM_RESIZE_FAILED) })
  }

  /**
   * The user works in this screen. A session has one size, the last one it was given on
   * any page, so after a pause it gets this screen's again.
   */
  const worked = (): void => {
    const now = Date.now()
    const again = now - workedRef.current > TERM_AGAIN_MS
    workedRef.current = now
    // One that has ended takes no size.
    if (!again || termRef.current?.options.disableStdin === true) return
    sizeRef.current = null
    syncSize()
  }

  const attach = (id: string): void => {
    sessionRef.current = id
    workedRef.current = Date.now()
    // What was typed at the session before is not meant for this one.
    pendingRef.current = ''
    sizeRef.current = null
    progressRef.current = { offset: null, createdAt: null }
    replayingRef.current = false
    termRef.current?.reset()
    setSessionId(id)
    setLive(true)
    setExitCode(null)
    setStream('idle')
    setUnseenLines(0)
  }

  // The emulator is created once and disposed with its component: React 18
  // StrictMode mounts a component twice in development, so a leaked instance
  // would leave a second terminal painting into the same container.
  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: TERM_FONT,
      fontSize: isRemotePage() ? TERM_PHONE_FONT_PX : TERM_FONT_PX,
      scrollback: TERM_SCROLLBACK,
      theme: TERM_THEME,
    })
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon())
    // Wide glyphs: the Claude Code TUI lays itself out with box drawing and
    // emoji, whose cell widths only the Unicode 11 tables get right.
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.open(host)
    // The chords the emulator does not get to keep. xterm's default keymap
    // treats Ctrl+V as the raw control byte 0x16 (SYN) and cancels the event,
    // so the browser's native paste never fires; and Ctrl+C is a copy
    // whenever there is a selection to copy and an interrupt otherwise, which
    // is the rule VS Code's terminal follows. altKey is excluded
    // because AltGr reports as ctrlKey+altKey on EU layouts, and event.key
    // (not keyCode) keeps the match layout-safe.
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      // Tab and Escape belong to the program, so without a key of its own the
      // keyboard would have no way out of the screen.
      if (onLeave !== undefined && event.key === 'F6') {
        event.preventDefault()
        onLeave()
        return false
      }
      if (!event.ctrlKey || event.altKey) return true
      const key = event.key.toLowerCase()
      if (key === 'v') return false
      // Absent outside a secure context, whatever the DOM types say.
      const clipboard = (navigator as { clipboard?: Clipboard }).clipboard
      if (key === 'c' && term.getSelection() !== '' && clipboard !== undefined) {
        void clipboard.writeText(term.getSelection())
        return false
      }
      return true
    })
    // In a program that takes no paste as one piece, one of more than one line runs
    // every line but the last the moment it lands, so it is confirmed first. Capture
    // phase, because xterm's own handler sits on the hidden textarea inside.
    const onPaste = (event: ClipboardEvent): void => {
      const text = event.clipboardData?.getData('text') ?? ''
      const lines = text.split('\n').length
      if (lines < 2 || term.modes.bracketedPasteMode) return
      if (window.confirm('Paste ' + String(lines) + ' lines into the terminal?')) return
      event.preventDefault()
      event.stopPropagation()
    }
    host.addEventListener('paste', onPaste, true)
    // Not on what the emulator sends: it answers a program's questions as well.
    host.addEventListener('keydown', worked, true)
    host.addEventListener('pointerdown', worked, true)
    // Whether the viewport follows the output. What arrives while it does not is
    // what the button that goes to the newest output counts.
    const onScroll = term.onScroll(() => {
      if (term.buffer.active.viewportY >= term.buffer.active.baseY) setUnseenLines(0)
    })
    term.onData(queueInput)
    const endTouch = scrollByTouch(term)
    termRef.current = term
    fitRef.current = fitAddon
    syncSize()
    return () => {
      window.clearTimeout(flushRef.current)
      flushRef.current = 0
      pendingRef.current = ''
      host.removeEventListener('paste', onPaste, true)
      host.removeEventListener('keydown', worked, true)
      host.removeEventListener('pointerdown', worked, true)
      onScroll.dispose()
      endTouch()
      termRef.current = null
      fitRef.current = null
      term.dispose()
    }
  }, [])

  // Output pump: raw PTY bytes, over one connection per screen while it is
  // showing. What closes the connection outright is the program ending, the
  // session changing, the pane closing — and the pane going out of sight, by
  // itself or with the whole page. A page in the background runs its timers
  // once a second and later once a minute, and the emulator parses in slices of
  // a timer each, so what a busy program prints would pile up there until the
  // emulator discards it; the host keeps the tail instead. `progressRef`
  // remembers where to resume when the pane is shown again; the scrollback
  // itself does not need replaying, since it already lives in the still-mounted
  // xterm instance.
  const isAway = useSyncExternalStore(subscribeVisibility, isPageHidden) || hidden
  useEffect(() => {
    const term = termRef.current
    if (sessionId === null || term === null || isAway) return
    const progress = progressRef.current
    // Whether the next output is the replayed tail rather than new output. True
    // exactly when a connection asked for no resume point, so the host answers
    // with the whole retained buffer; a reset says the same thing
    // mid-connection.
    let replayPending = false
    const stop = followOutput(sessionId, progress, {
      onOpen: () => {
        replayPending = progress.offset === null
        setStream('open')
        onAnswer?.()
      },
      onOutput: (chunk) => {
        if (replayPending) {
          replayPending = false
          // Cleared from the write's own completion callback, so every byte
          // the parser emits in answer to the tail is dropped and a keystroke
          // typed after it is not.
          replayingRef.current = true
          term.write(chunk, () => { replayingRef.current = false })
        } else {
          // Read before the write: whether the viewport was following the output
          // when this chunk arrived is what decides if it goes unseen.
          const following = term.buffer.active.viewportY >= term.buffer.active.baseY
          term.write(chunk)
          if (!following) setUnseenLines(count => count + chunk.split('\n').length - 1)
        }
      },
      onReset: () => { term.reset(); replayPending = true },
      onExit: (payload) => {
        setLive(false)
        setExitCode(exitCodeOf(payload))
        onAnswer?.()
      },
      // Without a word while it reconnects, a program that is gone would look as if it ran.
      onDown: (state, isFinal) => {
        setStream(state)
        if (!isFinal) return
        // The id can be another terminal's by now, which must not get what is typed here.
        sessionRef.current = null
        onAnswer?.()
      },
    })
    return () => { stop(); replayingRef.current = false }
  }, [sessionId, isAway])

  // Follow the box: a PTY wraps at the size it was allocated with, so a pane
  // that changes shape has to refit and tell the host or the program keeps
  // wrapping at the old width. Debounced, because a drag emits a resize per
  // frame. The first observation fires on observe, which is what re-sizes a
  // session that was there before the screen was. `syncSize` reads only
  // refs, so the observer stays correct on the closure it was armed with.
  useEffect(() => {
    const host = hostRef.current
    if (sessionId === null || host === null || typeof ResizeObserver === 'undefined') return
    let timer = 0
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(syncSize, TERM_RESIZE_MS)
    })
    observer.observe(host)
    return () => { window.clearTimeout(timer); observer.disconnect() }
  }, [sessionId])

  // A hidden pane's box collapses to 0x0, so the zero-size guard keeps the
  // observer above from acting while another view is on show. Showing the pane again can land it at a size it never
  // measured — the window may have been resized while it was hidden — so it
  // gets one explicit refit instead of waiting on the observer to notice the
  // box growing back.
  useEffect(() => { if (!hidden) syncSize() }, [hidden])

  // A session that has exited stops accepting the keyboard.
  useEffect(() => {
    const term = termRef.current
    if (term !== null) term.options.disableStdin = !live
  }, [sessionId, live])

  return {
    hostRef, sessionId, live, exitCode, stream, unseenLines, attach,
    type: (data) => {
      worked()
      queueInput(data)
    },
    press: (key) => {
      const term = termRef.current
      if (term === null) return
      worked()
      // As from its own keyboard, which also scrolls to the prompt.
      term.input(termKeyBytes(key, term.modes.applicationCursorKeysMode), true)
    },
    sync: (again = false) => {
      if (again) sizeRef.current = null
      syncSize()
    },
    jump: () => {
      termRef.current?.scrollToBottom()
      setUnseenLines(0)
    },
  }
}

/**
 * The screen itself, with the way back to its newest output while the reader is
 * scrolled up from it.
 * @param props.session - the session it shows.
 * @returns the box the emulator is opened into.
 */
export function TerminalScreen({ session }: { session: TerminalSession }): ReactElement {
  return (
    <div className="cc-term-out">
      <div className="cc-term-screen" ref={session.hostRef} />
      {session.unseenLines > 0 && (
        <button type="button" className="cc-term-jump" title="Scroll to the newest output" onClick={() => { session.jump() }}>
          {`\u25BE ${session.unseenLines} new lines`}
        </button>
      )}
    </div>
  )
}
