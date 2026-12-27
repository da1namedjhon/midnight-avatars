/**
 * When the client is told that the worker's view changed.
 *
 * A change of activity alone is held back, and so are changes of the model and
 * the helpers that follow one another closely; everything else is sent at once.
 * The clock in the view is no change: the client counts the seconds of a running
 * helper by itself.
 *
 * @module talk/worker-view
 */

import type { WorkerView } from './worker.ts'

/** Why a task waits while there is no Claude Code that could take it, in words for the user. */
export const STARTING_TEXT = 'Claude Code is still starting. The task goes in as soon as it is there.'

/**
 * Least time between two updates that change the helpers or the model. Each of
 * several helpers started together would otherwise take two updates, one when it
 * starts and one when its model is known, on the stream that also carries the
 * speech.
 */
const HELPERS_INTERVAL_MS = 250

/** Sends a worker's view when it is due. */
export class ViewPublisher {
  private readonly read: () => WorkerView
  private readonly send: (view: WorkerView) => void
  private readonly activityIntervalMs: number
  /** The last view sent, its clock left out: whole, only its model and helpers, and without those and its activity. */
  private published = { view: '', helpers: '', lasting: '' }
  private publishedAt = 0
  /** When the model or the helpers last changed for the client. */
  private helpersPublishedAt = 0
  /** Sends an update that is being held back. */
  private timer: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  /**
   * @param read - gives the current view.
   * @param send - tells the client.
   * @param activityIntervalMs - least time between two updates that change only the activity.
   */
  constructor(read: () => WorkerView, send: (view: WorkerView) => void, activityIntervalMs: number) {
    this.read = read
    this.send = send
    this.activityIntervalMs = activityIntervalMs
  }

  /** Send the view if it changed, now or when it is due. */
  update(): void {
    if (this.disposed) return
    clearTimeout(this.timer)
    this.timer = undefined
    const view = this.read()
    const { now: _clock, ...content } = view
    const { activity: _activity, model, helpers, moreHelpers, endedHelpers, moreEndedHelpers, batch, ...lasting } = content
    const next = {
      view: JSON.stringify(content),
      helpers: JSON.stringify([model, helpers, moreHelpers, endedHelpers, moreEndedHelpers, batch]),
      lasting: JSON.stringify(lasting),
    }
    if (next.view === this.published.view) return
    const helpersChanged = next.helpers !== this.published.helpers
    const now = Date.now()
    const due = next.lasting !== this.published.lasting ? now
      : helpersChanged ? this.helpersPublishedAt + HELPERS_INTERVAL_MS
        : this.publishedAt + this.activityIntervalMs
    if (due > now) {
      this.timer = setTimeout(() => { this.update() }, due - now)
      this.timer.unref()
      return
    }
    this.published = next
    this.publishedAt = now
    if (helpersChanged) this.helpersPublishedAt = now
    this.send(view)
  }

  /** Send nothing more. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
  }
}
