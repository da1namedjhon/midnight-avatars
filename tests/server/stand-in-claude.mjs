// What `fixtures/stand-in.cs` starts: Claude Code as far as `verify-voice-windows.mjs` needs it, in processes of its own. It answers
// over pipes in the stream-json protocol, or draws in a real terminal and takes keys there. In the terminal it is the fake of
// `fake-claude-terminal.mjs`, with everything real that a program can have: the mod is loaded from the folder on the command line, and its
// helpers and all hooks are run as programs, in the way Claude Code runs them.
//
// Every start adds a line to `calls.jsonl` in the folder `STAND_IN_FOLDER`, with what it was given. What it does depends on the words it is given:
//
// - `children`: it starts a program that starts another one, and answers with their process ids;
// - `mixed <name>`: it starts the stand-in of `tests/app` as `mixed`, which opens a window and starts programs without one, and whose process ids go
//   to files of that name in the same folder;
// - `stay`: it does not end when its input is closed, or its terminal;
// - `permission <command>`: it asks before that command, in a terminal;
// - anything else is said back.
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Every program is started `detached`, because Node on Windows ends the others with itself, and Claude Code, which is no Node program, need not.
const args = process.argv.slice(2)
const valueOf = name => args[args.indexOf(name) + 1]
const note = (what) => { appendFileSync(join(process.env.STAND_IN_FOLDER, 'calls.jsonl'), `${JSON.stringify({ pid: process.pid, parent: process.ppid, ...what })}\n`) }
note({ args, cwd: process.cwd(), marks: ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID'].filter(name => process.env[name]), resume: process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN })

let stays = false
/**
 * Start a program that starts one of its own, as a shell does with a command. Neither ends with this one. After two minutes they do, so
 * that nothing stays for ever when a check has failed.
 */
const startChildren = () => new Promise((resolve) => {
  const forEver = 'setTimeout(() => {}, 120_000)'
  const inner = `const { pid } = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(forEver)}], { stdio: 'ignore', detached: true, windowsHide: true }); console.log(pid); ${forEver}`
  const outer = spawn(process.execPath, ['-e', inner], { stdio: ['ignore', 'pipe', 'ignore'], detached: true, windowsHide: true })
  outer.stdout.once('data', (pid) => { resolve([outer.pid, Number(pid)]) })
})

const startMixed = (text) => {
  const [, name] = /mixed (\S+)/.exec(text) ?? []
  const folder = process.env.STAND_IN_FOLDER
  if (name !== undefined) spawn(join(folder, 'stand-in.exe'), ['mixed', join(folder, name)], { stdio: 'ignore', detached: true, windowsHide: true }).unref()
}

if (args[0] === '--version') console.log('2.1.999 (Claude Code)')
else if (args[0] === '-p') overPipes()
else await inTerminal()

function overPipes() {
  const isFront = args.includes('--no-session-persistence')
  const say = (line) => { process.stdout.write(`${JSON.stringify(line)}\n`) }
  const answer = (text) => {
    if (isFront) say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
    say({ type: 'result', subtype: 'success', is_error: false, result: text })
  }
  const take = async (message) => {
    if (message.type === 'control_request') {
      say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } })
      return
    }
    const { content } = message.message
    if (!isFront) {
      say({ type: 'system', subtype: 'init', session_id: valueOf(args.includes('--session-id') ? '--session-id' : '--resume'), model: 'stand-in' })
      say({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message })
    }
    if (content.includes('stay')) stays = true
    if (!isFront) startMixed(content)
    // The talking one hands on what it is asked for in so many words.
    const [, wanted] = /please (.*)/.exec(content) ?? []
    if (isFront) answer(wanted === undefined ? 'All right.' : `On it. <task>${wanted}</task>`)
    else answer(content.includes('children') ? (await startChildren()).join(' ') : content)
  }
  let rest = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()
    for (const line of lines) void take(JSON.parse(line))
  })
  process.stdin.on('end', () => {
    if (stays) setTimeout(() => {}, 120_000)
    else process.exit()
  })
}

