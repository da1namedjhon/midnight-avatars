/**
 * JSON over HTTP, for the routes of the app itself and of the setup.
 * @module app/json
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

/** Largest body that is read. */
const BODY_CAP = 65_536

/** Write a JSON answer. */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** Read a small JSON object from a request; null when it is none. */
export async function readObject(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size <= BODY_CAP) chunks.push(chunk as Buffer)
  }
  if (size > BODY_CAP) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}
