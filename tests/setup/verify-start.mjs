// The script that installs, starts, updates and removes the app, in Windows PowerShell 5.1 as every Windows has it. See `fixtures/rig.mjs`
// for what stands in for Node, the app, the internet, WSL and OneDrive. Some small windows open for a moment.
//   node tests/setup/verify-start.mjs [words in the names of the wanted checks, or with a minus of those to leave out]
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as pty from 'node-pty'
import { LINUX_NAME } from '../../server/host/places.ts'
import { readFaceFiles } from '../../server/setup/face-files.ts'
import { SetupLock } from '../../server/setup/lock.ts'
import { FetchedRecord } from '../../server/setup/record.ts'
import { ModelFetcher } from '../../server/voice/model-fetch.ts'
import { placeOf, talkModels, whisperModels } from '../../server/voice/models.ts'
import { contents, serve, setupIn } from '../app/fixtures/bench.mjs'
import { assert, check as run, finish, same, skip, temp, until } from '../app/fixtures/checks.mjs'
import { THEIRS as THEIR_LINUXES } from '../app/fixtures/linux-world.mjs'
import { zipOf } from '../app/fixtures/zip.mjs'
import {
  SCRIPT, SETUP, address, appFiles, appZip, asked, broken, buildWsl, checksum, clearWsl, closeServer, dataOf, envFor, folders, hasCloud, inParts, keepInCloud, leaveCloud, listOf, newFolder, nodeZip, noteOneDrive, npmCalls, port, powershell, put, scriptText,
  seedApp as seedAppAlone, seedNode, served, startShell, stopRunning, valuesFor, wholeNodeZip, wslOf,
} from './fixtures/rig.mjs'

const words = process.argv.slice(2)
const wanted = words.filter(word => !word.startsWith('-'))
const isWanted = name => (wanted.length === 0 || wanted.some(word => name.includes(word))) && !words.some(word => word.startsWith('-') && name.includes(word.slice(1)))
const check = (name, body) => !isWanted(name) ? undefined : run(name, async () => {
  asked.length = 0
  try {
    await body()
  } finally {
    stopRunning()
    leaveCloud()
    clearWsl()
    served.delete('/node.zip')
    served.delete('/app.zip')
    // Most of them have a whole node.exe in them, so together they would take some gigabytes. What is still held goes at the end.
    for (const folder of folders.splice(0)) try { rmSync(folder, { recursive: true, force: true, maxRetries: 5 }) } catch { }
  }
})

const values = JSON.parse(readFileSync(join(SETUP, 'fixed.json'), 'utf8'))
const quoted = text => `'${text.replaceAll("'", "''")}'`
const asCommand = command => ['-Command', command]
/**
 * The script deletes and replaces. So before each run: all that it could reach lies in the folder of this check program, also behind links,
 * and so do the folders for temporary files that it is told.
 */
const staysInside = (folder, env) => {
  const root = realpathSync.native(temp)
  const isInside = path => path.toLowerCase().startsWith(`${root}${sep}`.toLowerCase())
  assert(/^avatars-check-/.test(basename(root)) && isInside(realpathSync.native(folder)), `${folder} is not a folder of this check`)
  const look = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const at = join(path, entry.name)
      if (entry.isDirectory()) look(at)
      else if (entry.isSymbolicLink()) assert(isInside(existsSync(at) ? realpathSync.native(at) : resolve(path, readlinkSync(at))), `${at} leads out of this check`)
    }
  }
  look(folder)
  const temporary = [env.TEMP, env.TMP].filter(Boolean)
  assert(temporary.length > 0 && temporary.every(path => isInside(realpathSync.native(path))), `the folder for temporary files is not in this check: ${temporary.join()}`)
}
/** Run the script of a folder. @returns its exit code and what it said. */
const runScript = (folder, script, args = [], options = {}, env = {}, cwd = folder) => {
  const all = envFor(folder, env)
  staysInside(folder, all)
  return startShell(['-File', script, ...args, '-ValuesForTests', valuesFor(folder, options)], all, cwd)
}
/** Remove, by the script of the installed app unless another one is given. */
const removing = (folder, answers, script = join(dataOf(folder), 'app', 'setup', SCRIPT), args = [], env = {}) => runScript(folder, script, ['-Remove', ...args], { answers }, env).over
/** Where temporary files go, unless a check says something else. */
const temporaryOf = folder => join(folder, 'home', 'AppData', 'Local', 'Temp')
/** Their content, by name, to see later that nothing of it has changed. */
const areTheSame = (folder, files) => { for (const [name, content] of files) assert(readFileSync(join(folder, name)).equals(Buffer.from(content)), `${name} is another one`) }
/** What the script puts into a folder of its own. */
const MARK = 'made-from.txt'
const seedApp = (folder, version) => {
  const app = seedAppAlone(folder, version)
  put(app, [[MARK, checksum('what it was made from')]])
  return app
}
/** The mark of an app that was copied from a folder: the path, the size and the time of each file, without what is not copied, and the checksum of its package.json. */
const markOf = (folder) => {
  const names = listOf(folder).filter(name => !name.endsWith('/') && !/^(\.git|node_modules|dist)\/|^made-from\.txt$/.test(name))
  const lines = names.map((name) => {
    const { size, mtimeMs } = statSync(join(folder, name))
    return `\\${name.replaceAll('/', '\\')}|${size}|${Math.floor(mtimeMs / 1000)}`
  })
  return checksum([...lines, checksum(readFileSync(join(folder, 'package.json')))].sort().join('\n'))
}
/** The script alone, as if somebody had saved only that. */
const aloneIn = folder => join(put(join(folder, 'alone'), [[SCRIPT, scriptText]]), SCRIPT)
/** The app in a folder that somebody has fetched. */
const cloneIn = (folder, version) => join(put(join(folder, 'my copy'), appFiles(version)), 'setup', SCRIPT)
const well = ({ code, said }) => { assert(code === 0, `it ended with ${code}: ${said}`); return said }
const badly = ({ code, said }, words) => { assert(code === 1 && said.includes(words), `it ended with ${code}: ${said}`); return said }
const isApp = (said, version = '1.0.0') => { assert(said.includes(`the app ${version} runs with needed`), said) }
/** Nothing half-made lies in the data folder. */
const isTidy = (folder, names) => { same(readdirSync(dataOf(folder)).sort(), names, 'what lies in the data folder') }
const killAll = (child) => { spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }) }

console.log('== 1. the script itself ==')
await check('its values are those of fixed.json, and what was decided', () => {
  const inScript = JSON.parse(/ConvertFrom-Json @'\r?\n([\s\S]+?)\r?\n'@/.exec(scriptText)[1])
  same(inScript, values)
  same(values.node, {
    version: '24.24.0', url: 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip', bytes: 37_858_374,
    sha256: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
  })
  same(Object.keys(values.app), ['version', 'url', 'bytes', 'sha256'])
})
await check('every package in the lock file comes from the registry of npm and has a checksum', () => {
  const { packages } = JSON.parse(readFileSync(join(SETUP, '..', 'package-lock.json'), 'utf8'))
  const others = Object.entries(packages).filter(([name, { resolved, integrity }]) => name !== '' && !(/^https:\/\/registry\.npmjs\.org\//.test(resolved ?? '') && /^sha512-/.test(integrity ?? '')))
  same(others.map(([name]) => name), [])
  assert(Object.keys(packages).length > 100)
})
await check('Windows PowerShell 5.1 reads it without a fault, and it has no letter that this one could misread', async () => {
  assert(/^[\t\r\n -~]*$/.test(scriptText), 'it is not ASCII')
  const { said } = await startShell(asCommand(`$errors = $null; [void][Management.Automation.Language.Parser]::ParseFile(${quoted(join(SETUP, SCRIPT))}, [ref]$null, [ref]$errors); "version $($PSVersionTable.PSVersion.Major).$($PSVersionTable.PSVersion.Minor), faults $($errors.Count)"`), envFor(newFolder())).over
  same(said.trim(), 'version 5.1, faults 0')
})
await check('the values for tests are refused with the real user folder, with an address elsewhere, and with the real WSL or OneDrive', async () => {
  const folder = newFolder()
  const script = aloneIn(folder)
  const refused = 'These values are for tests only'
  badly(await startShell(['-File', script, '-ValuesForTests', valuesFor(folder)], { ...envFor(folder), USERPROFILE: realHome() }).over, refused)
  const elsewhere = valuesFor(folder)
  writeFileSync(elsewhere, readFileSync(elsewhere, 'utf8').replace(`${address}/node.zip`, 'https://pc.example/node.zip'))
  badly(await startShell(['-File', script, '-ValuesForTests', elsewhere], envFor(folder)).over, refused)
  const { wsl } = JSON.parse(readFileSync(valuesFor(folder), 'utf8'))
  // Nothing is asked for that would use them.
  for (const real of [
    { program: join(process.env.SystemRoot, 'System32', 'wsl.exe') }, { program: 'wsl' }, { program: '' }, { linuxes: '' },
    { linuxes: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss' }, { package: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Lxss\\MSI' },
  ]) badly(await runScript(folder, script, [], { wsl: { ...wsl, ...real } }).over, refused)
  badly(await runScript(folder, script, [], { oneDrive: 'HKCU\\Software\\Microsoft\\OneDrive\\Accounts' }).over, refused)
  // Without them it does not take the real ones either.
  badly(await runScript(folder, script, [], { wsl: undefined }).over, 'wsl')
  same([asked, existsSync(dataOf(folder))], [[], false])
})
await check('where PowerShell is restricted it says so', async () => {
  const folder = newFolder()
  put(folder, [['text.txt', scriptText]])
  const { said } = await startShell(asCommand(`$text = [IO.File]::ReadAllText(${quoted(join(folder, 'text.txt'))}); $ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'; iex $text; "after: $LASTEXITCODE"`), envFor(folder)).over
  same(said.trim().split(/\r?\n/), ['PowerShell is restricted on this PC, and cannot run this. Whoever looks after the PC can say more.', 'after: 1'])
})
await check('it says what it does not know, and what it knows', async () => {
  const folder = newFolder()
  badly(await startShell(['-File', aloneIn(folder), '-Updat3'], envFor(folder)).over, 'This does not know -Updat3. It knows -From')
  assert(!existsSync(dataOf(folder)))
})

console.log('== 2. from nothing to the running app ==')
await check('a folder that somebody has fetched is used where it lies, and the second start fetches nothing', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  const said = well(await runScript(folder, script).over)
  isApp(said)
  assert(!/PSCommandPath|At line|CategoryInfo/.test(said), said)
  same(asked.map(([path]) => path), ['/node.zip', '/needed.tgz'])
  same(npmCalls(folder).map(({ args }) => args), [['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', `--cache=${dataOf(folder)}\\downloads\\npm`]])
  same(listOf(join(folder, 'my copy', 'node_modules'), []), ['.package-lock.json', 'made-from.txt', 'needed/index.js', 'needed/package.json'])
  isTidy(folder, ['downloads', 'node'])
  same(listOf(join(dataOf(folder), 'downloads')), [])
  // Nothing anywhere else: `npm-calls.txt` is a note of these checks, and what is in `Microsoft` is PowerShell's own.
  same(listOf(join(folder, 'home'), ['node', 'Microsoft']).filter(name => !name.startsWith('.midnight-avatars/')), ['AppData/Local/Microsoft/', 'AppData/Local/Temp/', 'AppData/Roaming/', 'npm-calls.txt'])
  asked.length = 0
  isApp(well(await runScript(folder, script).over))
  same([asked, npmCalls(folder).length], [[], 1])
  // Another lock file means other packages.
  const lock = join(folder, 'my copy', 'package-lock.json')
  writeFileSync(lock, `${readFileSync(lock, 'utf8')}\n`)
  isApp(well(await runScript(folder, script).over))
  same([asked.map(([path]) => path), npmCalls(folder).length], [['/needed.tgz'], 2])
})
await check('alone, it fetches Node and the app, and the installed app starts by its own script', async () => {
  const folder = newFolder()
  const app = appZip('1.0.0')
  isApp(well(await runScript(folder, aloneIn(folder), [], { app }).over))
  same(asked.map(([path]) => path), ['/node.zip', '/app.zip', '/needed.tgz'])
  isTidy(folder, ['app', 'downloads', 'node'])
  asked.length = 0
  isApp(well(await runScript(folder, join(dataOf(folder), 'app', 'setup', SCRIPT)).over))
  isApp(well(await runScript(folder, aloneIn(folder), [], { app }).over))
  same([asked, npmCalls(folder).length], [[], 1])
})
await check('-From takes a folder or a zip, and leaves out what git and earlier runs have left there', async () => {
  for (const kind of ['folder', 'zip']) {
    const folder = newFolder()
    seedNode(folder)
    const from = join(folder, `a copy, ${kind}`)
    if (kind === 'zip') writeFileSync(from, appZip('1.2.0'))
    else put(from, [...appFiles('1.2.0'), ['.git/config', ''], ['node_modules/old/index.js', ''], ['dist/page/index.html', ''], ['page/__pycache__/wire.pyc', ''], ['page/dist/kept.txt', '']])
    isApp(well(await runScript(folder, aloneIn(folder), ['-From', from]).over), '1.2.0')
    const app = listOf(join(dataOf(folder), 'app'), ['node_modules'])
    same(app.filter(name => /^(\.git|dist|page)/.test(name)), kind === 'zip' ? [] : ['page/dist/kept.txt'])
    badly(await runScript(folder, aloneIn(folder), ['-From', from]).over, 'installed already. Add -Update')
  }
  const folder = newFolder()
  badly(await runScript(folder, aloneIn(folder), ['-From', join(folder, 'nowhere')]).over, 'There is no Midnight Avatars at')
  assert(!existsSync(dataOf(folder)))
})
await check('a Node as it really is, with all of npm in it', async () => {
  const folder = newFolder()
  const node = wholeNodeZip()
  const started = Date.now()
  isApp(well(await runScript(folder, cloneIn(folder), [], { node }).over))
  console.log(`        all of it in ${Date.now() - started} ms`)
  assert(listOf(join(dataOf(folder), 'node')).length > 1000)
})
await check('-NoStart installs, and leaves it at that', async () => {
  const folder = newFolder()
  seedNode(folder)
  const said = well(await runScript(folder, cloneIn(folder), ['-NoStart']).over)
  assert(said.includes('is there.') && !said.includes('runs with'), said)
  same(npmCalls(folder).length, 1)
})
await check('the app ends with a fault: so does the script', async () => {
  const folder = newFolder()
  seedNode(folder)
  seedApp(folder)
  badly(await runScript(folder, aloneIn(folder), [], {}, { EXIT: '3' }).over, 'has ended with a fault')
})
await check('too little room is said with numbers, before anything is fetched', async () => {
  const folder = newFolder()
  seedNode(folder)
  const said = badly(await runScript(folder, cloneIn(folder), [], { packagesRoom: 900_000_000 }).over, '900000000 MB are needed')
  assert(/has \d+ MB free/.test(said), said)
  same([asked, npmCalls(folder)], [[], []])
})

console.log('== 3. fetching ==')
await check('a connection that breaks is gone on with, from where it was', async () => {
  const folder = newFolder()
  let times = 0
  served.set('/node.zip', (req, res) => { times += 1; (times > 2 ? inParts(nodeZip) : broken(nodeZip, 1_000_000))(req, res) })
  const said = well(await runScript(folder, cloneIn(folder)).over)
  isApp(said)
  const ranges = asked.filter(([path]) => path === '/node.zip').map(([, range]) => range)
  same(ranges, [undefined, 'bytes=1000000-', 'bytes=2000000-'])
  assert(said.includes('Broken off after 1 MB.'), said)
})
await check('given up after some attempts, the next start goes on from there', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  let isUp = true
  served.set('/node.zip', (req, res) => { if (isUp) { isUp = false; broken(nodeZip, 3_000_000)(req, res) } else res.writeHead(503).end() })
  const said = badly(await runScript(folder, script).over, 'the next start goes on from there')
  assert(said.includes('127.0.0.1 answered 503'), said)
  same(asked.length, 4)
  served.set('/node.zip', inParts(nodeZip))
  asked.length = 0
  isApp(well(await runScript(folder, script).over))
  same(asked[0].slice(0, 2), ['/node.zip', 'bytes=3000000-'])
})
await check('a server that falls silent is given up, and one that is not there is told', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  served.set('/node.zip', broken(nodeZip, 1000, 'say nothing'))
  const started = Date.now()
  badly(await runScript(folder, script, [], { silentSeconds: 1, pauses: [] }).over, 'could not be fetched')
  assert(Date.now() - started < 15_000, 'it took too long')
  const nobody = valuesFor(folder, { pauses: [] })
  writeFileSync(nobody, readFileSync(nobody, 'utf8').replace(`${address}/node.zip`, 'http://127.0.0.1:9/node.zip'))
  badly(await startShell(['-File', script, '-ValuesForTests', nobody], envFor(folder)).over, 'could not be fetched')
})
await check('another address on the way, a server without parts, and what an earlier day has left', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  put(join(dataOf(folder), 'downloads'), [['node-1.0.0.zip', Buffer.alloc(5000, 1)]])
  served.set('/node.zip', (req, res) => { res.writeHead(302, { location: '/there.zip' }).end() })
  served.set('/there.zip', inParts(nodeZip))
  isApp(well(await runScript(folder, script).over))
  // The wrong beginning is noticed at the end, and then it is fetched anew.
  same(asked.filter(([path]) => path === '/there.zip').map(([, range]) => range), ['bytes=5000-', undefined])
  const other = newFolder()
  put(join(dataOf(other), 'downloads'), [['node-1.0.0.zip', Buffer.alloc(5000, 1)]])
  served.set('/node.zip', (req, res) => { res.end(nodeZip) })
  asked.length = 0
  isApp(well(await runScript(other, cloneIn(other)).over))
  same(asked.filter(([path]) => path === '/node.zip').length, 1)
})
for (const [what, bytes] of [['another content', Buffer.alloc(nodeZip.length, 7)], ['more than expected', Buffer.concat([nodeZip, Buffer.alloc(10)])]]) {
  await check(`${what}: refused, and nothing of it is unpacked or left`, async () => {
    const folder = newFolder()
    served.set('/node.zip', (req, res) => { res.end(bytes) })
    badly(await runScript(folder, cloneIn(folder)).over, 'is not the file that was expected')
    same([asked.length, listOf(dataOf(folder))], [2, ['downloads/']])
  })
}
await check('a file that is not there is told at once', async () => {
  const folder = newFolder()
  served.set('/node.zip', (_req, res) => { res.writeHead(404).end() })
  badly(await runScript(folder, cloneIn(folder)).over, `127.0.0.1 answered 404, so this cannot be fetched: ${address}/node.zip`)
  same(asked.length, 1)
})

