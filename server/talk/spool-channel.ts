/**
 * The line beside a terminal on Windows, a program of its own that `terminal-link.ts` starts and talks to; what is said on the line is written there. Nothing
 * imports it.
 *
 * ## The spool folder
 *
 * `temp-folders.ts` says where it lies, why other users cannot enter it, and what becomes of one that is left because the app was killed. The files in it
 * are passed on by looking at them again and again: Windows announces what is added to a file that somebody keeps open only later.
 *
 * ## Permission requests
 *
 * A hook that waits for an answer is ended by Claude Code once the user has decided at the screen. It does not learn of that on Windows, so it is watched here,
 * and `ask-killed` is said for it.
 *
 * ## How it ends
 *
 * When the input ends, Claude Code has to go, with everything it has started. Windows knows no signal that asks a program to end. But the conversation
 * is written to its file as it goes on, so that is as far as it has come when the host closes the terminal. What outlives that has to be found by who started
 * whom, and that line breaks where one in the middle is gone. So the processes are listed first, then the host is told to close the terminal, and what is still
 * there of the list after a moment, or has come from it since, is ended, but nothing that the user can see (`host/process-tree.ts`).
 *
 * @module talk/spool-channel
 */

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { leftOf } from '../host/process-tree.ts'
import type { Root } from '../host/process-tree.ts'
import { endLeft, isRunning, LIST_FIRST_MS, listProcesses } from '../host/windows-processes.ts'
import type { WindowsProcess } from '../host/windows-processes.ts'
import { LineSplitter } from './claude-process.ts'
import { makeSpool } from './temp-folders.ts'

/** How often the files are looked at. */
const POLL_MS = 25
/** How often it is looked whether a hook that waits is still there. */
const HOOK_MS = 200
/** How long Claude Code has to end once its terminal is closed. */
const END_MS = 2000
/** How often the folder is tried to be removed, and how long in between: a program that has just ended can still have a file of it. */
const REMOVALS = 20
const REMOVAL_MS = 100

/** Passes on whole lines of a file, from its beginning and then as they are added. */
class Follower {
  private readonly file: number
  private readonly onLine: (line: string) => void
  private readonly chunk = Buffer.alloc(65_536)
  private position = 0
  private rest: Buffer[] = []

  constructor(path: string, onLine: (line: string) => void) {
    writeFileSync(path, '')
    this.file = openSync(path, 'r')
    this.onLine = onLine
  }

  /** Pass on what has come since the last time. */
  look(): void {
    for (let size = this.read(); size > 0; size = this.read()) {
      this.position += size
      let from = 0
      for (let at = this.chunk.indexOf(10); at !== -1 && at < size; at = this.chunk.indexOf(10, from)) {
        this.onLine(Buffer.concat([...this.rest, this.chunk.subarray(from, at)]).toString('utf8'))
        this.rest = []
        from = at + 1
      }
      if (from < size) this.rest.push(Buffer.from(this.chunk.subarray(from, size)))
    }
  }

  close(): void {
    closeSync(this.file)
  }

  private read(): number {
    return readSync(this.file, this.chunk, 0, this.chunk.length, this.position)
  }
}

/** Say something to the host. */
function say(line: Record<string, unknown>, to: Writable = process.stdout): void {
  to.write(`${JSON.stringify(line)}\n`)
}

const spool = makeSpool()

/** Permission requests that wait for an answer. */
const waiting = new Set<string>()
/** When the terminal was asked for, epoch ms. */
let started = Date.now()