async function inTerminal() {
  const { FakeClaude } = await import('./fake-claude-terminal.mjs')
  const mod = valueOf('--plugin-dir')
  /** Run a command hook without a shell, as Claude Code does with one that has `args`. */
  const runHook = ({ command, args: given }, input) => {
    const inPlace = text => text.replaceAll('${CLAUDE_PLUGIN_ROOT}', mod)
    const child = spawn(inPlace(command), given.map(inPlace), { stdio: ['pipe', 'pipe', 'inherit'], detached: true, windowsHide: true, env: { ...process.env, CLAUDE_PLUGIN_ROOT: mod } })
    child.stdin.end(JSON.stringify(input, null, 2))
    let said = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { said += chunk })
    return { child, output: new Promise((resolve) => { child.on('close', () => { resolve(said) }) }) }
  }

  class InTerminal extends FakeClaude {
    /** The channel is another program here, the real one. */
    openChannel() {}
    outputOf(hook) { return runHook(hook, { hook_event_name: 'SessionStart' }).output }
    async askHook(askId, request) {
      const [{ hooks: [hook] }] = JSON.parse(readFileSync(join(mod, 'hooks', 'hooks.json'), 'utf8')).hooks.PermissionRequest
      const { child, output } = runHook(hook, { hook_event_name: 'PermissionRequest', cwd: process.cwd(), ...request })
      this.hook = child
      const said = await output
      const decision = said === '' ? undefined : JSON.parse(said).hookSpecificOutput?.decision
      if (decision !== undefined && this.dialog?.askId === askId) this.decide(decision.behavior === 'allow', 'hook', decision)
    }
    decide(isAllowed, by, decision) {
      // The user has decided at the screen, so nobody waits for the hook any more.
      if (by === 'key') this.hook?.kill()
      note({ decided: isAllowed, by })
      super.decide(isAllowed, by, decision)
    }
  }

  const claude = new InTerminal({
    version: '2.1.999',
    answer: (text, self) => {
      if (text.startsWith('Run this one shell command')) {
        self.onFill = () => {
          self.onFill = undefined
          setImmediate(() => { self.permission(/mkdir \S+/.exec(text)[0]) })
        }
        return undefined
      }
      const [, command] = /^permission (.*)/s.exec(text) ?? []
      if (command !== undefined) {
        setImmediate(() => { self.permission(command) })
        return undefined
      }
      if (text.includes('stay')) stays = true
      startMixed(text)
      if (!text.includes('children')) return `said: ${text}`
      void startChildren().then((pids) => { self.finish(pids.join(' ')) })
      return undefined
    },
    onRun: (command, self) => {
      if (command.startsWith('mkdir ')) mkdirSync(command.slice(6))
      setTimeout(() => { if (self.turn !== undefined) self.finish(`ran: ${command}`) }, 5)
    },
  })
  claude.dir = claude.local = dirname(mod)
  claude.files.set('settings.json', readFileSync(valueOf('--settings'), 'utf8'))
  claude.started = { argv: ['claude', ...args] }
  const children = []
  claude.api.process = {
    open: async ({ argv: [file, ...given] }) => {
      children.push(spawn(file, given, { stdio: ['pipe', 'ignore', 'inherit'], detached: true, windowsHide: true }))
      return { token: children.length - 1 }
    },
    send: ({ token, text }) => new Promise((resolve, reject) => { children[token].stdin.write(text, (error) => { if (error) reject(error); else resolve() }) }),
    async* spawn({ argv: [file, ...given] }) {
      const child = spawn(file, given, { stdio: ['ignore', 'pipe', 'inherit'], detached: true, windowsHide: true })
      children.push(child)
      for await (const text of child.stdout.setEncoding('utf8')) yield { stream: 'stdout', text }
    },
  }
  process.stdin.setRawMode(true)
  process.stdin.on('data', (keys) => { claude.keys(keys.toString('utf8')) })
  process.on('SIGHUP', () => {
    note({ isClosed: true })
    if (!stays) process.exit(129)
  })
  process.stdout.write('\u001b[?1049h\u001b[?2004h> ')
  await claude.start()
}
