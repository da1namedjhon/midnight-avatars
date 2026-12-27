/**
 * Claude Code in WSL, for somebody who has installed it and logged in there; see `claude-place.ts`.
 *
 * ## How it is spawned
 *
 * The server runs on Windows, so the CLI is
 * reached through `wsl.exe ... -e bash <flags> <script>`. Two facts fix that
 * form (both measured):
 *
 * - `wsl.exe -- <argv>` hands the joined command line to a shell, which expands
 *   `$` and trips over quotes, while `-e` passes argv untouched but refuses an
 *   EMPTY argument with `E_INVALIDARG`. `--setting-sources ''` needs one, so the
 *   whole command travels as a single script string quoted by {@link shellQuote}.
 * - The worker's shell is `bash -lic`, not `-lc`: tools such as nvm are set up in `.bashrc`,
 *   which a non-interactive shell skips, and without it `node` is missing and
 *   `npx` resolves to a copy installed on Windows, breaking the user's hooks
 *   and MCP servers. The front process runs no commands and takes the faster `-c`.
 *
 * ## A key of the user's own
 *
 * Whoever has one exports it in `.bashrc` or `.profile`, which the login shell reads and the plain one does not. While the user has not chosen to use it,
 * every script here takes it out again right before Claude Code ({@link WITHOUT_KEYS}). When they have, Claude Code is started from the login shell each time,
 * which takes as long as their profile does. What a profile prints is not read: the script marks where Claude Code begins. A key that is set on Windows gets in
 * only when the user's own `WSLENV` names it, so `wsl.exe` is given it, and that list is left as it is.
 *
 * ## In which Linux
 *
 * In one of the user's, and always by its name. The app has a Linux of its own for the avatars, which has no Claude Code and is none of its business,
 * and WSL makes that one its default where there is no other. So while no Linux is named nothing is started, and that is said ({@link NoLinux}). Who
 * has only one need not name it (`nameLinux` in `../setup/pc.ts`), and who has chosen nothing in the settings gets the one in which Claude Code was
 * found (`../setup/claude-home.ts`).
 *
 * ## How it ends
 *
 * Killing `wsl.exe` leaves the Linux process running for a few seconds on its own. So one that does not
 * end when its input is closed is killed by the pid that the script has printed, before `wsl.exe` is.
 *
 * In a terminal the channel's script ends the CLI with SIGTERM, on which it saves its session and ends its shell commands,
 * kills it after two seconds if need be, and removes the spool folder. The same
 * happens when the channel is killed or the server dies, because the script
 * reads the end of its stdin then too. So neither process outlives the other. The spool folder is in WSL, and
 * only the user's Linux user may enter it (0700). One that is left because WSL was stopped or the script was killed is
 * removed by the next script, unless its own script or its Claude Code still runs.
 *
 * ## Who has a conversation
 *
 * Claude Code keeps a file for each of its processes, `sessions/<pid>.json` in its
 * configuration folder, with the session that process has now. The file of a
 * process that was killed stays, and its pid is given to another program one day.
 * So a file counts only for the process that began when it says (`procStart`, as
 * in `/proc/<pid>/stat`). This is not documented, so a process whose file is
 * missing, or is of another form, is judged by its command line. That names the
 * session it was started with, which need not be the one it has now, so it counts
 * only where the file does not tell.
 *
 * None of the keys that lie beside the files of the processes is read.
 *
 * @module talk/place-wsl
 */

import { APP_NAME, isOwnLinux, shellPath } from '../host/places.ts'
import { CLAUDE_KEYS, CLAUDE_SIGN_IN, claudeSignInEnv, claudeSignInNames, OTHER_PROVIDERS } from '../host/platform.ts'
import type { SubprocessRuntime } from '../host/platform.ts'
import { KEY_REFUSED } from './claude-place.ts'
import type { ClaudePlace, ConversationState, EndedCli, Launch, ModSide, PipedLaunch, PipedRun, SpoolFile, TerminalLaunch } from './claude-place.ts'
import { programOutput, within } from './claude-process.ts'
import { NoClaude } from './find-claude.ts'
import { trialFolderForWsl } from './temp-folders.ts'
import { modFiles, terminalArgs } from './terminal-link.ts'
import type { TerminalRun } from './terminal-link.ts'
import { shellQuote, wslCommand } from './wsl-command.ts'
import type { WslChoice } from './wsl-command.ts'

