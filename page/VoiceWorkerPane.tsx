/**
 * The pane that shows the live voice session's background Claude Code at work,
 * with a box to type to it. It has two views, and the host decides between them:
 * a worker that runs in a terminal is shown on its own screen, and any other by
 * its log.
 *
 * Its bar says how the work stands, on which model it is done, with how many agents,
 * and what it is about, and has the button that stops it. The bar is one line whatever
 * is in it, because every row it took would be one off the screen under it.
 *
 * The screen (`VoiceTerminal.tsx`) names the agents itself. What one of them did
 * is a peek laid over part of it, opened from the badge in the bar and closed
 * with Escape or a press beside it; the screen stays as it is under it. The
 * keyboard gets into the screen and out of it with F6.
 *
 * The log is the tasks the worker was given, what it wrote, the tools it ran and
 * what they printed. Once it has started agents of its own, a list beside the log
 * names them and how long each has been running, and choosing one shows what that
 * agent did in its place.
 *
 * The session on its screen is the voice session's to start and end. What is typed in
 * the box goes straight to Claude Code, as a task or as the answer to its question,
 * whatever is on show: an agent takes no messages. The box is the same one in both
 * views, so nothing typed is lost between them. Permissions are settled over the pane
 * or on the screen.
 *
 * Out of view it stays mounted, with the screen, the text on it and the stream it comes
 * from.
 *
 * Everything in the list is text the model or a tool wrote. Claude's own text is
 * drawn as markdown (`markdown.tsx`), which shows raw HTML as text; the rest is plain
 * text.
 */

import { memo, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FocusEvent, KeyboardEvent, ReactElement, RefObject } from 'react'
import { useFollowEnd } from './follow-end.ts'
import { Markdown } from './markdown.tsx'
import { isRemotePage } from './remote-page.ts'
import { usePanel } from './shell.tsx'
import { getLiveVoice, readLiveAgent, stopLiveWork, subscribeLiveVoice } from './voice-live.ts'
import { followAgent, getAgentLog, getLiveAgents, showLiveAgent, subscribeLiveAgents } from './voice-live-agents.ts'
import type { AgentLog, AgentsView, LiveAgent, LiveAgentState } from './voice-live-agents.ts'
import { effortName, modelName } from './voice-live-host.ts'
import type { WorkerAsk, WorkerLogEntry, WorkerState, WorkerStatus } from './voice-live-host.ts'
import { Elapsed } from './VoiceElapsed.tsx'
import { useWorkerScreen, VoiceTerminal } from './VoiceTerminal.tsx'
import { closeWorkerLog, getWorkerLog, subscribeWorkerLog } from './voice-live-log.ts'
import { getWorkerMessage, sendWorkerMessage, subscribeWorkerMessage, writeWorkerMessage } from './voice-live-message.ts'

/** The `keyCode` browsers report for a key an input method has taken. */
const IME_KEY_CODE = 229

const WORKER_LABEL: Readonly<Record<WorkerState, string>> = {
  idle: 'Ready',
  working: 'Working',
  asking: 'Waiting for you',
  failed: 'Failed',
}

const AGENT_LABEL: Readonly<Record<LiveAgentState, string>> = {
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  left: 'Was running',
}

/**
 * One entry.
 * @param props.entry - the entry.
 * @param props.missing - how many entries before it are not in the list: too old to be kept, or never received.
 * @returns the row.
 */
const LogRow = memo(function LogRow({ entry, missing }: { entry: WorkerLogEntry; missing: number }): ReactElement {
  const { kind, text, detail } = entry
  // A task that names a question is an answer that was typed to it.
  const answered = kind === 'task' ? detail : ''
  return (
    <>
      {missing > 0 && (
        <div className="cc-work-gap">{missing === 1 ? '1 entry not shown' : `${missing} entries not shown`}</div>
      )}
      <div className="cc-work-row" data-kind={kind}>
        {kind === 'task' && <span className="cc-work-tag">{answered === '' ? 'Task' : 'Answer'}</span>}
        {answered !== '' && <span className="cc-work-question">{answered}</span>}
        {kind === 'text'
          ? <Markdown text={text} />
          : <span className="cc-work-text">{text}</span>}
        {kind !== 'task' && detail !== '' && <span className="cc-work-detail">{detail}</span>}
      </div>
    </>
  )
})

