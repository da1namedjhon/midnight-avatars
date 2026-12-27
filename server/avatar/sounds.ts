/**
 * The recorded sounds of an avatar, such as a chuckle or a sigh: `sounds/<kind>-<number>.wav` in its own
 * folder, beside its `story.md`, so that they go when the avatar is deleted.
 *
 * The folder is looked at each time, so a file that is put there or taken away counts at once. A file with any
 * other name, a link, and one over {@link SOUND_CAP} is as good as not there.
 *
 * @module avatar/sounds
 */
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { soundKindOf } from './voice-avatar.ts'

/** The largest recording (bytes): more than ten seconds in the best quality these are made in. */
export const SOUND_CAP = 1024 * 1024
const SOUNDS = 'sounds'

/**
 * One recording of an avatar.
 * @param folder - the folder of the avatar.
 * @param name - the name of the file, as it came from anywhere.
 * @returns its path; undefined when it is not there or is none.
 */
export function soundFile(folder: string, name: string): string | undefined {
  if (soundKindOf(name) === undefined) return undefined
  const path = join(folder, SOUNDS, name)
  const found = lstatSync(path, { throwIfNoEntry: false })
  return found?.isFile() === true && found.size <= SOUND_CAP ? path : undefined
}

/**
 * All recordings of an avatar.
 * @param folder - the folder of the avatar.
 * @returns the names of the files; none when it has no such folder.
 */
export function soundFiles(folder: string): string[] {
  const sounds = join(folder, SOUNDS)
  return existsSync(sounds) ? readdirSync(sounds).filter(name => soundFile(folder, name) !== undefined) : []
}
