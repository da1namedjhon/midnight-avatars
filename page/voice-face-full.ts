/**
 * Whether the talking face has the whole page or the whole desktop. That is a way of
 * looking at it and not a size: it is never stored, and a page always opens without it.
 *
 * It is one view in two ways ({@link FaceFullWay}). On the `page` it covers what the browser
 * shows of the page. On the `desktop` the browser's own full screen shows the same element
 * and nothing else ({@link fillDesktop}), so going from one way to the other changes its
 * size and nothing in it.
 *
 * Every way out of the view closes it, from the desktop as from the page: the button and
 * Escape, and on the desktop whatever else ends the browser's full screen, such as F11. The
 * page cannot tell those apart, so none of them goes back to the page view, not even where
 * the desktop was reached from there. For that there is the button that changes over. When
 * the browser refuses its full screen the view is on the page, and says so for a moment
 * ({@link FaceFull.refused}).
 *
 * The voice settings can be opened in it ({@link showFaceSettings}), and never outlast it. The
 * browser keeps Escape to itself on the desktop, so it is asked for the key while the settings
 * are open ({@link takeEscape}). One that does not give it only says that its full screen is
 * over, which is taken for the Escape that closes them: the view goes on, on the page, and the
 * next one leaves it.
 *
 * What the view covers must not change its size while it is open, or every terminal in
 * it would be drawn anew: {@link holdSize} holds it. The browser gives the desktop back a
 * moment after it was asked to, so a view that was there closes only when the page has its
 * size again.
 */

import { isRemotePage } from './remote-page.ts'

/** Which place the view was opened from, and so where the keyboard goes after it. */
export type FaceFullFrom = 'face' | 'settings'
/** What the view fills. */
export type FaceFullWay = 'page' | 'desktop'

/** The view while it is open. */
export interface FaceFull {
  readonly from: FaceFullFrom
  readonly way: FaceFullWay
  /** Whether the browser has just refused the desktop. */
  readonly refused: boolean
  /** Whether the voice settings are open in it. */
  readonly settings: boolean
}

/** The two ways to look at the face in full, as every button for them names them. */
export const FULL_WAYS: Readonly<Record<FaceFullWay, { readonly label: string; readonly title: string }>> = {
  page: { label: 'Fill page', title: 'Full screen inside the browser: the face fills this page. Escape leaves it' },
  desktop: { label: 'Fill desktop', title: 'Full screen on the whole desktop, without the browser around it. Escape or F11 leaves it' },
}

/** How long it is said that the browser refused. */
const REFUSED_MS = 8_000
/** How long the page may take to get its size back; the view is closed after that whatever it has. */
const BACK_MS = 1_000

let full: FaceFull | null = null
/** The size the page had before the desktop was filled; null while it has that size. */
let sizeBefore: readonly [width: number, height: number] | null = null
/** Whether the view closes as soon as the page has its size back. */
let closing = false
let refusedTimer: number | undefined
const listeners = new Set<() => void>()

function setFull(next: FaceFull | null): void {
  full = next
  for (const listener of [...listeners]) listener()
}

/**
 * The view.
 * @returns how it stands, unchanged in identity until something moves; null while it is closed.
 */
export function getFaceFull(): FaceFull | null {
  return full
}

/**
 * Subscribe to the view.
 * @param listener - called when it opens, closes or changes.
 * @returns the unsubscribe.
 */