/** Claude Code is to run in WSL, and the settings name none of the user's Linuxes for it. */
export class NoLinux extends NoClaude {
  constructor() {
    super('Claude Code is to run in WSL, and the settings do not say in which Linux. Set "distro" to the name of yours under "parts", "voice-agent" in settings.json, and start Midnight Avatars again.')
  }
}

/**
 * Look whether Claude Code may be started in a Linux.
 * @param distro - its name.
 * @throws {NoLinux} when there is none, or it is the app's own.
 */
export function checkLinux(distro: string): void {
  if (distro === '' || isOwnLinux(distro)) throw new NoLinux()
}

/** The beginning of every command line here. @throws {NoLinux} */
function intoLinux(choice: WslChoice): string[] {
  checkLinux(choice.distro)
  return wslCommand(choice)
}

/** Where the CLI lives and which Linux runs it. */
export interface WslTarget extends WslChoice {
  /** Linux path of the CLI, absolute or beginning with `~/`. */
  claudeBin: string
  /** Whether it keeps a key of the user's own that is in its environment. */
  useOwnKey: boolean
}

/** What {@link WslPlace} needs. */
export interface WslPlaceOptions extends WslChoice {
  subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Linux path of the CLI, absolute or beginning with `~/`; empty for where its installer puts it. */
  claudeBin: string
  /** Whether it gets the user's own key from the environment. */
  useOwnKey: boolean
  /** Windows-side working directory of `wsl.exe`; any existing directory. */
  hostCwd: string
  /** How long a program may take to end when it is told to. */
  graceMs: number
}

/** Where the installer of Claude Code puts it on Linux. */
const INSTALLED = '~/.local/bin/claude'
/** wsl.exe reports its own errors in UTF-16 unless this is set. */
export const UTF8: Readonly<Record<string, string>> = { WSL_UTF8: '1' }
/** How long a short program may take, the start of WSL included. */
const PROGRAM_MS = 15_000
/** How long one may take that runs in the login shell, the user's profile included, in seconds. That shell does not listen to a polite signal. */
const LOGIN_S = 12
/** The most bytes kept of what one prints. */
const OUTPUT_CAP = 4096
/** How long the channel's script gives the CLI to end before it kills it. */
const SCRIPT_GRACE_MS = 2000

/** The mod's files that are the same wherever it is read, and the hook as a shell script. */
const MOD_FILES = ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.js', 'hooks/ask.sh'] as const

/** What a terminal hands into Linux, for `WSLENV`. */
const SCREEN = 'TERM/u:COLORTERM/u'
/** How the spool folders are called, before the letters that make each the only one. */
const SPOOL = `/tmp/${APP_NAME}-worker.`

/** The channel's script. Its stdin carries one instruction per line; the end of it ends everything. */
const CHANNEL_SCRIPT = `umask 077
d=$(mktemp -d ${SPOOL}XXXXXXXX) && cd "$d" && echo $$ > channel && mkdir -p mod/.claude-plugin mod/hooks || exit 3
: > events.jsonl; : > commands.jsonl; : > asks.jsonl
finish() {
  trap - EXIT
  trap '' TERM INT HUP PIPE
  p=$(cat pid 2>/dev/null)
  if [ -n "$p" ] && grep -qa claude "/proc/$p/cmdline" 2>/dev/null; then
    kill -TERM "$p"
    n=0; while [ -d "/proc/$p" ] && [ $n -lt ${SCRIPT_GRACE_MS / 100} ]; do sleep 0.1; n=$((n + 1)); done
    [ -d "/proc/$p" ] && kill -KILL "$p"
  fi
  kill $tails 2>/dev/null
  cd / && rm -rf "$d"
}
trap finish EXIT
trap 'exit 0' TERM INT HUP PIPE
tail -n +1 -F events.jsonl 2>/dev/null & tails=$!
tail -n +1 -F asks.jsonl >&2 2>/dev/null & tails="$tails $!"
printf '{"type":"spool","dir":"%s"}\\n' "$d"
# Whether a folder is in use: its script is in it, its Claude Code runs, or it is only just being made.
used() {
  local p
  p=$(cat "$1/channel" 2>/dev/null)
  if [ -n "$p" ]; then [ "/proc/$p/cwd" -ef "$1" ] && return
  else [ -z "$(find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ] && return
  fi
  p=$(cat "$1/pid" 2>/dev/null)
  [ -n "$p" ] && grep -qsa claude "/proc/$p/cmdline"
}
for f in ${SPOOL}*; do
  [ -d "$f" ] && [ ! -L "$f" ] && [ -O "$f" ] && ! used "$f" && rm -rf "$f" 2>/dev/null
done
while IFS= read -r line; do
  rest=\${line#* }
  name=\${rest%% *}
  body=\${rest#* }
  case $line in
    'CMD '*) printf '%s\\n' "$rest" >> commands.jsonl ;;
    'ANSWER '*) [ -e "ask.$name" ] && printf '%s' "$body" > "answer.$name.t" && mv "answer.$name.t" "answer.$name" ;;
    'FILE '*) printf '%s' "$body" | base64 -d > "$name" ;;
    READY) printf '{"type":"ready"}\\n' ;;
  esac
done`

