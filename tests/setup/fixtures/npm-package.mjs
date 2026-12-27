// A package as npm fetches it, made in memory: a tar file, packed.
import { gzipSync } from 'node:zlib'

/** @param files - pairs of a name and what is in the file. */
export function npmPackage(files) {
  const blocks = []
  for (const [name, content] of files) {
    const data = Buffer.from(content)
    const head = Buffer.alloc(512)
    head.write(`package/${name}`, 0)
    head.write('0000644\0', 100)
    head.write('0000000\0', 108)
    head.write('0000000\0', 116)
    head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    head.write('00000000000\0', 136)
    head.write('        0', 148)
    head.write('ustar\x0000', 257)
    head.write(`${head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(head, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
