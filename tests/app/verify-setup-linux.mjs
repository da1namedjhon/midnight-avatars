// What the setup knows of WSL (`server/setup/linux.ts`), piece by piece: how it runs a program and reads what that says, what it makes of the limits
// that a user has set, what it would say to a fresh Linux, and what stands between a PC and a Linux. The programs are small stand-ins that behave as
// `wsl.exe` does. Of the real Windows only the notes are read, with the same question that the app asks; no Linux is started.
//   node tests/app/verify-setup-linux.mjs
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hasOurName, isSameFolder, limitsFrom, LinuxError, lookAtWsl, OwnLinux, readyMark, runProgram, whyNoLinux, wslProblem } from '../../server/setup/linux.ts'
import { allGone, assert, check, finish, pidsIn, same, temp, thrownBy } from './fixtures/checks.mjs'
import { GOOD_WSL } from './fixtures/linux-world.mjs'

const GIB = 2 ** 30
const run = (script, options) => runProgram(process.execPath, ['-e', script], { ms: 20_000, ...options })

console.log('== 1. how a program is run ==')
await check('what wsl.exe says itself is UTF-16, what comes out of a Linux UTF-8, and both can be read', async () => {
  const words = 'Für „Ubuntu“ ging das nicht.\r\nWsl/Service/E_FAIL\r\n'
  same((await run(`process.stdout.write(Buffer.from(${JSON.stringify(words)}, 'utf16le'))`)).out, words)
  same((await run(`process.stdout.write(Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(${JSON.stringify(words)}, 'utf16le')]))`)).out, words)
  same((await run(`process.stdout.write(${JSON.stringify(words)})`)).out, words)
})
await check('it ends with the code of the program; -1 is a large number', async () => {
  same([(await run('process.exit(3)')).code, (await run('process.exit(-1)')).code, (await runProgram(join(temp, 'nothing.exe'), [], { ms: 1000 })).code], [3, 4_294_967_295, undefined])
})
await check('one that waits for a key gets the end of its input instead, and one that waits for ever is ended', async () => {
  const waits = 'process.stdin.resume(); process.stdin.on("end", () => process.exit(1))'
  same((await run(waits, { input: '' })).code, 1)
  const started = Date.now()
  same((await run('setInterval(() => {}, 1000)', { input: '', ms: 300 })).code, undefined)
  assert(Date.now() - started < 10_000, 'it took too long')
})
await check('broken off, it ends by itself when its input does, and is ended when it does not', async () => {
  for (const [name, script] of [['well', 'process.stdin.resume(); process.stdin.on("end", () => { fs.writeFileSync(process.argv[1], "ended"); process.exit(0) })'], ['badly', 'setInterval(() => {}, 1000)']]) {
    const [pids, note, broken] = [join(temp, `${name}.pids`), join(temp, `${name}.txt`), new AbortController()]
    const over = runProgram(process.execPath, ['-e', `fs.appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n"); ${script}`, note], { ms: 60_000, signal: broken.signal })
    const [pid] = await pidsIn(pids, 1)
    broken.abort()
    same([(await over).code, existsSync(note)], [undefined, name === 'well'])
    await allGone([pid], 3000)
  }
  same((await run('setInterval(() => {}, 1000)', { signal: AbortSignal.abort() })).code, undefined)
})
await check('its lines are heard one by one, also when they come in pieces', async () => {
  const lines = []
  const script = 'const b = Buffer.from("eins\\r\\nzwölf\\ndrei"); process.stdout.write(b.subarray(0, 9)); setTimeout(() => process.stdout.write(b.subarray(9)), 100)'
  await run(script, { onLine: (line) => { lines.push(line) } })
  same(lines, ['eins', 'zwölf'])
})

