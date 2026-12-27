// Waiting for things, and for processes, in the checks and in the programs that they start.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const COMPILER = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')

/** Build the program that stands in for others (`stand-in.cs`); undefined where the compiler of Windows is not there. */
export function buildStandIn(target) {
  if (!existsSync(COMPILER)) return undefined
  execFileSync(COMPILER, ['/nologo', `/out:${target}`, join(import.meta.dirname, 'stand-in.cs')], { windowsHide: true })
  return target
}

/** Wait until something is so. */
export async function until(isSo, what, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const value = await isSo()
    if (value) return value
  }
  throw new Error(`${what} within ${ms} ms`)
}

/** Whether a process is there. */
export function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Wait until none of them is there any more. One that is left is not ended here: the number of a program that has ended is soon that of
 * another, which may be anybody's. The stand-ins end by themselves.
 */
export async function allGone(pids, ms) {
  const started = Date.now()
  await until(() => !pids.some(isRunning), 'the end of all', ms).catch((error) => {
    throw new Error(`${error.message}: ${pids.filter(isRunning).join(', ')} of ${pids.join(', ')} are still there`)
  })
  return Date.now() - started
}

/** Have every stand-in end that notes its process id in one of these files. No number is needed for that, which may be another's by then. */
export const stopAll = (...files) => { for (const file of files) writeFileSync(`${file}.stop`, '') }

/** The process ids that a stand-in and all it has started have written down, once there are that many. */
export const pidsIn = (file, count) => until(() => {
  const pids = existsSync(file) ? readFileSync(file, 'utf8').split(/\s+/).filter(Boolean).map(Number) : []
  return pids.length >= count && pids
}, `${count} processes`)

/** The same of a stand-in that is `mixed`: what the user can see, and what nobody can. */
export const mixedIn = async file => ({ shown: await pidsIn(`${file}.shown`, 2), hidden: await pidsIn(`${file}.hidden`, 4) })

/**
 * Look what is left of a `mixed` stand-in after its end: the window with what came from it, and nothing else. Then the window closes by itself.
 * @param file - the one it was given.
 * @param all - what {@link mixedIn} has found.
 * @param ms - how long the end of the others may still take.
 */
export async function onlyShown(file, { shown, hidden }, ms = 100) {
  await allGone(hidden, ms)
  await sleep(500)
  const isThere = shown.map(isRunning)
  stopAll(`${file}.shown`)
  if (isThere.includes(false)) throw new Error(`the window and what came from it: ${shown.map((pid, at) => `${pid} is ${isThere[at] ? 'there' : 'gone'}`).join(', ')}`)
  await allGone(shown, 3000)
}
