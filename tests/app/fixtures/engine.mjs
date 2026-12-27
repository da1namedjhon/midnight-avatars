// A stand-in for the part of the avatar engine that makes an avatar of films, `bring.py`, as the app runs it in its Linux: it says its pid first, then
// how far it is, writes into the folder of the avatar, `face.json` last, and is ended by its pid. With `--hd` it puts the folder `hd` into an avatar that
// is there, as `sharpened` does. No Linux and no Python is started.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

const windows = path => `${path[5].toUpperCase()}:/${path.slice(7)}`
let pids = 5000

/** Put the HD of its calm clip into the folder of an avatar, or all but what says that it is whole. */
export function sharpened(folder, isWhole = true, picture = 'large') {
  mkdirSync(join(folder, 'hd'), { recursive: true })
  for (const file of ['clip.npz', 'idle.webm', 'picture.jpg']) writeFileSync(join(folder, 'hd', file), picture)
  if (isWhole) writeFileSync(join(folder, 'hd', 'hd.json'), JSON.stringify({ side: 1920, frames: 132, clip: statSync(join(folder, 'baked', 'clip.npz')).size }))
}

/**
 * @returns `subprocess` for whatever runs it; `runs`, what was run; and `how` the next ones go: `good`, `slow` (it stays in the middle), `refuses`, `dies` or
 * `forgets` (it says that it is done, and is not). `hd` is the same for those with `--hd`, when that is another one.
 */
export function engineIn() {
  const engine = { how: 'good', hd: undefined, runs: [], most: 0 }
  const spawn = ({ argv }) => {
    const script = argv.at(-1)
    const { promise: done, resolve } = Promise.withResolvers()
    const [stdin, stdout] = [new PassThrough(), new PassThrough()]
    let said = ''
    const end = (exitCode, stderr = '') => {
      said = stderr
      stdout.end()
      resolve({ exitCode, signal: null })
    }
    const handle = { pid: 1, stdin, stdout, done, collected: { stderr: { readFrom: () => ({ text: said }) } }, terminate: () => { end(null) } }
    const victim = Number(/kill -KILL (\d+)/.exec(script)?.[1])
    if (victim > 0) {
      setTimeout(() => {
        engine.runs.find(({ pid }) => pid === victim)?.stop(137)
        end(0)
      }, 2)
      return handle
    }
    const argument = flag => new RegExp(`${flag} (?:'([^']*)'|(\\S+))`).exec(script)?.slice(1).find(Boolean)
    if (!script.includes('/avatar-engine/bring.py')) throw new Error(`this was not to be run: ${script}`)
    const run = { pid: pids += 1, source: windows(argument('--source')), out: windows(argument('--out')), isHd: / --hd /.test(script), isOver: false }
    run.stop = (exitCode, stderr) => {
      if (run.isOver) return
      run.isOver = true
      end(exitCode, stderr)
    }
    engine.runs.push(run)
    engine.most = Math.max(engine.most, engine.runs.filter(({ isOver }) => !isOver).length)
    const how = run.isHd ? engine.hd ?? engine.how : engine.how
    stdout.write(`${run.pid}\n`)
    const say = (line) => { if (!run.isOver) stdout.write(`${JSON.stringify(line)}\n`) }
    setTimeout(() => {
      if (run.isOver) return
      run.film = readFileSync(run.source)
      if (!run.isHd) {
        mkdirSync(join(run.out, 'baked'), { recursive: true })
        writeFileSync(join(run.out, 'baked', 'clip.npz'), run.film)
      }
      say({ type: 'progress', percent: 40 })
      if (how === 'slow') return
      if (how === 'refuses') {
        say({ type: 'error', message: 'The file with the films is damaged or not complete. Fetch it again.' })
        run.stop(2)
        return
      }
      if (how === 'dies') {
        run.stop(1, 'Killed')
        return
      }
      if (run.isHd) sharpened(run.out, how !== 'forgets')
      else for (const file of ['idle.webm', 'picture.jpg']) writeFileSync(join(run.out, file), file)
      if (!run.isHd && how !== 'forgets') writeFileSync(join(run.out, 'face.json'), JSON.stringify({ kind: 'video', width: 768, height: 768, frames: 132, cut: { x: 0, y: 0, width: 1, height: 1 } }))
      say({ type: 'done' })
      run.stop(0)
    }, 15)
    return handle
  }
  return Object.assign(engine, { subprocess: { spawn } })
}

/** What is in a file of an avatar; undefined when it is not there. */
export const textOf = (...path) => existsSync(join(...path)) ? readFileSync(join(...path), 'utf8') : undefined
