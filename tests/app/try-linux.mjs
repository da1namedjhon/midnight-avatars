// A trial by hand of the real WSL, with the small Linux of the face and nothing else: it is brought in, made ready, looked into, broken off in the
// middle of something, and removed, by the same module that the setup uses. It fetches nothing and installs nothing; `run-all.mjs` leaves it out.
// In the folder of the trial lie things as in that of the app's data: what the Linux may see, and what it must not.
//   node tests/app/try-linux.mjs <folder> <archive>    the archive is the first file of avatar-engine/files.json; the folder must not be there yet
//   node tests/app/try-linux.mjs <folder> --remove     only removes it again, after a trial with --keep, or one that was broken off
// With --keep behind the archive the Linux stays, to be looked at with `wsl.exe -d MidnightAvatars`.
// It stops before it changes anything when this PC has a Linux with that name. The Linuxes of the user, which of them is the default, and .wslconfig
// are compared before and after.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { APP_DIR, LINUX_NAME } from '../../server/host/places.ts'
import { readFaceFiles } from '../../server/setup/face-files.ts'
import { hasOurName, isSameFolder, OwnLinux, runProgram, whyNoLinux, wslProblem } from '../../server/setup/linux.ts'
import { linuxPath } from '../../server/avatar/process.ts'
import { MENU_DIR } from '../../server/setup/places.ts'
import { shellQuote } from '../../server/talk/wsl-command.ts'

const [folder, what, option] = process.argv.slice(2)
if (folder === undefined || what === undefined) throw new Error('Say the folder for the trial, and the archive or --remove.')
const data = resolve(folder)
const note = join(data, 'trial.json')
const linux = new OwnLinux(join(data, 'linux'))
/** What the trial makes for the Linux, which goes with it: a copy of the engine's scripts, and stand-ins for the rest. */
const [app, faces, downloads] = ['app', 'avatars', 'downloads'].map(name => join(data, name))
const HIDDEN = ['settings.json', 'face.json', 'fetched.json', 'node\\node.exe', 'app\\package.json']
const MADE = ['app', 'app.old', 'avatars', 'downloads', 'node', 'settings.json', 'face.json', 'fetched.json']
/** What it sees when avatars are drawn, and while it is installed; as in `server/setup/face.ts`. */
const shown = [{ folder: faces, isWritable: true }, { folder: join(app, 'avatar-engine'), isWritable: false }]
const shownNow = [...shown, { folder: downloads, isWritable: false }]
const system = (...names) => join(process.env.SystemRoot, 'System32', ...names)
/** The Linux as Windows knows it. */
const registered = async () => (await linux.look(true)).linuxes.find(hasOurName)
/** What must be the same at the end. */
const theirs = async () => {
  const { out } = await runProgram(system('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', '(Get-ItemProperty \'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\').DefaultDistribution'], { input: '', ms: 20_000 })
  const config = join(homedir(), '.wslconfig')
  return JSON.stringify({ linuxes: (await linux.look(true)).linuxes.filter(one => !hasOurName(one)), default: out.trim(), config: existsSync(config) ? readFileSync(config, 'utf8') : null })
}
const timed = async (name, act) => {
  const started = Date.now()
  const result = await act()
  console.log(`${name}: ${((Date.now() - started) / 1000).toFixed(1)} s`, result ?? '')
  return result
}
/** Ask something in there as its ordinary user. */
const inThere = async script => (await runProgram(system('wsl.exe'), ['-d', LINUX_NAME, '--cd', '/', '-e', 'bash', '-s'], { input: script, ms: 60_000 })).out.trim()

async function remove() {
  const { id } = JSON.parse(readFileSync(note, 'utf8'))
  const own = await registered()
  if (own !== undefined && (own.id !== id && id !== null || !isSameFolder(own.folder, linux.folder))) throw new Error(`${own.name} in ${own.folder} is not the one of this trial, so it stays.`)
  if (own !== undefined) await timed('removed', () => linux.takeOut())
  for (let look = 0; existsSync(linux.disk) && look < 20; look += 1) await new Promise((over) => { setTimeout(over, 250) })
  console.log('its disk is gone:', !existsSync(linux.disk), ', its folder:', !existsSync(linux.folder), ', Windows knows it:', await registered() !== undefined)
  if (existsSync(linux.disk)) return
  const isLeft = existsSync(MENU_DIR)
  if (isLeft && readdirSync(MENU_DIR).length === 0) rmdirSync(MENU_DIR)
  console.log('in the start menu WSL has left a folder:', isLeft, ', and it is gone:', !existsSync(MENU_DIR))
  for (const name of MADE) rmSync(join(data, name), { recursive: true, force: true })
  rmSync(note)
  rmdirSync(data)
}

