/**
 * The files the browser's voice activity detector loads: onnxruntime-web's
 * plain WebAssembly build and the Silero VAD v5 model.
 *
 * `ort.wasm.min.mjs` is the CPU-only entry. It loads its siblings by name from
 * `ort.env.wasm.wasmPaths`: `ort-wasm-simd-threaded.mjs`, which loads
 * `ort-wasm-simd-threaded.wasm`. The larger `.jsep` pair belongs to the WebGPU
 * builds and is never requested by this entry.
 *
 * The runtime comes from the copy `@huggingface/transformers` already installs,
 * found through that package's own dependency chain, so no version is named
 * here. The model is not in the repository; its path is a setting, and a
 * missing file answers 503 with that path.
 *
 * Only the names in the table are served, and a name is a table key, never a
 * path, so no request can reach another file.
 *
 * @module talk/vad-files
 */

import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** Path prefix the files are served under. */
export const VAD_ROUTE = '/voice/vad'

/** The model's served name. */
export const VAD_MODEL_FILE = 'silero_vad.onnx'

/** The onnxruntime-web files served, with their media types. */
const RUNTIME_FILES: readonly (readonly [string, string])[] = [
  ['ort.wasm.min.mjs', 'text/javascript'],
  ['ort-wasm-simd-threaded.mjs', 'text/javascript'],
  ['ort-wasm-simd-threaded.wasm', 'application/wasm'],
]

/** One servable file. */
export interface VadFile {
  /** Absolute path on disk, or undefined when its package was not found. */
  path: string | undefined
  /** Media type. */
  type: string
}

/**
 * Find the installed onnxruntime-web build.
 * @returns its `dist` directory, or undefined when the package is not installed.
 */
export function onnxRuntimeDir(): string | undefined {
  try {
    const transformers = createRequire(import.meta.url).resolve('@huggingface/transformers')
    return dirname(createRequire(transformers).resolve('onnxruntime-web'))
  } catch {
    // Not installed: the routes say so, and the rest of the voice works.
    return undefined
  }
}

/**
 * Build the table of servable files.
 * @param runtimeDir - onnxruntime-web's `dist` directory, when found.
 * @param modelPath - the Silero VAD model on disk.
 * @returns the files by served name.
 */
export function vadFiles(runtimeDir: string | undefined, modelPath: string): ReadonlyMap<string, VadFile> {
  return new Map<string, VadFile>([
    ...RUNTIME_FILES.map(([name, type]): [string, VadFile] => [
      name, { path: runtimeDir === undefined ? undefined : join(runtimeDir, name), type },
    ]),
    [VAD_MODEL_FILE, { path: modelPath, type: 'application/octet-stream' }],
  ])
}

/** Answer with a JSON error. */
function refuse(res: ServerResponse, status: number, error: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error }))
}

/**
 * Serve one file of the table.
 * @param files - the table from {@link vadFiles}.
 * @param req - a GET or HEAD request under {@link VAD_ROUTE}.
 * @param res - the response to complete.
 * @returns when the response has been started.
 */
export async function serveVadFile(files: ReadonlyMap<string, VadFile>, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    refuse(res, 405, `voice-agent: use GET ${VAD_ROUTE}/<file>`)
    return
  }
  const name = new URL(req.url ?? '/', 'http://x').pathname.slice(VAD_ROUTE.length + 1)
  const file = files.get(name)
  if (file === undefined) {
    refuse(res, 404, `voice-agent: no such file; known files are ${[...files.keys()].join(', ')}`)
    return
  }
  if (file.path === undefined) {
    refuse(res, 503, 'voice-agent: onnxruntime-web is not installed; install the packages of this app')
    return
  }
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(file.path)
  } catch {
    refuse(res, 503, `voice-agent: ${file.path} is missing`)
    return
  }
  const etag = `"${Number(info.size).toString(16)}-${Math.trunc(Number(info.mtimeMs)).toString(16)}"`
  const headers = { 'ETag': etag, 'Cache-Control': 'public, max-age=3600' }
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers)
    res.end()
    return
  }
  res.writeHead(200, { ...headers, 'Content-Type': file.type, 'Content-Length': Number(info.size) })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const stream = createReadStream(file.path)
  // The headers are out, so a read failure can only cut the response short.
  stream.on('error', () => { res.destroy() })
  res.on('close', () => { stream.destroy() })
  stream.pipe(res)
}
