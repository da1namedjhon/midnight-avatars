/**
 * The setup on the command line.
 *
 *     node server/setup/cli.ts check [--json]
 *     node server/setup/cli.ts install <part>... [--yes]
 *     node server/setup/cli.ts remove <part>
 *     node server/setup/cli.ts avatars [--json]
 *     node server/setup/cli.ts add <avatar>... [--yes]
 *     node server/setup/cli.ts prepare-windows [--yes]
 *
 * It works while the app is not running. `check` works also when packages are missing, so nothing that needs one is loaded before it is known to be there.
 * @module setup/cli
 */

import '../host/own-code.ts'
import { createInterface } from 'node:readline'
import { Programs } from '../app/programs.ts'
import { addressOf, runningPort } from '../app/running.ts'
import type { Settings } from '../app/settings.ts'
import type { Config as FaceConfig } from '../avatar/voice-face.ts'
import { APP_DIR, SETTINGS_PATH } from '../host/places.ts'
import type { Context } from '../host/platform.ts'
import { findClaude, NoClaude } from '../talk/find-claude.ts'
import type { Config as TalkConfig } from '../talk/voice-agent.ts'
import { HELP, readCommand, runCommand } from './commands.ts'
import type { Command, CommandLine } from './commands.ts'
import { Refusal } from './refusal.ts'
import { nameLinux } from './pc.ts'
import type { Setup } from './setup.ts'
import type { ClaudeState } from './state.ts'
import { appClaude, appSetup, avatarHome, placesFrom, USUAL_PLACES } from './wiring.ts'

/** How long it may take until nothing is left to do, before the program is ended all the same. */
const LEAVE_MS = 400
/** Where nothing can be shown in the place of the line before, only every so many percent get a line. */
const STEP = 10

const warn = (line: string): void => { console.error(line) }

/** Claude Code, as far as it can be told without the settings. They can name one in WSL, so nothing is started there to look for it. */
function claudeAlone(): ClaudeState {
  try {
    findClaude('')
    return { program: 'there', signedIn: 'unknown', terminal: 'untried', says: 'More can be said once the packages of the app are there.' }
  } catch (error) {
    if (!(error instanceof NoClaude)) throw error
    return { program: 'missing', signedIn: 'unknown', terminal: 'untried', says: `${error.message} Whether it is in WSL is looked at once the packages of the app are there.` }
  }
}

/** The settings of the app; undefined when packages are missing that they need. */
async function readSettings(): Promise<Settings | undefined> {
  const loaded = await Promise.all([import('../app/settings.ts'), import('../app/part-settings.ts')]).catch((error: unknown) => {
    if (/MODULE_NOT_FOUND$/.test((error as NodeJS.ErrnoException).code ?? '')) return undefined
    throw error
  })
  if (loaded === undefined) return undefined
  const [{ Settings, SettingsError }, { PART_SETTINGS }] = loaded
  try {
    return new Settings(SETTINGS_PATH, PART_SETTINGS, warn)
  } catch (error) {
    throw error instanceof SettingsError ? new Refusal(409, error.message) : error
  }
}

/**
 * The setup, with the settings when they can be read, and how to end what it has started.
 * @param isVerbose - whether to print all that is noted on the way.
 * @param isAboutClaude - whether it has to be known where Claude Code is, for which it may be looked for in WSL.
 */
async function load(isVerbose: boolean, isAboutClaude: boolean): Promise<{ setup: Setup; problem: string | undefined; close: () => Promise<void> }> {
  const hooks = { info: isVerbose ? warn : () => {} }
  const settings = await readSettings()
  if (settings === undefined) {
    const setup = appSetup(USUAL_PLACES, { state: () => Promise.resolve(claudeAlone()) }, hooks)
    return { setup, problem: `Packages of the app are missing, so its settings could not be read. Run "npm ci" in ${APP_DIR}.`, close: () => setup.stop(true) }
  }
  const programs = new Programs(warn)
  const context: Context = {
    logger: { info: () => {}, warn },
    subprocess: programs,
    webServer: { register: () => () => {} },
    effect: () => {},
  }
  const talkSettings = settings.part('voice-agent') as unknown as TalkConfig
  await nameLinux(talkSettings)
  // As in the app: whether Claude Code is signed in depends on it.
  if (settings.isChosen('useOwnKey') || !settings.isSet('voice-agent', 'useOwnKey')) talkSettings.useOwnKey = settings.choices.useOwnKey
  const claude = appClaude(context, talkSettings, { settings, isTalking: () => false, onChange: () => {} })
  if (isAboutClaude) await claude.look()
  const setup = appSetup(placesFrom(settings), claude, hooks)
  setup.samples.join(avatarHome(context, settings.part('voice-face') as unknown as FaceConfig, setup.gate))
  return {
    setup,
    problem: undefined,
    close: async () => {
      claude.close()
      await setup.stop(true)
      await programs.close()
    },
  }
}

/** Show how far it is: in one line in a window, and otherwise in a new line now and then. */
function progress(): CommandLine['show'] {
  const { stdout } = process
  let last = ''
  return (line) => {
    if (stdout.isTTY) {
      stdout.write(`\r\u001b[K${line}`)
      return
    }
    // The same words with less than a step between them are not worth a line.
    const mark = line.replace(/(?:\d+ [MG]B of .*, )?(\d+) %$/, (_all, percent: string) => String(Math.floor(Number(percent) / STEP)))
    if (line !== '' && mark !== last) console.log(line)
    last = mark
  }
}

async function ask(question: string): Promise<boolean | undefined> {
  if (!process.stdin.isTTY) return undefined
  const lines = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise<string>((resolve) => {
    // Ctrl+C closes it without an answer.
    lines.once('close', () => { resolve('') }).question(`${question} (y/N) `, resolve)
  })
  lines.close()
  return /^y(es)?$/i.test(answer.trim())
}

async function main(): Promise<0 | 1> {
  let command: Command
  try {
    command = readCommand(process.argv.slice(2))
  } catch (error) {
    warn(`${(error as Error).message}\n\n${HELP}`)
    return 1
  }
  if (command.name === 'help') {
    console.log(HELP)
    return 0
  }
  if (process.platform !== 'win32') {
    warn('Midnight Avatars runs on Windows only.')
    return 1
  }
  const broken = new AbortController()
  for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP'] as const) process.on(signal, () => { broken.abort() })
  const { setup, problem, close } = await load(command.isVerbose, command.name === 'check')
  try {
    return await runCommand(command, {
      say: (line) => { console.log(line) },
      warn,
      show: progress(),
      ask,
      setup,
      problem,
      runningAt: async () => {
        const port = await runningPort()
        return port === undefined ? undefined : addressOf(port)
      },
      signal: broken.signal,
    })
  } finally {
    await close()
  }
}

let code: 0 | 1 = 1
try {
  code = await main()
} catch (error) {
  warn(error instanceof Refusal ? error.message : String(error instanceof Error ? error.stack : error))
}
// Not at once: Node on Windows can fail at `process.exit` shortly after a `fetch`, see `leave` in `app/main.ts`.
process.exitCode = code
setTimeout(() => { process.exit(code) }, LEAVE_MS).unref()
