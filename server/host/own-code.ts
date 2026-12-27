/**
 * Sees to it that a Node program of the app runs no code that lies outside of the app's folder.
 *
 * When a package is not in `node_modules`, Node looks for it in every folder above, up to the root of the drive, and in the folders
 * that `NODE_PATH` names. Many packages ask for others that need not be there: `ws` for `bufferutil`, Vite for `fsevents`. On Windows
 * every user of a PC may make a folder such as `C:\node_modules`. What somebody has put there would then run with the rights of whoever
 * starts the app. So whatever Node finds outside of the app's folder counts as not found, however it was asked for.
 *
 * Windows looks for a program that is named without a path in the current folder first. That is turned off as well, for this program
 * and not for those it starts (`scrubbedParentEnv` in `platform.ts`): theirs is the user's work.
 *
 * Every file that is started as a program imports this before anything else, and packages only with `import()` or `require`. What a file
 * and its own files import above their code is looked for before any of that code runs.
 *
 * It holds for the thread it was loaded in. Whoever starts another one, or another Node program, has to have this loaded there too.
 * @module host/own-code
 */

import { registerHooks } from 'node:module'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_DIR, APP_NAME } from './places.ts'
import { NO_CURRENT_FOLDER } from './platform.ts'

/**
 * Whether a file belongs to the app.
 * @param path - its whole path.
 * @returns true when it lies in the app's folder.
 */
export function isOwn(path: string): boolean {
  const inside = relative(APP_DIR, path)
  return inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)
}

registerHooks({
  resolve: (name, context, next) => {
    const found = next(name, context)
    if (!found.url.startsWith('file:')) return found
    const path = fileURLToPath(found.url)
    if (isOwn(path)) return found
    // As Node says it of one that is not there, because whoever can do without it looks at that.
    const code = context.conditions.includes('import') ? 'ERR_MODULE_NOT_FOUND' : 'MODULE_NOT_FOUND'
    throw Object.assign(new Error(`Cannot find '${name}' in the folder of the app. What lies at ${path} is not part of it, and is not used.`), { code })
  },
})

process.env[NO_CURRENT_FOLDER] ??= APP_NAME
