// The installation of the face from nothing to done, broken off in the middle of every step and gone on with, on PCs that cannot have it, and its removal.
// WSL is a stand-in (`fixtures/linux-world.mjs`), and the files are small ones of our own from a server on this PC: no Linux is started, nothing is
// fetched from the internet, and nobody is asked for an administrator.
//   node tests/app/verify-setup-face.mjs
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { APP_DIR, LINUX_NAME } from '../../server/host/places.ts'
import { readFaceFiles } from '../../server/setup/face-files.ts'
import { limitsFrom } from '../../server/setup/linux.ts'
import { lookAtPc } from '../../server/setup/pc.ts'
import { contents, GOOD_PC, serve, setupIn } from './fixtures/bench.mjs'
import { assert, check, finish, same, temp, thrownBy, until } from './fixtures/checks.mjs'
import { failed, GOOD_WSL, THEIRS, until as goesOn, worldAt } from './fixtures/linux-world.mjs'

const server = await serve()
const GIB = 2 ** 30
let nth = 0
const at = () => join(temp, `Jörg & [Co] (${nth += 1})`, 'data')
/** Put the file of a release into the downloads, as somebody does by hand. */
const byHand = ({ list, dir }) => {
  const { name } = list.files.at(-1)
  mkdirSync(join(dir, 'downloads'), { recursive: true })
  writeFileSync(join(dir, 'downloads', name), contents[basename(name)])
}
/** A setup in a new folder, or in a given one. */
const fresh = ({ dir = at(), first, hasRelease = true, ...change } = {}) => {
  server.asked.length = 0
  server.how.clear()
  const bench = setupIn(dir, server.base, { ...first && { world: worldAt(`${dir}.world.json`, first) }, ...change })
  if (hasRelease) byHand(bench)
  return bench
}
const face = bench => bench.part('face')
const over = bench => until(async () => !bench.face.isBusy && face(bench), 'the end of the installation')
/** Install it. @returns how it stands then. */
const install = async (bench) => {
  await bench.setup.install(['face'])
  return over(bench)
}
const refusal = async (body) => {
  const { status, message } = await thrownBy(body)
  assert(status === 409 && /^[A-Z].*\.$/.test(message), `${status} ${message}`)
  return message
}
const noteOf = ({ dir }) => existsSync(join(dir, 'face.json')) ? JSON.parse(readFileSync(join(dir, 'face.json'), 'utf8')) : undefined
const downloads = ({ dir }) => readdirSync(join(dir, 'downloads'), { recursive: true }).map(name => name.replaceAll('\\', '/')).filter(name => name !== 'at-work.lock').sort()
/** What WSL has made in the start menu. */
const menuOf = ({ dir }) => join(dir, 'menu', LINUX_NAME)
/** The folders of Windows that the Linux sees since it began last, those where it may write with a star. */
const seenBy = ({ dir, world }) => world.read().mounts.map(({ windows, isWritable }) => `${windows.replace(`${dir}\\`, '')}${isWritable ? ' *' : ''}`).sort()
/** The calls, without looks, and without checksums and folders. */
const callsOf = ({ world }) => world.read().calls.filter(call => call !== 'look').map(call => call.split(' ')[0])
/** What must be so at every moment: only calls that are allowed, and nothing of the user's is any different. */
const isHarmless = ({ world }, others = THEIRS) => {
  const { violations, wsl, default: main } = world.read()
  same([violations, wsl.linuxes.filter(({ name }) => name !== LINUX_NAME), main], [[], others, others[0]?.id ?? wsl.linuxes[0]?.id ?? null], 'what is the user\'s')
}
/** Everything is in, and only what somebody has put there is left in the downloads. */
const isWhole = async (bench) => {
  const { inside, isRunning } = bench.world.read()
  const { state, error } = await face(bench)
  same([state, error], ['there', undefined])
  same(Object.keys(inside.files).sort(), bench.list.files.slice(1).map(({ sha256 }) => sha256).sort(), 'what is inside')
  same([inside.user, inside.engines, inside.trials > 0, isRunning], ['avatar', true, true, false])
  same(downloads(bench), ['depth.onnx'])
  isHarmless(bench)
}
/** Nothing of it is left. */
const isGone = (bench, others) => {
  same([existsSync(join(bench.dir, 'linux')), existsSync(menuOf(bench)), noteOf(bench), downloads(bench)], [false, false, undefined, ['depth.onnx']])
  assert(!bench.world.read().wsl.linuxes.some(({ name }) => name === LINUX_NAME), 'the Linux is still there')
  isHarmless(bench, others)
}

console.log('== 0. the list ==')
await check('every file of the real list has one place, a size, a checksum and addresses, and a package its exact version', () => {
  const { files, made } = readFaceFiles(APP_DIR)
  same([...new Set(files.map(({ group }) => group))].sort(), ['linux', 'models', 'own', 'packages', 'python', 'sources'])
  for (const key of ['name', 'sha256']) same(new Set(files.map(file => file[key])).size, files.length, key)
  const places = files.flatMap(({ to }) => to === undefined ? [] : [to])
  same(new Set(places).size, places.length)
  const wrong = files.filter(({ name, group, url, second, bytes, sha256, to, package: title, version, leaveOut, unpacked }) => !(
    /^[\w.+-]+(?:\/[\w.+-]+)*$/.test(name) && !name.includes('..') && /^[\da-f]{64}$/.test(sha256) && bytes > 0 && unpacked > 0
    && [url, second].every(address => address === undefined || address.startsWith('https://')) && (url === undefined) === (group === 'own') && url !== (second ?? '')
    && (group === 'packages'
      ? name.toLowerCase().startsWith(`${title.replaceAll('-', '_').toLowerCase()}-${version}-`) && name.endsWith('.whl') && to === undefined
      : title === undefined && leaveOut === undefined && (group === 'linux' ? to === undefined : /^(?:ditto|life)\/\w/.test(to) && !to.includes('..')))
  ))
  same([wrong, made > 0], [[], true])
})
await check('what is this app\'s own lies beside the archive of its release, and has no address before there is one', () => {
  const app = join(temp, 'released')
  for (const dir of ['setup', 'avatar-engine']) mkdirSync(join(app, dir), { recursive: true })
  writeFileSync(join(app, 'avatar-engine', 'files.json'), JSON.stringify({ made: 1, files: [{ name: 'depth.onnx', group: 'own' }, { name: 'x', group: 'linux', url: 'https://example.org/x' }] }))
  const addresses = (url) => {
    writeFileSync(join(app, 'setup', 'fixed.json'), JSON.stringify({ app: { url } }))
    return readFaceFiles(app).files.map(file => file.url)
  }
  same([addresses(''), addresses('https://example.org/releases/v1/app.zip')], [[undefined, 'https://example.org/x'], ['https://example.org/releases/v1/depth.onnx', 'https://example.org/x']])
  same(readFaceFiles(join(temp, 'nowhere')), undefined)
})

