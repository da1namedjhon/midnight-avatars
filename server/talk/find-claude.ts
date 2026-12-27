/**
 * Finds the Claude Code that is installed on this PC, and what to start for it.
 *
 * It is looked for each time one is started: it may have been installed, moved or updated a moment ago. In this order:
 *
 * 1. the setting `claudeBin`;
 * 2. where Anthropic's installer puts it, `.local\bin\claude.exe` in the user's folder. That installer need not add the folder to the search path, and a search
 *    path that it does add is not known to a program that was running already;
 * 3. the search path, which also has what npm, WinGet and others install. The current folder is never searched, as Windows itself would do.
 *
 * ## Batch files
 *
 * npm puts a `claude.cmd` into the search path. A batch file can only be run by `cmd.exe`, which reads the arguments once more as a command line, where `%`, `&`
 * and `^` mean something and a line break ends the command. No way of quoting is safe for every text. So a batch file is never run. Those of npm and its kin
 * only name the real program, and that is what is started; one that names none is refused.
 *
 * @module talk/find-claude
 */

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, isAbsolute, join, resolve, sep } from 'node:path'

/** What to start for Claude Code. */
export interface ClaudeProgram {
  /** The program, a real executable. */
  file: string
  /** What comes before Claude Code's own arguments. */
  args: readonly string[]
  /** How the user starts it in a terminal. */
  command: string
}

/** Claude Code is not there, or cannot be started. The message is for the user. */
export class NoClaude extends Error {
  override readonly name = 'NoClaude'
}

/** Where to look; the tests have places of their own. */
export interface SearchOptions {
  env?: NodeJS.ProcessEnv
  /** The user's folder. */
  home?: string
}

const INSTALL_HINT = 'Install it as Anthropic describes at https://code.claude.com/docs/en/setup and start it once in a terminal to sign in, then start voice again.'
/** Largest batch file that is read; those of npm have 400 bytes. */
const BATCH_CAP = 16_384
/** The last thing a batch file of npm's kin does: start a program, or Node with a script, and pass all arguments on. Its own folder is `%~dp0` or `%dp0%`. */
const PASSES_ON = /"(%~dp0|%dp0%)?([^"%]+\.(?:exe|[cm]?js))"[ \t]+%\*/gi

/** Whether it is a file that Windows can start as a program. A package that was not installed completely has a text in its place. */
function isProgram(path: string): boolean {
  let file: number | undefined
  try {
    file = openSync(path, 'r')
    const head = Buffer.alloc(2)
    return readSync(file, head, 0, 2, 0) === 2 && head.toString('latin1') === 'MZ'
  } catch {
    // Not there, or one of the names that Windows puts there for its store apps, which cannot be read.
    return false
  } finally {
    if (file !== undefined) closeSync(file)
  }
}

/** What a batch file starts; undefined when that cannot be told. */
function behindBatch(path: string): Omit<ClaudeProgram, 'command'> | undefined {
  if (statSync(path).size > BATCH_CAP) return undefined
  for (const [, own, rest = ''] of [...readFileSync(path, 'utf8').matchAll(PASSES_ON)].reverse()) {
    if (own === undefined && !isAbsolute(rest)) continue
    const target = own === undefined ? resolve(rest) : join(path, '..', rest)
    if (extname(target).toLowerCase() === '.exe' ? isProgram(target) : existsSync(target)) return startOf(target)
  }
  return undefined
}

/** How to start a program or a script of Node's. */
function startOf(path: string): Omit<ClaudeProgram, 'command'> {
  return extname(path).toLowerCase() === '.exe' ? { file: path, args: [] } : { file: process.execPath, args: [path] }
}

/** What to start for a file; undefined when it is none that can be started. */
function programAt(path: string): Omit<ClaudeProgram, 'command'> | undefined {
  try {
    switch (extname(path).toLowerCase()) {
      case '.exe': return isProgram(path) ? startOf(path) : undefined
      case '.js': case '.cjs': case '.mjs': return existsSync(path) ? startOf(path) : undefined
      case '.cmd': case '.bat': return existsSync(path) ? behindBatch(path) : undefined
      default: return undefined
    }
  } catch {
    // It cannot be read, so it cannot be started either.
    return undefined
  }
}

/** A path as a user types it: with the quotes that Windows copies along, and with `~` or `%USERPROFILE%` for their folder. */
function typedPath(typed: string, home: string): string {
  return typed.trim().replace(/^"(.*)"$/, '$1').replace(/^(?:~|%USERPROFILE%)(?=[\\/])/i, () => home).replaceAll('/', sep)
}

/** The program that the setting names. */
function chosen(setting: string, home: string): ClaudeProgram {
  const path = typedPath(setting, home)
  if (!isAbsolute(path)) throw new NoClaude(`The setting claudeBin has to be the whole path of Claude Code on Windows, such as C:\\Users\\me\\.local\\bin\\claude.exe. It is "${setting}".`)
  const found = [path, `${path}.exe`, `${path}.cmd`].map(programAt).find(program => program !== undefined)
  if (found !== undefined) return { ...found, command: path }
  if (!existsSync(path)) throw new NoClaude(`There is no Claude Code at ${path}, where the setting claudeBin has it. Correct the setting, or empty it to have Claude Code looked for.`)
  throw new NoClaude(`${path} cannot be started. The setting claudeBin has to name claude.exe itself, or the claude.cmd that npm has made.`)
}

/**
 * Find Claude Code.
 * @param setting - where the user says it is; empty to have it looked for.
 * @param options - where to look.
 * @returns what to start.
 * @throws {NoClaude} when it is not there, or cannot be started safely.
 */
export function findClaude(setting: string, { env = process.env, home = homedir() }: SearchOptions = {}): ClaudeProgram {
  if (setting.trim() !== '') return chosen(setting, home)
  const folders = (env['PATH'] ?? env['Path'] ?? '').split(';').map(folder => folder.trim().replace(/^"(.*)"$/, '$1')).filter(folder => isAbsolute(folder))
  const installed = join(home, '.local', 'bin', 'claude.exe')
  const isInPath = folders.some(folder => resolve(folder).toLowerCase() === resolve(installed, '..').toLowerCase())
  if (isProgram(installed)) return { file: installed, args: [], command: isInPath ? 'claude' : installed }
  let unusable: string | undefined
  for (const folder of folders) {
    for (const name of ['claude.exe', 'claude.cmd', 'claude.bat']) {
      const path = join(folder, name)
      const program = programAt(path)
      if (program !== undefined) return { ...program, command: 'claude' }
      if (existsSync(path)) unusable ??= path
    }
  }
  throw new NoClaude(unusable === undefined
    ? `Claude Code was not found on this PC. ${INSTALL_HINT}`
    : `${unusable} was found, but it is not a Claude Code that can be started. ${INSTALL_HINT}`)
}
