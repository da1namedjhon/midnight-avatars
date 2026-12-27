// Verification of the folders that a talk makes for a while: where they go, that nobody but the user can read them, and that what is left of a
// talk that was killed is removed, but never what another copy of the app still uses. With real processes and real folders. All of them
// are in folders of this check, and nothing of it has a window.
//
// The part in WSL runs the real script there, in a folder of its own under /tmp. Where no WSL is running it is left out, and none is started.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { home, runningLinux, SRC, temp } from './claude-way.mjs'
import { assert, check, same, tally, until } from './voice-rig.mjs'

const usual = join(home, 'AppData', 'Local', 'Temp')
mkdirSync(usual, { recursive: true })
const useTemp = (folder) => { process.env.TEMP = process.env.TMP = folder }
useTemp(usual)

const { beginTrial, clearLeft, endTrial, madeBy, makeSpool, tempRoot, trialFolderForWsl, TRIAL_FOLDER } = await import(`${SRC}/talk/temp-folders.ts`)
const { TALK_DIR } = await import(`${SRC}/host/places.ts`)
const { WslPlace } = await import(`${SRC}/talk/place-wsl.ts`)
const { WindowsPlace } = await import(`${SRC}/talk/place-windows.ts`)

const SPOOL = 'midnight-avatars-worker-'
const spools = (root = usual) => readdirSync(root).filter(name => name.startsWith(SPOOL)).map(name => join(root, name))
/** A process number that nobody has. */
const NOBODY = 2147483644
/** Make a thing older than it is. */
const age = (path) => { const then = new Date(Date.now() - 5 * 60_000); utimesSync(path, then, then) }
const started = new Set()
/** Start a program without a window. What it says first is waited for. */
const run = async (args) => {
  const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  started.add(child)
  const gone = new Promise((resolve) => { child.on('exit', () => { started.delete(child); resolve() }) })
  let said = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => { said += chunk })
  child.stdin.on('error', () => {})
  await until('its first line', () => said.includes('\n'), 10_000)
  return { child, gone, said: () => said, kill: async () => { child.kill(); await gone } }
}
/** Another copy of the app, as far as it has to do with these folders: it does something and stays. */
const copy = does => run(['--input-type=module', '-e', `
  const { beginTrial, makeSpool, TRIAL_FOLDER } = await import(${JSON.stringify(`${SRC}/talk/temp-folders.ts`)})
  console.log(${does}); setInterval(() => {}, 1000)`])

console.log('== 1. where they go ==')
await check('into the temporary folder of the user, as long as that is in the user’s own folder, which other users cannot enter', () => {
  same([tempRoot(), trialFolderForWsl()], [usual, join(usual, 'midnight-avatars-check')])
  useTemp(usual.toUpperCase())
  same(tempRoot().toLowerCase(), usual.toLowerCase())
  same(TRIAL_FOLDER, join(TALK_DIR, 'terminal-check'))
  useTemp(usual)
})
await check('a temporary folder anywhere else is not used, because whoever can read it could read them: they go into the app’s own', () => {
  const [shared, beside, link] = [join(temp, 'shared'), `${home}2`, join(home, 'linked')]
  for (const folder of [shared, beside]) mkdirSync(folder)
  symlinkSync(shared, link, 'junction')
  for (const folder of [shared, beside, link, join(process.env.SystemRoot, 'Temp'), join(temp, 'nowhere')]) {
    useTemp(folder)
    same(tempRoot(), join(TALK_DIR, 'temp'), folder)
    const spool = makeSpool()
    same([spools(join(TALK_DIR, 'temp')), readdirSync(shared)], [[spool], []], folder)
    rmSync(spool, { recursive: true })
    same(new WslPlace({ subprocess: {}, wslExe: 'wsl.exe', distro: '', claudeBin: '', hostCwd: temp, graceMs: 1 }).trial.folder, join(TALK_DIR, 'temp', 'midnight-avatars-check'))
  }
  assert(new WindowsPlace({ subprocess: {}, claudeBin: '', hostCwd: temp, graceMs: 1 }).trial.folder.startsWith(home), 'the other one')
  useTemp(usual)
})

