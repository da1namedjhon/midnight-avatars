/** What the setup page works out from what the server says: how each step stands, sizes in words, and what is news. */

import type { AppSettings } from '../app-settings.ts'
import type { Avatar, Part, SetupState } from '../setup-host.ts'

/** How a step stands. */
export type Standing = 'done' | 'todo' | 'impossible'

/** Without these there is no talk; the others only matter to some parts. */
const NEEDED_CHECKS: ReadonlySet<string> = new Set(['windows', 'memory', 'drive'])

const GB = 1_000_000_000
const MB = 1_000_000

/**
 * A size as people say it.
 * @param bytes - the size.
 * @returns such as "488 MB", "1.6 GB" or "212 GB".
 */
export function sizeText(bytes: number): string {
  if (bytes < 999.5 * MB) return `${bytes <= 0 ? 0 : Math.max(1, Math.round(bytes / MB))} MB`
  const size = bytes / GB
  return `${size >= 9.95 ? Math.round(size) : size.toFixed(1).replace('.0', '')} GB`
}

/** Whether Claude Code can be talked through and its terminal opens. */
export const isClaudeReady = ({ claude: { program, signedIn, terminal } }: SetupState): boolean =>
  program === 'there' && signedIn !== 'no' && terminal === 'works'

/** Whether Claude Code has a folder it can work in. */
const hasFolder = (settings: AppSettings | null): boolean => settings !== null && settings.workFolderProblem === undefined

/**
 * What still has to be there before a talk can start.
 * @param state - the setup.
 * @param settings - the settings of the app; null while they are not known.
 * @returns it, in words that fit into a list.
 */
export function missingFor({ parts, claude }: SetupState, settings: AppSettings | null): readonly string[] {
  return [
    ...parts.find(part => part.id === 'talk')?.state === 'there' ? [] : ['the part Talk, from step 2'],
    ...claude.program === 'there' ? [] : [claude.program === 'looking' ? 'Claude Code, which is still being looked for' : 'Claude Code, from step 3'],
    ...hasFolder(settings) ? [] : ['a folder to work in, from step 4'],
  ]
}

/**
 * How the first four steps stand; the last one follows from them.
 * @param state - the setup.
 * @param settings - the settings of the app; null while they are not known.
 * @returns each of them.
 */
export function standingsOf(state: SetupState, settings: AppSettings | null): Readonly<Record<'pc' | 'parts' | 'claude' | 'choices', Standing>> {
  const talk = state.parts.find(part => part.id === 'talk')?.state
  // A drive that is full does not matter to a talk that is on it already.
  const isUnfit = talk === 'impossible' || (talk !== 'there' && state.checks.some(check => check.state === 'no' && NEEDED_CHECKS.has(check.id)))
  return {
    pc: isUnfit ? 'impossible' : 'done',
    parts: talk === 'there' ? 'done' : talk === 'impossible' ? 'impossible' : 'todo',
    claude: isClaudeReady(state) ? 'done' : 'todo',
    choices: hasFolder(settings) ? 'done' : 'todo',
  }
}

/** The step that a part is at; undefined when it has none, or all are done. */
export const stepOf = ({ steps = [] }: Part): NonNullable<Part['steps']>[number] | undefined => steps.find(({ done }) => done < 1)

/** What tells one standing of a part from the next, without how far it is. */
const standingOf = (part: Part | undefined): string => part === undefined ? '' : [part.state, part.isPreparing, stepOf(part)?.id].join()

/** What is said of a part that has come to stand like this; nothing of one that only waits. */
function partNews(part: Part): string {
  const { title, state, why = '', error = '' } = part
  const step = stepOf(part)
  // One that has steps is long, and what it fetches or unpacks is one of them.
  if (step !== undefined && state !== 'waiting') return `${title}: ${step.title}.`
  switch (state) {
    case 'fetching': return `${title}: downloading.`
    case 'unpacking': return `${title}: unpacking.`
    case 'installing': return `${title}: installing.`
    case 'there': return `${title} is installed.`
    case 'failed': return `${title} could not be installed. ${error}`
    case 'missing': return `${title} is not installed.`
    case 'needs-admin':
    case 'needs-restart': return `${title}: ${why}`
    default: return ''
  }
}

/** The same for an avatar. Its HD is news of its own, once it is there itself. */
function avatarNews({ name, state, hd, error = '' }: Avatar, before: Avatar | undefined): string {
  if (state === 'there' && before?.state === 'there') {
    switch (hd?.state) {
      case 'installing': return `${name}: unpacking HD.`
      case 'there': return `${name} is in HD.`
      case 'failed': return `${name} is not in HD. ${hd.error ?? ''}`
      default: return ''
    }
  }
  switch (state) {
    case 'fetching': return `${name}: downloading.`
    case 'installing': return `${name}: unpacking.`
    case 'there': return `${name} is there.`
    case 'failed': return `${name} could not be added. ${error}`
    default: return ''
  }
}

/**
 * What a reader who does not see the page is told. How far a download is, is not news.
 * @param before - how everything stood.
 * @param after - how it stands.
 * @returns the sentences; '' for none.
 */
export function newsOf(before: SetupState, after: SetupState): string {
  const parts = after.parts.filter(part => standingOf(before.parts.find(one => one.id === part.id)) !== standingOf(part)).map(partNews)
  const avatars = after.avatars.list.map((avatar) => {
    const was = before.avatars.list.find(({ id }) => id === avatar.id)
    return was?.state === avatar.state && was.hd?.state === avatar.hd?.state ? '' : avatarNews(avatar, was)
  })
  const { program, used, signedIn, terminal, says } = after.claude
  const isElsewhere = used !== undefined && used !== before.claude.used
  const isOther = isElsewhere || program !== before.claude.program || signedIn !== before.claude.signedIn || terminal !== before.claude.terminal
  return [...parts, ...avatars, isOther ? `Claude Code${isElsewhere ? ` ${used}` : ''}: ${says}` : ''].filter(text => text !== '').join(' ')
}
