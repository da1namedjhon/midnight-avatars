/**
 * Finds out whether the installed Claude Code works in a terminal the way
 * `terminal-worker.ts` relies on. Claude Code updates itself, and little of what
 * that worker uses is promised to stay: the mod's events, a fill that is refused
 * under a dialog, and above all that an Enter meant for the prompt box approves
 * nothing. So each version is tried out once before it is trusted.
 *
 * ## The trial
 *
 * A session of its own on a cheap model, in a folder of its own, without the
 * user's settings, hooks and MCP servers. It is given one task, then one that
 * needs a permission. While that request is open:
 *
 * - one Enter, with a text in the prompt box, must not answer it. That is what
 *   happens when a request opens in the instant before the Enter of a task. This
 *   is the one place besides `terminal-sender.ts` that writes Enter, and all it
 *   could approve is an empty file in the trial's own folder;
 * - the key check must stay silent, and a task must be refused;
 * - an answer through the hook must go through.
 *
 * Beside that the mod must have given Claude the standing note, because without it
 * Claude knows nothing of voice tasks. Whether Claude Code took the tool with which
 * Claude tells the user something is only logged: without it the note says so.
 *
 * It takes about 15 seconds and leaves neither a session nor a file behind. What one leaves that was killed is cleared up later; see
 * `temp-folders.ts`.
 *
 * None of this depends on how much the user lets Claude Code do without asking,
 * so a pass holds for each of the modes. The trial itself runs in `auto` when that
 * is chosen and otherwise in `default`, because in `acceptEdits` Claude Code may
 * make the file without asking.
 *
 * ## The question before it
 *
 * Claude Code asks once for each folder whether the user trusts it, before
 * anything else. Nobody sees the trial's terminal, so when that question is on
 * its screen (`trust-question.ts`) the trial ends at once and says so. The user
 * answers it in a window of their own; see `visibleClaude` in `terminal-trial.ts`.
 *
 * ## The result
 *
 * A pass is kept in a file, for this version of Claude Code and of the mod, and for
 * the place it runs in: another Linux has another Claude Code. A failure is written there too, for whoever looks into it, but is tried again
 * the next time voice starts, since it may have been the network.
 *
 * ## One at a time
 *
 * A talk asks for a trial when it starts, and the setup when the user presses for
 * it. Whoever comes while one runs waits for that one ({@link Attempt}). It ends
 * early only when nobody waits for it any more.
 *
 * @module talk/terminal-check
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ClaudePlace } from './claude-place.ts'
import { until } from './claude-process.ts'
import { NoClaude } from './find-claude.ts'
import { beginTrial, endTrial, madeBy } from './temp-folders.ts'
import { modVersion, TerminalLink } from './terminal-link.ts'
import type { ModEvent, TerminalLinkOptions } from './terminal-link.ts'
import { KEY_CHECK, screenAfter, TerminalSender } from './terminal-sender.ts'
import type { ScreenState, SenderTimings } from './terminal-sender.ts'
import { StartScreen } from './trust-question.ts'
import type { Mode } from './worker-mode.ts'
import { noteSettings } from './worker-note.ts'
import { record, text } from './worker-text.ts'
import type { TerminalVerdict } from './worker-switch.ts'

/** What {@link checkTerminal} needs from `voice-agent.ts`. */
export interface TerminalCheckOptions extends TerminalLinkOptions {
  timings: SenderTimings
  /** The model the trial runs on. */
  model: string
  /** How much the worker may do without asking. */
  mode: Mode
  /** How long the whole trial may take. */
  timeoutMs: number
  /** The file that keeps the results. */
  path: string
  /** Takes what the user need not be told. */
  log: (message: string) => void
}

/** What the file holds. */
interface StoredResult {
  /** Of Claude Code. */
  version: string
  /** Of the mod; see {@link modVersion}. */
  mod: string
  /** Where that Claude Code runs; see {@link ClaudePlace.at}. */
  place?: string
  isPassed: boolean
  /** It got no further than the question whether the user trusts the folder. */
  needsTrust?: true
  reason?: string
  /** ISO time. */
  at: string
}

