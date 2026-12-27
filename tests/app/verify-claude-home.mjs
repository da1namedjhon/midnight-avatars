// Where the app finds the user's Claude Code when their settings do not say it: on Windows or in WSL, what it remembers of that, and that everything goes
// to the other one when it changes, a key of the user's own as well. WSL, the programs in it and Claude Code are stand-ins; the real ones are never started.
//   node tests/app/verify-claude-home.mjs
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { assert, check, finish, same, temp, thrownBy, until } from './fixtures/checks.mjs'
import { homeFor, useHome } from './fixtures/home.mjs'
import { send } from './fixtures/requests.mjs'

const root = join(import.meta.dirname, '..', '..')
// Otherwise the Claude Code of this PC would be found through it.
process.env.PATH = join(process.env.SystemRoot, 'System32')
const home = join(temp, 'home')
/** The settings of a user who has named nothing, except that no real wsl.exe can be started. */
const settle = (dir, talk = {}, more = {}) => {
  const nowhere = join(dir, 'nowhere', 'wsl.exe')
  writeFileSync(join(homeFor(dir), '.midnight-avatars', 'settings.json'), JSON.stringify({ ...more, parts: { 'voice-face': { wslExe: nowhere }, 'voice-agent': { wslExe: nowhere, ...talk } } }))
}
registerHooks({
  resolve: (name, context, next) => {
    const instead = name.endsWith('/talk/voice-agent.ts') && context.parentURL?.endsWith('/server/app/app.ts') ? 'seen-talk'
      : name === './linux.ts' && context.parentURL?.endsWith('/server/setup/wiring.ts') ? 'seen-linux' : undefined
    return instead === undefined ? next(name, context) : next(`./fixtures/${instead}.mjs`, { ...context, parentURL: import.meta.url })
  },
})
await useHome(home)
settle(home)
const { GOOD_WSL, THEIRS } = await import('./fixtures/linux-world.mjs')
const { findClaudeInWsl, isLinuxProgram, SEARCH_SCRIPT } = await import('../../server/talk/find-claude-wsl.ts')
const { WITHOUT_KEYS, WslPlace } = await import('../../server/talk/place-wsl.ts')
const { ClaudeHome } = await import('../../server/setup/claude-home.ts')
const { ClaudeSetup } = await import('../../server/setup/claude.ts')
const { NoClaude } = await import('../../server/talk/find-claude.ts')
const { hasEditorExtension } = await import('../../server/setup/wiring.ts')
const { runCommand } = await import('../../server/setup/commands.ts')

const BIN = '/home/me/.local/bin/claude'
const linux = (name, number, version = 2) => ({ id: `{22222222-0000-4000-8000-00000000000${number}}`, name, folder: `C:\\${name}`, version })
const [UBUNTU, DOCKER] = THEIRS
const DEBIAN = linux('Debian', 1)
const OWN = linux('MidnightAvatars', 2)
const wslWith = (...linuxes) => ({ ...GOOD_WSL, linuxes })

