"""Records on a pipe, both ways between the server and a talking face process.

One record is a little-endian header length (u32), a little-endian body length
(u32), the header as UTF-8 JSON, and the body as it is. `server/avatar/wire.ts`
is the other end.
"""
import json
import os
import queue
import struct
import threading
import traceback

_LENGTHS = struct.Struct("<II")
# A header is a few numbers and names, and a body one picture or one sentence of sound.
MAX_HEADER = 64 * 1024
MAX_BODY = 64 * 1024 * 1024


def _exactly(stream, size):
    """Read `size` bytes, or None when the stream ends first."""
    parts = []
    while size > 0:
        part = stream.read(size)
        if not part:
            return None
        parts.append(part)
        size -= len(part)
    return b"".join(parts)


def read_record(stream):
    """The next (header, body), or None at the end of the stream."""
    lengths = _exactly(stream, _LENGTHS.size)
    if lengths is None:
        return None
    header_size, body_size = _LENGTHS.unpack(lengths)
    if header_size > MAX_HEADER or body_size > MAX_BODY:
        raise ValueError(f"record of {header_size} + {body_size} bytes")
    header = _exactly(stream, header_size)
    body = _exactly(stream, body_size)
    if header is None or body is None:
        return None
    return json.loads(header), body


def follow(stream, act):
    """Hand every record to `act`, and return once the stream has ended, whatever `act` is doing then.

    `act` may have to wait for something to be written, and once the server is gone nobody takes that any
    more. If the records were read by the same thread, the end of the stream would never be seen: the process
    would stay for ever and keep the graphics card.
    """
    todo = queue.SimpleQueue()

    def work():
        try:
            while True:
                act(*todo.get())
        except Exception:  # noqa: BLE001 - whoever does not listen any more must not go on
            traceback.print_exc()
            os._exit(1)

    threading.Thread(target=work, daemon=True).start()
    while (record := read_record(stream)) is not None:
        todo.put(record)


def write_record(stream, header, body=b""):
    """Write one record and flush it."""
    raw = json.dumps(header, separators=(",", ":")).encode()
    stream.write(_LENGTHS.pack(len(raw), len(body)) + raw)
    if body:
        stream.write(body)
    stream.flush()
