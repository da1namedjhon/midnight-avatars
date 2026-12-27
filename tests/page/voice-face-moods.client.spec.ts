// Going over from one of a face's clips to another, with clips and a clock the test
// plays: a clip takes its time to be sought, shows a picture for a while after its
// clock has gone on, and runs apart from the others. What is checked in every drawing
// is what an eye would see: that two pictures shown at once are the same picture. The
// same holds when a clip is replaced by itself in another size, however long that one
// takes to be sought, and the one before is given back once and not a moment too early.
// And it holds whatever is wanted when, while every change is as short as the last one, a smile's too.
import { describe, expect, it } from 'vitest'
import { FACE_FPS } from '../../page/voice-face-frames.ts'
import type { FaceMood } from '../../page/voice-face-host.ts'
import { CHANGE_MS, createMoodClips, dissolveMs } from '../../page/voice-face-moods.ts'
import type { MoodClip, MoodClips } from '../../page/voice-face-moods.ts'

const LENGTH = 674
const TICK = 15

interface Image { readonly mood: FaceMood; readonly n: number; readonly of: Played }

/** A clip as a browser plays it. */
class Played implements MoodClip<Image> {
  rate = 1
  playing = false
  readonly seeks: number[] = []
  taken = 0
  /** How often it was given back; nothing may be asked of it after that. */
  released = 0
  private place = 0
  private target: { readonly to: number; until: number } | null = null
  /** For how long after a start or a seek the pictures trail the clock, in pictures. */
  private trail = 0

  constructor(
    readonly mood: FaceMood, private readonly time: { now: number }, private readonly seekMs: number, private readonly length = LENGTH,
  ) {}

  release(): void { this.released += 1 }

  at(): number { return this.target?.to ?? this.place }
  seeking(): boolean { return this.target !== null }
  seek(to: number): void {
    this.seeks.push(to)
    this.target = { to, until: this.time.now + this.seekMs }
  }

  play(rate: number): void {
    if (!this.playing) this.trail = 3
    this.playing = true
    this.rate = rate
  }

  pause(): void { this.playing = false }
  grab(): { n: number; image: Image; close: () => void } | null {
    expect(this.released, 'a picture out of a clip that was given back').toBe(0)
    if (this.target !== null) return null
    this.taken += 1
    const n = Math.floor((this.place - Math.max(0, Math.round(this.trail)) + LENGTH) % LENGTH) % this.length
    return { n, image: { mood: this.mood, n, of: this }, close: () => { this.taken -= 1 } }
  }

  /** Let time pass. */
  run(ms: number): void {
    if (this.target !== null) {
      if (this.time.now < this.target.until) return
      this.place = this.target.to
      this.target = null
      this.trail = 2
      return
    }
    if (!this.playing) return
    this.place = (this.place + ms * FACE_FPS / 1_000 * this.rate) % LENGTH
    this.trail = Math.max(0, this.trail - ms / 80)
  }
}

interface Shown { readonly at: number; readonly images: readonly (Image & { readonly share: number })[] }