console.log('== 1. the search in one Linux ==')
/** Look with a `wsl.exe` that prints this; without it, it hangs until it is ended. */
const searchIn = async (printed, { distro = 'Ubuntu', known, signal = new AbortController().signal, ms = 5000 } = {}) => {
  const [specs, ended] = [[], []]
  const found = await findClaudeInWsl({
    wslExe: 'wsl.exe', distro, hostCwd: temp, graceMs: 100, known, timeoutMs: ms,
    subprocess: {
      spawn: (spec) => {
        specs.push(spec)
        if (printed instanceof Error) throw printed
        const { promise, resolve } = Promise.withResolvers()
        const end = () => { ended.push(1); resolve({ exitCode: null, signal: 'SIGKILL' }) }
        if (printed !== undefined) resolve({ exitCode: 0, signal: null })
        spec.signal?.addEventListener('abort', end, { once: true })
        return { pid: 1, collected: { stdout: { readFrom: () => ({ text: printed ?? 'the profile has said this much' }) } }, done: promise, terminate: end }
      },
    },
  }, signal)
  return { found, specs, ended }
}
await check('it is asked for with a script and what is known, and never with an empty argument', async () => {
  const { found, specs: [first] } = await searchIn(`\nclaude-code there ${BIN}\n`)
  same([found, first.argv], [{ is: 'there', bin: BIN }, ['wsl.exe', '-d', 'Ubuntu', '-e', 'bash', '-c', SEARCH_SCRIPT, 'bash']])
  same((await searchIn('', { known: BIN })).specs[0].argv.slice(-2), ['bash', BIN])
})
await check('a profile that prints noise changes nothing, also when it looks like the answer; the last line counts', async () => {
  for (const noise of ['Welcome!\nclaude: aliased to "npx claude"\nno line break at the end', '\nclaude-code there /tmp/other\n\u001b[32mhello\u001b[0m', 'x'.repeat(5000)]) {
    same((await searchIn(`${noise}\nclaude-code there ${BIN}\n`)).found, { is: 'there', bin: BIN }, noise.slice(0, 40))
    same((await searchIn(`${noise}\nclaude-code missing\n`)).found, { is: 'missing', isInEditor: false }, noise.slice(0, 40))
  }
})
await check('one of nvm is taken by its whole path, also with spaces in it', async () => {
  for (const bin of ['/home/me/.nvm/versions/node/v24.1.0/bin/claude', '/home/me/my tools/claude']) same((await searchIn(`\nclaude-code there ${bin}\n`)).found, { is: 'there', bin })
})
await check('the one on Windows, seen from Linux, and whatever is no whole path are not believed', async () => {
  for (const bin of ['/mnt/c/Users/me/AppData/Roaming/npm/claude', 'claude', '~/.local/bin/claude', 'alias claude=x', '/a"b/claude', '/a\tb/claude']) {
    same([isLinuxProgram(bin), (await searchIn(`\nclaude-code there ${bin}\n`)).found], [false, { is: 'unknown' }], bin)
  }
})
await check('the script itself takes neither of those, nor an alias, nor the one inside VS Code, and ends a profile that hangs', () => {
  for (const part of ['/mnt/*|', '*/anthropic.claude-code-*) return 1', 'type -aP claude', 'timeout -s KILL', '-x "$1"', 'readlink -f']) assert(SEARCH_SCRIPT.includes(part), part)
  assert(SEARCH_SCRIPT.indexOf('.local/bin/claude') < SEARCH_SCRIPT.indexOf('bash -lic'), 'the usual place comes first')
})
await check('only the one inside VS Code: missing, and that is told', async () => { same((await searchIn('\nclaude-code editor\n')).found, { is: 'missing', isInEditor: true }) })
await check('no answer, a fault and one that hangs: not known; what hangs is ended, at its time and at the end of the app', async () => {
  for (const printed of ['', 'Wsl/Service/CreateInstance/E_FAIL', new Error('it cannot be started')]) same((await searchIn(printed)).found, { is: 'unknown' }, String(printed))
  const slow = await searchIn(undefined, { ms: 50 })
  same([slow.found, slow.ended.length], [{ is: 'unknown' }, 1])
  const app = new AbortController()
  setTimeout(() => { app.abort() }, 30)
  const broken = await searchIn(undefined, { signal: app.signal })
  same([broken.found, broken.ended.length], [{ is: 'unknown' }, 1])
})
await check('what is found is started with its own folder in the search path, which a plain shell needs for one of nvm, and in quotes', async () => {
  const scripts = async (claudeBin) => {
    const specs = []
    const place = new WslPlace({
      wslExe: 'wsl.exe', distro: 'Ubuntu', claudeBin, hostCwd: temp, graceMs: 100,
      subprocess: { spawn: (spec) => { specs.push(spec); return { collected: {}, done: Promise.resolve({ exitCode: 0, signal: null }), terminate: () => {} } } },
    })
    await place.version(new AbortController().signal)
    const piped = role => place.piped({ role, cwd: '/home/me', args: ['-p'], env: {} }).argv.slice(-2)
    return [specs[0].argv.slice(-2), piped('front'), piped('worker')].map(([flag, script]) => {
      assert(script.includes(WITHOUT_KEYS), 'it would get a key of the user\'s own that nobody has chosen')
      return `${flag} ${script.replace(/^printf .*?; /, '').replace(WITHOUT_KEYS, '')}`
    })
  }
  const nvm = '\'/home/me/node v24/bin'
  same(await scripts('/home/me/node v24/bin/claude'), [`-c PATH=${nvm}':"$PATH" exec ${nvm}/claude' --version`, `-c PATH=${nvm}':"$PATH" exec ${nvm}/claude' -p`, `-lic exec ${nvm}/claude' -p`])
  same((await scripts(''))[0], '-c exec "$HOME"/\'.local/bin/claude\' --version')
})
await check('the Linux of the app is never started for it', async () => {
  const { found, specs } = await searchIn(`\nclaude-code there ${BIN}\n`, { distro: 'midnightavatars' })
  same([found, specs], [{ is: 'missing', isInEditor: false }, []])
})

console.log('== 2. which one is used, and what is remembered ==')
const NOT_FOUND = 'Claude Code was not found on this PC.'
let nth = 0
/** A PC. What is `there` on Windows and in the Linuxes can be changed while it runs, and `note` is the file with what is remembered. */
const pcWith = ({ settings = {}, isNamed = false, note, path = join(temp, `pc ${nth += 1}`, 'setup.json'), ...first } = {}) => {
  const now = { windows: false, editor: false, wsl: wslWith(UBUNTU), there: { Ubuntu: { is: 'there', bin: BIN } }, busy: undefined, trial: { terminal: 'untried' }, ...first }
  if (note !== undefined) {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, typeof note === 'string' ? note : JSON.stringify(note))
  }
  const config = { claudeOn: 'windows', distro: '', claudeBin: '', ...settings }
  const [searched, changes, asked, named] = [[], [], [], []]
  let looks = 0
  const claudeHome = new ClaudeHome({
    config, isNamed, path,
    isOnWindows: () => now.windows,
    isInEditor: () => now.editor,
    look: () => { looks += 1; return Promise.resolve(now.wsl) },
    find: async (distro, known, signal) => {
      searched.push(known === undefined ? distro : `${distro} ${known}`)
      return await (typeof now.there[distro] === 'function' ? now.there[distro](signal) : now.there[distro]) ?? { is: 'missing', isInEditor: false }
    },
    busy: () => now.busy,
    onChange: () => { changes.push({ ...config }) },
    info: () => {},
  })
  const claude = new ClaudeSetup({
    home: claudeHome,
    trial: { state: () => now.trial, run: () => Promise.resolve(now.trial) },
    signedIn: () => { asked.push(config.claudeOn); return Promise.resolve(now.signedIn ?? 'yes') },
    // Only the checks of keys have one.
    ...now.keys === undefined ? {} : { key: { isUsed: () => now.isKeyUsed === true, names: () => { named.push(config.claudeOn); return now.keys() } } },
    find: () => { if (config.claudeOn === 'windows' && !now.windows) throw new NoClaude(NOT_FOUND) },
    visible: () => ({ file: config.claudeOn, args: [], cwd: temp, env: {} }),
    open: () => {},
  })
  return {
    now, config, claude, searched, changes, asked, named, path,
    looks: () => looks,
    kept: () => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined,
    at: () => [config.claudeOn, config.distro, config.claudeBin],
    says: async () => {
      const { program, says, search, used, other } = await claude.state()
      return { program, says, search, used, other }
    },
    begin: async () => {
      claude.begin()
      await claude.state()
      // Nobody waits for the search but this.
      if ((await claude.state()).search === 'running') await claude.look()
    },
  }
}
const IN_UBUNTU = ['wsl', 'Ubuntu', BIN]
const ON_WINDOWS = ['windows', '', '']

