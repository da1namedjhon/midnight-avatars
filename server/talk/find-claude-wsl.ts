/**
 * Finds the Claude Code that is installed in a Linux inside Windows. For the one on Windows there is `find-claude.ts`.
 *
 * It starts that Linux when it does not run, which can take about 15 seconds, so nobody should have to wait for it. It is looked for in this order:
 *
 * 1. where it was the last time;
 * 2. where Anthropic's installer puts it, `~/.local/bin/claude`;
 * 3. the search path of the user's interactive login shell, because nvm and its kin are set up in `.bashrc`.
 *
 * ## What counts
 *
 * Only a program of that Linux itself, by its whole path. Its search path has that of Windows in it too, so a `claude` under `/mnt/` is the one on
 * Windows, seen from there. And the one that the extension of VS Code carries inside itself is no installation: it goes and comes with the extension.
 *
 * ## What is not believed
 *
 * The user's profile can print anything, so the script marks its own line, and nothing else is read. What it names is looked at once more
 * ({@link isLinuxProgram}) before anybody uses it, and in a command line it is always quoted. Aliases and functions do not count.
 *
 * @module talk/find-claude-wsl
 */

import { isOwnLinux } from '../host/places.ts'
import type { SubprocessRuntime } from '../host/platform.ts'
import { programOutput } from './claude-process.ts'
import { UTF8 } from './place-wsl.ts'
import { wslCommand } from './wsl-command.ts'
import type { WslChoice } from './wsl-command.ts'

/** What was found in a Linux. */
export type InLinux =
  /** Its whole path there. */
  | { is: 'there'; bin: string }
  /** There is none; `isInEditor` when only the extension of VS Code has one. */
  | { is: 'missing'; isInEditor: boolean }
  /** The Linux gave no answer, or not in time. */
  | { is: 'unknown' }

/** What the search needs. */
export interface LinuxSearch extends WslChoice {
  subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Windows-side working directory of `wsl.exe`; any existing directory. */
  hostCwd: string
  graceMs: number
  /** Where it was the last time. */
  known?: string | undefined
  /** How long it may take, the start of WSL included. */
  timeoutMs?: number
}

/** How long the user's profile may take, in seconds. An interactive shell does not listen to a polite signal. */
const PROFILE_S = 12
/** WSL takes up to 15 s to start. The profile is ended by the script itself before that is over, so nothing of it is left in Linux. */
const SEARCH_MS = 30_000
/** The most bytes kept of what is printed. The line of the script is the last one. */
const OUTPUT_CAP = 4096

/**
 * Prints `claude-code` and what was found. Its first argument is where it was the last time. With `login` instead, it is what runs in the user's
 * login shell: a plain one, which has the search path of that and none of its aliases.
 */
export const SEARCH_SCRIPT = `say() { printf '\\nclaude-code %s\\n' "$*"; exit; }
own() {
  case $1 in /mnt/*|*[[:cntrl:]\\"]*) return 1 ;; /*) ;; *) return 1 ;; esac
  [ -f "$1" ] && [ -x "$1" ] || return 1
  case $(readlink -f -- "$1") in ''|/mnt/*|*/anthropic.claude-code-*) return 1 ;; esac
  # A drive of Windows that the user has somewhere else.
  case $(stat -L -f -c %T -- "$1" 2>/dev/null) in v9fs|drvfs) return 1 ;; esac
}
if [ "$1" != login ]; then
  own "$1" && say there "$1"
  own "$HOME/.local/bin/claude" && say there "$HOME/.local/bin/claude"
  exec timeout -s KILL ${PROFILE_S} bash -lic 'exec bash -c "$0" bash login' "$BASH_EXECUTION_STRING"
fi
while IFS= read -r found; do own "$found" && say there "$found"; done < <(type -aP claude)
for d in "$HOME"/.vscode-server*/extensions/anthropic.claude-code-*; do [ -d "$d" ] && say editor; done
say missing`

/**
 * Look whether a text can be the path of a program in Linux, as the search gives it and as it is kept.
 * @param path - any text.
 * @returns whether it is a whole path, not on a drive of Windows, and has no letter in it that `wsl.exe` or a line of text trips over.
 */
export const isLinuxProgram = (path: string): boolean => /^\/[^\p{Cc}"]{1,1000}$/u.test(path) && !path.startsWith('/mnt/')

/**
 * Look for Claude Code in one Linux. Nothing is changed in there, and Claude Code is not started.
 * @param search - which, and what runs programs.
 * @param signal - ends it.
 * @returns what was found; it never rejects.
 */
export async function findClaudeInWsl({ subprocess, hostCwd, graceMs, known, timeoutMs = SEARCH_MS, ...choice }: LinuxSearch, signal: AbortSignal): Promise<InLinux> {
  // The one of the app has none, and is not to be started for this.
  if (isOwnLinux(choice.distro)) return { is: 'missing', isInEditor: false }
  let printed: string
  try {
    // `wsl.exe` refuses an empty argument, so one that is not known is left out.
    const argv = [...wslCommand(choice), '-e', 'bash', '-c', SEARCH_SCRIPT, 'bash', ...known === undefined ? [] : [known]]
    printed = await programOutput({ argv, cwd: hostCwd, env: UTF8 }, { subprocess, timeoutMs, graceMs, maxBytes: OUTPUT_CAP, signal })
  } catch {
    return { is: 'unknown' }
  }
  // The script says it after everything the profile has said.
  const [, says, bin = ''] = [...printed.matchAll(/^claude-code (there|editor|missing)(?: (.+))?$/gm)].at(-1) ?? []
  if (says === undefined) return { is: 'unknown' }
  if (says === 'there') return isLinuxProgram(bin) ? { is: 'there', bin } : { is: 'unknown' }
  return { is: 'missing', isInEditor: says === 'editor' }
}
