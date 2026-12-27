/**
 * Which of this browser's tabs has voice, as the tabs themselves can tell: the one
 * that has it holds a Web Lock for as long. A tab that voice was asked for on takes it
 * whoever has it, because the host moves the session there; one that starts voice by
 * itself has to find it free. The browser lets go for a page that is gone, also when it
 * went without a word. Where it has no locks, voice counts as free.
 */

const NAME = 'voice.live'
/** How long a page that is just going away may take to let go. */
const LATE_MS = 3_000

/** The browser's locks, which an insecure page does not have. */
function locks(): LockManager | undefined {
  return (navigator as Partial<Navigator>).locks
}

/**
 * Say that this tab has voice. It counts from when the tab before has let go.
 * @returns lets go of it.
 */
export function claimVoice(): () => void {
  const over = new AbortController()
  const { promise, resolve } = Promise.withResolvers<undefined>()
  locks()?.request(NAME, { signal: over.signal }, () => promise).catch(() => undefined)
  return () => {
    over.abort()
    resolve(undefined)
  }
}

/**
 * Take voice for this tab if no other one has it.
 * @returns lets go of it; null when another tab has it.
 */
export async function claimFreeVoice(): Promise<(() => void) | null> {
  const manager = locks()
  if (manager === undefined) return () => undefined
  return new Promise((resolve) => {
    const over = Promise.withResolvers<undefined>()
    manager.request(NAME, { signal: AbortSignal.timeout(LATE_MS) }, () => {
      resolve(() => { over.resolve(undefined) })
      return over.promise
    }).catch(() => { resolve(null) })
  })
}
