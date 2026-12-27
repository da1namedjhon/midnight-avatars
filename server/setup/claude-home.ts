/**
 * Where the Claude Code is that the app uses, on Windows or in WSL, so that nobody has to know that or write it into a file.
 *
 * ## Which one
 *
 * 1. What the user's settings name counts, and then nothing is looked for or remembered here ({@link ClaudeHome.isAutomatic}).
 * 2. One in WSL that was used before is used again. The user's talks and their sign-in are there, so it stays also when there comes to be one on
 *    Windows.
 * 3. Otherwise the one on Windows, which is seen without starting anything.
 * 4. Otherwise the first that is found in the user's own Linuxes, the usual one of WSL first. That one is remembered.
 *
 * When there is one on Windows and one in WSL, the user can change between them ({@link ClaudeHome.use}). To choose the one on Windows is to
 * forget the one in WSL, because of 3.
 *
 * ## When it is looked for in WSL
 *
 * That starts a Linux, which can take 15 seconds, so nobody waits for it. It is done when the app has started and either uses one in WSL, which may
 * be gone, or finds none on Windows; when the user sees the setup for the first time since then; and when they press for it. When a Linux gives no
 * answer, that does not mean that the one in it is gone.
 *
 * ## How the change reaches everything
 *
 * All that starts Claude Code or judges a folder for it reads `claudeOn`, `distro` and `claudeBin` from one object, the settings of the talk, each time
 * anew. This is the only place that changes them, all three at once, and never during a talk or a trial of the terminal: a talk keeps the one it has
 * begun with ({@link ClaudeHome.settle}).
 *
 * @module setup/claude-home
 */

import { isOwnLinux } from '../host/places.ts'
import { isLinuxProgram } from '../talk/find-claude-wsl.ts'
import type { InLinux } from '../talk/find-claude-wsl.ts'
import type { Config as TalkConfig } from '../talk/voice-agent.ts'
import type { Wsl } from './linux.ts'
import { changeNote, readNote } from './note.ts'
import { linuxesForClaude } from './pc.ts'
import { Refusal } from './refusal.ts'
import type { ClaudePlaces } from './state.ts'

/** One in WSL. */
export interface InWsl {
  /** The name of the Linux. */
  distro: string
  /** The whole path of the program in it. */
  bin: string
}

/** What this needs of the PC and of the app. */
export interface HomeLinks {
  /** The settings of the talk, which are changed. */
  config: Pick<TalkConfig, 'claudeOn' | 'distro' | 'claudeBin'>
  /** Whether the user's settings name where it is. */
  isNamed: boolean
  /** The file in which the one in WSL is remembered; see `note.ts`. */
  path: string
  /** Whether there is one on Windows. Nothing is started for that. */
  isOnWindows(): boolean
  /** Whether VS Code on Windows has the extension that carries one inside itself. */
  isInEditor(): boolean
  /** Look what there is of WSL, without starting a Linux. */
  look(): Promise<Wsl | undefined>
  /** Look in one Linux, first where it was the last time. */
  find(distro: string, known: string | undefined, signal: AbortSignal): Promise<InLinux>
  /** Why the place cannot be changed now, as a sentence; undefined when it can. */
  busy(): string | undefined
  /** Told when the settings of the talk have changed. */
  onChange(): void
  info(message: string): void
}

/** How long the whole search may take, however many Linuxes there are. */
const SEARCH_MS = 90_000
/** The name in the file. */
const KEY = 'claudeInWsl'
const ONLY_EDITOR = 'Claude Code in VS Code is not enough by itself: the program Claude Code is needed as well. Press Install Claude Code on the setup page.'
const NO_ANSWER = 'Whether it is in WSL could not be found out, because WSL gave no answer. Look again in a moment.'
/** While nobody can know yet whether there is one. */
const SEARCHING = 'Claude Code is not on Windows. Looking for Claude Code in WSL. That is over in a few seconds.'

