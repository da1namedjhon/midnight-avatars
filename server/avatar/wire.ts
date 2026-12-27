/**
 * Records on a byte stream: how the face service talks over its pipes, and how
 * the server passes pictures on to the page.
 *
 * One record is a little-endian header length (u32), a little-endian body length
 * (u32), the header as UTF-8 JSON, and the body as it is.
 * `avatar-engine/wire.py` and the page's `voice-face-wire.ts` are the other ends.
 *
 * @module avatar/wire
 */

/** What a record says; its `type` names the rest. */
export type Header = Readonly<Record<string, unknown>>

export interface WireRecord {
  readonly header: Header
  readonly body: Buffer
}

const LENGTHS = 8
const MAX_HEADER = 64 * 1024
const MAX_BODY = 64 * 1024 * 1024
const NO_BODY = Buffer.alloc(0)

/**
 * Build one record.
 * @param header - what it says.
 * @param body - the bytes it carries.
 * @returns the bytes to write.
 */
export function encodeRecord(header: Header, body: Buffer = NO_BODY): Buffer {
  const text = Buffer.from(JSON.stringify(header), 'utf8')
  const lengths = Buffer.allocUnsafe(LENGTHS)
  lengths.writeUInt32LE(text.length, 0)
  lengths.writeUInt32LE(body.length, 4)
  return Buffer.concat([lengths, text, body])
}

/** Puts records together from chunks of any size. */
export class RecordReader {
  private parts: Buffer[] = []
  private size = 0

  /**
   * Take a chunk.
   * @param chunk - the next bytes of the stream.
   * @returns the records it completed.
   * @throws Error when the stream is not one of records; nothing after that can be read.
   */
  push(chunk: Buffer): WireRecord[] {
    this.parts.push(chunk)
    this.size += chunk.length
    const records: WireRecord[] = []
    for (;;) {
      if (this.size < LENGTHS) return records
      const start = this.take(LENGTHS, false)
      const [header, body] = [start.readUInt32LE(0), start.readUInt32LE(4)]
      if (header > MAX_HEADER || body > MAX_BODY) throw new Error(`record of ${header} + ${body} bytes`)
      if (this.size < LENGTHS + header + body) return records
      const whole = this.take(LENGTHS + header + body, true)
      const parsed: unknown = JSON.parse(whole.toString('utf8', LENGTHS, LENGTHS + header))
      if (typeof parsed !== 'object' || parsed === null) throw new Error('record without a header')
      records.push({ header: parsed as Header, body: whole.subarray(LENGTHS + header) })
    }
  }

  /** The first bytes in one piece. Joined only when they are complete, so a large record is not copied per chunk. */
  private take(count: number, remove: boolean): Buffer {
    const first = this.parts[0]
    if (first === undefined || first.length < count) {
      const joined = Buffer.concat(this.parts)
      this.parts = [joined]
      return this.take(count, remove)
    }
    const taken = first.subarray(0, count)
    if (remove) {
      const rest = first.subarray(count)
      if (rest.length === 0) this.parts.shift()
      else this.parts[0] = rest
      this.size -= count
    }
    return taken
  }
}
