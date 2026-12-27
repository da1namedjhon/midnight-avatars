/**
 * What the setup page is told, and what the setup on the command line prints as JSON.
 *
 * Every `says`, `does`, `why` and `error` is made of whole sentences for a person.
 * @module setup/state
 */

import type { AvatarHd } from '../avatar/samples.ts'

export type CheckId = 'windows' | 'memory' | 'drive' | 'card' | 'wsl'

/** What this PC has, in one respect. */
export interface Check {
  id: CheckId
  title: string
  /** `warn` is something that only some part needs; `no` keeps the app from working at all. */
  state: 'ok' | 'warn' | 'no' | 'unknown'
  says: string
}

export const PART_IDS = ['talk', 'listening', 'listening-large', 'face'] as const
export type PartId = typeof PART_IDS[number]

/** One thing after the other that is done to install a part. */
export interface PartStep {
  id: string
  title: string
  /** How much of the whole it takes, in hundredths. */
  share: number
  /** How much of it is done, from 0 to 1. */
  done: number
}

/** Something that can be installed. */
export interface Part {
  id: PartId
  title: string
  /** One sentence: what it adds. */
  does: string
  /** What a PC has to have for it and what its installation is like, as sentences, where that is more than its size. */
  needs?: string
  /** `needs-admin` waits for Windows to be prepared, and `needs-restart` for it to be started again. */
  state: 'there' | 'missing' | 'waiting' | 'fetching' | 'unpacking' | 'installing' | 'failed' | 'impossible' | 'later' | 'needs-admin' | 'needs-restart'
  /** For `impossible`, `later`, `needs-admin` and `needs-restart`. */
  why?: string
  /** For `needs-admin`: Windows is at it already, in a window of its own. */
  isPreparing?: true
  /** For `failed`. */
  error?: string
  /** To fetch, all of it. */
  bytes: number
  /** Of it here already, also from an earlier time. */
  got: number
  /** On the drive afterwards. */
  diskBytes: number
  /** The talk cannot do without it. */
  isNeeded: boolean
  /** All that is done for it, while that is under way and there is more than fetching and unpacking. */
  steps?: PartStep[]
  licences: { name: string; licence: string; url: string }[]
}

/** An avatar that comes with the app and can be chosen. */
export interface Avatar {
  id: string
  name: string
  /** One line for choosing. */
  line: string
  /** `waiting` is also one that comes once the face is installed, and `installing` one whose films are being unpacked. */
  state: 'there' | 'missing' | 'waiting' | 'fetching' | 'installing' | 'failed' | 'later'
  /** For `there`: its HD. Missing when none comes with it, and when the user has replaced its clips. */
  hd?: AvatarHd
  /** For `later`. */
  why?: string
  /** For `failed`. */
  error?: string
  /** To fetch, all of it, with its HD. */
  bytes: number
  /** Of it here already, also from an earlier time. */
  got: number
  /** For `missing` and `failed`: its films came along with the app, so nothing has to be fetched. */
  isHere?: true
  /** For `missing` and `failed`: the user has asked for it, and it has not come yet. */
  isChosen?: true
  /** On the drive afterwards, with its HD. */
  diskBytes: number
  /** How much is unpacked, in hundredths, for `installing`. */
  percent?: number
}

/** All of them. */
export interface AvatarsState {
  /** Why none can be added now, as sentences; '' when they can. What is lacking may be the face, which can be installed together with them. */
  why: string
  /** The one that comes with the face by itself; missing once the user has had it, and when there is none. */
  withFace?: string
  /** In the order in which they are shown. */
  list: Avatar[]
}

/** Where Claude Code is, as `claude-home.ts` finds it. All of it is left out when the settings name the place. */
export interface ClaudePlaces {
  /** The search in WSL: `due`, not since the app has started; `running`; `over`. */
  search?: 'due' | 'running' | 'over'
  /** The one that the app uses, such as "on Windows" or "in WSL (Ubuntu)"; only when there is one. */
  used?: string
  /** Another one, which can be used instead. */
  other?: { on: 'windows' | 'wsl'; where: string }
}

/** A key of the user's own that is set in the environment, for Claude Code to be signed in with in place of their plan. */
export interface OwnKey {
  /** The names of the variables. That is all that is ever told of them. */
  names: string[]
  /** Whether the user has chosen that Claude Code gets them. */
  isUsed: boolean
}

/** How the user's own Claude Code stands. */
export interface ClaudeState extends ClaudePlaces {
  /** `looking`: it is not on Windows, and whether it is in WSL is not known yet. `unset`: it is to run in WSL, and the settings do not say in which Linux. */
  program: 'there' | 'looking' | 'missing' | 'unset'
  version?: string
  signedIn: 'yes' | 'no' | 'unknown'
  /** Whether it works in the terminal that the app shows. */
  terminal: 'works' | 'untried' | 'trying' | 'needs-trust' | 'failed'
  /** Missing when there is none and none is to be used. */
  key?: OwnKey
  /** What stands in the way now, or that nothing does. */
  says: string
}

/** How much the app is to do on this PC: `balanced` leaves room for other things and draws fewer pictures of the lips, `full` takes all it can. */
export interface Profile {
  /** What fits this PC. Which one holds is up to the user, and kept by the page. */
  best: 'balanced' | 'full'
  /** Why. */
  says: string
}

/** All of it. */
export interface SetupState {
  /** The user has gone through the setup once. */
  isDone: boolean
  app: { version: string; folder: string; dataFolder: string }
  checks: Check[]
  /** Missing where this PC cannot have the face, because it is all about that. */
  profile?: Profile
  /** Why this PC cannot have the face, so that only the voice chat is left; missing where it can, or where that is not the setup's business. */
  whyNoAvatars?: string
  parts: Part[]
  avatars: AvatarsState
  claude: ClaudeState
  /** On the drive of the data folder. */
  freeBytes: number
}