/** Time between two looks at a conversation that somebody has, in seconds. */
const LOOK_AGAIN_S = 0.2
/** How often it is looked at again: for 3 s. */
const LOOKS = 15
/** How long the answer may take, the start of WSL included. */
const LOOKUP_MS = 15_000

/** The script of {@link WslPlace.lookUp}. Its argument is the conversation, and it prints `conversation` and the state. */
const LOOKUP_SCRIPT = `id=$1
c=\${CLAUDE_CONFIG_DIR:-$HOME/.claude}
say() { echo "conversation $1"; exit; }
[ -d "$c/projects" ] || exit
found=
for f in "$c"/projects/*/"$id".jsonl; do [ -s "$f" ] && found=1; done
[ -n "$found" ] || say missing

# The value of a field in the file of a process.
field() { grep -oE "\\"$2\\" *: *\\"?[^\\",}]*" "$1" 2>/dev/null | head -n 1 | sed 's/^"[^"]*" *: *"*//'; }
# When a process began: field 22, counted behind the name of the program, which can have spaces in it.
began() { local s; s=$(cat "/proc/$1/stat" 2>/dev/null); set -- \${s##*) }; echo "\${20}"; }
# Whether its command line names the conversation, other than to go on with a copy of it.
names() {
  local word last= own= earlier= copy=
  while IFS= read -r -d '' word; do
    case "$last $word" in
      "--session-id $id"|*" --session-id=$id") own=1 ;;
      "--resume $id"|"-r $id"|*" --resume=$id") earlier=1 ;;
      *" --fork-session") copy=1 ;;
    esac
    last=$word
  done 2>/dev/null < "/proc/$1/cmdline"
  [ -n "$own" ] || { [ -n "$earlier" ] && [ -z "$copy" ]; }
}
held() {
  local p f has start
  for p in $({ grep -lsF -- "$id" "$c"/sessions/[0-9]*.json; grep -lsF -- "$id" /proc/[0-9]*/cmdline; } | sed -E 's|/cmdline$||; s|.*/||; s|\\.json$||' | sort -u); do
    [ -d "/proc/$p" ] || continue
    f=$c/sessions/$p.json
    has=$(field "$f" sessionId)
    start=$(field "$f" procStart)
    if [ -n "$has" ] && [ -n "$start" ] && [ "$start" = "$(began "$p")" ]; then
      [ "$has" = "$id" ] && return 0
      continue
    fi
    case $start in
      ''|*[^0-9]*) grep -qsF -- "$id" "$f" && grep -qsa claude "/proc/$p/cmdline" && return 0 ;;
    esac
    names "$p" && return 0
  done
  return 1
}
n=0
while held; do
  [ $n -lt ${LOOKS} ] || say held
  n=$((n + 1)); sleep ${LOOK_AGAIN_S}
done
say free`

/** Removes the files that carry the id it is given, and the folders they were in once those are empty. */
const FORGET_SCRIPT = 'for f in ~/.claude/projects/*/"$1".jsonl; do [ -e "$f" ] || continue; rm -rf "$f" "${f%.jsonl}"; rmdir "${f%/*}/memory" "${f%/*}" 2>/dev/null; done'

/**
 * The command line that starts the CLI.
 * @param claudeBin - its path; a `~/` at its start is the home folder of the Linux user.
 * @param args - its arguments.
 * @returns the line, for a shell.
 */
export function claudeCommand(claudeBin: string, args: readonly string[]): string {
  return [claudeBin.startsWith('~/') ? shellPath(claudeBin) : shellQuote(claudeBin), ...args.map(shellQuote)].join(' ')
}

/**
 * What stands before that line in a plain shell. A Claude Code that npm has installed is a script for the Node beside it, and only the user's login shell knows where
 * nvm has put that.
 */
