// Runs the suites of the talk once more, for a Claude Code that runs in WSL. By themselves they are for the one on Windows; see `claude-way.mjs`.
// WSL is not needed for that, because all programs are fakes there.
import { spawn } from 'node:child_process'
import { join } from 'node:path'

const queue = ['agent', 'approval', 'terminal', 'trust', 'secrets', 'two', 'three', 'tell', 'memory'].map(name => `verify-voice-${name}.mjs`)
const SIDE_BY_SIDE = 3
const failed = []

/** Run one, and pass on what it says of its failures. */
const run = suite => new Promise((resolve) => {
  const child = spawn(process.execPath, [...process.execArgv, join(import.meta.dirname, suite), 'wsl'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk) => { said += chunk })
  child.on('close', (code) => {
    if (code !== 0) failed.push(suite)
    console.log(`${code === 0 ? '  PASS' : '  FAIL'}  ${suite}: ${said.trim().split('\n').at(-1)}`)
    if (code !== 0) console.log(said.split('\n').filter(line => !/^\s+PASS /.test(line)).join('\n'))
    resolve()
  })
})
const work = async () => { for (let suite = queue.shift(); suite !== undefined; suite = queue.shift()) await run(suite) }
const all = queue.length
await Promise.all(Array.from({ length: SIDE_BY_SIDE }, work))
console.log(`\n${all - failed.length} passed, ${failed.length} failed`)
process.exit(failed.length === 0 ? 0 : 1)