console.log('== 1. from nothing to done ==')
await check('while a file comes only with a release, that is said, and nothing begins', async () => {
  const bench = fresh({ hasRelease: false })
  const { state, why } = await face(bench)
  assert(state === 'later' && why.includes('depth.onnx') && why.endsWith('.'), `${state} ${why}`)
  same(await refusal(() => bench.setup.install(['face'])), `Face: ${why}`)
  same([callsOf(bench), server.asked, existsSync(join(bench.dir, 'downloads'))], [[], [], false])
})
await check('where only the voice chat is possible, that is said with the reason, and what is wrong with the card', async () => {
  const why = async change => (await fresh({ pc: { ...GOOD_PC, ...change } }).setup.state()).whyNoAvatars
  same(await why({}), undefined)
  const none = await why({ card: null })
  assert(none.includes('AMD') && none.includes('NVIDIA RTX'), none)
  assert((await why({ card: { ...GOOD_PC.card, gigabytes: 6 } })).includes('with 6 GB'), 'a small one')
})
await check('how much the PC is to do is proposed only where it can have the face', async () => {
  const on = async change => (await fresh({ pc: { ...GOOD_PC, ...change } }).setup.state()).profile
  same([(await on({})).best, (await on({ card: { ...GOOD_PC.card, gigabytes: 8 } })).best], ['full', 'balanced'])
  same([await on({ card: null }), await on({ card: { ...GOOD_PC.card, gigabytes: 6 } }), (await fresh({ hasRelease: false }).setup.state()).profile], [undefined, undefined, undefined])
})
await check('all of it: the small Linux first, then everything else, each file once, and deleted when it is in', async () => {
  const bench = fresh()
  const files = bench.list.files
  const before = await face(bench)
  same([before.state, before.bytes, before.got, before.steps], ['missing', files.reduce((sum, { bytes }) => sum + bytes, 0), files.at(-1).bytes, undefined])
  const seen = []
  await bench.setup.install(['face'])
  await until(async () => {
    seen.push(await face(bench))
    return !bench.face.isBusy
  }, 'the end')
  await isWhole(bench)
  same(callsOf(bench), ['import', 'ready', 'terminate', 'inside', 'has', 'python', 'package', 'package', 'file', 'file', 'file', 'engines', 'trial', 'ready', 'terminate', 'terminate'])
  assert(seen.every(({ state, steps }) => ['waiting', 'fetching', 'installing', 'there'].includes(state) && (steps === undefined || steps.reduce((sum, { share }) => sum + share, 0) === 100)), JSON.stringify(seen))
  assert(seen.some(({ steps }) => steps?.some(({ done }) => done > 0)), 'no step was seen')
  same(server.asked, files.slice(0, -1).map(({ name }) => basename(name)))
  const { linux, steps, card } = noteOf(bench)
  same([linux.name, linux.folder, linux.id, Object.keys(steps), card], [LINUX_NAME, join(bench.dir, 'linux'), bench.world.read().wsl.linuxes.at(-1).id, ['linux', 'python', 'packages', 'models', 'engines', 'trial'], { name: GOOD_PC.card.name, driver: GOOD_PC.card.driver }])
  const { got, bytes } = await face(bench)
  same(got, bytes)
})
await check('each file goes where the list says, and what nobody needs is named to the one who unpacks it', async () => {
  const bench = fresh()
  await install(bench)
  const { files } = bench.world.read().inside
  same(bench.list.files.slice(1).map(({ sha256 }) => files[sha256]), ['ditto/env/bin/python', 'ditto/vendor/ditto/core/crop.py', 'big_libs-1.0-py3-none-any.whl big_libs/lib_win_* big_libs/lib_sm80.so*', 'small-2.0+x-py3-none-any.whl', 'ditto/models/decoder.pth', 'life/depth.onnx'])
})
await check('what is there already is not begun again, neither by this program nor by the next one', async () => {
  const bench = fresh()
  await install(bench)
  const [{ length }, made] = [bench.world.read().calls, callsOf(bench).length]
  await bench.setup.install(['face'])
  const next = fresh({ dir: bench.dir })
  await next.setup.install(['face'])
  same([(await face(next)).state, server.asked, callsOf(next).length, bench.world.read().calls.slice(length).every(call => call === 'look')], ['there', [], made, true])
})
await check('their lock is held to the end', async () => {
  const bench = fresh()
  let isHeld
  bench.world.at.set('trial before', () => { isHeld = setupIn(bench.dir, server.base).lock.isElsewhere() })
  same([(await install(bench)).state, isHeld, bench.lock.isElsewhere()], ['there', true, false])
})
/** Have the server take a moment for every file. @returns the most requests it has had at once. */
const slowly = (bench) => {
  let [now, most] = [0, 0]
  const names = [...bench.list.files.map(({ name }) => basename(name)), 'whisper-bin-x64.zip', 'ggml-small.en.bin']
  for (const name of names) {
    server.how.set(name, ({ usual, res }) => {
      most = Math.max(most, now += 1)
      res.on('close', () => { now -= 1 })
      setTimeout(usual, 40)
    })
  }
  return () => most
}
await check('together with another part: only one is fetched at a time, and the other part first', async () => {
  const bench = fresh()
  const most = slowly(bench)
  await bench.setup.install(['listening', 'face'])
  const states = new Set()
  await until(async () => {
    states.add((await face(bench)).state)
    return !bench.face.isBusy
  }, 'the end')
  same([(await bench.part('listening')).state, (await face(bench)).state, most(), states.has('waiting')], ['there', 'there', 1, true])
  same(server.asked.slice(0, 3), ['whisper-bin-x64.zip', 'ggml-small.en.bin', 'ubuntu.tar.gz'])
})
await check('another part that is asked for while the face is fetched: it waits for the file that is on its way, and not for all of them', async () => {
  const bench = fresh()
  const most = slowly(bench)
  await bench.setup.install(['face'])
  await until(() => server.asked.includes('cpython+1.tar.gz'), 'the second file')
  await bench.setup.install(['listening'])
  same((await bench.part('listening')).state, 'waiting')
  await over(bench)
  same([(await bench.part('listening')).state, (await face(bench)).state, most()], ['there', 'there', 1])
  same(server.asked.slice(1, 5), ['cpython+1.tar.gz', 'whisper-bin-x64.zip', 'ggml-small.en.bin', 'crop.py'])
})
await check('stopped while one waits for the other, nobody waits any more, and both go on the next time', async () => {
  const bench = fresh()
  server.how.set('cpython+1.tar.gz', ({ upTo }) => { upTo(1000) })
  await bench.setup.install(['face'])
  await until(() => server.asked.includes('cpython+1.tar.gz'), 'the second file')
  await bench.setup.install(['listening'])
  await bench.setup.stop()
  same([(await bench.part('listening')).state, (await face(bench)).state], ['missing', 'missing'])
  server.how.clear()
  await bench.setup.install(['listening', 'face'])
  await over(bench)
  same([(await bench.part('listening')).state, (await face(bench)).state], ['there', 'there'])
})
await check('the room it needs is the most that lies on the drive at any moment, in the order of the work, and three GB more', async () => {
  // Each file has 200 kB, and twice as much when it is unpacked. The one of the release stays where somebody has put it.
  const [unit, spare] = [200_000, 3e9]
  const roomOf = async bench => (await bench.face.room() - spare) / unit
  const bench = fresh()
  // The Linux is 2 then. The other five come, 7, and each is there twice and then deleted: 9, 8, 10, 9 and so on to 12, then the one that stays, 14, and what is made.
  same(await roomOf(bench), 16.5)
  same(await roomOf(fresh({ faceFiles: list => ({ ...list, made: 0 }) })), 14)
  // The Linux alone can be the most: 1 to fetch and 9 out of it, with all else after that.
  same(await roomOf(fresh({ faceFiles: ({ files }) => ({ made: 0, files: files.map((file, index) => ({ ...file, unpacked: index === 0 ? 9 * unit : 0 })) }) })), 14)
  bench.world.at.set('package before', goesOn)
  await bench.setup.install(['face'])
  await until(() => callsOf(bench).at(-1) === 'package', 'the first package')
  await bench.setup.stop()
  // The Linux and Python are in, and the rest has come: 2, 1, 3, 2, 4, 3, 5, 4, 6 and what is made.
  same(await roomOf(bench), 8.5)
  bench.world.at.clear()
  await install(bench)
  same(await bench.face.room(), 0)
  const real = await fresh({ hasRelease: false, faceFiles: () => readFaceFiles(APP_DIR) }).face.room()
  assert(real > 16.5e9 && real < 17.5e9, String(real))
})

