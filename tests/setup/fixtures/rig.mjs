// What the checks of the setup share: a made-up Node and a tiny app as archives, a server on this PC that sends them, a user folder of its own for
// every run, and something that stands in for WSL and for OneDrive. No check goes to the internet, and none touches the real user folder, start menu,
// WSL or OneDrive.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { temp } from '../../app/fixtures/checks.mjs'
import { zipOf } from '../../app/fixtures/zip.mjs'
import { npmPackage } from './npm-package.mjs'

export const SETUP = join(import.meta.dirname, '..', '..', '..', 'setup')
export const SCRIPT = 'start-app.ps1'
export const scriptText = readFileSync(join(SETUP, SCRIPT), 'latin1')
export const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const realNpm = join(dirname(process.execPath), 'node_modules', 'npm')
if (!existsSync(realNpm)) throw new Error(`These checks need a Node with npm beside it, and there is none at ${realNpm}.`)

export const checksum = bytes => createHash('sha256').update(bytes).digest('hex')

// The packages of the tiny app. One has a script that must not run, and one is for development only.
const packageOf = (name, more = {}) => npmPackage([
  ['package.json', JSON.stringify({ name, version: '1.0.0', main: 'index.js', ...more })],
  ['index.js', `module.exports = '${name}'\n`],
])
const packages = {
  'needed': packageOf('needed', { scripts: { postinstall: 'echo ran > ran.txt' } }),
  'only-for-tests': packageOf('only-for-tests'),
}

/** What the server sends, by path. A function answers by itself. */
export const served = new Map()
/** What it was asked for: path and range. */
export const asked = []
const server = createServer((req, res) => {
  // Through a proxy the whole address comes, and of that only the path counts.
  const path = req.url.replace(/^http:\/\/[^/]+/, '')
  asked.push([path, req.headers.range, req.headers.host])
  const answer = served.get(path)
  if (answer === undefined) res.writeHead(404).end()
  else if (typeof answer === 'function') answer(req, res)
  else inParts(answer)(req, res)
})
await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
export const address = `http://127.0.0.1:${server.address().port}`
export const port = server.address().port
export const closeServer = () => { server.closeAllConnections(); server.close() }

const rangeOf = req => Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
/** Send a file, or the part that is asked for. */
export const inParts = content => (req, res) => {
  const from = rangeOf(req)
  if (from === 0) res.writeHead(200, { 'content-length': content.length }).end(content)
  else res.writeHead(206, { 'content-length': content.length - from, 'content-range': `bytes ${from}-${content.length - 1}/${content.length}` }).end(content.subarray(from))
}
/** Send so many bytes from where it is asked to begin, and then hang up, or say nothing more. */
export const broken = (content, bytes, then = 'hang up') => (req, res) => {
  const from = rangeOf(req)
  res.writeHead(from === 0 ? 200 : 206, { 'content-length': content.length - from, 'content-range': `bytes ${from}-${content.length - 1}/${content.length}` })
  res.write(content.subarray(from, from + bytes), () => { if (then === 'hang up') setTimeout(() => { res.destroy() }, 50) })
}

for (const [name, content] of Object.entries(packages)) served.set(`/${name}.tgz`, content)

