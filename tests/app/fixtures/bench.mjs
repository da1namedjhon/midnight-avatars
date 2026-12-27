// A setup whose folder, PC and files are made up: the lists of the app, but small files of our own from a server on this PC. Nothing in the checks
// goes to the internet.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { Downloads } from '../../../server/setup/downloads.ts'
import { FaceSetup } from '../../../server/setup/face.ts'
import { lookAtWsl, OwnLinux } from '../../../server/setup/linux.ts'
import { SetupLock } from '../../../server/setup/lock.ts'
import { FetchedRecord } from '../../../server/setup/record.ts'
import { SampleSetup } from '../../../server/setup/samples.ts'
import { Setup } from '../../../server/setup/setup.ts'
import { FetchLine } from '../../../server/voice/fetch-line.ts'
import { ModelFetcher } from '../../../server/voice/model-fetch.ts'
import { talkModels, whisperModels } from '../../../server/voice/models.ts'
import { GOOD_WSL, worldAt } from './linux-world.mjs'
import { zipOf } from './zip.mjs'

/** Something like chance, but the same for the same name in every process. */
const made = (name, bytes) => createHash('shake256', { outputLength: bytes }).update(name).digest()

/** What the server has, by the names of the files. The programs are none that anybody could start. */
export const contents = {
  'whisper-bin-x64.zip': zipOf([['Release/', ''], ['Release/whisper-server.exe', made('small program', 40_000)], ['Release/whisper.dll', 'library'], ['Release/whisper-cli.exe', 'another program']]),
  'whisper-bin-win-cuda-12.4.0-x64.zip': zipOf([['Release/whisper-server.exe', made('large program', 60_000)], ['Release/cublas64_12.dll', 'library']]),
}
const contentOf = url => contents[basename(url)] ??= made(basename(url), 200_000)

/** The lists of the app with the files of the bench in them. */
export function modelsIn(dir, base) {
  const [tools, models] = [join(dir, 'tools'), join(dir, 'models')]
  const whisper = { program: join(tools, 'whisper', 'whisper-server.exe'), cudaProgram: join(tools, 'whisper-cuda', 'whisper-server.exe'), modelsDir: join(models, 'whisper') }
  const lists = [
    ...talkModels({ kokoroModelDir: join(models, 'kokoro'), kokoroDtype: 'fp32', turnModelPath: join(models, 'turn.onnx'), vadModelPath: join(models, 'vad.onnx') }),
    ...whisperModels({ ...whisper, downloadsDir: join(dir, 'downloads') }),
  ]
  const small = ({ url, path, unpacked }) => {
    const content = contentOf(url)
    return { url: `${base}/${basename(url)}`, path, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), ...unpacked && { unpacked: { ...unpacked, bytes: 100_000 } } }
  }
  return { whisper, models: lists.map(model => ({ ...model, files: model.files.map(small) })) }
}

/** A PC that can have every part. */
export const GOOD_PC = {
  build: 26_100, isArm: false, memoryBytes: 32 * 2 ** 30, processors: 16,
  card: { name: 'NVIDIA GeForce RTX 4070', gigabytes: 12, driver: '581.15' },
  linux: [{ name: 'Ubuntu', version: 2 }], wsl: GOOD_WSL,
}
const CLAUDE = { program: 'there', signedIn: 'yes', terminal: 'works', says: 'Nothing stands in the way.' }

/** A list for the face with a few small files in every group. The last one comes with a release, and there is none. */
export function faceFilesIn(base) {
  const file = (group, name, more) => {
    const content = contentOf(basename(name))
    const url = `${base}/${encodeURIComponent(basename(name))}`
    return { name, group, url, second: `${base}/second/${encodeURIComponent(basename(name))}`, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), unpacked: 2 * content.length, ...more }
  }
  return {
    made: 500_000,
    files: [
      file('linux', 'ubuntu.tar.gz'),
      file('python', 'cpython+1.tar.gz', { to: 'ditto/env' }),
      file('sources', 'ditto/core/crop.py', { to: 'ditto/vendor/ditto/core/crop.py' }),
      file('packages', 'big_libs-1.0-py3-none-any.whl', { package: 'big-libs', version: '1.0', leaveOut: ['big_libs/lib_win_*', 'big_libs/lib_sm80.so*'] }),
      file('packages', 'small-2.0+x-py3-none-any.whl', { package: 'small', version: '2.0+x' }),
      file('models', 'models/decoder.pth', { to: 'ditto/models/decoder.pth' }),
      { ...file('own', 'depth.onnx', { to: 'life/depth.onnx' }), url: undefined, second: undefined },
    ],
  }
}

/** A file of an avatar, which is small. */
const filmIn = (file) => {
  const film = contentOf(file)
  return { file, bytes: film.length, sha256: createHash('sha256').update(film).digest('hex'), unpacked: 3 * film.length }
}

