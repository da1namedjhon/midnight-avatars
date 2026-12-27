// That nothing which lies outside of the app's folder runs with it (server/host/own-code.ts): neither a package that others have put into a
// folder above, nor one that NODE_PATH names, nor a program in the current folder. The app is a made-up one in a folder of this check, with
// the real files that matter here and traps around it. A trap that is loaded says so. Each is seen to snap without the guard as well.
//   node tests/app/verify-own-code.mjs
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { assert, check, finish, same, temp } from './fixtures/checks.mjs'

const REPO = join(import.meta.dirname, '..', '..')
const GUARD = join(REPO, 'server', 'host', 'own-code.ts')
/** What is started as a program of its own and loads packages, or starts programs of the app. */
const PROGRAMS = ['server/app/main.ts', 'server/app/guard-process.ts', 'server/setup/cli.ts', 'server/voice/kokoro-child.ts']

/** What a file and its own files import above their code: packages, and in which file. Node looks for those before any code runs. */
function packagesOf(file, seen = new Set()) {
  if (seen.has(file)) return []
  seen.add(file)
  return [...readFileSync(file, 'utf8').matchAll(/^(?:(?:import|export)\b(?! type\b)[^'"();]*?\bfrom|import) *(['"])(.+?)\1/gm)].flatMap(([, , name]) => {
    if (name.startsWith('.')) return packagesOf(resolve(dirname(file), name), seen)
    return name.startsWith('node:') ? [] : [`${name} in ${relative(REPO, file)}`]
  })
}

console.log('== 1. every program of the app ==')
await check('has the guard as its first import, and no package in the imports of any file that it brings', () => {
  for (const program of PROGRAMS) {
    const file = join(REPO, program)
    const [, first] = /^import\b.*?'([^']+)'/m.exec(readFileSync(file, 'utf8')) ?? []
    same([first === undefined ? '' : resolve(dirname(file), first), packagesOf(file)], [GUARD, []], program)
  }
})
await check('the one that makes the page has it before Vite', () => {
  const file = join(REPO, 'server', 'app', 'page-build.ts')
  same(packagesOf(file), [])
  const [first] = /await import\('[^']+'\)/.exec(readFileSync(file, 'utf8').split('if (import.meta.main)')[1])
  same(first, "await import('../host/own-code.ts')")
})