// A made-up Node: the one that runs this, and an npm that is its npm, but notes down how it was called.
const npmCli = `const { appendFileSync } = require('node:fs')
appendFileSync(process.env.USERPROFILE + '\\\\npm-calls.txt', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), proxy: process.env.HTTPS_PROXY }) + '\\n')
require(${JSON.stringify(join(realNpm, 'bin', 'npm-cli.js'))})
`
const NODE_TOP = 'node-v1.0.0-win-x64/'
export const nodeZip = zipOf([
  [NODE_TOP, ''],
  [`${NODE_TOP}node.exe`, readFileSync(process.execPath)],
  [`${NODE_TOP}node_modules/npm/bin/npm-cli.js`, npmCli],
])
/** The same with the whole npm in it, as the real one has it, with its 2000 files. */
export const wholeNodeZip = () => zipOf([
  [`${NODE_TOP}node.exe`, readFileSync(process.execPath)],
  ...readdirSync(realNpm, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map((entry) => {
    const path = join(entry.parentPath, entry.name)
    return [`${NODE_TOP}node_modules/npm${path.slice(realNpm.length).replaceAll('\\', '/')}`, readFileSync(path)]
  }),
])

/** The files of the tiny app, which says its version and where it runs. `STAY` in its environment keeps it running. */
export function appFiles(version = '1.0.0', { packageAddress = address, setup = scriptText } = {}) {
  const dependencies = { needed: '1.0.0' }
  const devDependencies = { 'only-for-tests': '1.0.0' }
  const locked = name => ({ version: '1.0.0', resolved: `${packageAddress}/${name}.tgz`, integrity: `sha512-${createHash('sha512').update(packages[name]).digest('base64')}` })
  return [
    ['package.json', JSON.stringify({ name: 'midnight-avatars', version, private: true, type: 'module', dependencies, devDependencies })],
    ['package-lock.json', JSON.stringify({
      name: 'midnight-avatars', version, lockfileVersion: 3, requires: true,
      packages: {
        '': { name: 'midnight-avatars', version, dependencies, devDependencies },
        'node_modules/needed': { ...locked('needed'), hasInstallScript: true },
        'node_modules/only-for-tests': { ...locked('only-for-tests'), dev: true },
      },
    })],
    ['server/app/main.ts', `import needed from 'needed'
const version: string = '${version}'
console.log(\`the app \${version} runs with \${needed}\`)
if (process.env.STAY === undefined) process.exit(Number(process.env.EXIT ?? 0))
process.on('SIGINT', () => { console.log('the app ends'); process.exit(0) })
setInterval(() => {}, 1000)
`],
    [`setup/${SCRIPT}`, setup],
    ['setup/fixed.json', readFileSync(join(SETUP, 'fixed.json'))],
  ]
}
export const appZip = (version, options) => zipOf(appFiles(version, options).map(([name, content]) => [`midnight-avatars-${version}/${name}`, content]))

/** Write files into a folder. @returns the folder. */
export function put(folder, files) {
  for (const [name, content] of files) {
    mkdirSync(dirname(join(folder, name)), { recursive: true })
    writeFileSync(join(folder, name), content)
  }
  return folder
}

let nth = 0
/** The folders of the check that runs. It removes them when it is over. */
export const folders = []
/** A folder of its own for one check. Its name has what makes trouble in paths. */
export const newFolder = () => {
  nth += 1
  const folder = join(temp, `${nth} Zo\u00eb's f\u00fcnf [x]`)
  mkdirSync(folder, { recursive: true })
  folders.push(folder)
  return folder
}

/** Build a program that stands in for another one. @returns where it lies; undefined where the compiler of Windows is not there. */
function build(name) {
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  if (!existsSync(compiler)) return undefined
  const program = join(temp, `${name}.exe`)
  execFileSync(compiler, ['/nologo', `/out:${program}`, join(import.meta.dirname, `${name}.cs`)], { windowsHide: true })
  return program
}

const WSL_STAND_IN = join(temp, 'stand-in-for-wsl.exe')
/** Where the notes of WSL lie that are made here. The real ones are never looked at. */
const WSL_KEY = `Software\\midnight-avatars-check-${randomBytes(8).toString('hex')}`
const wslKeyFor = folder => `${WSL_KEY}\\${checksum(folder).slice(0, 16)}`
const wslFileFor = folder => join(folder, 'wsl.txt')

/** Build what stands in for WSL. @returns false where the compiler of Windows is not there. */
export const buildWsl = () => build('stand-in-for-wsl') !== undefined
let isWslNoted = false
/** Delete every note of WSL that was made here. It comes after each check, however that ends, and when this program ends by a fault. */
export function clearWsl() {
  if (!isWslNoted) return
  execFileSync(WSL_STAND_IN, ['clear', WSL_KEY], { windowsHide: true })
  isWslNoted = false
}
process.on('exit', clearWsl)

/**
 * The WSL of one check. `linuxes` are those that Windows knows, `how` is what goes in another way than usual, see `stand-in-for-wsl.cs`.
 * @returns what can be changed and asked later.
 */
export function wslOf(folder, { linuxes = [], version = '2.4.13.0', how = [] } = {}) {
  const file = wslFileFor(folder)
  const ask = (...args) => execFileSync(WSL_STAND_IN, args, { env: { ...process.env, STAND_IN_FOR_WSL: file }, encoding: 'utf8', windowsHide: true })
  const goes = (...lines) => { writeFileSync(file, [wslKeyFor(folder), ...lines].join('\n')) }
  goes(...how)
  isWslNoted = true
  ask('version', version)
  for (const { id, name, folder: place } of linuxes) ask('put', id, name, place)
  return {
    goes, ask,
    /** The ids of all that Windows knows now. */
    ids: () => ask('list').split(/\r?\n/).filter(Boolean).map(line => line.split('\t')[0]).sort(),
    /** How it was called since the last time. */
    calls: () => {
      const calls = existsSync(`${file}.calls`) ? readFileSync(`${file}.calls`, 'utf8').trim().split('\n') : []
      rmSync(`${file}.calls`, { force: true })
      return calls
    },
    /** Whether it stays at the point that `how` has named. */
    isThere: () => existsSync(`${file}.at`),
  }
}

/** Note an account of OneDrive with the folder that it keeps, where the script looks for them in a check. */
export const noteOneDrive = (folder, name, place) => { wslOf(folder).ask('account', name, place) }

const oneDrive = existsSync(join(process.env.SystemRoot, 'System32', 'cldapi.dll')) ? build('stand-in-for-onedrive') : undefined
/** Whether this Windows can have a cloud keep a folder, see {@link keepInCloud}. */
export const hasCloud = oneDrive !== undefined
/** Folders that a cloud keeps now. */
const kept = new Set()
/** Have a cloud keep a folder, as OneDrive does it. `names` are those of the files that are only there, and cannot be fetched. */
export function keepInCloud(folder, names = []) {
  kept.add(folder)
  execFileSync(oneDrive, ['keep', folder, ...names], { windowsHide: true })
}
/** Make all of them ordinary folders again. */
export function leaveCloud() {
  for (const folder of kept) {
    kept.delete(folder)
    try { execFileSync(oneDrive, ['leave', folder], { windowsHide: true, stdio: 'ignore' }) } catch { }
  }
}
process.on('exit', leaveCloud)

/** The values for tests, see Read-TestValues in the script. `node` and `app` are archives; what is left out cannot be fetched. */
export function valuesFor(folder, { node = nodeZip, app, appVersion = '1.0.0', answers = null, pauses = [0.05, 0.05, 0.05], silentSeconds = 30, packagesRoom = 10, ...more } = {}) {
  const valueOf = (name, bytes, version) => {
    if (bytes === undefined) return { version: '', url: '', bytes: 0, sha256: '' }
    if (!served.has(`/${name}`)) served.set(`/${name}`, bytes)
    return { version, url: `${address}/${name}`, bytes: bytes.length, sha256: checksum(bytes) }
  }
  const path = join(folder, 'values.json')
  writeFileSync(path, JSON.stringify({
    node: valueOf('node.zip', node, '1.0.0'), app: valueOf('app.zip', app, appVersion),
    startMenu: join(folder, 'start menu'), answers, pauses, silentSeconds, packagesRoom,
    wsl: { program: WSL_STAND_IN, linuxes: `HKCU\\${wslKeyFor(folder)}\\Lxss`, package: `HKCU\\${wslKeyFor(folder)}\\MSI`, endSeconds: 20, removeSeconds: 20 },
    oneDrive: `HKCU\\${wslKeyFor(folder)}\\OneDrive`, ...more,
  }))
  return path
}

/** The environment of a run: another user folder, and no way out to the internet. */
export function envFor(folder, more = {}) {
  const home = join(folder, 'home')
  const at = (...names) => { mkdirSync(join(home, 'AppData', ...names), { recursive: true }); return join(home, 'AppData', ...names) }
  return {
    ...process.env, USERPROFILE: home, APPDATA: at('Roaming'), LOCALAPPDATA: at('Local'), TEMP: at('Local', 'Temp'), TMP: at('Local', 'Temp'), HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: '', NO_PROXY: '127.0.0.1', NODE_OPTIONS: '',
    OneDrive: '', OneDriveConsumer: '', OneDriveCommercial: '', STAND_IN_FOR_WSL: wslFileFor(folder), ...more,
  }
}
export const dataOf = folder => join(folder, 'home', '.midnight-avatars')

/** What still runs, so that nothing stays when a check fails. */
const running = new Set()
export const stopRunning = () => { for (const child of running) spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }) }

