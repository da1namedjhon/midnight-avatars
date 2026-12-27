// A fake of the interactive Claude Code that `server/talk/terminal-link.ts`
// starts: the channel, the pseudoconsole, and between them the parts of
// the TUI that matter for typing into it. The mod is the real one: the files the
// host sends are written to a folder and loaded from there, against a fake of the
// mod API.
//
// What the TUI does with a key is as measured on Claude Code 2.1.355 and 2.1.356:
//
// - Enter with a permission dialog open sends the text in the prompt box when
//   there is any, and approves when the box is empty;
// - F12 reaches the mod only when the prompt box has the keyboard: not under an
//   offer, not in an agent's transcript, not under a dialog while the box is empty;
// - an offer changes no state and refuses no fill, and takes Enter as its answer;
// - Escape ends the turn, after which queued prompts start; in an agent's
//   transcript it stops the agent;
// - a turn that the mod aborts leaves its shell command running, unnamed until
//   the end of the next turn.
//
// And what the mod does at the start, as measured on 2.1.358: `SessionStart` hooks
// run before `session.start` (`-p`), or at the same time (a terminal), and no tool
// can be registered before that; a hook on
// `classic.SessionStart` that `session.start` adds hears the start once more, without
// what the settings' hooks said; a second hook on one event without a matcher keeps
// the whole mod from loading; a call that a `tool.call` hook answers by itself meets
// no permission check.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { isWsl, printedBy, scriptOf, spoolOf, temp } from './claude-way.mjs'

