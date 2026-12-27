/**
 * PermissionRequest hook of the voice agent's session on Windows, the same as `ask.sh` in WSL: reports the request to the host,
 * then waits for the host's answer. The dialog on screen stays usable meanwhile. Printing `{}` decides nothing and leaves
 * the dialog to the user.
 *
 * The spool folder is the one this mod was copied into. `ask.<id>` exists for as long as the request waits; the host answers
 * only while it does. Requests of several sub-agents can wait at once: each writes its line to `asks.jsonl` in one piece at the
 * end of the file, which Windows does not mix.
 *
 * Claude Code ends this process when the user has decided at the screen. On Windows a process does not learn of that, so the
 * host has to see it: the id ends with this process's own.
 */
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

/** How often it is looked for the answer. */
const POLL_MS = 50

const spool = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const id = `${Date.now()}${String(process.hrtime.bigint() % 1_000_000n).padStart(6, '0')}.${process.pid}`
const waits = join(spool, `ask.${id}`)
const answer = join(spool, `answer.${id}`)

/** Write a line for the host; `more` is the rest of the object, as JSON. */
function note(type, more = '') {
  appendFileSync(join(spool, 'asks.jsonl'), `{"t":${Date.now()},"type":"${type}","askId":"${id}"${more}}\n`)
}

const pieces = []
for await (const piece of process.stdin) pieces.push(piece)
const request = Buffer.concat(pieces).toString('utf8').replace(/[\r\n]+/g, '')

if (!existsSync(join(spool, 'asks.jsonl'))) process.exit()
writeFileSync(waits, '')
note('ask', `,"request":${request}`)
while (!existsSync(answer)) {
  // The host is gone and its folder with it.
  if (!existsSync(waits)) process.exit()
  await sleep(POLL_MS)
}
const output = readFileSync(answer, 'utf8')
rmSync(waits, { force: true })
note('ask-answered')
rmSync(answer, { force: true })
process.stdout.write(output)
