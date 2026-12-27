/**
 * What the server says of the setup, and what it can be told: `/setup/…`. The folder for Claude Code, who listens and how much
 * Claude Code may do are not here, but in `app-settings.ts`.
 *
 * Every sentence in it (`says`, `why`, `error`) is the server's, whole and meant for the user.
 */

import { appFetch } from './app-requests.ts'

/** Something this PC was looked at for. */
export interface Check {
  readonly id: 'windows' | 'memory' | 'drive' | 'card' | 'wsl'
  readonly title: string
  readonly state: 'ok' | 'warn' | 'no' | 'unknown'
  readonly says: string
}

export type PartId = 'talk' | 'listening' | 'listening-large' | 'face'

/** One part of the app that is fetched by itself. */
export interface Part {
  readonly id: PartId
  readonly title: string
  /** What it adds. */
  readonly does: string
  /** What a PC has to have for it, and what its installation is like. */
  readonly needs?: string
  readonly state: 'there' | 'missing' | 'waiting' | 'fetching' | 'unpacking' | 'installing' | 'failed' | 'impossible' | 'later' | 'needs-admin' | 'needs-restart'
  /** Why this PC cannot have it, or not yet, or what has to be done first. */
  readonly why?: string
  /** For `needs-admin`: Windows is at it already, in a window of its own. */
  readonly isPreparing?: true
  /** What went wrong. */
  readonly error?: string
  /** All that has to be fetched for it, and how much of that is here already. */
  readonly bytes: number
  readonly got: number
  /** What it takes on the drive in the end. */
  readonly diskBytes: number
  readonly isNeeded: boolean
  /** All that is done for it, while that is under way: `share` in hundredths of the whole, `done` from 0 to 1. */
  readonly steps?: readonly { readonly id: string; readonly title: string; readonly share: number; readonly done: number }[]
  readonly licences: readonly { readonly name: string; readonly licence: string; readonly url: string }[]
}

/** The HD that comes ready-made with an avatar. It is unpacked by itself once the avatar is there. */
export interface AvatarHd {
  /** `missing` is one that is not under way, and was not tried since the app was started. */
  readonly state: 'there' | 'missing' | 'waiting' | 'fetching' | 'installing' | 'failed'
  /** What it waits for, when that is not its turn. */
  readonly why?: string
  /** What went wrong. */
  readonly error?: string
  /** How much of it is unpacked, in hundredths. */
  readonly percent?: number
}

/** An avatar that comes with the app. */
export interface Avatar {
  readonly id: string
  readonly name: string
  /** Who it is, in one line. */
  readonly line: string
  /** `installing`: its films are being unpacked. `waiting` is also one that comes once the face is installed. */
  readonly state: 'there' | 'missing' | 'waiting' | 'fetching' | 'installing' | 'failed' | 'later'
  /** For `there`: its HD. Missing when none comes with it, and when the user has replaced its clips. */
  readonly hd?: AvatarHd
  /** Why it cannot be had yet. */
  readonly why?: string
  /** What went wrong. */
  readonly error?: string
  /** All that has to be fetched for it, with its HD, and how much of that is here already. */
  readonly bytes: number
  readonly got: number
  /** Its films came along with the app, so nothing has to be fetched. */
  readonly isHere?: true
  /** The user has asked for it at an earlier time, and it has not come yet. */
  readonly isChosen?: true
  /** What it takes on the drive in the end, with its HD. */
  readonly diskBytes: number
  /** How much of it is unpacked, in hundredths. */
  readonly percent?: number
}

/** The avatars that come with the app. */
export interface AvatarsState {
  /** Why none can be added now, as sentences; '' when they can. The face can be what is lacking, and can be installed together with them. */
  readonly why: string
  /** The one that comes with the face by itself; missing once the user has had it. */
  readonly withFace?: string
  readonly list: readonly Avatar[]
}

/** How Claude Code stands. */
export interface ClaudeState {
  /** `looking`: it is not on Windows, and whether it is in WSL is not known yet. `unset`: it is to run in WSL, and the settings do not say in which Linux. */
  readonly program: 'there' | 'looking' | 'missing' | 'unset'
  readonly version?: string
  readonly signedIn: 'yes' | 'no' | 'unknown'
  readonly terminal: 'works' | 'untried' | 'trying' | 'needs-trust' | 'failed'
  /** A key of the user's own that is set in the environment: the names of its variables, and whether Claude Code gets it. Missing without one. */
  readonly key?: { readonly names: readonly string[]; readonly isUsed: boolean }
  readonly says: string
  /** The search in WSL: `due`, not since the app has started; `running`; `over`. Missing when the settings name the place. */
  readonly search?: 'due' | 'running' | 'over'
  /** The one that the app uses, such as "on Windows" or "in WSL (Ubuntu)". */
  readonly used?: string
  /** Another one, which can be used instead. */
  readonly other?: { readonly on: 'windows' | 'wsl'; readonly where: string }
}

