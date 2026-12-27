// Choosing a folder in a window of Windows: what is asked, what is answered, and when the window goes. A stand-in takes the place of the window.
//   node tests/app/verify-folder-dialog.mjs
//   node tests/app/verify-folder-dialog.mjs window    opens the real one for a moment, and presses its OK; only with the real user folder, which that window needs
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { folderDialog } from '../../server/app/folder-dialog.ts'
import { Programs } from '../../server/app/programs.ts'
import { assert, check, finish, same, temp, until } from './fixtures/checks.mjs'

/** Ask, as the page does. */
function ask(handler, body, method = 'POST') {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method })
  const res = Object.assign(new EventEmitter(), { writeHead(status) { res.status = status; return res }, setHeader() {}, end(text) { res.body = JSON.parse(text) } })
  return { res, done: Promise.resolve(handler(req, res)).then(() => [res.status ?? res.statusCode, res.body]) }
}
/** A window that ends when it is told to. */
function standIn() {
  const windows = []
  return {
    windows,
    spawn(spec) {
      const { promise, resolve } = Promise.withResolvers()
      const one = { spec, isEnded: false, text: '', close(text = '') { one.text = text; resolve({ code: 0 }) } }
      spec.signal?.addEventListener('abort', () => { one.isEnded = true; resolve({ code: null }) })
      windows.push(one)
      return { done: promise, terminate() { one.isEnded = true; resolve({ code: null }) }, collected: { stdout: { readFrom: () => ({ text: one.text }) } } }
    },
  }
}

if (process.argv[2] === 'window') {
  await check('the real window is seen, in front of the others, begins in the folder, and its OK gives that one', async () => {
    const folder = join(temp, 'Jörg & [Co] (1)')
    mkdirSync(folder)
    const programs = new Programs(() => {})
    const { done } = ask(folderDialog(programs), { from: folder })
    let said = ''
    const helper = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'fixtures', 'press-ok.ps1')], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
    helper.stdout.on('data', (text) => { said += text })
    const late = setTimeout(() => { programs.closeNow() }, 20_000)
    const answer = await done
    clearTimeout(late)
    same(answer, [200, { folder }])
    assert(said.includes('visible=True top=True'), said)
  })
} else {
  await check('it begins in the folder of the field, and the answer is the one that was chosen', async () => {
    const world = standIn()
    const { done } = ask(folderDialog(world), { from: 'C:\\a "b" & c' })
    await until(() => world.windows.length === 1, 'the window')
    const [{ spec, close }] = world.windows
    // The folder is no part of the command line, where a character in it could mean something else.
    same([spec.env.MIDNIGHT_FOLDER, spec.argv.some(word => word.includes('"b"')), spec.argv.at(-1).endsWith('folder-dialog.ps1')], ['C:\\a "b" & c', false, true])
    close('D:\\Größe\r\n')
    same(await done, [200, { folder: 'D:\\Größe' }])
  })
  await check('there is one window at a time, and another once that is closed without a folder', async () => {
    const world = standIn()
    const handler = folderDialog(world)
    const { done } = ask(handler, {})
    await until(() => world.windows.length === 1, 'the window')
    same((await ask(handler, {}).done)[0], 409)
    world.windows[0].close()
    same(await done, [200, { folder: '' }])
    const again = ask(handler, { from: 7 })
    await until(() => world.windows.length === 2, 'the second window')
    same(world.windows[1].spec.env.MIDNIGHT_FOLDER, '')
    world.windows[1].close()
    await again.done
  })
  await check('it closes when the page goes away, and a window that cannot be opened is said', async () => {
    const world = standIn()
    const { res, done } = ask(folderDialog(world), {})
    await until(() => world.windows.length === 1, 'the window')
    res.emit('close')
    await done
    assert(world.windows[0].isEnded, 'it stays open')
    const [status, { error }] = await ask(folderDialog({ spawn() { throw new Error('no') } }), {}).done
    assert(status === 500 && error.includes('Type or paste'), error)
    same((await ask(folderDialog(world), {}, 'GET').done)[0], 405)
  })
}

await finish()