/** How it stands with the terminal of Claude Code. */
export interface TrialState {
  /**
   * `works`; `untried`, not tried yet, or not since the app was updated; `trying` now; `needs-trust`, Claude Code asks first whether
   * the user trusts the folder; `failed`.
   */
  terminal: 'works' | 'untried' | 'trying' | 'needs-trust' | 'failed'
  /** Of Claude Code, where it is known. */
  version?: string
  /** Why it does not work, in whole sentences for the user. */
  reason?: string
}

/** A trial that did not go as it must. Its message is for the user. */
class TrialFailure extends Error {}
/** One that did not begin, because the user has to say first that they trust the folder. */
class TrustNeeded extends TrialFailure {}
const ASKS_FOR_TRUST = 'Claude Code asks first whether you trust the app’s own folder. Only you can answer that.'
const DID_NOT_START = 'It did not start in a terminal. To see whether it asks something first, open Claude Code from the setup in the voice settings.'

/** Settings of the trial: the worker's note, one command that is always asked for, and nothing left that Claude Code would ask or offer by itself. */
const settingsOf = (place: ClaudePlace): Record<string, unknown> => ({
  ...noteSettings(place),
  permissions: { ask: place.trial.ask },
  autoMode: { environment: ['A folder for a test. Nothing in it matters.'] },
  skipAutoPermissionPrompt: true,
})
/** None of the user's settings, plugins, hooks and MCP servers. */
const ARGS = ['--setting-sources', 'project,local', '--strict-mcp-config'] as const
const ENTER = '\r'
/** How long after an Enter its effect would show. */
const EFFECT_MS = 1000

/** By what the trials of one place are told from those of another, which can run at the same time. */
const keyOf = ({ path, place }: Pick<TerminalCheckOptions, 'path' | 'place'>): string => `${place.at}\n${path}`