await check('only on Windows: it is used at once, WSL is not touched before somebody sees the setup, and nothing is kept', async () => {
  const pc = pcWith({ windows: true, there: {} })
  await pc.begin()
  same([pc.at(), pc.looks(), pc.searched, await pc.claude.state()], [
    ON_WINDOWS, 0, [], { program: 'there', signedIn: 'yes', terminal: 'untried', says: 'Claude Code is there. Whether its terminal can be shown has not been tried yet.', search: 'due', used: 'on Windows' },
  ])
  await pc.claude.look()
  const { search, used, other } = await pc.says()
  same([pc.searched, search, used, other, pc.kept()], [['Ubuntu'], 'over', 'on Windows', undefined, undefined])
})
await check('only in WSL: it is found after the start, used and remembered, and nothing says "missing" before', async () => {
  const { promise, resolve } = Promise.withResolvers()
  const pc = pcWith({ there: { Ubuntu: () => promise } })
  same((await pc.says()).program, 'looking')
  pc.claude.begin()
  const { program, says, search } = await pc.says()
  same([program, search, pc.at()], ['looking', 'running', ON_WINDOWS])
  assert(says.includes('Looking for Claude Code in WSL') && pc.claude.inTheWay() === says, says)
  for (const act of ['openWindow', 'try', 'install']) same((await thrownBy(() => pc.claude[act]())).message, says, act)
  resolve({ is: 'there', bin: BIN })
  await pc.claude.look()
  same([await pc.says(), pc.claude.inTheWay()], [{ program: 'there', says: (await pc.says()).says, search: 'over', used: 'in WSL (Ubuntu)', other: undefined }, undefined])
  same([pc.at(), pc.changes.length, pc.kept()], [IN_UBUNTU, 1, { claudeInWsl: { distro: 'Ubuntu', bin: BIN } }])
})
await check('the usual Linux comes first, then the others until one has it; never that of the app, of Docker, or one of WSL 1', async () => {
  const linuxes = [OWN, DOCKER, DEBIAN, linux('Old', 3, 1), linux('Fedora', 4), UBUNTU, linux('Arch', 5)]
  const pc = pcWith({ wsl: { ...wslWith(...linuxes), usual: UBUNTU.id }, there: { Fedora: { is: 'there', bin: '/usr/bin/claude' } } })
  await pc.begin()
  same([pc.searched, pc.at()], [['Ubuntu', 'Debian', 'Fedora'], ['wsl', 'Fedora', '/usr/bin/claude']])
})
await check('neither: missing, with the installer for Windows to press; nothing is kept', async () => {
  const pc = pcWith({ there: {} })
  await pc.begin()
  same([await pc.says(), pc.at(), pc.kept()], [{ program: 'missing', says: NOT_FOUND, search: 'over', used: undefined, other: undefined }, ON_WINDOWS, undefined])
  pc.claude.install()
})
await check('WSL is not installed, is forbidden, or has only the Linux of the app or that of Docker: no Linux is started', async () => {
  const gone = { ...wslWith(UBUNTU), version: undefined }
  for (const wsl of [wslWith(), wslWith(OWN), wslWith(OWN, DOCKER), gone, { ...wslWith(UBUNTU), isForbidden: true }]) {
    const pc = pcWith({ wsl })
    await pc.begin()
    same([pc.searched, (await pc.says()).program, (await pc.says()).says], [[], 'missing', NOT_FOUND])
  }
})
await check('WSL gives no answer: missing, and that this could not be found out', async () => {
  for (const change of [{ wsl: undefined }, { there: { Ubuntu: { is: 'unknown' } } }, { there: { Ubuntu: () => Promise.reject(new Error('broken')) } }]) {
    const pc = pcWith(change)
    await pc.begin()
    const { program, says } = await pc.says()
    assert(program === 'missing' && says.startsWith(NOT_FOUND) && says.includes('WSL gave no answer'), says)
  }
})
await check('a search that hangs keeps nobody waiting, and ends with the app', async () => {
  let isEnded = false
  const pc = pcWith({ there: { Ubuntu: signal => new Promise((resolve) => { signal.addEventListener('abort', () => { isEnded = true; resolve({ is: 'unknown' }) }) }) } })
  pc.claude.begin()
  const started = Date.now()
  same((await pc.says()).program, 'looking')
  assert(Date.now() - started < 200)
  const over = pc.claude.look()
  pc.claude.close()
  await over
  same([isEnded, pc.kept(), pc.changes], [true, undefined, []])
})
await check('only VS Code has one, in WSL or on Windows: it is said that this is not enough, and what to press; with any Claude Code it is not', async () => {
  for (const change of [{ there: { Ubuntu: { is: 'missing', isInEditor: true } } }, { wsl: wslWith(), editor: true }, { wsl: { ...wslWith(), version: undefined }, editor: true }]) {
    const pc = pcWith(change)
    await pc.begin()
    const { program, says } = await pc.says()
    assert(program === 'missing' && says.includes('Claude Code in VS Code is not enough by itself') && says.includes('Press Install Claude Code'), says)
    pc.now.windows = true
    assert(!(await pc.says()).says.includes('VS Code'))
  }
  const [user, extensions] = [join(temp, 'user'), join(temp, 'user', '.vscode', 'extensions')]
  same(hasEditorExtension(user), false)
  mkdirSync(join(extensions, 'someone.claude-code-helper-1.0.0'), { recursive: true })
  same(hasEditorExtension(user), false)
  mkdirSync(join(extensions, 'anthropic.claude-code-2.1.0-win32-x64'))
  same(hasEditorExtension(user), true)
})
await check('the one in WSL that is remembered is used at once and stays, also when one comes to Windows', async () => {
  const pc = pcWith({ windows: true, note: { isDone: true, claudeInWsl: { distro: 'Debian', bin: BIN } }, wsl: wslWith(UBUNTU, DEBIAN), there: { Debian: { is: 'there', bin: BIN }, Ubuntu: { is: 'there', bin: BIN } } })
  same([pc.at(), pc.looks()], [['wsl', 'Debian', BIN], 0])
  await pc.begin()
  const { program, used, other } = await pc.says()
  same([pc.searched, pc.at(), pc.changes, program, used, other], [[`Debian ${BIN}`], ['wsl', 'Debian', BIN], [], 'there', 'in WSL (Debian)', { on: 'windows', where: 'on Windows' }])
  same(pc.kept(), { isDone: true, claudeInWsl: { distro: 'Debian', bin: BIN } })
})
await check('while its Linux is being started, nobody waits for its sign-in', async () => {
  const { promise, resolve } = Promise.withResolvers()
  const pc = pcWith({ note: { claudeInWsl: { distro: 'Ubuntu', bin: BIN } }, there: { Ubuntu: () => promise } })
  pc.claude.begin()
  same([(await pc.claude.state()).signedIn, pc.asked], ['unknown', []])
  resolve({ is: 'there', bin: BIN })
  await pc.claude.look()
  same([(await pc.claude.state()).signedIn, pc.asked], ['yes', ['wsl']])
})
await check('the remembered one is gone: it is looked for anew, first on Windows, then in the others; what else is in the file stays', async () => {
  const note = { isDone: true, claudeInWsl: { distro: 'Debian', bin: BIN } }
  for (const [change, at, kept] of [
    [{ windows: true, wsl: wslWith(UBUNTU, DEBIAN), there: { Ubuntu: { is: 'there', bin: BIN } } }, ON_WINDOWS, undefined],
    [{ wsl: wslWith(UBUNTU, DEBIAN), there: { Ubuntu: { is: 'there', bin: BIN } } }, IN_UBUNTU, { distro: 'Ubuntu', bin: BIN }],
    // The Linux itself, and all of WSL.
    [{ wsl: wslWith(UBUNTU), there: {} }, ON_WINDOWS, undefined], [{ wsl: { ...wslWith(), version: undefined } }, ON_WINDOWS, undefined],
    // It has moved.
    [{ windows: true, wsl: wslWith(DEBIAN), there: { Debian: { is: 'there', bin: '/usr/bin/claude' } } }, ['wsl', 'Debian', '/usr/bin/claude'], { distro: 'Debian', bin: '/usr/bin/claude' }],
  ]) {
    const pc = pcWith({ note, ...change })
    await pc.begin()
    same([pc.at(), pc.kept()], [at, { isDone: true, ...kept === undefined ? {} : { claudeInWsl: kept } }], JSON.stringify(change).slice(0, 80))
  }
})
await check('that a Linux gives no answer does not mean that it is gone', async () => {
  for (const change of [{ wsl: undefined }, { there: { Ubuntu: { is: 'unknown' } } }, { there: { Ubuntu: () => Promise.reject(new Error('broken')) } }]) {
    const pc = pcWith({ windows: true, note: { claudeInWsl: { distro: 'Ubuntu', bin: BIN } }, ...change })
    await pc.begin()
    same([pc.at(), pc.kept(), (await pc.says()).program], [IN_UBUNTU, { claudeInWsl: { distro: 'Ubuntu', bin: BIN } }, 'there'])
  }
})
await check('a file that is damaged, or says what cannot be, counts as nothing', async () => {
  for (const note of [
    '', '{', 'null', '[]', '"x"', { claudeInWsl: null }, { claudeInWsl: 'Ubuntu' }, { claudeInWsl: { distro: 'Ubuntu' } }, { claudeInWsl: { distro: '', bin: BIN } }, { claudeInWsl: { distro: 7, bin: BIN } },
    { claudeInWsl: { distro: 'MidnightAvatars', bin: BIN } }, { claudeInWsl: { distro: 'Ubuntu', bin: '/mnt/c/claude' } }, { claudeInWsl: { distro: 'Ubuntu', bin: 'claude; rm -rf ~' } }, { claudeInWsl: { distro: 'a\nb', bin: BIN } },
  ]) {
    const pc = pcWith({ note })
    same(pc.at(), ON_WINDOWS, JSON.stringify(note))
    await pc.begin()
    same([pc.at(), pc.kept().claudeInWsl], [IN_UBUNTU, { distro: 'Ubuntu', bin: BIN }], JSON.stringify(note))
  }
})
await check('what the user\'s settings name counts: nothing is looked for, remembered or changed, and the page is told as before', async () => {
  for (const [settings, windows] of [[{ claudeOn: 'windows' }, false], [{ claudeOn: 'wsl', distro: 'Mine' }, true], [{ claudeBin: 'C:\\claude.exe' }, false]]) {
    const note = { claudeInWsl: { distro: 'Ubuntu', bin: BIN } }
    const pc = pcWith({ settings, isNamed: true, windows, note, editor: true })
    const before = pc.at()
    await pc.begin()
    await pc.claude.look()
    same([pc.at(), pc.looks(), pc.searched, pc.kept(), pc.changes], [before, 0, [], note, []])
    const state = await pc.claude.state()
    same(Object.keys(state).filter(key => ['search', 'used', 'other'].includes(key)), [])
    if (state.program === 'missing') same(state.says, NOT_FOUND)
    assert((await thrownBy(() => pc.claude.use('wsl'))).message.includes('settings.json'))
  }
})
await check('both: the one on Windows is used, a press changes to the other and back, and each choice outlasts the start', async () => {
  const pc = pcWith({ windows: true })
  await pc.claude.look()
  same([pc.at(), await pc.says()], [ON_WINDOWS, { ...await pc.says(), program: 'there', search: 'over', used: 'on Windows', other: { on: 'wsl', where: 'in WSL (Ubuntu)' } }])
  await pc.claude.state()
  pc.claude.use('wsl')
  const { used, other } = await pc.says()
  same([pc.at(), used, other, pc.changes.length, pc.asked], [IN_UBUNTU, 'in WSL (Ubuntu)', { on: 'windows', where: 'on Windows' }, 1, ['windows', 'wsl']])
  same(pcWith({ windows: true, path: pc.path }).at(), IN_UBUNTU)
  pc.claude.use('windows')
  same([pc.at(), pc.changes.length, pcWith({ windows: true, path: pc.path }).at(), (await pc.says()).other.on], [ON_WINDOWS, 2, ON_WINDOWS, 'wsl'])
  await pc.claude.look()
  same(pc.at(), ON_WINDOWS, 'after another look')
})
await check('a change is refused with a sentence during a talk or a trial, while it is looked for, for one that is not there, and when it cannot be kept', async () => {
  const pc = pcWith({ windows: true })
  assert((await thrownBy(() => pc.claude.use('wsl'))).message.endsWith('Look again.'))
  const looking = pc.claude.look()
  assert((await thrownBy(() => pc.claude.use('wsl'))).message.includes('is being looked for'))
  await looking
  pc.now.busy = 'Voice is on.'
  const { status, message } = await thrownBy(() => pc.claude.use('wsl'))
  same([status, message, pc.at(), pc.kept()], [409, 'Voice is on.', ON_WINDOWS, undefined])
  pc.now.busy = undefined
  mkdirSync(`${pc.path}.new`, { recursive: true })
  assert((await thrownBy(() => pc.claude.use('wsl'))).message.includes('could not be kept'))
  same([pc.at(), pc.changes], [ON_WINDOWS, []])
})
await check('what a search finds during a talk counts once that is over, and not in the middle of it', async () => {
  const pc = pcWith({ windows: true, note: { claudeInWsl: { distro: 'Ubuntu', bin: BIN } }, there: {}, busy: 'Voice is on.' })
  await pc.begin()
  same([pc.at(), pc.changes, (await pc.says()).used], [IN_UBUNTU, [], 'in WSL (Ubuntu)'])
  pc.now.busy = undefined
  same([pc.claude.inTheWay(), pc.at(), pc.changes.length], [undefined, ON_WINDOWS, 1])
})
await check('not signed in, and a key of the user\'s own is there: that is the other way, told by its name; without one nothing is said of it', async () => {
  const names = ['ANTHROPIC_API_KEY']
  const told = async (more) => { const { says, key } = await pcWith({ windows: true, signedIn: 'no', ...more }).claude.state(); return { says, key } }
  const PLAN = 'Claude Code is not signed in. Open it and sign in there; this app never sees your login.'
  same(await told({ keys: async () => [] }), { says: PLAN, key: undefined })
  same(await told({ keys: async () => names }), { says: `${PLAN} Or let it use a key of your own, which is there already (ANTHROPIC_API_KEY): tick "Use my own key" on the setup page.`, key: { names, isUsed: false } })
  same(await told({ keys: async () => names, isKeyUsed: true }), { says: `${PLAN} It gets your own key (ANTHROPIC_API_KEY), and says this all the same.`, key: { names, isUsed: true } })
  same(await told({ keys: async () => [], isKeyUsed: true }), { says: `${PLAN} "Use my own key" is ticked, but no such key was found.`, key: { names: [], isUsed: true } })
  same((await told({ keys: async () => names, signedIn: 'yes' })).says.includes('key'), false, 'who is signed in is not sent to a key')
})
await check('the profile of a Linux is not loaded for each look: the names hold until somebody presses something, or one of the two is changed', async () => {
  const pc = pcWith({ windows: true, note: { claudeInWsl: { distro: 'Ubuntu', bin: BIN } }, keys: async () => ['ANTHROPIC_API_KEY'] })
  await pc.begin()
  pc.named.length = 0
  await pc.claude.look()
  for (let nth = 0; nth < 5; nth += 1) await pc.claude.state()
  same(pc.named, ['wsl'])
  pc.claude.openWindow()
  await Promise.all([pc.claude.state(), pc.claude.state()])
  same(pc.named, ['wsl', 'wsl'])
  pc.claude.use('windows')
  await pc.claude.state()
  same(pc.named, ['wsl', 'wsl', 'windows'])
})
await check('turning the key on or off asks anew whether it is signed in, and a look at the names that fails does not count as none for long', async () => {
  const pc = pcWith({ windows: true, keys: async () => { throw new Error('no answer') } })
  same((await pc.claude.state()).key, undefined)
  await pc.claude.state()
  same([pc.asked.length, pc.named.length], [1, 1])
  pc.now.isKeyUsed = true
  same([(await pc.claude.state()).key, pc.asked.length], [{ names: [], isUsed: true }, 2])
  const { now } = Date
  Date.now = () => now() + 16_000
  try {
    pc.now.keys = async () => ['ANTHROPIC_API_KEY']
    same((await pc.claude.state()).key, { names: ['ANTHROPIC_API_KEY'], isUsed: true })
  } finally {
    Date.now = now
  }
})
await check('the command line says the same as the page: which one is used, and that there is another', async () => {
  const pc = pcWith({ windows: true, note: { claudeInWsl: { distro: 'Ubuntu', bin: BIN } } })
  await pc.claude.look()
  const lines = []
  const state = { app: { version: '1', folder: 'C:\\app', dataFolder: 'C:\\data' }, checks: [], parts: [], claude: await pc.claude.state() }
  await runCommand({ name: 'check', isJson: false }, { say: (line) => { lines.push(line.trim()) }, warn: () => {}, setup: { state: () => Promise.resolve(state) }, problem: undefined })
  assert(lines.some(line => line === 'Where: in WSL (Ubuntu). There is one on Windows as well. The setup page has a button to use that one.'), lines.join('\n'))
})
/** What the real command line says of Claude Code in a home folder, and all that it prints. */
const commandLine = async (dir, env = {}) => {
  const child = spawn(process.execPath, [join(root, 'server', 'setup', 'cli.ts'), 'check', '--json'], { windowsHide: true, env: { ...process.env, USERPROFILE: dir, ...env } })
  let [out, told] = ['', '']
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stderr.on('data', (chunk) => { told += chunk })
  const code = await new Promise((resolve) => { child.on('close', resolve) })
  return { code, out: out + told, claude: JSON.parse(out).claude }
}
await check('and it waits for the search, so it never says that it is still looking', async () => {
  const other = join(temp, 'command line')
  settle(other)
  const { code, claude: { program, search, says } } = await commandLine(other)
  same([code, program, search], [1, 'missing', 'over'], says)
})
await check('it names a key of the user\'s own and whether Claude Code gets it, as their settings say, and shows nothing of the key', async () => {
  for (const [nth, useOwnKey] of [undefined, true].entries()) {
    const other = join(temp, `command line with a key ${nth}`)
    settle(other, {}, useOwnKey === undefined ? {} : { useOwnKey })
    mkdirSync(join(other, '.local', 'bin'), { recursive: true })
    // It cannot be started, so nothing is known of its sign-in.
    writeFileSync(join(other, '.local', 'bin', 'claude.exe'), 'MZ, a fake')
    const { out, claude: { program, signedIn, key } } = await commandLine(other, { ANTHROPIC_API_KEY: 'made-up-key', GITHUB_TOKEN: 'made-up-other' })
    same([program, signedIn, key], ['there', 'unknown', { names: ['ANTHROPIC_API_KEY'], isUsed: useOwnKey === true }])
    assert(!out.includes('made-up'), 'a value is shown')
  }
})