console.log('== 4. archives ==')
for (const name of ['../out.txt', '..\\out.txt', 'a/../../out.txt', 'a/..\\..\\out.txt', '/out.txt', 'C:/out.txt', 'C:out.txt', 'a/out.txt:hidden', '.. /out.txt', 'a/... /out.txt']) {
  await check(`a name such as ${name} in an archive: nothing of it is unpacked`, async () => {
    const folder = newFolder()
    seedNode(folder)
    const from = join(folder, 'copy.zip')
    writeFileSync(from, zipOf([['a/first.txt', 'x'], [name, 'x'], ...appFiles()]))
    badly(await runScript(folder, aloneIn(folder), ['-From', from]).over, 'could lead out of its folder')
    // AppData is PowerShell's own.
    same(listOf(folder, ['AppData', 'node']), ['alone/start-app.ps1', 'copy.zip', 'home/.midnight-avatars/node/', 'home/AppData/', 'values.json'])
  })
}
await check('an archive whose names all begin with .. is refused as well, and so is one with something else in it', async () => {
  const folder = newFolder()
  seedNode(folder)
  const from = join(folder, 'copy.zip')
  writeFileSync(from, zipOf(appFiles().map(([name, content]) => [`../${name}`, content])))
  badly(await runScript(folder, aloneIn(folder), ['-From', from]).over, 'could lead out of its folder')
  writeFileSync(from, zipOf([['other/readme.txt', 'x']]))
  badly(await runScript(folder, aloneIn(folder), ['-From', from]).over, 'is not Midnight Avatars')
  writeFileSync(from, 'no archive')
  badly(await runScript(folder, aloneIn(folder), ['-From', from]).over, '')
  assert(!existsSync(join(dataOf(folder), 'app')))
})

await check('a copy that was installed once and packed or copied since brings a mark of its own, and that is not taken', async () => {
  for (const kind of ['zip', 'folder']) {
    const folder = newFolder()
    seedNode(folder)
    const files = [...appFiles('1.2.0'), [MARK, 'x'], ['page/made-from.txt', 'kept']]
    const from = join(folder, `a ${kind}`)
    if (kind === 'zip') writeFileSync(from, zipOf(files))
    else put(from, files)
    isApp(well(await runScript(folder, aloneIn(folder), ['-From', from]).over), '1.2.0')
    const app = join(dataOf(folder), 'app')
    same(readFileSync(join(app, MARK), 'utf8'), kind === 'zip' ? checksum(readFileSync(from)) : markOf(from))
    same(readFileSync(join(app, 'page', MARK), 'utf8'), 'kept')
  }
})

console.log('== 5. ended in the middle ==')
/** Start, end it as the task manager would as soon as something is so, and start again: it has to come to its end then. */
const endedWhen = async (folder, script, args, options, isSo) => {
  const { child, over, said } = runScript(folder, script, args, options)
  await until(() => isSo(folder), 'the moment', 60_000).catch((error) => { throw new Error(`${error.message}: ${said()}`) })
  killAll(child)
  const { code } = await over
  assert(code !== 0, 'it was over before')
}
await check('while Node is fetched: it goes on from there', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  served.set('/node.zip', broken(nodeZip, 2_000_000, 'say nothing'))
  const zip = join(dataOf(folder), 'downloads', 'node-1.0.0.zip')
  await endedWhen(folder, script, [], {}, () => existsSync(zip) && statSync(zip).size >= 2_000_000)
  served.set('/node.zip', inParts(nodeZip))
  asked.length = 0
  isApp(well(await runScript(folder, script).over))
  same(asked[0][1], 'bytes=2000000-')
})
await check('while Node is unpacked: that is done anew, without fetching it again', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  const node = wholeNodeZip()
  await endedWhen(folder, script, [], { node }, () => existsSync(join(dataOf(folder), 'node.new', 'node_modules', 'npm')))
  isTidy(folder, ['downloads', 'node.new'])
  asked.length = 0
  isApp(well(await runScript(folder, script, [], { node }).over))
  same(asked.map(([path]) => path), ['/needed.tgz'])
  isTidy(folder, ['downloads', 'node'])
})
await check('while the app is unpacked, and between the fetching and the unpacking', async () => {
  const folder = newFolder()
  seedNode(folder)
  // What such an end leaves: a whole archive, and a folder with only a part of it.
  const app = appZip('1.0.0')
  put(join(dataOf(folder), 'downloads'), [['app-1.0.0.zip', app]])
  put(join(dataOf(folder), 'app.new'), [[MARK, checksum(app)], ...appFiles().slice(0, 2)])
  isApp(well(await runScript(folder, aloneIn(folder), [], { app }).over))
  same(asked.map(([path]) => path), ['/needed.tgz'])
  isTidy(folder, ['app', 'downloads', 'node'])
})
await check('while npm works: the packages are done anew', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  seedNode(folder)
  const real = served.get('/needed.tgz')
  // Only the beginning of it, so that npm has it by half.
  served.set('/needed.tgz', broken(real, 100, 'say nothing'))
  const cache = join(dataOf(folder), 'downloads', 'npm')
  try {
    await endedWhen(folder, script, [], {}, () => existsSync(join(cache, '_cacache')))
  } finally {
    served.set('/needed.tgz', real)
  }
  // What npm keeps is known by its names, and something of the user beside it stays, now and when npm has done its work.
  same(readdirSync(cache).sort(), ['_cacache', '_logs'])
  put(cache, [['mine.txt', 'x']])
  isApp(well(await runScript(folder, script).over))
  same([npmCalls(folder).length, listOf(join(dataOf(folder), 'downloads'))], [2, ['npm/mine.txt']])
  assert(well(await removing(folder, [true], script)).includes('something else lies in it: downloads\\npm\\mine.txt.'))
  same(listOf(dataOf(folder)), ['downloads/npm/mine.txt'])
})
await check('npm fails: it is said, and the next start does it anew', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  seedNode(folder)
  const real = served.get('/needed.tgz')
  served.delete('/needed.tgz')
  try {
    badly(await runScript(folder, script).over, 'The packages could not be installed.')
  } finally {
    served.set('/needed.tgz', real)
  }
  isApp(well(await runScript(folder, script).over))
})
await check('a node_modules that is a link is refused before npm runs, and what it leads to stays', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  seedNode(folder)
  const others = [['theirs/index.js', 'x'], ['theirs/package.json', '{ "name": "theirs" }'], ['a-file.txt', 'x']]
  const elsewhere = put(join(folder, 'other project', 'node_modules'), others)
  const link = join(folder, 'my copy', 'node_modules')
  symlinkSync(elsewhere, link, 'junction')
  badly(await runScript(folder, script).over, `${link.slice(-20)} is a link, and npm would empty the folder that it leads to.`)
  same([npmCalls(folder), listOf(elsewhere)], [[], others.map(([name]) => name).sort()])
  // As it says: renamed, it is not in the way.
  renameSync(link, `${link}.theirs`)
  isApp(well(await runScript(folder, script).over))
  same(listOf(elsewhere), others.map(([name]) => name).sort())
})
await check('a package that is another one than the lock file says is not used', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  seedNode(folder)
  const real = served.get('/needed.tgz')
  served.set('/needed.tgz', served.get('/only-for-tests.tgz'))
  try {
    // npm would try again for more than a minute.
    const said = badly(await runScript(folder, script, [], {}, { npm_config_fetch_retries: '0' }).over, 'The packages could not be installed.')
    assert(said.includes('EINTEGRITY'), said)
  } finally {
    served.set('/needed.tgz', real)
  }
  assert(!existsSync(join(folder, 'my copy', 'node_modules', 'needed')))
})
await check('between the two moves of an update: the old one has its name back', async () => {
  const folder = newFolder()
  seedNode(folder)
  seedApp(folder)
  renameSync(join(dataOf(folder), 'app'), join(dataOf(folder), 'app.old'))
  put(join(dataOf(folder), 'app.new'), [[MARK, checksum('')], ...appFiles('2.0.0')])
  isApp(well(await runScript(folder, aloneIn(folder)).over))
  isTidy(folder, ['app', 'node'])
  same(asked, [])
})
await check('two windows at once: the second one says so, and does nothing', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  let goOn
  served.set('/node.zip', (req, res) => { goOn = () => { inParts(nodeZip)(req, res) } })
  const first = runScript(folder, script)
  await until(() => goOn !== undefined, 'the first one')
  badly(await runScript(folder, script).over, 'Another window is at work')
  goOn()
  isApp(well(await first.over))
  assert(!existsSync(join(dataOf(folder), 'setup.lock')))
})

console.log('== 6. updating ==')
/** The Linux of the app as Windows notes it, and those of the user. */
const OUR_ID = '{33333333-0000-4000-8000-00000000000a}'
const THEIR_IDS = THEIR_LINUXES.map(({ id }) => id).sort()
/** The folder that WSL makes for the Linux in the start menu. */
const wslEntryOf = folder => join(folder, 'start menu', LINUX_NAME)
const linuxOf = folder => join(dataOf(folder), 'linux')
const oursIn = (folder, more = {}) => ({ id: OUR_ID, name: LINUX_NAME, folder: `\\\\?\\${linuxOf(folder)}`, ...more })
/** What the app notes of it, see `server/setup/face.ts`. */
const noteOf = (folder, more = {}) => JSON.stringify({ linux: { name: LINUX_NAME, folder: linuxOf(folder), id: OUR_ID, ...more }, steps: {}, files: [] })
/** Give an app its Linux: the disk, the note of the app, and that of Windows. @returns the WSL of this check. */
const withLinux = (folder, { note = noteOf(folder), linuxes = [oursIn(folder)], ...more } = {}) => {
  put(dataOf(folder), [['linux/ext4.vhdx', 'a disk'], ...note === null ? [] : [['face.json', note]]])
  return wslOf(folder, { linuxes: [...THEIR_LINUXES, ...linuxes], ...more })
}
const hasWsl = buildWsl()

/** An installed app with something of the user beside it. */
const installed = () => {
  const folder = newFolder()
  seedNode(folder)
  seedApp(folder)
  put(dataOf(folder), [['settings.json', '{ "port": 4801 }'], ['avatars/ada/diary.md', 'a day'], ['avatars/user.md', 'likes tea']])
  return folder
}
const isUntouched = (folder) => {
  same([readFileSync(join(dataOf(folder), 'settings.json'), 'utf8'), readFileSync(join(dataOf(folder), 'avatars', 'ada', 'diary.md'), 'utf8')], ['{ "port": 4801 }', 'a day'])
}
await check('from a zip, a folder, or its address: the new one is in place, and what is the user\'s stays', async () => {
  const folder = installed()
  const script = join(dataOf(folder), 'app', 'setup', SCRIPT)
  writeFileSync(join(folder, 'two.zip'), appZip('2.0.0'))
  put(join(folder, 'three'), appFiles('3.0.0'))
  for (const [version, args, options] of [['2.0.0', ['-From', join(folder, 'two.zip')], {}], ['3.0.0', ['-From', join(folder, 'three')], {}], ['4.0.0', [], { app: appZip('4.0.0'), appVersion: '4.0.0' }]]) {
    const said = well(await runScript(folder, script, ['-Update', ...args], options).over)
    assert(said.includes(`Version ${version} is in place.`) && !said.includes('runs with'), said)
    isTidy(folder, ['app', 'avatars', 'downloads', 'node', 'settings.json'])
    isApp(well(await runScript(folder, script).over), version)
  }
  isUntouched(folder)
  assert(well(await runScript(folder, script, ['-Update'], { app: appZip('4.0.0'), appVersion: '4.0.0' }).over).includes('no newer version'))
})
await check('what fails leaves the old one: a wrong archive, packages that are not there, a file in use', async () => {
  const folder = installed()
  const script = join(dataOf(folder), 'app', 'setup', SCRIPT)
  const from = join(folder, 'two.zip')
  const isOld = async () => {
    isApp(well(await runScript(folder, script).over))
    isTidy(folder, ['app', 'avatars', 'downloads', 'node', 'settings.json'].filter(name => name !== 'downloads' || existsSync(join(dataOf(folder), name))))
    isUntouched(folder)
  }
  writeFileSync(from, zipOf([['other/readme.txt', 'x']]))
  badly(await runScript(folder, script, ['-Update', '-From', from]).over, 'is not Midnight Avatars')
  await isOld()
  writeFileSync(from, appZip('2.0.0', { packageAddress: `${address}/gone` }))
  badly(await runScript(folder, script, ['-Update', '-From', from]).over, 'The packages could not be installed.')
  await isOld()
  // Another program works in the folder: Windows does not let its name be changed.
  writeFileSync(from, appZip('2.0.0'))
  const inTheWay = startShell(asCommand(`[Environment]::CurrentDirectory = ${quoted(join(dataOf(folder), 'app', 'server'))}; 'there'; Start-Sleep 60`), envFor(folder))
  await until(() => inTheWay.said().includes('there'), 'the other program')
  badly(await runScript(folder, script, ['-Update', '-From', from]).over, 'so nothing was changed: end Midnight Avatars and all else that works in it, and try again in a minute.')
  killAll(inTheWay.child)
  await inTheWay.over
  await isOld()
})
await check('without a place to fetch from, without an installed one, or for a folder of the user\'s own, it says what to do', async () => {
  const folder = installed()
  badly(await runScript(folder, aloneIn(folder), ['-Update']).over, 'give its folder or zip with -From')
  const other = newFolder()
  badly(await runScript(other, aloneIn(other), ['-Update']).over, 'not installed yet')
  badly(await runScript(other, cloneIn(other), ['-Update']).over, 'This copy runs from where it lies')
  assert(!existsSync(dataOf(other)))
})
await check('alone and newer than the installed one, it asks, and the careful answer is no', async () => {
  const folder = installed()
  const options = { app: appZip('2.0.0'), appVersion: '2.0.0' }
  isApp(well(await runScript(folder, aloneIn(folder), [], options).over))
  isApp(well(await runScript(folder, aloneIn(folder), [], { ...options, answers: [false] }).over))
  same(asked, [])
  isApp(well(await runScript(folder, aloneIn(folder), [], { ...options, answers: [true] }).over), '2.0.0')
})

