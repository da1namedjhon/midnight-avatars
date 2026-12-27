// The two ways to run Claude Code, on Windows itself and in WSL, as the checks of the talk see them. Every suite of the talk runs
// for either: `node verify-voice-agent.mjs wsl` for the one (`verify-voice-wsl.mjs` runs them all so), and nothing for the other. What the fakes are
// started with looks different in each. Here it is brought into one form, so that the same checks hold for both.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** For everything a check writes. A program that a check starts takes the same. */
export const temp = process.env.VOICE_CHECK_FOLDER ??= mkdtempSync(join(tmpdir(), 'voice-agent-verify-'))
// The folder the app keeps its things in is made from the home folder, so with another one no check can touch the user's own. Its
// name has what the names of people have.
export const home = join(temp, 'Jörg & Zoë')
mkdirSync(home, { recursive: true })
process.env.USERPROFILE = process.env.HOME = home
// Nor can one look into Claude Code's.
delete process.env.CLAUDE_CONFIG_DIR

export const SRC = new URL('../../server', import.meta.url).href

export const WAY = process.argv.includes('wsl') ? 'wsl' : 'windows'
export const isWsl = WAY === 'wsl'

const { isOwnLinux } = await import(`${SRC}/host/places.ts`)
const { WslPlace, exportLines } = await import(`${SRC}/talk/place-wsl.ts`)
const { WindowsPlace } = await import(`${SRC}/talk/place-windows.ts`)
const { shellQuote } = await import(`${SRC}/talk/wsl-command.ts`)

/** The CLI. On Windows it has to be a program, or voice does not start; only fakes are ever run in its place. */
export const CLAUDE = isWsl ? '/bin/claude' : join(temp, 'claude.exe')
/** The folder the worker works in. */
export const WORK = isWsl ? '/home/me/work' : join(temp, 'work')
if (!isWsl && !existsSync(WORK)) {
  mkdirSync(WORK)
  writeFileSync(CLAUDE, 'MZ, a fake')
}

/** The Linux that has it, in WSL. */
const LINUX = 'Ubuntu'
/** What is noted of folders for this place; see `folder-trust.ts`. */
export const ON = isWsl ? `wsl ${LINUX}` : 'windows'

/** Settings that choose the way, for `voice-agent.ts`. */
export const WAY_CONFIG = { claudeOn: WAY, workerCwd: WORK, ...isWsl ? { distro: LINUX } : { claudeBin: CLAUDE } }

/** The place itself, over a fake that starts programs. */
export const placeWith = (subprocess) => {
  const reach = { subprocess, claudeBin: CLAUDE, useOwnKey: false, hostCwd: temp, graceMs: 200 }
  return isWsl ? new WslPlace({ ...reach, wslExe: 'wsl.exe', distro: LINUX }) : new WindowsPlace(reach)
}
/** One that starts nothing. */
export const place = placeWith({ spawn: () => { throw new Error('nothing is started here') } })

/**
 * How a CLI was started, as the lines of a shell script: those that set its environment, and the command. In WSL it is such a
 * script. On Windows it is written as one here, because a program gets its arguments one by one there.
 */
export const scriptOf = ({ argv, env = {} }) => {
  if (isWsl) return argv.at(-1)
  return `${exportLines(Object.fromEntries(Object.entries(env).filter(([, value]) => value)))}exec ${argv.map(shellQuote).join(' ')}`
}

/** A Linux of the user's that runs already, by its name. The app's own has no part in this, and none is started for it. */
export const runningLinux = () => {
  try {
    const said = execFileSync('wsl.exe', ['--list', '--running', '--quiet'], { windowsHide: true, timeout: 10_000, env: { ...process.env, WSL_UTF8: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })
    return said.toString().split(/\r?\n/).map(line => line.trim()).find(name => name !== '' && !isOwnLinux(name) && !/^(?:docker|rancher|podman)-/i.test(name))
  } catch {
    return undefined
  }
}

/** What a hook that prints something prints, from its entry in the settings. */
export const printedBy = ({ command, args }) => isWsl
  // The one shell command the host uses there, with the quotes of `shellQuote`.
  ? /^printf %s '([\s\S]*)'$/.exec(command)[1].replaceAll(`'\\''`, `'`)
  : args.at(-1)

/** What a program that was started is there for, beside Claude Code itself. */
export const isChannel = ({ argv }) => argv.some(arg => isWsl ? arg.includes('mktemp -d /tmp/midnight-avatars-worker.') : arg.endsWith('spool-channel.ts'))
export const asksVersion = ({ argv }) => isWsl ? argv.at(-1).endsWith(' --version') : argv.at(-1) === '--version'
/** The spool folder of a fake, by a number. */
export const spoolOf = number => isWsl ? `/tmp/midnight-avatars-worker.fake${number}` : join(temp, `midnight-avatars-worker-fake${number}`)
/** A path in it. */
export const inSpool = (dir, name) => isWsl ? `${dir}/${name}` : join(dir, name)

/**
 * Have a lookup of a conversation and the end of a trial go to whoever starts the programs, where they are no program: on Windows
 * they are done in the server, with Claude Code's own files. A starter without those two, as in `verify-voice-windows.mjs`, has
 * them done.
 */
export const divertLookups = () => {
  if (isWsl) return
  const { lookUp, forget } = WindowsPlace.prototype
  WindowsPlace.prototype.lookUp = function (id, signal) { return this.options.subprocess.lookUp?.(id, signal) ?? lookUp.call(this, id, signal) }
  WindowsPlace.prototype.forget = function (id) { return this.options.subprocess.forget?.(id) ?? forget.call(this, id) }
}
