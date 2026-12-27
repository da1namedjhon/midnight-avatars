/**
 * How Claude Code is started, from the settings of the talk: where it runs, how it comes into a terminal, and how that is tried out.
 * The talk and the setup (`terminal-trial.ts`) both take it from here, so what one has tried out is what the other uses.
 *
 * @module talk/claude-start
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { startHostedTerminal } from '../host/hosted-terminals.ts'
import { TALK_DIR } from '../host/places.ts'
import type { Context, SubprocessRuntime } from '../host/platform.ts'
import type { ClaudePlace } from './claude-place.ts'
import { WindowsPlace } from './place-windows.ts'
import { WslPlace } from './place-wsl.ts'
import type { TerminalCheckOptions } from './terminal-check.ts'
import type { TerminalLinkOptions } from './terminal-link.ts'
import type { Config } from './voice-agent.ts'

/**
 * The place that Claude Code runs in.
 * @param subprocess - what starts programs.
 * @param config - the settings of the talk.
 * @returns the place.
 */
export function placeOf(subprocess: Pick<SubprocessRuntime, 'spawn'>, config: Config): ClaudePlace {
  const reach = { subprocess, claudeBin: config.claudeBin, useOwnKey: config.useOwnKey, hostCwd: homedir(), graceMs: config.stopGraceMs }
  return config.claudeOn === 'wsl' ? new WslPlace({ ...reach, wslExe: config.wslExe, distro: config.distro }) : new WindowsPlace(reach)
}

/**
 * How to start Claude Code in a terminal.
 * @param ctx - what the talk was given.
 * @param config - its settings.
 * @returns what every {@link TerminalLinkOptions} needs.
 */
export function terminalsOf(ctx: Context, config: Config): TerminalLinkOptions {
  return { subprocess: ctx.subprocess, place: placeOf(ctx.subprocess, config), graceMs: config.stopGraceMs, startTerminal: startHostedTerminal }
}

/**
 * How to try it out.
 * @param ctx - what the talk was given.
 * @param config - its settings, as they are now.
 * @param terminals - how to start it, for a talk that keeps the Claude Code it has begun with.
 * @returns the options of the trial.
 */
export function trialOptions(ctx: Context, config: Config, terminals = terminalsOf(ctx, config)): TerminalCheckOptions {
  const { trialModel, trialMs, trialPath } = config.terminal
  return {
    ...terminals,
    timings: config.terminal,
    model: trialModel,
    mode: config.workerMode,
    timeoutMs: trialMs,
    path: trialPath === '' ? join(TALK_DIR, 'terminal-check.json') : trialPath,
    log: (message) => { ctx.logger.info(`voice-agent: ${message}`) },
  }
}
