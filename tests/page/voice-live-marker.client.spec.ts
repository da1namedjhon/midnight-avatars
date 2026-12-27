// The marker a page leaves for the one that is loaded in its place: read once,
// refused when it is not one, and never in the way where there is no storage.
import { describe, expect, it } from 'vitest'
import { lastingStorage, MARKER_LASTS_MS, takeLiveMarker, writeLiveMarker } from '../../page/voice-live-marker.ts'
import type { LiveMarker, MarkerStorage } from '../../page/voice-live-marker.ts'

const KEY = 'voice.session'
const MARKER: LiveMarker = { session: 's1', left: { seen: 4, untold: [3, 4] }, muted: true }

function storage(raw?: string) {
  const kept = new Map(raw === undefined ? [] : [[KEY, raw]])
  const of: MarkerStorage = {
    getItem: key => kept.get(key) ?? null,
    setItem: (key, value) => { kept.set(key, value) },
    removeItem: (key) => { kept.delete(key) },
  }
  return { of, kept }
}

describe('the marker', () => {
  it('is read as it was written, and once', () => {
    const { of, kept } = storage()
    writeLiveMarker(of, MARKER)
    expect(takeLiveMarker(of)).toEqual(MARKER)
    expect(kept.size).toBe(0)
    expect(takeLiveMarker(of)).toBeNull()
  })

  it('is nothing when it speaks of no session, and is removed all the same', () => {
    for (const raw of ['', '{', 'null', '3', '"s1"', '{}', '{"session":7}']) {
      const { of, kept } = storage(raw)
      expect(takeLiveMarker(of)).toBeNull()
      expect(kept.size).toBe(0)
    }
  })

  it('can be of a session the host had not named yet, whose page knows nothing of what was told', () => {
    const { of } = storage()
    const nameless: LiveMarker = { session: '', left: undefined, muted: false }
    writeLiveMarker(of, nameless)
    expect(takeLiveMarker(of)).toStrictEqual(nameless)
    writeLiveMarker(of, { ...MARKER, session: '' })
    expect(takeLiveMarker(of)).toEqual({ ...MARKER, session: '' })
  })

  it('leaves the microphone shut when it does not say how it was, and tells of no turn it cannot read', () => {
    for (const left of [undefined, null, 'x', { seen: '4', untold: 3 }, { untold: ['3', null] }]) {
      expect(takeLiveMarker(storage(JSON.stringify({ session: 's1', left })).of))
        .toEqual({ session: 's1', left: { seen: 0, untold: [] }, muted: true })
    }
    expect(takeLiveMarker(storage('{"session":"s1","muted":false}').of)?.muted).toBe(false)
  })

  it('is done without where the browser keeps nothing for the page', () => {
    const blocked = (): never => { throw new DOMException('denied', 'SecurityError') }
    const of: MarkerStorage = { getItem: blocked, setItem: blocked, removeItem: blocked }
    expect(() => { writeLiveMarker(of, MARKER) }).not.toThrow()
    expect(takeLiveMarker(of)).toBeNull()
  })
})

describe('the marker of the phone', () => {
  it('is there for half a day, and not from a time that has not come', () => {
    let now = 1_000_000
    const { of, kept } = storage()
    const phone = lastingStorage(of, () => now)
    writeLiveMarker(phone, MARKER)
    now += MARKER_LASTS_MS - 1
    expect(takeLiveMarker(phone)).toEqual(MARKER)
    expect(kept.size).toBe(0)
    writeLiveMarker(phone, MARKER)
    now += MARKER_LASTS_MS
    expect(takeLiveMarker(phone)).toBeNull()
    writeLiveMarker(phone, MARKER)
    now -= 1
    expect(takeLiveMarker(phone)).toBeNull()
  })

  it('is nothing when it does not say when it was written', () => {
    for (const raw of ['', JSON.stringify(MARKER), `x ${JSON.stringify(MARKER)}`]) {
      expect(takeLiveMarker(lastingStorage(storage(raw).of, () => 5))).toBeNull()
    }
  })

  it('is written when it says something new, and otherwise only now and then', () => {
    let now = 0
    let writes = 0
    const { of } = storage()
    const phone = lastingStorage({ ...of, setItem: (key, value) => { writes += 1; of.setItem(key, value) } }, () => now)
    for (const at of [0, 10, 59_999]) { now = at; writeLiveMarker(phone, MARKER) }
    expect(writes).toBe(1)
    writeLiveMarker(phone, { ...MARKER, muted: false })
    expect(writes).toBe(2)
    now += 60_000
    writeLiveMarker(phone, { ...MARKER, muted: false })
    expect(writes).toBe(3)
  })
})