console.log('== 2. what is left of a talk that was killed ==')
await check('the start of the app removes spool folders whose process is gone, and leaves those in use, new ones and all others', async () => {
  const folder = (name, keeper) => {
    const path = join(usual, name)
    mkdirSync(join(path, 'mod', 'hooks'), { recursive: true })
    writeFileSync(join(path, 'commands.jsonl'), '{"text":"a task"}')
    if (keeper !== undefined) writeFileSync(join(path, 'channel'), keeper)
    return path
  }
  const [killed, unborn, cut] = [folder(`${SPOOL}aa`, `${NOBODY}`), folder(`${SPOOL}bb`), folder(`${SPOOL}cc`, '')]
  for (const path of [unborn, cut]) age(path)
  const [fresh, others] = [folder(`${SPOOL}dd`), folder('midnight-avatars-workers', `${NOBODY}`)]
  const other = await copy('makeSpool()')
  const used = other.said().trim()
  // However old it is.
  age(used)
  const mine = makeSpool()
  clearLeft()
  same([killed, unborn, cut, fresh, others, used, mine].map(path => existsSync(path)), [false, false, false, true, true, true, true])
  await other.kill()
  clearLeft()
  same([used, fresh, mine].map(path => existsSync(path)), [false, true, true])
  for (const path of [fresh, others, mine]) rmSync(path, { recursive: true })
})
await check('the real channel: two copies of the app side by side, one killed, one ended', async () => {
  const channel = () => run([fileURLToPath(`${SRC}/talk/spool-channel.ts`)])
  const dirOf = ({ said }) => JSON.parse(said().split('\n')[0]).dir
  const [one, two] = [await channel(), await channel()]
  same(spools().sort(), [dirOf(one), dirOf(two)].sort())
  one.child.stdin.write(`FILE mod/hooks/spool.js ${Buffer.from('x').toString('base64')}\nCMD {"text":"a task"}\n`)
  await until('the task', () => readFileSync(join(dirOf(one), 'commands.jsonl'), 'utf8').includes('a task'))
  await one.kill()
  assert(existsSync(dirOf(one)), 'nothing was left')
  clearLeft()
  same(spools(), [dirOf(two)])
  two.child.stdin.end()
  await two.gone
  same(spools(), [])
})
for (const [where, folderOf] of [['on Windows', () => TRIAL_FOLDER], ['for WSL', trialFolderForWsl]]) {
  await check(`the trial ${where}: what a killed one has made goes with its folder, and nothing of one that runs`, async () => {
    const folder = folderOf()
    const trial = async (name) => {
      const other = await copy(`String(beginTrial(${JSON.stringify(folder)}, '${name}'))`)
      writeFileSync(join(folder, madeBy(name)), '')
      return other
    }
    const [killed, runs] = [await trial('aaaa1111'), await trial('bbbb2222')]
    await killed.kill()
    clearLeft()
    same(readdirSync(folder), [madeBy('bbbb2222'), `trial-${runs.child.pid}-bbbb2222`])
    await runs.kill()
    clearLeft()
    same(existsSync(folder), false)
    // One that has come to its end, beside one that has just begun and made nothing yet.
    beginTrial(folder, 'cccc3333')
    beginTrial(folder, 'dddd4444')
    endTrial(folder, 'cccc3333')
    clearLeft()
    same(readdirSync(folder), [`trial-${process.pid}-dddd4444`])
    endTrial(folder, 'dddd4444')
    same(existsSync(folder), false)
    // The window of the user, in which they sign in, can be open there.
    mkdirSync(folder)
    clearLeft()
    same(existsSync(folder), true)
    rmSync(folder, { recursive: true })
  })
}
await check('it never throws, and makes nothing where there was nothing', () => {
  useTemp(join(temp, 'nowhere'))
  clearLeft()
  useTemp(usual)
  clearLeft()
  same(readdirSync(usual), [])
})