/** A face with these clips, drawn again and again. */
function rig(options: { moods?: readonly FaceMood[]; seekMs?: number; from?: number; length?: number } = {}) {
  const time = { now: 10_000 }
  const seekMs = options.seekMs ?? 90
  const clips = new Map<FaceMood, Played>()
  const clip = (mood: FaceMood): Played => {
    const one = new Played(mood, time, seekMs, options.length)
    clips.set(mood, one)
    return one
  }
  const places: (Image | null)[] = [null, null]
  const neutral = clip('neutral')
  neutral.play(1)
  if (options.from !== undefined) neutral.seek(options.from)
  const face: MoodClips<Image> = createMoodClips<Image>({
    neutral,
    length: options.length ?? LENGTH,
    put: (place, image) => { places[place] = image },
    empty: (place) => { places[place] = null },
    now: () => time.now,
  })
  /** The clips that took the place of another one. */
  const others: Played[] = []
  for (const mood of options.moods ?? ['thinking', 'smile', 'concerned']) face.add(mood, clip(mood))
  const drawn: Shown[] = []
  /** Whether more clips played at some moment than there were pictures to show. */
  let most = 0
  const run = (
    ms: number, mood: FaceMood, speech: ((sinceMs: number) => number | null) | null = null, covered = speech !== null, next?: FaceMood,
  ): void => {
    for (let since = 0; since < ms; since += TICK) {
      time.now += TICK
      for (const one of [...clips.values(), ...others]) one.run(TICK)
      face.step({ mood, next, speech: speech?.(since) ?? null, covered })
      const share = face.share()
      drawn.push({
        at: time.now,
        images: places.map((image, place) => image === null ? null : { ...image, share: place === 0 ? 1 - share : share })
          .filter(image => image !== null).filter(image => image.share > 0),
      })
      most = Math.max(most, [...clips.values(), ...others].filter(one => one.playing).length)
    }
  }
  return {
    time, clips, face, drawn, run,
    most: () => most,
    clip: (mood: FaceMood): Played => clips.get(mood) ?? expect.fail(`no clip for ${mood}`),
    /** Have another clip take the place of the one for a mood. */
    replace: (mood: FaceMood, takesMs = seekMs): Played => {
      const one = new Played(mood, time, takesMs, options.length)
      others.push(one)
      face.add(mood, one)
      return one
    },
    /** The clip that is seen now, when it is only one. */
    shown: (): Played | undefined => {
      const images = drawn.at(-1)?.images ?? []
      return images.length === 1 ? images[0]?.of : undefined
    },
    /** What is seen now. */
    seen: () => drawn.at(-1)?.images.map(({ mood, share }) => share === 1 ? mood : `${mood} ${share.toFixed(2)}`).join(' + '),
  }
}

const apart = (one: number, other: number): number => {
  const off = ((one - other) % LENGTH + LENGTH) % LENGTH
  return Math.min(off, LENGTH - off)
}

/** Every drawing shows one picture number, there is always one, and how much shows of each moves in small steps. */
function smooth(drawn: readonly Shown[]): void {
  drawn.forEach(({ images, at }, index) => {
    expect(images.length, `at ${at}`).toBeGreaterThan(0)
    expect(new Set(images.map(image => image.n)).size, `at ${at}: ${images.map(({ mood, n }) => `${mood} ${n}`).join(' + ')}`).toBe(1)
    const before = drawn[index - 1]?.images
    if (before === undefined) return
    for (const clip of new Set([...images, ...before].map(image => image.of))) {
      const [now, then] = [images, before].map(list => list.find(image => image.of === clip)?.share ?? 0) as [number, number]
      expect(Math.abs(now - then), `${clip.mood} at ${at}`).toBeLessThan(2 * TICK / CHANGE_MS)
    }
    expect(apart(images[0]?.n ?? NaN, before[0]?.n ?? NaN), `step at ${at}`).toBeLessThanOrEqual(5)
  })
}