/** An avatar that comes with the app, with small films. */
export function sampleOf(id, more = {}) {
  return {
    id, name: `${id[0].toUpperCase()}${id.slice(1)}`, voice: 'af_heart', effect: 'embers', colour: '#aa33bb', line: `The line of ${id}.`,
    persona: `${id} is made up.`, story: `# Who ${id} is\n\nMade up as well.\n`, picture: `${id}.jpg`,
    film: filmIn(`avatar-${id}.zip`), ...more,
  }
}
/** One whose HD comes along as well. */
export const sharpSampleOf = (id, more = {}) => sampleOf(id, { hd: filmIn(`avatar-${id}-hd.zip`), ...more })

/** A setup in a folder. `change` can replace its models, its PC, and whatever else it works with. */
export function setupIn(dir, base, { pc: { wsl: _, ...pc } = GOOD_PC, models = m => m, fetching = {}, world = worldAt(`${dir}.world.json`), app = join(dir, 'app'), facesDir = join(dir, 'avatars'), faceFiles = list => list, face: faceMore = {}, samples: samplesOf = [], hasRelease = true, free = async () => 1e13, ...more } = {}) {
  const { whisper, models: listed } = modelsIn(dir, base)
  const wanted = models(listed)
  const [there, removed, told] = [[], [], []]
  const downloadsDir = join(dir, 'downloads')
  const [lock, record] = [new SetupLock(join(downloadsDir, 'at-work.lock')), new FetchedRecord(dir)]
  const line = new FetchLine()
  const fetcher = new ModelFetcher({ models: wanted, downloadsDir, record, lock, line, info: (text) => { told.push(text) }, onThere: (id) => { there.push(id) }, pauses: [20, 20, 20], ...fetching })
  // Its limits come from the made-up PC, not from the memory of this one or a file of its user.
  const linux = new OwnLinux(join(dir, 'linux'), world.run, async () => {
    const wsl = await lookAtWsl(join(dir, 'linux'), world.run, 0, '')
    return wsl && { ...wsl, limits: world.read().wsl.limits }
  })
  const list = faceFiles(faceFilesIn(base))
  const info = (text) => { told.push(text) }
  const downloads = () => new Downloads({ downloadsDir, filesDir: join(app, 'files'), record, lock, line, info, pauses: [20, 20, 20], ...fetching })
  const face = new FaceSetup({
    list, app, data: dir, facesDir, downloadsDir, downloads: downloads(), notePath: join(dir, 'face.json'), menuDir: join(dir, 'menu', 'MidnightAvatars'), linux, lock, info,
    bootedAt: () => 0, ...faceMore,
  })
  const samples = new SampleSetup({
    samples: samplesOf, releaseUrl: name => hasRelease ? `${base}/${name}` : undefined, downloads: downloads(), lock, face, info, free,
    onTaken: (id) => { setup.taken(id) }, onFailed: (id, isHd) => { setup.failed(id, isHd) },
  })
  const setup = new Setup({
    app: { version: '0.0.0', folder: dir, dataFolder: dir }, path: join(dir, 'setup.json'), models: wanted, fetcher, face, samples, lock, record, whisper,
    look: async () => ({ ...pc, wsl: await linux.look() }), claude: { state: () => Promise.resolve(CLAUDE) }, onRemoved: () => { removed.push(1) }, ...more,
  })
  const part = async id => (await setup.state()).parts.find(one => one.id === id)
  const avatar = async id => (await setup.state()).avatars.list.find(one => one.id === id)
  return { dir, setup, fetcher, face, samples, list, linux, world, lock, record, whisper, models: wanted, there, removed, told, part, avatar, facesDir }
}

/** The server. `how` says by the name of a file how it answers when that is not as usual; `asked` is what was asked of it. */
export async function serve() {
  const [how, asked] = [new Map(), []]
  const server = createServer((req, res) => {
    const name = decodeURIComponent(basename(req.url))
    /** The same file at its second address is another one for `how` and `asked`. */
    const at = req.url.startsWith('/second/') ? `second/${name}` : name
    const content = contents[name]
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    asked.push(from === 0 ? at : `${at} from ${from}`)
    const usual = () => {
      if (from === 0) res.end(content)
      else res.writeHead(206, { 'content-range': `bytes ${from}-${content.length - 1}/${content.length}` }).end(content.subarray(from))
    }
    /** Send no more than so many bytes, and then nothing. */
    const upTo = (bytes) => {
      const head = { 'content-length': content.length - from, 'content-range': `bytes ${from}-${content.length - 1}/${content.length}` }
      res.writeHead(from === 0 ? 200 : 206, head).write(content.subarray(from, from + bytes))
    }
    const answer = how.get(at) ?? usual
    answer({ usual, upTo, res, from })
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { base: `http://127.0.0.1:${server.address().port}`, how, asked, close: () => { server.closeAllConnections(); server.close() } }
}
