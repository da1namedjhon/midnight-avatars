// Verification that no password, key or mail address gets from what Claude Code says on its error output into the log of the app, onto the
// page or to a model, and that what is wrong can still be seen there. The names in here are made up, and no key in here opens anything.
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { place } from './claude-way.mjs'
import { assert, check, content, conversation, last, same, SRC, tally, temp, until } from './voice-rig.mjs'

const { HIDDEN, looksSecret, withoutSecrets } = await import(`${SRC}/host/secrets.ts`)

console.log('== 1. what is taken out ==')
const RANDOM = 'a1b2c3d4e5f6a7b8c9d0'
// Put together here, so that whoever looks for keys in this project does not find one.
const [API, OAUTH] = ['api03', 'oat01'].map(kind => ['sk', 'ant', kind, ''].join('-'))
const AWS_KEY = `AKIA${'Z9'.repeat(8)}`
const edge = name => `-----${name} PRIVATE KEY-----`
/** Each text, what must not be left of it, and what must be. */
const table = (rows) => {
  for (const [text, gone, stays] of rows) {
    const shown = withoutSecrets(text)
    for (const part of [gone].flat()) assert(!shown.includes(part), `${part} is left: ${shown}`)
    for (const part of [stays].flat()) assert(shown.includes(part), `${part} is gone: ${shown}`)
    assert(shown.includes(HIDDEN), shown)
    same(withoutSecrets(shown), shown, 'a second time')
  }
}
await check('well-known keys, wherever they stand', () => {
  table([
    [`bad header ${API}SECRET_a-b in C:\\Users\\ada\\x`, 'SECRET', ['bad header', 'in C:\\Users\\ada\\x']],
    [`bad header ${OAUTH}SECRET, next`, 'SECRET', ', next'],
    [`one\\n${API}SECRET two`, 'SECRET', ['one', ' two']],
    [`{"error":"${API}SECRET"}`, 'SECRET', '"}'],
    ['the login ghp_SECRET0 or github_pat_SECRET1_x or gho_SECRET2 is over', ['SECRET', '_x'], 'is over'],
    [`${AWS_KEY} wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY is refused`, ['AKIA', 'wJalr', 'EXAMPLE'], ' is refused'],
    [`${edge('BEGIN')}\nabc\ndef\n${edge('END')}\nrest`, ['abc', 'def'], '\nrest'],
    [`${edge('BEGIN')}\nabc\ndef`, ['abc', 'def'], HIDDEN],
  ])
})
await check('what stands behind a name that says so: key, token, password, authorization', () => {
  table([
    ['ANTHROPIC_API_KEY=abc next', 'abc', ['ANTHROPIC_API_KEY=', ' next']],
    ['aws_secret_access_key = wJalrXUtnFEMI/K7MDENG', 'wJalr', 'aws_secret_access_key'],
    ['https://a.example/?token=abc&x=1', 'abc', ['https://a.example/?token=', '&x=1']],
    ['password: hunter', 'hunter', 'password: '],
    ['{"apiKey":"abc def","x":1}', ['abc', 'def'], '"x":1}'],
    ['{\\"password\\":\\"abc def\\",\\"y\\":2}', ['abc', 'def'], '\\"y\\":2}'],
    ['"token":"never closed, abc', 'abc', '"token":"'],
    ['Authorization: Basic abc def\nnext', ['Basic', 'abc', 'def'], '\nnext'],
    ['Cookie: a=b; session=abc\nnext', ['a=b', 'abc'], '\nnext'],
    ['sent Bearer abcdefghijklmnopqrst to it', 'abcdef', ['sent Bearer ', ' to it']],
    ['https://ada:abc@git.example/x.git not found', ['ada', 'abc'], ['https://', '@git.example/x.git not found']],
  ])
})
await check('long words that look random, behind such a name and on the line after it', () => {
  table([
    [`the token ${RANDOM} has expired`, RANDOM, ['the token ', ' has expired']],
    [`Invalid API key:\n  ${RANDOM}\nnext`, RANDOM, ['Invalid API key', '\nnext']],
    ['password was Abcd12$x, sorry', 'Abcd12$x', ', sorry'],
  ])
})
await check('mail addresses', () => {
  table([
    ['Error for ada@example.com (org 1234)', ['ada', 'example'], ['Error for ', ' (org 1234)']],
    ['to=ada.b%2Bc%40mail.example.com&x=1', ['ada', '%40'], '&x=1'],
  ])
})
await check('what says what is wrong stays as it is', () => {
  for (const text of [
    'Not logged in · Please run /login', 'Invalid API key · Please run /login', 'Invalid API key: expected something', 'OAuth token has expired',
    'Error: --permission-mode auto is not available for this model', 'No conversation found with session ID: 123e4567-e89b-42d3-a456-426614174000',
    'max_tokens: 64000 > 32000, input tokens=200000', '@anthropic-ai/claude-code@2.1.358', 'Bearer authentication is needed',
    'Cannot find module C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\claude2\\cli.js for the key store',
    'at Object.<anonymous> (C:\\a\\key1\\cli.js:123:45)\n    at Module._compile (node:internal/modules/cjs/loader:1554:14)', '',
  ]) same(withoutSecrets(text), text)
})
await check('it takes no time, whatever it is given', () => {
  for (const text of ['a'.repeat(4096), 'key '.repeat(1024), 'key="'.repeat(800), 'a@'.repeat(2048), `a@${'b.'.repeat(2000)}`, 'a://b'.repeat(800), `token ${'aB3'.repeat(1360)}`]) {
    const began = performance.now()
    withoutSecrets(text)
    assert(performance.now() - began < 200, `${text.slice(0, 10)}: ${performance.now() - began} ms`)
  }
})
await check('a diary knows the same keys', () => {
  for (const line of [`it is ${API}SECRET`, 'ghp_SECRET0', AWS_KEY, 'the password is on the desk']) same(looksSecret(line), true, line)
  same(looksSecret('Ada likes the sea.'), false)
})