describe('a change in silence', () => {
  it('is a dissolve between the same pictures, and only one clip plays before and after it', () => {
    const self = rig()
    self.run(1_000, 'neutral')
    expect([self.most(), self.seen()]).toEqual([1, 'neutral'])
    const from = self.time.now
    self.run(2_000, 'thinking')
    smooth(self.drawn)
    expect(self.seen()).toBe('thinking')
    expect([self.clip('neutral').playing, self.clip('thinking').playing, self.face.changing()]).toEqual([false, true, false])
    expect(self.most()).toBe(2)
    const both = self.drawn.filter(({ images }) => images.length === 2)
    // It begins soon, and takes as long as it is meant to.
    expect((both[0]?.at ?? Infinity) - from).toBeLessThan(700)
    expect((both.at(-1)?.at ?? 0) - (both[0]?.at ?? 0)).toBeGreaterThan(CHANGE_MS - 60)
    expect((both.at(-1)?.at ?? 0) - (both[0]?.at ?? 0)).toBeLessThan(CHANGE_MS + 60)
  })

  it('takes no longer with a smile than with any other mood, whichever it comes from', () => {
    const self = rig({ moods: ['thinking', 'smile', 'amused', 'surprised'] })
    self.run(1_000, 'neutral')
    for (const mood of ['smile', 'amused', 'thinking', 'neutral', 'surprised', 'smile', 'neutral'] as const) {
      const [from, before] = [self.face.wears(), self.drawn.length]
      self.run(1_500, mood)
      expect(self.seen()).toBe(mood)
      const both = self.drawn.slice(before).filter(({ images }) => images.length === 2)
      const took = (both.at(-1)?.at ?? 0) - (both[0]?.at ?? 0)
      expect(Math.abs(took - CHANGE_MS), `${from} to ${mood}: ${took}`).toBeLessThan(60)
    }
    smooth(self.drawn)
  })

  it('is longer in the pictures of speech, where a smile comes slowly and a surprise does not', () => {
    const slow = dissolveMs('neutral', 'smile')
    // 16 pictures of the face service, or 8.
    expect(slow).toBeGreaterThan(16 * 1_000 / FACE_FPS)
    for (const [one, other] of [['smile', 'neutral'], ['amused', 'smile'], ['thinking', 'amused']] as const) expect(dissolveMs(one, other)).toBe(slow)
    for (const [one, other] of [['neutral', 'concerned'], ['surprised', 'smile'], ['amused', 'surprised'], ['smile', 'smile']] as const) {
      expect(dissolveMs(one, other)).toBeGreaterThan(8 * 1_000 / FACE_FPS)
      expect(dissolveMs(one, other)).toBeLessThan(slow)
    }
  })

  it('does so wherever the clip is, also around its end, and however long a seek takes', () => {
    for (const seekMs of [10, 60, 150, 400]) {
      for (const from of [0, 200, LENGTH - 30, LENGTH - 12, LENGTH - 3]) {
        const self = rig({ seekMs, from })
        self.run(600, 'neutral')
        self.drawn.length = 0
        for (const mood of ['smile', 'neutral', 'concerned', 'thinking', 'neutral'] as const) {
          self.run(2_000, mood)
          expect(self.seen(), `seek ${seekMs}, from ${from}`).toBe(mood)
        }
        smooth(self.drawn)
      }
    }
  })

  it('says which picture is shown, and of which moods', () => {
    const self = rig()
    expect([self.face.shown(), self.face.sees('neutral'), self.face.sees('thinking')]).toEqual([null, true, false])
    const seen: string[] = []
    for (let step = 0; step < 200; step += 1) {
      self.run(TICK, step < 30 ? 'neutral' : 'thinking')
      const images = self.drawn.at(-1)?.images ?? []
      expect(self.face.shown()).toBe(images[0]?.n)
      for (const { mood } of images) expect(self.face.sees(mood)).toBe(true)
      const now = (['neutral', 'thinking', 'smile'] as const).filter(mood => self.face.sees(mood)).join(' + ')
      if (seen.at(-1) !== now) seen.push(now)
    }
    expect(seen).toEqual(['neutral', 'neutral + thinking', 'thinking'])
  })

  it('that is no longer wanted before it has begun is never seen', () => {
    const self = rig({ seekMs: 200 })
    self.run(500, 'neutral')
    self.run(150, 'thinking')
    expect([self.face.wears(), self.face.changing()]).toEqual(['neutral', true])
    self.run(1_000, 'neutral')
    expect(self.drawn.every(({ images }) => images.every(({ mood }) => mood === 'neutral'))).toBe(true)
    expect([self.clip('thinking').playing, self.face.changing()]).toEqual([false, false])
  })

  it('that has begun goes back the way it came', () => {
    const self = rig()
    self.run(500, 'neutral')
    while (!self.drawn.some(({ images }) => images.length === 2)) self.run(TICK, 'smile')
    self.run(90, 'smile')
    expect([self.seen()?.includes('+'), self.face.wears()]).toEqual([true, 'smile'])
    self.run(TICK, 'neutral')
    expect(self.face.wears()).toBe('neutral')
    self.run(400, 'neutral')
    expect([self.seen(), self.clip('smile').playing]).toEqual(['neutral', false])
    smooth(self.drawn)
  })

  it('to a third mood goes through the second one', () => {
    const self = rig()
    self.run(500, 'neutral')
    while (!self.drawn.some(({ images }) => images.length === 2)) self.run(TICK, 'thinking')
    self.run(2_000, 'concerned')
    expect(self.seen()).toBe('concerned')
    smooth(self.drawn)
  })

  it('goes on without a jump after the tab was away', () => {
    const self = rig()
    self.run(500, 'neutral')
    while (!self.drawn.some(({ images }) => images.length === 2)) self.run(TICK, 'smile')
    self.time.now += 60_000
    // The browser stopped the one and let the other go on.
    self.clip('neutral').run(3_000)
    self.run(1_500, 'smile')
    expect(self.seen()).toBe('smile')
    // Both stood still in the picture meanwhile, or were a single picture apart.
    for (const { images } of self.drawn) expect(apart(images[0]?.n ?? NaN, images.at(-1)?.n ?? NaN)).toBeLessThanOrEqual(1)
  })
})

