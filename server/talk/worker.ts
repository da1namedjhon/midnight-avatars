/**
 * The background session that does the work, as `session.ts` sees it. Two kinds
 * exist, and the conversation cannot tell which one it has:
 *
 * - `terminal-worker.ts`: an interactive Claude Code in a terminal the user
 *   sees and can type into;
 * - `print-worker.ts`: `claude -p`, driven over its JSON protocol, with nothing
 *   on screen but the log.
 *
 * `worker-switch.ts` only chooses between these: it begins with the second
 * and goes over to the first once that is known to work.
 *
 * @module talk/worker
 */

import type { NewsItem, WorkerBrief } from './prompt.ts'
import type { SpokenRequest } from './spoken-request.ts'
import type { TaskEntry } from './task-record.ts'
import type { HelperLogView, HelpersView } from './worker-helpers.ts'
import type { WorkerLogKind } from './worker-log.ts'

/** The worker state sent to the client. */
export interface WorkerView extends HelpersView {
  state: 'idle' | 'working' | 'asking' | 'failed'
  /** The latest task, shortened. */
  task?: string
  /** The Claude Code session, for `claude --resume`. */
  sessionId?: string
  /** The directory the worker works in. `--resume` finds its session only from there. */
  cwd: string
  /** What it is doing now. */
  activity?: string
  /** The full name of the model the running process reported; absent until it has. */
  model?: string
  /** The effort of the work under way; absent at rest, and while it is Claude Code's own level and that is not known. */
  effort?: string
  /** The terminal it runs in, by its id in the table of `host/terminal.ts`; absent when there is none to show. */
  terminal?: { id: string }
  /** A task has not reached Claude Code, or was refused, and why; absent when there is none. */
  held?: { reason: string }
}

/** A piece of work for the worker. */
export interface WorkerTask {
  /** The complete instruction. */
  text: string
  /**
   * How hard to think about it, as a level of Claude Code. Empty names none: the
   * task then runs at the level of the work under way, or at Claude Code's own.
   */
  effort: string
  /** The user typed it on the page, so a command of Claude Code at its start is one. */
  isTyped?: true
  /** Its place in the record, once it has one: a worker that ended hands it on to the next. */
  entry?: TaskEntry
}

/** One request waiting for the user. */
export interface Ask {
  askId: string
  kind: 'permission' | 'question'
  title: string
  detail: string
  /** Option labels of a question. */
  options?: string[]
  /** A permission in the words in which it is announced; undefined for a question. */
  spoken?: SpokenRequest
  /** Epoch ms the request arrived. */
  openedAt: number
}

/** Takes something for a log. */
export type LogSink = (kind: WorkerLogKind, text: string, detail?: string) => void

/** What a worker tells the conversation. */
export interface WorkerCallbacks {
  /** The client-visible state changed. */
  onView: (view: WorkerView) => void
  /** A request arrived. */
  onAsk: (ask: Ask) => void
  /** A request was answered or withdrawn. */
  onAskClosed: (askId: string) => void
  /** Something for the log; the text is neither cleaned nor clipped yet. */
  onLog: LogSink
  /** Work finished or failed, or something else the user has to be told. */
  onNews: (news: Exclude<NewsItem, { kind: 'ask' }>) => void
  /** The user gave the worker a task of their own in its terminal. */
  onTyped: (task: string) => void
  /** The CLI is not logged in. */
  onLoginFailure: () => void
}

/** The background session. */
export interface VoiceWorker {
  /** True while anything is running, waiting or asked. */
  readonly busy: boolean
  /** Requests waiting for the user, oldest first. */
  readonly asks: Ask[]
  /**
   * The state for the client.
   * @returns the current view.
   */
  view(): WorkerView
  /**
   * What one helper did.
   * @param id - the helper, as the view names it.
   * @param after - the newest entry the client has; 0 for none.
   * @returns its state and the newer entries, or undefined when no such helper is kept.
   */
  helperLog(id: string, after: number): HelperLogView | undefined
  /**
   * The facts for the front model's host notes.
   * @returns the current brief.
   */
  brief(): WorkerBrief
  /**
   * Hand over a task, starting the CLI when it is not running. Claude Code gets
   * it at once, whatever runs, and tasks reach it in the order they are given.
   * Only what cannot be helped holds one up, and the view then says what that is.
   * @param task - the instruction and its effort.
   */
  send(task: WorkerTask): void
  /**
   * Stop everything: withdraw the tasks Claude Code does not have yet, interrupt the running turn, end background work.
   * @returns false when nothing was running.
   */
  stop(): boolean
  /**
   * Allow or refuse a request.
   * @param askId - the request; refusing a question declines to answer it.
   * @param allow - the user's decision.
   * @returns false when no such request is open, or a question was "allowed" without an answer.
   */
  decide(askId: string, allow: boolean): boolean
  /**
   * Answer a question.
   * @param askId - the question.
   * @param answers - see `answerFor` in `worker-text.ts`.
   * @returns false when no such question is open or the answer is empty.
   */
  answer(askId: string, answers: unknown): boolean
  /**
   * End the process and refuse further tasks.
   * @returns when the process is gone.
   */
  dispose(): Promise<void>
}