function withItsFolder(claudeBin: string): string {
  return claudeBin.startsWith('/') ? `PATH=${shellQuote(claudeBin.slice(0, claudeBin.lastIndexOf('/')) || '/')}:"$PATH" ` : ''
}

/**
 * Takes the user's own keys out, whatever has set them. Nobody is to be billed on a key that they have not chosen. Those of Amazon and Microsoft stay: they
 * are for the commands of the work too, and Claude Code takes them only where the user has set it up for that.
 */
export const WITHOUT_KEYS = `unset -v ${CLAUDE_KEYS.join(' ')}; `

/** What stands right before Claude Code in every script that starts it. */
const keysOf = ({ useOwnKey }: Pick<WslTarget, 'useOwnKey'>): string => useOwnKey ? '' : WITHOUT_KEYS

/** The line before what is asked for, in the output of {@link inLogin}. */
const SAYS = `${APP_NAME}-says`

/**
 * How a short script runs in the user's login shell. The user's profile can print anything before it, so it begins with a line of its own.
 * @param script - the script.
 * @returns the program and its arguments; {@link saidIn} takes the answer from what it prints.
 */
const inLogin = (script: string): string[] => ['bash', '-c', `exec timeout -s KILL ${LOGIN_S} bash -lic "$0"`, `printf '\\n${SAYS}\\n'; ${script}`]

/** What the script of {@link inLogin} has printed; nothing when it did not get that far. */
function saidIn(printed: string): string {
  const mark = `\n${SAYS}\n`
  const at = printed.lastIndexOf(mark)
  return at === -1 ? '' : printed.slice(at + mark.length)
}

/** The last line of the names, without which the profile has not let the script get that far. */
const NAMES_END = 'end'

/** Prints the names of the keys that are there, and nothing of what is in them, also not to the trace of a profile that has one. */
const NAMES_SCRIPT = `for name in $(compgen -e); do case $name in ${[...CLAUDE_SIGN_IN, ...OTHER_PROVIDERS].join('|')}) [ -n "\${!name:+x}" ] && echo "$name" ;; esac; done; echo ${NAMES_END}`

/** What the user has Windows hand into Linux and back: names, each with flags after a `/`. */
const theirWslEnv = (): string[] => (process.env['WSLENV'] ?? '').split(':').filter(entry => entry !== '')

/** The names of those keys on Windows that the user's own `WSLENV` brings into Linux. What it marks with `w` goes the other way. */
function namesBrought(): string[] {
  const there = claudeSignInNames()
  return theirWslEnv().filter((entry) => {
    const [name = '', flags = ''] = entry.split('/')
    return there.includes(name) && (!flags.includes('w') || flags.includes('u'))
  }).map(entry => entry.replace(/\/.*$/, ''))
}

/**
 * Shell lines that set environment variables.
 * @param env - the variables.
 * @returns one line for each, line breaks included.
 */
export function exportLines(env: Readonly<Record<string, string>>): string {
  return Object.entries(env).map(([name, value]) => `export ${name}=${shellQuote(value)}\n`).join('')
}

/** Why Claude Code is not started in a folder; see {@link startsIn}. */
const inQuotes = (folder: string): string => `Claude Code cannot be started in WSL in a folder with a quotation mark (") in its path: ${folder}. Choose another one on this page, then start voice again.`

/**
 * The part of a command line that names the folder a program starts in. `wsl.exe` takes its command line apart by itself, and a `"` in the folder
 * ends it there for it, also when it is written as Windows programs expect it. What comes after that would be run as a command.
 * @param folder - a Linux or a Windows path.
 * @returns the arguments.
 * @throws when there is a `"` in it; the message is for the user.
 */
function startsIn(folder: string): string[] {
  if (folder.includes('"')) throw new Error(inQuotes(folder))
  return ['--cd', folder]
}

/**
 * The full argv that starts the CLI in WSL. The script first prints a
 * `host_pid` line, before which only the user's profile has printed something, perhaps
 * without a line break at its end; `exec` keeps that pid for the CLI itself.
 * @param target - the WSL side.
 * @param cwd - working directory, as a Linux or a Windows path.
 * @param shell - `login` for the user's interactive PATH, `plain` for none of it.
 * @param args - the CLI's arguments.
 * @param env - further environment of the CLI.
 * @returns argv for the subprocess service.
 * @throws as {@link startsIn} does.
 */
