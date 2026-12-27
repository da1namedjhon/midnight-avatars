/**
 * Whether anything may be started in the app's own Linux, in which the avatar engine lies. The setup brings it in and takes it out
 * (`../setup/face.ts`), and the talking face runs programs in it (`voice-face.ts`). Each hears of the other only through this: the face asks before it
 * starts something, and ends what it has there when the setup is about to work on it.
 * @module avatar/engine-gate
 */

/** Something that runs programs in there. */
export interface EngineUser {
  /** End all of them, also what is only kept warm. The gate is closed then. @returns when they have ended. */
  letGo(): Promise<void>
  /** The gate says something else than before. */
  changed(): void
}

/** The gate, with the setup on one side and whoever runs programs in there on the other. */
export class EngineGate {
  private readonly look: () => string
  private readonly users = new Set<EngineUser>()
  /** What it said when that was told last. */
  private told: string | undefined

  /** @param look - says why nothing may be started now, as sentences for the user; '' when it may. It is asked often, and starts nothing. */
  constructor(look: () => string) {
    this.look = look
  }

  /** @returns why nothing may be started in there now, as sentences for the user; '' when it may. */
  why(): string {
    return this.look()
  }

  /**
   * Run programs in there from now on.
   * @param user - whoever does.
   * @returns how to stop that.
   */
  join(user: EngineUser): () => void {
    this.users.add(user)
    return () => { this.users.delete(user) }
  }

  /** Tell everybody when it says something new. */
  tell(): void {
    const why = this.why()
    if (why === this.told) return
    this.told = why
    for (const user of [...this.users]) user.changed()
  }

  /**
   * Have everybody end what they have running. The gate has to say no already, so that nothing new is begun.
   * @returns when nothing runs any more.
   */
  async clear(): Promise<void> {
    this.tell()
    await Promise.all([...this.users].map(user => user.letGo()))
  }
}
