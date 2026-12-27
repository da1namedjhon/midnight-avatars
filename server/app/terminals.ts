/**
 * Terminals for `host/terminal.ts`, from node-pty, that end with what was started in them.
 *
 * node-pty itself ends what is attached to the terminal. A program that Claude Code starts without a window is not, and would
 * go on. So the program of a terminal is looked after like any other of the app: what came from it is ended with it, and the guard
 * knows of it.
 * @module app/terminals
 */

import { createRequire } from 'node:module'
import type { PtyModule } from '../host/terminal.ts'
import type { AdoptedProgram, Programs } from './programs.ts'

/** How often it is looked whether the program is there: node-pty connects first, and says its number only then. */
const LOOK_MS = 20
/** After how long nobody looks any more. */
const PATIENCE_MS = 15_000
/** How long the end of the program may take before node-pty is told to close the terminal under it. */
const END_MS = 3000

/**
 * @param programs - looks after the program of each terminal.
 * @param load - gives node-pty; called for the first terminal and not before, so that a fault in it costs no more than that.
 * @returns what makes terminals.
 */
export function treeEndingTerminals(programs: Pick<Programs, 'adopt'>, load = (): PtyModule => createRequire(import.meta.url)('node-pty') as PtyModule): PtyModule {
  return {
    spawn: (file, args, options) => {
      const asked = Date.now()
      const pty = load().spawn(file, args, options)
      let program: AdoptedProgram | undefined
      const look = (): void => {
        // Without a program there is no number, or none above 0.
        if (program !== undefined || !(pty.pid > 0)) return
        clearInterval(timer)
        program = programs.adopt(pty.pid, asked)
      }
      const timer = setInterval(() => {
        look()
        if (Date.now() - asked > PATIENCE_MS) clearInterval(timer)
      }, LOOK_MS)
      timer.unref()
      let isOver = false
      pty.onExit(() => {
        isOver = true
        clearInterval(timer)
        program?.forget()
      })
      return {
        get pid() { return pty.pid },
        onData: listener => pty.onData(listener),
        onExit: listener => pty.onExit(listener),
        write: (data) => { pty.write(data) },
        resize: (columns, rows) => { pty.resize(columns, rows) },
        kill: () => {
          look()
          if (program === undefined) {
            pty.kill()
            return
          }
          // The terminal closes by itself once its program has ended.
          program.terminate()
          setTimeout(() => { if (!isOver) pty.kill() }, END_MS).unref()
        },
      }
    },
  }
}