export function wslArgv(
  target: WslTarget, cwd: string, shell: 'login' | 'plain', args: readonly string[], env: Readonly<Record<string, string>> = {},
): string[] {
  return [
    ...intoLinux(target), ...startsIn(cwd), '-e',
    'bash', shell === 'login' ? '-lic' : '-c',
    `printf '\\n{"type":"host_pid","pid":%s}\\n' "$$"; ${exportLines(env)}${keysOf(target)}${shell === 'login' ? '' : withItsFolder(target.claudeBin)}exec ${claudeCommand(target.claudeBin, args)}`,
  ]
}

/**
 * The argv that ends a CLI process left behind in WSL. It acts only on a pid
 * whose command line still names `claude`, asks first, and kills after 2 s.
 * @param choice - which WSL.
 * @param pid - the Linux pid the process printed.
 * @returns argv for the subprocess service.
 */
export function reapArgv(choice: WslChoice, pid: number): string[] {
  const script = `p=${Math.trunc(pid)}; grep -qa claude /proc/$p/cmdline 2>/dev/null || exit 0; kill -TERM $p; `
    + 'for i in 1 2 3 4 5 6 7 8 9 10; do sleep 0.2; [ -d /proc/$p ] || exit 0; done; kill -KILL $p'
  return [...intoLinux(choice), '-e', 'bash', '-c', script]
}

/** The Claude Code in WSL. */
export class WslPlace implements ClaudePlace {
  readonly at: string
  readonly channelMs = SCRIPT_GRACE_MS
  readonly trial = {
    folder: trialFolderForWsl(),
    ask: ['Bash(touch *)'],
    make: (name: string): string => `touch ${name}`,
  } as const
  private readonly options: WslPlaceOptions
  private readonly target: WslTarget

  constructor(options: WslPlaceOptions) {
    this.options = options
    const { wslExe, distro, claudeBin, useOwnKey } = options
    this.at = distro === '' ? 'wsl' : `wsl ${distro}`
    this.target = { wslExe, distro, claudeBin: claudeBin === '' ? INSTALLED : claudeBin, useOwnKey }
  }

  signIn(): string {
    if (this.target.useOwnKey) return KEY_REFUSED
    return 'Claude Code is not logged in. Open a WSL terminal, run "claude" once to log in, then start voice again.'
  }

  /** Nothing else is looked for: WSL says itself what is wrong, and starting it only to ask would take seconds. */
  problem(cwd: string): string | undefined {
    try {
      checkLinux(this.target.distro)
    } catch (error) {
      return (error as NoLinux).message
    }
    return cwd.includes('"') ? inQuotes(cwd) : undefined
  }

  piped({ role, cwd, args, env }: PipedRun): PipedLaunch {
    const shell = role === 'worker' || this.target.useOwnKey ? 'login' : 'plain'
    return { argv: wslArgv(this.target, cwd, shell, args, env), cwd: this.options.hostCwd, env: { ...UTF8, ...this.keys() }, isClaude: false }
  }

  running(): undefined {
    // Claude Code ends its own there, and one that does not is ended by its number.
    return undefined
  }

  async clearUp({ pid, how }: EndedCli): Promise<void> {
    if (how === 'closed') return
    const { subprocess, hostCwd, graceMs } = this.options
    try {
      const reaper = subprocess.spawn({
        argv: reapArgv(this.target, pid),
        cwd: hostCwd,
        stdio: { stdin: 'ignore', stdout: { maxBytes: OUTPUT_CAP }, stderr: { maxBytes: OUTPUT_CAP } },
        graceMs,
      })
      await within(reaper.done.catch(() => undefined), graceMs)
    } catch {
      // The subprocess service refuses a spawn only while it is being torn
      // down; the CLI then ends by itself on its closed pipes.
    }
  }

  version(signal: AbortSignal): Promise<string> {
    return this.asked(['--version'], signal)
  }

  login(signal: AbortSignal): Promise<string> {
    return this.asked(['auth', 'status', '--json'], signal)
  }

  async keyNames(signal: AbortSignal): Promise<string[] | undefined> {
    try {
      const said = saidIn(await this.output(inLogin(NAMES_SCRIPT), PROGRAM_MS, signal)).split('\n')
      if (!said.includes(NAMES_END)) return undefined
      const there = [...said, ...namesBrought()]
      const hasOther = there.some(name => OTHER_PROVIDERS.includes(name))
      return (hasOther ? CLAUDE_SIGN_IN : CLAUDE_KEYS).filter(name => there.includes(name))
    } catch {
      // There is no such Linux, or WSL could not be started.
      return undefined
    }
  }

