/**
 * The voice agent's mod: it runs inside the Claude Code session the voice agent
 * shows in a terminal, reports what the session does, and carries out the
 * host's commands. `../../terminal-link.ts` is the other end.
 *
 * Events go to `events.jsonl` in the spool folder, one JSON object per line,
 * through one writer process that lives as long as the session. Commands arrive
 * as lines of `commands.jsonl`; each is answered by a `cmd-done` event with the
 * command's id. Which programs write and read those files is the host's to say, because it
 * is not the same on Windows and in WSL. Permission requests take another way; see `ask.sh`, and
 * `ask.mjs` for Windows.
 *
 * Nothing here presses a key or answers a dialog. The prompt box is only read
 * and filled, and Claude Code itself refuses a fill while a dialog has the keys.
 *
 * ## The user's draft
 *
 * `load` puts a task into the prompt box and keeps what the user had typed
 * there; `restore` puts it back. A restore that is refused, because a dialog has
 * opened, keeps the draft for the next one, and what the user has typed by then
 * is put behind it.
 *
 * ## Effort
 *
 * A task may come with the effort Claude is to work at. It holds from the moment
 * that task is sent off, for every step of Claude's own and for those of the
 * sub-agents that would take the session's effort, until another task or a prompt
 * of the user's own begins new work. Each request is given it on its way out
 * (`turn.step`), so nothing is typed, nothing is restarted, and no setting is
 * written: `/effort` would save the level as the user's default for new sessions.
 *
 * ## Telling the user at once
 *
 * Text that Claude writes before a tool call does not arrive once it is longer than
 * about 200 characters: Claude Code 2.1.358 hands on a summary of it, as thinking.
 * So Claude gets a tool, `tell_user`, whose input arrives word for word. A call is
 * answered here at `tool.call`, ahead of every permission check: it only writes a
 * line for the host. That holds for this one tool. Its schema is in the prompt from
 * the first turn, also of a conversation that was begun without it, and it is
 * Claude's own: sub-agents do not get it, and are refused if one calls it.
 *
 * The hook that gives Claude the standing note (`../../worker-note.ts`) runs before
 * a tool can be registered, or while it is. So that note is held back until it is
 * known whether the tool is there, and given in the wording that fits.
 */

// Written beside this file by the host when it copies the mod into the spool folder. An older host writes no `notes`,
// and does not know what the tool sends, so with that one there is no tool.
import * as host from './spool.js'

