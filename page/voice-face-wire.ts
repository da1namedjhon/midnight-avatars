/**
 * Records on the talking face's stream, the way the server writes them: a
 * little-endian header length (u32), a little-endian body length (u32), the
 * header as UTF-8 JSON, and the body as it is. The other end is
 * `server/avatar/wire.ts`. No DOM.
 */

/** One record; `header.type` names the rest of its fields. */
export interface FaceRecord {
  readonly header: Readonly<Record<string, unknown>>
  readonly body: Uint8Array<ArrayBuffer>
}

const LENGTHS = 8
/** A header is a few fields and a body one picture; anything larger is not one of these streams. */
const MAX_HEADER = 65_536
const MAX_BODY = 16_777_216

/** Puts records together from chunks of any size. */
export interface RecordReader {
  /**
   * Take a chunk.
   * @param chunk - the next bytes of the stream.
   * @returns the records it completed.
   * @throws Error when the stream is not one of records.
   */
  push(chunk: Uint8Array): FaceRecord[]
}

/**
 * Build a reader for one stream.
 * @returns the reader, at the start of the stream.
 */
export function createRecordReader(): RecordReader {
  let parts: Uint8Array[] = []
  let size = 0
  /** Bytes the record under way takes in all; its first eight say how many. */
  let need = LENGTHS

  /** Everything held, in one piece. */
  const join = (): Uint8Array<ArrayBuffer> => {
    const whole = new Uint8Array(size)
    let at = 0
    for (const part of parts) {
      whole.set(part, at)
      at += part.length
    }
    return whole
  }

  return {
    push(chunk: Uint8Array): FaceRecord[] {
      parts.push(chunk)
      size += chunk.length
      // Joined only once a record is complete, so a picture is not copied with every chunk of it.
      if (size < need) return []
      const records: FaceRecord[] = []
      const whole = join()
      const view = new DataView(whole.buffer)
      let at = 0
      need = LENGTHS
      while (size - at >= LENGTHS) {
        const header = view.getUint32(at, true)
        const body = view.getUint32(at + 4, true)
        if (header > MAX_HEADER || body > MAX_BODY) throw new Error('The face stream is not readable')
        const end = at + LENGTHS + header + body
        if (end > size) {
          need = end - at
          break
        }
        const text = new TextDecoder().decode(whole.subarray(at + LENGTHS, end - body))
        records.push({ header: JSON.parse(text) as FaceRecord['header'], body: whole.slice(end - body, end) })
        at = end
      }
      parts = [whole.slice(at)]
      size -= at
      return records
    },
  }
}