console.log('== 2. a process that dies ==')
const SAID = `Error for ada@example.com (org 1234): bad header ${API}SECRETSECRET in C:\\Users\\ada\\x`
const SHOWN = `Error for ${HIDDEN} (org 1234): bad header ${HIDDEN} in C:\\Users\\ada\\x`
/** What of a talk has gone somewhere: the log, the page, and the talking model. */
const everything = c => [...c.logs, ...c.events.map(entry => JSON.stringify(entry)), ...c.kind('front').flatMap(front => front.users.map(content))]
const nothingIn = (c) => { for (const said of everything(c)) assert(!/SECRET|ada@/.test(said), said) }
const died = (process, said = SAID) => { process.stderr = said; process.exit(1) }
await check('the talking model: the log and the page say why, without the key and the address', async () => {
  const c = await conversation()
  died(c.front)
  await until('the log', () => c.logs.some(line => line.includes(SHOWN)))
  await c.say('hello')
  await until('the next one', () => c.kind('front').length > 1)
  died(last(c.kind('front')))
  const error = await until('the error', () => c.events.of('error').find(entry => entry.fatal))
  assert(error.message.includes(SHOWN), error.message)
  nothingIn(c)
  await c.dispose()
})
await check('the worker: the same, and in what the talking model is told', async () => {
  const c = await conversation()
  died(await c.work())
  await until('the news', () => c.front.users.some(user => content(user).includes('bad header')))
  await sleep(100)
  assert(everything(c).filter(said => said.includes('bad header')).length > 1, 'only one of them says why')
  nothingIn(c)
  await c.dispose()
})
await check('a key in colours, and one that was cut in two because only the end of a long output is kept', async () => {
  for (const said of [
    'bad header \u001b[31msk-ant-\u001b[1mapi03-SECRET\u001b[0m here, and API_KEY\u001b[0m=\u001b[31mSECRET',
    // The beginning, by which it would be known, is gone.
    `${'SECRET'.repeat(50)} here${' and more'.repeat(700)}`.slice(0, 4096),
  ]) {
    const c = await conversation()
    died(await c.work(), said)
    await until('the news', () => c.front.users.some(user => content(user).includes('exit code 1')))
    await sleep(50)
    nothingIn(c)
    await c.dispose()
  }
})
await check('that nobody is signed in is still understood', async () => {
  const c = await conversation()
  await c.say('hello')
  await until('the message', () => c.front.users.length === 1)
  c.front.emit({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } })
  died(c.front, 'Not logged in for ada@example.com')
  const error = await until('the error', () => c.events.of('error')[0])
  same([error.message, error.fatal], [place.signIn(), true])
  nothingIn(c)
  await c.dispose()
})

console.log(`\n${tally.passes} passed, ${tally.failures} failed`)
rmSync(temp, { recursive: true, force: true })
process.exit(tally.failures === 0 ? 0 : 1)