async function trial() {
  if (existsSync(data)) throw new Error(`${data} is there already. Take a folder that is not.`)
  const wsl = await linux.look(true)
  console.log('WSL:', JSON.stringify(wsl, null, 2))
  const problems = [wslProblem(wsl, false)?.why, ...whyNoLinux(wsl)].filter(Boolean)
  if (problems.length > 0) throw new Error(problems.join(' '))
  if (wsl.linuxes.some(hasOurName)) throw new Error(`This PC has a Linux called ${LINUX_NAME} already, so nothing was done.`)
  const [file] = readFaceFiles(APP_DIR).files
  const archive = resolve(what)
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== file.sha256) throw new Error(`${archive} is not ${file.name} of the list.`)
  for (const place of [faces, downloads, join(data, 'node')]) mkdirSync(place, { recursive: true })
  cpSync(join(APP_DIR, 'avatar-engine'), join(app, 'avatar-engine'), { recursive: true })
  for (const name of [...HIDDEN, 'avatars\\picture.txt', 'downloads\\file.txt']) writeFileSync(join(data, name), 'x')
  writeFileSync(note, '{"id":null}')
  await timed('brought in', () => linux.bringIn(archive))
  const { id, folder: place, version } = await registered()
  writeFileSync(note, JSON.stringify({ id }))
  console.log('Windows knows it as', { id, folder: place, version })
  await timed('made ready', () => linux.makeReady(shownNow))
  await timed('looked into, the first start included', () => linux.lookInside(shownNow))
  const path = (...names) => shellQuote(linuxPath(join(data, ...names)))
  const folders = `
echo "mounts:"; grep -E '9p|drvfs' /proc/mounts
echo "all that it sees of the folder:"; (cd ${path()} && find . -path './app/avatar-engine/*' -prune -o -print)
for hidden in ${HIDDEN.map(name => path(name)).join(' ')}; do [ -e "$hidden" ] && echo "SEEN, which must not be: $hidden"; done
[ "$(cat ${path('avatars', 'picture.txt')})" = x ] && echo y > ${path('avatars', 'written.txt')} && echo "the avatars can be read and written"
for place in ${path('app', 'avatar-engine')} ${path('downloads')} ${path()}; do touch "$place/written.txt" 2>&1 | sed 's/^/must not go: /'; done
ls /mnt/*`
  console.log(await inThere(`
echo "user: $(id)"; echo "PATH: $PATH"; echo "free on its disk: $(df -h / | tail -n 1)"
${folders}
cmd.exe /c ver 2>&1 | head -n 1 | sed 's/^/a program of Windows, which must not go: /'
command -v python3 git curl unshare setsid sha256sum tar mountpoint | sed 's/^/there is /'
unshare --user --map-current-user --net -- true && echo "a program without any network can be started"
ps -e -o pid,args | sed 's/^/runs: /'`))
  console.log('what it has written is there in Windows:', existsSync(join(faces, 'written.txt')), ', and nothing beside it:', ![app, downloads, data, join(app, 'avatar-engine')].some(place => existsSync(join(place, 'written.txt'))))
  await timed('a step of install.sh', () => linux.step(app, ['has'], { what: 'The step', ms: 60_000 }))
  // One that waits for ever, as a step that takes long: nobody writes into what it reads.
  await inThere('mkfifo /tmp/never')
  const broken = new AbortController()
  const long = linux.step(app, ['file', '/tmp/never', 'x', 'never'], { what: 'The long step', ms: 60_000, signal: broken.signal }).catch(error => error.name)
  await new Promise((over) => { setTimeout(over, 1500) })
  const count = async () => Number(await inThere('grep -lz "install[.]sh" /proc/[0-9]*/cmdline 2> /dev/null | wc -l'))
  const during = await count()
  // As an update does it with the app.
  try {
    renameSync(app, `${app}.old`)
    renameSync(`${app}.old`, app)
    console.log('the app can be moved while a step of it runs')
  } catch (error) {
    console.log('THE APP CANNOT BE MOVED while a step of it runs:', error.message)
  }
  broken.abort()
  await timed('broken off', () => long)
  console.log('of the step there ran', during, 'and after the break', await count())
  await timed('made ready for drawing', () => linux.makeReady(shown))
  // An empty folder of the downloads is deleted when all is in.
  rmSync(downloads, { recursive: true })
  await timed('looked into again', () => linux.lookInside(shown))
  console.log(await inThere(folders))
  await linux.end()
}

if (what === '--remove') await remove()
else {
  const before = await theirs()
  try {
    await trial()
  } finally {
    if (option === '--keep') console.log(`It stays. Remove it with: node tests/app/try-linux.mjs "${data}" --remove`)
    else if (existsSync(note)) await remove()
    console.log('what is the user\'s is the same as before:', await theirs() === before)
  }
}
