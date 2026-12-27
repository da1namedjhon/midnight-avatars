/**
 * The folders the talk makes on Windows for a while, and what is left in them when the app was killed. In them are a talk's tasks, what
 * Claude Code said about its work, and the program parts that Claude Code loads, so nobody but the user may read or change them.
 *
 * - `<name of the app>-worker-…`: the spool folder of a Claude Code in a terminal (`spool-channel.ts`). In use for as long as the
 *   channel runs whose process id is in it.
 * - `<name of the app>-check` in the temporary folder, for a Claude Code in WSL, or `terminal-check` in the app's own: where the
 *   terminal is tried out (`terminal-check.ts`). Each trial has a file in it that names the process it belongs to.
 *
 * What is left is removed by the next one, and by the app when it starts ({@link clearLeft}), but nothing that is in use, also by another
 * copy of the app. The spool folders of a Claude Code in WSL are in WSL. `place-wsl.ts` sees to those.
 *
 * @module talk/temp-folders
 */

import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { APP_NAME, TALK_DIR } from '../host/places.ts'
import { isRunning } from '../host/windows-processes.ts'

/** How a spool folder is called, before the letters that make it the only one. */
const SPOOL = `${APP_NAME}-worker-`
/** The file in it with the process id of the channel that has it. */
const KEEPER = 'channel'
/** One without that file is only just being made, unless it is older than this. */
const NEW_MS = 60_000
/** The file of a trial: the process it belongs to, and its name. */
const TRIAL = /^trial-(\d+)-(\w+)$/

/**
 * Where temporary folders go. A new folder can be read by whoever can read the one it is made in. Windows keeps the user's own folder
 * from other users, and the usual temporary folder is in there. One that was set to another place, as `D:\Temp`, is open to all of them.
 * @returns the user's temporary folder, or one in the app's own folder where that one is not in the user's.
 */
export function tempRoot(): string {
  try {
    const [temp, home] = [realpathSync.native(tmpdir()), realpathSync.native(homedir())]
    // Between two drives this is an absolute path.
    const from = relative(home, temp)
    if (!isAbsolute(from) && from.split(/[\\/]/, 1)[0] !== '..') return temp
  } catch {
    // One of them is not there.
  }
  const own = join(TALK_DIR, 'temp')
  mkdirSync(own, { recursive: true })
  return realpathSync.native(own)
}

/** Where the terminal is tried out: in the app's own folder for a Claude Code on Windows. */
export const TRIAL_FOLDER = join(TALK_DIR, 'terminal-check')
/** The same for one in WSL. */
export const trialFolderForWsl = (): string => join(tempRoot(), `${APP_NAME}-check`)

/**
 * Make a spool folder for this process, and remove those that others have left.
 * @returns its path.
 */
export function makeSpool(): string {
  const root = tempRoot()
  const spool = mkdtempSync(join(root, SPOOL))
  writeFileSync(join(spool, KEEPER), String(process.pid))
  clearSpools(root)
  return spool
}

/**
 * Have a trial begin: say in its folder, which is made if need be, that it is in use.
 * @param folder - the folder.
 * @param name - of the trial; what it makes in there is called {@link madeBy}.
 */
export function beginTrial(folder: string, name: string): void {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, `trial-${process.pid}-${name}`), '')
}

/** What a trial makes in its folder. */
export const madeBy = (name: string): string => `made-${name}`

/**
 * Remove what a trial has made, and the folder unless it is in use for another one.
 * @param folder - the folder.
 * @param name - of the trial.
 * @param pid - the process it belongs to.
 */
export function endTrial(folder: string, name: string, pid: number = process.pid): void {
  rmSync(join(folder, madeBy(name)), { recursive: true, force: true })
  rmSync(join(folder, `trial-${pid}-${name}`), { force: true })
  try {
    rmdirSync(folder)
  } catch {
    // Another trial has its file in there, or a program has the folder open.
  }
}

/** Remove what is left of earlier talks. It is for the start of the app, does not start WSL, and never throws. */
export function clearLeft(): void {
  for (const clear of [() => { clearSpools(tempRoot()) }, () => { clearTrials(TRIAL_FOLDER) }, () => { clearTrials(trialFolderForWsl()) }]) {
    try {
      clear()
    } catch {
      // Nothing is there, or something still has a file of it. There will be another time.
    }
  }
}

function clearSpools(root: string): void {
  for (const name of readdirSync(root)) {
    if (!name.startsWith(SPOOL)) continue
    const folder = join(root, name)
    try {
      if (isLeft(folder)) rmSync(folder, { recursive: true, force: true })
    } catch {
      // As above.
    }
  }
}

/** Whether nobody has a spool folder any more. */
function isLeft(folder: string): boolean {
  let keeper = 0
  try {
    keeper = Number(readFileSync(join(folder, KEEPER), 'utf8'))
  } catch {
    // It is not there yet, or it never came to that.
  }
  return keeper > 0 ? !isRunning(keeper) : Date.now() - statSync(folder).mtimeMs > NEW_MS
}

/** Clear up after the trials whose process is gone. An empty folder stays: the user can have a Claude Code of their own open in it. */
function clearTrials(folder: string): void {
  for (const file of readdirSync(folder)) {
    const [, pid, name = ''] = TRIAL.exec(file) ?? []
    if (pid !== undefined && !isRunning(Number(pid))) endTrial(folder, name, Number(pid))
  }
}