/**
 * Whether a voice session is about to start.
 * @returns whether one is.
 */
function useStarting(): boolean {
  return useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().phase === 'starting')
}

/**
 * What the pane says while there is nothing in it.
 * @param live - whether voice is on here.
 * @param starting - whether the next one is about to.
 * @param tasked - whether the worker is known to have been given a task, which a host that keeps a log would have logged.
 * @param chatOnly - whether what is said does not reach the worker.
 * @returns the sentence.
 */
function emptyText(live: boolean, starting: boolean, tasked: boolean, chatOnly: boolean): string {
  if (!live) return starting ? 'A new session is starting.' : 'Voice ended with nothing logged.'
  if (tasked) return 'The app’s server sends no work log. Restart the app to follow the work here.'
  return chatOnly
    ? 'Waiting for the first task. Type it below: while Chat only is on, Claude Code does not hear what you say.'
    : 'Waiting for the first task. Ask for some work, or type it below, and Claude Code’s steps appear here.'
}

/**
 * What an agent's view says besides its entries.
 * @param agent - the agent.
 * @param log - what was read of it.
 * @param live - whether voice is on here.
 * @returns the sentence, or '' when the entries say it all.
 */
function agentText(agent: LiveAgent, log: AgentLog, live: boolean): string {
  if (!log.read) return log.problem || (live ? 'Reading what this agent did…' : 'Voice ended before this agent’s steps were read.')
  // What it was asked for, and that it is over, are the host's own entries.
  if (log.entries.some(entry => entry.kind !== 'task' && entry.kind !== 'done')) return ''
  return agent.state === 'running' ? 'No steps from this agent yet.' : 'Claude Code passed on no steps from this agent.'
}

/**
 * What a message typed now does to the requests that are pending.
 * @param asks - the pending requests, oldest first.
 * @param onScreen - whether Claude Code's own screen, which asks as well, is on show.
 * @returns one sentence for a question, one for a permission, or neither.
 */
function pendingHints(asks: readonly WorkerAsk[], onScreen: boolean): string[] {
  const question = asks.find(ask => ask.kind === 'question')
  const hints: string[] = []
  if (question !== undefined) hints.push(`Your message answers: ${question.detail === '' ? question.title : question.detail}`)
  if (asks.some(ask => ask.kind === 'permission')) {
    const waits = `The permission waits for Allow or Deny ${isRemotePage() ? 'under Chat' : 'above'}${onScreen ? ', or for your answer in the terminal' : ''}.`
    hints.push(question === undefined
      ? `${waits} A message goes in as a task and does not decide it.`
      : `${waits} A message does not decide it.`)
  }
  return hints
}

interface MessageBoxProps {
  /** Whether voice is on here, without which a message does not reach the worker. */
  live: boolean
  /** Whether what an agent did is on show above it. */
  agentShown: boolean
  /** Whether Claude Code's own screen is above it. */
  onScreen: boolean
  boxRef: RefObject<HTMLTextAreaElement>
  /** Put the keyboard into that screen. */
  onLeave: () => void
}

/**
 * The box to type to Claude Code in. Under the screen it is one line, because every
 * row taken off the screen would redraw the program in it. What is worth knowing before
 * typing is then in the empty box; what has to be seen for as long as it holds, and what
 * a longer message needs, is laid over the end of the screen.
 * @param props - what is above it, and how the keyboard gets there.
 * @returns the box, its buttons and what is worth knowing before sending.
 */