export function subscribeFaceFull(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Whether this browser can show one element on the whole desktop. There is none on a phone, whose page fills the screen.
 * @returns whether there is a use for a button for it.
 */
export function canFillDesktop(): boolean {
  return !isRemotePage() && typeof (document.documentElement as Partial<HTMLElement>).requestFullscreen === 'function'
}

/**
 * Give the face the whole page or the whole desktop, or change from one to the other. Call
 * it from the press itself: the browser gives the desktop to nothing else.
 * @param from - where the button is that was pressed; of no account while the view is open.
 * @param way - what to fill; the page unless told otherwise.
 */
export function openFaceFull(from: FaceFullFrom, way: FaceFullWay = 'page'): void {
  closing = false
  if (full === null) setFull({ from, way, refused: false, settings: false })
  else if (full.way !== way) setFull({ ...full, way, refused: false })
}

/** Go back to the page, or from the desktop as soon as the page has its size back. */
export function closeFaceFull(): void {
  if (full === null) return
  if (sizeBefore === null) {
    setFull(null)
    return
  }
  closing = true
  if (full.way === 'desktop' || full.settings) setFull({ ...full, way: 'page', settings: false })
}

/**
 * Open the voice settings in the view, or close them.
 * @param open - whether they are to be there; of no account while the view is closed.
 */
export function showFaceSettings(open: boolean): void {
  if (full !== null && full.settings !== open) setFull({ ...full, settings: open })
}

/** The browser does not give the desktop: go on with the page. */
function refuse(): void {
  if (full === null) return
  setFull({ ...full, way: 'page', refused: true })
  window.clearTimeout(refusedTimer)
  refusedTimer = window.setTimeout(() => { if (full?.refused === true) setFull({ ...full, refused: false }) }, REFUSED_MS)
}

/**
 * Wait until the browser has left its full screen and the page has a size again.
 * @param size - the size.
 * @returns settles then, or after {@link BACK_MS}.
 */
function pageBack([width, height]: readonly [number, number]): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', look)
      document.removeEventListener('fullscreenchange', look)
      resolve()
    }
    const look = (): void => {
      if (document.fullscreenElement == null && window.innerWidth === width && window.innerHeight === height) done()
    }
    const timer = window.setTimeout(done, BACK_MS)
    window.addEventListener('resize', look)
    document.addEventListener('fullscreenchange', look)
    look()
  })
}

/**
 * Show the view on the whole desktop, for as long as its {@link FaceFull.way} says so. When
 * the browser ends that by itself the view closes, or the settings in it where they are open.
 * @param view - the element that is the view.
 * @returns gives the desktop back.
 */
export function fillDesktop(view: HTMLElement): () => void {
  const size = sizeBefore ??= [window.innerWidth, window.innerHeight]
  let wanted = true
  const leave = async (): Promise<void> => {
    if (document.fullscreenElement === view) await document.exitFullscreen().catch(() => undefined)
  }
  const onChange = (): void => {
    if (!wanted || document.fullscreenElement === view) return
    if (full?.settings === true) setFull({ ...full, way: 'page', settings: false })
    else closeFaceFull()
  }
  const ask = async (): Promise<void> => { await view.requestFullscreen({ navigationUI: 'hide' }) }
  const asked = ask().then(() => {
    if (wanted) document.addEventListener('fullscreenchange', onChange)
    // It may have been left again before anybody listened.
    onChange()
  }, () => { if (wanted) refuse() })
  return () => {
    wanted = false
    document.removeEventListener('fullscreenchange', onChange)
    // The browser may still be on its way there.
    void Promise.race([asked.then(leave), new Promise((resolve) => { window.setTimeout(resolve, BACK_MS) })])
      .then(() => pageBack(size))
      .then(() => {
        // The desktop is filled again already.
        if (full?.way === 'desktop') return
        sizeBefore = null
        if (closing) closeFaceFull()
      })
  }
}

/** The part of the Keyboard Lock API that is used here; not every browser has it. */
interface KeyboardLock {
  lock(keys: readonly string[]): Promise<void>
  unlock(): void
}

/**
 * Have Escape come to the page while it fills the desktop, where the browser would leave with
 * it. A browser that would have to ask the user first is not asked. Holding the key down
 * leaves the desktop all the same.
 * @returns gives the key back.
 */
export function takeEscape(): () => void {
  const { keyboard, permissions } = navigator as Partial<Navigator> & { readonly keyboard?: KeyboardLock }
  if (typeof keyboard?.lock !== 'function' || permissions === undefined) return () => undefined
  let wanted = true
  void permissions.query({ name: 'keyboard-lock' as PermissionName })
    .then(({ state }) => wanted && state === 'granted' ? keyboard.lock(['Escape']) : undefined)
    .catch(() => undefined)
  return () => {
    wanted = false
    keyboard.unlock()
  }
}

/**
 * Keep an element at the size it has, whatever becomes of the page around it.
 * @param element - the element; one that is not laid out is left alone.
 * @returns lets go of it.
 */
export function holdSize(element: HTMLElement): () => void {
  const { width, height } = element.getBoundingClientRect()
  if (width === 0 || height === 0) return () => undefined
  element.style.flex = '0 0 auto'
  element.style.width = `${width}px`
  element.style.height = `${height}px`
  return () => {
    for (const property of ['flex', 'width', 'height']) element.style.removeProperty(property)
  }
}
