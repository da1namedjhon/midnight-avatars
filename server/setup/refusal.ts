/**
 * What the setup answers when it does not do what it was asked for, or not all of it.
 * @module setup/refusal
 */

/** It is refused, with a sentence for the user. */
export class Refusal extends Error {
  /** 400 for a request that makes no sense, 409 for one that does not go now, on this PC, or in full. */
  readonly status: 400 | 409

  constructor(status: 400 | 409, message: string) {
    super(message)
    this.status = status
  }
}