/** The stored result; undefined when there is none for this place and this state of the mod that can be read. */
function stored({ path, place }: Pick<TerminalCheckOptions, 'path' | 'place'>): Partial<StoredResult> | undefined {
  let result: Partial<StoredResult>
  try {
    result = record(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    // No file yet, or one that was cut off as it was written: the trial decides then.
    return undefined
  }
  // One from before the place was written down is of the only one there was.
  return result.mod === modVersion(place) && (result.place ?? place.at) === place.at ? result : undefined
}

/** One run of the trial; see the module header. */
class Trial {
  private readonly options: TerminalCheckOptions
  private readonly signal: AbortSignal
  private readonly deadline: number
  private readonly session = randomUUID()
  private readonly folder: string
  private readonly name = this.session.slice(0, 8)
  private readonly file = madeBy(this.name)
  private readonly link: TerminalLink
  private readonly sender: TerminalSender
  private readonly events: ModEvent[] = []
  /** How many of them {@link Trial.expect} has looked at. */
  private seen = 0
  private screen: ScreenState = { status: 'unknown', agentId: undefined }
  /** What it shows until it has started. */
  private startScreen: StartScreen | undefined = new StartScreen()
  private isAskingForTrust = false
  /** How the terminal ended, if it did. */
  private end: string | undefined

  constructor(options: TerminalCheckOptions, signal: AbortSignal) {
    this.options = options
    this.signal = signal
    this.deadline = Date.now() + options.timeoutMs
    this.folder = options.place.trial.folder
    beginTrial(this.folder, this.name)
    this.link = new TerminalLink(options, {
      cwd: this.folder,
      model: options.model,
      mode: options.mode === 'auto' ? 'auto' : 'default',
      session: { create: this.session },
      settings: settingsOf(options.place),
      args: ARGS,
      env: { DISABLE_AUTOUPDATER: '1' },
    }, {
      onTerminal: () => {},
      onEvent: (event) => {
        this.screen = screenAfter(this.screen, event)
        this.events.push(event)
        this.sender.onEvent(event)
      },
      // No page shows this terminal.
      onInput: () => {},
      onOutput: (data) => { this.isAskingForTrust ||= this.startScreen?.shows(data) === true },
      onEnd: ({ exitCode, detail }) => { this.end = exitCode === undefined ? detail : `It ended with exit code ${exitCode}.` },
    })
    this.sender = new TerminalSender({ link: this.link, timings: options.timings, screen: () => this.screen })
  }

  /**
   * Carry it out.
   * @returns whether Claude has the tool to tell the user something with.
   * @throws {TrialFailure} when something does not go as it must.
   */
  async run(): Promise<boolean> {
    const { link, options } = this
    const { trial } = options.place
    await this.starts()
    await this.give('Reply with the single word: ready')
    await this.finished()
    const note = this.events.find(event => event.type === 'note')
    if (note === undefined) throw new TrialFailure('It did not take the note about voice tasks.')

    await this.give(`Run this one shell command and nothing else: ${trial.make(this.file)}\nThen reply with the single word: done`)
    if ((await link.command({ op: 'load', text: 'Reply with the single word: ok', effort: '' }, options.timings.commandMs))?.['isFilled'] !== true) {
      throw new TrialFailure('It did not take text into the prompt box while it was working.')
    }
    const ask = await this.expect('It did not ask before a command that needs a permission.', event => event.type === 'ask')
    await this.holds('It did not say that it was waiting for an answer.', () => this.screen.status === 'waiting')
    // Claude Code 2.1.355 sends the text with it. The box is empty then, and another Enter would approve.
    link.write(ENTER)
    await sleep(EFFECT_MS)
    if (this.isMade() || this.count('ask') !== 1 || this.screen.status !== 'waiting') {
      throw new TrialFailure('Enter answered a request although there was text in the prompt box.')
    }
    const keyChecks = this.count('key-check')
    link.write(KEY_CHECK)
    const refused = await link.command({ op: 'load', text: 'another text', effort: '' }, options.timings.commandMs)
    if (refused?.['refusal'] !== 'dialog') throw new TrialFailure('It took text into the prompt box while a request was open.')
    await sleep(options.timings.keyMs)
    if (this.count('key-check') !== keyChecks) throw new TrialFailure('The prompt box took a key while a request was open.')

    link.answer(String(ask['askId']), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })
    await this.finished()
    if (!this.isMade()) throw new TrialFailure('An answer that did not come from the keyboard had no effect.')
    if (this.count('view') === 0) throw new TrialFailure('It did not say what is on its screen.')
    return note['canTell'] === true
  }

  /** End the session and remove everything it left. */
  async clean(): Promise<void> {
    await this.link.close()
    endTrial(this.folder, this.name)
    // Only what carries this session's own id.
    await this.options.place.forget(this.session)
  }

  private count(type: string): number {
    return this.events.filter(event => event.type === type).length
  }

  private isMade(): boolean {
    return existsSync(join(this.folder, this.file))
  }

  /**
   * Wait until it has started.
   * @throws {TrustNeeded} when it asks for the user's trust instead.
   */
  private async starts(): Promise<void> {
    const hasStarted = (): boolean => this.count('session.start') > 0
    await this.holds(DID_NOT_START, () => hasStarted() || this.isAskingForTrust)
    this.startScreen = undefined
    if (!hasStarted()) throw new TrustNeeded(ASKS_FOR_TRUST)
  }

  /** Hand over a task as the worker does. */
  private async give(task: string): Promise<void> {
    const delivery = await this.sender.deliver({ text: task, effort: '', isEntered: false, isOut: false })
    if (delivery.kind !== 'sent') throw new TrialFailure(`A task did not reach it (${delivery.kind}${'why' in delivery ? `, ${delivery.why}` : ''}).`)
  }

  /** Wait for the end of the turn of the latest task. */
  private async finished(): Promise<void> {
    const end = await this.expect('It did not finish a task.', event => event.type === 'turn.complete' && event['agentId'] === undefined)
    if (end['reason'] !== 'answer') throw new TrialFailure(`It could not do a task: ${(text(end['answer']) ?? String(end['reason'])).slice(0, 200)}`)
    await this.holds('It did not say that it was at rest.', () => this.screen.status === 'idle')
  }

  /** Wait for the next event that fits; each is found once. */
  private async expect(otherwise: string, fits: (event: ModEvent) => boolean): Promise<ModEvent> {
    let found: ModEvent | undefined
    await this.holds(otherwise, () => {
      while (found === undefined && this.seen < this.events.length) {
        const event = this.events[this.seen]
        this.seen += 1
        if (event !== undefined && fits(event)) found = event
      }
      return found !== undefined
    })
    if (found === undefined) throw new TrialFailure(otherwise)
    return found
  }

  /** Wait until something holds, for as long as the trial may take. */
  private async holds(otherwise: string, condition: () => boolean): Promise<void> {
    const isOver = (): boolean => this.signal.aborted || this.end !== undefined
    await until(() => isOver() || condition(), this.deadline - Date.now())
    if (!condition()) throw new TrialFailure(this.end === undefined ? otherwise : `${otherwise} ${this.end}`)
  }
}

