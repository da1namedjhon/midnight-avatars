/**
 * Starts Midnight Avatars, prints its address and opens it in the browser.
 *
 *     node server/app/main.ts [--no-open] [--port <number>] [--verbose]
 *
 * It ends with Ctrl+C or when its window is closed, and everything it has started ends with it.
 * @module app/main
 */

import '../host/own-code.ts'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { APP_DIR } from '../host/places.ts'
import { scrubbedParentEnv } from '../host/platform.ts'
import type { RunningApp } from './app.ts'

const HELP = `Midnight Avatars

  node server/app/main.ts                  start it, and open it in the browser
  node server/app/main.ts --no-open        do not open the browser, but show an address for it that works once
  node server/app/main.ts --port 5000      begin with another port than that of the settings
  node server/app/main.ts --verbose        say more about what happens`

/** How long ending may take. Windows gives a closed window 5 s, and then ends the program. */
const END_MS = 4500
/** How long it may take after that until nothing is left to do, before the program is ended all the same. */
const LEAVE_MS = 400

let app: RunningApp | undefined
let isEnding = false

/**
 * End this program by leaving it nothing to do. Node on Windows can fail at `process.exit` when it has just begun or has used `fetch`
 * shortly before (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`), and that would be the last thing the user sees.
 */
function leave(code: number): void {
  process.exitCode = code
  setTimeout(() => { process.exit(code) }, LEAVE_MS).unref()
}

/** Leave with a sentence for the user, and nothing of the program's insides. */
function giveUp(message: string): void {
  console.error(message)
  leave(1)
}

/** End everything, and then this program. */
async function end(code: number): Promise<void> {
  if (isEnding) return
  isEnding = true
  setTimeout(() => { process.exit(code) }, END_MS).unref()
  try {
    await app?.stop()
  } catch (error) {
    console.error(error)
  }
  leave(code)
}

/** Open an address in the user's browser. It is not one of the app's programs, and stays when the app ends. */
function openPage(url: string): void {
  const rundll = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe')
  // A browser that is not running yet begins in the folder of whoever starts it, and that of the app could not be replaced or removed then.
  spawn(rundll, ['url.dll,FileProtocolHandler', url], { cwd: homedir(), env: scrubbedParentEnv(), detached: true, stdio: 'ignore' })
    .on('error', () => { console.log(`The browser could not be opened. This address opens the page in it, once: ${url}`) })
    .unref()
}

/**
 * Start the app and see to its end.
 * @param port - the port to begin with; undefined for that of the settings.
 * @param isOpening - whether the page is opened in the browser.
 * @param isVerbose - whether more is said about what happens.
 */
async function run(port: number | undefined, isOpening: boolean, isVerbose: boolean): Promise<void> {
  process.title = 'Midnight Avatars'
  // Windows looks for libraries in the current folder as well, and that may be one where others can put something.
  process.chdir(APP_DIR)
  const time = (): string => new Date().toLocaleTimeString('en-GB')
  const logger = {
    info: (message: string) => { if (isVerbose) console.log(`${time()} ${message}`) },
    warn: (message: string) => { console.warn(`${time()} ${message}`) },
  }
  // SIGHUP is a closed window, SIGBREAK is Ctrl+Break.
  for (const signal of ['SIGINT', 'SIGHUP', 'SIGBREAK', 'SIGTERM'] as const) process.on(signal, () => { void end(0) })
  process.on('uncaughtException', (error) => {
    console.error(`${time()} Midnight Avatars has to end because of a fault in it:`, error)
    void end(1)
  })
  // Whatever way it ends, nothing it has started stays.
  process.on('exit', () => { app?.stopNow() })

  const loaded = await Promise.all([import('./app.ts'), import('./settings.ts'), import('./page-build.ts')]).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') throw error
    giveUp(`Packages are missing. Run "npm ci" in the folder of the app.\n${(error as Error).message}`)
  })
  if (loaded === undefined) return
  const [{ startApp }, { SettingsError }, { PageError }] = loaded
  try {
    app = await startApp({ port, say: console.log, logger })
  } catch (error) {
    if (!(error instanceof SettingsError || error instanceof PageError)) throw error
    giveUp(error.message)
    return
  }
  if (isEnding) {
    await app.stop()
    return
  }
  console.log(app.isNew
    ? `Midnight Avatars runs at ${app.url}\nIt ends when you close this window or press Ctrl+C.`
    : `Midnight Avatars runs already, at ${app.url}`)
  if (isOpening) openPage(app.openAddress())
  else console.log(`This address opens it in your browser, once: ${app.openAddress()}`)
}

/** Read what was asked for, and do it. */
async function main(): Promise<void> {
  if (process.platform !== 'win32') {
    giveUp('Midnight Avatars runs on Windows only.')
    return
  }
  let options: { 'no-open'?: boolean; 'port'?: string; 'verbose'?: boolean; 'help'?: boolean }
  try {
    options = parseArgs({ options: { 'no-open': { type: 'boolean' }, 'port': { type: 'string' }, 'verbose': { type: 'boolean' }, 'help': { type: 'boolean' } } }).values
  } catch (error) {
    giveUp(`${(error as Error).message}\n\n${HELP}`)
    return
  }
  const port = options.port === undefined ? undefined : Number(options.port)
  if (options.help === true) console.log(HELP)
  else if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65_536)) giveUp('A port is a number from 1 to 65535.')
  else await run(port, options['no-open'] !== true, options.verbose === true)
}

await main()