await check('an update says that the folder goes with everything in it, and a no changes nothing', async () => {
  const folder = installed()
  const script = join(dataOf(folder), 'app', 'setup', SCRIPT)
  put(dataOf(folder), [['app/my-notes.txt', 'x']])
  put(join(folder, 'two'), appFiles('2.0.0'))
  const before = listOf(dataOf(folder))
  const said = well(await runScript(folder, script, ['-Update', '-From', join(folder, 'two')], { answers: [false] }).over)
  assert(said.includes('app goes with everything in it when the new one takes its place. If something of your own is in there, take it out first.') && said.includes('Nothing was changed.'), said)
  same(listOf(dataOf(folder)), before)
  well(await runScript(folder, script, ['-Update', '-From', join(folder, 'two')], { answers: [true] }).over)
  assert(!existsSync(join(dataOf(folder), 'app', 'my-notes.txt')))
  const newer = { app: appZip('3.0.0'), appVersion: '3.0.0' }
  assert(/When it takes its place, the folder .+app goes with everything in it\. Put it there\?/.test(well(await runScript(folder, aloneIn(folder), [], { ...newer, answers: [false] }).over)))
})
/** No mark, and what is none. */
const NO_MARKS = [undefined, '', 'x', checksum('').slice(1), checksum('').toUpperCase(), `${checksum('')}a`]
await check('what lies where the app or its Node is to go, and is not this script\'s, is refused and stays', async () => {
  const refused = 'was not put there by this script, so it is not replaced. Move it somewhere else, and start this again.'
  const theirs = [['thesis.docx', 'x'], ['more/film.mp4', 'x']]
  for (const [at, name] of ['app', 'app.new', 'app.old', 'node', 'node.new', 'node.old'].entries()) {
    const folder = newFolder()
    if (!name.startsWith('node')) seedNode(folder)
    if (name !== 'app' && !name.startsWith('node')) seedApp(folder)
    const place = put(join(dataOf(folder), name), [...theirs, ...NO_MARKS[at] === undefined ? [] : [[MARK, NO_MARKS[at]]]])
    const before = listOf(place)
    const from = put(join(folder, 'two'), appFiles('2.0.0'))
    const args = name === 'app.new' || name === 'app.old' ? ['-Update', '-From', from] : ['-From', from]
    badly(await runScript(folder, aloneIn(folder), args, { answers: [] }).over, `${name} ${refused}`)
    same(listOf(place), before, name)
    // An app that is there starts all the same.
    if (args[0] === '-Update') isApp(well(await runScript(folder, aloneIn(folder)).over))
    same([listOf(place), asked.filter(([path]) => path === '/node.zip')], [before, []], name)
  }
})
await check('an app that the user has put there runs and is not replaced, whether it is a copy of their own or a link', async () => {
  for (const kind of ['copy', 'link']) {
    const folder = newFolder()
    seedNode(folder)
    const app = seedAppAlone(folder)
    const elsewhere = join(folder, 'large drive')
    if (kind === 'link') {
      put(app, [[MARK, checksum('')]])
      renameSync(app, elsewhere)
      symlinkSync(elsewhere, app, 'junction')
    }
    const before = listOf(app)
    const options = { app: appZip('2.0.0'), appVersion: '2.0.0', answers: [] }
    isApp(well(await runScript(folder, aloneIn(folder), [], options).over))
    badly(await runScript(folder, aloneIn(folder), ['-Update'], options).over, 'was not put there by this script, so it is not replaced.')
    const said = well(await removing(folder, [true]))
    assert(said.includes('something else lies in it: app.') && said.includes(`${join('.midnight-avatars', 'app')} stays. Delete it yourself`) && !said.includes('everything in them: node, app'), said)
    same([listOf(app), readdirSync(dataOf(folder))], [before, ['app']], kind)
  }
})
await check('called in the folder of the app itself, it updates and removes that one as well', async () => {
  const folder = installed()
  const app = join(dataOf(folder), 'app')
  writeFileSync(join(folder, 'two.zip'), appZip('2.0.0'))
  const there = (args, answers = null) => runScript(folder, `setup\\${SCRIPT}`, args, { answers }, {}, app).over
  well(await there(['-Update', '-From', join(folder, 'two.zip')]))
  isApp(well(await there([])), '2.0.0')
  well(await there(['-Remove'], [true, false]))
  assert(!existsSync(dataOf(folder)))
})

