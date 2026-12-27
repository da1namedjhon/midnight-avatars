// Stands for the setup on the command line, with the bench instead of the real files. Arguments: the folder, the address of the server, and the
// words of a command. With DIES_AT, such as `rename 2`, it is killed just before it calls that function of `fs/promises` for that many times.
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { readCommand, runCommand } from '../../../server/setup/commands.ts'
import { setupIn } from './bench.mjs'

const [name, times] = (process.env.DIES_AT ?? '').split(' ')
if (name !== '') {
  const real = fs[name]
  let left = Number(times)
  fs[name] = (...args) => {
    left -= 1
    // Windows ends it at once, and nothing of it runs any more.
    if (left === 0) process.kill(process.pid)
    return real(...args)
  }
  syncBuiltinESMExports()
}
const [dir, base, ...words] = process.argv.slice(2)
const say = (line) => { console.log(line) }
process.exitCode = await runCommand(readCommand(words), {
  say, warn: say, show: say, setup: setupIn(dir, base).setup, problem: undefined,
  ask: () => Promise.resolve(undefined), runningAt: () => Promise.resolve(undefined), signal: new AbortController().signal,
})
