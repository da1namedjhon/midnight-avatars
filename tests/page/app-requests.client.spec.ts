// @vitest-environment jsdom
// How every request of the page shows the app its secret, and what follows when the app does not take it any more.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appEvents, appFetch, appSocket, keepSecret, keptSecret } from '../../page/app-requests.ts'

const [ONE, TWO] = ['a'.repeat(43), `${'b'.repeat(40)}-_9`]
let status = 200
const real = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(new Response('{"a":1}', { status })))
const reload = vi.fn()
const opened: string[] = []
class Opened {
  constructor(url: string | URL) { opened.push(String(url)) }
}

beforeEach(() => {
  status = 200
  opened.length = 0
  vi.stubGlobal('fetch', real)
  vi.stubGlobal('EventSource', Opened)
  vi.stubGlobal('WebSocket', Opened)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  localStorage.clear()
})
const shown = (): string | null => new Headers(real.mock.lastCall?.[1]?.headers).get('x-page-secret')

it('shows the secret in a header, beside those that a request has, and leaves the rest of the request as it is', async () => {
  keepSecret(ONE)
  const { signal } = new AbortController()
  for (const headers of [{ 'Content-Type': 'audio/wav' }, new Headers({ 'Content-Type': 'audio/wav' }), [['Content-Type', 'audio/wav']] as [string, string][]]) {
    const init = { method: 'POST', headers, body: 'x', keepalive: true, signal }
    expect(await (await appFetch('/voice/stt?a=1', init)).json()).toEqual({ a: 1 })
    const [path, sent] = real.mock.lastCall ?? []
    expect([path, shown(), new Headers(sent?.headers).get('content-type')]).toEqual(['/voice/stt?a=1', ONE, 'audio/wav'])
    expect({ ...sent, headers }).toEqual(init)
  }
  await appFetch('/voice/status')
  expect([real.mock.lastCall?.[0], shown()]).toEqual(['/voice/status', ONE])
})

it('shows it in the address of a stream and of a WebSocket, which can have no headers', () => {
  keepSecret(TWO)
  appEvents('/voice-agent/stream?session=a%20b')
  appEvents('/x')
  appSocket('/terminal/stream?session=t1&offset=5')
  expect(opened).toEqual([
    `/voice-agent/stream?session=a%20b&secret=${TWO}`, `/x?secret=${TWO}`, `ws://${location.host}/terminal/stream?session=t1&offset=5&secret=${TWO}`,
  ])
})

it('takes the one that is kept now, which another tab may have got from an app that was started again', async () => {
  keepSecret(ONE)
  await appFetch('/a')
  localStorage.setItem('voice.page-secret', TWO)
  await appFetch('/a')
  expect(shown()).toBe(TWO)
})

it.each(['', 'x', `${ONE}x`, `${ONE.slice(1)}\n`, `${ONE.slice(1)}&`, '<img src=x>'])('shows nothing for %j, which can be no secret', async (left) => {
  localStorage.setItem('voice.page-secret', left)
  const init = { method: 'POST' }
  await appFetch('/a', init)
  appEvents('/b')
  expect([keptSecret(), real.mock.lastCall, opened]).toEqual(['', ['/a', init], ['/b']])
})

it('shows nothing, and asks all the same, where the browser keeps nothing', async () => {
  vi.stubGlobal('window', { get localStorage(): Storage { throw new DOMException('denied', 'SecurityError') }, location: { reload } })
  await appFetch('/a')
  expect([keptSecret(), shown()]).toEqual(['', null])
})

it('has the page loaded anew at a 401, whoever has asked, and at nothing else', async () => {
  vi.stubGlobal('window', { localStorage, location: { reload } })
  for (status of [200, 400, 403, 404, 409, 500, 503]) await appFetch('/a')
  expect(reload).not.toHaveBeenCalled()
  status = 401
  expect((await appFetch('/a')).status).toBe(401)
  expect(reload).toHaveBeenCalledTimes(1)
  real.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')))
  await expect(appFetch('/a')).rejects.toThrow('Failed to fetch')
  expect(reload).toHaveBeenCalledTimes(1)
})