describe('under speech', () => {
  const speech = (from: number) => (since: number): number => from + since * FACE_FPS / 1_000

  it('the other clip takes the place without a fade, and goes on where the speech ends', () => {
    const self = rig()
    self.run(500, 'thinking', null)
    self.run(1_500, 'thinking')
    const from = self.clip('thinking').at() + 1
    // While the mouth opens nothing is changed: that can still be seen.
    self.run(75, 'smile', speech(from), false)
    expect([self.seen(), self.face.changing()]).toEqual(['thinking', false])
    self.drawn.length = 0
    self.run(900, 'smile', speech(from + 2))
    // Nothing of it is half there, not even for a moment.
    expect(self.drawn.every(({ images }) => images.length === 1)).toBe(true)
    expect([self.seen(), self.face.late('smile'), self.clip('thinking').playing]).toEqual(['smile', false, false])
    const end = speech(from + 2)(900)
    self.run(TICK, 'smile')
    expect(apart(self.drawn.at(-1)?.images[0]?.n ?? NaN, end)).toBeLessThanOrEqual(1)
  })

  it('a clip that is far from the speech is brought to it before that ends, and is late until then', () => {
    const self = rig({ seekMs: 120 })
    self.run(500, 'neutral')
    self.run(TICK * 2, 'neutral', speech(300))
    expect(self.face.late('neutral')).toBe(true)
    self.run(800, 'neutral', speech(301))
    expect(self.face.late('neutral')).toBe(false)
    expect(self.clip('neutral').seeks).toHaveLength(1)
    self.run(TICK, 'neutral')
    expect(apart(self.drawn.at(-1)?.images[0]?.n ?? NaN, speech(301)(800))).toBeLessThanOrEqual(1)
  })

  it('a sentence too short for the clip to come is late, but only for the mood it was said in', () => {
    const self = rig({ seekMs: 200 })
    self.run(500, 'neutral')
    self.run(90, 'smile', speech(self.face.at()))
    expect(self.face.late('smile')).toBe(true)
    // Interrupted: neutral is what it wears already.
    expect(self.face.late('neutral')).toBe(false)
    self.run(TICK, 'neutral')
    expect([self.seen(), self.face.changing(), self.clip('smile').playing]).toEqual(['neutral', false, false])
  })

  it('that covers a change under way ends it', () => {
    const self = rig()
    self.run(500, 'neutral')
    while (!self.drawn.some(({ images }) => images.length === 2)) self.run(TICK, 'thinking')
    self.run(1_000, 'smile', speech(self.face.at()))
    expect([self.seen(), self.face.wears()]).toEqual(['smile', 'smile'])
    expect([...self.clips.values()].filter(one => one.playing).map(one => one.mood)).toEqual(['smile'])
  })
})