const inWords = (one: InWsl | undefined): string => one === undefined ? 'on Windows' : `in WSL (${one.distro})`
const isSame = (a: InWsl | undefined, b: InWsl | undefined): boolean => a?.distro === b?.distro && a?.bin === b?.bin

/** The one that is remembered; undefined when there is none, or it says something that cannot be. */
function remembered(path: string): InWsl | undefined {
  const { distro, bin } = (readNote(path)[KEY] ?? {}) as Record<string, unknown>
  if (typeof distro !== 'string' || typeof bin !== 'string' || !isLinuxProgram(bin)) return undefined
  return /^[^\p{Cc}"]{1,200}$/u.test(distro) && !isOwnLinux(distro) ? { distro, bin } : undefined
}

/** Where Claude Code is. */
export class ClaudeHome {
  private readonly links: HomeLinks
  /** The one in WSL that is used, or is to be as soon as nothing is in the way; undefined for the one on Windows. */
  private chosen: InWsl | undefined
  /** What the last search has found; undefined before the first one. */
  private found: { inWsl: InWsl | undefined; isInEditor: boolean; isUnsure: boolean } | undefined
  private searching: Promise<void> | undefined
  /** Breaks off the search when the app ends. */
  private readonly ending = new AbortController()

  /** The one that is remembered is used from now on, without looking whether it is still there. */
  constructor(links: HomeLinks) {
    this.links = links
    if (links.isNamed) return
    this.chosen = remembered(links.path)
    this.apply()
  }

  /** Whether the app finds it by itself, because the settings do not name it. */
  get isAutomatic(): boolean {
    return !this.links.isNamed
  }

  /** Nobody can say yet that there is none. */
  get isOpen(): boolean {
    return this.isAutomatic && (this.found === undefined || this.searching !== undefined)
  }

  /** The Linux that has the one in use is being started, so that a question to it would take long. */
  get isWaking(): boolean {
    return this.searching !== undefined && this.current !== undefined
  }

  /** What there is to do when the app has started. It does not wait for the search. */
  begin(): void {
    if (this.isAutomatic && (this.chosen !== undefined || !this.links.isOnWindows())) void this.look()
  }

  /**
   * Look for it in WSL, and use what was found by the rules above.
   * @returns when that is over; whoever comes while a search runs waits for that one. It never rejects.
   */
  look(): Promise<void> {
    if (!this.isAutomatic) return Promise.resolve()
    return this.searching ??= this.search().catch((error: unknown) => {
      this.links.info(`looking for Claude Code in WSL broke off: ${String(error)}`)
      this.found ??= { inWsl: this.chosen, isInEditor: false, isUnsure: true }
    }).finally(() => { this.searching = undefined })
  }

  /** Bring the settings of the talk up to what is known, unless a talk or a trial runs. Whoever is about to use them asks for that first. */
  settle(): void {
    if (!this.isAutomatic || isSame(this.chosen, this.current) || this.links.busy() !== undefined) return
    this.apply()
    this.links.onChange()
  }

  /**
   * Use the other one from now on. That is remembered.
   * @param on - which.
   * @throws {Refusal} when it is not there, or that cannot be changed now.
   */
  use(on: 'windows' | 'wsl'): void {
    const { links, found, searching } = this
    if (!this.isAutomatic) throw new Refusal(409, 'Where Claude Code runs is named in settings.json, under "parts", "voice-agent". Change it there, and start Midnight Avatars again.')
    if (searching !== undefined) throw new Refusal(409, 'Claude Code is being looked for in WSL. Choose once that is over.')
    const inWsl = on === 'wsl' ? found?.inWsl : undefined
    if (on === 'wsl' ? inWsl === undefined : !links.isOnWindows()) throw new Refusal(409, `There is no Claude Code ${on === 'wsl' ? 'in WSL' : 'on Windows'} any more. Look again.`)
    const why = links.busy()
    if (why !== undefined) throw new Refusal(409, why)
    try {
      changeNote(links.path, { [KEY]: inWsl })
    } catch {
      throw new Refusal(409, `This could not be kept, because ${links.path} cannot be written.`)
    }
    this.chosen = inWsl
    this.settle()
  }

  /** What the page is told besides whether it is there; nothing when the settings name it. */
  places(isThere: boolean): ClaudePlaces {
    if (!this.isAutomatic) return {}
    const search = this.searching !== undefined ? 'running' : this.found === undefined ? 'due' : 'over'
    if (!isThere) return { search }
    const { current, found, links } = this
    const other = current === undefined ? found?.inWsl && { on: 'wsl', where: inWords(found.inWsl) } as const
      : links.isOnWindows() ? { on: 'windows', where: inWords(undefined) } as const : undefined
    return { search, used: inWords(current), ...other === undefined ? {} : { other } }
  }

  /**
   * Say why there is none.
   * @param reason - why it was not found on Windows, as sentences.
   * @returns the sentences for the user.
   */
  whyNone(reason: string): string {
    if (!this.isAutomatic) return reason
    if (this.isOpen) return SEARCHING
    const { found, links } = this
    return [reason, found?.isUnsure === true ? NO_ANSWER : '', found?.isInEditor === true || links.isInEditor() ? ONLY_EDITOR : ''].filter(text => text !== '').join(' ')
  }

  /** Break off the search. */
  close(): void {
    this.ending.abort()
  }

  /** The one in WSL that the settings of the talk have now; undefined for the one on Windows. */
  private get current(): InWsl | undefined {
    const { claudeOn, distro, claudeBin: bin } = this.links.config
    return claudeOn === 'wsl' ? { distro, bin } : undefined
  }

  /** Put the one that is chosen into the settings of the talk. */
  private apply(): void {
    const { config } = this.links
    const { distro = '', bin = '' } = this.chosen ?? {}
    Object.assign(config, { claudeOn: this.chosen === undefined ? 'windows' : 'wsl', distro, claudeBin: bin } satisfies HomeLinks['config'])
  }

  private async search(): Promise<void> {
    const { links, ending } = this
    const wsl = await links.look()
    const signal = AbortSignal.any([ending.signal, AbortSignal.timeout(SEARCH_MS)])
    const before = this.chosen
    const linuxes = wsl === undefined ? [] : linuxesForClaude(wsl)
    // The one in use first: then nothing else has to be started.
    const order = [...linuxes.filter(name => name === before?.distro), ...linuxes.filter(name => name !== before?.distro)]
    const found = { inWsl: undefined as InWsl | undefined, isInEditor: false, isUnsure: wsl === undefined }
    // What cannot be looked at now is not gone.
    if (wsl === undefined) found.inWsl = before
    for (const distro of order) {
      const answer = await links.find(distro, distro === before?.distro ? before.bin : undefined, signal)
      if (answer.is === 'there') found.inWsl = { distro, bin: answer.bin }
      else if (answer.is === 'missing') found.isInEditor ||= answer.isInEditor
      else {
        found.isUnsure = true
        if (distro === before?.distro) found.inWsl = before
      }
      if (found.inWsl !== undefined) break
    }
    if (ending.signal.aborted) return
    this.found = found
    // The one that was used is still there, or none is on Windows.
    const isKept = before !== undefined && found.inWsl?.distro === before.distro
    this.remember(isKept || !links.isOnWindows() ? found.inWsl : undefined)
    this.settle()
  }

  /** Choose the one that the search speaks for, and keep that for the next start. */
  private remember(next: InWsl | undefined): void {
    const { links, chosen } = this
    if (isSame(chosen, next)) return
    this.chosen = next
    links.info(`Claude Code is used ${inWords(next)}`)
    try {
      changeNote(links.path, { [KEY]: next })
    } catch (error) {
      // It is looked for once more the next time.
      links.info(`where Claude Code is could not be kept: ${String(error)}`)
    }
  }
}
