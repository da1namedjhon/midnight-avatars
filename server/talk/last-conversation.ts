/**
 * The conversation Claude Code had last, which a voice session goes on with when
 * none is running: after a restart of the server or the PC, or after
 * voice was ended.
 *
 * ## What is kept
 *
 * {@link LastConversation} keeps the id of the conversation in a file, with its
 * folder and the time, and nothing of what was said. An id is kept from the first
 * turn on, because before that there is nothing to go on with, and the newest one
 * replaces the one before: `/clear` in the terminal begins another conversation,
 * and so does a copy. It is written at once, because the server is ended without
 * a warning. "New session" forgets it.
 *
 * ## How it is gone on with
 *
 * {@link EarlierConversation} holds that for one voice session. Its workers ask
 * it, immediately before they start Claude Code, what to start on:
 *
 * - no running Claude Code has the conversation: the conversation itself;
 * - another one has it, such as the user's own in another terminal, or that
 *   cannot be told: a copy of it, because two must never write one conversation;
 * - it is gone, or belongs to another folder: a new one.
 *
 * Claude Code can end instead of opening it. Then it is a new one too, and it is
 * not tried again in this voice session. All of this holds until the first turn.
 * From then on the worker has a conversation of its own, whatever it began as.
 *
 * The user is told of a copy and of a new one. That the conversation simply goes
 * on is only logged.
 *
 * @module talk/last-conversation
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ConversationState } from './claude-place.ts'
import type { SessionStart } from './claude-process.ts'
import { record, text } from './worker-text.ts'
import type { WorkerCallbacks } from './worker.ts'

/** A conversation as it is kept. */
interface KeptConversation {
  /** Its id, a UUID. */
  id: string
  /** The folder it was held in. */
  cwd: string
  /** When it was first kept, as an ISO time. */
  at: string
}

/** The only form of an id that is taken: it becomes part of a command line. */
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

/** Which conversation Claude Code had last, across restarts. */
export class LastConversation {
  private readonly path: string
  private readonly log: (message: string) => void
  private kept: KeptConversation | undefined
  /** The log says once that Claude Code names its conversations in another way. */
  private isToldOfForm = false

  /**
   * Read the file. A missing one means none; one that cannot be used is logged and counts as none.
   * @param path - the file.
   * @param log - writes one warning line.
   */
  constructor(path: string, log: (message: string) => void) {
    this.path = path
    this.log = log
    this.kept = this.load()
  }

  /** The conversation to go on with; undefined for none. */
  get current(): Readonly<KeptConversation> | undefined {
    return this.kept
  }

  /**
   * Keep a conversation in place of the one before. One that cannot be written is still kept until the server ends.
   * @param id - its id.
   * @param cwd - the folder it is held in.
   */
  keep(id: string, cwd: string): void {
    if (this.kept?.id === id && this.kept.cwd === cwd) return
    if (!UUID.test(id)) {
      if (!this.isToldOfForm) this.log('Claude Code names its conversations in another way than before, so none is kept for the next start')
      this.isToldOfForm = true
      return
    }
    this.kept = { id, cwd, at: new Date().toISOString() }
    const temp = `${this.path}.tmp`
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(temp, `${JSON.stringify(this.kept, null, 2)}\n`, 'utf8')
      renameSync(temp, this.path)
    } catch (error: unknown) {
      this.log(`which conversation Claude Code has could not be written down, so the next start of the server does not go on with it: ${String(error)}`)
    }
  }

  /** Go on with none. */
  forget(): void {
    this.kept = undefined
    try {
      rmSync(this.path, { force: true })
    } catch (error: unknown) {
      this.log(`the last conversation could not be forgotten, so the next start of the server may go on with it: ${String(error)}`)
    }
  }

  private load(): KeptConversation | undefined {
    let stored: Record<string, unknown>
    try {
      stored = record(JSON.parse(readFileSync(this.path, 'utf8')))
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`the last conversation in ${this.path} cannot be read, so voice starts with a new one: ${String(error)}`)
      return undefined
    }
    const [id, cwd] = [text(stored['id']), text(stored['cwd'])]
    if (id !== undefined && UUID.test(id) && cwd !== undefined) return { id, cwd, at: text(stored['at']) ?? '' }
    this.log(`the last conversation in ${this.path} is not named in a way that can be used, so voice starts with a new one`)
    return undefined
  }
}

/** What {@link EarlierConversation} needs from `voice-agent.ts`. */
export interface EarlierConversationOptions extends Pick<WorkerCallbacks, 'onLog' | 'onNews'> {
  kept: LastConversation
  /** The folder the workers work in. */
  cwd: string
  /** Find out whether a conversation can be gone on with, within a bounded time. It never rejects. */
  lookUp: (id: string, signal: AbortSignal) => Promise<ConversationState>
}