function MessageBox({ live, agentShown, onScreen, boxRef, onLeave }: MessageBoxProps): ReactElement {
  const { text, sending, problem } = useSyncExternalStore(subscribeWorkerMessage, getWorkerMessage)
  const { worker, asks } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice).view
  const hintsId = useId()
  const held = live ? worker?.held?.reason ?? '' : ''
  const pending = pendingHints(asks, onScreen)
  const starting = useStarting()
  const notAgent = agentShown ? ['A message goes to the main Claude Code, not this agent.'] : []
  const hints = live
    ? [...held === '' ? [] : [held], ...notAgent, ...pending]
    : starting ? [] : ['Voice has ended. Start a voice session to type to Claude Code.']
  /** The most pressing of them, for which there is one line at most under the screen. */
  const line = held || pending.join(' ') || notAgent[0] || ''
  // In an empty box it is where the eye is. Over the end of the screen it would hide what Claude Code itself asks there.
  const inBox = onScreen && line !== '' && held === '' && text === ''
  // A message that was not sent has the line first.
  const shownHints = !onScreen ? hints : problem === '' && line !== '' && !inBox ? [line] : []
  const invitation = isRemotePage() ? 'Type a task for Claude Code' : onScreen
    ? 'Type a task for Claude Code. F6 moves between this box and the terminal'
    : `Type to ${agentShown ? 'the main ' : ''}Claude Code. Enter sends, Shift+Enter starts a new line.`

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Every key is the box's own: the page's shortcuts listen further up. That
    // includes Escape, which leaves the text as it is.
    event.stopPropagation()
    if (onScreen && event.key === 'Escape' && agentShown) showLiveAgent('')
    if (onScreen && event.key === 'F6') {
      event.preventDefault()
      onLeave()
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    // Enter picks a candidate while an input method is composing. Some browsers
    // report only the key code for the press that ends it.
    // oxlint-disable-next-line typescript/no-deprecated
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === IME_KEY_CODE) return
    event.preventDefault()
    if (!event.repeat) void sendWorkerMessage()
  }

  return (
    <div className="cc-work-type">
      <div className="cc-work-hints" id={hintsId}>
        {inBox && <span className="cc-work-unseen">{line}</span>}
        {shownHints.map(hint => hint === held
          ? <span key={hint} className="cc-work-hint cc-work-held" role="status" title={hint}>{hint}</span>
          : <span key={hint} className="cc-work-hint" title={hint}>{hint}</span>)}
      </div>
      {problem !== '' && <span className="cc-work-problem" role="alert" title={problem}>{`Not sent: ${problem}`}</span>}
      <div className="cc-work-line">
        <textarea
          ref={boxRef}
          className="cc-work-box"
          rows={onScreen ? 1 : 2}
          aria-label="Message Claude Code"
          aria-describedby={hintsId}
          placeholder={!live ? '' : inBox ? line : invitation}
          disabled={!live}
          value={text}
          onChange={(event) => { writeWorkerMessage(event.currentTarget.value) }}
          onKeyDown={onKeyDown}
        />
        <span className="cc-work-line-btns">
          <button
            type="button"
            className="cc-action"
            disabled={!live || sending || text.trim() === ''}
            onClick={() => {
              void sendWorkerMessage()
              // The button goes dead with the box empty, and would take the focus with it.
              boxRef.current?.focus()
            }}
          >
            {sending ? 'Sending…' : 'Send'}
          </button>
        </span>
      </div>
    </div>
  )
}

/**
 * One log, which stays at its end until the reader scrolls away from it.
 * @param props.label - what the list is called.
 * @param props.entries - its entries, oldest first.
 * @param props.note - what is to be said under them, or in their place; '' for nothing.
 * @returns the list, and the button back to its end while the reader is not there.
 */
function LogList({ label, entries, note }: { label: string; entries: readonly WorkerLogEntry[]; note: string }): ReactElement {
  const { ref, onScroll, behind, toEnd } = useFollowEnd<HTMLDivElement>(entries, note)
  return (
    <div className="cc-work-out">
      {/* Not announced as it grows: the voice already says what matters. */}
      <div className="cc-work-list" role="log" aria-live="off" aria-label={label} tabIndex={0} ref={ref} onScroll={onScroll}>
        {entries.map((entry, at) => (
          <LogRow key={entry.id} entry={entry} missing={entry.id - (entries[at - 1]?.id ?? 0) - 1} />
        ))}
        {note !== '' && <div className="cc-work-empty">{note}</div>}
      </div>
      {behind && (
        <button type="button" className="cc-term-jump" title="Scroll to the newest entry" onClick={toEnd}>
          {'\u25BE Newest'}
        </button>
      )}
    </div>
  )
}

/**
 * The worker's own log.
 * @param props.live - whether voice is on here.
 * @returns the log.
 */
function MainLog({ live }: { live: boolean }): ReactElement {
  const entries = useSyncExternalStore(subscribeWorkerLog, () => getWorkerLog().entries)
  const tasked = useSyncExternalStore(subscribeLiveVoice, () => (getLiveVoice().view.worker?.task ?? '') !== '')
  const chatOnly = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.chatOnly === true)
  const starting = useStarting()
  return <LogList label="Work log" entries={entries} note={entries.length === 0 ? emptyText(live, starting, tasked, chatOnly) : ''} />
}

