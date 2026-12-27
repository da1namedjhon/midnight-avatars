// A made-up PC for the setup of the face: what Windows notes of WSL, a `wsl.exe` that behaves like the real one as far as the setup uses it, and what
// comes into the app's own Linux. All of it is kept in one file, so that one process can go on with what another one was killed in. Every call is written
// down, and one that the setup must never make is a violation. The real wsl.exe is never started, and nothing asks for an administrator.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { LINUX_NAME } from '../../../server/host/places.ts'

const GIB = 2 ** 30
/** A Linux of the user, and one of another program. */
export const THEIRS = [
  { id: '{11111111-0000-4000-8000-000000000001}', name: 'Ubuntu', folder: 'C:\\Users\\me\\AppData\\Local\\wsl\\one', version: 2 },
  { id: '{11111111-0000-4000-8000-000000000002}', name: 'docker-desktop', folder: '\\\\?\\C:\\Users\\me\\AppData\\Local\\Docker\\wsl\\main', version: 2 },
]
/** What a PC with 32 GB has that has used WSL before. */
export const GOOD_WSL = {
  version: '2.4.13.0', isForbidden: false, hasPlatform: true, isVirtual: true, isRestartDue: false, linuxes: THEIRS,
  limits: { memoryBytes: 16 * GIB, swapBytes: 4 * GIB, isSet: false, hasNoCard: false }, isDriveFit: true, isFolderPacked: false,
}
const EMPTY = { user: 'root', files: {}, engines: false, trials: 0 }
/** `wsl.exe` ends with -1 when it fails itself, and Node has that as a large number. Its words are in the language of the user; only the code is always the same. */
const failed = code => ({ code: 4_294_967_295, out: `Das hat nicht geklappt.\r\nFehlercode: Wsl/Service/RegisterDistro/${code}\r\n`, err: '' })
const well = (out = '') => ({ code: 0, out, err: '' })
const checksum = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const windowsPath = path => path.replace(/^\/mnt\/([a-z])\//, (_all, drive) => `${drive.toUpperCase()}:/`).replaceAll('/', '\\')

/** The folders that a table of mounts in a script shows, and whether one can write there: words in quotes, with the numbers of letters in them. */
function tableOf(script) {
  const line = script.split('\n').find(one => one.endsWith('> /etc/fstab')) ?? ''
  return [...line.matchAll(/'((?:[^']|'\\'')*)'/g)].map(([, text]) => text.replaceAll('\'\\\'\'', '\'').split(' ')).filter(([, , kind]) => kind === 'drvfs').map(([folder, place, , how]) => {
    const [windows, linux] = [folder, place].map(one => one.replace(/\\(\d{3})/g, (_all, number) => String.fromCharCode(Number.parseInt(number, 8))))
    return { windows, linux, isWritable: how.startsWith('rw,') }
  })
}

/**
 * Make the PC, or take the one that is there already.
 * @param file - where it is kept.
 * @param first - what is different from a good one at first.
 */
