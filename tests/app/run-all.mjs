// Runs every check program of the server, of the app and of its setup (verify-*.mjs in tests/server, tests/app and tests/setup), some side by
// side, and says at the end which failed. `npm test` runs this, and then the tests of the page.
//   node tests/app/run-all.mjs [words in the names of the wanted ones]
import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { basename, join } from 'node:path'

const SIDE_BY_SIDE = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 4)))
const wanted = process.argv.slice(2)
const files = ['server', 'app', 'setup'].flatMap((part) => {
  const dir = join(import.meta.dirname, '..', part)
  return readdirSync(dir).filter(name => /^verify-.+\.mjs$/.test(name)).map(name => join(dir, name))
}).filter(file => wanted.length === 0 || wanted.some(word => basename(file).includes(word)))

const failed = []
const queue = [...files]
const work = async () => {
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const started = Date.now()
    const { code, said } = await new Promise((resolve) => {
      const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      let text = ''
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { text += chunk })
      child.on('close', (exitCode) => { resolve({ code: exitCode, said: text }) })
    })
    const summary = said.match(/^.*\d+ (?:checks )?(?:passed|failed).*$/gmi)?.at(-1) ?? 'no summary'
    console.log(`${code === 0 ? 'ok    ' : 'FAILED'} ${basename(file)}: ${summary}, ${Math.round((Date.now() - started) / 1000)} s`)
    if (code !== 0) {
      failed.push(basename(file))
      console.log(said.split('\n').filter(line => !/^\s+(PASS|SKIP) /.test(line)).slice(-60).join('\n'))
    }
  }
}
await Promise.all(Array.from({ length: SIDE_BY_SIDE }, work))
console.log(failed.length === 0 ? `\nall ${files.length} check programs passed` : `\n${failed.length} of ${files.length} failed: ${failed.join(', ')}`)
process.exit(failed.length === 0 ? 0 : 1)
