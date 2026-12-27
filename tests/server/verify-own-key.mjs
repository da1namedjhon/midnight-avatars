// Verification that a key of the user's own reaches Claude Code only when they have chosen that, then every Claude Code, and nothing else ever. The keys
// are made up and open nothing, and no Claude Code is run: on Windows a Node program stands in for it, in WSL a small script.
//
// The part in WSL runs the real scripts in a real bash, with a home folder of their own under /tmp. Where no Linux of the user is running it is left out,
// and none is started. What is in the user's own environment is only ever compared here, and never shown.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runningLinux, SRC, temp, WORK } from './claude-way.mjs'
import { assert, check, same, tally, until } from './voice-rig.mjs'

const { CLAUDE_KEYS, CLAUDE_SIGN_IN, claudeSignInEnv, claudeSignInNames, scrubbedParentEnv } = await import(`${SRC}/host/platform.ts`)
const { childEnv, Programs } = await import(`${SRC}/app/programs.ts`)
const { ClaudeProcess } = await import(`${SRC}/talk/claude-process.ts`)
const { WindowsPlace } = await import(`${SRC}/talk/place-windows.ts`)
const { WslPlace } = await import(`${SRC}/talk/place-wsl.ts`)
const { signedIn, visibleClaude } = await import(`${SRC}/talk/terminal-trial.ts`)
const voiceAgent = await import(`${SRC}/talk/voice-agent.ts`)

const [KEY, SECRET, OTHER] = ['made-up-key', 'made-up-secret', 'made-up-other']
/** Look like keys, and are none of Claude Code's business. */
const NOT_ITS = ['GITHUB_TOKEN', 'NPM_TOKEN', 'MCP_CLIENT_SECRET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'MY_PASSWORD', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY_OLD', 'AZURE_CLIENT_SECRET_ID']
const NEVER = new AbortController().signal

// Whatever this PC has of them is taken out, for this program alone.
for (const name of Object.keys(process.env)) if ([...CLAUDE_SIGN_IN, ...NOT_ITS, 'WSLENV'].includes(name.toUpperCase()) || /^CLAUDE_CODE_USE_/i.test(name)) delete process.env[name]
/** Do something while these are set. */
const withEnv = async (env, body) => {
  Object.assign(process.env, env)
  try {
    return await body()
  } finally {
    for (const name of Object.keys(env)) delete process.env[name]
  }
}
const theirs = { ANTHROPIC_API_KEY: KEY, AWS_SECRET_ACCESS_KEY: SECRET, ...Object.fromEntries(NOT_ITS.map(name => [name, OTHER])) }
const KEYS = { ANTHROPIC_API_KEY: KEY, AWS_SECRET_ACCESS_KEY: SECRET }
/** Every name in an environment that looks like a key, with what is in it. */
const secretsIn = env => Object.fromEntries(Object.entries(env).filter(([name, value]) => /KEY|PASSWORD|SECRET|TOKEN/i.test(name) && value !== undefined))
const isClean = (what, name) => { assert(![KEY, SECRET, OTHER].some(value => JSON.stringify(what).includes(value)), `a value is in ${name}`) }