export function worldAt(file, first = {}) {
  if (!existsSync(file)) {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify({ wsl: GOOD_WSL, card: 'NVIDIA GeForce RTX 4070', inside: EMPTY, ready: null, script: '', mounts: [], isRunning: false, default: THEIRS[0].id, calls: [], violations: [], ...first }))
  }
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  const change = (how) => {
    const now = read()
    how(now)
    writeFileSync(file, JSON.stringify(now))
  }
  /** What is to happen at some points: by the name of a call and `before`, `middle` or `after`; it gets the options of the call. */
  const at = new Map()

  const steps = {
    'has': now => well(Object.keys(now.inside.files).join('\n')),
    'python': (now, [path, sha256]) => {
      // It takes the place of the one before, and the packages go with that.
      now.inside.files = Object.fromEntries(Object.entries(now.inside.files).filter(([, to]) => !to.includes('.whl') && to !== 'ditto/env/bin/python'))
      return take(now, path, sha256, 'ditto/env/bin/python')
    },
    'package': (now, [path, sha256, ...leaveOut]) => take(now, path, sha256, [basename(windowsPath(path)), ...leaveOut].join(' ')),
    'file': (now, [path, sha256, to]) => take(now, path, sha256, to),
    'engines': (now, words, { onLine }) => {
      for (const line of ['exporting the networks', 'built field, 3 s', 'built render, 5 s', 'built step, 9 s', 'engines built in 10 s']) onLine?.(line)
      now.inside.engines = true
      return well(words.join(' '))
    },
    'trial': (now) => {
      now.inside.trials += 1
      if (!now.inside.engines) return { code: 1, out: '', err: 'RuntimeError: there are no engines\n' }
      return well('25 pictures came, the first after 210 ms\n')
    },
  }
  function take(now, path, sha256, to) {
    const place = windowsPath(path)
    if (!existsSync(place) || checksum(place) !== sha256) return { code: 3, out: '', err: `${basename(place)} is not the file that this app expects, so it was not used.\n` }
    now.inside.files[sha256] = to
    return well()
  }

  /** Whatever the setup calls, by name, with what it does. */
  function meaning(file, args, options) {
    const [first, second] = args
    if (/\\powershell\.exe$/i.test(file) && args.at(-1).includes('ConvertTo-Json')) return ['look', now => ({ ...well(now.wsl === null ? 'nothing that can be read' : JSON.stringify({ ...now.wsl, version: now.wsl.version ?? '' })) })]
    if (/\\powershell\.exe$/i.test(file) && args.at(-1).includes('-Verb RunAs')) return ['prepare', (now) => {
      // It ends with 0 although Windows has to be restarted.
      Object.assign(now.wsl, { version: '3.0.5.0', hasPlatform: true, isVirtual: false })
      return well()
    }]
    if (!/\\System32\\wsl\.exe$/i.test(file)) return undefined
    if (first === '--import' && second === LINUX_NAME && args.slice(4).join(' ') === '--version 2') return ['import', (now) => {
      const [, , folder, archive] = args
      if (now.wsl.linuxes.some(({ name }) => name.toLowerCase() === LINUX_NAME.toLowerCase())) return failed('ERROR_ALREADY_EXISTS')
      if (existsSync(join(folder, 'ext4.vhdx'))) return failed('ERROR_FILE_EXISTS')
      if (!existsSync(archive)) return failed('ERROR_FILE_NOT_FOUND')
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'ext4.vhdx'), 'disk')
      const id = `{${randomUUID()}}`
      now.wsl.linuxes.push({ id, name: LINUX_NAME, folder: `\\\\?\\${folder}`, version: 2 })
      now.default ??= id
      Object.assign(now, { inside: structuredClone(EMPTY), ready: null, script: '', isRunning: false })
      return well()
    }]
    if (first === '--terminate' && second === LINUX_NAME && args.length === 2) return ['terminate', (now) => {
      if (!now.wsl.linuxes.some(({ name }) => name === LINUX_NAME)) return failed('WSL_E_DISTRO_NOT_FOUND')
      now.isRunning = false
      // It reads its settings when it begins.
      if (now.ready !== null) now.inside.user = now.ready
      return well()
    }]
    if (first === '--unregister' && second === LINUX_NAME && args.length === 2) return ['unregister', (now) => {
      const own = now.wsl.linuxes.find(({ name }) => name === LINUX_NAME)
      if (own === undefined) return failed('WSL_E_DISTRO_NOT_FOUND')
      now.wsl.linuxes = now.wsl.linuxes.filter(one => one !== own)
      const folder = own.folder.replace('\\\\?\\', '')
      // A disk that cannot be deleted is only noted in its log.
      if (!now.keepsDisk) rmSync(join(folder, 'ext4.vhdx'), { force: true })
      if (existsSync(folder) && readdirSync(folder).length === 0) rmdirSync(folder)
      if (now.default === own.id) now.default = now.wsl.linuxes[0]?.id ?? null
      return well()
    }]
    if (first !== '-d' || second !== LINUX_NAME) return undefined
    const command = args.slice(2).join(' ')
    /** It mounts what is there when it begins, and never again. The scripts of the engine count as there, because the checks have no app in its folder. */
    const begin = (now) => {
      if (!now.isRunning) now.mounts = tableOf(now.script).filter(({ windows }) => existsSync(windows) || basename(windows) === 'avatar-engine')
      now.isRunning = true
    }
    if (command === '-u root --cd / -e bash -s') return ['ready', (now) => {
      begin(now)
      now.script = options.input
      now.ready = /useradd .* (\w+)$/m.exec(options.input)?.[1] ?? null
      return well()
    }]
    if (command === '--cd / -e bash -s') return ['inside', (now) => {
      begin(now)
      const { memoryBytes, swapBytes } = now.wsl.limits
      const sees = [...options.input.matchAll(/mountpoint -q '(.*)' && \[ -([rw]) .*echo "(sees=\d+)"/g)].filter(([, place, how]) => (
        now.hides !== place.split('/').at(-1) && now.mounts.some(({ linux, isWritable }) => linux === place.replaceAll('\'\\\'\'', '\'') && (how === 'r' || isWritable))
      )).map(([, , , line]) => line)
      // A Linux sees a little less than it was given.
      return well([`user=${now.inside.user}`, ...sees, `memory=${Math.floor(memoryBytes * .95 / 1024)}`, `swap=${swapBytes / 1024}`, `card=${now.card}`, ''].join('\n'))
    }]
    const [, , , , program, script, root, step, ...words] = args.slice(1)
    if (args.slice(2, 5).join(' ') !== '--cd / -e' || program !== 'bash' || !script.endsWith('/avatar-engine/install.sh') || root !== '~/midnight-avatars/avatar-engine' || steps[step] === undefined) return undefined
    return [step, (now) => {
      begin(now)
      // It reaches nothing of Windows but through what is mounted.
      const unseen = [script, ...words.filter(word => word.startsWith('/mnt/'))].find(path => !now.mounts.some(({ linux }) => path.startsWith(`${linux}/`)))
      if (unseen !== undefined) return { code: 127, out: '', err: `bash: ${unseen}: No such file or directory` }
      // What it starts ends with its input, which has to stay open for that.
      if (options.input !== undefined) now.violations.push(`${step}: its input was closed`)
      return steps[step](now, words, options)
    }]
  }

  const run = async (program, args, options) => {
    const [name, act] = meaning(program, args, options) ?? []
    change((now) => {
      now.calls.push(name === 'look' ? 'look' : name === undefined ? '?' : [name, ...args.slice(name === 'prepare' ? 99 : 0)].join(' '))
      if (name === undefined) now.violations.push([program, ...args].join(' '))
      // The program that Windows has in its place offers to install WSL, and waits for a key.
      else if (basename(program) === 'wsl.exe' && now.wsl.version === undefined) now.violations.push(`${name}: wsl.exe was started without WSL`)
      if (name !== undefined && !['look', 'prepare'].includes(name) && !(options.ms > 0)) now.violations.push(`${name}: without a time limit`)
    })
    if (name === undefined) return failed('E_INVALIDARG')
    const point = async (when) => {
      if (process.env.WORLD_DIES === `${name} ${when}`) process.kill(process.pid)
      return await at.get(`${name} ${when}`)?.(options, change)
    }
    const early = await point('before')
    if (early !== undefined) return early
    let ran
    change((now) => {
      ran = act(now)
      if (process.env.WORLD_DIES !== `${name} middle`) return
      // Half of it: Windows knows the Linux already, or a file was written and is in no note.
      if (name === 'import') now.inside.user = 'nobody'
      else if (now.inside.files !== undefined) now.inside.files = Object.fromEntries(Object.entries(now.inside.files).slice(0, -1))
    })
    await point('middle')
    return await point('after') ?? ran
  }
  return { file, run, read, change, at }
}

/** What a step does that goes on until it is broken off. */
export const until = ({ signal }) => new Promise((resolve) => {
  signal.addEventListener('abort', () => { resolve({ code: undefined, out: '', err: '' }) }, { once: true })
})
export { failed }