/** How much the app is to do: `balanced` leaves room for other things and draws fewer pictures of the lips, `full` takes all it can. */
export type ProfileId = 'balanced' | 'full'

/** Which of the two fits this PC, and why. */
export interface Profile {
  readonly best: ProfileId
  readonly says: string
}

/** All of the setup. */
export interface SetupState {
  readonly isDone: boolean
  readonly app: { readonly version: string; readonly folder: string; readonly dataFolder: string }
  readonly checks: readonly Check[]
  /** Missing where this PC cannot have the face, which it is all about. */
  readonly profile?: Profile
  /** Why this PC cannot have the face, so that only the voice chat is left; missing where it can. */
  readonly whyNoAvatars?: string
  readonly parts: readonly Part[]
  readonly avatars: AvatarsState
  readonly claude: ClaudeState
  /** What is free on the drive that the parts go to. */
  readonly freeBytes: number
}

/** Nobody answers: the app has ended, or the PC has its hands so full that it does not get to it. */
export class AppGone extends Error {
  /** @param isSlow - whether the answer only did not come in time. */
  constructor(isSlow = false) {
    super(isSlow
      ? 'Midnight Avatars has not answered for a while. The PC may be very busy: as long as its window is open, wait, and this page goes on by itself.'
      : 'Midnight Avatars is not running any more. Start it again, and this page goes on where it was.')
  }
}

/** How long an answer may take. A look is only a look; a press may start a program first. */
const LOOK_MS = 15_000
const PRESS_MS = 60_000
/** Removing the face ends what runs in its Linux first, and Windows takes its time with a disk of that size. */
const REMOVE_MS = 300_000

/**
 * Send one request.
 * @throws {AppGone} when nobody answers, and an Error with a sentence for the user when the answer is a refusal.
 */
async function ask(path: string, init: RequestInit): Promise<SetupState> {
  let response: Response
  try {
    response = await appFetch(`/setup/${path}`, init)
  } catch (error) {
    throw new AppGone(error instanceof DOMException && error.name === 'TimeoutError')
  }
  const body = await response.json().catch(() => ({})) as Partial<SetupState> & { error?: string }
  if (!response.ok) throw new Error(body.error ?? `The app answered ${response.status}.`)
  if (body.parts === undefined || body.avatars === undefined || body.claude === undefined) throw new Error('The app gave an answer that this page does not understand.')
  return body as SetupState
}

const press = (path: string, body: object = {}, ms = PRESS_MS): Promise<SetupState> => ask(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
})

/** Where the picture is that an avatar is chosen by. */
export const avatarPicture = (id: string): string => `/setup/picture?avatar=${encodeURIComponent(id)}`

/** Each of them answers with how everything stands afterwards. */
export const setupHost = {
  look: () => ask('state', { signal: AbortSignal.timeout(LOOK_MS) }),
  /** Fetch parts and avatars, or go on with what was begun. An avatar that is there gets its HD, when it lacks that. */
  install: (parts: readonly PartId[], avatars: readonly string[] = []) => press('install', { parts, avatars }),
  /** Stop fetching. What has come stays. */
  stop: () => press('stop'),
  remove: (part: PartId) => press('remove', { part }, REMOVE_MS),
  /** Have Windows set up WSL for the face, for which it asks for an administrator. */
  prepareWindows: () => press('prepare-windows'),
  /** Open Claude Code in a window of its own. */
  openClaude: () => press('claude/window'),
  /** Open a window with Anthropic's own installer. */
  installClaude: () => press('claude/install'),
  /** Have Claude Code looked for in WSL as well. The answer comes at once, and `search` says when that is over. */
  lookForClaude: () => press('claude/look'),
  /** Use the Claude Code on Windows, or the one in WSL. */
  useClaude: (on: 'windows' | 'wsl') => press('claude/use', { on }),
  /** Try whether Claude Code's terminal opens. */
  tryClaude: () => press('claude/try'),
  finish: () => press('done', { isDone: true }),
}
