/**
 * What runs beside the app and outlives it for a moment: a program of its own that ends what the app has started, when the app
 * is gone without having done that itself. `guard.ts` starts it; nothing imports it.
 *
 * Windows ends the programs that the app started itself together with the app, but not what those have started: when the app is
 * killed, a program that Claude Code runs would go on for ever, with nobody left who knows of it. So the app tells this process
 * of each program it starts and of each that has ended. When its input closes without a farewell, the app is gone, and it looks
 * through the list of processes for what comes from those programs, and ends it.
 *
 * It finds them by who started whom, as Windows notes it, and by when, and it leaves alone what has a window that the user can see
 * (`host/process-tree.ts`). A process whose own starter has ended before is not found: Windows then names a process that does not
 * exist any more. That is how a program detaches itself, and it also happens to what a shell has started, when that shell
 * ended together with the app.
 *
 * Its input has one message a line: `+<process id> <asked> <known>` for a program, with the times of `Root` in
 * `host/process-tree.ts`, `*` in the place of `+` for something that has come from one, `-<process id>` for one that has ended,
 * and `.` as the farewell.
 *
 * @module app/guard-process
 */

import '../host/own-code.ts'
import { createInterface } from 'node:readline'
import type { Root } from '../host/process-tree.ts'
import { endLeft } from '../host/windows-processes.ts'

/** The programs the app has running, by process id. */
const running = new Map<number, Root>()
let isFarewell = false

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const [, sign, pid = '', asked = '', known = ''] = /^([+*\-.])(\d*)(?: (\d+) (\d+))?$/.exec(line) ?? []
  if (sign === '+' || sign === '*') running.set(Number(pid), { asked: Number(asked), known: Number(known), ...sign === '*' ? { isFound: true } : {} })
  else if (sign === '-') running.delete(Number(pid))
  else if (sign === '.') isFarewell = true
})
await new Promise((resolve) => {
  lines.on('close', resolve)
  process.stdin.on('error', resolve).on('close', resolve)
})

if (!isFarewell && running.size > 0) await endLeft(running)
process.exit()
