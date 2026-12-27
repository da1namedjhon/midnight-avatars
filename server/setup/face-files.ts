/**
 * The list of all files that the face is made of, `avatar-engine/files.json`: for each its name, the group it belongs to, its address, a second one
 * where there is one, its size, its SHA-256, and what it takes inside the Linux of the app.
 *
 * Its groups, in the order in which they are used: `linux` is the Linux itself, `python`, `packages`, `sources` and `models` go into it, and so does
 * `own`, which are files of this app that come with its releases. Those need no address of their own, because they lie beside the archive of the app.
 * @module setup/face-files
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ListedFile } from './downloads.ts'

export type FaceGroup = 'linux' | 'python' | 'packages' | 'sources' | 'models' | 'own'

/** One of them. */
export interface FaceFile extends ListedFile {
  group: FaceGroup
  /** Its place below the folder of the engine; a package has none, because pip knows it. */
  to?: string
  /** Of a package, its exact version. */
  package?: string
  version?: string
  /** Names of files in a package that nobody needs, in which `*` stands for anything. */
  leaveOut?: readonly string[]
  /** What it takes on the disk of the Linux. */
  unpacked: number
}

/** All of them. */
export interface FaceFiles {
  files: readonly FaceFile[]
  /** What is made on this PC in the end, also for a while, in bytes. */
  made: number
}

/**
 * Say where a file is that comes with the release of this app: beside the archive of the app, whose address is the only one there is of the release.
 * @param appDir - the folder of the app.
 * @param name - the file.
 * @returns its address; undefined when there is no release yet.
 */
export function releaseUrl(appDir: string, name: string): string | undefined {
  try {
    const { url } = (JSON.parse(readFileSync(join(appDir, 'setup', 'fixed.json'), 'utf8')) as { app: { url: string } }).app
    return url === '' ? undefined : new URL(name, url).href
  } catch {
    return undefined
  }
}

/**
 * Read the list.
 * @param appDir - the folder of the app.
 * @returns it; undefined when the engine is not among the files of the app.
 */
export function readFaceFiles(appDir: string): FaceFiles | undefined {
  let text: string
  try {
    text = readFileSync(join(appDir, 'avatar-engine', 'files.json'), 'utf8')
  } catch {
    return undefined
  }
  const { files, made } = JSON.parse(text) as FaceFiles
  return {
    made,
    files: files.map((file) => {
      const url = file.url ?? releaseUrl(appDir, file.name)
      return url === undefined ? file : { ...file, url }
    }),
  }
}

/**
 * Take one checksum of several files, by which it shows whether something was made from the same ones.
 * @param files - the files.
 * @param more - whatever else it was made from.
 * @returns the checksum.
 */
export function sumOf(files: readonly FaceFile[], ...more: readonly string[]): string {
  return createHash('sha256').update([...files.map(({ sha256 }) => sha256).sort(), ...more].join('\n')).digest('hex')
}