/**
 * What one agent did. It is read from the host while the pane is on show:
 * again and again for as long as the agent runs, and once more when it ends.
 * @param props.agent - the agent.
 * @param props.live - whether voice is on here, without which the host's log cannot be read.
 * @param props.off - whether the pane is out of view.
 * @returns the log, under the reason the last request failed.
 */
function AgentLogView({ agent, live, off }: { agent: LiveAgent; live: boolean; off: boolean }): ReactElement {
  const { id, state } = agent
  const log = useSyncExternalStore(subscribeLiveAgents, () => getAgentLog(id))
  const following = usePanel() === 'voice' && live && !off
  const running = state === 'running'
  useEffect(() => {
    if (!following) return
    return followAgent(id, (after, signal) => readLiveAgent(id, after, signal))
    // `running` starts it again when the agent ends, for its last entries, and when it is continued.
  }, [id, following, running])
  return (
    <>
      {log.read && log.problem !== '' && <span className="cc-work-problem" role="status">{log.problem}</span>}
      <LogList label={`Work log of the agent: ${agent.description}`} entries={log.entries} note={agentText(agent, log, live)} />
    </>
  )
}

/**
 * Whose log is on show, and the buttons that change it: the worker, then each of
 * its agents.
 * @param props.view - the agents.
 * @param props.main - whether the worker is one of them, which it is not where its own screen is the way back to it.
 * @returns the list.
 */
function AgentList({ view, main }: { view: AgentsView; main: boolean }): ReactElement {
  const { agents, moreRunning, moreEnded, chosen } = view
  const listRef = useRef<HTMLElement | null>(null)

  // The badges choose one too, which can be out of view in a list this short.
  useLayoutEffect(() => {
    const list = listRef.current
    const current = list?.querySelector('[aria-current]')
    if (list === null || current == null) return
    const [box, row] = [list.getBoundingClientRect(), current.getBoundingClientRect()]
    if (row.top < box.top) list.scrollTop -= box.top - row.top
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom
  }, [chosen])

  return (
    <nav className="cc-work-agents" aria-label={main ? 'Claude Code and its agents' : 'Agents'} ref={listRef}>
      <ul>
        {main && (
          <li>
            <button type="button" aria-current={chosen === '' ? 'true' : undefined} onClick={() => { showLiveAgent('') }}>
              <span className="cc-work-agent">Main</span>
            </button>
          </li>
        )}
        {agents.map(({ id, state, description, type, model, startedAt, endedAt }) => (
          <li key={id}>
            <button
              type="button"
              title={description}
              aria-current={chosen === id ? 'true' : undefined}
              onClick={() => { showLiveAgent(id) }}
            >
              <span className="cc-term-chip" data-agent={state}>{AGENT_LABEL[state]}</span>
              <span className="cc-work-agent">{description}</span>
              {startedAt !== undefined && <Elapsed from={startedAt} to={endedAt} />}
              <span className="cc-work-agent-kind">{[type, modelName(model)].filter(part => part !== '').join(' \u00B7 ')}</span>
            </button>
          </li>
        ))}
        {moreRunning > 0 && <li className="cc-work-agents-more">{`and ${moreRunning} more running`}</li>}
        {moreEnded > 0 && (
          <li className="cc-work-agents-more">{moreEnded === 1 ? '1 earlier one not kept' : `${moreEnded} earlier ones not kept`}</li>
        )}
      </ul>
    </nav>
  )
}

/**
 * What one agent did, over the part of the screen that has the room, for as long
 * as it is wanted.
 * @param props.view - the agents.
 * @param props.agent - the one on show.
 * @param props.live - whether voice is on here.
 * @param props.off - whether the pane is out of view.
 * @returns the peek.
 */
