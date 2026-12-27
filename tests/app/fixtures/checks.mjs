// What every check program here has: run a check and count it, compare, wait, and say at the end how it went.
import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'

export { allGone, buildStandIn, isRunning, mixedIn, onlyShown, pidsIn, stopAll, until } from './processes.mjs'

const counts = { passed: 0, failed: 0, skipped: 0 }

/** Run one check; a throw in it is its failure. */
export async function check(name, body) {
  try {
    await body()
    counts.passed += 1
    console.log(`  PASS  ${name}`)
  } catch (error) {
    counts.failed += 1
    console.log(`  FAIL  ${name}\n        ${error?.stack ?? error}`)
  }
}

/** Count a check that cannot be made on this PC. */
export function skip(name) {
  counts.skipped += 1
  console.log(`  SKIP  ${name}`)
}

export function assert(isTrue, message = 'it is not so') {
  if (!isTrue) throw new Error(message)
}

/** Compare two values by what is in them. */
export function same(actual, expected, what = 'value') {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(`${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
}

/** Expect a throw, and give what was thrown. */
export async function thrownBy(body) {
  try {
    await body()
  } catch (error) {
    return error
  }
  throw new Error('nothing was thrown')
}

/** Whether somebody listens at an address. Windows takes 2 s to say no on this PC, so that long is waited. */
export function answers(host, port, ms = 3000) {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    const over = (is) => { socket.destroy(); resolve(is) }
    socket.setTimeout(ms, () => { over(false) })
    socket.on('connect', () => { over(true) }).on('error', () => { over(false) })
  })
}

/** A folder of its own for this program, removed at the end. */
export const temp = mkdtempSync(join(tmpdir(), 'avatars-check-'))

/** Say how it went, and end. */
export async function finish() {
  for (let left = 10; left > 0; left -= 1) {
    try {
      rmSync(temp, { recursive: true, force: true })
      break
    } catch {
      // Windows lets go of a program that has just ended a moment later.
      await sleep(200)
    }
  }
  console.log(`\n${counts.passed} passed, ${counts.failed} failed${counts.skipped === 0 ? '' : `, ${counts.skipped} skipped`}`)
  // Not at once: Node on Windows can fail at `process.exit` shortly after a `fetch`, see `leave` in `server/app/main.ts`.
  process.exitCode = counts.failed === 0 ? 0 : 1
  setTimeout(() => { process.exit() }, 1000).unref()
}
