// One of several that want the lock at the same moment: as a program of its own, or as a thread, which counts as much, because Windows looks at who
// has opened the file and not at the program. Told a time, it takes the lock then, holds it for a moment, and answers whether it had it and whether
// it was alone. Argument: the file of the lock.
import { closeSync, openSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { parentPort, workerData } from 'node:worker_threads'
import { SetupLock } from '../../../server/setup/lock.ts'

const path = workerData ?? process.argv[2]
const lock = new SetupLock(path)
const answer = (said) => { if (parentPort === null) process.send(said); else parentPort.postMessage(said) }
/** Fails when somebody else is in here as well. */
const alone = `${path}.alone`
const round = async (at) => {
  while (Date.now() < at) { /* The first moment counts. */ }
  try {
    await lock.take()
  } catch (error) {
    return error.constructor.name
  }
  try {
    closeSync(openSync(alone, 'wx'))
    await sleep(2)
    rmSync(alone)
    return 'alone'
  } catch {
    return 'not alone'
  } finally {
    lock.release()
  }
}
;(parentPort ?? process).on('message', async (at) => { answer(await round(at)) })
answer('ready')
