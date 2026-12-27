/**
 * Makes the page: turns `page/` into the files that a browser gets, with Vite, and remembers from what it made them. The app
 * looks at that when it starts, and has the page made anew when its source has changed, after an update for example.
 *
 * Making it is a program of its own (`npm run build`, this file), because Vite sets the environment of the program it runs in,
 * and that of the app goes on to Claude Code.
 * @module app/page-build
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { APP_DIR, PAGE_DIR } from '../host/places.ts'
import { scrubbedParentEnv } from '../host/platform.ts'

/** Beside the made page: what it was made from. */
const MARK = 'made-from.txt'
/** The last characters of what a failed build said that are shown. */
const DETAIL_CHARS = 3000

/** The page could not be made, with a sentence that says why. */
export class PageError extends Error {}

/** @returns a checksum of everything the page is made from. */
function sourceMark(): string {
  const hash = createHash('sha256')
  const files = readdirSync(join(APP_DIR, 'page'), { recursive: true, encoding: 'utf8' }).map(name => join('page', name)).sort()
  for (const name of [...files, 'vite.config.ts', 'package.json']) {
    const path = join(APP_DIR, name)
    // Line ends differ with how the folder was fetched, and mean nothing.
    if (statSync(path).isFile()) hash.update(`${name.replaceAll('\\', '/')}\0`).update(readFileSync(path, 'latin1').replaceAll('\r\n', '\n')).update('\0')
  }
  return hash.digest('hex')
}

/** Whether the made page is there, and whether it is what the source says now. */
function pageState(): 'missing' | 'old' | 'ready' {
  if (!existsSync(join(PAGE_DIR, 'index.html'))) return 'missing'
  const mark = join(PAGE_DIR, MARK)
  return existsSync(mark) && readFileSync(mark, 'utf8') === sourceMark() ? 'ready' : 'old'
}

/** @returns whether the packages for making the page are installed. */
function canBuild(): boolean {
  try {
    createRequire(import.meta.url).resolve('vite/package.json')
    return true
  } catch {
    return false
  }
}

/**
 * See to it that the page is there and up to date.
 * @param say - hears that it is being made, which takes some seconds.
 * @param warn - hears that an old one has to do.
 * @throws {PageError} when there is none and none can be made.
 */
export async function preparePage(say: (message: string) => void, warn: (message: string) => void): Promise<void> {
  const state = pageState()
  if (state === 'ready') return
  try {
    if (!canBuild()) throw new PageError('Packages are missing. Run "npm ci" in the folder of the app.')
    say('Making the page. This happens once, and after an update.')
    await runBuild()
  } catch (error) {
    if (state === 'missing') throw error
    warn(`the page could not be made anew, so the last one is used: ${(error as Error).message}`)
  }
}

/** Run this file as a program. */
function runBuild(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { cwd: APP_DIR, env: scrubbedParentEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let said = ''
    const keep = (chunk: Buffer): void => { said = (said + chunk.toString('utf8')).slice(-DETAIL_CHARS) }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new PageError(`Making the page failed with ${String(code)}:\n${said.trim()}`))
    })
  })
}

if (import.meta.main) {
  const { isOwn } = await import('../host/own-code.ts')
  const { build } = await import('vite')
  const { default: config } = await import('../../vite.config.ts')
  // Vite looks for the packages of the page itself, and in the folders above as well.
  const ownOnly: Plugin = {
    name: 'own-only',
    enforce: 'pre',
    load(id) {
      const [path = ''] = id.split('?', 1)
      if (isAbsolute(path) && !isOwn(path)) this.error(`${path} is not part of the app, and does not come into its page.`)
    },
  }
  const mark = sourceMark()
  // The styles take no settings from a file. For one Vite would look in the folders above too.
  await build({ ...config, configFile: false, plugins: [ownOnly], css: { postcss: {} } })
  writeFileSync(join(PAGE_DIR, MARK), mark)
}
