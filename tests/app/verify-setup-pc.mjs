// What the setup says of a PC and of Claude Code, and the window it opens. The programs that are asked are stand-ins, apart from one look at this PC,
// which only reads. Claude Code itself is never started.
//   node tests/app/verify-setup-pc.mjs
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NoClaude } from '../../server/talk/find-claude.ts'
import { checkLinux } from '../../server/talk/place-wsl.ts'
import { ClaudeSetup } from '../../server/setup/claude.ts'
import { checksOf, lookAtPc, nameLinux, profileFor, whyNoFace, whyNoLargeModel } from '../../server/setup/pc.ts'
import { openWindow } from '../../server/setup/window.ts'
import { GOOD_PC } from './fixtures/bench.mjs'
import { allGone, assert, check, finish, isRunning, same, temp, thrownBy, until } from './fixtures/checks.mjs'
import { GOOD_WSL } from './fixtures/linux-world.mjs'

const GB = 1_000_000_000
const ROOM = { drive: 'C:', free: 100 * GB, forTalk: 0.4 * GB, forAll: 3 * GB }

console.log('== 1. this PC ==')
/** Look with a program for the card that answers so, and with a WSL. */
const looked = (cards, wsl = GOOD_WSL) => {
  const asked = []
  return lookAtPc((file) => {
    asked.push(file)
    return Promise.resolve(cards)
  }, () => Promise.resolve(wsl)).then(pc => ({ ...pc, asked }))
}
await check('the card with the most memory is taken, with its size as it is sold', async () => {
  const { card } = await looked('NVIDIA GeForce GTX 1050, 2048, 560.94\r\nNVIDIA GeForce RTX 4060, 8188, 560.94\r\n')
  same(card, { name: 'NVIDIA GeForce RTX 4060', gigabytes: 8, driver: '560.94' })
})
await check('no program, a fault, silence and nonsense: no card or not known, and nothing is thrown', async () => {
  same([(await looked(null)).card, (await looked('')).card, (await looked(undefined)).card, (await looked('NVIDIA-SMI has failed')).card], [null, null, undefined, undefined])
})
/** Linuxes as Windows notes them, given by name and version. */
const linuxesOf = (...named) => named.map(([name, version]) => ({ id: `{${name}}`, name, version, folder: `C:\\${name}` }))
await check('of the Linuxes only those of the user count, and neither the app\'s own nor what other programs keep there', async () => {
  const linuxes = linuxesOf(['MidnightAvatars', 2], ['Ubuntu', 2], ['docker-desktop', 2], ['Debian', 1])
  const { linux, wsl, asked } = await looked(null, { ...GOOD_WSL, linuxes })
  same([linux, wsl.linuxes.length], [[{ name: 'Ubuntu', version: 2 }, { name: 'Debian', version: 1 }], 4])
  same((await lookAtPc(() => Promise.resolve(null), () => Promise.resolve(undefined))).linux, undefined)
  assert(asked.every(file => file.endsWith('\\nvidia-smi.exe')), asked.join())
})
await check('Claude Code in WSL is in the one Linux of WSL 2 that the user has; with none or several nothing is guessed, and what is set stays', async () => {
  const named = async (linuxes, config = { claudeOn: 'wsl', distro: '' }) => {
    let looks = 0
    await nameLinux(config, () => { looks += 1; return Promise.resolve(linuxes && { ...GOOD_WSL, linuxes: linuxesOf(...linuxes) }) })
    return [config.distro, looks]
  }
  same(await named([['MidnightAvatars', 2], ['Ubuntu-24.04', 2], ['docker-desktop', 2], ['Old', 1]]), ['Ubuntu-24.04', 1])
  for (const linuxes of [[], [['MidnightAvatars', 2]], [['MidnightAvatars', 2], ['docker-desktop', 2]], [['Old', 1]], [['Ubuntu', 2], ['Debian', 2]], undefined]) same(await named(linuxes), ['', 1], JSON.stringify(linuxes))
  same([await named([['Ubuntu', 2]], { claudeOn: 'wsl', distro: 'Debian' }), await named([['Ubuntu', 2]], { claudeOn: 'windows', distro: '' })], [['Debian', 0], ['', 0]])
})
await check('each check has whole sentences, and a good PC has nothing to complain about', () => {
  const checks = checksOf(GOOD_PC, ROOM)
  same(checks.map(({ id, state }) => [id, state]), [['windows', 'ok'], ['memory', 'ok'], ['drive', 'ok'], ['card', 'ok'], ['wsl', 'ok']])
  for (const { title, says } of checks) assert(title !== '' && /^\S.*\.$/.test(says), says)
})
const stateOf = (id, pc, room = {}) => {
  const { state, says } = checksOf({ ...GOOD_PC, ...pc }, { ...ROOM, ...room }).find(one => one.id === id)
  assert(says.endsWith('.'), says)
  return state
}
await check('only what the talk needs is a no; what a part needs is a warning, and what is not known is said so', () => {
  same([stateOf('windows', { build: 0 }), stateOf('windows', { build: 17_134 }), stateOf('windows', { build: 19_045 }), stateOf('windows', { isArm: true }), stateOf('windows', { build: Number.NaN })], ['no', 'no', 'ok', 'warn', 'unknown'])
  same([stateOf('memory', { memoryBytes: 4 * 2 ** 30 }), stateOf('memory', { memoryBytes: 7.8 * 2 ** 30 })], ['warn', 'ok'])
  same([stateOf('drive', {}, { free: GB / 10 }), stateOf('drive', {}, { free: GB }), stateOf('drive', {}, { free: undefined })], ['no', 'warn', 'unknown'])
  same([stateOf('card', { card: null }), stateOf('card', { card: undefined }), stateOf('card', { card: { ...GOOD_PC.card, driver: '500.1' } })], ['warn', 'unknown', 'warn'])
  // What the card is too small or too old for is said at once, and the avatars first.
  const cardSays = change => checksOf({ ...GOOD_PC, card: change && { ...GOOD_PC.card, ...change } }, { drive: 'C:', free: 50 * GB, forTalk: 0, forAll: 0 }).find(({ id }) => id === 'card').says
  assert(cardSays(null).endsWith('Talking works without one, the avatars do not.'), cardSays(null))
  for (const change of [{ gigabytes: 6 }, { name: 'NVIDIA GeForce GTX 1080 Ti' }, { driver: '560.1' }]) assert(cardSays(change).endsWith('That is not enough for the avatars. Talking works.'), cardSays(change))
  assert(cardSays({ gigabytes: 3 }).endsWith('That is not enough for the avatars and the large listening model. Talking works.'), cardSays({ gigabytes: 3 }))
  const [none, noVirtual] = [{ ...GOOD_WSL, version: undefined }, { ...GOOD_WSL, isVirtual: false }]
  same([stateOf('wsl', { linux: [], wsl: none }), stateOf('wsl', { linux: [{ name: 'Debian', version: 1 }], wsl: none }), stateOf('wsl', { wsl: noVirtual }), stateOf('wsl', { wsl: none }), stateOf('wsl', { linux: undefined })], ['warn', 'warn', 'warn', 'warn', 'unknown'])
  // With WSL there, no Linux of the user's is needed.
  same(stateOf('wsl', { linux: [] }), 'ok')
})
await check('the limits of the large model and of the face are where they belong', () => {
  const withCard = change => ({ ...GOOD_PC, card: { ...GOOD_PC.card, ...change } })
  same(['551.61', '551.62', '552.0', '600.1'].map(driver => whyNoLargeModel(withCard({ driver }))), [undefined, undefined, undefined, undefined])
  assert(['551.60', '551.6', '550.99', '99.99'].every(driver => whyNoLargeModel(withCard({ driver }))?.includes('551.61')))
  same([whyNoLargeModel(withCard({ gigabytes: 4 })), whyNoFace(withCard({ gigabytes: 8 }), 25 * GB, 25 * GB)], [undefined, undefined])
  assert(whyNoLargeModel(withCard({ gigabytes: 3 })) && whyNoFace(withCard({ gigabytes: 6 }), 25 * GB, 0) && whyNoFace(withCard({ name: 'NVIDIA GeForce GTX 1080' }), 25 * GB, 0))
  same(['572.61', '572.62', '573.0', '600.1'].map(driver => whyNoFace(withCard({ driver }), undefined, 0)), [undefined, undefined, undefined, undefined])
  assert(['572.60', '572.6', '571.99', '99.99'].every(driver => whyNoFace(withCard({ driver }), undefined, 0)?.includes('572.61')))
  same([19_044, Number.NaN].map(build => whyNoFace({ ...GOOD_PC, build }, undefined, 0)), [undefined, undefined])
  // What an administrator can mend is no reason why it never goes.
  same(whyNoFace({ ...GOOD_PC, card: undefined, wsl: { ...GOOD_WSL, version: undefined } }, undefined, 0), undefined)
  const all = whyNoFace({ ...GOOD_PC, build: 19_043, card: null, wsl: { ...GOOD_WSL, isDriveFit: false } }, 5 * GB, 25 * GB)
  assert(['RTX', '21H2', 'NTFS', '25.0 GB', '5.0 GB'].every(word => all.includes(word)), all)
})
await check('Full is proposed where card, processor and memory are all strong, and Balanced everywhere else, with what is lacking', () => {
  const of = (gigabytes, memoryGb, processors) => profileFor({ ...GOOD_PC, card: { ...GOOD_PC.card, gigabytes }, memoryBytes: memoryGb * 2 ** 30, processors })
  // A laptop with a smaller card, and a strong PC.
  same([of(8, 31.6, 16).best, of(16, 63.7, 32).best], ['balanced', 'full'])
  same([of(12, 16, 16), of(12, 31.4, 16), of(12, 32, 15), of(11, 32, 16)].map(({ best }) => best), ['balanced', 'full', 'balanced', 'balanced'])
  same(of(8, 15.7, 8).says, 'Balanced fits this PC better than Full: its graphics card has 8 GB instead of 12, its processor has 8 threads instead of 16, it has 16 GB of memory instead of 32.')
  same(of(8, 31.6, 20).says, 'Balanced fits this PC better than Full: its graphics card has 8 GB instead of 12.')
  same(profileFor({ ...GOOD_PC, card: undefined }), { best: 'balanced', says: 'Balanced fits this PC better than Full: its graphics card is not known.' })
})
await check('a look at this PC, which only reads, takes a few seconds at the most', async () => {
  const started = Date.now()
  const pc = await lookAtPc()
  assert(Date.now() - started < 10_000 && pc.build > 10_000 && pc.memoryBytes > GB && pc.processors > 0, JSON.stringify(pc))
})

