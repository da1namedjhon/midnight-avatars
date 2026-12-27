// @vitest-environment jsdom
// The first thing the page does: the secret out of the address, and whether the app lets the page in.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const [RIGHT, OLD, WRONG] = ['r'.repeat(43), 'o'.repeat(43), 'w'.repeat(43)]
const KEPT_AS = 'voice.page-secret'
/** What the app says to a person that it does not let in, as the server has it. */
const PLAIN = '<!doctype html>\n<html lang="en">\n<title>Midnight Avatars</title>\n<style>body { margin: 0 }</style>\n<h1>Midnight Avatars</h1>\n<p>Start it again.</p>\n</html>'
/** What was asked: the path, the secret that came with it, and what the address was by then. */
const asked: (string | null)[][] = []
let answer: (shown: string | null) => Promise<Response>

/** Load the page anew, as it is at an address. @returns whether it is let in. */
const load = async (address: string): Promise<boolean> => {
  vi.resetModules()
  history.replaceState({ a: 1 }, '', address)
  return (await import('../../page/shut-out.ts')).isLetIn
}

beforeEach(() => {
  asked.length = 0
  answer = shown => Promise.resolve(shown === RIGHT ? new Response('{}') : new Response(PLAIN, { status: 401 }))
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    asked.push([path, headers.get('x-page-secret'), location.hash])
    expect(headers.get('accept')).toBe('text/html')
    return answer(headers.get('x-page-secret'))
  })
  document.documentElement.innerHTML = '<head><title>Page</title></head><body><div id="page"></div></body>'
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  history.replaceState(null, '', '/')
})
const isPage = (): boolean => document.getElementById('page') !== null

it('takes the secret out of the address before it asks anything, keeps it, and is let in', async () => {
  const entries = history.length
  expect(await load(`/?x=1#secret=${RIGHT}`)).toBe(true)
  expect([location.pathname + location.search + location.hash, history.length, history.state]).toEqual(['/?x=1', entries, { a: 1 }])
  expect(asked).toEqual([['/app/status', RIGHT, ''], ['/app/status', RIGHT, '']])
  expect([localStorage.getItem(KEPT_AS), isPage()]).toEqual([RIGHT, true])
})

it('is let in with the one it has kept, as after a reload, in a second tab or from a bookmark', async () => {
  localStorage.setItem(KEPT_AS, RIGHT)
  expect(await load('/')).toBe(true)
  expect(asked).toEqual([['/app/status', RIGHT, '']])
})

it('puts a new one in the place of an old one', async () => {
  localStorage.setItem(KEPT_AS, OLD)
  expect([await load(`/#secret=${RIGHT}`), localStorage.getItem(KEPT_AS)]).toEqual([true, RIGHT])
})

it.each([WRONG, 'x', '', '<img src=x onerror=alert(1)>', '%3Cscript%3E'])('leaves the right one in its place when somebody opens the page with %j', async (brought) => {
  localStorage.setItem(KEPT_AS, RIGHT)
  expect(await load(`/#secret=${brought}`)).toBe(true)
  expect([localStorage.getItem(KEPT_AS), location.hash, isPage()]).toEqual([RIGHT, '', true])
})

it.each([['none', undefined, '/'], ['an old one', OLD, '/'], ['a wrong one in the address', undefined, `/#secret=${WRONG}`], ['two wrong ones', OLD, `/#secret=<b>${WRONG}</b>`]])(
  'shows what the app says to a person when it is not let in with %s, and nothing of the address', async (_what, kept, address) => {
    if (kept !== undefined) localStorage.setItem(KEPT_AS, kept)
    expect(await load(address)).toBe(false)
    expect([document.title, document.body.textContent?.trim(), document.querySelectorAll('html').length, isPage()])
      .toEqual(['Midnight Avatars', 'Midnight Avatars\nStart it again.', 1, false])
    expect([document.documentElement.outerHTML.includes(WRONG), localStorage.getItem(KEPT_AS) ?? '']).toEqual([false, kept ?? ''])
  })

it.each([
  ['does not answer', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['fails', () => Promise.resolve(new Response('no', { status: 500 }))],
])('begins when the app %s, which the page then says itself, and keeps no secret that nobody has called right', async (_what, instead) => {
  answer = instead
  expect(await load(`/#secret=${WRONG}`)).toBe(true)
  expect([isPage(), localStorage.getItem(KEPT_AS) ?? '']).toEqual([true, ''])
})

it('says so, and begins nothing, in a browser that keeps nothing for the page', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
  expect(await load(`/#secret=${RIGHT}`)).toBe(false)
  expect(document.querySelector('[role=alert]')?.textContent).toContain('This browser keeps nothing for this page')
  expect([asked, location.hash, isPage()]).toEqual([[], '', false])
})