export const ENTER = '\r'
export const ESCAPE = '\u001b'
export const F12 = '\u001b[24~'
const UP = '\u001b[A'
const KEYS = /\u001b\[[\d;<>?]*[A-Za-z~]|[\s\S]/g

/**
 * A prompt without the numbers the host puts before its tasks, as every list
 * here keeps it. The host itself is told of each prompt as it was sent.
 */
export const plain = text => text.replace(/\[voice task \d+\] /g, '')

const root = join(temp, 'fake-claude')
export const fakeRoot = root
let count = 0

/** Let everything that is already due happen. */
const settle = () => new Promise((resolve) => { setImmediate(resolve) })

/** Lines pushed in, read as an async iterable. */
class Lines {
  waiting = []
  wake = () => {}
  push(line) { this.waiting.push(line); this.wake() }
  async* [Symbol.asyncIterator]() {
    for (;;) {
      while (this.waiting.length > 0) yield { stream: 'stdout', text: this.waiting.shift() }
      await new Promise((resolve) => { this.wake = resolve })
    }
  }
}

/** One Claude Code in one terminal. */
export class FakeClaude {
  /**
   * @param how - what differs from the ordinary:
   *   `version`; `isMute`, it never says that it started; `isDeaf`, the mod
   *   answers no command; `lagMs`, how late every event is; `lateness`, gives
   *   the further delay of a line, and Infinity for one that never comes;
   *   `waitingLateMs`, how late it says that a dialog is open; `boxMs`, how long
   *   the prompt box takes to be read or filled; `isBusyFirst`, it says that it
   *   is busy before the receipt of a prompt; `answer`, gives the reply to a
   *   prompt, or nothing when the check goes on by itself; `onRun`, hears of
   *   every command that was allowed; `isUnsafe`, Enter approves although there
   *   is text in the box; `isOpen`, it takes a fill under a dialog; `isShared`,
   *   the prompt box takes keys under a dialog; `isBusyWithAgents`, it says that
   *   it is busy for as long as an agent runs, as the real one does; `hasNoTools`,
   *   a mod cannot register a tool; `hasNoGreeting`, no mod hears the `SessionStart`
   *   hooks; `greets`, when those are over, if not before the start: `during` the
   *   registration of a tool, or `after` it; `isHostOld`, the host wrote no notes for the mod.
   */
  constructor(how = {}) {
    count += 1
    this.how = { version: '9.9.9', lagMs: 0, ...how }
    this.dir = spoolOf(count)
    this.local = join(root, `spool${count}`)
    /** What the host wrote into the spool folder. */
    this.files = new Map()
    /** Every write to the keyboard, in order. */
    this.writes = []
    /** What was approved or refused, and how: `key` or `hook`. */
    this.decisions = []
    /** Commands the mod was given, by name. */
    this.commands = []
    /** Hook answers that arrived, by request. */
    this.answers = []
    /** Prompts that Claude has taken, in the order their turns began. */
    this.ran = []
    /** Keys that a hook took instead of passing them on. */
    this.takenKeys = 0
    this.box = ''
    this.queue = []
    /** Every prompt as it was sent, by what is left of it without its number. */
    this.sent = new Map()
    this.turn = undefined
    this.dialog = undefined
    /** Something that is no dialog has the keyboard. */
    this.offer = false
    this.offerAnswers = 0
    this.viewed = undefined
    /** What was typed into an agent's message box and sent there. */
    this.agentMail = []
    this.agents = []
    this.background = []
    this.stray = []
    this.isStopped = false
    /** What Claude was told by the hooks of its start, latest last. */
    this.notes = []
    /** The tools a mod has registered, by the name Claude sees. */
    this.tools = new Map()
    /** Calls that went on to the permission check, by tool. */
    this.checked = []
    this.hooks = []
    this.lines = new Lines()
    this.keysDone = Promise.resolve()
    this.over = false
    this.openChannel()
  }

  // ---- the channel ----

  openChannel() {
    this.stdin = new PassThrough()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.done = new Promise((resolve) => { this.channelGone = resolve })
    this.stdin.setEncoding('utf8')
    let rest = ''
    this.stdin.on('data', (chunk) => {
      rest += chunk
      const lines = rest.split('\n')
      rest = lines.pop()
      for (const line of lines) this.instruct(line)
    })
    this.stdin.on('end', () => { this.closeChannel(0) })
    this.handle = {
      pid: 1, stdin: this.stdin, stdout: this.stdout, stderr: this.stderr, collected: {}, done: this.done,
      terminate: () => { this.closeChannel(null) },
    }
    queueMicrotask(() => { this.stdout.write(`${JSON.stringify({ type: 'spool', dir: this.dir })}\n`) })
  }

  instruct(line) {
    const [word, name = ''] = line.split(' ', 2)
    const body = line.slice(word.length + name.length + 2)
    switch (word) {
      case 'FILE': {
        let content = Buffer.from(body, 'base64').toString('utf8')
        if (this.how.isHostOld && name.endsWith('/spool.js')) content = content.replace(/^export const notes .*\n/m, '')
        this.files.set(name, content)
        const path = join(this.local, name)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, content)
        break
      }
      case 'READY': this.stdout.write('{"type":"ready"}\n'); break
      case 'CMD': {
        const command = JSON.parse(line.slice(4))
        this.commands.push(typeof command.text === 'string' ? { ...command, text: plain(command.text) } : command)
        if (!this.how.isDeaf) this.lines.push(`${line.slice(4)}\n`)
        break
      }
      case 'ANSWER': {
        // The script writes an answer only while its hook waits.
        if (this.waitingHooks?.has(name) !== true) break
        this.waitingHooks.delete(name)
        this.answers.push({ id: name, output: JSON.parse(body) })
        this.report({ type: 'ask-answered', askId: name }, this.stderr)
        const decision = JSON.parse(body).hookSpecificOutput?.decision
        if (decision !== undefined && this.dialog?.askId === name) this.decide(decision.behavior === 'allow', 'hook', decision)
        break
      }
      default: throw new Error(`the script knows no ${line}`)
    }
  }

  /** The channel breaks, as when its program is killed. */
  breakChannel() { this.closeChannel(1) }

  /** The channel's script ends, and ends the CLI before that. */
  closeChannel(exitCode) {
    if (this.isChannelClosed) return
    this.isChannelClosed = true
    this.over = true
    this.stdout.end()
    this.stderr.end()
    this.channelGone({ exitCode, signal: null })
    setImmediate(() => { this.end(143) })
  }

  // ---- the pseudoconsole ----

  /** A pseudoconsole for `terminal.ts`. */
  pty(file, args, env) {
    this.args = args
    this.started = { argv: [file, ...args], env }
    this.sizes = []
    const exits = []
    this.ptyGone = (exitCode) => { for (const exit of exits) exit({ exitCode }) }
    void this.start()
    return {
      pid: 2,
      onData: (sink) => { this.print = sink; sink('\u001b[?1049h\u001b[?2004h> ') },
      onExit: (sink) => { exits.push(sink) },
      write: (data) => { this.keys(data) },
      resize: (cols, rows) => { this.sizes.push([cols, rows]) },
      kill: () => { this.end(129) },
    }
  }

  /** A terminal without `terminal.ts`, for a worker driven directly. */
  terminal(options) {
    const pty = this.pty(options.file, options.args, options.env)
    pty.onExit(({ exitCode }) => { options.onExit(exitCode) })
    /** What the user does in it. */
    this.user = options.onInput
    return { id: `fake${this.dir.slice(-2)}`, size: { rows: 40, cols: 120 }, write: pty.write, release: pty.kill }
  }

  /** The CLI's command line, in WSL from the script that starts it. */
  get command() { return isWsl ? this.files.get('launch.sh') ?? '' : this.started === undefined ? '' : scriptOf(this.started) }
  get resumed() { return this.option('--resume') }
  option(name) { return new RegExp(`${name}'? '?([^' \\n]+)`).exec(this.command)?.[1] }

  /** Claude Code ends, and with it the pseudoconsole. The channel stays until the host closes it. */
  end(exitCode) {
    if (this.isEnded) return
    this.isEnded = true
    this.over = true
    this.ptyGone?.(exitCode)
  }

  // ---- the mod ----

  async start() {
    const { register } = await import(pathToFileURL(join(this.local, 'mod', 'hooks', 'register.js')))
    register((name, a, b) => {
      const matcher = b === undefined ? {} : a
      const hasNone = given => Object.keys(given).length === 0
      if (hasNone(matcher) && this.hooks.some(entry => entry.name === name && hasNone(entry.matcher))) throw new Error(`on("${name}") is registered twice without a matcher`)
      this.hooks.push({ name, matcher, hook: b ?? a })
    })
    if (this.how.isMute) return
    this.session = this.resumed ?? this.option('--session-id')
    this.fire('ui.render', { props: { view: {}, hasSurvey: false } })
    const greet = () => this.greet(this.resumed === undefined ? 'startup' : 'resume')
    if (this.how.greets === undefined) await greet()
    else this.meanwhile = greet
    const known = this.hooks.length
    await this.fire('session.start', { cwd: '/work' })
    await this.greeted
    const late = this.how.hasNoGreeting ? [] : this.hooks.slice(known).filter(({ name }) => name === 'classic.SessionStart')
    for (const { hook } of late) this.notes.push(...(await hook(this.api, { source: 'startup' }, () => ({}))).additionalContext ?? [])
    this.isReady = true
  }

  /** The hooks of a start run: those of the settings on the command line, and around them the mod's. */
  async greet(source) {
    const { hooks } = JSON.parse(this.files.get('settings.json') ?? '{}')
    const said = []
    for (const hook of (hooks?.SessionStart ?? []).flatMap(({ hooks: list }) => list)) said.push(JSON.parse(await this.outputOf(hook)).hookSpecificOutput.additionalContext)
    const { additionalContext = [] } = this.how.hasNoGreeting ? {} : await this.fire('classic.SessionStart', { source }, async () => {
      if (this.how.greets === 'after') await this.registered
      return { additionalContext: said }
    })
    this.notes.push(...additionalContext)
  }

  /** What a command hook prints; no program is run for it. */
  outputOf(hook) { return printedBy(hook) }

  /** Raise an event of the mod API. A hook stands inside those that were added before it. */
  fire(name, event, core = () => ({})) {
    const hooks = this.over ? [] : this.hooks.filter(entry => entry.name === name
      && Object.entries(entry.matcher).every(([key, value]) => event[key] === undefined || [value].flat().includes(event[key])))
    const from = (at, given) => at === hooks.length ? core(given) : hooks[at].hook(this.api, given, next => from(at + 1, next))
    return from(0, event)
  }

  /** Write one line of the spool, late if this Claude Code is slow. The lines of one stream keep their order; the two streams do not wait for each other. */
  report(event, to = this.stdout) {
    const line = typeof event === 'string' ? event : `${JSON.stringify({ t: Date.now(), ...event })}\n`
    const late = this.how.lagMs + (this.how.lateness?.(line) ?? 0)
    if (late === Infinity) return
    to.late ??= []
    to.late.push({ line, at: Date.now() + late })
    if (to.late.length === 1) this.flush(to)
  }

  flush(to) {
    while (to.late.length > 0 && to.late[0].at <= Date.now()) {
      const { line } = to.late.shift()
      if (!this.over) to.write(line)
    }
    if (to.late.length > 0) setTimeout(() => { this.flush(to) }, Math.max(1, to.late[0].at - Date.now()))
  }

  get status() { return this.dialog !== undefined && !this.dialog.isHelpers ? 'waiting' : this.turn !== undefined || (this.how.isBusyWithAgents && this.agents.some(({ status }) => status === 'running')) ? 'busy' : 'idle' }
  /** Whether a key goes to the prompt box. */
  get hasKeyboard() {
    if (this.offer || this.viewed !== undefined) return false
    return this.dialog === undefined || this.box !== '' || this.how.isShared === true
  }

  api = {
    process: {
      open: async () => ({ token: 1 }),
      send: async ({ text }) => { this.report(text) },
      spawn: () => this.lines,
    },
    prompt: {
      read: async () => {
        await this.takeTime()
        return { text: this.box, cursor: this.box.length }
      },
      fill: async ({ text }) => {
        await this.takeTime()
        if (this.dialog !== undefined && !this.how.isOpen) return { isFilled: false, refusal: 'dialog' }
        this.box = text
        this.onFill?.(plain(text))
        return { isFilled: true, text }
      },
      submit: async ({ text }) => {
        if (this.isStopped) return { drop: 'the session was stopped and nobody has sent input since' }
        while (this.dialog !== undefined) await this.dialog.closed
        await this.take(text, 'plugin')
        return {}
      },
    },
    session: {
      id: async () => this.session,
      model: async () => 'claude-haiku-5-5',
      version: async () => ({ version: this.how.version }),
      info: async () => ({ state: { status: this.status } }),
    },
    command: { list: async () => [{ name: 'config', source: 'builtin' }, { name: 'mine', source: 'user' }] },
    agent: { list: async () => this.agents },
    tool: {
      register: async (spec) => {
        const over = Promise.withResolvers()
        this.registered = over.promise
        this.greeted = this.meanwhile?.()
        if (this.how.greets === 'during') await this.greeted
        setImmediate(over.resolve)
        if (this.how.hasNoTools) throw new Error('$.tool.register is not available')
        this.tools.set(`mcp__voice-bridge__${spec.name}`, spec)
        return { tool: `mcp__voice-bridge__${spec.name}` }
      },
      call: async ({ task_id: task }) => {
        const isShell = [...this.background, ...this.stray].some(({ id }) => id === task)
        this.background = this.background.filter(({ id }) => id !== task)
        this.stray = this.stray.filter(({ id }) => id !== task)
        this.agents = this.agents.map(agent => agent.id === task ? { ...agent, status: 'killed' } : agent)
        // The notice would wake Claude, unless the mod drops it.
        void this.take(`<task-notification>\n<task-id>${task}</task-id>\n</task-notification>`, 'task-notification')
        return isShell ? { result: { task_id: task } } : {}
      },
    },
    turn: {
      abort: async ({ turnId }) => {
        if (this.turn?.id !== turnId) return
        if (this.turn.shell !== undefined) this.stray.push({ id: `stray${turnId}`, type: 'shell', status: 'running', description: this.turn.shell })
        this.finish('', 'aborted')
      },
    },
  }

  /** The prompt box of a slow machine. */
  async takeTime() { if (this.how.boxMs !== undefined) await sleep(this.how.boxMs) }

  // ---- prompts and turns ----

  /** Take a prompt: start its turn, or queue it. */
  async take(text, kind) {
    if (this.how.isBusyFirst && this.turn === undefined && this.dialog === undefined) {
      this.toldStatus = 'busy'
      void this.fire('session.state', { status: 'busy' })
    }
    const { drop } = await this.fire('prompt.submit', { text, origin: { kind }, turnId: this.turn?.id }) ?? {}
    if (drop !== undefined) return
    if (kind === 'composer') this.isStopped = false
    const words = plain(text)
    this.sent.set(words, text)
    if (this.turn !== undefined) this.queue.push(words)
    else this.begin(words)
  }

  begin(text, sent = this.sent.get(text) ?? text) {
    count += 1
    this.turn = { id: `turn${count}`, text }
    this.ran.push(text)
    this.tellState()
    void this.fire('turn.start', { turnId: this.turn.id, text: sent })
    const answer = this.how.answer?.(text, this)
    if (answer !== undefined) setImmediate(() => { if (this.turn?.text === text && this.dialog === undefined) this.finish(answer) })
  }

  tellState() {
    if (this.toldStatus === this.status) return
    this.toldStatus = this.status
    const { status } = this
    const tell = () => { void this.fire('session.state', { status, waitingFor: status === 'waiting' ? 'permission prompt' : undefined }) }
    if (status === 'waiting' && this.how.waitingLateMs !== undefined) setTimeout(tell, this.how.waitingLateMs)
    else tell()
  }

  /** End the running turn. A stop hook runs only at an end that nobody forced. */
  finish(answer, reason = 'answer') {
    const { id } = this.turn
    if (reason === 'answer') {
      this.background.push(...this.stray.splice(0))
      void this.fire('classic.Stop', { background_tasks: this.background })
    }
    this.turn = undefined
    void this.fire('turn.complete', { turnId: id, reason, answer })
    this.tellState()
    const next = this.queue.splice(0)
    if (next.length > 0) this.begin(next.join('\n'), next.map(text => this.sent.get(text) ?? text).join('\n'))
  }

  /** Claude writes something before a call. */
  async says(text) {
    const stream = this.fire('turn.step', { turnId: this.turn.id }, async function* () {
      yield { kind: 'text', text }
      return { usage: { model: 'claude-haiku-5-5' } }
    })
    for await (const _ of stream) { /* The reader of the stream is what drives the hook. */ }
  }

  /** Claude, or an agent, runs a tool that needs no permission. */
  async tool(tool, input, result = {}, agentId = undefined) {
    if (tool === 'Bash' && input.run_in_background) {
      const id = `bg${this.background.length}`
      this.background.push({ id, type: 'shell', status: 'running', description: input.command })
      result.result = { backgroundTaskId: id }
    }
    await this.fire('tool.call', { tool, tool_use_id: `call${count += 1}`, agentId, ...input }, async () => ({ text: '', ...result }))
  }

  /** Claude, or an agent, calls the tool that has something told. Gives the result it reads, or why it was refused. */
  async tells(input, agentId = undefined) {
    const tool = 'mcp__voice-bridge__tell_user'
    const { result, deny } = await this.fire('tool.call', { tool, tool_use_id: `call${count += 1}`, agentId, ...input }, async () => {
      this.checked.push(tool)
      return { deny: 'no hook answered this call' }
    })
    return deny === undefined ? { result } : { deny }
  }

  /** Whether a loop's model is shown a tool; an agent's, when one is named. */
  async isOffered(tool, agentId = undefined) {
    return this.tools.has(tool) && (await this.fire('tool.offer', { tool, agentId }, async () => ({ isOffered: true }))).isOffered
  }

  /** Claude runs a shell command that goes on until the turn is ended. */
  shell(command) {
    this.turn.shell = command
    void this.fire('tool.call', { tool: 'Bash', tool_use_id: `call${count += 1}`, command }, () => new Promise(() => {}))
  }

  /** An agent begins, and reports later. */
  async agent(id, description) {
    this.agents.push({ id, status: 'running' })
    await this.fire('agent.spawn', { description, subagentType: 'general-purpose', prompt: `do ${description}` }, async () => ({ agentId: id, model: 'claude-haiku-5-5' }))
  }

  async agentReports(id, text, status = 'completed') {
    this.agents = this.agents.map(agent => agent.id === id ? { ...agent, status } : agent)
    await this.fire('turn.complete', { turnId: `of-${id}`, agentId: id, reason: 'answer', answer: text })
    await this.fire('agent.report', { agentId: id, status, text })
    if (this.how.isBusyWithAgents) this.tellState()
  }

  /** Show an agent's transcript, or the main view again. */
  view(agentId) {
    this.viewed = agentId
    this.fire('ui.render', { props: { view: { agentId }, hasSurvey: false } })
  }

  // ---- permissions ----

  /**
   * A command needs a permission: the dialog opens and its hook begins to wait.
   * @returns the request's id.
   */
  permission(command, { agentId, tool = 'Bash', input = { command } } = {}) {
    count += 1
    const askId = `17979.${count}`
    const call = `call${count}`
    let close
    const closed = new Promise((resolve) => { close = resolve })
    this.dialog = { askId, command, tool, closed, isHelpers: agentId !== undefined }
    void this.fire('tool.call', { tool, tool_use_id: call, agentId, ...input }, () => new Promise((resolve) => {
      this.dialog.decided = (isAllowed) => {
        this.dialog = undefined
        this.tellState()
        close()
        resolve(isAllowed ? { text: 'ran' } : { deny: 'refused' })
      }
    }))
    this.tellState()
    this.waitingHooks ??= new Set()
    this.waitingHooks.add(askId)
    this.askHook(askId, { tool_name: tool, tool_input: input, ...(agentId === undefined ? {} : { agent_id: agentId }) })
    return askId
  }

  /** The hook of a request begins to wait, and says so. It is a process of its own, which takes a moment to start. */
  askHook(askId, request) { this.report({ t: Date.now() + 1, type: 'ask', askId, request }, this.stderr) }

  decide(isAllowed, by, decision = {}) {
    const { command, decided } = this.dialog
    this.decisions.push({ command, isAllowed, by, ...(decision.updatedInput === undefined ? {} : { input: decision.updatedInput }) })
    if (isAllowed) this.how.onRun?.(command, this)
    decided(isAllowed)
    if (decision.interrupt && this.turn !== undefined) {
      this.isStopped = true
      this.finish('')
    }
  }

  // ---- keys ----

  keys(data) {
    this.writes.push(data)
    for (const key of data.match(KEYS) ?? []) this.keysDone = this.keysDone.then(() => this.key(key))
  }

  async key(key) {
    if (this.over) return
    if (key === F12) {
      if (!this.hasKeyboard) return
      let isPassedOn = false
      await this.fire('ui.key', { component: 'Prompt', key: 'f12' }, () => { isPassedOn = true; return {} })
      if (!isPassedOn) this.takenKeys += 1
      // What happens in the instant between the host's last look and its Enter.
      this.afterKeyCheck?.()
      return
    }
    if (key === ENTER) {
      if (this.offer) { this.offer = false; this.offerAnswers += 1 }
      else if (this.viewed !== undefined) this.agentMail.push(this.box)
      else if (this.dialog !== undefined && (this.box === '' || this.how.isUnsafe)) this.decide(true, 'key')
      else if (this.box.trim() !== '' && !this.swallowsEnter) {
        const text = this.box
        this.box = ''
        await this.take(text, 'composer')
      }
      return
    }
    if (key === ESCAPE) {
      if (this.viewed !== undefined) await this.agentReports(this.viewed, '', 'stopped')
      else if (this.dialog !== undefined) this.decide(false, 'key', { interrupt: true })
      else if (this.turn !== undefined) {
        this.isStopped = true
        this.finish('', 'aborted')
      }
      return
    }
    if (key === UP) {
      if (this.box === '' && this.queue.length > 0) this.box = this.queue.splice(0).join('\n')
      return
    }
    if (key.length > 1) return
    if (this.dialog !== undefined && this.box === '' && !this.how.isShared) {
      if (key === '1') this.decide(true, 'key')
      return
    }
    this.box = key === '\u007f' ? this.box.slice(0, -1) : this.box + key
  }

  /** How often Enter was pressed. */
  get enters() { return this.writes.join('').split(ENTER).length - 1 }

  /** Wait until every key so far has been dealt with. */
  async quiet() {
    await this.keysDone
    await settle()
  }
}