console.log('== 1b. who draws in there ==')
/** Somebody who has programs in the Linux, and takes a moment to end them. `told` has what the gate said each time it was something new. */
const drawer = (bench) => {
  const { gate } = bench.setup
  const seen = { told: [], ended: [] }
  gate.join({
    letGo: async () => {
      const before = bench.world.read().calls.filter(call => call !== 'look').length
      const why = gate.why()
      await new Promise((resolve) => { setTimeout(resolve, 60) })
      seen.ended.push([why, bench.world.read().calls.filter(call => call !== 'look').length - before])
    },
    changed: () => { seen.told.push(gate.why()) },
  })
  return seen
}
const [NOT_YET, INSTALLING, REMOVING] = ['The face is not installed yet. The setup does that.', 'The face is being installed. The setup shows how far it is.', 'The face is being removed.']
await check('nothing may be started there before all is in, and what runs is ended before the installation and the removal begin', async () => {
  const bench = fresh()
  const seen = drawer(bench)
  same(bench.setup.gate.why(), NOT_YET)
  const { length } = bench.world.read().calls
  bench.setup.gate.why()
  same(bench.world.read().calls.length, length, 'nobody is asked for that')
  await install(bench)
  same([seen.told, seen.ended], [[NOT_YET, INSTALLING, ''], [[INSTALLING, 0]]])
  await bench.setup.remove('face')
  same([seen.told.slice(3), seen.ended.slice(1)], [[REMOVING, NOT_YET], [[REMOVING, 0]]])
})
await check('it is open again after a removal that has failed, and closed after an installation that has', async () => {
  const bench = fresh()
  await install(bench)
  const seen = drawer(bench)
  bench.world.at.set('unregister before', () => failed('E_ACCESSDENIED'))
  await refusal(() => bench.setup.remove('face'))
  same([seen.told, bench.setup.gate.why()], [[REMOVING, ''], ''])
  bench.world.at.clear()
  await bench.setup.remove('face')
  bench.world.at.set('engines before', () => ({ code: 1, out: '', err: 'x' }))
  same([(await install(bench)).state, bench.setup.gate.why()], ['failed', NOT_YET])
})
await check('it says why it is closed: a restart, another card, a newer version of the app, a PC that cannot have it, or a Linux that is gone', async () => {
  const NO_WSL = { ...GOOD_WSL, version: undefined, hasPlatform: false, isVirtual: false, linuxes: [] }
  const waits = fresh({ first: { wsl: NO_WSL, default: null } })
  await waits.setup.prepareWindows()
  await waits.setup.windowsPrepared()
  assert(waits.setup.gate.why().includes('restarted'), waits.setup.gate.why())
  await face(waits)
  assert(waits.setup.gate.why().includes('restarted'), waits.setup.gate.why())

  const bench = fresh()
  await install(bench)
  const newer = fresh({ dir: bench.dir, faceFiles: ({ made, files }) => ({ made, files: files.map((file, index) => index === 3 ? { ...file, sha256: 'f'.repeat(64) } : file) }) })
  assert(newer.setup.gate.why().includes('newer face'), newer.setup.gate.why())
  const other = fresh({ dir: bench.dir, pc: { ...GOOD_PC, card: { ...GOOD_PC.card, name: 'NVIDIA GeForce RTX 5090' } } })
  const { told } = drawer(other)
  // Which card there is, it only knows when somebody has looked.
  same(other.setup.gate.why(), '')
  await face(other)
  assert(told.length === 1 && told[0].includes('another graphics card'), told.join())
  await bench.world.run('C:\\Windows\\System32\\wsl.exe', ['--unregister', LINUX_NAME], { ms: 1 })
  same(fresh({ dir: bench.dir }).setup.gate.why(), NOT_YET)

  const never = fresh({ pc: { ...GOOD_PC, card: null } })
  await face(never)
  assert(never.setup.gate.why().includes('cannot be'), never.setup.gate.why())
})
await check('an engine in a Linux of the user\'s is not the setup\'s business, and that is said', async () => {
  const why = 'The settings say that the avatar engine is in your Linux Mine, so it is not installed from here.'
  const bench = fresh({ face: { otherFace: why } })
  same([(await face(bench)).state, await refusal(() => bench.setup.install(['face'])), callsOf(bench)], ['impossible', `Face: ${why}`, []])
  same((await bench.setup.state()).whyNoAvatars, undefined, 'they have a face')
})

