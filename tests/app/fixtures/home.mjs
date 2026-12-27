// A home folder for a check, whose settings name no program that is there. So the app of a check never starts the real Claude Code, WSL
// or the avatar engine. The app looks for its folders once, when it is loaded: load nothing of it before `useHome`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** All that were made. */
const homes = new Set()

/** The key of the app that runs at a port, from the home folder it was started with, as a program of the user can read it; undefined without one. */
export function keyAt(port) {
  for (const dir of homes) {
    try {
      const noted = JSON.parse(readFileSync(join(dir, '.midnight-avatars', 'running.json'), 'utf8'))
      if (noted.port === port) return noted.key
    } catch {
      // None runs from there.
    }
  }
  return undefined
}

/** Make it. @returns its path. */
export function homeFor(dir, settings = {}) {
  homes.add(dir)
  const data = join(dir, '.midnight-avatars')
  mkdirSync(data, { recursive: true })
  const nowhere = join(dir, 'nowhere')
  writeFileSync(join(data, 'settings.json'), JSON.stringify({
    ...settings,
    parts: { 'voice-face': { wslExe: join(nowhere, 'wsl.exe') }, 'voice-agent': { wslExe: join(nowhere, 'wsl.exe'), claudeBin: join(nowhere, 'claude.exe') } },
  }))
  return dir
}

/** Make it, and have the app that is loaded from now on use it. When some of it was loaded before, this throws, so that no check goes on with the user's own. */
export async function useHome(dir) {
  process.env.USERPROFILE = homeFor(dir)
  const { DATA_DIR } = await import('../../../server/host/places.ts')
  if (DATA_DIR !== join(dir, '.midnight-avatars')) throw new Error(`the app was loaded too early, and would use ${DATA_DIR}`)
  return dir
}
