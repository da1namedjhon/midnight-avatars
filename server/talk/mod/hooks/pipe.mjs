/**
 * The mod's two pipes to the spool folder on Windows, where there are no small programs for that. `register.js` has Claude Code
 * start it, once for each, with the Node that runs the app:
 *
 * - `pipe.mjs write <file>` writes what it reads to the end of the file, until its input ends;
 * - `pipe.mjs read <file>` prints the file from its beginning and then whatever is added to it, until Claude Code is gone.
 *
 * The first one notes Claude Code's process id beside its file, by which the host sees to it that nothing of it stays.
 */
import { closeSync, openSync, readSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** How often the file is looked at. Windows announces what is added to a file that somebody keeps open only later, so waiting for that would not do. */
const POLL_MS = 25
/** How often it is looked whether Claude Code still runs. */
const PARENT_MS = 1000

const [way, path] = process.argv.slice(2)
const parent = process.ppid

function isParentThere() {
  try {
    process.kill(parent, 0)
    return true
  } catch {
    return false
  }
}

async function write() {
  writeFileSync(join(dirname(path), 'pid'), String(parent))
  const file = openSync(path, 'a')
  for await (const chunk of process.stdin) for (let at = 0; at < chunk.length;) at += writeSync(file, chunk, at)
  closeSync(file)
}

async function read() {
  const file = openSync(path, 'r')
  const chunk = Buffer.alloc(65_536)
  let position = 0
  let lookedAt = Date.now()
  for (;;) {
    const size = readSync(file, chunk, 0, chunk.length, position)
    if (size > 0) {
      position += size
      // A copy, because the next piece is read into the same place.
      if (!process.stdout.write(Buffer.from(chunk.subarray(0, size)))) await new Promise((resolve) => { process.stdout.once('drain', resolve) })
      continue
    }
    if (Date.now() - lookedAt > PARENT_MS) {
      // The file is gone when the host has cleared up.
      if (!isParentThere() || statSync(path, { throwIfNoEntry: false }) === undefined) return
      lookedAt = Date.now()
    }
    await sleep(POLL_MS)
  }
}

// Nobody reads any more: Claude Code is gone.
process.stdout.on('error', () => { process.exit() })
await (way === 'write' ? write() : read())
process.exit()
