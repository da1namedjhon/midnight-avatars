/**
 * The processes of this PC: what runs, who started it, whether the user can see a window of it; and the end of what is to go.
 *
 * Node cannot list processes, and Windows has no small program left that names who started whom. So Windows' own PowerShell is
 * asked, with a fixed command that no text of anybody's becomes part of. It takes half a second to a second.
 *
 * What of that is ended, and what never is, is said in `process-tree.ts`. Everything that ends more than a single process goes
 * through {@link endLeft}: the app for its programs, the guard when the app was killed, and the talk for its Claude Code.
 *
 * ## Windows
 *
 * PowerShell can name the main window of a process, but knows none of a program that draws its window without a place in the task bar, and none of
 * one that runs in Windows' newer terminal. So all windows are gone through, and one counts when it is shown, also minimised or on another desktop, and has a
 * size. The newer terminal gives each program in it a window without a size, which is shown as long as the terminal shows the program. Where
 * a PC does not let PowerShell do that, the main windows have to do.
 *
 * ## Command lines
 *
 * The command line of a process can have a secret in it. So only those with `claude` in them are read, and none is kept or logged.
 *
 * @module host/windows-processes
 */

import { execFile, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { scrubbedParentEnv } from './platform.ts'
import { addFound, leftOf } from './process-tree.ts'
import type { ProcessEntry, Root } from './process-tree.ts'

/** One running process. `started` is in epoch ms. */
export interface WindowsProcess extends ProcessEntry {
  /** When it was started, in steps of 100 ns since 1601, in UTC. */
  fileTime: bigint
  /** The same since the year 1, in local time. */
  ticks: bigint
  /** Its command line if that has `claude` in it, with every line break as a space; otherwise empty. */
  command: string
}

/** How long the list may take on a slow PC. */
export const LIST_MS = 15_000
/** How long the end of a program may wait for the list. */
export const LIST_FIRST_MS = 3000
/** Room for the list. */
const LIST_BYTES = 8 * 1024 * 1024
/** How often it is looked for what is left, because a program that is being ended may have started another one meanwhile. */
const ROUNDS = 4
/** Steps of 100 ns from 1601 to 1970. */
const EPOCH = 116_444_736_000_000_000n

/** Gives the ids of the processes with a window that is shown, in C#. */
const WINDOWS = `
delegate bool Each(IntPtr window, IntPtr more);
[DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
[DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, [Out] int[] edges);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
public static List<uint> Shown() {
  List<uint> shown = new List<uint>();
  EnumWindows(delegate(IntPtr window, IntPtr more) {
    if (!IsWindowVisible(window)) return true;
    int[] edges = new int[4];
    GetWindowRect(window, edges);
    StringBuilder name = new StringBuilder(64);
    GetClassName(window, name, 64);
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    if (edges[2] > edges[0] && edges[3] > edges[1] || name.ToString() == "PseudoConsoleWindow") shown.Add(pid);
    return true;
  }, IntPtr.Zero);
  return shown;
}`

/** One line for each process: its number, who started it, when in both forms, whether it has a window, its name, and its command line. */
const LIST = '[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; '
  + '$all = Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, CreationDate, Name, CommandLine; '
  // After the processes: a window that has come meanwhile counts.
  + '$shown = @{}; $isKnown = 1; '
  + `try { Add-Type -Namespace Screen -Name Windows -UsingNamespace System.Text, System.Collections.Generic -MemberDefinition '${WINDOWS}' -ErrorAction Stop; `
  + 'foreach ($id in [Screen.Windows]::Shown()) { $shown[$id] = 1 } } '
  + 'catch { try { foreach ($one in Get-Process -ErrorAction Stop) { if ($one.MainWindowHandle -ne 0) { $shown[[uint32]$one.Id] = 1 } } } catch { $isKnown = 0 } }; '
  + 'foreach ($one in $all) { if ($one.CreationDate) { '
  + '$window = if ($shown.ContainsKey($one.ProcessId)) { 1 } elseif ($isKnown) { 0 } else { \'\' }; '
  + '$command = if ($one.CommandLine -like \'*claude*\') { $one.CommandLine -replace \'\\s\', \' \' } else { \'\' }; '
  + '\'{0}|{1}|{2}|{3}|{4}|{5}|{6}\' -f $one.ProcessId, $one.ParentProcessId, $one.CreationDate.ToFileTimeUtc(), $one.CreationDate.Ticks, $window, $one.Name, $command } }'

/** Windows' own, whatever lies in the search path. */
const powershell = (): string => join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const LIST_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', LIST]
const listOptions = (timeout: number) => ({ windowsHide: true, timeout, maxBuffer: LIST_BYTES, env: scrubbedParentEnv() })

/**
 * Read what PowerShell printed.
 * @param text - its output; other lines are skipped.
 * @returns the processes; none when Windows gave no list.
 */
export function parseList(text: string): WindowsProcess[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const [, pid, parent, fileTime, ticks, window, name, command] = /^(\d+)\|(\d+)\|(\d+)\|(\d+)\|([01]?)\|([^|]*)\|(.*)$/.exec(line) ?? []
    if (pid === undefined || fileTime === undefined || ticks === undefined || name === undefined || command === undefined) return []
    return [{
      pid: Number(pid),
      parent: Number(parent),
      fileTime: BigInt(fileTime),
      ticks: BigInt(ticks),
      started: Number((BigInt(fileTime) - EPOCH) / 10_000n),
      hasWindow: window === '' ? undefined : window === '1',
      name,
      command,
    }]
  })
}

