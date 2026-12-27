/**
 * The first thing the page does: find out whether the app lets it in. It is loaded before everything else (`main.tsx`), and nothing is shown and nothing
 * else asked for before it is done.
 *
 * A page that the app has opened brings the secret (`app-requests.ts`) behind the `#` of its address. It is taken out of there at once,
 * and kept as soon as the app has said that it is right: anybody can open this page with something else there, and that must not take the place of
 * the right one.
 *
 * A page that is not let in shows what the server says to a person in that case: that the app has to be started again, which opens the page. That happens
 * to a tab that is still open from before, when the app was started again, and to a browser that has kept the cookie and not the secret.
 * Each run of the app has a key of its own (`server/app/page-key.ts`). When the app has opened the page in another tab since, loading
 * this one anew is enough.
 */

import { keepSecret, keptSecret, SECRET, withSecret } from './app-requests.ts'

const KEEPS_NOTHING = 'This browser keeps nothing for this page, and without that the app cannot tell it from others. '
  + 'Allow 127.0.0.1 to keep data in the settings of the browser, and start Midnight Avatars again: it opens the page.'

/** Ask something that every page may know, with a secret. @returns the answer, a refusal as a page for a person; undefined when nobody answers. */
const askWith = (secret: string): Promise<Response | undefined> =>
  fetch('/app/status', { cache: 'no-store', headers: withSecret({ accept: 'text/html' }, secret) }).catch(() => undefined)

/** Whether the browser keeps something for this page. */
function canKeep(): boolean {
  try {
    keepSecret(keptSecret())
    return true
  } catch {
    return false
  }
}

/** Take the secret out of the address and out of the entry in the tab's history. @returns it; '' when there was none. */
function takeFromAddress(): string {
  const { hash, pathname, search } = window.location
  if (hash === '') return ''
  window.history.replaceState(window.history.state, '', pathname + search)
  return new URLSearchParams(hash.slice(1)).get(SECRET) ?? ''
}

/**
 * Find out whether the page is let in, and say it when not.
 * @returns whether it is. An app that does not answer says nothing against it.
 */
async function comeIn(): Promise<boolean> {
  const brought = takeFromAddress()
  if (!canKeep()) {
    const says = document.createElement('p')
    says.className = 'cc-page cc-wait'
    says.setAttribute('role', 'alert')
    says.textContent = KEEPS_NOTHING
    document.body.replaceChildren(says)
    return false
  }
  if (brought !== '' && (await askWith(brought))?.ok === true) keepSecret(brought)
  const answer = await askWith(keptSecret())
  if (answer?.status !== 401) return true
  const { documentElement } = new DOMParser().parseFromString(await answer.text(), 'text/html')
  document.replaceChild(document.adoptNode(documentElement), document.documentElement)
  return false
}

/** Whether the page is let in, once that is known. */
export const isLetIn = comeIn()
