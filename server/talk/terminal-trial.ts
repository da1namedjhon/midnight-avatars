/**
 * What the setup needs of the talk before there is one: whether Claude Code works in a terminal, whether it is signed in, and how to
 * open it in a window for the user. The trial itself is in `terminal-check.ts`. A talk runs the same one, built from the same
 * settings in `claude-start.ts`, so they never run two at once and never disagree.
 *
 * ## What is the user's
 *
 * Claude Code asks for a sign-in, and once for each folder whether the user trusts it. Both are for them to do, in its own window
 * ({@link visibleClaude}). The app opens that and looks afterwards how it stands. It answers nothing there, and reads none of
 * Claude Code's files for it: about the sign-in it asks Claude Code itself.
 *
 * @module talk/terminal-trial
 */

import { mkdirSync } from 'node:fs'
import { scrubbedParentEnv } from '../host/platform.ts'
import type { Context } from '../host/platform.ts'
import { placeOf, trialOptions } from './claude-start.ts'
import { trialState, tryTerminal } from './terminal-check.ts'
import type { TrialState } from './terminal-check.ts'
import type { Config } from './voice-agent.ts'

export type { TrialState } from './terminal-check.ts'

/** The trial, as the setup uses it. */
export interface TerminalTrial {
  /**
   * How it stands. It only reads what the last trial has found, so it can be asked often.
   * @returns `trying` from the moment {@link run} is called, and while a talk tries it out.
   */
  state(): TrialState
  /**
   * Try it out, or wait for the trial that runs already. A version that has passed is not tried again.
   * @param signal - ends the waiting, and the trial too unless a talk waits for it as well.
   * @returns how it stands then; it never rejects.
   */
  run(signal: AbortSignal): Promise<TrialState>
}

/**
 * The trial on demand.
 * @param ctx - what the talk is given too. The terminals of `host/terminal.ts` have to be there when it runs.
 * @param config - the settings of the talk; they are read anew each time.
 * @returns it.
 */
export function terminalTrial(ctx: Context, config: Config): TerminalTrial {
  let running = 0
  const state = (): TrialState => {
    const known = trialState(trialOptions(ctx, config))
    if (running === 0 || known.terminal === 'trying') return known
    return { terminal: 'trying', ...(known.version === undefined ? {} : { version: known.version }) }
  }
  return {
    state,
    run: async (signal) => {
      running += 1
      let found: TrialState | undefined
      try {
        found = await tryTerminal(trialOptions(ctx, config), () => {}, signal)
      } finally {
        running -= 1
      }
      return found ?? state()
    },
  }
}

/**
 * Ask Claude Code whether the user has signed in to it. That is no request to Claude and costs nothing.
 * @param ctx - what the talk is given.
 * @param config - the settings of the talk.
 * @param signal - ends the wait.
 * @returns its answer; `unknown` when it gave none that can be read. It never rejects.
 */
export async function signedIn(ctx: Context, config: Config, signal: AbortSignal): Promise<'yes' | 'no' | 'unknown'> {
  try {
    const { loggedIn } = JSON.parse(await placeOf(ctx.subprocess, config).login(signal)) as { loggedIn?: unknown }
    return loggedIn === true ? 'yes' : loggedIn === false ? 'no' : 'unknown'
  } catch {
    // It is not there, or too old to know. What it printed can name the user, so nobody is told more.
    return 'unknown'
  }
}

/**
 * Look which keys of the user's own are there that Claude Code could be signed in with.
 * @param ctx - what the talk is given.
 * @param config - the settings of the talk.
 * @param signal - ends the wait.
 * @returns the names of the variables, and nothing of what is in them; undefined when that could not be found out. It never rejects.
 */
export function ownKeyNames(ctx: Context, config: Config, signal: AbortSignal): Promise<string[] | undefined> {
  return placeOf(ctx.subprocess, config).keyNames(signal)
}

/**
 * How to open Claude Code in a window that the user sees, for its sign-in and its question about the folder.
 *
 * The window belongs in exactly this folder, the one of the trial. Claude Code notes the answer for the folder it is started in, so
 * one yes there is enough for the trial and for every later one.
 * @param config - the settings of the talk.
 * @returns the program, its arguments, the folder, which is made if need be, and all of its environment.
 * @throws {NoClaude} when Claude Code is not there. In WSL that is seen only in the window.
 */
export function visibleClaude(config: Config): { file: string; args: string[]; cwd: string; env: Record<string, string> } {
  const place = placeOf({ spawn: () => { throw new Error('nothing is started for this') } }, config)
  const { file, args, cwd, env } = place.own()
  mkdirSync(place.trial.folder, { recursive: true })
  return { file, args, cwd, env: { ...scrubbedParentEnv(), ...env } }
}