/** The key the host presses to ask who has the keyboard; `../../terminal-sender.ts` writes it. */
const KEY_CHECK = 'f12'
/** What stands in the prompt box for something pasted. Claude Code forgets the content behind it once another text is sent. */
const CHIP = /\[(?:Pasted text|Image|\.\.\.Truncated text) #\d+/
/** Longest string passed on inside a tool's input. */
const FIELD_CAP = 8000
/** Longest tool output passed on. */
const OUTPUT_CAP = 4000
/** Longest answer or report passed on. */
const ANSWER_CAP = 60_000
/** Longest text the tool takes; the host passes on no more of a report. A longer one is refused, never cut. */
const TELL_CAP = 3000
/** What Claude calls `TELL`. */
const TELL_NAME = 'mcp__voice-bridge__tell_user'
const TELL = {
  name: 'tell_user',
  title: 'Tell the user',
  description: 'Has the voice assistant say something to the user right away, while you work on.',
  inputSchema: {
    type: 'object',
    properties: {
      task: { type: 'integer', description: 'The N of the [voice task N] it is about: for an answer, that of the message with the question. Leave it out when it is about none.' },
      text: { type: 'string', description: 'A few short sentences in plain spoken words, without paths, code or task numbers. Of a list the user asked for, every item, as sentences.' },
      done: { type: 'boolean', description: 'true for the answer to a question and for the result of a job, which end that task; false for news of a job that goes on.' },
    },
    required: ['text', 'done'],
  },
  isDeferred: false,
}

/** The writer's token; lines made before it is open wait in `early`. */
let out = null
const early = []
/** Background tasks the host stopped. */
const stopped = new Set()
/** The sub-agent whose transcript is on screen; its message box then takes the keys. */
let viewed
/** Whether Claude Code says which transcript is on screen at all. */
let isViewKnown = false
/** Whether one of Claude Code's own short questions stands above the prompt box. */
let isSurveyOpen
/** The task in the prompt box, as the box shows it, until it is sent or taken out. */
let loaded = null
/** The effort that task asks for. */
let loadedEffort = ''
/** The user's half-typed text that made room for it. */
let draft = null
/** The effort of the work Claude has now; '' for the session's own. */
let effort = ''
/** The session's own effort, as the last step of Claude's came with it. */
let ownEffort
/** Whether a sub-agent takes the session's effort, by its id. */
const inherits = new Map()
/** The end of the last command that used the prompt box. */
let boxed = Promise.resolve()
/** Whether Claude Code has taken the tool; undefined until it has answered. */
let canTell
/** The standing note is held back until that is known. */
let isNoteDue = false

/** Write a line for the host; false when it could not be written. */
async function emit($, type, data) {
  const line = JSON.stringify({ t: Date.now(), type, ...data }) + '\n'
  if (out === null) {
    early.push(line)
    return true
  }
  // A failed write means the writer is gone; the host notices by its unanswered commands.
  return $.process.send({ token: out, text: line }).then(() => true, () => false)
}

/** Shorten text by its middle, because both ends of an output matter. */
function clip(value, max) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  if (text.length <= max) return text
  const head = Math.ceil(max * 0.6)
  return `${text.slice(0, head)}\n[...]\n${text.slice(head - max)}`
}

/** A tool's input with its long strings and lists shortened. */
function trim(value, depth = 0) {
  if (typeof value === 'string') return value.length > FIELD_CAP ? `${value.slice(0, FIELD_CAP)}…` : value
  if (value === null || typeof value !== 'object') return value
  if (depth > 5) return '…'
  if (Array.isArray(value)) return value.slice(0, 50).map(item => trim(item, depth + 1))
  return Object.fromEntries(Object.entries(value).slice(0, 50).map(([key, item]) => [key, trim(item, depth + 1)]))
}

async function load($, text, asked) {
  if (viewed !== undefined) return { isFilled: false, refusal: 'agent-open' }
  const before = await $.prompt.read()
  if (CHIP.test(before.text)) return { isFilled: false, refusal: 'draft-has-paste' }
  const filled = await $.prompt.fill({ text })
  if (!filled.isFilled) return { isFilled: false, refusal: filled.refusal ?? 'unknown' }
  const typed = loaded !== null && before.text.startsWith(loaded) ? before.text.slice(loaded.length) : before.text
  if (draft === null) draft = { text: typed, cursor: Math.min(before.cursor, typed.length) }
  else draft = { text: draft.text + typed, cursor: draft.cursor }
  loaded = filled.text
  loadedEffort = asked ?? ''
  // Read again: a key that was under way when the box was filled is in it now.
  const now = await $.prompt.read()
  const { state } = await $.session.info()
  return { isFilled: true, isIntact: now.text === filled.text, text: now.text, status: state?.status, isDialogOpen: state?.status === 'waiting', agentId: viewed ?? null }
}

async function restore($, isSent) {
  const now = await $.prompt.read()
  const typed = !isSent && loaded !== null && now.text.startsWith(loaded) ? now.text.slice(loaded.length) : now.text
  const kept = draft ?? { text: '', cursor: 0 }
  const text = kept.text + (isSent || loaded === null ? now.text : typed)
  if (text !== now.text) {
    const filled = await $.prompt.fill({ text, cursor: text.length === kept.text.length ? kept.cursor : text.length })
    if (!filled.isFilled) return { isRestored: false, refusal: filled.refusal ?? 'unknown' }
  }
  loaded = null
  draft = null
  return { isRestored: true, text }
}