await check('it sees the avatars, where it may write, the engine, and the downloads for as long as it is installed; and nothing that Windows starts or trusts', async () => {
  for (const [facesDir, name] of [[undefined, 'avatars'], [join(temp, 'on another drive'), join(temp, 'on another drive')]]) {
    const bench = fresh({ facesDir })
    for (const file of ['settings.json', 'node\\node.exe', 'app\\server\\main.ts']) {
      mkdirSync(join(bench.dir, file, '..'), { recursive: true })
      writeFileSync(join(bench.dir, file), 'x')
    }
    const seen = new Set()
    for (const step of ['inside', 'python', 'package', 'file', 'engines', 'trial']) bench.world.at.set(`${step} after`, () => { seen.add(seenBy(bench).join()) })
    await install(bench)
    same([...seen], [[`${name} *`, 'app\\avatar-engine', 'downloads'].sort().join()])
    // The next time it begins it is for drawing.
    await bench.world.run('C:\\Windows\\System32\\wsl.exe', ['-d', LINUX_NAME, '--cd', '/', '-e', 'bash', '-s'], { input: '', ms: 1 })
    same(seenBy(bench), [`${name} *`, 'app\\avatar-engine'].sort())
    assert(existsSync(facesDir ?? join(bench.dir, 'avatars')), 'a folder that is not there could not be shown')
  }
})
await check('one that still runs is ended first, because it sees only what was there when it began', async () => {
  const bench = fresh()
  bench.world.at.set('has before', () => ({ code: 1, out: '', err: 'x' }))
  same((await install(bench)).state, 'failed')
  bench.world.at.clear()
  bench.world.change((now) => { Object.assign(now, { isRunning: true, mounts: [], calls: [] }) })
  same([(await install(bench)).state, callsOf(bench).slice(0, 2)], ['there', ['terminate', 'inside']])
})

console.log('== 2. broken off ==')
/** The setup as a program of its own, that is ended when it is at some point. @returns its exit code and what it said. */
const program = (dir, words, dies = '') => new Promise((resolve) => {
  const child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures', 'at-work.mjs'), dir, server.base, ...words], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WORLD_DIES: dies } })
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { said += chunk })
  child.on('close', (code) => { resolve({ code, said }) })
})
const NAMES = ['import', 'ready', 'inside', 'has', 'python', 'package', 'file', 'engines', 'trial', 'terminate']
const POINTS = NAMES.flatMap(name => [`${name} before`, `${name} middle`, `${name} after`])
await check('killed before, in and after every call, it goes on, and brings in the Linux anew only when that was not finished', async () => {
  const wrong = []
  const one = async (point) => {
    const bench = fresh()
    const killed = await program(bench.dir, ['install', 'face', '--yes'], point)
    isHarmless(bench)
    const { state } = await face(bench)
    const again = await program(bench.dir, ['install', 'face', '--yes'])
    const imports = callsOf(bench).filter(name => name === 'import').length
    const isEarly = /^(?:import|ready|terminate) /.test(point)
    if (killed.code === 0 || state === 'there' || again.code !== 0 || imports !== (isEarly ? 2 : 1)) wrong.push([point, killed.code, state, again.code, imports, again.said.slice(-300)])
    else await isWhole(bench).catch((error) => { wrong.push([point, error.message]) })
  }
  const queue = [...POINTS]
  await Promise.all([1, 2].map(async () => { for (let point = queue.shift(); point !== undefined; point = queue.shift()) await one(point) }))
  same(wrong, [])
})
await check('broken off at the very end, when only the folders are left to be seen to, it is not done, and goes on there', async () => {
  for (const when of ['before', 'after']) {
    const bench = fresh()
    let times = 0
    bench.world.at.set(`ready ${when}`, () => { times += 1; return times === 2 ? { code: 1, out: '', err: 'x' } : undefined })
    same([(await install(bench)).state, noteOf(bench).ready, bench.setup.gate.why()], ['failed', undefined, NOT_YET])
    bench.world.at.clear()
    server.asked.length = 0
    same([(await install(bench)).state, server.asked, callsOf(bench).filter(name => name === 'import').length], ['there', [], 1])
    await isWhole(bench)
  }
})
await check('stopped in the middle of every step, nothing runs in the Linux any more, and it goes on from there', async () => {
  for (const name of NAMES.slice(0, -1)) {
    const bench = fresh()
    bench.world.at.set(`${name} before`, goesOn)
    await bench.setup.install(['face'])
    await until(() => callsOf(bench).at(-1) === name, name)
    await bench.setup.stop()
    const { state, error } = await face(bench)
    same([state, error, bench.face.isBusy, bench.lock.isElsewhere(), callsOf(bench).at(-1)], ['missing', undefined, false, false, 'terminate'], name)
    bench.world.at.clear()
    same((await install(bench)).state, 'there', name)
    await isWhole(bench)
  }
})
await check('stopped while it downloads, the part stays, and the next time the rest is asked for', async () => {
  const bench = fresh()
  server.how.set('decoder.pth', ({ upTo }) => { upTo(150_000) })
  await bench.setup.install(['face'])
  await until(async () => downloads(bench).some(name => name.startsWith('decoder.pth')) && (await face(bench)).got > 1_200_000, 'a part')
  await bench.setup.stop()
  const { state, got } = await face(bench)
  server.how.clear()
  server.asked.length = 0
  same([state, (await install(bench)).state], ['missing', 'there'])
  assert(got > 1_200_000 && server.asked.length === 1 && /^decoder\.pth from \d+$/.test(server.asked[0]), `${got} ${server.asked.join()}`)
})