const GOES_ON = 'Claude Code goes on with the conversation it had before'
const IN_A_COPY = 'The conversation Claude Code had before is open somewhere else, so it goes on in a copy of it. What is done in one of the two does not appear in the other.'
const IN_A_COPY_TO_BE_SAFE = 'It could not be told whether the conversation Claude Code had before is open somewhere else, so it goes on in a copy of it.'
const STARTS_NEW = 'so Claude Code starts with a new one and does not know what was done before.'
const IS_GONE = `The conversation from before is no longer there, ${STARTS_NEW}`
const IN_ANOTHER_FOLDER = `The conversation from before belongs to another folder, ${STARTS_NEW}`
const NOT_OPENED = `The conversation from before could not be opened again, ${STARTS_NEW}`

/** What one voice session does about the conversation from before it. */
export class EarlierConversation {
  private readonly options: EarlierConversationOptions
  private readonly id: string | undefined
  /** Claude Code still has to go on with it. */
  private isOpen: boolean
  private isKnown: boolean
  /** What to say once Claude Code has come up on what {@link find} gave. */
  private announcement: { text: string; isNews: boolean } | undefined
  private announced: string | undefined
  /** The conversation of the latest turn. */
  private turned: string | undefined
  private lookup: AbortController | undefined

  /** @param options - what is kept, and how to look a conversation up. */
  constructor(options: EarlierConversationOptions) {
    this.options = options
    const { current } = options.kept
    this.id = current?.id
    this.isOpen = current !== undefined
    this.isKnown = current?.cwd === options.cwd
  }

  /** Whether a Claude Code that has no conversation of its own yet has to be started on what {@link find} gives. */
  get isDue(): boolean {
    return this.isOpen
  }

  /** Whether Claude Code knows a conversation that this voice session was no part of, as far as can be told by now. */
  get isRemembered(): boolean {
    return this.isKnown
  }

  /**
   * Decide what to start Claude Code on. To be asked anew immediately before every start as long as {@link isDue}.
   * @returns the conversation or a copy of it; undefined for a new one, of which the user has been told.
   */
  async find(): Promise<SessionStart | undefined> {
    const { id } = this
    if (id === undefined || !this.isOpen) return undefined
    if (!this.isKnown) {
      this.startNew(IN_ANOTHER_FOLDER)
      return undefined
    }
    const lookup = new AbortController()
    this.lookup = lookup
    const state = await this.options.lookUp(id, lookup.signal)
    if (lookup.signal.aborted) return undefined
    switch (state) {
      case 'missing':
        this.startNew(IS_GONE)
        return undefined
      case 'free':
        this.announcement = { text: GOES_ON, isNews: false }
        return { resume: id }
      case 'held':
      case 'unknown':
        this.announcement = { text: state === 'held' ? IN_A_COPY : IN_A_COPY_TO_BE_SAFE, isNews: true }
        return { copy: id, create: randomUUID() }
      default:
        return state satisfies never
    }
  }

  /** Claude Code has come up on what {@link find} gave. */
  onStarted(): void {
    const { announcement } = this
    this.announcement = undefined
    if (announcement === undefined || announcement.text === this.announced) return
    this.announced = announcement.text
    this.options.onLog('done', announcement.text)
    if (announcement.isNews) this.options.onNews({ kind: 'notice', text: announcement.text })
  }

  /** Claude Code ended instead of coming up on what {@link find} gave: it is a new conversation from now on. */
  onRefused(): void {
    this.startNew(NOT_OPENED)
  }

  /**
   * A turn has begun, so there is a conversation that can be gone on with, and the worker knows it by its id.
   * @param id - the conversation of that turn.
   */
  onTurn(id: string): void {
    // Another one than that of the turn before is one the user has begun.
    if (this.turned !== undefined && this.turned !== id) this.isKnown = false
    this.turned = id
    this.isOpen = false
    this.options.kept.keep(id, this.options.cwd)
  }

  /** The user has cleared the conversation. What was kept stays until the first turn of the next one. */
  onCleared(): void {
    this.isOpen = false
    this.isKnown = false
  }

  /** Give up a lookup that runs, because its worker is ending. */
  cancel(): void {
    this.lookup?.abort()
  }

  private startNew(why: string): void {
    this.isOpen = false
    this.isKnown = false
    this.announcement = undefined
    this.options.onLog('error', why)
    this.options.onNews({ kind: 'notice', text: why })
  }
}