/** Hand a prompt over without the prompt box. Its effort is set before, because its turn can begin before this is answered. */
async function submit($, text, asked) {
  const before = effort
  effort = asked ?? ''
  const result = await $.prompt.submit({ text, asUser: true, wait: false })
  if (result?.drop !== undefined) effort = before
  return result
}

/** Whether the prompt box has just sent the task that `load` put there. */
function isLoaded(text) {
  const [sent, task] = [text, loaded ?? ''].map(value => value.replaceAll('\r\n', '\n').trim())
  return task !== '' && sent === task
}

/** The effort a step is to run at: its own, unless the work under way has another that applies to it. */
async function effortOf($, e) {
  if (e.agentId === undefined) ownEffort = e.effort
  // A model that takes no effort names none.
  if (effort === '' || e.effort === undefined) return e.effort
  if (e.agentId === undefined) return effort
  if (e.effort !== ownEffort) return e.effort
  if (!inherits.has(e.agentId)) {
    const agent = (await $.agent.list().catch(() => [])).find(({ id }) => id === e.agentId)
    inherits.set(e.agentId, agent !== undefined && agent.effort === undefined)
  }
  return inherits.get(e.agentId) ? effort : e.effort
}

async function run($, c) {
  switch (c.op) {
    case 'ping': return {}
    case 'read': return { ...await $.prompt.read(), agentId: viewed ?? null }
    case 'load': return load($, c.text, c.effort)
    case 'put': return (await $.prompt.read()).text === '' ? $.prompt.fill({ text: c.text }) : { isFilled: false, refusal: 'not-empty' }
    case 'clear': return $.prompt.fill({ text: '' })
    case 'restore': return restore($, c.isSent === true)
    case 'submit': return submit($, c.text, c.effort)
    case 'command': return { source: (await $.command.list()).find(command => command.name === c.name)?.source ?? null }
    case 'agents': return { agents: (await $.agent.list()).map(({ id, status }) => ({ id, status })) }
    case 'stop-task':
      stopped.add(c.task)
      return $.tool.call({ tool: 'TaskStop', task_id: c.task })
    case 'abort': return $.turn.abort({ turnId: c.turnId })
    default: return { error: `unknown command ${String(c.op)}` }
  }
}

/**
 * Commands that use the prompt box wait for one another, because each reads it
 * before it fills it. The others do not wait: a `submit` made under a dialog
 * is only over when that is closed.
 */
const BOX_OPS = new Set(['read', 'load', 'put', 'clear', 'restore'])

function inTurn($, c) {
  if (!BOX_OPS.has(c.op)) return run($, c)
  const result = boxed.then(() => run($, c))
  boxed = result.catch(() => {})
  return result
}

async function listen($) {
  let rest = ''
  // From the first line: a command written before this process runs must not be missed.
  for await (const { stream, text } of $.process.spawn({ argv: host.reader })) {
    if (stream !== 'stdout') continue
    rest += text
    const lines = rest.split('\n')
    rest = lines.pop()
    for (const line of lines) {
      let c
      try { c = JSON.parse(line) } catch { continue }
      void inTurn($, c).then(
        result => emit($, 'cmd-done', { id: c.id, result }),
        error => emit($, 'cmd-done', { id: c.id, result: { error: String(error?.message ?? error) } }),
      )
    }
  }
}

/** Have Claude Code take the tool. One that cannot goes on without it. */
async function offerTell($, on) {
  if (host.notes === undefined) {
    canTell = false
    return
  }
  try {
    await $.tool.register(TELL)
    canTell = true
    on('tool.offer', { tool: TELL_NAME }, (_, e, next) => e.agentId === undefined ? next(e) : { isOffered: false })
  } catch (error) {
    // Only now: in a terminal the hook of the note runs meanwhile, and would take it for the answer.
    canTell ??= false
    emit($, 'tell-missing', { canTell, error: String(error?.message ?? error) })
  }
}

