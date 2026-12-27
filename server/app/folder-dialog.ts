/**
 * Lets the user choose a folder in Windows' own window, because a page never learns the path of a folder that is chosen in the browser.
 *
 * `POST /app/folder` with `{ from? }`, the folder to begin in → `{ folder }`, empty when the window was closed without one. Only one such window
 * is open at a time; `409 { error }` says so. The window closes when the page that has asked goes away, and with the app. Choosing changes
 * nothing yet: the page puts the path into its field, and it is saved like one that was typed.
 * @module app/folder-dialog
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { scrubbedParentEnv } from '../host/platform.ts'
import type { SubprocessRuntime, WebRoute } from '../host/platform.ts'
import { programOutput } from '../talk/claude-process.ts'
import { readObject, sendJson } from './json.ts'

const SCRIPT = join(import.meta.dirname, 'folder-dialog.ps1')
/** For how long the window may stay open. */
const OPEN_MS = 600_000
/** The longest path that Windows has, in bytes of UTF-8. */
const PATH_BYTES = 100_000

/**
 * Make the answer to `POST /app/folder`.
 * @param subprocess - starts the window.
 * @returns the handler.
 */
export function folderDialog(subprocess: Pick<SubprocessRuntime, 'spawn'>): WebRoute['handler'] {
  let isOpen = false
  return async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'use POST /app/folder' })
      return
    }
    const { from } = await readObject(req) ?? {}
    if (isOpen) {
      sendJson(res, 409, { error: 'The window for choosing a folder is open already. It may be behind another one.' })
      return
    }
    isOpen = true
    const gone = new AbortController()
    res.on('close', () => { gone.abort() })
    try {
      const folder = await programOutput({
        argv: [
          join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          '-NoLogo', '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
        ],
        cwd: homedir(),
        env: { ...scrubbedParentEnv(), MIDNIGHT_FOLDER: typeof from === 'string' ? from : '' },
      }, { subprocess, timeoutMs: OPEN_MS, graceMs: 1000, maxBytes: PATH_BYTES, signal: gone.signal })
      sendJson(res, 200, { folder: folder.trim() })
    } catch {
      sendJson(res, 500, { error: 'The window for choosing a folder could not be opened. Type or paste the path instead.' })
    } finally {
      isOpen = false
    }
  }
}
