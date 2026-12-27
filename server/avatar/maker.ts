/**
 * Runs one of the programs that make the files of a face, from its beginning to its end: `prepare.py`, which needs the graphics card, and `bring.py`,
 * which does not. Both say on their stdout how far they are, and at last that it is done or why it was not, as lines of JSON.
 * @module avatar/maker
 */

import { FaceProcess, installHint, NOT_INSTALLED } from './process.ts'
import type { FaceExit, FaceProcessOptions } from './process.ts'

/** It was not made, with a sentence for the user that says why. */
export class MakeError extends Error {}

/** What is made, and how. */
export interface MakerOptions extends Omit<FaceProcessOptions, 'onData' | 'onExit' | 'script'> {
  readonly script: 'prepare.py' | 'bring.py'
  /** Ends it. What it is aborted with is what {@link runMaker} throws then. */
  readonly signal: AbortSignal
  /** Hears how far it is, from 0 to 100. */
  readonly onPercent: (percent: number) => void
  /** How long it may take, in ms. */
  readonly longestMs: number
  /** What to call it where a sentence begins, as `Preparing the face`. */
  readonly what: string
}

/** A line of a program as an object; undefined for anything else it prints. */
function objectIn(line: string): Record<string, unknown> | undefined {
  try {
    const said: unknown = JSON.parse(line)
    return typeof said === 'object' && said !== null ? said as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/**
 * Run the program.
 * @param options - which, and with what.
 * @throws {MakeError} when it did not make anything, and what the signal was aborted with once it has ended because of that.
 */
export async function runMaker({ signal, onPercent, longestMs, what, ...options }: MakerOptions): Promise<void> {
  signal.throwIfAborted()
  let [text, isDone, isLate] = ['', false, false]
  let fault: string | undefined
  const { promise: gone, resolve } = Promise.withResolvers<FaceExit>()
  const child = new FaceProcess({
    ...options,
    onData: (chunk) => {
      const lines = `${text}${chunk.toString('utf8')}`.split('\n')
      text = lines.pop() ?? ''
      for (const said of lines.map(objectIn)) {
        if (said?.['type'] === 'progress' && typeof said['percent'] === 'number') onPercent(said['percent'])
        if (said?.['type'] === 'error') fault = String(said['message'])
        if (said?.['type'] === 'done') isDone = true
      }
    },
    onExit: resolve,
  })
  // They do not read stdin, so they are killed.
  const end = (): void => { void child.close(true) }
  signal.addEventListener('abort', end, { once: true })
  const timer = setTimeout(() => {
    isLate = true
    end()
  }, longestMs)
  timer.unref()
  const { code, detail } = await gone
  clearTimeout(timer)
  signal.removeEventListener('abort', end)
  signal.throwIfAborted()
  if (isLate) throw new MakeError(`${what} took too long.`)
  if (isDone) return
  const sentence = code === NOT_INSTALLED ? installHint(options.target.distro) : fault ?? `${what} did not work.`
  throw new MakeError(sentence, { cause: `exit code ${String(code)}${detail === '' ? '' : `: ${detail.slice(-300)}`}` })
}