describe('whatever is wanted when', () => {
  const playing = (self: ReturnType<typeof rig>): FaceMood[] => [...self.clips.values()].filter(one => one.playing).map(({ mood }) => mood)

  it('a mood that comes soon has its clip there already, unseen, and begins at once', () => {
    const self = rig({ seekMs: 200 })
    self.run(500, 'neutral')
    expect(self.face.ready('concerned')).toBe(false)
    self.run(1_000, 'neutral', null, false, 'concerned')
    expect([self.face.ready('concerned'), self.seen(), self.face.changing(), self.face.wears()]).toEqual([true, 'neutral', false, 'neutral'])
    self.run(TICK * 3, 'concerned')
    expect(self.seen()).toMatch(/concerned/)
    self.run(500, 'concerned')
    smooth(self.drawn)
    // One that does not come after all stands still again.
    self.run(1_500, 'neutral')
    self.run(1_000, 'neutral', null, false, 'smile')
    expect(self.clip('smile').playing).toBe(true)
    self.run(100, 'neutral')
    expect(playing(self)).toEqual(['neutral'])
  })

  it('no two pictures are of different numbers, nothing jumps, and no change stops on the way', () => {
    let state = 7
    const random = (): number => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
      return state / 2_147_483_648
    }
    const moods = ['neutral', 'smile', 'thinking', 'concerned'] as const
    const one = (): FaceMood => moods[Math.floor(random() * moods.length)] ?? 'neutral'
    for (let time = 0; time < 12; time += 1) {
      const self = rig({ seekMs: 30 + 200 * random(), from: Math.floor(random() * LENGTH) })
      self.run(600, 'neutral')
      self.drawn.length = 0
      for (let step = 0; step < 40; step += 1) self.run(60 + 1_400 * random(), one(), null, false, random() < 0.5 ? one() : undefined)
      smooth(self.drawn)
      // A change can turn back once, and the next one can follow at once.
      let since = 0
      for (const { images, at } of self.drawn) {
        if (images.length === 1) since = at
        expect(at - since).toBeLessThan(3 * CHANGE_MS)
      }
      self.run(4_000, 'neutral')
      expect([self.seen(), playing(self)]).toEqual(['neutral', ['neutral']])
      expect([...self.clips.values()].every(({ taken, released }) => taken === 0 && released === 0)).toBe(true)
    }
  })
})

describe('what it is given', () => {
  it('a mood without a clip is neutral, and one can come later', () => {
    const self = rig({ moods: [] })
    self.run(1_000, 'smile')
    expect([self.seen(), self.face.moods(), self.face.changing(), self.most()]).toEqual(['neutral', [], false, 1])
    const smile = new Played('smile', self.time, 50)
    self.clips.set('smile', smile)
    self.face.add('smile', smile)
    expect(self.face.moods()).toEqual(['smile'])
    self.run(1_500, 'smile')
    expect(self.seen()).toBe('smile')
  })

  it('every picture is given back', () => {
    const self = rig()
    for (const mood of ['smile', 'thinking', 'neutral'] as const) {
      self.run(900, mood)
      self.run(700, mood, since => 40 + since / 40)
    }
    expect([...self.clips.values()].map(one => one.taken)).toEqual([0, 0, 0, 0])
  })
})