console.log('== 2. Claude Code ==')
/** Its side of the setup with stand-ins; `now` can be changed. */
const claudeWith = (now = {}) => {
  const [asked, opened, runs] = [{ signedIn: 0 }, [], []]
  const state = { isThere: true, signedIn: 'yes', trial: { terminal: 'untried' }, ...now }
  const claude = new ClaudeSetup({
    trial: {
      state: () => state.trial,
      run: signal => new Promise((resolve) => { runs.push({ signal, resolve }) }),
    },
    signedIn: () => { asked.signedIn += 1; return Promise.resolve(state.signedIn) },
    find: () => {
      if (state.distro !== undefined) checkLinux(state.distro)
      if (!state.isThere) throw new NoClaude('Claude Code was not found on this PC.')
    },
    visible: () => ({ file: 'claude.exe', args: [], cwd: temp, env: {} }),
    open: (program) => { opened.push(program) },
  })
  return { claude, state, asked, opened, runs }
}
await check('without it that is said, and only its installer can be opened', async () => {
  const { claude, opened } = claudeWith({ isThere: false })
  same(await claude.state(), { program: 'missing', signedIn: 'unknown', terminal: 'untried', says: 'Claude Code was not found on this PC.' })
  for (const act of ['openWindow', 'try']) same((await thrownBy(() => claude[act]())).status, 409)
  same(opened, [])
  claude.install()
  same([opened.length, opened[0].args.at(-1), opened[0].waits], [1, 'irm https://claude.ai/install.ps1 | iex', 'always'])
  assert(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i.test(opened[0].file), opened[0].file)
})
await check('where it is to run in WSL and no Linux is named, that is said with the setting, and no window opens, nor an installer for Windows', async () => {
  const { claude, asked, opened, runs } = claudeWith({ distro: '' })
  const { program, says, terminal } = await claude.state()
  same([program, terminal], ['unset', 'untried'])
  assert(says.includes('"distro"') && says.includes('settings.json') && says.endsWith('.'), says)
  for (const act of ['openWindow', 'try', 'install']) {
    const { status, message } = await thrownBy(() => claude[act]())
    same([status, message], [409, says], act)
  }
  same([asked.signedIn, opened, runs], [0, [], []])
  same((await claudeWith({ distro: 'Ubuntu' }).claude.state()).program, 'there')
})
await check('with it a window can be opened, and the installer is refused', async () => {
  const { claude, opened } = claudeWith()
  claude.openWindow()
  same(opened, [{ file: 'claude.exe', args: [], cwd: temp, env: {}, waits: 'error' }])
  same((await thrownBy(() => claude.install())).status, 409)
  same(opened.length, 1)
})
await check('what stands in the way is said, the first thing first', async () => {
  const said = []
  for (const now of [{}, { signedIn: 'no' }, { trial: { terminal: 'needs-trust' } }, { trial: { terminal: 'failed', reason: 'It has not answered.' } }, { trial: { terminal: 'trying' } }, { trial: { terminal: 'works', version: '2.1.0' } }]) {
    said.push(await claudeWith(now).claude.state())
  }
  assert(said.every(({ says }) => says.endsWith('.')), JSON.stringify(said))
  same(said.map(({ terminal }) => terminal), ['untried', 'untried', 'needs-trust', 'failed', 'trying', 'works'])
  assert(said[1].says.includes('not signed in') && said[2].says.includes('trust') && said[3].says.includes('It has not answered.'), JSON.stringify(said))
  same([said[5].says, said[5].version], ['Nothing stands in the way.', '2.1.0'])
})
await check('whether it is signed in is not asked every second, but anew after something was done', async () => {
  const { claude, state, asked, runs } = claudeWith()
  for (let times = 0; times < 5; times += 1) await claude.state()
  same(asked.signedIn, 1)
  state.signedIn = 'no'
  claude.openWindow()
  same([(await claude.state()).signedIn, asked.signedIn], ['no', 2])
  claude.try()
  await claude.state()
  runs[0].resolve(state.trial)
  await new Promise((resolve) => { setTimeout(resolve, 10) })
  await claude.state()
  same([runs.length, asked.signedIn], [1, 4])
  claude.close()
  assert(runs[0].signal.aborted)
})

