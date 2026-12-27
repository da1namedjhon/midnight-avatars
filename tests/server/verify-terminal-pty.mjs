// Checks of `server/host/terminal.ts` with real terminals: node-pty makes them, a real program runs in them, and what is
// checked is what that program saw and printed. The program is this file itself, started again with `program` as its argument;
// it says what it sees of its terminal, of its environment and of the keys it gets.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)

if (process.argv[2] === 'program') {
  const { stdin, stdout, env } = process
  const size = () => { stdout.write(`SIZE=${stdout.columns}x${stdout.rows}.\r\n`) }
  // One that it starts itself, in the same terminal, to be seen ending with it.
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })
  stdin.setRawMode(true)
  stdin.on('data', (keys) => {
    const text = keys.toString('hex')
    if (text === '71') process.exit(7)
    stdout.write(`KEYS=${text}.\r\n`)
  })
  stdout.on('resize', size)
  stdout.write(`\u001b]0;a title\u0007\u001b[?25l\u001b[32mGREEN\u001b[0m\r\n`)
  stdout.write(`TTY=${stdin.isTTY},${stdout.isTTY}.\r\nPIDS=${process.pid},${other.pid}.\r\n`)
  const planted = Object.keys(env).filter(name => name.includes('VERIFY')).sort().map(name => `${name}:${env[name]}`)
  stdout.write(`ENV=${[...planted, env.TERM, env.COLORTERM].join(',')}.\r\n`)
  size()
} else {
  await checkAll()
}

async function checkAll() {
  const { default: WebSocket } = await import('ws')
  const { APP_NAME } = await import('../../server/host/places.ts')
  const { serveTerminals } = await import('./fixtures/terminal-server.mjs')
  let [passes, failures] = [0, 0]
  const check = async (label, fn) => {
    try {
      await fn()
      passes += 1
      console.log(`  PASS  ${label}`)
    } catch (error) {
      failures += 1
      console.log(`  FAIL  ${label}\n        ${error?.stack ?? error?.message ?? error}`)
    }
  }
  const assert = (cond, message) => { if (!cond) throw new Error(message ?? 'not so') }
  const same = (actual, expected, what = '') => {
    const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
    assert(a === b, `${what}: got ${a}, want ${b}`)
  }
  const until = async (cond, what, budgetMs = 20_000) => {
    const deadline = Date.now() + budgetMs
    while (!cond()) {
      if (Date.now() > deadline) throw new Error(`waited in vain for ${what()}`)
      await new Promise((resolve) => { setTimeout(resolve, 25) })
    }
  }
  const runs = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

  // Set before the program starts, to be looked for in what it sees.
  process.env.VERIFY_API_KEY = 'a key'
  process.env[`${APP_NAME.replaceAll('-', '_').toUpperCase()}_VERIFY`] = 'of the app'
  process.env.VERIFY_PLAIN = 'kept'
  const app = await serveTerminals()
  /** Start the program. What a page types is passed on, as the talk does. */
  const start = () => {
    const run = app.start({ file: process.execPath, args: [SELF, 'program'], env: { VERIFY_OWN: 'its own' }, size: { rows: 24, cols: 100 }, onInput: (data) => { run.hosted.write(data) } })
    return run
  }
  /** Follow its output, as the page does. */
  const follow = (id, offset) => {
    const socket = new WebSocket(`ws://127.0.0.1:${app.port}/terminal/stream?session=${id}${offset === undefined ? '' : `&offset=${offset}`}`, { origin: app.own })
    const page = {
      socket, heard: [],
      outputs: () => page.heard.filter(one => one.event === 'output'),
      text: () => page.outputs().map(one => one.data).join(''),
      /** Wait for something in the output. @returns the match. */
      sees: async (pattern) => {
        await until(() => pattern.test(page.text()), () => `${pattern} in ${JSON.stringify(page.text().slice(-400))}`)
        return pattern.exec(page.text())
      },
    }
    socket.on('message', (data) => { page.heard.push(JSON.parse(String(data))) })
    return page
  }

  const first = start()
  const page = follow(first.id)
  await check('a program runs in a real terminal, of the size that was asked for', async () => {
    const [, tty] = await page.sees(/TTY=([^.]*)\./)
    const [, size] = await page.sees(/SIZE=([^.]*)\./)
    same([tty, size], ['true,true', '100x24'])
  })
  await check('it has the environment of the app without keys and without the app\'s own names, and is told that there are colours', async () => {
    const [, env] = await page.sees(/ENV=([^.]*)\./)
    same(env.split(','), ['VERIFY_OWN:its own', 'VERIFY_PLAIN:kept', 'xterm-256color', 'truecolor'])
  })
  await check('its colours, its title and what it does with the cursor come through as control characters', async () => {
    const text = page.text()
    for (const part of ['\u001b[32m', '\u001b]0;a title\u0007', '\u001b[?25l']) assert(text.includes(part), `${JSON.stringify(part)} is not in ${JSON.stringify(text)}`)
  })
  await check('keys that a page sends reach it as they are', async () => {
    for (const [data, hex] of [['\u001b[A', '1b5b41'], ['x', '78'], ['\u0003', '03'], ['\u00e9', 'c3a9']]) {
      same((await app.request('/terminal/input', { session: first.id, data })).status, 200, hex)
      await page.sees(new RegExp(`KEYS=${hex}\\.`))
    }
  })
  await check('a new size reaches it', async () => {
    same((await app.request('/terminal/resize', { session: first.id, rows: 40, cols: 120 })).status, 200)
    await page.sees(/SIZE=120x40\./)
  })
  await check('a page that comes later gets all that was kept in one piece, and one that comes back only what is new', async () => {
    const come = page.outputs().at(-1).seq
    const before = page.text()
    await app.request('/terminal/input', { session: first.id, data: 'n' })
    await page.sees(/KEYS=6e\./)
    const [later, back] = [follow(first.id), follow(first.id, come)]
    await later.sees(/KEYS=6e\./)
    await back.sees(/KEYS=6e\./)
    const [whole] = later.outputs()
    // The page draws nothing before the first piece is there, and answers no question that stands in it.
    same([whole.seq, page.text().startsWith(whole.data), whole.data.startsWith(before)], [whole.data.length, true, true], 'the first piece')
    same(before + back.text(), page.text(), 'what it had and what is new')
    for (const one of [later, back]) one.socket.terminate()
  })
  await check('its end is told with its exit code, and it takes nothing more', async () => {
    await app.request('/terminal/input', { session: first.id, data: 'q' })
    await until(() => page.heard.some(one => one.event === 'exit'), () => 'the end')
    same([page.heard.at(-1).exitCode, first.exits], [7, [7]])
    same((await app.request('/terminal/input', { session: first.id, data: 'x' })).status, 410)
  })
  const pidsOf = async (run) => {
    const seen = follow(run.id)
    const pids = (await seen.sees(/PIDS=([\d,]+)\./))[1].split(',').map(Number)
    seen.socket.terminate()
    assert(pids.length === 2 && pids.every(runs), `they run: ${pids}`)
    return pids
  }
  await check('letting go of a terminal ends its program, and what that has started', async () => {
    const second = start()
    const pids = await pidsOf(second)
    second.hosted.release()
    await until(() => !pids.some(runs), () => `${pids.filter(runs)} to end`)
  })
  await check('so does the end of the app\'s part', async () => {
    const pids = await pidsOf(start())
    await app.dispose()
    await until(() => !pids.some(runs), () => `${pids.filter(runs)} to end`)
  })
  await app.stop()

  console.log(`\n${passes} passed, ${failures} failed`)
  process.exit(failures === 0 ? 0 : 1)
}
