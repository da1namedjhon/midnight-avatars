/**
 * What the avatars remember: small text files, for the user to read and to write in as well.
 *
 * In the folder of a face, beside its `persona.txt`:
 *
 * - `story.md`: who it is, in sections with a `## Heading`. The one about how it greets is part of the first
 *   message of a talk ({@link AvatarMemory.opening}); the rest is only used when something is looked up, or when
 *   the user's words are about just that ({@link AvatarMemory.passages}).
 * - `diary.md`: what it wrote down about the talks, one line each, `2024-12-24: text`, the newest last.
 * - `diary-old.md`: lines that were moved out of the diary, because that keeps the newest
 *   {@link DIARY_LINES}. Nothing is ever deleted from it but with the face, or when the user clears the diary.
 *
 * In the folder above, `user.md`: what all of them may know about the user.
 *
 * Each may be missing, which is the same as empty. They are read when they are needed and not kept, so what is
 * written into one by hand counts at once. A file is never changed in place: a new one takes its place as a whole, and only
 * if the one there is still the one the change was made to. Otherwise the change is made again, to what is there now.
 * A line of the diary therefore never undoes an edit, and neither does a text from the settings, which are told so.
 *
 * Which files are read depends on the face and on nothing the talking model says. What is in them stays on this PC,
 * except for the passages that the talking model is given, and is named in no log.
 *
 * @module avatar/memory
 */
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { looksSecret } from '../host/secrets.ts'
import type { AvatarMemory, Noted, Opening, Passage } from './voice-avatar.ts'
import { dayOf } from './day.ts'
import { isEntry, linesOf, search, sectionsOf } from './recall.ts'
import { soundFiles } from './sounds.ts'

/** The texts that can be written in the settings, and the most characters of each. */
export const MEMORY_CAPS = { story: 8192, diary: 65_536, user: 8192 } as const
export type MemoryText = keyof typeof MEMORY_CAPS

/** How many lines the diary keeps; older ones are moved out of it. */
export const DIARY_LINES = 200
/** The most characters of a line, without its day. */
export const LINE_CAP = 200