console.log('== 3. the same in WSL ==')
const channelScript = new WslPlace({ subprocess: {}, wslExe: 'wsl.exe', distro: '', claudeBin: '', hostCwd: temp, graceMs: 1 }).channelSource()
/** Runs two of the real scripts at once among folders that others have left, and says what is there after that and at the end. */
const IN_WSL = `root=$(mktemp -d /tmp/avatars-check-XXXXXXXX) || exit 3
trap 'kill $claude 2>/dev/null; rm -rf "$root"' EXIT
script=\${1//'/tmp/midnight-avatars-worker.'/"$root/midnight-avatars-worker."}
[ "$script" != "$1" ] || exit 4
gone=$(sh -c 'echo $$')
folder() { mkdir -p "$root/$1/mod/hooks"; echo '{"text":"a task"}' > "$root/$1/commands.jsonl"; [ -z "$2" ] || echo "$2" > "$root/$1/channel"; }
list() { (cd "$root" && echo "$1" $(ls -d midnight* | sed "s/^midnight-avatars-worker/w/; s/^w\\.$(basename "$one")\\$/w.one/")); }
( cd / && exec -a claude sleep 60 ) & claude=$!
folder midnight-avatars-worker.killed "$gone"
folder midnight-avatars-worker.reused $$
folder midnight-avatars-worker.unborn ""; touch -d '5 minutes ago' "$root/midnight-avatars-worker.unborn"
folder midnight-avatars-worker.fresh ""
folder midnight-avatars-worker.claude "$gone"; echo $claude > "$root/midnight-avatars-worker.claude/pid"
folder midnight-avatars-workers "$gone"
folder elsewhere "$gone"; ln -s "$root/elsewhere" "$root/midnight-avatars-worker.link"
# Start one, and wait until it has done everything before its first instruction.
begin() { mkfifo "$root/$1.in"; bash -c "$script" < "$root/$1.in" > "$root/$1.out" & eval "$1=$!"; }
ready() { for i in $(seq 100); do grep -q ready "$root/$1.out" && return; sleep 0.05; done; echo "no answer of $1"; exit 5; }
begin first; exec 7> "$root/first.in"; echo READY >&7; ready first
used=$(sed -n 's/.*"dir":"\\([^"]*\\)".*/\\1/p' "$root/first.out")
touch -d '5 minutes ago' "$used"
begin second; exec 8> "$root/second.in"; echo READY >&8; ready second
mine=$(sed -n 's/.*"dir":"\\([^"]*\\)".*/\\1/p' "$root/second.out")
cd "$root"
echo left $(ls -d midnight-avatars-worker* | grep -vxF -e "\${used##*/}" -e "\${mine##*/}")
echo used $(stat -c %a "$used" "$mine") $(ls elsewhere)
# The first one is killed as if WSL had been stopped, and the next one clears up.
kill -KILL $first; wait $first 2>/dev/null
[ -d "$used" ] && echo stays
begin third; exec 9> "$root/third.in"; echo READY >&9; ready third
[ -d "$used" ] || echo cleared
[ -d "$mine" ] && echo kept
exec 7>&- 8>&- 9>&-; wait $second $third
[ -d "$mine" ] || echo ended
`
const linux = runningLinux()
if (linux !== undefined) {
  await check('the next script removes what is left, and nothing of a second copy of the app, of a Claude Code that runs, or of anybody else', () => {
    const said = execFileSync('wsl.exe', ['-d', linux, '-e', 'bash', '-c', IN_WSL, 'bash', channelScript], { windowsHide: true, timeout: 30_000, env: { ...process.env, WSL_UTF8: '1' } }).toString()
    same(said.trim().split('\n'), [
      'left midnight-avatars-worker.claude midnight-avatars-worker.fresh midnight-avatars-worker.link midnight-avatars-workers', 'used 700 700 channel commands.jsonl mod', 'stays', 'cleared', 'kept', 'ended',
    ])
  })
} else console.log('  SKIP  no Linux of the user is running')

for (const child of started) child.kill()
await sleep(100)
rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
const { failures, passes } = tally
console.log(failures === 0 ? `\nALL ${passes} CHECKS PASSED` : `\n${failures} CHECKS FAILED, ${passes} passed`)
process.exit(failures === 0 ? 0 : 1)