console.log('== 2. what there is ==')
await check('this PC is looked at, which only reads and starts no Linux', async () => {
  const asked = []
  const wsl = await lookAtWsl(join(homedir(), 'nothing', 'linux'), (file, args, options) => {
    asked.push([file, args, options])
    return runProgram(file, args, options)
  })
  assert(wsl !== undefined && Array.isArray(wsl.linuxes) && ['isForbidden', 'hasPlatform', 'isVirtual', 'isRestartDue', 'isDriveFit', 'isFolderPacked'].every(name => typeof wsl[name] === 'boolean'), JSON.stringify(wsl))
  assert(wsl.linuxes.every(({ id, name, folder, version }) => /^\{[\da-f-]{36}\}$/i.test(id) && name && folder && [1, 2].includes(version)), JSON.stringify(wsl.linuxes))
  const [[file, args]] = asked
  assert(asked.length === 1 && file.endsWith('\\powershell.exe') && !/\b(?:Set|New(?!-Object)|Remove|Start|Stop|Add|Clear|Invoke|Out)-|wsl\.exe|"/.test(args.at(-1)), args.at(-1))
})
await check('no answer, a fault or nonsense: it is not known, and nothing is thrown', async () => {
  for (const ran of [{ code: undefined, out: '', err: '' }, { code: 1, out: '{}', err: '' }, { code: 0, out: 'x', err: '' }]) same(await lookAtWsl(temp, () => Promise.resolve(ran)), undefined)
})
await check('the limits: what WSL takes by itself, and what a user has set, in every way that file allows', () => {
  same(limitsFrom('', 32 * GIB), { memoryBytes: 16 * GIB, swapBytes: 4 * GIB, isSet: false, hasNoCard: false })
  // To swap it takes a quarter of its own memory and not of that of the PC, rounded up: seen on a PC with 64 GB, and with a memory that is set.
  same([limitsFrom('', 63.2 * GIB).swapBytes, limitsFrom('', 15.7 * GIB).swapBytes, limitsFrom('[wsl2]\nmemory=20GB', 32 * GIB).swapBytes], [8 * GIB, 2 * GIB, 5 * GIB])
  const of = config => limitsFrom(config, 32 * GIB)
  same(of('[wsl2]\r\nmemory=6GB\r\nswap = 0 # none\r\n'), { memoryBytes: 6 * GIB, swapBytes: 0, isSet: true, hasNoCard: false })
  same([of('[WSL2]\nMemory="8192MB"').memoryBytes, of('[wsl2]\nmemory=1TB').memoryBytes, of('[wsl2]\n#memory=1GB').memoryBytes, of('[wsl2]\nmemory=much').memoryBytes], [8 * GIB, 1024 * GIB, 16 * GIB, 16 * GIB])
  same([of('[experimental]\nmemory=1GB\n[wsl2]\ngpuSupport=false'), of('[wsl2]\ngpuSupport=true').hasNoCard], [{ memoryBytes: 16 * GIB, swapBytes: 4 * GIB, isSet: false, hasNoCard: true }, false])
})
await check('what stands in the way comes one after the other, and only an administrator and a restart can be waited for', () => {
  const states = [
    [{}, false], [{ version: undefined }, false], [{ hasPlatform: false, isVirtual: false }, false], [{ version: undefined }, true], [{ isVirtual: false }, true],
    [{ isVirtual: false }, false], [{ version: undefined, isRestartDue: true }, false], [{ isRestartDue: true }, false], [{ version: undefined, isForbidden: true }, true],
  ].map(([change, isPrepared]) => wslProblem({ ...GOOD_WSL, ...change }, isPrepared))
  same(states.map(one => one?.state), [undefined, 'needs-admin', 'needs-admin', 'needs-restart', 'needs-restart', 'impossible', 'needs-restart', undefined, 'impossible'])
  assert(states.every(one => one === undefined || /^[A-Z].*\.$/.test(one.why)))
})
await check('a PC with 16 GB is enough, and too little names the file only when it is the one to blame', () => {
  const of = (memoryBytes, swapBytes, isSet) => whyNoLinux({ ...GOOD_WSL, limits: { memoryBytes, swapBytes, isSet, hasNoCard: false } })
  same([of(7.8 * GIB, 2 * GIB, false), of(24 * GIB, 0, true)], [[], []])
  assert(of(4 * GIB, 2 * GIB, false)[0].includes('16 GB') && !of(4 * GIB, 2 * GIB, false)[0].includes('.wslconfig') && of(8 * GIB, 0, true)[0].includes('.wslconfig'))
})
await check('names and folders are compared as Windows does', () => {
  same([hasOurName({ name: 'MIDNIGHTAVATARS' }), hasOurName({ name: 'MidnightAvatars2' })], [true, false])
  same([isSameFolder('\\\\?\\C:\\Users\\Me\\linux', 'c:/users/me/linux/'), isSameFolder('C:\\a', 'C:\\ab')], [true, false])
})

console.log('== 3. what is said to it ==')
/** One that keeps what it is called with. */
const noted = (answer = () => ({ code: 0, out: '', err: '' })) => {
  const calls = []
  return { calls, linux: new OwnLinux('D:\\Jörg & Co\\linux', (file, args, options) => { calls.push({ file, args, ...options }); return Promise.resolve(answer(args)) }, () => Promise.resolve(GOOD_WSL)) }
}
await check('every call names the app\'s own Linux, has a time limit, and none touches the others', async () => {
  const { calls, linux } = noted(() => ({ code: 0, out: 'user=avatar\nsees=0\nsees=1\nmemory=7864320\nswap=2097152\ncard=NVIDIA GeForce RTX 4070\n', err: '' }))
  await linux.bringIn('D:\\x.tar.gz')
  const shown = [{ folder: 'C:\\app\\avatar-engine', isWritable: false }, { folder: 'D:\\faces', isWritable: true }]
  await linux.makeReady(shown)
  same(await linux.lookInside(shown), { card: 'NVIDIA GeForce RTX 4070', memoryBytes: 8 * GIB, swapBytes: 2 * GIB })
  await linux.step('C:\\app', ['has'], { what: 'x', ms: 5 })
  await linux.takeOut()
  same(calls.map(({ args }) => args.join(' ')), [
    '--import MidnightAvatars D:\\Jörg & Co\\linux D:\\x.tar.gz --version 2',
    '-d MidnightAvatars -u root --cd / -e bash -s', '--terminate MidnightAvatars',
    '-d MidnightAvatars --cd / -e bash -s',
    '-d MidnightAvatars --cd / -e bash /mnt/c/app/avatar-engine/install.sh ~/midnight-avatars/avatar-engine has',
    '--terminate MidnightAvatars', '--unregister MidnightAvatars',
  ])
  assert(calls.every(({ file, ms }) => /\\System32\\wsl\.exe$/.test(file) && ms > 0))
})
await check('a fresh one gets an ordinary user, nothing of Windows, and only the folders that are named, whatever they are called', async () => {
  const { calls, linux } = noted()
  const shown = [{ folder: 'D:\\Jörg & [Co] #1\\it\'s\\app', isWritable: false }, { folder: 'D:\\Jörg & [Co] #1', isWritable: true }]
  await linux.makeReady(shown)
  const { input } = calls[0]
  assert(input.includes('\'[user]\' default=avatar \'[interop]\' enabled=false appendWindowsPath=false \'[boot]\' systemd=false \'[automount]\' enabled=false mountFsTab=true > /etc/wsl.conf'), input)
  assert(input.includes('useradd --create-home --shell /bin/bash avatar'), input)
  const table = input.split('\n').find(line => line.endsWith('> /etc/fstab'))
  // The outer folder first, or it would cover the inner one.
  const [data, app] = [table.indexOf('drvfs rw,'), table.indexOf('drvfs ro,')]
  assert(data > 0 && app > data && table.includes('D:\\134Jörg\\040&\\040[Co]\\040\\0431 /mnt/d/Jörg\\040&\\040[Co]\\040\\0431 drvfs rw,'), table)
  same(table.match(/drvfs/g).length, 2)
  // And it is known from what they are whether another one has to be made ready anew.
  same([readyMark(shown), readyMark(shown.toReversed()), readyMark(shown.map(one => ({ ...one, isWritable: true })))].map(mark => mark === readyMark(shown)), [true, true, false])
})
await check('its faults are sentences; what was said about them goes into the cause', async () => {
  const faultOf = ran => thrownBy(() => noted(() => ran).linux.bringIn('x'))
  const unknown = await faultOf({ code: 4_294_967_295, out: 'Unbekannt.\r\nFehlercode: Wsl/Service/CreateInstance/E_UNEXPECTED\r\n', err: '' })
  assert(unknown instanceof LinuxError && unknown.message.includes('E_UNEXPECTED') && !unknown.message.includes('Unbekannt') && unknown.cause.includes('Unbekannt'), unknown.message)
  const late = await faultOf({ code: undefined, out: '', err: '' })
  assert(late.message.includes('took too long'), late.message)
})
await check('Windows is asked for an administrator with exactly one order, which brings in no Linux', async () => {
  const { calls, linux } = noted()
  same(await linux.prepareWindows(), true)
  const [{ file, args, env }] = calls
  assert(calls.length === 1 && file.endsWith('\\powershell.exe') && args.at(-1).includes('-ArgumentList \'--install\', \'--no-distribution\' -Verb RunAs') && env.LOOK_WSL.endsWith('\\System32\\wsl.exe'), args.at(-1))
  same(await noted(() => ({ code: 77, out: '', err: '' })).linux.prepareWindows(), false)
  assert((await thrownBy(() => noted(() => ({ code: 1, out: '', err: '' })).linux.prepareWindows())).message.includes('internet'))
})
await check('the file with the limits of WSL is only read, and no order for all Linuxes is anywhere in the setup', () => {
  const text = readFileSync(join(import.meta.dirname, '..', '..', 'server', 'setup', 'linux.ts'), 'utf8')
  assert(!/writeFile|appendFile|'--(?:shutdown|set-default|set-default-user|manage|mount|update)/.test(text) && text.split('\'.wslconfig\'').length === 2)
})
await finish()