const FILES: Readonly<Record<MemoryText, string>> = { story: 'story.md', diary: 'diary.md', user: 'user.md' }
const OLDER = 'diary-old.md'
/** A file over this size (bytes) is none of these: it is not read, or the whole app would stand still for it. */
const FILE_CAP = 1024 * 1024
/** How much of the end of the moved lines is searched (bytes): some years of talks. */
const OLDER_CAP = 128 * 1024
/** How often a change is tried again while a file is held or keeps changing, and how long after (ms). */
const TRIES = 10
const PAUSE_MS = 100
/** How many of the last lines a talk begins with. */
const LAST_LINES = 2
/** A piece of a text that is offered without a lookup: at most 300 characters (about 80 tokens), up to the end of a sentence if there is one. */
const PIECE = /\S(?:.{0,297}[.!?…]["'”’)]*(?=\s|$)|.{0,299}(?=\s|$))/gu

/** The heading of the section about how an avatar greets. */
const GREETING = /\bgreet/i
/** Why a text from the settings was not saved: the file is not the one the user was shown. */
export class ChangedMeanwhile extends Error {}

/**
 * Make a line for the diary of what the talking model wrote.
 * @param text - the text, as it came.
 * @returns one line without markup, at most {@link LINE_CAP} characters long; '' when nothing is left of it.
 */
export function diaryLine(text: string): string {
  const line = text
    .toWellFormed()
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .replace(/[`*_~|#[\]{}\\]+/g, '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    // The day is this program's to write.
    .replace(/^[\s+›-]*(?:\d{4}-\d\d-\d\d\s*[:,–-]?)?\s*/, '')
    .trim()
  const letters = [...line]
  return !/[\p{L}\p{N}]/u.test(line) ? '' : letters.length <= LINE_CAP ? line : `${letters.slice(0, LINE_CAP - 1).join('').trimEnd()}…`
}

/** Tells one state of a text from another, and how long it was. */
function versionOf(text: string): string {
  return `${text.length}-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`
}

/** The end of a file of lines, from its first whole line on; '' when there is no such file. */
function tail(path: string, most: number): string {
  const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0
  if (size <= most) return size === 0 ? '' : readFileSync(path, 'utf8')
  const bytes = Buffer.alloc(most)
  const file = openSync(path, 'r')
  try {
    readSync(file, bytes, 0, most, size - most)
  } finally {
    closeSync(file)
  }
  return bytes.toString('utf8').replace(/^[^\n]*\n/, '')
}

/**
 * Read one of the files.
 * @throws when it is there and cannot be read, or is no text in UTF-8, which a change would destroy.
 */
function read(path: string): string {
  const size = statSync(path, { throwIfNoEntry: false })?.size
  if (size === undefined) return ''
  if (size > FILE_CAP) throw new Error('it is too large')
  return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)).replace(/\r\n?/g, '\n')
}

/** What {@link FaceMemory} needs. */
export interface MemoryOptions {
  /** The folder of a face. */
  readonly folder: (id: string) => string
  /** The folder above, for what all of them know. */
  readonly shared: string
  /** Every name that some face had before and none has now, with the one that face has now. */
  readonly renamed: () => ReadonlyMap<string, string>
  /** Epoch ms. */
  readonly now: () => number
  /** Told what could not be read or written, without a word of it. */
  readonly log: (message: string) => void
}

/** The texts of all faces. Every id it is given has to be that of a face there is. */
export class FaceMemory {
  private readonly options: MemoryOptions
  /** The changes, one after the other. It never rejects. */
  private changing: Promise<unknown> = Promise.resolve()

  constructor(options: MemoryOptions) {
    this.options = options
  }

  /**
   * A text for the settings.
   * @param name - which one.
   * @param id - the face; it does not matter for `user`.
   * @returns the text, and the version to save another one with.
   * @throws when it is there and cannot be read.
   */
  text(name: MemoryText, id: string): { text: string; version: string } {
    const text = read(this.path(name, id))
    return { text, version: versionOf(text) }
  }

  /**
   * Save a text from the settings. Lines that were added at the end of the file since the user was shown it stay.
   * @param name - which one.
   * @param id - the face; it does not matter for `user`.
   * @param text - the whole text.
   * @param version - that of the text it was made from.
   * @throws {@link ChangedMeanwhile} when the file was changed otherwise since; nothing is saved then.
   */
  save(name: MemoryText, id: string, text: string, version: string): Promise<void> {
    const mine = text.replace(/\r\n?/g, '\n').toWellFormed()
    return this.change(this.path(name, id), (now) => {
      if (versionOf(now) === version) return mine
      const length = Number(version.split('-')[0])
      if (!(now.length > length) || versionOf(now.slice(0, length)) !== version) throw new ChangedMeanwhile()
      const added = now.slice(length)
      return mine === '' || mine.endsWith('\n') || added.startsWith('\n') ? mine + added : `${mine}\n${added}`
    })
  }

  /**
   * Empty a text for good; with the diary go the lines that were moved out of it.
   * @param name - which one.
   * @param id - the face; it does not matter for `user`.
   */
  clear(name: MemoryText, id: string): Promise<void> {
    return this.change(this.path(name, id), () => {
      if (name === 'diary') rmSync(join(this.options.folder(id), OLDER), { force: true })
      return ''
    })
  }

  /**
   * What one face remembers, for the talking model, and the sounds it has.
   * @param id - the face.
   * @returns its memory, which reads nothing before it is asked.
   */
  of(id: string): AvatarMemory {
    return {
      id,
      recall: words => this.recall(id, words),
      passages: () => this.passages(id),
      opening: () => this.opening(id),
      remember: line => this.remember(id, line),
      sounds: () => this.sounds(id),
    }
  }

  /**
   * Wait for the changes that were asked for so far.
   * @returns when each of them is made or has failed.
   */
  async settled(): Promise<void> {
    await this.changing
  }

  private path(name: MemoryText, id: string): string {
    return join(name === 'user' ? this.options.shared : this.options.folder(id), FILES[name])
  }

  /** A text for the talking model: one that cannot be read is as good as none. */
  private readable(what: string, from: () => string): string {
    try {
      return from()
    } catch (error) {
      this.options.log(`the ${what} could not be read: ${String(error)}`)
      return ''
    }
  }

  /** The story, in which every avatar is called what it is called now. The other texts tell of real things, where such a word may mean another. */
  private story(id: string): string {
    const story = this.readable('story of a face', () => read(this.path('story', id)))
    const names = story === '' ? undefined : this.options.renamed()
    if (names === undefined || names.size === 0) return story
    const before = [...names.keys()].sort((one, other) => other.length - one.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    return story.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${before.join('|')})(?![\\p{L}\\p{N}])`, 'gu'), name => names.get(name) ?? name)
  }

  private diary(id: string): string {
    return this.readable('diary of a face', () => read(this.path('diary', id)))
  }

  private user(id: string): string {
    return this.readable('text about the user', () => read(this.path('user', id)))
  }

  private recall(id: string, words: string): Passage[] {
    return search(words, {
      story: this.story(id),
      diary: this.diary(id),
      older: this.readable('older diary of a face', () => tail(join(this.options.folder(id), OLDER), OLDER_CAP)),
      user: this.user(id),
    }, this.options.now())
  }

  private passages(id: string): Passage[] {
    const pieces = (from: Passage['from'], about: string, text: string): Passage[] =>
      (text.replace(/\s+/g, ' ').match(PIECE) ?? []).map(piece => ({ from, about, text: piece }))
    return [
      ...sectionsOf(this.story(id)).filter(({ heading }) => !GREETING.test(heading)).flatMap(({ heading, text }) => pieces('story', heading, text)),
      ...sectionsOf(this.user(id)).flatMap(({ heading, text }) => pieces('user', heading, text)),
      ...linesOf(this.diary(id)).flatMap(({ day, text }) => pieces('diary', day, text)),
    ]
  }

  private opening(id: string): Opening {
    return {
      greeting: sectionsOf(this.story(id)).find(({ heading }) => GREETING.test(heading))?.text ?? '',
      diary: linesOf(this.diary(id)).slice(-LAST_LINES).map(({ day, text }) => day === '' ? text : `${day}: ${text}`),
    }
  }

  /** The recordings of a face; it is silent when they cannot be read. */
  private sounds(id: string): string[] {
    try {
      return soundFiles(this.options.folder(id))
    } catch (error) {
      this.options.log(`the sounds of a face could not be read: ${String(error)}`)
      return []
    }
  }

  private async remember(id: string, text: string): Promise<Noted> {
    const line = diaryLine(text)
    if (line === '') return 'known'
    if (looksSecret(text) || looksSecret(line)) return 'secret'
    const older = join(this.options.folder(id), OLDER)
    const plain = (one: string): string => one.normalize('NFKC').toLowerCase()
    let isKnown = false
    try {
      await this.change(this.path('diary', id), (now) => {
        isKnown = linesOf(now).some(one => plain(one.text) === plain(line))
        if (isKnown) return undefined
        const all = `${now}${now === '' || now.endsWith('\n') ? '' : '\n'}${dayOf(this.options.now())}: ${line}\n`.split('\n')
        let over = all.filter(isEntry).length - DIARY_LINES
        const moved: string[] = []
        const kept = all.filter((one) => {
          if (over <= 0 || !isEntry(one)) return true
          over -= 1
          moved.push(`${one}\n`)
          return false
        })
        // First there, then gone from here: whatever happens between the two, no line is lost, and the next try does not add it twice.
        const block = moved.join('')
        if (block !== '' && !tail(older, OLDER_CAP).endsWith(block)) appendFileSync(older, block)
        return kept.join('\n')
      })
    } catch (error) {
      this.options.log(`a line of a diary could not be saved: ${String(error)}`)
      return 'failed'
    }
    return isKnown ? 'known' : 'written'
  }

  /** Change a file once the changes before are made. `edit` gives the new text from the one there is now, or undefined to leave it. */
  private change(path: string, edit: (now: string) => string | undefined): Promise<void> {
    const made = this.changing.then(() => this.replace(path, edit))
    this.changing = made.catch(() => undefined)
    return made
  }

  private async replace(path: string, edit: (now: string) => string | undefined): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      try {
        const now = read(path)
        const next = edit(now)
        if (next === undefined || next === now) return
        writeFileSync(`${path}.tmp`, next)
        if (read(path) === now) {
          renameSync(`${path}.tmp`, path)
          return
        }
        if (tries === TRIES) throw new Error('it keeps changing')
      } catch (error) {
        // An editor may hold the file for a moment. Where the folder is gone the face was deleted, and stays so.
        const { code } = error as NodeJS.ErrnoException
        if (tries === TRIES || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
          rmSync(`${path}.tmp`, { force: true })
          throw error
        }
      }
      await delay(PAUSE_MS)
    }
  }
}