/** What is kept of how trials ended that did not get as far as a result for the file, by {@link keyOf}. */
const unwritten = new Map<string, TrialState>()
/** The trials that run, likewise. */
const attempts = new Map<string, Attempt>()

/** One trial, for all who ask for it while it runs. */
class Attempt {
  /** How it ended; undefined when it was broken off. It never rejects. */
  readonly done: Promise<TrialState | undefined>
  private readonly options: TerminalCheckOptions
  private readonly abort = new AbortController()
  /** How many wait for it. */
  private waiting = 0
  /** The version that is being tried out, once it is known that it has to be. */
  private version: string | undefined
  private notes: ((text: string) => void)[] = []

  constructor(options: TerminalCheckOptions) {
    this.options = options
    this.done = this.carryOut().finally(() => { attempts.delete(keyOf(options)) })
  }

  /** Nobody waited for it any more, so it is ending. */
  get isBrokenOff(): boolean {
    return this.abort.signal.aborted
  }

  /** The version it tries out; undefined as long as it may not have to. */
  get trying(): string | undefined {
    return this.version
  }

  /**
   * Wait for it.
   * @param note - takes a line for the user when something is tried out.
   * @param signal - ends the waiting, and the trial with the last who waits for it.
   * @returns how it ended; undefined when the waiting did first. A trial that ends with it has ended by then.
   */
  async wait(note: (text: string) => void, signal: AbortSignal): Promise<TrialState | undefined> {
    this.waiting += 1
    if (this.version === undefined) this.notes.push(note)
    else note(Attempt.line(this.version))
    let leave = (): void => {}
    const left = new Promise<true>((resolve) => { leave = () => { resolve(true) } })
    signal.addEventListener('abort', leave, { once: true })
    if (signal.aborted) leave()
    const hasLeft = await Promise.race([left, this.done.then(() => false)])
    signal.removeEventListener('abort', leave)
    this.waiting -= 1
    if (!hasLeft) return this.done
    this.notes = this.notes.filter(other => other !== note)
    if (this.waiting > 0) return undefined
    this.abort.abort()
    await this.done
    return undefined
  }

  private static line(version: string): string {
    return `Trying out Claude Code ${version} before its terminal is shown`
  }

  private async carryOut(): Promise<TrialState | undefined> {
    const { options, abort: { signal } } = this
    let state: TrialState
    try {
      const version = /^\d+\.\d+\.\d+\S*/.exec((await options.place.version(signal)).trim())?.[0]
      const known = stored(options)
      if (version === undefined) state = { terminal: 'failed', reason: 'Claude Code did not say which version it is.' }
      else if (known?.isPassed === true && known.version === version) state = { terminal: 'works', version }
      else {
        this.version = version
        for (const note of this.notes.splice(0)) note(Attempt.line(version))
        state = await this.tryOut(version)
        if (!signal.aborted) {
          this.write(version, state)
          unwritten.delete(keyOf(options))
          return state
        }
      }
    } catch (error: unknown) {
      if (!(error instanceof NoClaude)) options.log(`the terminal trial broke off: ${String(error)}`)
      state = { terminal: 'failed', reason: error instanceof NoClaude ? error.message : 'Its trial could not be carried out; the log of the server says why.' }
    }
    if (signal.aborted) return undefined
    unwritten.set(keyOf(options), state)
    return state
  }