console.log('== 1. the names ==')
await check('only Claude Code\'s own names are given, in any case and unchanged, and none that merely looks like one', async () => {
  assert(CLAUDE_SIGN_IN.every(name => /^[A-Z_]+$/.test(name)) && new Set(CLAUDE_SIGN_IN).size === CLAUDE_SIGN_IN.length, 'a name twice, or one that a shell would read')
  assert(CLAUDE_SIGN_IN.every(name => /KEY|PASSWORD|SECRET|TOKEN/.test(name)), 'one that goes to every program in any case')
  same([claudeSignInEnv(), claudeSignInNames()], [{}, []])
  await withEnv(theirs, () => { same([claudeSignInEnv(), claudeSignInNames()], [KEYS, ['ANTHROPIC_API_KEY']], 'Amazon\'s is told only where Claude Code is set up for that') })
  await withEnv({ ...theirs, CLAUDE_CODE_USE_BEDROCK: '1' }, () => { same(claudeSignInNames().sort(), ['ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY']) })
  await withEnv({ Anthropic_Api_Key: KEY, claude_code_oauth_token: '' }, () => {
    same([claudeSignInEnv(), claudeSignInNames()], [{ Anthropic_Api_Key: KEY, claude_code_oauth_token: '' }, ['ANTHROPIC_API_KEY']], 'one with nothing in it is no key')
  })
})
await check('every other program gets none of them, whatever is chosen', async () => {
  await withEnv(theirs, () => {
    for (const env of [scrubbedParentEnv(), childEnv(), childEnv({ WSL_UTF8: '1' })]) same(secretsIn(env), {})
  })
})
await check('no program is started without an environment of its own, and only the two places of Claude Code know of the keys', () => {
  const files = readdirSync(new URL(SRC), { recursive: true }).map(String).filter(name => name.endsWith('.ts')).map(name => [name.replaceAll('\\', '/'), readFileSync(new URL(`${SRC}/${name.replaceAll('\\', '/')}`), 'utf8')])
  same(files.filter(([, text]) => /\bclaudeSignIn(?:Env|Names)\(/.test(text)).map(([name]) => name).sort(), ['host/platform.ts', 'talk/place-windows.ts', 'talk/place-wsl.ts'])
  let starts = 0
  for (const [name, text] of files) {
    // The window of the setup passes on what it was given; its own checks see to that.
    if (!text.includes(`from 'node:child_process'`) || name === 'setup/window.ts') continue
    for (const { index } of text.matchAll(/(?<![\w.])(?:spawn|spawnSync|execFile|execFileSync|fork|exec)\((?=\w)/g)) {
      starts += 1
      assert(/\benv\b|listOptions\(/.test(text.slice(index, index + 420)), `${name} starts a program with all that is in the environment of the app: ${text.slice(index, index + 80)}`)
    }
  }
  assert(starts >= 10, `only ${starts} were found`)
})

const programs = new Programs(() => {})
console.log('== 2. on Windows ==')
/** Says what it has got, as the names of what is right, and never what is in one. */
const STAND_IN = `const made = ${JSON.stringify({ ...theirs })}
const got = Object.keys(made).filter(name => process.env[name] !== undefined).map(name => process.env[name] === made[name] ? name : 'another ' + name)
console.log(JSON.stringify({ type: 'got', got }))`
const onWindows = (useOwnKey, subprocess = programs) => new WindowsPlace({ subprocess, claudeBin: process.execPath, useOwnKey, hostCwd: temp, graceMs: 2000 })
/** Run one over pipes to its end. */
const runPiped = async (place, role, args, cwd = WORK) => {
  const self = { said: [], exit: undefined, pids: new Set() }
  const process = new ClaudeProcess({ subprocess: programs, place, run: { role, cwd, args }, graceMs: 2000, onMessage: (message) => { self.said.push(message); self.pids.add(process.pid) }, onExit: (exit) => { self.exit = exit } })
  await until('its end', () => self.exit !== undefined, 20_000)
  return self
}
await check('a real program in its place has the keys only when that is chosen, and nothing else that looks like one', async () => {
  await withEnv(theirs, async () => {
    for (const role of ['front', 'worker']) {
      same((await runPiped(onWindows(false), role, ['-e', STAND_IN])).said, [{ type: 'got', got: [] }], role)
      same((await runPiped(onWindows(true), role, ['-e', STAND_IN])).said, [{ type: 'got', got: Object.keys(KEYS) }], role)
    }
  })
})
/** What every way of starting it gives it, by the way. Nothing is started. */
const everyStart = async (place, { dir = join(temp, 'spool') } = {}) => {
  const specs = []
  const subprocess = { spawn: (spec) => { specs.push(spec); return { collected: { stdout: { readFrom: () => ({ text: '' }) } }, done: Promise.resolve({ exitCode: 0, signal: null }), terminate: () => {} } } }
  const mine = place(subprocess)
  const run = { cwd: WORK, model: '', mode: 'default', session: { create: 'x' } }
  const all = { front: mine.piped({ role: 'front', cwd: WORK, args: ['-p'] }), worker: mine.piped({ role: 'worker', cwd: WORK, args: ['-p'] }), terminal: mine.terminal(dir, run), own: mine.own() }
  await mine.version(NEVER)
  await mine.login(NEVER)
  ;[all.version, all.login] = specs
  return { mine, all, channel: mine.channel() }
}
await check('each way it is started has them then: the talk, the work, the version, the sign-in, the terminal and the window; the line beside a terminal never', async () => {
  await withEnv(theirs, async () => {
    for (const useOwnKey of [false, true]) {
      const { all, channel, mine } = await everyStart(subprocess => onWindows(useOwnKey, subprocess))
      for (const [way, launch] of Object.entries(all)) {
        const { env, ...shown } = launch
        same(secretsIn(env), useOwnKey ? KEYS : {}, way)
        isClean(shown, `how ${way} is started`)
      }
      same(secretsIn(channel.env ?? {}), {}, 'the line')
      same([await mine.keyNames(NEVER), mine.signIn().includes('"Use my own key"')], [['ANTHROPIC_API_KEY'], useOwnKey])
    }
  })
})
await check('the settings of the talk decide it, and it is off unless somebody says so', async () => {
  const settings = (more = {}) => new voiceAgent.Config({ claudeOn: 'windows', claudeBin: process.execPath, workerCwd: WORK, ...more })
  same(settings().useOwnKey, false)
  await withEnv(theirs, async () => {
    for (const [config, keys] of [[settings(), {}], [settings({ useOwnKey: true }), KEYS]]) {
      const window = visibleClaude(config)
      same(secretsIn(window.env), keys, 'the window')
      const specs = []
      await signedIn({ subprocess: { spawn: (spec) => { specs.push(spec); throw new Error('nothing is started here') } }, logger: { info: () => {}, warn: () => {} } }, config, NEVER)
      same(specs.map(({ env }) => secretsIn(env)), [keys], 'the sign-in')
    }
  })
})

console.log('== 3. in WSL, as it is started ==')
const LINUX = 'Ubuntu'
const inWsl = (useOwnKey, subprocess = programs, { distro = LINUX, claudeBin = '' } = {}) => new WslPlace({ subprocess, wslExe: 'wsl.exe', distro, claudeBin, useOwnKey, hostCwd: temp, graceMs: 2000 })
/** The arguments of wsl.exe, however they are given. */
const wordsOf = ({ argv, args }) => argv ?? args
await check('wsl.exe has them only when that is chosen, no command line or file ever does, and without it each script takes them out right before Claude Code', async () => {
  await withEnv({ ...theirs, WSLENV: 'ANTHROPIC_API_KEY/u::MY_THINGS/p' }, async () => {
    for (const useOwnKey of [false, true]) {
      const { all, channel } = await everyStart(subprocess => inWsl(useOwnKey, subprocess), { dir: '/tmp/spool' })
      for (const [way, launch] of Object.entries(all)) {
        const { env, ...shown } = launch
        same(secretsIn(env), useOwnKey ? KEYS : {}, way)
        isClean(shown, `how ${way} is started`)
        const script = way === 'terminal' ? launch.files[0].content : wordsOf(launch).at(-1)
        const names = /unset -v ([A-Z_ ]+); (?:PATH=\S+ )?exec [^;]*claude'?[^;]*$/.exec(script)?.[1]
        same(names?.split(' '), useOwnKey ? undefined : [...CLAUDE_KEYS], way)
        // Off, the quick ones are as quick as ever.
        same(wordsOf(launch).includes('-lic') || wordsOf(launch).some(word => word.includes('bash -lic')), useOwnKey || ['worker', 'terminal', 'own'].includes(way), `the profile of ${way}`)
        assert(wordsOf(launch).every(word => word !== ''), 'wsl.exe refuses an empty one')
      }
      same(secretsIn(channel.env ?? {}), {}, 'the line')
      same(all.terminal.env.WSLENV, useOwnKey ? 'ANTHROPIC_API_KEY/u:MY_THINGS/p:TERM/u:COLORTERM/u' : 'TERM/u:COLORTERM/u', 'what goes into Linux')
    }
  })
})

console.log('== 4. in WSL, in a real bash ==')
const linux = runningLinux()
if (linux === undefined) console.log('  SKIP  no Linux of the user is running')
else {
  const inLinux = (script, ...args) => execFileSync('wsl.exe', ['-d', linux, '--cd', '/', '-e', 'bash', '-c', script, 'bash', ...args], { windowsHide: true, timeout: 30_000, env: { ...process.env, WSL_UTF8: '1' } }).toString()
  const NAMES = [...Object.keys(KEYS), 'CLAUDE_CODE_OAUTH_TOKEN', 'GITHUB_TOKEN']
  // The home folder of a user with keys, whose profile says a lot, also what looks like an answer, and ends without a line break.
  const PROFILE = `echo 'Welcome back!'
export ANTHROPIC_API_KEY=${KEY} AWS_SECRET_ACCESS_KEY=${SECRET} GITHUB_TOKEN=${OTHER} CLAUDE_CODE_CLIENT_KEY=
echo '{"loggedIn":false}'
echo '{"type":"got","got":["from the profile"]}'
printf '{"type":"host_pid","pid":1}\\n0.0.1 no line break at the end'
`
  /** Stands in for Claude Code. Says which of the names it has with what was made up here, and its own number. */
  const FAKE = `#!/bin/bash
got=; for name in ${NAMES.join(' ')}; do case "\${!name}" in made-up-*) got="$got,\\"$name\\"" ;; '') ;; *) got="$got,\\"another $name\\"" ;; esac; done
case "$*" in
  --version) echo "9.9.9 (\${got#,})" ;;
  *) printf '{"type":"got","got":[%s],"pid":%s}\\n' "\${got#,}" "$$" ;;
esac
`
  const homeInLinux = inLinux('home=$(mktemp -d /tmp/avatars-check-XXXXXXXX) && mkdir -p "$home/.local/bin" "$home/spool" && printf %s "$1" > "$home/.bashrc" && echo \'. ~/.bashrc\' > "$home/.profile" && printf %s "$2" > "$home/.local/bin/claude" && chmod +x "$home/.local/bin/claude" && echo "$home"', PROFILE, FAKE).trim()
  assert(/^\/tmp\/avatars-check-\w{8}$/.test(homeInLinux), homeInLinux)
  /** The same words, with that home folder. */
  const atHome = words => words.toSpliced(words.indexOf('-e') + 1, 0, 'env', `HOME=${homeInLinux}`)
  const printed = []
  const real = {
    spawn: (spec) => {
      const handle = programs.spawn({ ...spec, argv: atHome(spec.argv) })
      const { stdout } = handle.collected
      if (stdout !== undefined) void handle.done.then(() => { printed.push(stdout.readFrom(0).text) })
      return handle
    },
  }
  const placeIn = useOwnKey => inWsl(useOwnKey, real, { distro: linux })
  const pipedIn = async (useOwnKey, role) => {
    const self = { said: [], pids: [], exit: undefined }
    const process = new ClaudeProcess({ subprocess: real, place: placeIn(useOwnKey), run: { role, cwd: '/', args: ['-p'] }, graceMs: 2000, onMessage: (message) => { self.said.push(message); self.pids.push(process.pid) }, onExit: (exit) => { self.exit = exit } })
    await until('its end', () => self.exit !== undefined, 20_000)
    const [{ pid, ...first } = {}, ...more] = self.said
    same([more, pid, self.exit.code], [[], self.pids[0], 0], 'what the profile printed, the number of the process, and its end')
    return first.got
  }
  /** Run a terminal's or a window's Claude Code to its end, without a terminal. */
  const shownIn = ({ file, args, env, files = [] }) => {
    for (const { path, content } of files.filter(one => one.path === 'launch.sh')) inLinux('printf %s "$2" > "$1"', `${homeInLinux}/spool/${path}`, content)
    const said = execFileSync(file, atHome(args), { windowsHide: true, timeout: 30_000, env: childEnv(env), stdio: ['ignore', 'pipe', 'ignore'] }).toString()
    // On a terminal the user sees what their profile prints as well.
    return JSON.parse(/\{"type":"got","got":\[[^\]]*\],"pid":\d+\}$/.exec(said.trim())[0]).got
  }
  const run = { cwd: '/', model: '', mode: 'default', session: { create: 'x' } }
  // The setup makes it before it opens the window there.
  mkdirSync(placeIn(false).trial.folder, { recursive: true })
  const spool = `${homeInLinux}/spool`
  const ALL = Object.keys(KEYS)
  /** What the commands of the work need, and no key for Anthropic. */
  const ITS_OWN = ['AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN']
  try {
    await check('off: no Claude Code has the keys of the profile, its other secrets are as they always were, and the profile does not get into an answer', async () => {
      same([await pipedIn(false, 'front'), await pipedIn(false, 'worker')], [[], ITS_OWN])
      same([shownIn(placeIn(false).terminal(spool, run)), shownIn(placeIn(false).own())], [ITS_OWN, ITS_OWN])
      same((await placeIn(false).version(NEVER)).trim(), '9.9.9 ()')
    })
    await check('on: each of them has them, with the number of the process right, and still nothing of what the profile prints', async () => {
      const got = [...ALL, 'GITHUB_TOKEN']
      same([await pipedIn(true, 'front'), await pipedIn(true, 'worker')], [got, got])
      same([shownIn(placeIn(true).terminal(spool, run)), shownIn(placeIn(true).own())], [got, got])
      same((await placeIn(true).version(NEVER)).trim(), `9.9.9 (${got.map(name => `"${name}"`).join()})`)
      same(JSON.parse(await placeIn(true).login(NEVER)).got, got)
    })
    await check('which keys are there is told by their names alone, and one with nothing in it is none', async () => {
      printed.length = 0
      for (const useOwnKey of [false, true]) same(await placeIn(useOwnKey).keyNames(NEVER), ['ANTHROPIC_API_KEY'])
      await until('what was printed', () => printed.length === 2)
      inLinux('printf "export CLAUDE_CODE_USE_BEDROCK=1\n%s" "$2" > "$1/.bashrc"', homeInLinux, PROFILE)
      same(await placeIn(true).keyNames(NEVER), ALL, 'set up for Amazon')
      inLinux('printf %s "$2" > "$1/.bashrc"', homeInLinux, PROFILE)
      for (const text of printed) same([KEY, SECRET, OTHER].filter(value => text.includes(value)), [], 'values')
    })
    await check('a key on Windows gets in only when it is chosen and the user\'s own WSLENV names it', async () => {
      const [name] = ['CLAUDE_CODE_OAUTH_TOKEN']
      for (const [WSLENV, isNamed] of [['', false], [`${name}/u`, true], [name, true], [`${name}/w`, false]]) {
        await withEnv({ [name]: 'made-up-token', WSLENV }, async () => {
          for (const useOwnKey of [false, true]) {
            const place = placeIn(useOwnKey)
            const gots = [await pipedIn(useOwnKey, 'front'), await pipedIn(useOwnKey, 'worker'), shownIn(place.terminal(spool, run)), shownIn(place.own())]
            same(gots.map(got => got.includes(name)), gots.map(() => useOwnKey && isNamed), `${WSLENV}, ${useOwnKey}`)
            same((await place.keyNames(NEVER)).includes(name), isNamed, WSLENV)
          }
        })
      }
    })
    await check('a profile that traces what it does, ends on a fault or asks for unset names changes nothing', async () => {
      for (const line of ['set -x', 'set -u', 'set -e']) {
        inLinux('printf "%s\\n%s\\n" "$2" "$3" > "$1/.bashrc"', homeInLinux, line, PROFILE)
        printed.length = 0
        same([await pipedIn(false, 'worker'), await pipedIn(true, 'worker'), await placeIn(true).keyNames(NEVER)], [ITS_OWN, [...ALL, 'GITHUB_TOKEN'], ['ANTHROPIC_API_KEY']], line)
        await until('what was printed', () => printed.length === 1)
        isClean(printed, 'what is printed')
      }
    })
    await check('a profile that does not let it get that far: no answer, and not that there is none', async () => {
      inLinux('echo "exit 0" > "$1/.bashrc"', homeInLinux)
      same([await placeIn(true).keyNames(NEVER), await placeIn(true).version(NEVER)], [undefined, ''])
    })
  } finally {
    inLinux('case $1 in /tmp/avatars-check-*) rm -rf "$1" ;; esac', homeInLinux)
  }
}

await programs.close()
await until('the folder to be let go of', () => {
  try {
    rmSync(temp, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}, 5000)
const { failures, passes } = tally
console.log(failures === 0 ? `\nALL ${passes} CHECKS PASSED` : `\n${failures} CHECKS FAILED, ${passes} passed`)
process.exit(failures === 0 ? 0 : 1)