console.log('== 7. while the app runs ==')
const refused = 'Midnight Avatars is running. End it first'
const isRefused = async (folder) => {
  const script = join(dataOf(folder), 'app', 'setup', SCRIPT)
  const from = join(folder, 'two.zip')
  writeFileSync(from, appZip('2.0.0'))
  const before = listOf(dataOf(folder))
  badly(await runScript(folder, script, ['-Update', '-From', from]).over, refused)
  badly(await runScript(folder, script, ['-Remove', '-Yes']).over, refused)
  same(listOf(dataOf(folder)), before)
}
await check('neither an update nor removing, and a second start goes through', async () => {
  const folder = installed()
  const script = join(dataOf(folder), 'app', 'setup', SCRIPT)
  const first = runScript(folder, script, [], {}, { STAY: '1' })
  await until(() => first.said().includes('runs with'), 'the app')
  await isRefused(folder)
  isApp(well(await runScript(folder, script).over))
  killAll(first.child)
  await first.over
  well(await runScript(folder, script, ['-Update', '-From', join(folder, 'two.zip')]).over)
})
await check('nor when it runs with another Node; what a killed one has left does not count', async () => {
  const folder = installed()
  const other = createServer((_req, res) => { res.end('{ "app": "midnight-avatars" }') })
  await new Promise((resolve) => { other.listen(0, '127.0.0.1', resolve) })
  put(dataOf(folder), [['running.json', JSON.stringify({ port: other.address().port })]])
  await isRefused(folder)
  other.closeAllConnections()
  await new Promise((resolve) => { other.close(resolve) })
  well(await runScript(folder, join(dataOf(folder), 'app', 'setup', SCRIPT), ['-Remove', '-Yes']).over)
})
await check('an npm that has lost its window is not worked against', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  seedNode(folder)
  const real = served.get('/needed.tgz')
  served.set('/needed.tgz', () => {})
  let pid
  try {
    const { child } = runScript(folder, script)
    await until(() => asked.some(([path]) => path === '/needed.tgz'), 'npm')
    pid = Number(spawnSync(powershell, ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${child.pid}' | Where-Object Name -eq 'node.exe').ProcessId`], { encoding: 'utf8', windowsHide: true }).stdout)
    // Only PowerShell: npm keeps the pipes of its output open, so its end is not waited for.
    child.kill()
    await once(child, 'exit')
    badly(await runScript(folder, script).over, refused)
  } finally {
    served.set('/needed.tgz', real)
    if (pid > 0) process.kill(pid)
  }
  isApp(well(await runScript(folder, script).over))
})

console.log('== 8. administrator rights ==')
const RIGHTS = 'This window has administrator rights. Everything that is started from it gets them too, also Claude Code and every command it runs.'
await check('it knows whether its window has them', async () => {
  const [test] = /function Test-Administrator \{[\s\S]+?\n {2}\}/.exec(scriptText)
  // The other way to see it: such a window has a high label.
  const { said } = await startShell(asCommand(`${test}; "$(Test-Administrator) $([bool](whoami.exe /groups | Select-String -SimpleMatch 'S-1-16-12288'))"`), envFor(newFolder())).over
  assert(['True True', 'False False'].includes(said.trim()), said)
})
await check('installing, starting and updating ask first, and only a yes goes on', async () => {
  const folder = newFolder()
  const script = cloneIn(folder)
  const asAdministrator = { isAdministrator: true }
  const refused = 'Nothing was installed or started. Open PowerShell without administrator rights, and start this again there.'
  // A no, -Yes, and nobody to ask.
  for (const [answers, args] of [[[false], []], [null, ['-Yes']], [null, ['-Yes', '-NoStart']], [null, []]]) {
    assert(badly(await runScript(folder, script, args, { ...asAdministrator, answers }).over, refused).includes(RIGHTS))
    same([existsSync(dataOf(folder)), asked], [false, []])
  }
  const said = well(await runScript(folder, script, [], { ...asAdministrator, answers: [true, false] }).over)
  isApp(said)
  assert(said.includes('Go on all the same? True'), said)
  // Also when everything is there.
  assert(!badly(await runScript(folder, script, ['-Yes'], asAdministrator).over, refused).includes('runs with'))
  assert(!well(await runScript(folder, script, ['-Yes'], { isAdministrator: false }).over).includes('administrator'))
  const other = installed()
  put(join(other, 'two'), appFiles('2.0.0'))
  const before = listOf(dataOf(other))
  for (const [answers, args] of [[[false], []], [null, ['-Yes']]]) badly(await runScript(other, aloneIn(other), ['-Update', '-From', join(other, 'two'), ...args], { ...asAdministrator, answers }).over, refused)
  same(listOf(dataOf(other)), before)
})
await check('removing goes on without asking that', async () => {
  const folder = installed()
  const said = well(await runScript(folder, join(dataOf(folder), 'app', 'setup', SCRIPT), ['-Remove'], { isAdministrator: true, answers: [true, false] }).over)
  assert(!said.includes('administrator') && !existsSync(dataOf(folder)), said)
})

console.log('== 9. removing ==')
/** All that the app says it writes, by the two files that name its places. */
const ownNames = ['host', 'setup'].flatMap(part => [...readFileSync(join(SETUP, '..', 'server', part, 'places.ts'), 'utf8').matchAll(/join\(DATA_DIR, '([^']+)'/g)]).map(([, name]) => name)
  // The app only reads the first one, and the user writes it. The other one belongs to WSL, and has checks of its own.
  .filter(name => name !== 'whisper-words.txt' && name !== 'linux')
/** Put files into models, tools and downloads, and into the record that they were fetched. */
const fetched = (folder, files, more = []) => {
  put(dataOf(folder), files)
  put(dataOf(folder), [['fetched.json', JSON.stringify({ files: [...files.map(([path, content]) => ({ path, bytes: Buffer.byteLength(content), sha256: checksum(content) })), ...more] })]])
}
/** What is fetched for the face lies in downloads until it is in the Linux, by the names of the list. */
const FACE = readFaceFiles(join(SETUP, '..')).files.map(({ name, ...file }) => ({ ...file, name, path: `downloads/${name}` }))
const OURS = [
  ['models/kokoro/onnx/model.onnx', 'a voice'], ['models/whisper/ggml-small.en.bin', 'a model'], ['tools/whisper/whisper-server.exe', 'a program'], ['tools/whisper/ggml.dll', 'a library'],
  ...FACE.map(({ path }) => [path, `all of ${path}`]),
]
/** Where files that are not whole yet lie in downloads, for every model that the app can fetch. */
const PARTS = (() => {
  const at = name => join('data', name)
  const places = { kokoroModelDir: at('models/kokoro'), turnModelPath: at('models/turn/turn.onnx'), vadModelPath: at('models/vad/vad.onnx') }
  const whisper = { program: at('tools/whisper/whisper-server.exe'), cudaProgram: at('tools/whisper-cuda/whisper-server.exe'), modelsDir: at('models/whisper'), downloadsDir: at('downloads') }
  const models = [...['fp32', 'fp16', 'q8', 'q4', 'q4f16'].flatMap(kokoroDtype => talkModels({ ...places, kokoroDtype })), ...whisperModels(whisper)]
  const fetcher = new ModelFetcher({ models, downloadsDir: at('downloads'), info: () => {} })
  return [...new Map(models.flatMap(model => model.files).map((file) => {
    const name = basename(fetcher.partPath(file))
    // Beside its place, when that is on another drive.
    return [name, { name, beside: join(dirname(placeOf(file)), name).slice('data'.length + 1).replaceAll('\\', '/'), isArchive: file.unpacked !== undefined }]
  })).values()]
})()
/** The same for the face. */
const FACE_PARTS = (() => {
  const fetcher = new ModelFetcher({ models: [], downloadsDir: join('data', 'downloads'), info: () => {} })
  return FACE.map(({ path, url, bytes, sha256 }) => fetcher.partPath({ url, path: join('data', path), bytes, sha256 }).slice('data'.length + 1).replaceAll('\\', '/'))
})()
/** All that the talk keeps for itself, by the names in its code. */
const TALK = ['voice-agent.ts', 'claude-start.ts', 'temp-folders.ts']
  .flatMap(file => [...readFileSync(join(SETUP, '..', 'server', 'talk', file), 'utf8').matchAll(/join\((?:TALK_DIR|dirname\(conversationPath\)), '([^']+)'\)/g)]).map(([, name]) => name)
/** What a talk leaves where temporary files go when it is ended in the middle. The numbers of processes on Windows can be divided by 4, so this one never runs. */
const LEFT = ['midnight-avatars-worker-Ab12Cd/channel', 'midnight-avatars-worker-Ab12Cd/mod/hooks/ask.mjs', 'midnight-avatars-worker-zZ9aB0/commands.jsonl', 'midnight-avatars-check/trial-1234-0a1b2c3d', 'midnight-avatars-check/made-0a1b2c3d']
const leftIn = (folder, names = LEFT) => put(folder, names.map(name => [name, name.endsWith('/channel') ? '1234' : 'x']))
/** What an app and a script leave that were ended in the middle of everything. */
const OWN = [
  ...PARTS.flatMap(({ name, beside, isArchive }) => [`downloads/${name}`, beside, ...isArchive ? [`downloads/${name}.unpacked/Release/more/ggml.dll`, `${beside}.unpacked/ggml.dll`] : []]),
  ...FACE_PARTS, 'downloads/node-24.24.0.zip', 'downloads/app-1.0.0.zip', 'downloads/at-work.lock', 'downloads/npm/_cacache/tmp/half', 'downloads/npm/_logs/a.log',
  ...TALK.filter(name => name.endsWith('.json')).flatMap(name => [`talk/${name}`, ...name === 'terminal-check.json' ? [] : [`talk/${name}.tmp`]]),
  ...LEFT.map(name => `talk/temp/${name}`), 'talk/terminal-check/trial-1234-0a1b2c3d',
  ...['node.new', 'node.old', 'app.new', 'app.old'].flatMap(name => [`${name}/${MARK}`, `${name}/more/half.bin`]),
  'settings.json.new', 'setup.json.new', 'fetched.json.new', 'face.json.new', 'tools/audio-duck.exe', 'tools/audio-duck.exe.new',
]
const fullOf = (folder) => {
  fetched(folder, OURS)
  put(dataOf(folder), OWN.map(name => [name, basename(name) === MARK ? checksum(name) : 'x']))
  leftIn(temporaryOf(folder))
  for (const name of ['talk/front-cwd', 'talk/terminal-check/made-0a1b2c3d', 'models/kokoro/empty']) mkdirSync(join(dataOf(folder), name), { recursive: true })
  for (const name of ownNames.filter(one => !existsSync(join(dataOf(folder), one)))) put(dataOf(folder), [[/\.\w+$/.test(name) ? name : `${name}/deep/er/file.bin`, 'x']])
}
await check('everything goes when the user says so, and nothing of Claude Code or beside the folder', async () => {
  const folder = installed()
  fullOf(folder)
  chmodSync(join(dataOf(folder), 'app', 'package.json'), 0o444)
  put(join(folder, 'home'), [['.claude/settings.json', '{}'], ['other.txt', 'x']])
  assert(ownNames.length > 8 && PARTS.length > 10 && TALK.length > 6 && FACE.length > 70, [ownNames.join(), PARTS.length, TALK.join(), FACE.length].join(' / '))
  assert(FACE_PARTS.every(path => /^downloads\/[^/]+\.[0-9a-f]{8}\.part$/.test(path)), FACE_PARTS.join())
  // What the user has put into the two folders that go as a whole is spoken of first, so that a no can save it.
  const inWhole = ['app/my-notes.txt', 'node/my-tool.cmd']
  put(dataOf(folder), inWhole.map(name => [name, 'x']))
  const whole = 'These folders in it go with everything in them: node.new, node.old, node, app.new, app.old, app. If something of your own is in there, take it out first.'
  assert(well(await removing(folder, [false])).includes(whole) && inWhole.every(name => existsSync(join(dataOf(folder), name))))
  const said = well(await removing(folder, [true, false]))
  assert(/Claude Code stays as it is, and so does WSL/.test(said) && said.includes('was removed') && !said.includes('something else'), said)
  assert(said.includes('  the app, its Node, the models and programs it has fetched, its settings and records'), said)
  same(listOf(temporaryOf(folder)), [])
  assert(said.includes(whole) && said.indexOf(whole) < said.indexOf('Delete it?'), said)
  same(listOf(join(folder, 'home'), ['AppData']), ['.claude/settings.json', 'AppData/', 'other.txt'])
  assert(well(await removing(folder, [], aloneIn(folder))).includes('nothing to remove'))
})
await check('a Node and a Claude Code that the user has already stay as they are, and so does PATH', async () => {
  const folder = installed()
  fullOf(folder)
  const theirs = new Map(['programs/nodejs/node.exe', 'AppData/Roaming/npm/some-tool.cmd', '.local/bin/claude.exe', '.claude.json', '.claude/settings.json'].map(name => [name, randomBytes(2000)]))
  const home = put(join(folder, 'home'), theirs)
  const env = { PATH: [join(home, 'programs', 'nodejs'), join(home, 'AppData', 'Roaming', 'npm'), join(home, '.local', 'bin'), process.env.PATH].join(';') }
  const before = userPath()
  const script = join(dataOf(folder), 'app', 'setup', SCRIPT)
  // The made-up Node is the first on PATH and is no program, so the app would not start with it.
  isApp(well(await runScript(folder, script, [], {}, env).over))
  const said = well(await runScript(folder, script, ['-Remove'], { answers: [true, false] }, env).over)
  assert(said.includes('If you no longer need Claude Code, remove it as Anthropic describes at https://code.claude.com/docs/en/setup.'), said)
  assert(!existsSync(dataOf(folder)))
  for (const [name, content] of theirs) assert(readFileSync(join(home, name)).equals(content), `${name} is another one`)
  same(userPath(), before, 'PATH of the user')
})
await check('avatars and memories stay when the user says so, with -Yes, and are told', async () => {
  for (const [answers, args] of [[[true, true], []], [null, ['-Yes']]]) {
    const folder = installed()
    fullOf(folder)
    const said = well(await removing(folder, answers, undefined, args))
    assert(said.includes('Your avatars and their memories are still in'), said)
    same(listOf(dataOf(folder)), ['avatars/ada/diary.md', 'avatars/user.md'])
  }
})
await check('no is no, and so is nobody to ask', async () => {
  const folder = installed()
  const before = listOf(dataOf(folder))
  for (const answers of [[false], null]) assert(well(await removing(folder, answers)).includes('Nothing was deleted.'))
  same(listOf(dataOf(folder)), before)
})
/** A path as it can be found in what the script says: PowerShell writes some letters of the test folder in another way. */
const shown = path => path.slice(path.lastIndexOf('\\home\\'))
await check('what a killed talk has left where temporary files go is told before the question, and goes; everything else there stays', async () => {
  const folder = installed()
  const place = leftIn(temporaryOf(folder))
  mkdirSync(join(place, 'midnight-avatars-worker-empty0'))
  // Names that are nearly theirs, one that lies deeper, a file with the name of a folder, and what is not of the app in a folder of it.
  const inCheck = ['midnight-avatars-check/.claude/settings.local.json', 'midnight-avatars-check/made-mine', 'midnight-avatars-check/notes.txt']
  const theirs = [
    'midnight-avatars-worker-mine/x.txt', 'midnight-avatars-worker-Ab12Cde/x.txt', 'midnight-avatars-worker-Ab12_d/x.txt', 'my-midnight-avatars-worker-Ab12Cd/x.txt', 'midnight-avatars-check2/x.txt', 'midnight-avatars-setup/x.txt', 'midnight-avatars-worker-aFile0',
    'deeper/midnight-avatars-worker-Ab12Cd/x.txt', 'film.mp4', ...inCheck,
  ].map(name => [name, randomBytes(500)])
  put(place, theirs)
  const before = listOf(place)
  const asks = well(await removing(folder, [false]))
  const words = asks.split(/\r?\n/).find(line => line.startsWith('  and what talks that were broken off have left in ')) ?? ''
  assert(words.endsWith(shown(place)) && asks.indexOf(words) < asks.indexOf('Delete it?'), asks)
  same(listOf(place), before)
  const said = well(await removing(folder, [true, false]))
  same([listOf(place), existsSync(dataOf(folder))], [theirs.map(([name]) => name).sort(), false])
  areTheSame(place, theirs)
  const told = /Not deleted, because it is in use or not the app's: (.*)\. It may/.exec(said)?.[1]
  same(told?.split(', ').map(shown).sort(), inCheck.map(name => shown(join(place, name))).sort(), said)
  // With nothing left there is nothing to tell.
  assert(!/broken off|Not deleted/.test(well(await removing(installed(), [true, false]))))
})
await check('what a talk has left goes only from a folder for temporary files that Node would take, and that is the user\'s own', async () => {
  const folder = installed()
  const home = join(folder, 'home')
  const at = (...names) => leftIn(join(folder, ...names))
  const elsewhere = at('drive', 'Temp')
  // Its path begins as that of the user folder does.
  const neighbour = at('home of another', 'Temp')
  mkdirSync(join(home, 'way'))
  symlinkSync(elsewhere, join(home, 'linked'), 'junction')
  symlinkSync(dirname(elsewhere), join(home, 'way', 'linked'), 'junction')
  const all = listOf(elsewhere)
  well(await removing(folder, [true, false], undefined, [], { TEMP: elsewhere, TMP: elsewhere }))
  assert(!existsSync(dataOf(folder)))
  for (const TEMP of [elsewhere, neighbour, join(home, 'linked'), join(home, 'way', 'linked', 'Temp'), `${home}\\..\\drive\\Temp`]) {
    assert(well(await removing(folder, [], aloneIn(folder), [], { TEMP, TMP: TEMP })).includes('nothing to remove'), TEMP)
  }
  same([listOf(elsewhere), listOf(neighbour)], [all, all])
  // TEMP comes before TMP, and an empty one counts for none. The names may be short ones, and end with \\.
  const [first, second] = [leftIn(join(home, 'a long name', 'Temp')), leftIn(join(home, 'second'))]
  const { said: short } = await startShell(asCommand(`(New-Object -ComObject Scripting.FileSystemObject).GetFolder(${quoted(first)}).ShortPath`), envFor(folder)).over
  const removes = async (env) => { assert(well(await removing(folder, [true], aloneIn(folder), [], env)).includes('was removed.')) }
  await removes({ TEMP: `${short.trim().toUpperCase()}\\`, TMP: second })
  same([listOf(first), listOf(second)], [[], all], `by the name ${short.trim()}`)
  await removes({ TEMP: '', TMP: second })
  same([listOf(second), listOf(elsewhere), listOf(neighbour)], [[], all, all])
  assert(well(await removing(folder, [], aloneIn(folder), [], { TEMP: second, TMP: second })).includes('nothing to remove'))
})
await check('links where temporary files go are not entered and not deleted, and one in what a talk has left goes itself', async () => {
  const folder = installed()
  const place = temporaryOf(folder)
  const elsewhere = leftIn(join(folder, 'elsewhere'))
  const all = listOf(elsewhere)
  mkdirSync(place, { recursive: true })
  const links = ['midnight-avatars-check', 'midnight-avatars-worker-Li12Nk']
  for (const name of links) symlinkSync(elsewhere, join(place, name), 'junction')
  assert(!well(await removing(folder, [false])).includes('broken off'))
  leftIn(place, ['midnight-avatars-worker-Ab12Cd/channel'])
  symlinkSync(elsewhere, join(place, 'midnight-avatars-worker-Ab12Cd', 'linked'), 'junction')
  well(await removing(folder, [true, false]))
  same([readdirSync(place).sort(), listOf(elsewhere)], [links, all])
})
await check('what a talk that still runs has there stays and is named, and goes once it has ended', async () => {
  const folder = installed()
  const place = leftIn(temporaryOf(folder))
  const inUse = [['midnight-avatars-worker-Run123/channel', String(process.pid)], ['midnight-avatars-worker-Run123/commands.jsonl', 'x'], [`midnight-avatars-check/trial-${process.pid}-ffffffff`, ''], ['midnight-avatars-check/made-ffffffff', '']]
  put(place, inUse)
  const said = well(await removing(folder, [true, false]))
  // The whole folder of the trials: what was made in there does not name its process.
  same([listOf(place), existsSync(dataOf(folder))], [[...inUse.map(([name]) => name), ...LEFT.filter(name => name.includes('-check/'))].sort(), false])
  const told = /Not deleted, because it is in use or not the app's: (.*)\. It may have words of your talks in it\./.exec(said)?.[1]
  same(told?.split(', ').map(shown), ['midnight-avatars-check', 'midnight-avatars-worker-Run123'].map(name => shown(join(place, name))), said)
  put(place, [['midnight-avatars-worker-Run123/channel', '1234']])
  renameSync(join(place, `midnight-avatars-check/trial-${process.pid}-ffffffff`), join(place, 'midnight-avatars-check/trial-1234-ffffffff'))
  well(await removing(folder, [true], aloneIn(folder)))
  same(listOf(place), [])
})
await check('one of them that another program holds stops nothing: the rest goes, it is named, and the next removing takes it', async () => {
  const folder = installed()
  const place = leftIn(temporaryOf(folder))
  const other = startShell(asCommand(`$file = [IO.File]::Open(${quoted(join(place, LEFT[0]))}, 'Open', 'Read', 'Read'); 'there'; Start-Sleep 60`), envFor(folder))
  await until(() => other.said().includes('there'), 'the other program')
  const said = well(await removing(folder, [true, false]))
  assert(said.includes(`${shown(join(place, dirname(LEFT[0])))}. It may`) && said.includes('Midnight Avatars was removed.'), said)
  same([existsSync(dataOf(folder)), readdirSync(place)], [false, [dirname(LEFT[0])]])
  killAll(other.child)
  await other.over
  well(await removing(folder, [true], aloneIn(folder)))
  same(listOf(place), [])
  assert(well(await removing(folder, [], aloneIn(folder))).includes('nothing to remove'))
})
await check('what somebody else has put there stays, and is named', async () => {
  const folder = installed()
  put(dataOf(folder), [['holiday.txt', 'x']])
  const said = well(await removing(folder, [true, false]))
  assert(said.includes('something else lies in it: holiday.txt.'), said)
  same(listOf(dataOf(folder)), ['holiday.txt'])
})
/** What the user has put among the app's own things, some of it under names that are nearly theirs. */
const THEIRS = [
  ['downloads/film.mp4', 'downloads/my.whl', 'downloads/LICENSE', 'downloads/LICENSE.0a1b2c3.part', 'downloads/my LICENSE.0a1b2c3d.part'],
  ['downloads/ditto/core/mine.py', 'downloads/ditto/a.py.0a1b2c3d.part', 'downloads/models/a.pth.0a1b2c3d.part'],
  ['downloads/thesis.0a1b2c3d.part', 'downloads/node-v24.24.0-win-x64.zip', 'downloads/my app-1.0.0.zip', 'downloads/more/voice.bin.0a1b2c3d.part', 'downloads/a.zip.0a1b2c3d.part/mine.txt', 'downloads/npm/_mine/x.txt', 'whisper-words.txt'],
  ['talk/mine.txt', 'talk/models.json.bak', 'talk/front-cwd/notes.txt', 'talk/terminal-check/.claude/settings.local.json', 'talk/temp/midnight-avatars-worker-mine/x.txt', 'talk/temp/midnight-avatars-worker-Ab12Cd', `talk/${'long '.repeat(24)}name/${'long '.repeat(24)}name.txt`, 'settings.json.bak', 'face.json.bak'],
]
await check('what the user has put into downloads and talk stays beside what is the app\'s, and is named', async () => {
  for (const names of THEIRS) {
    const folder = installed()
    fullOf(folder)
    const theirs = names.map(name => [name, randomBytes(500)])
    // One of them has the name of a folder of the app.
    for (const [name] of theirs) rmSync(join(dataOf(folder), name), { recursive: true, force: true })
    put(dataOf(folder), theirs)
    const said = well(await removing(folder, [true, false]))
    same(listOf(dataOf(folder)), [...names].sort())
    areTheSame(dataOf(folder), theirs)
    for (const name of names) assert(said.includes(name.replaceAll('/', '\\')), `${name} is not named: ${said}`)
  }
})
await check('the names are those that the app gives: its own code writes them, and removing leaves nothing', async () => {
  const at = name => JSON.stringify(pathToFileURL(join(SETUP, '..', 'server', name)).href)
  const code = `const { join } = await import('node:path')
    const [{ beginTrial, makeSpool, TRIAL_FOLDER, trialFolderForWsl }, { TALK_DIR }, { LastConversation }] = await Promise.all([import(${at('talk/temp-folders.ts')}), import(${at('host/places.ts')}), import(${at('talk/last-conversation.ts')})])
    makeSpool()
    for (const folder of [TRIAL_FOLDER, trialFolderForWsl()]) beginTrial(folder, '0a1b2c3d')
    new LastConversation(join(TALK_DIR, 'conversation.json'), console.log).keep('0a1b2c3d-0000-0000-0000-000000000000', 'x')`
  // Where the folder for temporary files is not in the user's own, the talk makes one in the folder of the app.
  for (const [isUsual, inData] of [[true, 2], [false, 4]]) {
    const folder = newFolder()
    const temporary = isUsual ? temporaryOf(folder) : join(folder, 'other temp')
    mkdirSync(temporary, { recursive: true })
    const env = { TEMP: temporary, TMP: temporary }
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: envFor(folder, env), encoding: 'utf8', windowsHide: true })
    assert(status === 0, `${stdout}${stderr}`)
    const written = listOf(dataOf(folder))
    assert(written.length === inData && written.every(name => name.startsWith('talk/')), written.join())
    same(listOf(temporary).length, 4 - inData)
    assert(!/something else|Not deleted/.test(well(await removing(folder, [true], aloneIn(folder), [], env))))
    same([existsSync(dataOf(folder)), listOf(temporary)], [false, []])
  }
})
await check('downloads, talk, node, app and avatars may be links: they and what they lead to stay, and are named', async () => {
  const folder = installed()
  fullOf(folder)
  const names = ['app', 'avatars', 'downloads', 'node', 'talk']
  const before = names.map((name) => {
    const [place, elsewhere] = [join(dataOf(folder), name), join(folder, `large ${name}`)]
    renameSync(place, elsewhere)
    symlinkSync(elsewhere, place, 'junction')
    return listOf(elsewhere)
  })
  // There is no question about avatars that are not deleted.
  const said = well(await removing(folder, [true]))
  same([names.map(name => listOf(join(folder, `large ${name}`))), listOf(dataOf(folder))], [before, names])
  assert(names.every(name => new RegExp(`something else lies in it: .*\\b${name}\\b`).test(said)) && said.includes('everything in them: node.new, node.old, app.new, app.old. '), said)
})
await check('a Whisper and a model of the user\'s own stay beside ours, and so does a file of ours that is another one now', async () => {
  const folder = installed()
  fullOf(folder)
  const theirs = ['models/whisper/ggml-medium.bin', 'tools/whisper/whisper-cli.exe', 'tools/whisper-cuda/whisper-server.exe', 'tools/half.part', 'models/whisper/mine.bin.part', 'models/0a1b2c3d.part'].map(name => [name, randomBytes(500)])
  // The record knows them with another size, and with the same one.
  theirs.push(['models/kokoro/onnx/model.onnx', randomBytes(501)], ['models/whisper/ggml-small.en.bin', 'A model'])
  put(dataOf(folder), theirs)
  const said = well(await removing(folder, [true, false]))
  assert(said.includes('Everything else that you have put there yourself stays.'), said)
  const names = theirs.map(([name]) => name).sort()
  same(listOf(dataOf(folder)), names)
  areTheSame(dataOf(folder), theirs)
  for (const name of names) assert(said.includes(name.replaceAll('/', '\\')), `${name} is not named: ${said}`)
})
await check('the record is understood as the app writes it, server/setup/record.ts', async () => {
  const folder = installed()
  const data = dataOf(folder)
  const record = new FetchedRecord(data)
  put(data, [['fetched.json', '{ "files": [] }'], ['downloads/voice.part', 'a voice'], ['downloads/unpacked/whisper-server.exe', 'a program'], ['downloads/unpacked/more/ggml é.dll', 'a library'], ['models/mine.bin', 'inside']])
  await record.put(join(data, 'downloads', 'voice.part'), join(data, 'models', 'kokoro', 'voice.onnx'))
  await record.put(join(data, 'downloads', 'unpacked'), join(data, 'tools', 'whisper'))
  assert(existsSync(join(data, 'tools', 'whisper', 'more', 'ggml é.dll')) && existsSync(join(data, 'models', 'kokoro', 'voice.onnx')))
  well(await removing(folder, [true, false]))
  same(listOf(data), ['models/mine.bin'])
})
await check('a record that names what is not the app\'s deletes nothing of it', async () => {
  const folder = installed()
  const outside = [['home/x', 'outside'], ['x', 'outside'], ['elsewhere/voice.onnx', 'outside'], ['elsewhere/deep/voice.onnx', 'outside'], ['elsewhere 2/voice.onnx', 'outside']]
  const inside = [['models/whisper/mine.bin', 'inside'], ['holiday.txt', 'inside'], ['models/empty.bin', '']]
  put(folder, outside)
  put(dataOf(folder), inside)
  mkdirSync(join(dataOf(folder), 'tools'))
  symlinkSync(join(folder, 'elsewhere'), join(dataOf(folder), 'models', 'linked'), 'junction')
  symlinkSync(join(folder, 'elsewhere'), join(dataOf(folder), 'tools', 'whisper'), 'junction')
  mkdirSync(join(dataOf(folder), 'downloads'))
  symlinkSync(join(folder, 'elsewhere 2'), join(dataOf(folder), 'downloads', 'ditto'), 'junction')
  const x = join(folder, 'x')
  const paths = [
    '../x', '..\\x', '..\\..\\x', 'models/../../x', 'models\\..\\..\\x', 'models/.. /../x', 'models/whisper/../../../x', x, x.replaceAll('\\', '/'), `\\\\?\\${x}`, `\\\\localhost\\${x.replace(':', '$')}`, x.slice(2), `models/${x}`,
    'models/linked/voice.onnx', 'models/linked/deep/voice.onnx', 'tools/whisper/voice.onnx', 'holiday.txt', '/holiday.txt', './holiday.txt', 'models/../holiday.txt',
    'downloads/ditto/voice.onnx', 'downloads/../../x', 'downloads/../holiday.txt',
  ]
  const entries = [
    ...paths.map(path => path.includes('holiday') ? { path, bytes: 6, sha256: checksum('inside') } : { path, bytes: 7, sha256: checksum('outside') }), ...['models', 'models/', 'models/whisper', 'models/linked', 'tools/whisper', 'avatars', 'avatars/user.md'].map(path => ({ path, bytes: 0, sha256: checksum('') })),
    ...[{ path: 'models/whisper/mine.bin' }, { path: 'models/whisper/mine.bin', bytes: null }, { path: ['models/whisper/mine.bin'], bytes: 6 }, { bytes: 6 }].map(one => ({ ...one, sha256: checksum('inside') })),
    ...[undefined, null, '', 5, [checksum('inside')], checksum('outside')].map(sha256 => ({ path: 'models/whisper/mine.bin', bytes: 6, sha256 })),
    { path: 'models/empty.bin' }, { path: 'models/empty.bin', bytes: null }, { path: 'models/empty.bin', bytes: 0 }, null, 'models/whisper/mine.bin', 7,
  ]
  fetched(folder, [['models/ours.bin', 'ours']], entries)
  const said = well(await removing(folder, [true, true]))
  areTheSame(folder, outside)
  areTheSame(dataOf(folder), inside)
  same(listOf(dataOf(folder), ['linked', 'whisper']), ['avatars/ada/diary.md', 'avatars/user.md', 'downloads/ditto', 'holiday.txt', 'models/empty.bin', 'models/linked', 'models/whisper/', 'tools/whisper'])
  for (const name of ['holiday.txt', 'models\\linked', 'tools\\whisper', 'downloads\\ditto']) assert(said.includes(name), said)
})
await check('models may be a link: neither it nor what it leads to is touched', async () => {
  const folder = installed()
  const elsewhere = put(join(folder, 'elsewhere'), [['voice.onnx', 'a voice'], ['half.onnx.part', 'half']])
  symlinkSync(elsewhere, join(dataOf(folder), 'models'), 'junction')
  put(dataOf(folder), [['fetched.json', JSON.stringify({ files: [{ path: 'models/voice.onnx', bytes: 7, sha256: checksum('a voice') }] })]])
  const said = well(await removing(folder, [true, false]))
  assert(said.includes('something else lies in it: models.'), said)
  same([listOf(elsewhere), readdirSync(dataOf(folder))], [['half.onnx.part', 'voice.onnx'], ['models']])
})
await check('without a record, or with one that cannot be read, nothing whole in models, tools and downloads is deleted, and that is said', async () => {
  for (const record of [undefined, '', 'x', '{ "files": [', '{}', '[]', 'null', '{ "files": null }', '{ "files": { "path": "models/kokoro/onnx/model.onnx", "bytes": 7 } }']) {
    const folder = installed()
    fullOf(folder)
    const file = join(dataOf(folder), 'fetched.json')
    if (record === undefined) rmSync(file)
    else writeFileSync(file, record)
    const whole = new Set(FACE.map(({ path }) => path))
    const there = () => listOf(dataOf(folder)).filter(name => /^(models|tools)\//.test(name) || whole.has(name))
    const before = there()
    const said = well(await removing(folder, [true, false]))
    assert(/Every whole file in .+\\models and .+\\tools and .+\\downloads stays, because no record can be read/.test(said), said)
    assert(!said.includes('the models and programs it has fetched'), said)
    same([there(), readdirSync(dataOf(folder)).sort(), listOf(join(dataOf(folder), 'downloads')).length], [before, ['downloads', 'models', 'tools'], FACE.length], String(record))
  }
  // With nothing in them, there is nothing to say.
  const folder = installed()
  assert(!well(await removing(folder, [true, false])).includes('no record'))
  assert(!existsSync(dataOf(folder)))
})
await check('a record that another program holds is waited for, and then nothing at all is deleted', async () => {
  const folder = installed()
  fullOf(folder)
  const before = listOf(dataOf(folder))
  const other = startShell(asCommand(`$file = [IO.File]::Open(${quoted(join(dataOf(folder), 'fetched.json'))}, 'Open', 'Read', 'None'); 'there'; Start-Sleep 60`), envFor(folder))
  await until(() => other.said().includes('there'), 'the other program')
  badly(await removing(folder, []), 'fetched.json')
  same(listOf(dataOf(folder)), before)
  killAll(other.child)
  await other.over
  well(await removing(folder, [true, false]))
  assert(!existsSync(dataOf(folder)))
})
await check('a model that another program holds is a fault, and the next removing still knows it', async () => {
  const folder = installed()
  fullOf(folder)
  const model = join(dataOf(folder), 'models', 'whisper', 'ggml-small.en.bin')
  const other = startShell(asCommand(`$file = [IO.File]::Open(${quoted(model)}, 'Open', 'Read', 'None'); 'there'; Start-Sleep 60`), envFor(folder))
  await until(() => other.said().includes('there'), 'the other program')
  badly(await removing(folder, [true, false]), 'Close what still uses the folder')
  assert(existsSync(model) && existsSync(join(dataOf(folder), 'fetched.json')))
  killAll(other.child)
  await other.over
  well(await removing(folder, [true, false]))
  assert(!existsSync(dataOf(folder)))
})
await check('links are deleted, and what they lead to stays', async () => {
  const folder = installed()
  const elsewhere = put(join(folder, 'elsewhere'), [['deep/file.txt', 'x'], ['pictures/me.jpg', 'x']])
  symlinkSync(join(elsewhere, 'deep'), join(dataOf(folder), 'app', 'node_modules', 'linked'), 'junction')
  symlinkSync(join(elsewhere, 'pictures'), join(dataOf(folder), 'avatars', 'ada', 'pictures'), 'junction')
  symlinkSync(join(elsewhere, 'gone'), join(dataOf(folder), 'avatars', 'nowhere'), 'junction')
  well(await removing(folder, [true, false]))
  assert(!existsSync(dataOf(folder)))
  same(listOf(elsewhere), ['deep/file.txt', 'pictures/me.jpg'])
})
await check('the data folder itself may be a link to another drive', async () => {
  const folder = newFolder()
  const elsewhere = join(folder, 'large drive')
  mkdirSync(elsewhere)
  mkdirSync(join(folder, 'home'))
  symlinkSync(elsewhere, dataOf(folder), 'junction')
  const script = cloneIn(folder)
  isApp(well(await runScript(folder, script).over))
  same(readdirSync(elsewhere).sort(), ['downloads', 'node'])
  assert(well(await removing(folder, [true], script)).includes(`${join(folder, 'my copy').slice(-7)} stays.`))
  same([existsSync(dataOf(folder)), readdirSync(elsewhere), existsSync(join(folder, 'my copy', 'server'))], [false, [], true])
})
await check('the data folder may be a link to a folder with other things in it: they stay, and nothing is installed over them', async () => {
  const folder = newFolder()
  const theirs = [['app/thesis.docx', 'x'], ['node/my-server.js', 'x'], ['app.old/a.txt', 'x'], ['downloads/photo.jpg', 'x'], ['talk/b.txt', 'x'], ['other.txt', 'x']]
  const elsewhere = put(join(folder, 'D projects'), theirs)
  mkdirSync(join(folder, 'home'))
  symlinkSync(elsewhere, dataOf(folder), 'junction')
  badly(await runScript(folder, cloneIn(folder)).over, 'node was not put there by this script')
  const said = well(await removing(folder, [true], aloneIn(folder)))
  assert(!/the app,|its Node|everything in them/.test(said) && said.includes('something else lies in it: app, app.old, node, other.txt, downloads\\photo.jpg, talk\\b.txt.'), said)
  same(listOf(elsewhere), theirs.map(([name]) => name).sort())
  // The same with an app of ours in it.
  for (const name of ['app', 'app.old', 'node']) rmSync(join(elsewhere, name), { recursive: true })
  isApp(well(await runScript(folder, aloneIn(folder), [], { app: appZip('1.0.0') }).over))
  well(await removing(folder, [true]))
  same(listOf(elsewhere), ['downloads/photo.jpg', 'other.txt', 'talk/b.txt'])
})
await check('broken off by a file in use, it says so, and can be started again by its own script', async () => {
  const folder = installed()
  fullOf(folder)
  const app = join(dataOf(folder), 'app')
  put(app, [['tests/last.txt', 'x']])
  const other = startShell(asCommand(`$file = [IO.File]::Open(${quoted(join(app, 'tests', 'last.txt'))}, 'Open', 'Read', 'None'); 'there'; Start-Sleep 60`), envFor(folder))
  await until(() => other.said().includes('there'), 'the other program')
  badly(await removing(folder, [true, false]), 'Close what still uses the folder, and start this again to delete the rest.')
  // Its mark and this script are still there, and what makes it an app is not.
  same(listOf(app), [MARK, `setup/${SCRIPT}`, 'setup/fixed.json', 'tests/last.txt'].sort())
  same(readdirSync(dataOf(folder)), ['app'])
  killAll(other.child)
  await other.over
  well(await removing(folder, [true]))
  assert(!existsSync(dataOf(folder)))
})
await check('broken off at the very first file of a folder, that one is not taken for whole, and a start fetches it anew', async () => {
  const folder = installed()
  const first = join(put(join(dataOf(folder), 'node'), [['a.txt', 'x']]), 'a.txt')
  const other = startShell(asCommand(`$file = [IO.File]::Open(${quoted(first)}, 'Open', 'Read', 'None'); 'there'; Start-Sleep 60`), envFor(folder))
  await until(() => other.said().includes('there'), 'the other program')
  badly(await removing(folder, [true, true]), 'Close what still uses the folder')
  same(['a.txt', 'node.exe', MARK].map(name => existsSync(join(dataOf(folder), 'node', name))), [true, false, true])
  killAll(other.child)
  await other.over
  isApp(well(await runScript(folder, join(dataOf(folder), 'app', 'setup', SCRIPT)).over))
  same(asked.map(([path]) => path), ['/node.zip'])
})
await check('ended in the middle of a folder, removing goes on with it, and a start makes it anew', async () => {
  for (const then of ['remove', 'start']) {
    const folder = newFolder()
    const script = cloneIn(folder)
    const node = wholeNodeZip()
    asked.length = 0
    isApp(well(await runScript(folder, script, [], { node }).over))
    const place = join(dataOf(folder), 'node')
    await endedWhen(folder, script, ['-Remove', '-Yes'], { node }, () => !existsSync(join(place, 'node.exe')))
    assert(existsSync(join(place, MARK)), 'it has lost its mark')
    if (then === 'start') {
      isApp(well(await runScript(folder, script, [], { node }).over))
      isTidy(folder, ['downloads', 'node'])
      // Node came once more.
      same(asked.filter(([path]) => path === '/node.zip').length, 2)
    }
    well(await runScript(folder, script, ['-Remove', '-Yes'], { node }).over)
    assert(!existsSync(dataOf(folder)))
  }
})
await check('an app that was removed by half counts as none, and is installed anew', async () => {
  const folder = installed()
  put(join(dataOf(folder), 'app.old'), [[MARK, checksum('')], ['server/app/main.ts', 'half of one']])
  const app = join(dataOf(folder), 'app')
  for (const name of ['package.json', 'server']) rmSync(join(app, name), { recursive: true })
  badly(await runScript(folder, aloneIn(folder)).over, 'has to be started from its downloaded folder')
  isApp(well(await runScript(folder, aloneIn(folder), [], { app: appZip('1.0.0') }).over))
  isTidy(folder, ['app', 'avatars', 'downloads', 'node', 'settings.json'])
  isUntouched(folder)
})
for (const name of ['a&b', '%TEMP%', '[ab] (1)', '$(whoami)', "it's; exit", 'x`n^!', '\u00df\u6f22\u5b57']) {
  await check(`a user folder below ${JSON.stringify(name)}: removing finds what is the app's, and leaves the rest`, async () => {
    const folder = join(newFolder(), name)
    seedNode(folder)
    seedApp(folder)
    fullOf(folder)
    const theirs = [['app.old/a [b].txt', 'x'], ['downloads/film.mp4', 'x'], ['talk/a & b.txt', 'x'], ['whisper-words.txt', 'Ada']]
    rmSync(join(dataOf(folder), 'app.old'), { recursive: true })
    put(dataOf(folder), theirs)
    const wsl = withLinux(folder)
    const said = well(await removing(folder, [true, false]))
    same([listOf(dataOf(folder)), listOf(temporaryOf(folder))], [theirs.map(([one]) => one).sort(), []])
    assert(said.includes('something else lies in it: app.old, whisper-words.txt, downloads\\film.mp4, talk\\a & b.txt.'), said)
    same(wsl.ids(), THEIR_IDS)
    // A link that is refused, and a start as administrator, below the same name.
    const script = cloneIn(folder)
    rmSync(join(dataOf(folder), 'app.old'), { recursive: true })
    const elsewhere = put(join(folder, 'other'), [['theirs.txt', 'x']])
    symlinkSync(elsewhere, join(folder, 'my copy', 'node_modules'), 'junction')
    badly(await runScript(folder, script, [], { isAdministrator: true, answers: [true, false] }).over, 'is a link, and npm would empty')
    same(listOf(elsewhere), ['theirs.txt'])
  })
}

console.log('== 10. removing the face ==')
/** Every one of these starts what stands in for WSL. */
const checkFace = (name, body) => hasWsl || !isWanted(name) ? check(name, body) : skip(name)
/** The two calls that may be made, and how: nothing to read, no window, and not in the window of the script either. */
const CALLS = ['--terminate', '--unregister'].map(what => `${what} ${LINUX_NAME}, nothing to read, alone, UTF-8`)
const DISK = 'linux/ext4.vhdx'
const LINUX_GOES = `  and its own Linux in WSL, ${LINUX_NAME}, with everything in it`
const linesOf = said => said.trim().split(/\r?\n/)
await checkFace('the app\'s own Linux goes with everything in it: that is said first, and WSL is told to do only two things', async () => {
  const folder = installed()
  fullOf(folder)
  const wsl = withLinux(folder)
  const before = listOf(dataOf(folder))
  // No, and nobody to ask.
  for (const answers of [[false], null]) {
    const said = well(await removing(folder, answers))
    assert(linesOf(said).includes(LINUX_GOES) && said.indexOf(LINUX_GOES) < said.indexOf('Nothing was deleted.'), said)
    assert(said.includes('Claude Code stays as it is, and so does WSL with every Linux of your own in it.'), said)
  }
  same([wsl.calls(), wsl.ids(), listOf(dataOf(folder))], [[], [...THEIR_IDS, OUR_ID].sort(), before])
  mkdirSync(wslEntryOf(folder), { recursive: true })
  const said = well(await removing(folder, [true, false]))
  same([wsl.calls(), wsl.ids(), existsSync(dataOf(folder)), readdirSync(dirname(wslEntryOf(folder)))], [CALLS, THEIR_IDS, false, []], said)
  assert(said.includes(`Removing the Linux ${LINUX_NAME}.`) && said.includes('Midnight Avatars was removed.') && !said.includes('something else'), said)
})
await checkFace('it is known also when the note was written before it had an id, and however Windows writes the folder', async () => {
  const upper = text => text.toUpperCase()
  for (const [linux, note] of [
    [{}, { id: undefined }], [{ name: upper(LINUX_NAME) }, {}], [{ id: upper(OUR_ID) }, { id: OUR_ID.toLowerCase() }],
    [folder => ({ folder: `${upper(linuxOf(folder))}\\` }), folder => ({ folder: linuxOf(folder).replaceAll('\\', '/') })],
  ]) {
    const folder = installed()
    const of = what => typeof what === 'function' ? what(folder) : what
    const wsl = withLinux(folder, { linuxes: [oursIn(folder, of(linux))], note: noteOf(folder, of(note)) })
    well(await removing(folder, null, undefined, ['-Yes']))
    same([wsl.calls(), wsl.ids(), listOf(dataOf(folder))], [CALLS, THEIR_IDS, ['avatars/ada/diary.md', 'avatars/user.md']], JSON.stringify([linux, note]))
  }
})
/** A Linux that stands where the app's own would, although the app has not brought it in, or the note does not fit. */
const others = {
  'by its note': [
    ['no note', { note: () => null }],
    ['a broken one', { note: () => '{' }],
    ['a note of something else', { note: () => '[]' }],
    ['a note without a Linux', { note: () => '{ "preparedAt": 1, "steps": {}, "files": [] }' }],
    ['a note with a word for a Linux', { note: () => `{ "linux": "${LINUX_NAME}" }` }],
    ['no folder in the note', { note: folder => noteOf(folder, { folder: undefined }) }],
    ['a number for the folder', { note: folder => noteOf(folder, { folder: 5 }) }],
    ['another id', { note: folder => noteOf(folder, { id: OUR_ID.replace('3', '4') }) }],
    ['an empty id', { note: folder => noteOf(folder, { id: '' }) }],
    ['null for the id', { note: folder => noteOf(folder, { id: null }) }],
    ['another folder in the note', { note: folder => noteOf(folder, { folder: 'D:\\linux' }) }],
    ['another name in the note', { note: folder => noteOf(folder, { name: 'Ubuntu' }) }],
    // Somebody has written into the note what fits a Linux of the user's.
    ['another folder in both', {
      note: folder => noteOf(folder, { folder: 'D:\\mine' }), linuxes: folder => [oursIn(folder, { folder: 'D:\\mine' })],
    }],
    ['another name in both', { note: folder => noteOf(folder, { name: 'Debian' }), linuxes: folder => [oursIn(folder, { name: 'Debian' })] }],
  ],
  'by what Windows says': [
    ['it lies elsewhere', { linuxes: folder => [oursIn(folder, { folder: 'D:\\mine' })] }],
    ['another one lies in the folder', { linuxes: folder => [oursIn(folder, { name: 'Debian' })] }],
    ['a second one of that name', { linuxes: folder => [oursIn(folder), oursIn(folder, { id: OUR_ID.replace('3', '4'), folder: 'D:\\mine' })] }],
    ['another one in the folder as well', { linuxes: folder => [oursIn(folder), oursIn(folder, { id: OUR_ID.replace('3', '4'), name: 'Debian' })] }],
    // For PowerShell the two are the same word, and for Windows they are not the same folder.
    ['ss for \u00df', { linuxes: folder => [oursIn(folder, { folder: linuxOf(folder).replace('stra\u00dfe', 'strasse') })] }],
  ],
}
for (const [why, cases] of Object.entries(others)) {
  await checkFace(`a Linux that is not the app's stays, WSL is not even started, and it is named: ${why}`, async () => {
    for (const [what, { note = noteOf, linuxes = folder => [oursIn(folder)] }] of cases) {
      const folder = join(newFolder(), 'stra\u00dfe')
      seedNode(folder)
      seedApp(folder)
      const known = linuxes(folder)
      const wsl = withLinux(folder, { note: note(folder), linuxes: known })
      const ids = wsl.ids()
      mkdirSync(wslEntryOf(folder), { recursive: true })
      const said = well(await removing(folder, [true]))
      assert(existsSync(wslEntryOf(folder)), what)
      same([wsl.calls(), wsl.ids(), listOf(dataOf(folder)), readFileSync(join(dataOf(folder), DISK), 'utf8')], [[], ids, [DISK], 'a disk'], what)
      const named = linesOf(said).filter(line => /^The Linux .+ stays, because this app has not put it there\.$/.test(line))
      const wanted = what.startsWith('a second') || what.endsWith('as well') ? 1 : known.length
      assert(named.length === wanted && !said.includes('its own Linux') && !named.join().includes('?\\') && said.indexOf(named[0]) < said.indexOf('Delete it?'), `${what}: ${said}`)
      assert(said.includes('something else lies in it: linux.'), `${what}: ${said}`)
    }
  })
}
await checkFace('a folder of that name without a note stays and is named, whatever is in it, and an empty one goes', async () => {
  for (const [files, isNamed] of [[['linux/ext4.vhdx', 'linux/mine.txt'], true], [[], false]]) {
    const folder = installed()
    const wsl = wslOf(folder, { linuxes: THEIR_LINUXES })
    mkdirSync(linuxOf(folder))
    put(dataOf(folder), files.map(name => [name, 'x']))
    const said = well(await removing(folder, [true, false]))
    same([wsl.calls(), wsl.ids(), listOf(dataOf(folder)), said.includes('something else lies in it: linux.')], [[], THEIR_IDS, files, isNamed])
  }
})
await checkFace('when WSL does not know it any more, it is not started, and what is left of it goes', async () => {
  // Broken off before Windows knew it, removed by the user, and with something of the user beside the disk.
  for (const [files, stays] of [[[], []], [[[DISK, 'a disk']], []], [[[DISK, 'a disk'], ['linux/mine.txt', 'x']], ['linux/mine.txt']]]) {
    const folder = installed()
    put(dataOf(folder), [['face.json', noteOf(folder)], ...files])
    const wsl = wslOf(folder, { linuxes: THEIR_LINUXES, version: '' })
    const said = well(await removing(folder, [true, false]))
    same([wsl.calls(), listOf(dataOf(folder)), linesOf(said).includes(LINUX_GOES)], [[], stays, files.length > 0])
    assert(said.includes('something else lies in it: linux.') === stays.length > 0, said)
  }
})
await checkFace('ended in the middle of it, wherever that is, removing goes on the next time', async () => {
  const points = ['terminate before', 'terminate after', 'unregister before', 'unregister middle', 'unregister middle, the disk comes last', 'unregister after']
  for (const point of points) {
    const folder = installed()
    fullOf(folder)
    const wsl = withLinux(folder, { how: point.split(', ').map((one, at) => at === 0 ? `stays at ${one}` : one) })
    const script = cloneIn(folder)
    await endedWhen(folder, script, ['-Remove', '-Yes'], {}, wsl.isThere)
    assert(existsSync(join(dataOf(folder), 'face.json')) && existsSync(join(dataOf(folder), FACE[0].path)), `${point}: the note or the downloads are gone already`)
    wsl.goes()
    well(await runScript(folder, script, ['-Remove', '-Yes']).over)
    same([wsl.ids(), listOf(dataOf(folder))], [THEIR_IDS, ['avatars/ada/diary.md', 'avatars/user.md']], point)
  }
})
await checkFace('its note goes last: with a download that another program holds it is still there, and the next removing goes on', async () => {
  const folder = installed()
  fullOf(folder)
  const wsl = withLinux(folder)
  const { path } = FACE.at(-1)
  const other = startShell(asCommand(`$file = [IO.File]::Open(${quoted(join(dataOf(folder), path))}, 'Open', 'Read', 'Read'); 'there'; Start-Sleep 60`), envFor(folder))
  await until(() => other.said().includes('there'), 'the other program')
  badly(await removing(folder, [true, false]), 'Close what still uses the folder, and start this again to delete the rest.')
  same([wsl.calls(), wsl.ids(), existsSync(linuxOf(folder)), JSON.parse(readFileSync(join(dataOf(folder), 'face.json'), 'utf8')).linux.id], [CALLS, THEIR_IDS, false, OUR_ID])
  killAll(other.child)
  await other.over
  well(await removing(folder, [true]))
  same([wsl.calls(), existsSync(dataOf(folder))], [[], false])
})
/** The last line of what it says, which has to be one sentence of why and one of what to do. Everything but the Linux and its note is gone. */
const isLeft = (folder, { code, said }, words) => {
  assert(code === 1 && said.includes('Everything else was removed.') && !said.includes('something else') && !said.includes('Avatars was removed.'), `it ended with ${code}: ${said}`)
  assert(linesOf(said).at(-1).includes(words), said)
  same(listOf(dataOf(folder)), ['avatars/ada/diary.md', 'avatars/user.md', 'face.json', DISK])
}
const BY_HAND = `enter this in a terminal, which deletes it with everything in it: wsl --unregister ${LINUX_NAME}`
await checkFace('WSL cannot remove it: that and what to do is said, the rest goes, the note stays, and the next time it goes', async () => {
  for (const [how, why, seconds = 20] of [
    [['unregister fails with E_ACCESSDENIED'], 'and WSL gives the reason E_ACCESSDENIED'],
    [['unregister fails with 0x80070020', 'speaks UTF-16'], 'and WSL gives the reason 0x80070020'],
    [['unregister only says so'], 'although WSL says that it was'],
    [['stays at unregister before'], 'because WSL took too long', 3],
  ]) {
    const folder = installed()
    fullOf(folder)
    const wsl = withLinux(folder, { how })
    const values = JSON.parse(readFileSync(valuesFor(folder), 'utf8'))
    const script = cloneIn(folder)
    const failed = await runScript(folder, script, ['-Remove'], { answers: [true, true], wsl: { ...values.wsl, removeSeconds: seconds } }).over
    isLeft(folder, failed, `The app's Linux ${LINUX_NAME} could not be removed, ${why}. Restart Windows, and then ${BY_HAND}`)
    same([wsl.calls(), wsl.ids()], [CALLS, [...THEIR_IDS, OUR_ID].sort()])
    wsl.goes()
    assert(linesOf(well(await runScript(folder, script, ['-Remove'], { answers: [true, true] }).over)).includes(LINUX_GOES))
    same([wsl.calls(), wsl.ids(), listOf(dataOf(folder))], [CALLS, THEIR_IDS, ['avatars/ada/diary.md', 'avatars/user.md']])
  }
})
await checkFace('a Linux that cannot be ended is removed all the same', async () => {
  const folder = installed()
  const wsl = withLinux(folder, { how: ['terminate fails with E_FAIL'] })
  well(await removing(folder, [true, false]))
  same([wsl.calls(), wsl.ids(), existsSync(dataOf(folder))], [CALLS, THEIR_IDS, false])
})
await checkFace('without WSL it is not started, because it would wait for a key, and what Windows does not tell is no yes', async () => {
  const folder = installed()
  const wsl = withLinux(folder, { version: '' })
  const script = cloneIn(folder)
  isLeft(folder, await removing(folder, [true, true], script), `${shown(linuxOf(folder))} yourself. Or set up WSL again, and then ${BY_HAND}`)
  const other = installed()
  const { wsl: usual } = JSON.parse(readFileSync(valuesFor(other), 'utf8'))
  const second = withLinux(other)
  // The name of a key is never as long as this.
  const unread = { answers: [true, true], wsl: { ...usual, linuxes: `${usual.linuxes}${'x'.repeat(300)}` } }
  isLeft(other, await runScript(other, cloneIn(other), ['-Remove'], unread).over, `Restart Windows, and then ${BY_HAND}`)
  same([wsl.calls(), second.calls()], [[], []])
})
await checkFace('a disk that WSL leaves behind is deleted, and one that another program holds is told', async () => {
  const folder = installed()
  const wsl = withLinux(folder, { how: ['the disk stays'] })
  const script = cloneIn(folder)
  const disk = join(dataOf(folder), DISK)
  const other = startShell(asCommand(`$file = [IO.File]::Open(${quoted(disk)}, 'Open', 'Read', 'Read'); 'there'; Start-Sleep 60`), envFor(folder))
  await until(() => other.said().includes('there'), 'the other program')
  isLeft(folder, await removing(folder, [true, true], script), 'The disk of the app\'s Linux could not be deleted. Restart Windows, and then delete it yourself: ')
  same([wsl.calls(), wsl.ids()], [CALLS, THEIR_IDS])
  killAll(other.child)
  await other.over
  well(await removing(folder, [true, false], script))
  same([wsl.calls(), existsSync(dataOf(folder))], [[], false])
  const second = installed()
  withLinux(second, { how: ['the disk stays'] })
  well(await removing(second, [true, false]))
  assert(!existsSync(dataOf(second)))
})
await checkFace('its folder may be a link: what WSL leaves there stays, and so does everything of the user\'s', async () => {
  const folder = installed()
  const wsl = withLinux(folder)
  const elsewhere = join(folder, 'large drive')
  renameSync(linuxOf(folder), elsewhere)
  put(elsewhere, [['mine.txt', 'x']])
  symlinkSync(elsewhere, linuxOf(folder), 'junction')
  put(wslEntryOf(folder), [['mine.lnk', 'x']])
  const said = well(await removing(folder, [true, false]))
  assert(said.includes('something else lies in it: linux.'), said)
  same([wsl.calls(), wsl.ids(), listOf(elsewhere), readdirSync(dataOf(folder))], [CALLS, THEIR_IDS, ['mine.txt'], ['linux']])
  same(listOf(wslEntryOf(folder)), ['mine.lnk'])
  // The next time the note is gone, and so nothing there is the app's.
  put(elsewhere, [['ext4.vhdx', 'theirs']])
  well(await removing(folder, [true], cloneIn(folder)))
  same(listOf(elsewhere), ['ext4.vhdx', 'mine.txt'])
  const second = installed()
  withLinux(second, { how: ['the disk stays'] })
  const large = join(second, 'large drive')
  renameSync(linuxOf(second), large)
  symlinkSync(large, linuxOf(second), 'junction')
  badly(await removing(second, [true, false]), "The disk of the app's Linux could not be deleted.")
  same(listOf(large), ['ext4.vhdx'])
})
await checkFace('a file of the list that the user has put there themselves stays and is named, and so does one that is another now', async () => {
  const folder = installed()
  fullOf(folder)
  const [byHand, changed] = ['downloads/depth.onnx', FACE.find(({ group }) => group === 'packages').path]
  const record = JSON.parse(readFileSync(join(dataOf(folder), 'fetched.json'), 'utf8'))
  put(dataOf(folder), [['fetched.json', JSON.stringify({ files: record.files.filter(({ path }) => path !== byHand) })], [changed, 'another']])
  const said = well(await removing(folder, [true, false]))
  same(listOf(dataOf(folder)), [byHand, changed].sort())
  for (const path of [byHand, changed]) assert(said.includes(path.replaceAll('/', '\\')), said)
})
await checkFace('while the setup installs on a command line, with whichever Node, nothing is removed or updated', async () => {
  const folder = installed()
  const wsl = withLinux(folder)
  const lock = new SetupLock(join(dataOf(folder), 'downloads', 'at-work.lock'))
  await lock.take()
  try {
    await isRefused(folder)
  } finally {
    lock.release()
  }
  // What the end of a PC has left of it does not count.
  put(dataOf(folder), [['downloads/at-work.lock', '']])
  same(wsl.calls(), [])
  well(await removing(folder, [true, false]))
  same([wsl.calls(), existsSync(dataOf(folder))], [CALLS, false])
})
await checkFace('an update leaves the Linux and its note alone', async () => {
  const folder = installed()
  const wsl = withLinux(folder)
  writeFileSync(join(folder, 'two.zip'), appZip('2.0.0'))
  well(await runScript(folder, join(dataOf(folder), 'app', 'setup', SCRIPT), ['-Update', '-From', join(folder, 'two.zip')]).over)
  isApp(well(await runScript(folder, aloneIn(folder)).over), '2.0.0')
  same([wsl.calls(), wsl.ids(), readFileSync(join(dataOf(folder), DISK), 'utf8'), readFileSync(join(dataOf(folder), 'face.json'), 'utf8')], [[], [...THEIR_IDS, OUR_ID].sort(), 'a disk', noteOf(folder)])
})
await checkFace('all of it is understood as the app writes it: the note, the record, the downloads and their parts', async () => {
  const folder = installed()
  const files = await serve()
  try {
    // One file is stopped in the middle, when the others before it have come.
    files.how.set('models%2Fdecoder.pth', ({ upTo }) => { upTo(150_000) })
    files.how.set('decoder.pth', ({ upTo }) => { upTo(150_000) })
    const bench = setupIn(dataOf(folder), files.base)
    put(join(dataOf(folder), 'downloads'), [['depth.onnx', contents['depth.onnx']]])
    await bench.setup.install(['face'])
    await until(() => listOf(join(dataOf(folder), 'downloads')).some(name => /^decoder\.pth\.[0-9a-f]{8}\.part$/.test(name)), 'the part')
    await bench.setup.stop()
    const there = listOf(join(dataOf(folder), 'downloads'))
    assert(there.length >= 5, there.join())
    // The Linux that this has brought in is noted in the world of those checks. Here it has to be in the registry.
    const own = bench.world.read().wsl.linuxes.find(({ name }) => name === LINUX_NAME)
    const wsl = wslOf(folder, { linuxes: [...THEIR_LINUXES, own] })
    const said = well(await removing(folder, [true, false]))
    same([wsl.calls(), wsl.ids(), listOf(dataOf(folder))], [CALLS, THEIR_IDS, ['downloads/depth.onnx']], said)
  } finally {
    files.close()
  }
})
await check('it looks at WSL where the app does, and a PowerShell of 32 bits finds the same', async () => {
  const [places] = /\$wsl = \[pscustomobject\]@\{[\s\S]+?\n {2}\}/.exec(scriptText)
  const [openKey] = /function Open-Key\([\s\S]+?\n {2}\}/.exec(scriptText)
  const app = readFileSync(join(SETUP, '..', 'server', 'setup', 'linux.ts'), 'utf8').replaceAll('\\\\', '\\')
  for (const path of ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Lxss\\MSI']) assert(app.includes(`'${path}'`) || app.includes(`${path}\\'`), path)
  // A value that Windows has in both, and not the same. Nothing of WSL is read or started here.
  const looks = [
    '$wsl.program; $wsl.linuxes; $wsl.package', "(Open-Key 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion').GetValue('ProgramFilesDir')",
    '[IO.File]::Exists("$([IO.Path]::GetDirectoryName($wsl.program))\\wevtutil.exe")',
  ]
  const command = [places, openKey, ...looks].join('; ')
  for (const [shell, system] of [[powershell, 'System32'], [powershell.replace(/System32/i, 'SysWOW64'), 'Sysnative']]) {
    const { stdout } = spawnSync(shell, ['-NoProfile', '-Command', command], { encoding: 'utf8', windowsHide: true })
    same(stdout.trim().split(/\r?\n/), [
      join(process.env.SystemRoot, system, 'wsl.exe'), 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Lxss\\MSI',
      process.env.ProgramW6432 ?? 'C:\\Program Files', 'True',
    ], system)
  }
})

console.log('== 11. the start menu ==')
const entryOf = folder => join(folder, 'start menu', 'Midnight Avatars.lnk')
await check('an entry is made with -Shortcut or after a yes, starts the app, and goes with it', async () => {
  for (const [args, answers] of [[['-Shortcut'], null], [[], [true]]]) {
    const folder = newFolder()
    seedNode(folder)
    writeFileSync(join(folder, 'one.zip'), appZip('1.0.0'))
    isApp(well(await runScript(folder, aloneIn(folder), ['-From', join(folder, 'one.zip'), ...args], { answers }).over))
    assert(existsSync(entryOf(folder)), 'there is no entry')
    // The next start asks nothing: an unexpected question would be a fault.
    isApp(well(await runScript(folder, aloneIn(folder), [], { answers: [] }).over))
    const { said } = await startShell(asCommand(`[Console]::OutputEncoding = [Text.Encoding]::UTF8; $link = (New-Object -ComObject Shell.Application).NameSpace(${quoted(join(folder, 'start menu'))}).ParseName('Midnight Avatars.lnk').GetLink; $link.Path; $link.Arguments`), envFor(folder)).over
    const [path, line] = Buffer.from(said, 'latin1').toString('utf8').trim().split(/\r?\n/)
    same([path.toLowerCase(), line], [powershell.toLowerCase(), `-NoProfile -ExecutionPolicy Bypass -File "${join(dataOf(folder), 'app', 'setup', SCRIPT)}" -Wait`])
    assert(well(await removing(folder, [true])).includes('and its entry in the start menu'))
    same([existsSync(entryOf(folder)), existsSync(dataOf(folder))], [false, false])
  }
})
await check('without one, nothing is written there, and somebody else\'s entry of that name stays', async () => {
  const folder = newFolder()
  seedNode(folder)
  isApp(well(await runScript(folder, cloneIn(folder)).over))
  assert(!existsSync(join(folder, 'start menu')))
  put(join(folder, 'start menu'), [['Midnight Avatars.lnk', 'something else']])
  well(await removing(folder, [true], cloneIn(folder)))
  assert(existsSync(entryOf(folder)))
})

await check('its window stays after a fault until Enter is pressed', async () => {
  const folder = newFolder()
  const window = windowFor(folder, ['-File', aloneIn(folder), '-Wait'])
  try {
    await window.says('Press Enter to close this window')
  } catch (error) {
    window.end()
    throw error
  }
  assert(window.plain().includes('This version has to be started from its downloaded folder'), window.plain())
  window.type('')
  same(await window.over, 1)
})

console.log('== 12. pasted ==')
served.set(`/setup/${SCRIPT}`, Buffer.from(scriptText))
const paste = `irm ${address}/setup/${SCRIPT} | iex`
await check('without an address of the app it says so in one sentence, and changes nothing', async () => {
  const folder = newFolder()
  const { code, said } = await startShell(asCommand(`${paste}; "still here, $LASTEXITCODE"`), envFor(folder)).over
  same([code, said.trim().split(/\r?\n/)], [0, ['This version has to be started from its downloaded folder, with setup\\start-app.ps1.', 'still here, 1']])
  same([existsSync(dataOf(folder)), asked.length], [false, 1])
})
await check('a fault in the middle does not end the window, and nothing of the script stays in it but its one command', async () => {
  const folder = newFolder()
  served.set('/node.zip', (_req, res) => { res.end('something else') })
  const path = valuesFor(folder, { app: appZip('1.0.0'), pauses: [] })
  const names = '((Get-Variable).Name + (Get-ChildItem function:).Name)'
  // From a file, because Windows Defender takes this much in one command line for something bad.
  put(folder, [['typed.ps1', `\ufeff$ErrorActionPreference = 'Continue'; $From = 'mine'; $tls = [Net.ServicePointManager]::SecurityProtocol; $before = ${names}
    ${paste}; Start-MidnightAvatars -ValuesForTests ${quoted(path)}; ${paste.replace('iex', 'iex -ErrorAction Stop')}
    "new: $(${names} | Where-Object { $_ -notin $before -and $_ -notin 'before', 'LASTEXITCODE' }), $From, $ErrorActionPreference, $($tls -eq [Net.ServicePointManager]::SecurityProtocol), $PWD"`]])
  const { code, said } = await startShell(asCommand(`. ${quoted(join(folder, 'typed.ps1'))}`), envFor(folder)).over
  assert(code === 0 && said.includes('could not be fetched'), said)
  same(said.trim().split(/\r?\n/).at(-1), `new: Start-MidnightAvatars, mine, Continue, True, ${temp}`)
})
await check('a script that has come only by half does nothing', async () => {
  const folder = newFolder()
  const lines = scriptText.split('\n')
  const cuts = [scriptText.indexOf('function Start') + 40, scriptText.indexOf('function Say'), Math.floor(scriptText.length / 2), scriptText.lastIndexOf('$global:LASTEXITCODE = 1') - 4, scriptText.lastIndexOf('Start-MidnightAvatars @args') + 10]
  assert(lines.length > 300)
  for (const [at, cut] of cuts.entries()) put(folder, [[`half-${at}.txt`, scriptText.slice(0, cut)]])
  const { said } = await startShell(asCommand(`foreach ($at in 0..${cuts.length - 1}) { try { iex ([IO.File]::ReadAllText(${quoted(folder)} + "\\half-$at.txt")); "$at nothing" } catch { "$at refused" } }`), envFor(folder)).over
  same(said.match(/^\d (?:nothing|refused)/gm), ['0 refused', '1 refused', '2 refused', '3 refused', '4 refused'])
  assert(!said.includes('Avatars is installed') && !existsSync(dataOf(folder)), said)
})
await check('it installs and starts, and what is behind a proxy that Windows knows is fetched through it', async () => {
  const folder = newFolder()
  const app = appZip('1.0.0')
  const path = valuesFor(folder, { app })
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll(`${address}/`, 'http://files.test/'))
  const { said } = await startShell(asCommand(`${paste}; [Net.WebRequest]::DefaultWebProxy = New-Object Net.WebProxy '${address}'; Start-MidnightAvatars -ValuesForTests ${quoted(path)}; "after: $LASTEXITCODE, $($null -eq $env:HTTPS_PROXY)"`), envFor(folder, { HTTPS_PROXY: undefined })).over
  isApp(said)
  assert(said.includes('after: 0, True'), said)
  same(asked.filter(([, , host]) => host === 'files.test').map(([one]) => one), ['/node.zip', '/app.zip'])
  same(npmCalls(folder).map(({ proxy }) => proxy), [`${address}/`])
})
await check('in a window: questions are asked there, Ctrl+C ends the app, and the window goes on', async () => {
  const folder = newFolder()
  const start = `Start-MidnightAvatars -ValuesForTests ${quoted(valuesFor(folder, { app: appZip('1.0.0') }))}`
  const window = windowFor(folder, ['-NoLogo'], { STAY: '1' })
  try {
    await window.says('PS ')
    window.type(paste)
    await window.says('This version has to be started')
    window.type(start)
    await window.says('Make an entry in the start menu? [y/N]')
    window.type('perhaps')
    await until(() => window.plain().split('[y/N]').length > 2, 'the question once more')
    window.type('y')
    await window.says('runs with needed')
    window.press('\u0003')
    await window.says('the app ends')
    window.type('"after it: $(1 + 1)"')
    await window.says('after it: 2')
    assert(existsSync(entryOf(folder)))
    window.type(`${start} -Remove`)
    await window.says('Delete it? [y/N]')
    window.type('y')
    await window.says('Midnight Avatars was removed.')
    assert(!existsSync(dataOf(folder)))
  } finally {
    window.end()
  }
})

console.log('== 13. a folder that OneDrive keeps ==')
const inOneDrive = (folder, name = 'OneDrive') => join(folder, 'home', name, 'Desktop', 'midnight-avatars', 'midnight-avatars-main')
/** The app as somebody has unpacked it on a desktop that OneDrive keeps, each file with the time of the last change to the app, as in a zip from GitHub. */
const unpack = (folder, { version = '1.0.0', at = '2026-12-01T10:00:00Z', more = [], place = inOneDrive(folder) } = {}) => {
  const files = [...appFiles(version), ['Start Midnight Avatars.cmd', 'x'], ['files/avatar.zip', randomBytes(3000)], ...more]
  put(place, files)
  for (const [name] of files) utimesSync(join(place, name), new Date(at), new Date(at))
  return { place, script: join(place, 'setup', SCRIPT) }
}
/** Start what lies there as the double click does it, unless other arguments are given, with OneDrive on the PC. A question that is not answered is a fault. */
const startThere = (folder, script, args = ['-Shortcut'], options = {}, env = {}) => runScript(folder, script, args, { answers: [], ...options }, { OneDrive: join(folder, 'home', 'OneDrive'), ...env })
/** Every file and folder there with its time, so that also something written anew would be seen. */
const stateOf = place => listOf(place).map(name => `${name} ${statSync(join(place, name)).mtimeMs}`)
const appOf = folder => join(dataOf(folder), 'app')
/** What the entry in the start menu starts. */
const entryStarts = async (folder) => {
  const { said } = await startShell(asCommand(`[Console]::OutputEncoding = [Text.Encoding]::UTF8; (New-Object -ComObject Shell.Application).NameSpace(${quoted(join(folder, 'start menu'))}).ParseName('Midnight Avatars.lnk').GetLink.Arguments`), envFor(folder)).over
  return /-File "(.+)" -Wait/.exec(Buffer.from(said, 'latin1').toString('utf8'))?.[1]
}
const WHY = 'OneDrive keeps this folder in the cloud, and would upload thousands of files that the app needs.'
const NOT_NEEDED = 'midnight-avatars-main is not needed any more: you can delete it.'
/** The app was started in its own place, and it was said that the unpacked folder can go. */
const isInPlace = (folder, said, version = '1.0.0') => {
  isApp(said, version)
  assert(said.includes(`${join('.midnight-avatars', 'app')}, and `) && said.includes(NOT_NEEDED), said)
  same(JSON.parse(readFileSync(join(appOf(folder), 'package.json'), 'utf8')).version, version)
  // The app itself says where it runs by what npm has put there.
  assert(existsSync(join(appOf(folder), 'node_modules', 'needed', 'index.js')))
}
await check('OneDrive keeps the desktop: one start puts the app into its own place and runs it there, with the entry in the start menu, and writes nothing to the desktop', async () => {
  const folder = newFolder()
  const { place, script } = unpack(folder)
  const before = stateOf(place)
  const said = well(await startThere(folder, script, ['-Shortcut', '-Wait']).over)
  isInPlace(folder, said)
  assert(said.includes(WHY) && said.includes('Midnight Avatars in the start menu starts it'), said)
  same(stateOf(place), before)
  same(listOf(appOf(folder), ['node_modules']), [...listOf(place), MARK, 'node_modules/'].sort())
  same([readFileSync(join(appOf(folder), MARK), 'utf8'), markOf(appOf(folder))], [markOf(place), markOf(place)])
  same(npmCalls(folder).map(({ cwd }) => basename(cwd)), ['app'])
  isTidy(folder, ['app', 'downloads', 'node'])
  same(await entryStarts(folder), join(appOf(folder), 'setup', SCRIPT))
  // The second time nothing is copied, fetched or installed.
  const installed = stateOf(appOf(folder))
  asked.length = 0
  const again = well(await startThere(folder, script, ['-Shortcut', '-Wait']).over)
  isInPlace(folder, again)
  assert(!again.includes(WHY) && !again.includes('Copying') && !again.includes('in place'), again)
  same([asked, npmCalls(folder).length, stateOf(appOf(folder)), stateOf(place)], [[], 1, installed, before])
  // And the entry goes on when the folder on the desktop is gone.
  rmSync(place, { recursive: true })
  isApp(well(await runScript(folder, await entryStarts(folder), [], { answers: [] }).over))
})
await check('OneDrive is found by each of its variables and by each of its accounts, however the folder is written', async () => {
  const way = async (env, account) => {
    const folder = newFolder()
    seedNode(folder)
    const { script } = unpack(folder)
    const root = join(folder, 'home', 'OneDrive')
    if (account !== undefined) {
      noteOneDrive(folder, 'Personal', join(folder, 'elsewhere'))
      noteOneDrive(folder, 'Business1', account(root))
    }
    return { folder, over: startThere(folder, script, ['-NoStart', '-Yes'], { answers: null }, { OneDrive: '', ...env(root) }).over }
  }
  for (const [env, account] of [
    [root => ({ OneDriveConsumer: root })], [root => ({ OneDriveCommercial: `${root}\\` })], [root => ({ OneDrive: root.toUpperCase() })],
    [root => ({ OneDrive: join(root, 'Desktop', 'midnight-avatars', 'midnight-avatars-main').replaceAll('\\', '/') })], [() => ({}), root => root], [() => ({ OneDrive: 'x|<>' }), root => root.toLowerCase()],
  ]) {
    const { folder, over } = await way(env, account)
    const said = well(await over)
    assert(said.includes(WHY) && said.includes('Everything the app needs to start is there.'), said)
    // -Yes makes no entry, so that is not spoken of.
    assert(said.includes('Start Midnight Avatars.cmd starts it.') && !existsSync(join(folder, 'start menu')), said)
    same([existsSync(join(appOf(folder), 'node_modules')), existsSync(join(inOneDrive(folder), 'node_modules'))], [true, false])
  }
})
await check('where OneDrive is not, and where it has nothing to do with the folder, the app runs from where it lies', async () => {
  const runsThere = async (env, { name = 'OneDrive', accounts = [] } = {}) => {
    const folder = newFolder()
    seedNode(folder)
    const { place, script } = unpack(folder, { place: inOneDrive(folder, name) })
    for (const [at, account] of accounts.entries()) noteOneDrive(folder, `Business${at}`, account)
    const said = well(await startThere(folder, script, undefined, {}, { OneDrive: '', ...env(folder) }).over)
    isApp(said)
    assert(!said.includes('OneDrive keeps') && !said.includes('not needed any more'), said)
    same([existsSync(join(place, 'node_modules', 'needed')), existsSync(appOf(folder))], [true, false])
  }
  await runsThere(() => ({}))
  // A name that only begins in the same way, and the other way round.
  await runsThere(folder => ({ OneDrive: join(folder, 'home', 'OneDrive') }), { name: 'OneDrive-old' })
  await runsThere(folder => ({ OneDrive: join(folder, 'home', 'OneDrive - Contoso') }))
  // What makes no sense.
  await runsThere(() => ({ OneDrive: 'OneDrive', OneDriveConsumer: 'C:\\', OneDriveCommercial: 'C:' }), { accounts: ['', '..', '\\', 'C:/', '<|>', `${temp.slice(0, 2)}\\.`] })
})
await check('another copy on that desktop takes the place of the installed one, with the same version too, and settings, avatars and memories stay', async () => {
  const folder = newFolder()
  const { place, script } = unpack(folder, { more: [['page/only-in-the-first.txt', 'x']] })
  isInPlace(folder, well(await startThere(folder, script).over))
  put(dataOf(folder), [['settings.json', '{ "port": 4801 }'], ['avatars/ada/diary.md', 'a day']])
  // The version is the same, and so are the packages.
  rmSync(place, { recursive: true })
  unpack(folder, { at: '2026-12-02T10:00:00Z', more: [['page/new.txt', 'x']] })
  const before = stateOf(place)
  const said = well(await startThere(folder, script).over)
  isInPlace(folder, said)
  assert(said.includes('This copy is another one than the installed one, and takes its place.') && said.includes('Your settings, avatars and memories were not touched.'), said)
  same([existsSync(join(appOf(folder), 'page', 'new.txt')), existsSync(join(appOf(folder), 'page', 'only-in-the-first.txt')), stateOf(place)], [true, false, before])
  // Only a time that a cloud has kept less exactly is no change, and a newer version is one.
  const precise = new Date('2026-12-02T10:00:00.700Z')
  utimesSync(join(place, 'page', 'new.txt'), precise, precise)
  assert(!well(await startThere(folder, script).over).includes('takes its place'))
  rmSync(place, { recursive: true })
  unpack(folder, { version: '1.1.0', at: '2026-11-01T10:00:00Z' })
  isInPlace(folder, well(await startThere(folder, script).over), '1.1.0')
  isUntouched(folder)
  isTidy(folder, ['app', 'avatars', 'downloads', 'node', 'settings.json'])
})
await check('what is left on that desktop of a folder that somebody has begun to delete does not take the place of the whole one', async () => {
  const folder = newFolder()
  const { place, script } = unpack(folder)
  isInPlace(folder, well(await startThere(folder, script).over))
  const before = stateOf(appOf(folder))
  rmSync(join(place, 'files'), { recursive: true })
  const said = well(await startThere(folder, script).over)
  isInPlace(folder, said)
  assert(!said.includes('Copying'), said)
  same(stateOf(appOf(folder)), before)
})
await check('an older copy on that desktop comes only after a yes: by its version, or with the same one by its time', async () => {
  const folder = newFolder()
  const place = inOneDrive(folder)
  const { script } = unpack(folder, { version: '1.1.0', more: [['page/one.txt', 'x']] })
  isInPlace(folder, well(await startThere(folder, script).over), '1.1.0')
  const older = async (options) => {
    const mark = readFileSync(join(appOf(folder), MARK), 'utf8')
    const before = stateOf(appOf(folder))
    for (const [answers, more] of [[[false], []], [null, ['-Yes']], [null, []]]) {
      isInPlace(folder, well(await startThere(folder, script, ['-Shortcut', ...more], { answers }).over), '1.1.0')
      same([readFileSync(join(appOf(folder), MARK), 'utf8'), stateOf(appOf(folder))], [mark, before])
    }
    const said = well(await startThere(folder, script, undefined, { answers: [true] }).over)
    assert(/is older than the installed one\. When it takes its place, the folder .+app goes with everything in it\. Put it there\? True/.test(said), said)
    isInPlace(folder, said, options.version)
  }
  for (const options of [{ version: '1.1.0', at: '2026-11-01T10:00:00Z' }, { version: '1.0.0', at: '2026-12-05T10:00:00Z' }]) {
    rmSync(place, { recursive: true })
    unpack(folder, options)
    await older(options)
  }
})
await check('something that was put into the installed app goes only after a yes', async () => {
  const folder = newFolder()
  const { script } = unpack(folder)
  isInPlace(folder, well(await startThere(folder, script).over))
  // What Python leaves beside the engine of the avatars is nobody's.
  put(appOf(folder), [['page/my-notes.txt', 'x'], ['avatar-engine/__pycache__/wire.pyc', 'x']])
  // As long as nothing new is there, there is nothing to ask.
  isInPlace(folder, well(await startThere(folder, script).over))
  unpack(folder, { version: '1.2.0', at: '2026-12-09T10:00:00Z' })
  for (const answers of [[false], null]) {
    isInPlace(folder, well(await startThere(folder, script, undefined, { answers }).over))
    assert(existsSync(join(appOf(folder), 'page', 'my-notes.txt')))
  }
  const said = well(await startThere(folder, script, undefined, { answers: [true] }).over)
  assert(said.includes('something in that one was changed or added since. When it takes its place, the folder'), said)
  isInPlace(folder, said, '1.2.0')
  assert(!existsSync(join(appOf(folder), 'page', 'my-notes.txt')))
})
await check('a copy that has run on that desktop before: its packages stay there, the entry leads to the new place, and the face is spoken of', async () => {
  const folder = newFolder()
  seedNode(folder)
  const packages = [['node_modules/needed/index.js', 'old'], [`node_modules/${MARK}`, checksum('')], ['dist/page/index.html', 'old']]
  const { place, script } = unpack(folder, { more: packages })
  put(dataOf(folder), [['settings.json', '{ "port": 4801 }'], ['avatars/ada/diary.md', 'a day'], ['face.json', noteOf(folder)]])
  // The entry of that time, made as the script makes it.
  well(await runScript(folder, script, ['-Shortcut', '-NoStart']).over)
  same(await entryStarts(folder), script)
  const before = stateOf(place)
  const said = well(await startThere(folder, script, []).over)
  isInPlace(folder, said)
  assert(said.includes('The app shows it the new one as it starts'), said)
  same([stateOf(place), existsSync(join(appOf(folder), 'dist')), readFileSync(join(appOf(folder), 'node_modules', 'needed', 'index.js'), 'utf8') === 'old'], [before, false, false])
  same(await entryStarts(folder), join(appOf(folder), 'setup', SCRIPT))
  isUntouched(folder)
  assert(!well(await startThere(folder, script).over).includes('press Install'))
})
await check('while the app runs, a second start from that desktop goes through, and another copy there is not taken', async () => {
  const folder = newFolder()
  const { script } = unpack(folder)
  const first = startThere(folder, script, undefined, {}, { STAY: '1' })
  await until(() => first.said().includes('runs with'), 'the app', 60_000)
  isInPlace(folder, well(await startThere(folder, script).over))
  // Only the version is another one, and no size and no time.
  unpack(folder, { version: '2.0.0' })
  const before = listOf(dataOf(folder))
  badly(await startThere(folder, script).over, refused)
  same(listOf(dataOf(folder)), before)
  // The folder on the desktop can be deleted meanwhile.
  rmSync(inOneDrive(folder), { recursive: true })
  killAll(first.child)
  await first.over
})
await check('-NoStart, -From and -Update from that desktop do what they always do', async () => {
  const folder = newFolder()
  seedNode(folder)
  const { script } = unpack(folder)
  badly(await startThere(folder, script, ['-Update']).over, 'not installed yet, so there is nothing to update.')
  assert(!existsSync(appOf(folder)))
  put(join(folder, 'two'), appFiles('2.0.0'))
  const said = well(await startThere(folder, script, ['-From', join(folder, 'two'), '-NoStart'], { answers: [false] }).over)
  assert(!said.includes(WHY) && !said.includes('not needed any more') && said.includes('is there.'), said)
  badly(await startThere(folder, script, ['-From', join(folder, 'two')]).over, 'installed already. Add -Update')
  badly(await startThere(folder, script, ['-Update']).over, 'give its folder or zip with -From')
  put(join(folder, 'three'), appFiles('3.0.0'))
  assert(well(await startThere(folder, script, ['-Update', '-From', join(folder, 'three')], { answers: [true] }).over).includes('Version 3.0.0 is in place.'))
  // The same copy, given with -Update and then started.
  well(await startThere(folder, script, ['-Update', '-From', inOneDrive(folder)], { answers: [true] }).over)
  const calls = npmCalls(folder).length
  isInPlace(folder, well(await startThere(folder, script).over))
  same(npmCalls(folder).length, calls)
})
await check('an app that the user has put into that place is started and not replaced', async () => {
  const folder = newFolder()
  seedNode(folder)
  const app = seedAppAlone(folder, '0.9.0')
  const before = listOf(app)
  const said = well(await startThere(folder, unpack(folder).script).over)
  isInPlace(folder, said, '0.9.0')
  assert(said.includes('was not put there by this script, so it is not replaced, and that one is started.'), said)
  same(listOf(app), before)
})
await check('ended while the app is copied or while an update of it comes: the next start does it, and what was installed was never gone', async () => {
  const folder = newFolder()
  seedNode(folder)
  const { place, script } = unpack(folder, { more: Array.from({ length: 2000 }, (_, at) => [`files/more/${at}.bin`, 'x'.repeat(100)]) })
  const isHalf = () => existsSync(join(dataOf(folder), 'app.new', 'files', 'more', '7.bin'))
  const end = async () => {
    const { child, over } = startThere(folder, script)
    await until(isHalf, 'the copy', 60_000)
    // Nothing else runs yet.
    child.kill()
    assert((await over).code !== 0, 'it was over before')
  }
  await end()
  assert(!existsSync(appOf(folder)))
  isInPlace(folder, well(await startThere(folder, script).over))
  same(markOf(appOf(folder)), markOf(place))
  for (const name of listOf(place)) if (name.startsWith('files/more/')) utimesSync(join(place, name), new Date(), new Date())
  const before = stateOf(appOf(folder))
  await end()
  same(stateOf(appOf(folder)), before)
  isInPlace(folder, well(await startThere(folder, script).over))
  same([markOf(appOf(folder)), readdirSync(dataOf(folder)).sort()], [markOf(place), ['app', 'downloads', 'node']])
})
await check('removed from that desktop: the installed copy goes with its entry, and the folder there stays and is named', async () => {
  const folder = newFolder()
  const { place, script } = unpack(folder)
  well(await startThere(folder, script, ['-Shortcut', '-NoStart']).over)
  const before = stateOf(place)
  const said = well(await startThere(folder, script, ['-Remove'], { answers: [true] }).over)
  assert(said.includes('  the app, its Node, its settings and records') && said.includes('and its entry in the start menu'), said)
  assert(/The folder .+midnight-avatars-main stays\. Delete it yourself if you do not need it\./.test(said) && said.includes('Midnight Avatars was removed.'), said)
  same([existsSync(dataOf(folder)), existsSync(entryOf(folder)), stateOf(place)], [false, false, before])
  assert(well(await startThere(folder, script, ['-Remove']).over).includes('nothing to remove'))
})
await (hasCloud ? check : skip)('files as OneDrive keeps them are copied, links are not, and one that cannot be fetched is told in plain words', async () => {
  const folder = newFolder()
  seedNode(folder)
  const { place, script } = unpack(folder)
  put(join(folder, 'elsewhere'), [['theirs.txt', 'x']])
  symlinkSync(join(folder, 'elsewhere'), join(place, 'linked'), 'junction')
  const files = listOf(place).filter(name => name !== 'linked')
  keepInCloud(join(folder, 'home', 'OneDrive'))
  isInPlace(folder, well(await startThere(folder, script).over))
  same(listOf(appOf(folder), ['node_modules']), [...files, MARK, 'node_modules/'].sort())
  // Whether it is another one is seen without fetching anything.
  leaveCloud()
  keepInCloud(join(folder, 'home', 'OneDrive'), ['avatar.zip'])
  assert(!well(await startThere(folder, script).over).includes('Copying'))
  const before = stateOf(appOf(folder))
  const later = new Date('2026-12-08T10:00:00Z')
  utimesSync(join(place, 'package.json'), later, later)
  const said = badly(await startThere(folder, script).over, 'avatar.zip could not be copied. ')
  assert(said.includes('It is only in the cloud: see that OneDrive runs and that the PC is online, and start this again.'), said)
  // The installed one is as it was, and starts by itself.
  same(stateOf(appOf(folder)), before)
  isApp(well(await runScript(folder, join(appOf(folder), 'setup', SCRIPT)).over))
})

/** PowerShell in a window of its own, in which somebody can type. */
function windowFor(folder, args, env = {}) {
  const window = pty.spawn(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { env: envFor(folder, env), cwd: tmpdir(), cols: 200, rows: 50, name: 'xterm-256color' })
  let text = ''
  window.onData((chunk) => { text += chunk })
  const plain = () => text.replace(/\u001b\[[0-9;?]*[a-zA-Z]|\u001b\][^\u0007]*\u0007/g, '')
  return {
    plain,
    // Its number is known only once the window is there, and 0 would be this program itself.
    end: () => { if (window.pid > 0) process.kill(window.pid) },
    over: new Promise((resolve) => { window.onExit(({ exitCode }) => { resolve(exitCode) }) }),
    says: words => until(() => plain().includes(words), words, 60_000).catch((error) => { throw new Error(`${error.message}: ${plain().slice(-3000)}`) }),
    press: (keys) => { window.write(keys) },
    type: (line) => { window.write(`${line}\r`) },
  }
}

/** PATH as Windows keeps it for this user. It is only read. */
function userPath() {
  return spawnSync(powershell, ['-NoProfile', '-Command', "(Get-Item 'HKCU:\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')"], { encoding: 'utf8', windowsHide: true }).stdout
}

/** The real user folder, which the environment of a check program may not name. */
function realHome() {
  return spawnSync(powershell, ['-NoProfile', '-Command', "[Environment]::GetFolderPath('UserProfile')"], { encoding: 'utf8', windowsHide: true }).stdout.trim()
}
stopRunning()
closeServer()
await finish()
