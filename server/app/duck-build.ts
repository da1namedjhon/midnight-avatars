/**
 * Builds the helper that turns other programs down while the voice speaks, from its source in this folder and with the C# compiler
 * that comes with Windows. Nothing is fetched for it. Without the compiler the app goes on, and other programs stay as loud as
 * they are.
 * @module app/duck-build
 */

import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { AUDIO_DUCK_SOURCE } from '../host/places.ts'
import { scrubbedParentEnv } from '../host/platform.ts'

/** The compiler is part of .NET Framework 4, which every Windows 10 and 11 has. */
const COMPILER = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
const BUILD_MS = 60_000

/**
 * Build it, unless it is there and not older than its source.
 * @param target - where it has to lie.
 * @param warn - hears when it cannot be built.
 * @returns when that is done; never rejects.
 */
export async function buildAudioDuck(target: string, warn: (message: string) => void): Promise<void> {
  const made = statSync(target, { throwIfNoEntry: false })
  if (made !== undefined && made.mtimeMs >= statSync(AUDIO_DUCK_SOURCE).mtimeMs) return
  const fresh = `${target}.new`
  try {
    if (!existsSync(COMPILER)) throw new Error(`${COMPILER} is not there`)
    mkdirSync(dirname(target), { recursive: true })
    await new Promise<void>((resolve, reject) => {
      execFile(COMPILER, ['/nologo', '/target:exe', `/out:${fresh}`, AUDIO_DUCK_SOURCE], { windowsHide: true, timeout: BUILD_MS, env: scrubbedParentEnv() },
        (error, stdout) => { if (error === null) resolve(); else reject(new Error(stdout.trim() === '' ? String(error) : stdout.trim())) })
    })
    renameSync(fresh, target)
  } catch (error) {
    rmSync(fresh, { force: true })
    warn(`other programs are not turned down while the voice speaks, because the helper for it could not be built: ${String(error)}`)
  }
}
