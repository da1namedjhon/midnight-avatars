/**
 * Helps the user with their own Claude Code: says how it stands, opens it in a window, and has its terminal tried.
 *
 * Signing in, and the question whether Claude Code may work in the folder of the app, are the user's to answer, in Claude Code's own window. Nothing
 * here answers for them, writes to Claude Code's settings or reads its login.
 *
 * A key of their own that is set in the environment is looked for by its name alone. Whether Claude Code gets it is one of the user's choices, `useOwnKey`
 * in `../app/settings.ts`.
 * @module setup/claude
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { scrubbedParentEnv } from '../host/platform.ts'
import { NoClaude } from '../talk/find-claude.ts'
import { NoLinux } from '../talk/place-wsl.ts'
import type { TerminalTrial } from '../talk/terminal-trial.ts'
import type { ClaudeHome } from './claude-home.ts'
import { Refusal } from './refusal.ts'
import type { ClaudeState, OwnKey } from './state.ts'
import type { WindowProgram } from './window.ts'

/** What this needs of the talk, which knows Claude Code, and of the app. */
export interface ClaudeLinks {
  trial: TerminalTrial
  /** Finds out where it is. Without it nothing is looked for but what {@link find} does. */
  home?: ClaudeHome
  signedIn(signal: AbortSignal): Promise<ClaudeState['signedIn']>
  /** The user's own key. Without it nothing is known of one. */
  key?: {
    /** Whether Claude Code gets it. */
    isUsed(): boolean
    /** The names of the variables that are there; undefined when that could not be found out. */
    names(signal: AbortSignal): Promise<string[] | undefined>
  }
  /** Look whether it is there. @throws {NoClaude} when it is not, and {NoLinux} when it is not known where to look. */
  find(): void
  /** How to start it in a window, in the folder that it has to trust. */
  visible(): Omit<WindowProgram, 'waits'>
  open(program: WindowProgram): void
}

/** Anthropic's own line for PowerShell. */
const INSTALL_LINE = 'irm https://claude.ai/install.ps1 | iex'
/** How long Claude Code may take to say whether it is signed in. */
const SIGNED_IN_MS = 10_000
/** How long that answer holds, since the page may ask every second. */
const KEEP_MS = 15_000
/** How long it holds which keys are there. In WSL the user's profile is loaded for that. */
const KEEP_NAMES_MS = 60_000

/** Claude Code, as the setup sees it. */
export class ClaudeSetup {
  private readonly links: ClaudeLinks
  /** The last answer whether it is signed in, of which one, and until when it holds. */
  private asked: { of: string; answer: Promise<ClaudeState['signedIn']>; until: number } | undefined
  /** The same for the keys that are there. */
  private named: { of: string | undefined; answer: Promise<string[] | undefined>; until: number } | undefined
  /** Breaks off the trial when the app ends. */
  private readonly ending = new AbortController()

  constructor(links: ClaudeLinks) {
    this.links = links
  }

  /** @returns how it stands now. */
  async state(): Promise<ClaudeState> {
    const { home, trial } = this.links
    const lacking = this.lacking()
    if (lacking !== undefined) {
      const program = lacking instanceof NoLinux ? 'unset' : home?.isOpen === true ? 'looking' : 'missing'
      return { program, signedIn: 'unknown', terminal: 'untried', says: this.why(lacking), ...home?.places(false) }
    }
    // Nobody waits for a Linux that is being started.
    const isWaking = home?.isWaking === true
    const [signedIn, key] = await Promise.all([isWaking ? 'unknown' as const : this.isSignedIn(), this.ownKey(isWaking)])
    const { terminal, version, reason } = trial.state()
    const says = whatStands(signedIn, terminal, reason, key)
    return { program: 'there', ...version === undefined ? {} : { version }, signedIn, terminal, ...key === undefined ? {} : { key }, says, ...home?.places(true) }
  }

  /** What there is to do when the app has started; see {@link ClaudeHome.begin}. */
  begin(): void {
    this.links.home?.begin()
  }

  /**
   * Have it looked for in WSL as well.
   * @returns when that is over, or at once when the settings say where it is.
   */
  look(): Promise<void> {
    this.named = undefined
    return this.links.home?.look() ?? Promise.resolve()
  }

  /**
   * Use the one on Windows, or the one in WSL.
   * @throws {Refusal} when it is not there, or that cannot be changed now.
   */
  use(on: 'windows' | 'wsl'): void {
    if (this.links.home === undefined) throw new Refusal(409, 'Only one Claude Code is known here.')
    this.links.home.use(on)
  }

  /** @returns why no talk can begin, as sentences; undefined when it is there. */
  inTheWay(): string | undefined {
    const lacking = this.lacking()
    return lacking && this.why(lacking)
  }

  /**
   * Open it in a window, in the folder of the app that it has to trust.
   * @throws {Refusal} when it is not there.
   */
  openWindow(): void {
    const lacking = this.lacking()
    if (lacking !== undefined) throw new Refusal(409, this.why(lacking))
    this.links.open({ ...this.links.visible(), waits: 'error' })
    this.asked = undefined
    this.named = undefined
  }