/** Carry out a call of the tool. */
async function tell($, { task, text, done }) {
  const words = typeof text === 'string' ? text.trim() : ''
  if (words === '') return { deny: 'Nothing was told, because the text is empty.' }
  if (words.length > TELL_CAP) return { deny: `Nothing was told: the text has ${words.length} characters, and at most ${TELL_CAP} are taken. A few short sentences are enough.` }
  const isWritten = await emit($, 'tell', { task: Number(task ?? NaN), text: words, isDone: done === true || done === 'true' })
  // Without the reason Claude sums it all up once more at the end, and the user hears it twice.
  return isWritten ? { result: 'Told. The text that ends your turn is told as well, so leave out of it what was told already, in other words too. If nothing new is left, write only: Told.' } : { deny: 'It could not be passed on. Write it at the end of your turn instead.' }
}

/** The standing note as it is given, in the place of the one from the hook. */
function giveNote($) {
  isNoteDue = false
  emit($, 'note', { canTell })
  return canTell ? host.notes.tell : host.notes.plain
}

export function register(on) {
  on('classic.SessionStart', async ($, e, next) => {
    const result = await next(e)
    const notes = result.additionalContext ?? []
    if (host.notes === undefined || !notes.includes(host.notes.plain)) return result
    isNoteDue = canTell === undefined
    return { ...result, additionalContext: notes.flatMap(note => note !== host.notes.plain ? [note] : isNoteDue ? [] : [giveNote($)]) }
  })
  on('session.start', async ($, e, next) => {
    const writer = await $.process.open({ argv: host.writer })
    out = writer.token
    for (const line of early.splice(0)) await $.process.send({ token: out, text: line })
    void listen($).catch(error => emit($, 'listen-ended', { error: String(error) }))
    await offerTell($, on)
    // A hook on this event that is added here hears the start that has just been, before the first turn. Claude Code
    // takes a second hook on one event only with a matcher; these are the starts a process can have.
    on('classic.SessionStart', { source: ['startup', 'resume', 'fork'] }, async (_, start, pass) => {
      const result = await pass(start)
      return isNoteDue ? { ...result, additionalContext: [...result.additionalContext ?? [], giveNote($)] } : result
    })
    const started = await next(e)
    emit($, 'session.start', { id: await $.session.id(), model: await $.session.model(), version: (await $.session.version()).version, cwd: e.cwd })
    return started
  })
  // Drawn above the prompt box whichever transcript is on screen, so it hears every change of it. It draws nothing itself.
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    const { view, hasSurvey } = e.props ?? {}
    if (view?.agentId !== viewed || hasSurvey !== isSurveyOpen || (view !== undefined && !isViewKnown)) {
      viewed = view?.agentId
      isSurveyOpen = hasSurvey
      isViewKnown = view !== undefined
      emit($, 'view', { agentId: viewed ?? null, hasSurvey })
    }
    return next(e)
  })
  on('ui.key', { component: 'Prompt', key: KEY_CHECK }, async ($, e, next) => {
    const { text } = await $.prompt.read()
    const { state } = await $.session.info()
    emit($, 'key-check', { text, status: state?.status, agentId: viewed ?? null, hasSurvey: isSurveyOpen })
    // Passed on, though nothing uses it. After a key that is taken here Claude Code 2.1.356 leaves the keyboard with
    // the prompt box for about two seconds, and a dialog that opens by then ignores the user's Enter. Only when the
    // user has bound the key to something is it kept from doing that.
    return e.action === undefined ? next(e) : {}
  })
  on('session.end', async ($, e, next) => {
    emit($, 'session.end', { reason: e.reason })
    return next(e)
  })
  on('session.state', ($, e, next) => {
    emit($, 'session.state', { status: e.status, waitingFor: e.waitingFor })
    return next(e)
  })
  on('prompt.submit', async ($, e, next) => {
    // The notice about a task the host itself stopped would wake Claude for a turn nobody asked for.
    const task = /<task-id>([^<]+)<\/task-id>/.exec(e.text)?.[1]
    if (e.origin?.kind === 'task-notification' && stopped.has(task)) {
      emit($, 'notice-dropped', { task })
      return { drop: 'the user stopped this task' }
    }
    if (e.origin?.kind === 'composer') {
      if (isLoaded(e.text)) effort = loadedEffort
      // The user's own words begin work of their own at their session's effort. Those that join a running turn change nothing.
      else if (e.turnId === undefined) effort = ''
    }
    emit($, 'prompt.submit', { text: clip(e.text, ANSWER_CAP), origin: e.origin?.kind, turnId: e.turnId, command: e.command?.name })
    const result = await next(e)
    if (result.drop) emit($, 'prompt.dropped', { text: clip(e.text, ANSWER_CAP), drop: result.drop })
    return result
  })
  on('turn.start', async ($, e, next) => {
    emit($, 'turn.start', { turnId: e.turnId, agentId: e.agentId, text: clip(e.text, ANSWER_CAP), session: await $.session.id() })
    return next(e)
  })
  on('turn.step', async function* ($, e, next) {
    // Passed on in the order it is written: what Claude says before a tool call is reported before that call.
    let said = ''
    const say = () => {
      if (said.trim() !== '') emit($, 'said', { turnId: e.turnId, agentId: e.agentId, text: clip(said, ANSWER_CAP) })
      said = ''
    }
    const level = await effortOf($, e)
    const stream = next(level === e.effort ? e : { ...e, effort: level })
    let item = await stream.next()
    while (!item.done) {
      const chunk = item.value
      if (chunk.kind === 'text') said += chunk.text
      else if (chunk.kind === 'tool') say()
      yield chunk
      item = await stream.next()
    }
    say()
    emit($, 'turn.step', { turnId: e.turnId, agentId: e.agentId, model: item.value?.usage?.model, effort: level })
    return item.value
  })
  on('turn.complete', ($, e, next) => {
    emit($, 'turn.complete', { turnId: e.turnId, agentId: e.agentId, reason: e.reason, answer: clip(e.answer, ANSWER_CAP) })
    return next(e)
  })
  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    emit($, 'agent.spawned', {
      agentId: result.agentId ?? e.resume?.agentId, model: result.model, description: e.description, subagentType: e.subagentType,
      parentAgentId: e.parentAgentId, prompt: clip(e.prompt, FIELD_CAP), isResumed: e.resume !== undefined, deny: result.deny,
    })
    return result
  })
  on('agent.report', async ($, e, next) => {
    emit($, 'agent.report', { agentId: e.agentId, status: e.status, text: clip(e.text, ANSWER_CAP) })
    return next(e)
  })
  on('tool.call', async ($, e, next) => {
    const { tool, tool_use_id: id, agentId, ...input } = e
    const isTell = canTell && tool === TELL_NAME
    if (isTell && agentId === undefined) return tell($, input)
    emit($, 'tool.call', { id, agentId, tool, input: trim(input) })
    let result
    try {
      result = isTell ? { deny: 'Only the main conversation tells the user something. Put it into your report.' } : await next(e)
    } catch (error) {
      emit($, 'tool.done', { id, agentId, tool, isError: true, text: String(error?.message ?? error) })
      throw error
    }
    const task = result.result?.backgroundTaskId
    emit($, 'tool.done', {
      id, agentId, tool, isError: result.isError === true || result.deny !== undefined, text: clip(result.deny ?? result.text, OUTPUT_CAP),
      // The command goes on in the background, whoever sent it there.
      background: task === undefined ? undefined : { id: task, description: clip(input.description ?? input.command, 200) },
    })
    return result
  })
  on('classic.Stop', ($, e, next) => {
    // The mode as it is now: Claude Code does not say when it takes another one than it was started in.
    emit($, 'background', { mode: e.permission_mode, tasks: (e.background_tasks ?? []).map(({ id, type, status, description }) => ({ id, type, status, description: clip(description, 200) })) })
    return next(e)
  })
}