/** Start PowerShell. @returns what it says so far, and its end. */
export function startShell(args, env, cwd = temp) {
  const child = spawn(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  running.add(child)
  let text = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { text += chunk.toString('latin1') })
  const over = new Promise((resolve) => {
    child.on('close', (code) => {
      running.delete(child)
      resolve({ code, said: text })
    })
  })
  return { child, over, said: () => text }
}

/** A Node and an app that are there already, without having been fetched. */
export function seedNode(folder) {
  const node = join(dataOf(folder), 'node')
  mkdirSync(join(node, 'node_modules', 'npm', 'bin'), { recursive: true })
  copyFileSync(process.execPath, join(node, 'node.exe'))
  writeFileSync(join(node, 'node_modules', 'npm', 'bin', 'npm-cli.js'), npmCli)
  writeFileSync(join(node, 'made-from.txt'), checksum(nodeZip))
}
export function seedApp(folder, version = '1.0.0') {
  const app = put(join(dataOf(folder), 'app'), appFiles(version))
  put(join(app, 'node_modules'), [
    ['needed/package.json', '{ "name": "needed", "version": "1.0.0", "main": "index.js" }'],
    ['needed/index.js', 'module.exports = "needed"\n'],
    ['made-from.txt', checksum(readFileSync(join(app, 'package-lock.json')))],
  ])
  return app
}

/** Everything in a folder, by its path in it, without the insides of `except`. Links are named and not entered. */
export function listOf(folder, except = []) {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const inside = entry.isDirectory() && !except.includes(entry.name) ? listOf(join(folder, entry.name), except).map(name => `${entry.name}/${name}`) : []
    return inside.length > 0 ? inside : [entry.isDirectory() ? `${entry.name}/` : entry.name]
  }).sort()
}
/** How npm was called, each time. */
export const npmCalls = folder => existsSync(join(folder, 'home', 'npm-calls.txt')) ? readFileSync(join(folder, 'home', 'npm-calls.txt'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