// The host may be gone. Its end of the input says so as well, and that is what counts.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined)
writeFileSync(join(spool, 'commands.jsonl'), '')
const events = new Follower(join(spool, 'events.jsonl'), (line) => { process.stdout.write(`${line}\n`) })
const asks = new Follower(join(spool, 'asks.jsonl'), (line) => {
  const [, type, id = ''] = /^\{"t":\d+,"type":"(ask|ask-answered)","askId":"([\d.]+)"/.exec(line) ?? []
  if (type === 'ask') waiting.add(id)
  else if (type === 'ask-answered') waiting.delete(id)
  process.stderr.write(`${line}\n`)
})
const following = setInterval(() => {
  events.look()
  asks.look()
}, POLL_MS)
const watching = setInterval(() => {
  // Its id ends with its process id.
  const gone = [...waiting].filter(id => !isRunning(Number(id.split('.')[1])))
  if (gone.length === 0) return
  // It may have been answered in its last moment.
  asks.look()
  for (const id of gone) {
    if (!waiting.delete(id)) continue
    rmSync(join(spool, `ask.${id}`), { force: true })
    say({ t: Date.now(), type: 'ask-killed', askId: id }, process.stderr)
  }
}, HOOK_MS)

/** Do what a line says. */
function follow(line: string): void {
  const [word = '', name = ''] = line.split(' ', 2)
  const body = line.slice(word.length + name.length + 2)
  switch (word) {
    case 'CMD':
      appendFileSync(join(spool, 'commands.jsonl'), `${line.slice(4)}\n`)
      break
    case 'ANSWER': {
      if (!/^[\d.]+$/.test(name) || !existsSync(join(spool, `ask.${name}`))) break
      const answer = join(spool, `answer.${name}`)
      writeFileSync(`${answer}.t`, body)
      renameSync(`${answer}.t`, answer)
      break
    }
    case 'FILE': {
      const path = resolve(spool, name)
      if (!path.startsWith(spool + sep)) break
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, Buffer.from(body, 'base64'))
      break
    }
    case 'READY':
      started = Date.now()
      say({ type: 'ready' })
      break
    default:
  }
}

/** What runs of this Claude Code: the one that was started with this folder, or that has said so itself, and what came from it. */
function ofClaude(running: readonly WindowsProcess[]): Map<number, Root> {
  const mod = join(spool, 'mod').toLowerCase()
  const roots = new Map<number, Root>()
  for (const { pid, started: at, command, hasWindow } of running) {
    // Claude Code and the hooks of the mod have no window here. An editor with a file of this folder is no part of them.
    if (command.toLowerCase().includes(mod) && hasWindow !== true) roots.set(pid, { asked: at, known: at })
  }
  try {
    const path = join(spool, 'pid')
    const pid = Number(readFileSync(path, 'utf8'))
    // It was running when it wrote that.
    if (pid > 0 && !roots.has(pid)) roots.set(pid, { asked: started, known: statSync(path).mtimeMs })
  } catch {
    // It has not come so far as to load the mod.
  }
  roots.delete(process.pid)
  const all = leftOf(roots, running)
  return new Map(all.map(({ pid, started: at }) => [pid, roots.get(pid) ?? { asked: at, known: at, isFound: true }]))
}

/** End Claude Code and all that came from it. */
async function endClaude(): Promise<void> {
  const listed = listProcesses()
  const before = ofClaude(await Promise.race([listed, sleep(LIST_FIRST_MS, [], { ref: false })]))
  say({ type: 'release' })
  // The list came too late for that, but not for what is left now.
  const roots = before.size > 0 ? before : ofClaude(await listed)
  if (roots.size === 0) return
  const known = [...roots.keys()]
  const deadline = Date.now() + END_MS
  while (known.some(isRunning) && Date.now() < deadline) await sleep(POLL_MS)
  await endLeft(roots)
}

say({ type: 'spool', dir: spool })
const lines = new LineSplitter()
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) for (const line of lines.push(chunk as string)) follow(line)

clearInterval(following)
clearInterval(watching)
await endClaude()
events.close()
asks.close()
for (let tried = 0; tried < REMOVALS; tried += 1) {
  try {
    rmSync(spool, { recursive: true, force: true })
    break
  } catch {
    await sleep(REMOVAL_MS)
  }
}