console.log('== 3. the window ==')
const program = join(import.meta.dirname, 'fixtures', 'window-program.mjs')
const folder = join(temp, 'a folder ü')
mkdirSync(folder)
const WORDS = ['two words', 'with "quotes"', '%PATH%', '& echo x', 'a\\', '']
/** Open a window with the stand-in in it. @returns what it has found there. */
const inWindow = async (name, code, waits) => {
  const [file, faults] = [join(temp, name), []]
  openWindow({ file: process.execPath, args: [program, file, String(code), ...WORDS], cwd: folder, env: { ...process.env, CHECK_WORD: 'here' }, waits }, (message) => { faults.push(message) })
  await until(() => existsSync(file), 'the program in the window')
  same(faults, [])
  return JSON.parse(readFileSync(file, 'utf8'))
}
await check('a program gets a window of its own, its arguments, folder and environment as they are, and the window closes with it', async () => {
  const { window, ...found } = await inWindow('fine', 0, 'error')
  same(found, { others: WORDS, terminals: [true, true, true], folder, word: 'here', columns: true })
  await allGone([window], 5000)
})
await check('when it ends with a fault, or when that is wanted, the window stays until a key', async () => {
  for (const [name, code, waits] of [['fault', 3, 'error'], ['always', 0, 'always']]) {
    const { window } = await inWindow(name, code, waits)
    await new Promise((resolve) => { setTimeout(resolve, 700) })
    const isOpen = isRunning(window)
    process.kill(window)
    assert(isOpen, `${name}: it has closed`)
    await allGone([window], 5000)
  }
})
await finish()