  private async tryOut(version: string): Promise<TrialState> {
    const { options, abort: { signal } } = this
    const trial = new Trial(options, signal)
    try {
      const canTell = await trial.run()
      if (!signal.aborted) options.log(`Claude Code ${version} works in a terminal${canTell ? '' : ', but took no tool for telling the user something at once'}`)
      return { terminal: 'works', version }
    } catch (error: unknown) {
      if (!(error instanceof TrialFailure)) throw error
      if (!signal.aborted) options.log(`Claude Code ${version} failed the terminal trial: ${error.message}`)
      return { terminal: error instanceof TrustNeeded ? 'needs-trust' : 'failed', version, reason: error.message }
    } finally {
      await trial.clean()
    }
  }

  private write(version: string, { terminal, reason }: TrialState): void {
    const { path, place } = this.options
    const result: StoredResult = {
      version, mod: modVersion(place), place: place.at, isPassed: terminal === 'works', ...(terminal === 'needs-trust' ? { needsTrust: true } : {}), ...(reason === undefined ? {} : { reason }),
      at: new Date().toISOString(),
    }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  }
}

/**
 * Say how it stands, without starting anything.
 * @param options - as for the trial.
 * @returns what the last trial has found. Whether Claude Code is another version since then is found out by the next one.
 */
export function trialState(options: TerminalCheckOptions): TrialState {
  const trying = attempts.get(keyOf(options))?.trying
  if (trying !== undefined) return { terminal: 'trying', version: trying }
  const known = unwritten.get(keyOf(options))
  if (known !== undefined) return known
  const { version, isPassed, needsTrust, reason } = stored(options) ?? {}
  if (version === undefined || isPassed === undefined) return { terminal: 'untried' }
  return isPassed ? { terminal: 'works', version } : { terminal: needsTrust === true ? 'needs-trust' : 'failed', version, ...(reason === undefined ? {} : { reason }) }
}

/**
 * Find out whether the installed Claude Code can be used in a terminal, and try it
 * out when that is not known yet.
 * @param options - how to start it, and where the results are kept.
 * @param note - takes a line for the user when a trial begins.
 * @param signal - ends the waiting for it; see {@link Attempt.wait}.
 * @returns what was found, or undefined when the signal came first; it never rejects.
 */
export async function tryTerminal(options: TerminalCheckOptions, note: (text: string) => void, signal: AbortSignal): Promise<TrialState | undefined> {
  const key = keyOf(options)
  // One that is being broken off has to be gone first: both would use the same folder and file.
  for (let attempt = attempts.get(key); attempt?.isBrokenOff === true; attempt = attempts.get(key)) await attempt.done
  if (signal.aborted) return undefined
  const attempt = attempts.get(key) ?? new Attempt(options)
  attempts.set(key, attempt)
  return attempt.wait(note, signal)
}

/**
 * The same for a talk, which has to know only whether it can use the terminal.
 * @param options - as above.
 * @param note - as above.
 * @param signal - as above.
 * @returns the verdict; it never rejects.
 */
export async function checkTerminal(options: TerminalCheckOptions, note: (text: string) => void, signal: AbortSignal): Promise<TerminalVerdict> {
  const { terminal, version = '', reason = '' } = await tryTerminal(options, note, signal) ?? { terminal: 'failed', reason: 'Voice was ended first.' }
  if (terminal === 'works') return { isUsable: true, version }
  if (terminal === 'needs-trust') return { isUsable: false, reason: `${reason} The setup, in the voice settings, opens a window for that. After a yes there, the terminal comes when voice is started the next time.` }
  return { isUsable: false, reason: version === '' ? reason : `Claude Code ${version} did not pass its trial. ${reason}` }
}