  /**
   * Open a window with Anthropic's own installer. What it does and says is its own business.
   * @throws {Refusal} when Claude Code is there already or may still be found, or when an installer for Windows is not what is missing.
   */
  install(): void {
    const lacking = this.lacking()
    if (lacking === undefined) throw new Refusal(409, 'Claude Code is on this PC already.')
    if (lacking instanceof NoLinux || this.links.home?.isOpen === true) throw new Refusal(409, this.why(lacking))
    this.links.open({
      file: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoLogo', '-NoProfile', '-Command', INSTALL_LINE],
      cwd: homedir(),
      env: scrubbedParentEnv(),
      waits: 'always',
    })
    this.asked = undefined
  }

  /**
   * Have the terminal tried. How it went is in the next {@link state}.
   * @throws {Refusal} when Claude Code is not there.
   */
  try(): void {
    const lacking = this.lacking()
    if (lacking !== undefined) throw new Refusal(409, this.why(lacking))
    this.asked = undefined
    this.named = undefined
    void this.links.trial.run(this.ending.signal).then(() => { this.asked = undefined })
  }

  /** Break off what is under way. A window that is open stays. */
  close(): void {
    this.ending.abort()
    this.links.home?.close()
  }

  /** Why it cannot be started; undefined when it can. {@link why} has the words for the user. */
  private lacking(): NoClaude | undefined {
    this.links.home?.settle()
    try {
      this.links.find()
      return undefined
    } catch (error) {
      if (error instanceof NoClaude) return error
      throw error
    }
  }

  private why({ message }: NoClaude): string {
    return this.links.home?.whyNone(message) ?? message
  }

  private isSignedIn(): Promise<ClaudeState['signedIn']> {
    // Each has a sign-in of its own, and with a key it is another one.
    const { home, key } = this.links
    const of = `${home?.places(true).used ?? ''} ${String(key?.isUsed() === true)}`
    if (this.asked === undefined || this.asked.of !== of || Date.now() > this.asked.until) {
      const answer = this.links.signedIn(AbortSignal.any([this.ending.signal, AbortSignal.timeout(SIGNED_IN_MS)])).catch(() => 'unknown' as const)
      this.asked = { of, answer, until: Date.now() + KEEP_MS }
    }
    return this.asked.answer
  }

  /** The user's own key; undefined when there is none, and none is to be used. `isWaking` when nobody is to wait for the names. */
  private async ownKey(isWaking: boolean): Promise<OwnKey | undefined> {
    const { key } = this.links
    if (key === undefined) return undefined
    const [names, isUsed] = [isWaking ? [] : await this.keyNames(key), key.isUsed()]
    return names.length === 0 && !isUsed ? undefined : { names, isUsed }
  }

  private async keyNames({ names }: NonNullable<ClaudeLinks['key']>): Promise<string[]> {
    const of = this.links.home?.places(true).used
    if (this.named === undefined || this.named.of !== of || Date.now() > this.named.until) {
      const answer = names(AbortSignal.any([this.ending.signal, AbortSignal.timeout(SIGNED_IN_MS)])).catch(() => undefined)
      this.named = { of, answer, until: Date.now() + KEEP_NAMES_MS }
    }
    const { named } = this
    const found = await named.answer
    // Without an answer it is looked for again as soon as the sign-in is.
    if (found === undefined) named.until = Math.min(named.until, Date.now() + KEEP_MS)
    return found ?? []
  }
}

/** What there is to say of the user's own key while Claude Code is not signed in. */
function otherWay({ names, isUsed }: OwnKey): string {
  if (!isUsed) return `Or let it use a key of your own, which is there already (${names.join(', ')}): tick "Use my own key" on the setup page.`
  return names.length === 0 ? '"Use my own key" is ticked, but no such key was found.' : `It gets your own key (${names.join(', ')}), and says this all the same.`
}

/** What stands in the way of Claude Code, or that nothing does. */
function whatStands(signedIn: ClaudeState['signedIn'], terminal: ClaudeState['terminal'], reason: string | undefined, key: OwnKey | undefined): string {
  if (terminal === 'trying') return 'Its terminal is being tried. That takes about half a minute.'
  if (signedIn === 'no') return `Claude Code is not signed in. Open it and sign in there; this app never sees your login.${key === undefined ? '' : ` ${otherWay(key)}`}`
  if (terminal === 'needs-trust') return 'Claude Code does not know yet whether you trust the folder of this app. Open it, and answer its question there.'
  if (terminal === 'failed') return `Its terminal cannot be shown here, so you see a plain log of the work instead.${reason === undefined ? '' : ` ${reason}`}`
  if (terminal === 'untried') return 'Claude Code is there. Whether its terminal can be shown has not been tried yet.'
  return 'Nothing stands in the way.'
}