describe('a clip in the place of the same one', () => {
  const speech = (from: number) => (since: number): number => from + since * FACE_FPS / 1_000

  it('is gone over to without a jump, a gap or a second start, and back again', () => {
    // An HD clip is sought in about a second while the computer is busy.
    for (const seekMs of [60, 300, 900, 1_500]) {
      for (const from of [0, 300, LENGTH - 10]) {
        const self = rig({ from })
        const small = self.clip('neutral')
        self.run(600, 'neutral')
        self.drawn.length = 0
        const large = self.replace('neutral', seekMs)
        self.run(7_000, 'neutral')
        const what = `seek ${seekMs}, from ${from}`
        expect([self.shown() === large, small.playing, small.released], what).toEqual([true, false, 1])
        const again = self.replace('neutral', 60)
        self.run(2_000, 'neutral')
        expect([self.shown() === again, large.playing, large.released], what).toEqual([true, false, 1])
        smooth(self.drawn)
        expect(self.most(), what).toBe(2)
      }
    }
  })

  it('for a mood that is not worn is only kept, and the one before is given back at once', () => {
    const self = rig()
    self.run(500, 'neutral')
    const large = self.replace('smile')
    expect([self.clip('smile').released, self.face.changing(), self.face.moods().includes('smile')]).toEqual([1, false, true])
    self.run(1_000, 'neutral')
    expect([large.playing, large.seeks, self.most()]).toEqual([false, [], 1])
    self.run(2_000, 'smile')
    expect(self.shown()).toBe(large)
  })

  it('given again as it is changes nothing', () => {
    const self = rig()
    self.run(500, 'neutral')
    self.face.add('neutral', self.clip('neutral'))
    self.face.add('smile', self.clip('smile'))
    self.run(500, 'neutral')
    expect([self.face.changing(), self.clip('neutral').released, self.clip('smile').released, self.shown()])
      .toEqual([false, 0, 0, self.clip('neutral')])
  })

  it('that is taken back before it was seen leaves the one that is worn as it was', () => {
    const self = rig()
    self.run(500, 'neutral')
    const large = self.replace('neutral', 900)
    self.run(300, 'neutral')
    self.face.add('neutral', self.clip('neutral'))
    self.run(2_000, 'neutral')
    expect([large.released, large.playing, self.clip('neutral').released, self.shown()]).toEqual([1, false, 0, self.clip('neutral')])
    expect(self.drawn.every(({ images }) => images.every(({ of }) => of !== large))).toBe(true)
  })

  it('that is taken back while it is half seen goes back the way it came', () => {
    const self = rig()
    self.run(500, 'neutral')
    const large = self.replace('neutral')
    while (!self.drawn.some(({ images }) => images.length === 2)) self.run(TICK, 'neutral')
    self.run(90, 'neutral')
    self.face.add('neutral', self.clip('neutral'))
    self.run(1_000, 'neutral')
    expect([large.released, self.clip('neutral').released, self.shown()]).toEqual([1, 0, self.clip('neutral')])
    for (const { images } of self.drawn) expect(new Set(images.map(({ n }) => n)).size).toBe(1)
  })

  it('takes over unseen under speech, and until it can the one before goes on keeping up with it', () => {
    const self = rig({ seekMs: 60 })
    self.run(500, 'neutral')
    const small = self.clip('neutral')
    const large = self.replace('neutral', 900)
    const from = small.at() + 1
    self.run(600, 'neutral', speech(from))
    expect([self.shown(), self.face.late('neutral')]).toEqual([small, false])
    self.run(3_000, 'neutral', speech(from + 600 * FACE_FPS / 1_000))
    expect([self.shown(), self.face.late('neutral'), small.released]).toEqual([large, false, 1])
    expect(self.drawn.every(({ images }) => images.length === 1)).toBe(true)
    self.run(TICK, 'neutral')
    expect(apart(self.drawn.at(-1)?.images[0]?.n ?? NaN, speech(from)(3_600))).toBeLessThanOrEqual(1)
  })

  it('can be the one picture of a face that has no clip', () => {
    const self = rig({ moods: [], length: 1 })
    self.run(300, 'neutral')
    const large = self.replace('neutral')
    self.run(1_000, 'neutral')
    expect([self.shown(), self.clip('neutral').released, self.face.changing()]).toEqual([large, 1, false])
  })
})
