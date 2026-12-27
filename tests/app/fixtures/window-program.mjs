// Runs in a window that the setup has opened: writes down what it has got there, waits if it is told to, and ends. Arguments: the file for that, the
// exit code, and any others.
import { renameSync, writeFileSync } from 'node:fs'
import { isatty } from 'node:tty'

const [file, code, ...others] = process.argv.slice(2)
const found = { others, terminals: [0, 1, 2].map(isatty), folder: process.cwd(), word: process.env.CHECK_WORD ?? null, window: process.ppid, columns: process.stdout.columns > 0 }
writeFileSync(`${file}.new`, JSON.stringify(found))
renameSync(`${file}.new`, file)
process.exitCode = Number(code)
