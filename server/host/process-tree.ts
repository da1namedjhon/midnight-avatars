/**
 * Who started whom: finds, in the list of processes (`windows-processes.ts`), what is to be ended together with a program.
 *
 * ## Which processes belong to a program
 *
 * Windows notes of each process the number of the one that started it, and gives numbers of ended processes to new ones, often
 * within seconds. So a number alone proves nothing. A process is taken for one of the programs only if it was started just when that
 * was, and for something it has started only if it is not older than that.
 *
 * ## What stays
 *
 * Ending a program must never close something the user can see. Claude Code may have opened a page in the browser, an editor or a
 * game, with work in it that is not saved, and when that was not running before, it counts as started by Claude Code. So the
 * program itself is always ended, and of what came from it everything but:
 *
 * - a process with a visible window of its own, and whatever came from that;
 * - the program that has started such a process itself, when it is no shell, and so on upwards. Windows ends what a Node program has
 *   started together with it, and the window would be closed by that. Shells take nothing along, so they are ended, and
 *   so is what has started them;
 * - the host of a console. It ends by itself with the last program in it, and that may be one with a window;
 * - every process of which it is not known whether it has a window.
 *
 * @module host/process-tree
 */

/** One running process. */
export interface ProcessEntry {
  pid: number
  /** Who started it; that one may have ended, and its number may be another's by now. */
  parent: number
  /** When it was started, epoch ms. */
  started: number
  /** The name of its file, such as `node.exe`. */
  name: string
  /** Whether the user can see a window of it, also when that is minimised or on another desktop; undefined when that is not known. */
  hasWindow: boolean | undefined
}

/** A program that was started here, or something that came from one. */
export interface Root {
  /** Just before it was started, epoch ms. */
  asked: number
  /** When it was seen to be there, epoch ms. */
  known: number
  /** It only came from one, and was found in the list. So it stays when it has a window. */
  isFound?: true
}

/** Windows takes the time of a start from a clock that moves in steps of about 16 ms, so it can lie a little off. */
const CLOCK_STEP_MS = 50
/** Programs that start others and do not take them along when they are ended. */
const SHELLS: ReadonlySet<string> = new Set(['cmd.exe', 'powershell.exe', 'pwsh.exe', 'bash.exe', 'sh.exe'])
/** What Windows starts to show or to keep a console. */
const CONSOLE_HOSTS: ReadonlySet<string> = new Set(['conhost.exe', 'openconsole.exe'])

/**
 * Find what is to be ended of some programs.
 * @param roots - the programs, by process id. They may have ended.
 * @param processes - what runs now.
 * @returns the programs that run and what came from them, without what stays; those that were started first in front.
 */
export function leftOf<Entry extends ProcessEntry>(roots: ReadonlyMap<number, Root>, processes: readonly Entry[]): Entry[] {
  const at = new Map(processes.map(entry => [entry.pid, entry]))
  const children = new Map<number, Entry[]>()
  for (const entry of processes) children.set(entry.parent, [...children.get(entry.parent) ?? [], entry])
  /** Add what `pid` has started since `since`, and what came from that. */
  const follow = (pid: number, since: number, into: Map<number, Entry>): void => {
    for (const child of children.get(pid) ?? []) {
      if (child.started < since - CLOCK_STEP_MS || into.has(child.pid)) continue
      into.set(child.pid, child)
      follow(child.pid, child.started, into)
    }
  }

  const found = new Map<number, Entry>()
  /** The programs themselves, which are ended in any case. */
  const own = new Set<number>()
  for (const [pid, { asked, known, isFound }] of roots) {
    const now = at.get(pid)
    if (now !== undefined) {
      // The number may have gone to a program that has nothing to do with this one. Then so have those it started.
      if (now.started < asked - CLOCK_STEP_MS || now.started > known + CLOCK_STEP_MS) continue
      found.set(pid, now)
      if (isFound !== true) own.add(pid)
    }
    follow(pid, asked, found)
  }

  const spared = new Map<number, Entry>()
  for (const entry of found.values()) {
    if (own.has(entry.pid) || entry.hasWindow === false) continue
    spared.set(entry.pid, entry)
    follow(entry.pid, entry.started, spared)
    let starter = found.get(entry.parent)
    while (starter !== undefined && !own.has(starter.pid) && !spared.has(starter.pid) && !SHELLS.has(starter.name.toLowerCase())) {
      spared.set(starter.pid, starter)
      starter = found.get(starter.parent)
    }
  }
  return [...found.values()]
    .filter(({ pid, name }) => own.has(pid) || !(spared.has(pid) || CONSOLE_HOSTS.has(name.toLowerCase())))
    .sort((a, b) => a.started - b.started)
}

/**
 * Have processes that {@link leftOf} has found, and what they start, belong to the programs from now on, also once they have ended.
 * @param roots - the programs, to which they are added. One that is there already stays as it is.
 * @param found - the processes.
 */
export function addFound(roots: Map<number, Root>, found: Iterable<ProcessEntry>): void {
  for (const { pid, started } of found) if (!roots.has(pid)) roots.set(pid, { asked: started, known: started, isFound: true })
}