console.log('== 3. what goes wrong ==')
await check('an address that is dead, or gives something else: the second one is used; without a right one it says so', async () => {
  const [dead, other] = [({ res }) => { res.writeHead(404).end() }, ({ res }) => { res.end(Buffer.alloc(200_000)) }]
  const bench = fresh()
  server.how.set('ubuntu.tar.gz', dead).set('decoder.pth', other)
  same((await install(bench)).state, 'there')
  assert(server.asked.includes('second/ubuntu.tar.gz') && server.asked.includes('second/decoder.pth') && !server.asked.includes('second/crop.py'), server.asked.join())
  await isWhole(bench)
  const none = fresh()
  for (const name of ['decoder.pth', 'second/decoder.pth']) server.how.set(name, other)
  const { state, error } = await install(none)
  assert(state === 'failed' && error.includes('not the file that was expected'), `${state} ${error}`)
  same([callsOf(none).slice(3), none.world.read().inside.files], [['inside', 'has', 'terminate'], {}])
  server.how.clear()
  same((await install(none)).state, 'there')
})
await check('something else under the name of a file: it stays, that is said, and nothing begins', async () => {
  const bench = fresh()
  const path = join(bench.dir, 'downloads', 'cpython+1.tar.gz')
  writeFileSync(path, contents['cpython+1.tar.gz'].map(byte => byte ^ 1))
  const { state, error } = await install(bench)
  assert(state === 'failed' && error.startsWith(path), error)
  same([callsOf(bench), server.asked, existsSync(path)], [[], [], true])
})
await check('what somebody has put into the downloads is used, not fetched, and stays there', async () => {
  const bench = fresh()
  for (const { name } of bench.list.files) {
    mkdirSync(join(bench.dir, 'downloads', name, '..'), { recursive: true })
    writeFileSync(join(bench.dir, 'downloads', name), contents[basename(name)])
  }
  const before = downloads(bench)
  same([(await install(bench)).state, server.asked, downloads(bench)], ['there', [], before])
})
/** What a PC must not have, and a word of what is said then. */
const LACKING = {
  'an old Windows': [{ pc: { ...GOOD_PC, build: 19_043 } }, '21H2'],
  'no card': [{ pc: { ...GOOD_PC, card: null } }, 'RTX'],
  'a small card': [{ pc: { ...GOOD_PC, card: { ...GOOD_PC.card, gigabytes: 6 } } }, '6 GB'],
  'an old driver': [{ pc: { ...GOOD_PC, card: { ...GOOD_PC.card, driver: '572.60' } } }, '572.61'],
  'little memory': [{ first: { wsl: { ...GOOD_WSL, limits: { memoryBytes: 4 * GIB, swapBytes: 2 * GIB, isSet: false, hasNoCard: false } } } }, '16 GB of memory'],
  'little memory by the user\'s own file': [{ first: { wsl: { ...GOOD_WSL, limits: { memoryBytes: 8 * GIB, swapBytes: 0, isSet: true, hasNoCard: false } } } }, '.wslconfig'],
  'no card for Linux by that file': [{ first: { wsl: { ...GOOD_WSL, limits: { ...GOOD_WSL.limits, hasNoCard: true } } } }, 'gpuSupport'],
  'a drive that is none of Windows': [{ first: { wsl: { ...GOOD_WSL, isDriveFit: false } } }, 'NTFS'],
  'an app on the network': [{ app: '\\\\server\\share\\app' }, 'a letter'],
  'avatars on the network': [{ facesDir: '\\\\server\\share\\avatars' }, 'a letter'],
  'avatars in a folder that has the app in it': [{ facesDir: temp }, 'the app itself'],
  'a compressed folder': [{ first: { wsl: { ...GOOD_WSL, isFolderPacked: true } } }, 'compresses'],
  'a policy': [{ first: { wsl: { ...GOOD_WSL, isForbidden: true } } }, 'manages this PC'],
  'no virtualisation': [{ first: { wsl: { ...GOOD_WSL, isVirtual: false } } }, 'BIOS'],
  'no room': [{ faceFiles: list => ({ ...list, made: 9e15 }) }, 'free on the drive'],
}
await check('what this PC lacks is said before the first byte, each with a sentence, and nothing is begun', async () => {
  for (const [what, [change, word]] of Object.entries(LACKING)) {
    const bench = fresh(change)
    const { state, why } = await face(bench)
    assert(state === 'impossible' && why.includes(word) && /^[A-Z].*\.$/.test(why), `${what}: ${state} ${why}`)
    await refusal(() => bench.setup.install(['face']))
    same([callsOf(bench), server.asked, noteOf(bench)], [[], [], undefined], what)
  }
})
await check('a PC that is sold with 16 GB and has 15.7 is let through from outside, and from inside, where a little less is seen', async () => {
  for (const [config, memoryBytes] of [['', 15.7 * GIB], ['[wsl2]\nmemory=7GB', 32 * GIB], ['[wsl2]\nmemory=9GB\nswap=0', 32 * GIB]]) {
    const bench = fresh({ first: { wsl: { ...GOOD_WSL, limits: limitsFrom(config, memoryBytes) } } })
    same([(await face(bench)).state, (await install(bench)).state], ['missing', 'there'], config)
  }
})
await check('no card inside the Linux, or too little memory there: it ends before the large download', async () => {
  for (const [what, first, word] of [['card', { card: '' }, 'does not see the graphics card'], ['memory', { }, 'memory']]) {
    const bench = fresh({ first })
    if (what === 'memory') bench.world.at.set('inside before', () => ({ code: 0, out: 'user=avatar\nsees=0\nsees=1\nsees=2\nmemory=4000000\nswap=1000\ncard=NVIDIA\n', err: '' }))
    const { state, error } = await install(bench)
    assert(state === 'failed' && error.includes(word), `${what}: ${state} ${error}`)
    same([server.asked, callsOf(bench).at(-1)], [['ubuntu.tar.gz'], 'terminate'])
    bench.world.at.clear()
    bench.world.change((now) => { now.card = 'NVIDIA GeForce RTX 4070' })
    same([(await install(bench)).state, callsOf(bench).filter(name => name === 'import').length], ['there', 1])
  }
})
await check('the Linux does not see a folder, or has not taken its settings: a sentence', async () => {
  for (const hides of ['avatars', 'avatar-engine', 'downloads']) {
    const { error } = await install(fresh({ first: { hides } }))
    assert(error.startsWith('The Linux of the app cannot use the folder ') && error.endsWith(`\\${hides}.`), error)
  }
  const other = fresh()
  other.world.at.set('inside before', () => ({ code: 0, out: 'user=root\n', err: '' }))
  assert((await install(other)).error.includes('settings'))
})
await check('WSL fails: only its code is the same in every language, and it is told in a sentence', async () => {
  for (const [code, word] of [['HCS_E_HYPERV_NOT_INSTALLED', 'BIOS'], ['E_ACCESSDENIED', 'viruses'], ['0x80070070', 'full'], ['E_UNEXPECTED', 'E_UNEXPECTED']]) {
    const bench = fresh()
    bench.world.at.set('import before', () => failed(code))
    const { state, error } = await install(bench)
    assert(state === 'failed' && error.includes(word) && !error.includes('geklappt'), `${code}: ${error}`)
    bench.world.at.clear()
    same((await install(bench)).state, 'there')
  }
})
await check('a step in the Linux fails: its sentence, or the last line it said', async () => {
  for (const [ran, word] of [[{ code: 3, out: '', err: 'Traceback\nThe card is of another generation.\n' }, 'The card is of another generation.'], [{ code: 1, out: '', err: 'x\nMemoryError\n' }, 'MemoryError']]) {
    const bench = fresh()
    bench.world.at.set('engines before', () => ran)
    const { state, error } = await install(bench)
    assert(state === 'failed' && error.includes(word), error)
  }
})
await check('what WSL has cannot be read: it does not count at first, but nothing is begun without it', async () => {
  const bench = fresh({ first: { wsl: null } })
  bench.world.change((now) => { now.default = null })
  same((await face(bench)).state, 'missing')
  const { state, error } = await install(bench)
  assert(state === 'failed' && error.includes('could not be found out'), error)
  same(callsOf(bench), [])
})

