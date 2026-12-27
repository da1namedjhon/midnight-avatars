/**
 * What the live voice and its avatars have to know of each other.
 *
 * `voice-face.ts` keeps the avatars. It provides the persona of the one that is chosen, what that
 * one remembers and which sounds it has recordings of.
 * `voice-agent.ts` asks for all of it, and provides whether the user is talking right now, so
 * that nothing large is made for an avatar in the middle of that. Each of them works without the other: then
 * nobody has a persona or remembers anything, and nobody is talking.
 *
 * On "Double" two avatars talk with the user, and on "Triple" three ({@link Avatars.pair}). Then `voice-face.ts` also says when anything about
 * them is different ({@link avatarsChanged}), so that a model that has to begin anew does so before somebody speaks.
 *
 * It stands between the two parts, as `../host/hosted-terminals.ts` does between others, and imports neither.
 *
 * @module avatar/voice-avatar
 */

/** The human sounds an avatar can have recordings of. */
export const SOUND_KINDS = ['chuckle', 'laugh', 'sigh', 'phew', 'breath', 'hmm', 'mmhm', 'uhhuh', 'ahh', 'ohh', 'oh', 'aww'] as const
/** One of them. */
export type SoundKind = typeof SOUND_KINDS[number]

/** What the file of a recording is called: its kind and a number. */
const RECORDING = new RegExp(`^(${SOUND_KINDS.join('|')})-\\d{1,3}\\.wav$`)

/**
 * What a file is a recording of.
 * @param file - the name of the file, as it came from anywhere.
 * @returns the kind, or undefined for every name that no recording can have.
 */
export function soundKindOf(file: string): SoundKind | undefined {
  const kind = RECORDING.exec(file)?.[1]
  return SOUND_KINDS.find(one => one === kind)
}

/** Something that an avatar remembers. */
export interface Passage {
  /**
   * Where it is from: `story`, who the avatar is, with lines made up to show how it talks; `diary`, its
   * own lines about earlier talks; `user`, the notes about the user that every avatar knows.
   */
  readonly from: 'story' | 'diary' | 'user'
  /** The heading it stands under, or the day of the line, as `2024-12-24`; '' for none. */
  readonly about: string
  /** One line, as it was written. Whoever hands it to a model makes it inert first. */
  readonly text: string
}

/** What an avatar can begin a talk with. */
export interface Opening {
  /** How it greets; '' when its story does not say. */
  readonly greeting: string
  /** The last lines of its diary with their days, the newest last. */
  readonly diary: readonly string[]
}

/**
 * What became of a line for the diary. `known`: it is there already; `secret`: it looks like a password, a key or
 * an account number and is not written; `failed`: it could not be, and the avatars have logged why.
 */
export type Noted = 'written' | 'known' | 'secret' | 'failed'

/** What one avatar remembers, and the sounds it has. It stays that of this avatar, whichever is chosen later. */
export interface AvatarMemory {
  /** Tells one avatar from another, whatever they are called. */
  readonly id: string
  /**
   * Look something up in its story, its diary and the notes about the user, as they are right now.
   * @param words - what to look for, from the model.
   * @returns the passages about it, the best first; none when there are none.
   */
  recall(words: string): Passage[]
  /**
   * All that is in its story, its diary and the notes about the user, as they are right now, but for how it greets and
   * the lines that were moved out of the diary.
   * @returns short passages; a newer line of the diary after an older one.
   */
  passages(): Passage[]
  /** What it can begin a talk with, as it is right now. */
  opening(): Opening
  /**
   * Write a line into its diary, under the day it is.
   * @param line - the line, from the model.
   * @returns what became of it; it never rejects.
   */
  remember(line: string): Promise<Noted>
  /**
   * The recordings it has of human sounds, as they are right now.
   * @returns the names of the files, for each of which {@link soundKindOf} knows the kind; none when it has none.
   */
  sounds(): readonly string[]
}

/** One of several avatars that talk with the user together. */
export interface Speaker {
  /** What it is called; never ''. */
  readonly name: string
  /** Who it is, in the words that its own model gets, as {@link Avatars.persona} has them. */
  readonly persona: string
  /** The same for the models of the others, without the name: a few lines, or '' for nobody in particular. */
  readonly about: string
  /** The voice it speaks with in this talk; '' for the default one. It need not be the one that is saved with it. */
  readonly voice: string
  /** What it remembers, which is for its own model alone. */
  readonly memory: AvatarMemory
}

/** The first, which is the avatar that is chosen, the second, and on "Triple" the third. No two of them are the same. */
export type Pair = readonly [Speaker, Speaker, Speaker?]

/** What the avatars offer the live voice. */
export interface Avatars {
  /**
   * The persona of the avatar that is chosen, whether it is shown or not, as it is kept right now.
   * @returns its text, or '' when it has none or no avatar is chosen.
   */
  persona(): string
  /**
   * What that avatar remembers. It is cheap to ask: nothing is read before something is looked up.
   * @returns undefined when no avatar is chosen.
   */
  memory(): AvatarMemory | undefined
  /**
   * The two or three that are to talk with the user. Without this there is always one.
   * @returns undefined while there is to be one, or only one is there.
   */
  pair?(): Pair | undefined
}

let avatars: Avatars | undefined
let talking: (() => boolean) | undefined
let watcher: (() => void) | undefined

/**
 * Offer the avatars. The latest ones offered are used.
 * @param offered - the avatars.
 * @returns withdraws the offer.
 */
export function provideAvatars(offered: Avatars): () => void {
  avatars = offered
  return () => { if (avatars === offered) avatars = undefined }
}

/**
 * Offer to say whether a conversation is going on. The latest one offered is asked.
 * @param isOn - whether one is.
 * @returns withdraws the offer.
 */
export function provideTalking(isOn: () => boolean): () => void {
  talking = isOn
  return () => { if (talking === isOn) talking = undefined }
}

/**
 * The persona the talking model is to go by now.
 * @returns the text, or '' for none.
 */
export function chosenPersona(): string {
  return avatars?.persona() ?? ''
}

/**
 * What the avatar remembers that the talking model is now.
 * @returns its memory, or undefined when there is no avatar.
 */
export function chosenMemory(): AvatarMemory | undefined {
  return avatars?.memory()
}

/**
 * The two or three avatars that the user talks with.
 * @returns undefined when there is one or none.
 */
export function chosenPair(): Pair | undefined {
  return avatars?.pair?.()
}

/**
 * Be told when the choice of the avatars, or what they are, may be different. The latest one who asks is told.
 * @param changed - called then; it asks for what it needs.
 * @returns ends that.
 */
export function watchAvatars(changed: () => void): () => void {
  watcher = changed
  return () => { if (watcher === changed) watcher = undefined }
}

/** Say that the choice of the avatars, or what they are, may be different. */
export function avatarsChanged(): void {
  watcher?.()
}

/**
 * Whether the user is in a conversation with the live voice.
 * @returns false also while there is no live voice.
 */
export function isTalking(): boolean {
  return talking?.() ?? false
}