function AgentPeek({ view, agent, live, off }: { view: AgentsView; agent: LiveAgent; live: boolean; off: boolean }): ReactElement {
  const open = usePanel() === 'voice' && !off

  useEffect(() => {
    if (!open) return
    // On the window, for wherever the keyboard is. What has its own use for Escape
    // stops it: the terminal, the voice settings, and the message box, which closes the peek itself.
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') showLiveAgent('')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [open])

  return (
    <>
      <div className="cc-work-scrim" onClick={() => { showLiveAgent('') }} />
      <section className="cc-work-peek" aria-label={`Agent: ${agent.description}`}>
        <div className="cc-work-peek-head">
          <AgentList view={view} main={false} />
          <button
            type="button"
            className="cc-term-close"
            title="Back to the terminal (Escape)"
            aria-label="Back to the terminal"
            onClick={() => { showLiveAgent('') }}
          >
            {'\u2715'}
          </button>
        </div>
        <div className="cc-work-view">
          <AgentLogView key={agent.id} agent={agent} live={live} off={off} />
        </div>
      </section>
    </>
  )
}

/**
 * The badge that counts the agents. While some run, it counts those and has the
 * time of the one that has been running longest. Once none does, it counts the
 * latest batch, and its time stands still at that of the batch, from the first
 * start to the last end. An older host tells neither times nor batches: then there
 * is no time, and all that are over are counted. A click shows the newest running
 * one, or the last one that ended; over Claude Code's own screen, a second click
 * puts it away again.
 * @param props.onScreen - whether that screen is what the pane shows.
 * @returns the badge, or null while the worker has started no agent.
 */
function AgentsBadge({ onScreen }: { onScreen: boolean }): ReactElement | null {
  const { agents, moreRunning, moreEnded, batch, chosen } = useSyncExternalStore(subscribeLiveAgents, getLiveAgents)
  const running = agents.filter(agent => agent.state === 'running')
  const count = running.length + moreRunning
  const shown = running.at(-1) ?? agents[0]
  if (shown === undefined) return null
  const total = count === 0 ? batch?.count ?? agents.length + moreEnded : count
  const [from, to] = count === 0 ? [batch?.startedAt, batch?.endedAt] : [running[0]?.startedAt]
  const peeking = onScreen && chosen !== ''
  return (
    <button
      type="button"
      className={count === 0 ? 'cc-term-chip cc-live-agents is-quiet' : 'cc-term-chip cc-live-agents'}
      title={peeking ? 'Back to the terminal' : count === 0 ? 'Show what the last agent to finish did' : 'Show what the newest agent is doing'}
      aria-expanded={onScreen ? peeking : undefined}
      onClick={() => { showLiveAgent(peeking ? '' : shown.id) }}
    >
      {`${total === 1 ? '1 agent' : `${total} agents`}${count === 0 ? ' done' : ''}`}
      {from !== undefined && <Elapsed from={from} to={to} lead={' \u00B7 '} />}
    </button>
  )
}

/**
 * What the pane's bar says of the work: how it stands, the model, how hard that thinks,
 * the agents, and what it is about and is doing now.
 * @param props.worker - the worker's last report.
 * @param props.onScreen - whether Claude Code's own screen is under it.
 * @param props.trouble - what is wrong with that screen, which comes before how the work stands; '' for nothing.
 * @returns the words, and the button that stops the work while there is any.
 */
function WorkBar({ worker, onScreen, trouble }: { worker: WorkerStatus | null; onScreen: boolean; trouble: string }): ReactElement {
  const state = worker?.state ?? 'idle'
  const model = worker?.model ?? ''
  const task = worker?.task ?? ''
  const activity = worker?.activity ?? ''
  return (
    <>
      <span className="cc-live-badges" role="group" aria-label="State of Claude Code">
        {trouble === ''
          ? <span className="cc-term-chip" data-worker={state}>{WORKER_LABEL[state]}</span>
          : <span className="cc-term-chip stale" role="status">{trouble}</span>}
        {model !== '' && <span className="cc-term-chip cc-live-model" title={model}>{modelName(model)}</span>}
        <AgentsBadge onScreen={onScreen} />
      </span>
      {worker?.effort !== undefined && (
        <span className="cc-live-effort" title="How hard Claude Code thinks about this task">{`${effortName(worker.effort)} effort`}</span>
      )}
      {task !== '' && <span className="cc-live-task" title={task}>{task}</span>}
      {activity !== '' && <span className="cc-live-activity cc-mono" title={activity}>{activity}</span>}
      {(state === 'working' || state === 'asking') && (
        <span className="cc-term-btns">
          <button
            type="button"
            className="cc-kill"
            title="Stop what Claude Code is doing; the voice session goes on"
            onClick={() => { void stopLiveWork() }}
          >
            Stop work
          </button>
        </span>
      )}
    </>
  )
}

/** The pane. */
function WorkerPane({ off }: { off: boolean }): ReactElement {
  const live = useSyncExternalStore(subscribeWorkerLog, () => getWorkerLog().live)
  const worker = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.worker)
  const starting = useStarting()
  const view = useSyncExternalStore(subscribeLiveAgents, getLiveAgents)
  const agent = view.agents.find(one => one.id === view.chosen)
  const { id: named, restarting } = useWorkerScreen()
  /** The last session the host named and then would not serve. */
  const [refused, setRefused] = useState<string | null>(null)
  const terminal = named === refused ? undefined : named
  const onScreen = terminal !== undefined
  const [reported, setTrouble] = useState('')
  const trouble = onScreen && restarting ? 'restarting\u2026' : reported
  const paneRef = useRef<HTMLElement | null>(null)
  const boxRef = useRef<HTMLTextAreaElement>(null)

  const toScreen = (): void => { paneRef.current?.querySelector<HTMLElement>('.cc-term-screen textarea')?.focus() }
  const toBox = (): void => { boxRef.current?.focus() }

  // The peek takes the keyboard, so that it can be scrolled with it, and gives it
  // back to the screen. A message being typed keeps it.
  const peeking = onScreen && agent !== undefined
  const peeked = useRef(false)
  useLayoutEffect(() => {
    if (peeking === peeked.current) return
    peeked.current = peeking
    if (document.activeElement instanceof HTMLTextAreaElement) return
    if (peeking) paneRef.current?.querySelector<HTMLElement>('.cc-work-peek .cc-work-list')?.focus()
    // On the phone that would bring up its keyboard.
    else if (!isRemotePage()) toScreen()
  }, [peeking])

  return (
    <section
      className="cc-work"
      aria-label={onScreen ? 'Claude Code terminal' : 'Claude Code work log'}
      data-terminal={onScreen || undefined}
      style={off ? { display: 'none' } : undefined}
      ref={paneRef}
    >
      <div className="cc-term-bar">
        <span className="cc-term-shell">Claude Code</span>
        {live
          ? <WorkBar worker={worker} onScreen={onScreen} trouble={trouble} />
          : (
            <>
              <span className="cc-term-chip">{starting ? 'starting\u2026' : 'voice ended'}</span>
              {!starting && (
                <span className="cc-term-btns">
                  <button type="button" className="cc-term-close" title="Close this log" aria-label="Close the work log" onClick={closeWorkerLog}>
                    {'\u2715'}
                  </button>
                </span>
              )}
            </>
          )}
      </div>
      {terminal === undefined
        ? (
          <div className="cc-work-body">
            {view.agents.length > 0 && <AgentList view={view} main />}
            <div className="cc-work-view">
              {/* A log of its own for each, so that every one opens at its end. */}
              {agent === undefined ? <MainLog live={live} /> : <AgentLogView key={agent.id} agent={agent} live={live} off={off} />}
            </div>
          </div>
        )
        : (
          <div
            className="cc-work-body"
            onFocus={(event: FocusEvent<HTMLDivElement>) => {
              // Going back to the screen by keyboard is done with the peek too.
              if (agent !== undefined && event.target instanceof HTMLTextAreaElement) showLiveAgent('')
            }}
          >
            <VoiceTerminal id={terminal} onTrouble={setTrouble} onRefused={setRefused} onLeave={toBox} off={off}>
              {agent !== undefined && <AgentPeek view={view} agent={agent} live={live} off={off} />}
            </VoiceTerminal>
          </div>
        )}
      <MessageBox live={live} agentShown={agent !== undefined} onScreen={onScreen} boxRef={boxRef} onLeave={toScreen} />
    </section>
  )
}

/**
 * The worker's pane. It follows its own stores, so the page around it is not drawn
 * again when the log moves or a message is typed.
 * @param props.off - whether it is out of view.
 * @returns the pane, or null while there is none.
 */
export function VoiceWorkerPane({ off = false }: { off?: boolean }): ReactElement | null {
  const open = useSyncExternalStore(subscribeWorkerLog, () => getWorkerLog().open)
  return open ? <WorkerPane off={off} /> : null
}