/**
 * Look what runs now.
 * @param timeoutMs - how long that may take.
 * @param signal - gives it up.
 * @returns the processes; none when Windows does not say so in time. It never rejects.
 */
export function listProcesses(timeoutMs = LIST_MS, signal?: AbortSignal): Promise<WindowsProcess[]> {
  return new Promise((resolve) => {
    execFile(powershell(), LIST_ARGS, { ...listOptions(timeoutMs), ...signal === undefined ? {} : { signal } }, (error, stdout) => {
      // One that was stopped in the middle would lack some, and whose starter is not there belongs to nobody.
      resolve(error === null ? parseList(stdout) : [])
    })
  })
}

/** The same in the last moment of the app, when nothing can be waited for any more. */
export function listProcessesNow(timeoutMs: number): WindowsProcess[] {
  const { status, stdout } = spawnSync(powershell(), LIST_ARGS, { ...listOptions(timeoutMs), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  return status === 0 ? parseList(stdout) : []
}

/**
 * Take a command line apart as Windows programs do.
 * @param line - the command line.
 * @returns the program and its arguments.
 */
export function splitCommand(line: string): string[] {
  const words: string[] = []
  let word: string | undefined
  let isQuoted = false
  for (let at = 0; at < line.length; at += 1) {
    const [slashes] = /^\\*/.exec(line.slice(at, at + 512)) as RegExpExecArray
    if (slashes !== '') {
      at += slashes.length
      const isBeforeQuote = line[at] === '"'
      word = (word ?? '') + (isBeforeQuote ? slashes.slice(0, slashes.length >> 1) : slashes)
      if (isBeforeQuote && slashes.length % 2 === 1) {
        word += '"'
        continue
      }
    }
    const char = line[at]
    if (char === undefined) break
    if (char === '"') {
      // Two in a quoted part are one that is meant.
      if (isQuoted && line[at + 1] === '"') {
        word = `${word ?? ''}"`
        at += 1
      } else isQuoted = !isQuoted
      word ??= ''
    } else if ((char === ' ' || char === '\t') && !isQuoted) {
      if (word !== undefined) words.push(word)
      word = undefined
    } else word = (word ?? '') + char
  }
  return word === undefined ? words : [...words, word]
}

/**
 * Whether a process is there.
 * @param pid - its number, which may be another's by now.
 * @returns true when there is one with it.
 */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    // One that belongs to somebody else is there all the same.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * End processes at once; Windows has no way to ask one without a window.
 * @param processes - which.
 */
export function endAll(processes: Iterable<Pick<ProcessEntry, 'pid'>>): void {
  for (const { pid } of processes) {
    try {
      process.kill(pid)
    } catch {
      // Gone by itself, or not ours to end.
    }
  }
}

/**
 * End what is left of some programs and of what came from them, without what the user can see.
 * @param roots - the programs. What is found is added to them.
 * @returns true when nothing is left, false when that could not be learned.
 */
export async function endLeft(roots: Map<number, Root>): Promise<boolean> {
  for (let round = 0; round < ROUNDS; round += 1) {
    const running = await listProcesses()
    if (running.length === 0) return false
    const left = leftOf(roots, running)
    if (left.length === 0) return true
    endAll(left)
    addFound(roots, left)
    // Windows takes a moment to have them gone.
    await sleep(50)
  }
  return false
}
