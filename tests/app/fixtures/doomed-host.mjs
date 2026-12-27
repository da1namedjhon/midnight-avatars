// Stands for an app that is ended in the middle of its work: starts programs in both ways, a tree behind pipes and one in a terminal,
// each also with a window among what it has started, and writes down which. Arguments: how it ends (`waits` to be killed, `throws`, `exits`), the stand-in, a folder for the process ids.
import { join } from 'node:path'
import { Programs } from '../../../server/app/programs.ts'
import { treeEndingTerminals } from '../../../server/app/terminals.ts'
import { mixedIn, pidsIn } from './processes.mjs'

const [ending, standIn, dir] = process.argv.slice(2)
const programs = new Programs((message) => { console.error(message) })
process.on('exit', () => { programs.closeNow() })
const stdio = { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 1000 } }
programs.spawn({ argv: [standIn, 'tree', '3', join(dir, 'piped')], cwd: dir, stdio, graceMs: 500 })
programs.spawn({ argv: [standIn, 'loner', join(dir, 'loner')], cwd: dir, stdio, graceMs: 500 })
programs.spawn({ argv: [standIn, 'mixed', join(dir, 'mixed-piped')], cwd: dir, stdio, graceMs: 500 })
const terminals = treeEndingTerminals(programs)
for (const words of [['tree', '3', join(dir, 'terminal')], ['mixed', join(dir, 'mixed-terminal')]]) terminals.spawn(standIn, words, { name: 'xterm-256color', rows: 30, cols: 100, cwd: dir, env: { ...process.env } })
await Promise.all([pidsIn(join(dir, 'piped'), 3), pidsIn(join(dir, 'terminal'), 3), pidsIn(join(dir, 'loner'), 1), mixedIn(join(dir, 'mixed-piped')), mixedIn(join(dir, 'mixed-terminal'))])
// The number of a terminal's program is asked for in steps.
await new Promise((resolve) => { setTimeout(resolve, 300) })
console.log('ready')
if (ending === 'throws') throw new Error('a fault in the app')
if (ending === 'exits') process.exit(5)
setTimeout(() => { process.exit(9) }, 60_000)