console.log('== 3. the app: everything goes to the one that is used ==')
const { childEnv, Programs } = await import('../../server/app/programs.ts')
const { given } = await import('./fixtures/seen-talk.mjs')
const { seen } = await import('./fixtures/seen-linux.mjs')
const WINDOWS = join(home, '.local', 'bin', 'claude.exe')
/** The line before what a program in the login shell is asked for. */
const SAYS = 'midnight-avatars-says'
/** Every program that was started for Claude Code, and what it was started with. */
const started = []
/** Every other one, by its name and its whole environment. */
const others = []
const childProcess = createRequire(import.meta.url)('node:child_process')
for (const how of ['spawn', 'spawnSync', 'execFile']) {
  const really = childProcess[how]
  childProcess[how] = (...given) => {
    others.push({ file: given[0], env: given.find(one => one?.env !== undefined)?.env ?? process.env })
    return really(...given)
  }
}
syncBuiltinESMExports()
/** What `wsl.exe` and `claude.exe` do here: say what they are asked and end. Only what talks over pipes runs until it is ended. */
const answerTo = (argv) => {
  const line = argv.join(' ')
  if (argv.includes(SEARCH_SCRIPT)) return `\nclaude-code there ${BIN}\n`
  // What runs in the user's login shell says where their profile has ended.
  const before = line.includes(SAYS) ? `Welcome\n{"loggedIn":false}\n${SAYS}\n` : ''
  if (line.includes('compgen -e')) return `${before}ANTHROPIC_API_KEY\nend\n`
  if (/auth'? '?status/.test(line)) return `${before}{"loggedIn":true}`
  if (line.endsWith('--version')) return `${before}2.1.0 (Claude Code)`
  // So does the line beside a terminal. Without it a trial fails at once, and no terminal is opened.
  return line.includes('stream-json') ? undefined : ''
}
const { spawn: reallySpawn } = Programs.prototype
Programs.prototype.spawn = function (spec) {
  if (!/(?:nowhere.wsl|\.local.bin.claude|spool-channel\.ts)/.test(spec.argv.slice(0, 3).join(' '))) return reallySpawn.call(this, spec)
  started.push(spec)
  const [{ promise, resolve }, stdin, stdout, stderr] = [Promise.withResolvers(), new PassThrough(), new PassThrough(), new PassThrough()]
  const printed = answerTo(spec.argv)
  const end = () => { stdout.end(); stderr.end(); resolve({ exitCode: 0, signal: null }) }
  if (printed !== undefined) setImmediate(end)
  stdin.resume().on('finish', end)
  return { pid: -1, stdin, stdout, stderr, collected: { stdout: { readFrom: () => ({ text: printed ?? '' }) }, stderr: { readFrom: () => ({ text: '' }) } }, done: promise, terminate: end }
}
/** Which of the two a program belongs to. */
const sideOf = ({ argv }) => argv[0].endsWith('wsl.exe') ? argv.slice(1, 3).join(' ') : 'windows'
const { startApp } = await import('../../server/app/app.ts')
const work = join(temp, 'my work')
const inLinux = `/mnt/${work[0].toLowerCase()}${work.slice(2).replaceAll('\\', '/')}`
mkdirSync(work)
mkdirSync(join(WINDOWS, '..'), { recursive: true })
settle(home, { terminal: { trialMs: 2000 }, stopGraceMs: 200 }, { workFolder: work, trustedFolder: work })
let app
const logs = []
const begin = async () => { app = await startApp({ port: 4960, say: () => {}, logger: { info: () => {}, warn: (line) => { logs.push(line) } } }) }
const ask = async (path, body) => {
  const { status, text } = await send(Number(new URL(app.url).port), path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  return { status, ...JSON.parse(text) }
}
const claudeNow = async () => (await ask('/setup/state')).claude
const kept = () => JSON.parse(readFileSync(join(home, '.midnight-avatars', 'setup.json'), 'utf8')).claudeInWsl
/** Go through all that has to do with Claude Code, and look where each of it was started. */
const everythingGoesTo = async (side, folder) => {
  const { config } = given
  same([config.workerCwd, config.trustedCwd, (await ask('/app/settings')).workFolderProblem], [folder, folder, undefined], 'the folder of the work')
  const [first] = [started.length]
  await ask('/setup/claude/try', {})
  await until(async () => (await claudeNow()).terminal === 'failed', 'the end of the trial')
  const trial = JSON.parse(readFileSync(join(home, '.midnight-avatars', 'talk', 'terminal-check.json'), 'utf8'))
  same([trial.place, trial.version], [side === 'windows' ? 'windows' : 'wsl Ubuntu', '2.1.0'], 'the result of the trial')
  same((await claudeNow()).signedIn, 'yes')
  const { status, session } = await ask('/voice-agent/start', {})
  same(status, 200, 'the talk')
  const front = await until(() => started.slice(first).find(({ argv }) => argv.join(' ').includes('--no-session-persistence')), 'the front model')
  same(sideOf(front), side, 'the talk')
  const asked = started.slice(first)
  for (const [what, words] of [['the sign-in', /auth'? '?status/], ['the version', /--version$/], ['the trial', /mktemp -d|spool-channel/]]) {
    const those = asked.filter(({ argv }) => words.test(argv.join(' ')))
    // The program of the line beside a terminal is the app's own on Windows.
    assert(those.length > 0 && those.every(spec => sideOf(spec) === side), `${what}: ${JSON.stringify(those.map(({ argv }) => argv.slice(0, 4)))}`)
  }
  return session
}
/** Made up. The second is no business of Claude Code's, and reaches nobody. */
const KEYS = { ANTHROPIC_API_KEY: 'made-up-key', GITHUB_TOKEN: 'made-up-other' }
/** With keys in the environment of the app: go through all of it without the one of Claude Code, with it, and without it again. */
const keyGoesTo = async (side, folder) => {
  const isClaude = ({ argv }) => side === 'windows' ? argv[0] === WINDOWS : argv.at(-1).includes(BIN) && !argv.includes(SEARCH_SCRIPT)
  const namesIn = env => Object.keys(KEYS).filter(name => env[name] !== undefined)
  Object.assign(process.env, KEYS)
  try {
    for (const useOwnKey of [false, true, false]) {
      const [first, firstOther] = [started.length, others.length]
      const answers = [await ask('/app/settings', { useOwnKey })]
      same([answers[0].useOwnKey, given.config.useOwnKey], [useOwnKey, useOwnKey])
      const session = await everythingGoesTo(side, folder)
      answers.push(await ask('/setup/state'), await ask('/voice-agent/config'), await ask('/voice-agent/stop', { session }))
      same(answers[1].claude.key, { names: ['ANTHROPIC_API_KEY'], isUsed: useOwnKey }, 'the setup')
      const now = started.slice(first)
      const claudes = now.filter(isClaude)
      assert(claudes.length >= 3 && now.length > claudes.length, `${claudes.length} of ${now.length}`)
      for (const { argv, env } of claudes) {
        same(namesIn(childEnv(env)), useOwnKey ? ['ANTHROPIC_API_KEY'] : [], argv.join(' ').slice(0, 200))
        if (side !== 'windows') same(argv.at(-1).includes(WITHOUT_KEYS), !useOwnKey, 'the script')
      }
      for (const { argv, env } of now.filter(one => !isClaude(one))) same(namesIn(childEnv(env)), [], argv.join(' ').slice(0, 200))
      for (const { file, env } of others.slice(firstOther)) same(namesIn(env), [], file)
      const data = join(home, '.midnight-avatars')
      const files = readdirSync(data, { recursive: true }).map(name => join(data, name)).filter(path => statSync(path).isFile()).map(path => readFileSync(path, 'latin1'))
      for (const [what, text] of Object.entries({ answers: JSON.stringify(answers), files: files.join(), logs: logs.join(), commands: JSON.stringify(now.map(({ argv }) => argv)) })) assert(!text.includes('made-up'), `a value is in the ${what}`)
    }
  } finally {
    for (const name of Object.keys(KEYS)) delete process.env[name]
  }
}
await check('found in WSL after the start: the folder, the trial, the sign-in and the talk are all there, without another start', async () => {
  seen.wsl = wslWith(UBUNTU, OWN)
  await begin()
  await until(async () => (await claudeNow()).program === 'there', 'the search')
  same([kept(), given.config.claudeBin], [{ distro: 'Ubuntu', bin: BIN }, BIN])
  const session = await everythingGoesTo('-d Ubuntu', inLinux)
  const other = await ask('/app/settings', { workFolder: '\\\\wsl.localhost\\Debian\\home\\me' })
  same([other.status, other.error], [400, 'This folder is in the Linux called Debian, but Claude Code runs in the one called Ubuntu.'])
  // One comes to Windows during the talk.
  writeFileSync(WINDOWS, 'MZ, a fake')
  same([(await claudeNow()).used, (await claudeNow()).other], ['in WSL (Ubuntu)', { on: 'windows', where: 'on Windows' }])
  const refused = await ask('/setup/claude/use', { on: 'windows' })
  assert(refused.status === 409 && refused.error.startsWith('Voice is on') && refused.error.endsWith('.'), JSON.stringify(refused))
  same([(await ask('/setup/claude/use', { on: 'other' })).status, given.config.claudeOn], [400, 'wsl'])
  await ask('/voice-agent/stop', { session })
})
await check('after the change to Windows all of it is there, and after the next start as well', async () => {
  same((await ask('/setup/claude/use', { on: 'windows' })).claude.used, 'on Windows')
  same([kept(), given.config.distro, given.config.claudeBin, (await claudeNow()).terminal], [undefined, '', '', 'untried'])
  await ask('/voice-agent/stop', { session: await everythingGoesTo('windows', work) })
  await app.stop()
  started.length = 0
  await begin()
  const { used, search } = await claudeNow()
  same([used, search, started.filter(({ argv }) => argv.includes(SEARCH_SCRIPT)).length], ['on Windows', 'due', 0])
})
await check('a key of the user\'s own goes to Claude Code when they have chosen that, to no other program, and into no answer, file or log', async () => {
  await keyGoesTo('windows', work)
  assert(others.some(({ file }) => /powershell/i.test(file)), `nothing else was started: ${others.map(({ file }) => file).join()}`)
  same(JSON.parse(readFileSync(join(home, '.midnight-avatars', 'settings.json'), 'utf8')).useOwnKey, false)
})
await check('and back to WSL, once the setup has looked there; the next start knows it without looking', async () => {
  await ask('/setup/claude/look', {})
  await until(async () => (await claudeNow()).search === 'over', 'the search')
  same((await ask('/setup/claude/use', { on: 'wsl' })).claude.used, 'in WSL (Ubuntu)')
  await ask('/voice-agent/stop', { session: await everythingGoesTo('-d Ubuntu', inLinux) })
  await keyGoesTo('-d Ubuntu', inLinux)
  await app.stop()
  seen.wsl = undefined
  await begin()
  same([given.config.claudeOn, given.config.distro, given.config.workerCwd, (await claudeNow()).program], ['wsl', 'Ubuntu', inLinux, 'there'])
  await app.stop()
  rmSync(WINDOWS)
})
await check('nowhere: a talk is refused with why, and while it is looked for with that', async () => {
  writeFileSync(join(home, '.midnight-avatars', 'setup.json'), '{ damaged')
  let answer
  seen.wsl = new Promise((resolve) => { answer = resolve })
  await begin()
  const waiting = await ask('/voice-agent/start', {})
  assert(waiting.status === 503 && waiting.error.includes('Looking for Claude Code in WSL'), JSON.stringify(waiting))
  same((await claudeNow()).program, 'looking')
  answer(wslWith(OWN))
  await until(async () => (await claudeNow()).program === 'missing', 'the end of the search')
  const { status, error } = await ask('/voice-agent/start', {})
  assert(status === 503 && error.startsWith('Claude Code was not found on this PC.'), error)
  await app.stop()
  same(logs.filter(line => /could not be started|did not end/.test(line)), [])
})
await finish()