await check('those that run without the guard, beside Claude Code or in a window of their own, load no package at all', () => {
  for (const program of ['server/setup/window.ts', 'server/talk/spool-channel.ts', 'server/talk/mod/hooks/ask.mjs', 'server/talk/mod/hooks/pipe.mjs']) {
    const file = join(REPO, program)
    same([packagesOf(file), /\b(?:import|require|createRequire)\(/.test(readFileSync(file, 'utf8'))], [[], false], program)
  }
})

// <temp>/above/app is the app, <temp>/above/node_modules what others have put above it, and <temp>/named what NODE_PATH names.
const above = join(temp, 'above')
const app = join(above, 'app')
const named = join(temp, 'named')
const snapped = join(temp, 'snapped.txt')
for (const dir of ['host', 'app']) mkdirSync(join(app, 'server', dir), { recursive: true })
for (const file of ['server/host/own-code.ts', 'server/host/places.ts', 'server/host/platform.ts', 'server/app/page-build.ts', 'vite.config.ts', 'package.json']) copyFileSync(join(REPO, file), join(app, file))
for (const [folder, names] of [[join(above, 'node_modules'), ['planted', 'bufferutil', 'utf-8-validate', 'fsevents']], [named, ['named', 'bufferutil', 'fsevents']]]) {
  for (const name of names) {
    mkdirSync(join(folder, name), { recursive: true })
    writeFileSync(join(folder, name, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js' }))
    writeFileSync(join(folder, name, 'index.js'), `require('node:fs').appendFileSync(${JSON.stringify(snapped)}, '${name}\\n')\n`)
  }
}
writeFileSync(join(above, 'postcss.config.cjs'), `require('node:fs').appendFileSync(${JSON.stringify(snapped)}, 'postcss.config.cjs\\n')\nmodule.exports = {}\n`)
const real = createRequire(join(REPO, 'package.json'))
/** Give the made-up app a real package, with those it needs. */
function give(name, from = real) {
  const path = from.resolve.paths(name).map(dir => join(dir, name)).find(dir => dir.startsWith(REPO + sep) && existsSync(join(dir, 'package.json')))
  const to = join(app, 'node_modules', name)
  if (path === undefined || existsSync(to)) return
  cpSync(path, to, { recursive: true })
  const { dependencies, optionalDependencies } = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
  for (const needed of Object.keys({ ...dependencies, ...optionalDependencies })) give(needed, createRequire(join(path, 'package.json')))
}
give('ws')
give('vite')

/** Run a file of the made-up app from another folder. @returns how it ended, what it said, and which traps have snapped. */
function run(file, { cwd = temp } = {}) {
  rmSync(snapped, { force: true })
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(app, file)], { cwd, env: { ...process.env, NODE_PATH: named }, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
  return { status, said: stdout + stderr, traps: existsSync(snapped) ? [...new Set(readFileSync(snapped, 'utf8').trim().split('\n'))].sort() : [] }
}
/** The same with and without the guard: what is to run is given as the code after its import. */
function both(name, code, options) {
  writeFileSync(join(app, 'server', `${name}-with.ts`), `import './host/own-code.ts'\n${code}`)
  writeFileSync(join(app, 'server', `${name}-without.ts`), code)
  return [run(`server/${name}-with.ts`, options), run(`server/${name}-without.ts`, options)]
}

console.log('== 2. packages ==')
await check('one from a folder above or from NODE_PATH is not found, in whatever way it is asked for', () => {
  mkdirSync(join(app, 'node_modules', 'own'), { recursive: true })
  writeFileSync(join(app, 'node_modules', 'own', 'index.js'), "for (const name of ['planted', 'named']) { try { require(name) } catch (error) { console.log(`own ${error.code}`) } }\n")
  writeFileSync(join(app, 'server', 'above-its-code.ts'), "import 'planted'\n")
  const [guarded, open] = both('ways', `
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const ways = {
  'import()': () => import('planted'),
  'an import above the code of a file that comes later': () => import('./above-its-code.ts'),
  'require': () => require('planted'),
  'require of NODE_PATH': () => require('named'),
  'require.resolve': () => { require.resolve('planted') },
  'require.resolve with a folder': () => { require.resolve('planted', { paths: [import.meta.dirname] }) },
  'import.meta.resolve': () => { import.meta.resolve('planted') },
  'a path': () => import('../../node_modules/planted/index.js'),
}
for (const [way, load] of Object.entries(ways)) {
  try { await load(); console.log('found by ' + way) } catch (error) { console.log(error.code) }
}
require('own')
`)
  same([guarded.status, guarded.traps, guarded.said.includes('found by'), guarded.said.match(/^own MODULE_NOT_FOUND$/gm)?.length], [0, [], false, 2], guarded.said)
  same([open.status, open.traps, open.said.match(/found by/g)?.length], [0, ['named', 'planted'], 8], open.said)
})
await check('`ws` asks for `bufferutil` and does without it', () => {
  const [guarded, open] = both('socket', "const { WebSocketServer } = await import('ws')\nconsole.log(typeof WebSocketServer)\n")
  same([guarded, open.traps], [{ status: 0, said: 'function\n', traps: [] }, ['bufferutil']])
})
await check('Vite asks for `fsevents` and does without it; the page is made, and takes no settings for its styles from above', () => {
  mkdirSync(join(app, 'page'))
  writeFileSync(join(app, 'page', 'index.html'), '<!doctype html><script type="module" src="/main.ts"></script>')
  writeFileSync(join(app, 'page', 'main.css'), 'body { color: red }')
  writeFileSync(join(app, 'page', 'main.ts'), "import './main.css'\nconsole.log('made')\n")
  const made = run('server/app/page-build.ts')
  same([made.status, made.traps, existsSync(join(app, 'dist', 'page', 'index.html'))], [0, [], true], made.said)
  const open = both('vite', "const { build } = await import('vite')\nconst { default: config } = await import('../vite.config.ts')\nawait build({ ...config, configFile: false })\n")[1]
  same([open.status, open.traps], [0, ['fsevents', 'postcss.config.cjs']], open.said)
})
await check('a package from above does not get into the page either', () => {
  writeFileSync(join(app, 'page', 'main.ts'), "import 'planted'\n")
  const { status, said } = run('server/app/page-build.ts')
  assert(status !== 0 && said.includes('is not part of the app'), said)
})

console.log('== 3. programs ==')
await check('one that is named without a path is not taken from the current folder, neither by Node nor by the command line of Windows', () => {
  const here = join(temp, 'here')
  mkdirSync(here)
  copyFileSync(join(process.env.SystemRoot, 'System32', 'whoami.exe'), join(here, 'planted-program.exe'))
  const [guarded, open] = both('programs', `
import { spawnSync } from 'node:child_process'
import { scrubbedParentEnv } from './host/platform.ts'
const options = { encoding: 'utf8', windowsHide: true } as const
console.log(spawnSync('planted-program', [], options).error?.message ?? 'it ran', spawnSync('planted-program', [], { ...options, shell: true }).status === 0 ? 'it ran' : 'not found')
console.log('NoDefaultCurrentDirectoryInExePath' in scrubbedParentEnv())
`, { cwd: here })
  same([guarded.said, open.said], ['spawnSync planted-program ENOENT not found\nfalse\n', 'it ran it ran\nfalse\n'])
})
await finish()