console.log('== 4. without WSL ==')
const NONE = { ...GOOD_WSL, version: undefined, hasPlatform: false, isVirtual: false, linuxes: [] }
await check('an administrator is only asked for when the user has asked for that; then a restart, and then it goes on', async () => {
  let booted = 0
  const bench = fresh({ first: { wsl: NONE, default: null }, face: { bootedAt: () => booted } })
  const { state, why } = await face(bench)
  assert(state === 'needs-admin' && why.includes('administrator') && why.includes('restarted'), why)
  await refusal(() => bench.setup.install(['face']))
  same(callsOf(bench), [])
  await bench.setup.prepareWindows()
  await bench.setup.windowsPrepared()
  const after = await face(bench)
  assert(after.state === 'needs-restart' && after.why.includes('Restart'), JSON.stringify(after))
  await refusal(() => bench.setup.install(['face']))
  await refusal(() => bench.setup.prepareWindows())
  same([callsOf(bench), server.asked], [['prepare'], []])
  const next = fresh({ dir: bench.dir, face: { bootedAt: () => booted } })
  same((await face(next)).state, 'needs-restart')
  booted = Date.now() + 1
  bench.world.change((now) => { now.wsl.isVirtual = true })
  const last = fresh({ dir: bench.dir, face: { bootedAt: () => booted } })
  same([(await face(last)).state, (await install(last)).state], ['missing', 'there'])
  // There was no other one, so WSL has made it the default, and it is still none of the user's.
  isHarmless(last, [])
  const pc = await lookAtPc(() => Promise.resolve(null), () => last.linux.look(true))
  same([pc.linux, pc.wsl.linuxes.length], [[], 1])
  await last.setup.remove('face')
  isGone(last, [])
})
await check('the user says no to Windows, or it fails: that is said, and it can be asked for again', async () => {
  for (const [code, word] of [[77, 'not allowed'], [1, 'internet']]) {
    const bench = fresh({ first: { wsl: NONE, default: null } })
    bench.world.at.set('prepare before', () => ({ code, out: '', err: '' }))
    await bench.setup.prepareWindows()
    await bench.setup.windowsPrepared()
    const { state, why } = await face(bench)
    assert(state === 'needs-admin' && why.includes(word) && why.includes('administrator'), `${state} ${why}`)
    same(noteOf(bench).preparedAt, undefined)
    bench.world.at.clear()
    await bench.setup.prepareWindows()
    await bench.setup.windowsPrepared()
    same((await face(bench)).state, 'needs-restart')
  }
})
await check('Windows waits for a restart already; with WSL there, a policy or no card there is nothing to prepare', async () => {
  const bench = fresh({ first: { wsl: { ...NONE, isRestartDue: true }, default: null } })
  same((await face(bench)).state, 'needs-restart')
  for (const change of [{}, LACKING['a policy'][0], LACKING['no virtualisation'][0], LACKING['no card'][0]]) {
    const other = fresh(change)
    await refusal(() => other.setup.prepareWindows())
    same(callsOf(other), [])
  }
})
await check('as a command it needs a yes, says what comes next, and changes nothing without', async () => {
  const bench = fresh({ first: { wsl: NONE, default: null } })
  const [asked, install] = [await program(bench.dir, ['prepare-windows']), await program(bench.dir, ['install', 'face', '--yes'])]
  assert(asked.code === 1 && asked.said.includes('--yes') && install.code === 1 && install.said.includes('prepare-windows'), JSON.stringify([asked, install]))
  same(callsOf(bench), [])
  const { code, said } = await program(bench.dir, ['prepare-windows', '--yes'])
  assert(code === 0 && said.includes('Restart'), said)
})