  async lookUp(id: string, signal: AbortSignal): Promise<ConversationState> {
    try {
      // The login shell knows a configuration folder that the user's profile sets. The script runs in a plain one, without their aliases.
      const printed = await this.output(['bash', '-lic', 'exec bash -c "$0" "$@"', LOOKUP_SCRIPT, 'bash', id], LOOKUP_MS, signal)
      const state = /^conversation (free|held|missing)$/m.exec(printed)?.[1]
      return state === undefined ? 'unknown' : state as ConversationState
    } catch {
      // WSL could not be started, so nothing is known.
      return 'unknown'
    }
  }

  async forget(id: string): Promise<void> {
    await this.output(['bash', '-c', FORGET_SCRIPT, 'bash', id], PROGRAM_MS)
  }

  printHook(text: string): Record<string, unknown> {
    return { type: 'command', command: `printf %s ${shellQuote(text)}` }
  }

  channel(): Launch {
    return { argv: [...intoLinux(this.target), '-e', 'bash', '-c', CHANNEL_SCRIPT], cwd: this.options.hostCwd, env: UTF8 }
  }

  channelSource(): string {
    return CHANNEL_SCRIPT
  }

  mod(dir: string): ModSide {
    return {
      files: modFiles(MOD_FILES),
      writer: ['/bin/sh', '-c', 'exec cat >> "$1"', 'sh', `${dir}/events.jsonl`],
      reader: ['tail', '-n', '+1', '-F', `${dir}/commands.jsonl`],
    }
  }

  terminal(dir: string, run: TerminalRun): TerminalLaunch & { files: SpoolFile[] } {
    const [file = this.target.wslExe, ...distro] = intoLinux(this.target)
    const command = claudeCommand(this.target.claudeBin, terminalArgs({ settings: `${dir}/settings.json`, mod: `${dir}/mod` }, run))
    return {
      file,
      // The interactive login shell gives the CLI the user's PATH, as for `claude -p`.
      args: [...distro, ...startsIn(run.cwd), '-e', 'bash', '-lic', `. ${dir}/launch.sh`],
      cwd: this.options.hostCwd,
      env: this.target.useOwnKey ? { ...this.keys(), WSLENV: [...theirWslEnv(), SCREEN].join(':') } : { WSLENV: SCREEN },
      // `exec` keeps the pid, by which the channel ends the CLI.
      files: [{ path: 'launch.sh', content: `echo $$ > ${dir}/pid\n${exportLines(run.env ?? {})}${keysOf(this.target)}exec ${command}\n` }],
    }
  }

  own(): TerminalLaunch {
    const [file = this.target.wslExe, ...distro] = intoLinux(this.target)
    return {
      file,
      args: [...distro, ...startsIn(this.trial.folder), '-e', 'bash', '-lic', `${keysOf(this.target)}exec ${claudeCommand(this.target.claudeBin, [])}`],
      cwd: this.options.hostCwd,
      env: this.keys(),
    }
  }

  /** The user's own key on Windows, for `wsl.exe`, when it is to be used. */
  private keys(): Record<string, string> {
    return this.target.useOwnKey ? claudeSignInEnv() : {}
  }

  /** What Claude Code prints when it is asked something about itself. */
  private async asked(args: readonly string[], signal: AbortSignal): Promise<string> {
    const { target } = this
    const command = `exec ${claudeCommand(target.claudeBin, args)}`
    if (target.useOwnKey) return saidIn(await this.output(inLogin(command), PROGRAM_MS, signal, this.keys()))
    return this.output(['bash', '-c', `${WITHOUT_KEYS}${withItsFolder(target.claudeBin)}${command}`], PROGRAM_MS, signal)
  }

  /** Run a short program in WSL, none of whose arguments is empty. */
  private async output(argv: readonly string[], timeoutMs: number, signal?: AbortSignal, env: Readonly<Record<string, string>> = {}): Promise<string> {
    const { subprocess, hostCwd, graceMs } = this.options
    return programOutput(
      { argv: [...intoLinux(this.target), '-e', ...argv], cwd: hostCwd, env: { ...UTF8, ...env } },
      { subprocess, timeoutMs, graceMs, maxBytes: OUTPUT_CAP, signal },
    )
  }
}
