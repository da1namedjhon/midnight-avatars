/**
 * Unpacks an archive that has a program in it, with the `tar.exe` that Windows has had since version 1803 of Windows 10.
 *
 * It happens in a folder of its own, from which all of it goes to its place at once (`record.ts`). So a program that is there is whole,
 * and one that was broken off is begun anew.
 *
 * The archive has been checked by its SHA-256 before (`voice/model-fetch.ts`). All the same its names are read first, and it is
 * refused when one of them leads out of the folder, or when what came out has a link in it.
 * @module setup/unpack
 */

import { execFile } from 'node:child_process'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { scrubbedParentEnv } from '../host/platform.ts'

/** Windows' own, whatever lies in the search path. */
const TAR = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
/** Room for the list of names. */
const LIST_BYTES = 8 * 1024 * 1024
/** How often, and with what pause, a name is changed again that Windows does not let go of. */
const [RENAMES, RENAME_MS] = [20, 250]

/** An archive cannot be used, with a sentence that says why. */
export class ArchiveError extends Error {}

/** Run it in a folder. It gets no whole path, because an older one may not know all letters that a user's folder can have. */
function tar(args: readonly string[], cwd: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(TAR, args, { cwd, signal, windowsHide: true, maxBuffer: LIST_BYTES, env: scrubbedParentEnv() }, (error, stdout) => {
      if (error === null) resolve(stdout)
      else if (error.code === 'ENOENT') reject(new ArchiveError('This Windows has no tar.exe to unpack the archive with. Windows 10 has it from version 1803 on.', { cause: error }))
      else reject(new ArchiveError('The archive could not be unpacked.', { cause: error }))
    })
  })
}

/**
 * Whether a name in an archive leads out of the folder it is unpacked in, or could. Windows leaves out dots and spaces at the end
 * of a name, so `.. ` is a way up as well, and a colon is that of a drive or of something hidden behind a file.
 * @param name - as it is in the archive.
 * @returns true when nothing with this name may be unpacked.
 */
export function leavesFolder(name: string): boolean {
  if (/^[\\/]|:/.test(name)) return true
  return name.split(/[\\/]+/).some(part => part !== '' && part !== '.' && /^[. ]+$/.test(part))
}

/**
 * Give a file or a folder another name. A program that looks for viruses holds what is new for a moment, so it is tried for a few seconds.
 * @param from - its name.
 * @param to - the new one.
 */
export async function renamePatiently(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      if (attempt >= RENAMES || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await sleep(RENAME_MS)
    }
  }
}

/**
 * Unpack an archive.
 * @param archive - the file.
 * @param into - a folder for it on the same drive. Whatever is in it is removed first.
 * @param program - the name of the program that is wanted.
 * @param signal - breaks it off.
 * @returns the folder in it with the program and all that lies beside that, without other programs.
 * @throws {ArchiveError} when it cannot be used, also when it was broken off.
 */
export async function unpack(archive: string, into: string, program: string, signal: AbortSignal): Promise<string> {
  await rm(into, { recursive: true, force: true, maxRetries: 5 })
  await mkdir(into, { recursive: true })
  const from = relative(into, archive)
  const names = (await tar(['-tf', from], into, signal)).split(/\r?\n/).filter(name => name !== '')
  if (names.some(leavesFolder)) throw new ArchiveError('The archive has a file in it that would lie outside of its folder, so nothing of it was unpacked.')
  await tar(['-xf', from], into, signal)
  const files = await readdir(into, { recursive: true, withFileTypes: true })
  if (files.some(file => !file.isFile() && !file.isDirectory())) throw new ArchiveError('The archive has a link in it, so it is not used.')
  const found = files.find(file => file.isFile() && file.name.toLowerCase() === program.toLowerCase())
  if (found === undefined) throw new ArchiveError(`The archive has no ${program} in it.`)
  // Its libraries are not told apart here, but another program is never needed by this one.
  for (const { name, parentPath } of files) {
    if (parentPath === found.parentPath && name !== found.name && extname(name).toLowerCase() === '.exe') await rm(join(parentPath, name), { maxRetries: 5 })
  }
  signal.throwIfAborted()
  return found.parentPath
}