console.log('== 5. what is somebody else\'s ==')
const OTHER = { id: '{22222222-0000-4000-8000-000000000001}', name: 'midnightavatars', folder: 'D:\\mine', version: 2 }
await check('a Linux with this name, or something in the folder, is never touched, whatever is pressed', async () => {
  for (const [what, prepare] of [
    ['a name', bench => bench.world.change((now) => { now.wsl.linuxes.push(OTHER) })],
    ['a folder', (bench) => { mkdirSync(join(bench.dir, 'linux'), { recursive: true }); writeFileSync(join(bench.dir, 'linux', 'ext4.vhdx'), 'theirs') }],
    ['a folder of another Linux', bench => bench.world.change((now) => { now.wsl.linuxes.push({ ...OTHER, name: 'Debian', folder: join(bench.dir, 'linux') }) })],
  ]) {
    const bench = fresh()
    prepare(bench)
    const before = bench.world.read().wsl.linuxes
    const { state, why } = await face(bench)
    assert(state === 'impossible' && why.includes('not from this app'), `${what}: ${state} ${why}`)
    await refusal(() => bench.setup.install(['face']))
    await bench.setup.remove('face')
    same([callsOf(bench), bench.world.read().wsl.linuxes, server.asked], [[], before, []], what)
    if (what === 'a folder') same(readFileSync(join(bench.dir, 'linux', 'ext4.vhdx'), 'utf8'), 'theirs')
  }
})
await check('nor is one that has taken the place of the app\'s own: another id, or another folder', async () => {
  for (const change of [{ id: OTHER.id }, { folder: 'D:\\elsewhere' }]) {
    const bench = fresh()
    await install(bench)
    bench.world.change((now) => { Object.assign(now.wsl.linuxes.at(-1), change); now.calls = [] })
    const next = fresh({ dir: bench.dir })
    same((await face(next)).state, 'impossible')
    assert((await refusal(() => next.setup.remove('face'))).includes('not from this app'))
    same([callsOf(next), noteOf(next) !== undefined, next.world.read().wsl.linuxes.length], [[], true, 3])
  }
})
await check('without the note it is not known any more, and stays', async () => {
  const bench = fresh()
  await install(bench)
  writeFileSync(join(bench.dir, 'face.json'), '{')
  const next = fresh({ dir: bench.dir })
  same((await face(next)).state, 'impossible')
  await next.setup.remove('face')
  same(next.world.read().wsl.linuxes.length, 3)
})
await check('two at once: the second one is told so, and does nothing', async () => {
  const bench = fresh()
  bench.world.at.set('engines before', goesOn)
  await bench.setup.install(['face'])
  await until(() => callsOf(bench).includes('engines'), 'the engines')
  const { length } = bench.world.read().calls
  const second = fresh({ dir: bench.dir })
  assert((await refusal(() => second.setup.install(['face']))).includes('Another setup'))
  assert((await refusal(() => second.setup.remove('face'))).includes('Another setup'))
  assert((await refusal(() => bench.setup.remove('face'))).includes('Stop that first'))
  await bench.setup.install(['face'])
  same(bench.world.read().calls.slice(length).filter(call => call !== 'look'), [])
  await bench.setup.stop()
})

console.log('== 6. removed ==')
await check('after every point where it can be broken off, all of it goes, and what the user has made stays', async () => {
  const wrong = []
  const one = async (point) => {
    const bench = fresh()
    mkdirSync(join(bench.dir, 'avatars', 'ada'), { recursive: true })
    writeFileSync(join(bench.dir, 'avatars', 'ada', 'picture.jpg'), 'x')
    await program(bench.dir, ['install', 'face', '--yes'], point)
    const { code, said } = await program(bench.dir, ['remove', 'face'])
    if (code !== 0) wrong.push([point, said])
    try {
      isGone(bench)
      same([existsSync(join(bench.dir, 'avatars', 'ada', 'picture.jpg')), (await face(bench)).state], [true, 'missing'])
    } catch (error) {
      wrong.push([point, error.message])
    }
  }
  const queue = ['', ...POINTS]
  await Promise.all([1, 2].map(async () => { for (let point = queue.shift(); point !== undefined; point = queue.shift()) await one(point) }))
  same(wrong, [])
})
await check('parts of downloads go as well, and what is still under way is not removed', async () => {
  const bench = fresh()
  server.how.set('decoder.pth', ({ upTo }) => { upTo(150_000) })
  await bench.setup.install(['face'])
  await until(() => downloads(bench).some(name => name.startsWith('decoder.pth')), 'a part')
  await refusal(() => bench.setup.remove('face'))
  await bench.setup.stop()
  await bench.setup.remove('face')
  isGone(bench)
})
await check('the folder in the start menu goes when nothing is in it', async () => {
  for (const file of [undefined, 'mine.lnk']) {
    const bench = fresh()
    await install(bench)
    mkdirSync(menuOf(bench), { recursive: true })
    if (file !== undefined) writeFileSync(join(menuOf(bench), file), 'x')
    await bench.setup.remove('face')
    same([existsSync(menuOf(bench)), noteOf(bench)], [file !== undefined, undefined])
  }
})
await check('WSL leaves the disk behind: it is deleted here', async () => {
  const bench = fresh({ first: { keepsDisk: true } })
  await install(bench)
  await bench.setup.remove('face')
  isGone(bench)
})
await check('WSL cannot remove it: that is said, the note stays, and the next time it goes', async () => {
  const bench = fresh()
  await install(bench)
  bench.world.at.set('unregister before', () => failed('E_ACCESSDENIED'))
  await refusal(() => bench.setup.remove('face'))
  same([noteOf(bench).linux.name, existsSync(join(bench.dir, 'linux', 'ext4.vhdx'))], [LINUX_NAME, true])
  bench.world.at.clear()
  await bench.setup.remove('face')
  isGone(bench)
  // Nothing is there any more, and that is no fault.
  await bench.setup.remove('face')
  same((await install(bench)).state, 'there')
})
await check('the user has removed the Linux themselves: it counts as missing, and is brought in again', async () => {
  const bench = fresh()
  await install(bench)
  await bench.world.run('C:\\Windows\\System32\\wsl.exe', ['--unregister', LINUX_NAME], { ms: 1 })
  const next = fresh({ dir: bench.dir })
  const { state, got } = await face(next)
  same([state, got, (await install(next)).state], ['missing', next.list.files.at(-1).bytes, 'there'])
  await isWhole(next)
})

