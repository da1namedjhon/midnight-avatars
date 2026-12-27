/**
 * Opens a program in a window of its own, for the user: Claude Code, or the installer of Claude Code. It is none of the app's programs, so it stays when
 * the app ends.
 *
 * Node cannot ask Windows for a new window. But a program without any console gets a new, visible one from Windows for each console program that it
 * starts. So this file runs twice more: once without a console (`carry`), and from that in the new window (`show`), where it starts the program and
 * keeps the window open for as long as there is something to read. No shell takes part, and every argument arrives as it is.
 *
 *     node window.ts carry|show error|always <program> [arguments]
 * @module setup/window
 */

import { spawn } from 'node:child_process'
import { openSync, readSync, writeSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** What to start, and where. */
export interface WindowProgram {
  file: string
  args: readonly string[]
  cwd: string
  /** All of its environment. */
  env: NodeJS.ProcessEnv
  /** When the window waits for a key before it closes: only when the program ended with a fault, or always. */
  waits: 'error' | 'always'
}

/**
 * Open the window.
 * @param program - what is to run in it.
 * @param warn - hears when it could not be opened.
 */
export function openWindow({ file, args, cwd, env, waits }: WindowProgram, warn: (message: string) => void): void {
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'carry', waits, file, ...args], { cwd, env, detached: true, stdio: 'ignore' })
    .on('error', (error) => { warn(`the window for ${file} could not be opened: ${String(error)}`) })
    .unref()
}

/** Start it, without a console of its own to give. The new one is that of the program, and this one ends with it. */
function carry(words: readonly string[]): void {
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'show', ...words], { stdio: 'ignore' })
}

/** Run the program in the window this runs in. */
function show([waits, file = '', ...args]: readonly string[]): void {
  // What was handed down leads nowhere; these are the window's keyboard and screen.
  const [keys, screen] = [openSync('\\\\.\\CONIN$', 'r+'), openSync('\\\\.\\CONOUT$', 'r+')]
  process.title = 'Midnight Avatars'
  // Ctrl+C is for the program. This one ends when that has.
  process.on('SIGINT', () => undefined)
  const over = (said: string): void => {
    writeSync(screen, `\r\n${said}Press Enter to close this window.\r\n`)
    readSync(keys, Buffer.alloc(16))
    process.exit()
  }
  spawn(file, args, { stdio: [keys, screen, screen] })
    .on('error', (error) => { over(`This could not be started: ${file}\r\n${error.message}\r\n`) })
    .on('exit', (code) => {
      if (code !== 0) over(`It has ended with the error ${String(code)}. `)
      else if (waits === 'always') over('')
    })
}

if (import.meta.main) {
  const [role, ...words] = process.argv.slice(2)
  if (role === 'carry') carry(words)
  else show(words)
}
