// Makes archives for the checks, also such as no honest program would make.
import { crc32 } from 'node:zlib'

/** An archive of files, each `[name, content]`, or `[name, target, true]` for a link. They are stored as they are, not made smaller. */
export function zipOf(files) {
  const [bodies, heads] = [[], []]
  let at = 0
  for (const [name, content, isLink = false] of files) {
    const [path, body] = [Buffer.from(name), Buffer.from(content)]
    // What both headers have in common, from the version needed to the length of the name.
    const common = Buffer.alloc(24)
    common.writeUInt16LE(20, 0)
    common.writeUInt16LE(0x5a21, 8)
    common.writeUInt32LE(crc32(body), 10)
    common.writeUInt32LE(body.length, 14)
    common.writeUInt32LE(body.length, 18)
    common.writeUInt16LE(path.length, 22)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    common.copy(local, 4)
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    // Made on Unix, when it is to have a link in it.
    head.writeUInt16LE(isLink ? 0x0314 : 20, 4)
    common.copy(head, 6)
    head.writeUInt32LE(isLink ? 0xa1ff0000 : 0, 38)
    head.writeUInt32LE(at, 42)
    bodies.push(local, path, body)
    heads.push(head, path)
    at += local.length + path.length + body.length
  }
  const list = Buffer.concat(heads)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...bodies, list, end])
}