console.log('== 7. done once more ==')
/** Install it on top of what another one has installed. @returns the steps that were made for that. */
const onTop = async (bench, change) => {
  bench.world.change((now) => { now.calls = [] })
  const next = fresh({ dir: bench.dir, ...change })
  const { state } = await face(next)
  same([state, (await install(next)).state], ['missing', 'there'])
  isHarmless(next)
  return callsOf(next).map((name, index) => name === 'engines' && next.world.read().calls.filter(call => call !== 'look')[index].endsWith(' --again') ? 'engines --again' : name)
}
await check('another card: only the engines and the test', async () => {
  const bench = fresh()
  await install(bench)
  same(await onTop(bench, { pc: { ...GOOD_PC, card: { ...GOOD_PC.card, name: 'NVIDIA GeForce RTX 5070' } } }), ['ready', 'terminate', 'inside', 'has', 'engines --again', 'trial', 'ready', 'terminate', 'terminate'])
  same(server.asked, [])
})
await check('a new version of a package: that one, the engines and the test', async () => {
  const bench = fresh()
  await install(bench)
  const newer = Buffer.from('another small package')
  contents['small-2.1-py3-none-any.whl'] = newer
  const faceFiles = list => ({ ...list, files: list.files.map(file => file.package === 'small'
    ? { ...file, name: 'small-2.1-py3-none-any.whl', url: `${server.base}/small-2.1-py3-none-any.whl`, version: '2.1', bytes: newer.length, sha256: createHash('sha256').update(newer).digest('hex') }
    : file) })
  same(await onTop(bench, { faceFiles }), ['ready', 'terminate', 'inside', 'has', 'package', 'engines --again', 'trial', 'ready', 'terminate', 'terminate'])
  same(server.asked, ['small-2.1-py3-none-any.whl'])
})
await check('a new Python: all packages as well, because they lay in its folder', async () => {
  const bench = fresh()
  await install(bench)
  const newer = Buffer.from('another small Python')
  contents['cpython+2.tar.gz'] = newer
  const faceFiles = list => ({ ...list, files: list.files.map(file => file.group === 'python'
    ? { ...file, name: 'cpython+2.tar.gz', url: `${server.base}/cpython%2B2.tar.gz`, bytes: newer.length, sha256: createHash('sha256').update(newer).digest('hex') }
    : file) })
  same(await onTop(bench, { faceFiles }), ['ready', 'terminate', 'inside', 'has', 'python', 'package', 'package', 'engines --again', 'trial', 'ready', 'terminate', 'terminate'])
  same(server.asked.length, 3)
})
await check('the app or the avatars have moved: nothing is started until the Linux sees them there, and nothing is fetched for that', async () => {
  for (const [what, change] of [['the app', { app: join(temp, 'app elsewhere') }], ['the avatars', { facesDir: join(temp, 'avatars elsewhere') }]]) {
    const bench = fresh()
    await install(bench)
    server.asked.length = 0
    const next = fresh({ dir: bench.dir, ...change })
    assert(next.setup.gate.why().includes('another folder'), `${what}: ${next.setup.gate.why()}`)
    same(await onTop(bench, change), ['ready', 'terminate', 'inside', 'has', 'engines', 'trial', 'ready', 'terminate', 'terminate'], what)
    same([server.asked, fresh({ dir: bench.dir, ...change }).setup.gate.why()], [[], ''], what)
  }
})
await check('the app was unpacked into another folder: at its start the face is shown that one by itself, and nothing is fetched', async () => {
  const bench = fresh()
  await install(bench)
  server.asked.length = 0
  const before = callsOf(bench)
  const stayed = fresh({ dir: bench.dir })
  await stayed.setup.resume()
  same([stayed.setup.gate.why(), callsOf(stayed)], ['', before], 'in the same folder')
  const moved = fresh({ dir: bench.dir, app: join(temp, 'app unpacked anew') })
  assert(moved.setup.gate.why().includes('another folder'), moved.setup.gate.why())
  await moved.setup.resume()
  await over(moved)
  same([server.asked, moved.setup.gate.why(), (await face(moved)).state], [[], '', 'there'], 'in another one')
  const none = fresh({ app: join(temp, 'app without a face') })
  await none.setup.resume()
  same([callsOf(none), noteOf(none)], [[], undefined], 'without a face')
})
await check('the test fails: the engines are made once more, and then it is told', async () => {
  const bench = fresh()
  let times = 0
  bench.world.at.set('trial before', () => times++ === 0 ? { code: 1, out: '', err: 'the engine cannot be used\n' } : undefined)
  same([(await install(bench)).state, times], ['there', 2])
  assert(bench.world.read().calls.some(call => call.endsWith('engines --again')))
  const other = fresh()
  other.world.at.set('trial before', () => ({ code: 1, out: '', err: 'no picture came\n' }))
  const { state, error } = await install(other)
  assert(state === 'failed' && error.includes('no picture came'), error)
})
await check('something is missing in the Linux although the note has it: it is fetched and put in again', async () => {
  const bench = fresh()
  await install(bench)
  bench.world.change((now) => { delete now.inside.files[bench.list.files[5].sha256]; now.wsl.linuxes.at(-1).folder = now.wsl.linuxes.at(-1).folder.toUpperCase() })
  // The note alone would not show it, so the test has to have failed.
  const note = noteOf(bench)
  delete note.steps.trial
  writeFileSync(join(bench.dir, 'face.json'), JSON.stringify(note))
  const next = fresh({ dir: bench.dir })
  same((await install(next)).state, 'there')
  same(server.asked, ['decoder.pth'])
  await isWhole(next)
})

server.close()
await finish()
