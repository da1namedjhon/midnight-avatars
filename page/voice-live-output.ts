/**
 * What the live voice session says and in which order. Sentences arrive one at
 * a time while the model is still writing; each is synthesized the moment it
 * arrives, no more than {@link MAX_SYNTH_IN_FLIGHT} at once, and played through
 * the page's one speaker. The order is that of arrival, except that a reply to
 * the user goes before news of the worker that is still waiting to be told.
 *
 * The unit is the turn. One turn is spoken at a time, and another may only
 * begin while the queue is not held, which is how nothing starts over the user:
 * the session holds the queue from the first voiced frame until their utterance
 * is settled. While a reply is due it goes on holding back the news
 * ({@link LiveOutput.holdNews}), so the reply is what they hear first. A turn
 * already being spoken is not stopped by either; that takes
 * {@link LiveOutput.cut}, which reports what was heard of it.
 *
 * A browser may play no sound on a page nobody has touched yet. The queue is then
 * blocked ({@link LiveOutput.block}): everything in it waits, in its order, and
 * nothing of it counts as heard.
 *
 * A recorded sound of the avatar, such as a chuckle, is an item among the sentences ({@link LiveSound}): it is played in
 * its place and is cut and dropped with its turn. It has no words, so nothing of it is ever reported as heard or shown, and
 * a turn of which only a sound was heard has not begun: once that is over, news and the user's words go first as ever.
 * One that cannot be played is left out without a word. One that fills the wait for a reply is only
 * played at once, before any sentence is there.
 *
 * The talking face draws a sentence for the moment it will be heard, which only this queue can tell. So the engine is given
 * the place of each piece in the order ({@link PieceMood.place}), and is told when the turn of a sentence comes
 * ({@link SentenceAudio.soon}): once as each piece begins that sounds right before it, and as it is played after a silence.
 *
 * **Several avatars.** They speak through this one queue, so there is never more than one voice at a time. Their lines are turns like
 * any others, replies in the order they arrived; between two voices there is a short silence ({@link CHANGE_MS}). Each piece says
 * whose it is ({@link SpokenBy}) and is spoken with that voice, and the face of that avatar says it. What one says that has no face
 * here goes past the others ({@link followOther}). Which line it is and how long it takes is told as soon as its turn
 * has come, which is with the silence before it ({@link LiveOutput.line}): the view goes by that (`voice-face-view.ts`).
 *
 * {@link SentenceVoice} is the engine behind the queue, in the two forms the
 * voice settings name: {@link createKokoroVoice} plays the host's WAVs, in the voice
 * of the chosen face, through the shared player, and {@link createBrowserVoice} hands
 * each sentence to `speechSynthesis`. Both go through `voice-speak.ts`, so the volume and the
 * music duck match every other read. The engine can be exchanged between two
 * turns ({@link LiveOutput.setVoice}), never inside one.
 */

import type { FaceMood, FacePlace } from './voice-face-host.ts'
import { faceSound } from './voice-face-host.ts'
import { faceVoice, faceWinks, followOther, followPiece, followSound, hasFace, pageFace } from './voice-face.ts'
import type { PieceMood } from './voice-face.ts'
import { wavSeconds } from './voice-face-loudness.ts'
import type { SpokenLine } from './voice-face-view.ts'
import { LineError } from './voice-line.ts'
import { recordLine } from './voice-live-host.ts'
import { synthesize } from './voice-local.ts'
import type { Fetch } from './voice-local.ts'
import { isLightMode } from './voice-settings.ts'
import type { VoiceSettings } from './voice-settings.ts'
import {
  LOCAL_UTTERANCE_MAX_CHARS, MAX_SYNTH_IN_FLIGHT, UTTERANCE_MAX_CHARS, browserVoiceFor, cancelSpeech, localChunks,
  prepareSpeech, sharedPlayer, utteranceErrorTitle,
} from './voice-speak.ts'
import { speakableString, splitUtterances } from './voice-text.ts'

/** Whether a sentence answers the user or reports on the worker. */
export type SentenceSource = 'reply' | 'news'

/** How a sentence is meant: what the talking face wears while it is said, or `wink`, which is a smile that begins with a wink. */
export type SentenceMood = Exclude<FaceMood, 'thinking'> | 'wink'

/** Which of several avatars says something. */
export interface SpokenBy {
  /** Where only one of them has a face, it is the first. */
  readonly place: FacePlace
  readonly avatar: string
  /** What it speaks with in this talk, whatever voice is saved for it; '' for the default one. */
  readonly voice: string
}

export interface LiveSentence {
  readonly turn: number
  /** Which sentence of the turn it is; the pieces one is cut into share it. */
  readonly index: number
  readonly text: string
  readonly source: SentenceSource
  readonly mood: SentenceMood
  /** Whose it is while several avatars talk; absent while one does. */
  readonly by?: SpokenBy
}

/** A recording of a human sound. */
export interface SoundMark {
  /** The avatar whose it is. */
  readonly avatar: string
  /** The name of the file: its kind and a number, as `chuckle-1.wav`. */
  readonly file: string
  /** Whether it only fills the wait for the first sentence of a reply. */
  readonly thinking: boolean
}

/** A recorded sound in its place among the sentences of a turn. */
export interface LiveSound extends Pick<LiveSentence, 'turn' | 'index' | 'source' | 'by'> {
  readonly sound: SoundMark
}

/** Anything the queue takes. */
export type LivePiece = LiveSentence | LiveSound

/** What the queue is told while one sentence is on the speaker. */
export interface SentenceCue {
  /** It is audible from now on. */
  onStart(): void
  /**
   * It is over, or it could not be played; called at most once, and never after a cancel.
   * @param problem - why it could not be played, when that is worth showing.
   */
  onEnd(problem?: string): void
  /**
   * The browser lets the page make no sound, so it was not played. In place of {@link onEnd}.
   * @param problem - the same in words, for when waiting would not help.
   */
  onRefused(problem: string): void
}

/** One sentence's audio, on its way or ready. */
export interface SentenceAudio {
  /** Settles once playback could begin at once; rejects when there will be no audio. */
  readonly ready: Promise<unknown>
  /** How long it takes, in seconds; undefined until it is there, and where that cannot be told. */
  seconds?(): number | undefined
  /**
   * Its turn comes: it is the next sentence to be heard, and what is before it has just begun to sound, or there is nothing and
   * {@link play} follows. The queue says it only of audio that is ready, and does not wait for anything.
   */
  soon?(): void
  /**
   * Put it on the speaker, behind whatever is already there.
   * @param cue - the edges to report.
   */
  play(cue: SentenceCue): void
  /** Give up on audio that was never played. */
  drop(): void
}

export interface SentenceVoice {
  /**
   * Cut one sentence to what this engine takes at a time.
   * @param text - the speakable sentence.
   * @param opening - whether it opens its turn, where the wait for sound is the length of the first piece.
   * @returns the pieces in order.
   */
  chunks(text: string, opening: boolean): string[]
  /**
   * Start producing one piece's audio.
   * @param text - the piece.
   * @param said - how it is meant, for the talking face and for a voice that can be coloured.
   * @param by - whose it is while several avatars talk. The browser's own voice is the same for all.
   * @returns its audio.
   */
  prepare(text: string, said: PieceMood, by?: SpokenBy): SentenceAudio
  /**
   * Fetch a recording, which is played as it is. An engine without this plays none.
   * @param sound - the recording.
   * @param place - where it stands in the order, as {@link PieceMood.place}.
   * @param by - whose it is while several avatars talk.
   * @returns its audio.
   */
  record?(sound: SoundMark, place: () => number, by?: SpokenBy): SentenceAudio
  /**
   * Lower the speaker while the user may be interrupting, or bring it back.
   * @param on - true to lower.
   */
  duck(on: boolean): void
  /** Silence the speaker and forget what was queued on it. */
  cancel(): void
}

export interface LiveOutputEvents {
  /** A piece became audible, or was skipped because it has no audio. */
  onSentence(sentence: LiveSentence, audible: boolean): void
  /** A recorded sound became audible. */
  onSound?(sound: LiveSound): void
  /** Synthesis or playback of a piece failed; the rest is still spoken. */
  onError(message: string): void
  /**
   * The browser played nothing of a piece because the page may make no sound.
   * @returns true to keep it and block the queue, false to go on without it as after any other failure.
   */
  onRefused(): boolean
  /** Whether a turn is being spoken may have changed. */
  onChange(): void
}

export interface LiveOutput {
  /**
   * Queue one sentence or one recorded sound.
   * @param piece - the piece as the host sent it; what cannot be spoken or played is dropped.
   */
  add(piece: LivePiece): void
  /**
   * No more sentences are coming for a turn.
   * @param turn - the turn that ended.
   */
  endTurn(turn: number): void
  /**
   * Keep the next turn from starting, or let it.
   * @param on - true to hold.
   */
  hold(on: boolean): void
  /**
   * Keep the next news turn from starting, or let it; replies are not affected.
   * @param on - true to hold news back.
   */
  holdNews(on: boolean): void
  /**
   * Put nothing on the speaker while the browser would not play it, or go on.
   * @param on - true to wait.
   */
  block(on: boolean): void
  /** Lower or restore the speaker; see {@link SentenceVoice.duck}. */
  duck(on: boolean): void
  /**
   * Whether a turn is being spoken: something of it has sounded and there is,
   * or may be, more. A pause between two of its sentences still counts.
   */
  engaged(): boolean
  /** The turn {@link engaged} is about, or null. */
  turn(): number | null
  /** Whether another avatar is about to go on, once the short silence between their voices is over. */
  changing(): boolean
  /** Whose the next reply to be heard is, by the id of one of several avatars; undefined while none waits here. */
  next(): string | undefined
  /**
   * The line of one of several avatars that is being said, or whose turn has come though nobody has heard it yet.
   * @returns null while one avatar talks, while nothing is there to be said, and while that has to wait for something else.
   */
  line(): SpokenLine | null
  /** The piece now audible, or '' between pieces. */
  sounding(): string
  /** Whether anything is still to be said, sounding or not. */
  pending(): boolean
  /** The news turns of which something is still to be said, or is sounding. */
  untold(): number[]
  /** Whether nothing is queued and no turn is open, so that the engine may be exchanged. */
  idle(): boolean
  /**
   * Speak with another engine from the next sentence on. Call it only while
   * {@link idle}: a queued piece is played by the engine that is producing it.
   * @param next - the engine.
   */
  setVoice(next: SentenceVoice): void
  /**
   * Stop the turn being spoken and drop the rest of it. Other turns stay queued.
   * @returns the turn and what was audible of it, or null when none was being spoken.
   */
  cut(): { turn: number; heard: string } | null
  /**
   * Drop every reply that has not sounded yet, because the user has said
   * something newer. News stays queued: nothing they said answers it.
   * @returns the turns dropped.
   */
  dropReplies(): number[]
  /**
   * Drop one turn if nothing of it has sounded yet.
   * @param turn - the turn.
   * @returns what was dropped, in order, for {@link add} to take again; empty when it has sounded or is not queued.
   */
  dropUnheard(turn: number): LivePiece[]
  /** Silence everything and drop the queue. */
  close(): void
}

/** How a queued piece stands. */
interface Progress {
  audio: SentenceAudio | null
  ready: boolean
  /** Whether it has been put on the speaker. */
  handed: boolean
  /** How often it was, so that a refusal of the time before is known as old. */
  tries: number
  sounding: boolean
  /** What was on the speaker when it was last told that its turn comes. */
  toldAt: Item | null
}

/** One queued piece. */
type Item = LivePiece & Progress

/** Whether a piece is a recorded sound. */
const isSound = (piece: LivePiece): piece is LiveSound => 'sound' in piece

/** The words of a piece; undefined when it has none, or there is no piece. */
const textOf = (piece: LivePiece | undefined): string | undefined => piece === undefined || isSound(piece) ? undefined : piece.text

/** Whether whoever says it has no face on the page: one beside the first, where the server does not draw it. */
const isFaceless = (by: SpokenBy | undefined): boolean => by !== undefined && by.place !== 1 && !hasFace(by.avatar)

/** What the face wears during a recorded sound; undefined for what it wears already. */
const soundMood = ({ file }: SoundMark): FaceMood | undefined => /^(?:chuckle|laugh)-/.test(file) ? 'amused' : undefined

/** What the face wears, and the voice is coloured by, for a sentence that is meant so. */
const moodOf = (mood: SentenceMood): FaceMood => mood === 'wink' ? 'smile' : mood

/**
 * What the face of whoever says something wears for a mood. One that cannot look amused smiles, as all did before there was that;
 * for any other the face goes by what it has.
 */
const worn = (mood: FaceMood, by: SpokenBy | undefined): FaceMood => {
  const { face, second, third } = pageFace.view()
  const own = [second, third].find(one => one !== null && one.face.id === by?.avatar)?.face ?? face
  return mood === 'amused' && own?.moods.includes('amused') !== true ? 'smile' : mood
}
/** The same for a mood that there may be none of. */
const wornIf = (mood: FaceMood | undefined, by: SpokenBy | undefined): FaceMood | undefined =>
  mood === undefined ? undefined : worn(mood, by)

/** The turn on the speaker. */
interface ActiveTurn {
  readonly turn: number
  readonly by: SpokenBy | undefined
  /** The pieces that have sounded in full. */
  readonly heard: string[]
  /** How long they took together. */
  seconds: number
  /** Whether anything of it has been audible yet. */
  started: boolean
}

/** How many characters are said in a second, about: for what there is no sound of yet. */
const CHARS_A_SECOND = 15
/** How long a piece takes, in seconds. */
const secondsOf = (item: Item): number => item.audio?.seconds?.() ?? (isSound(item) ? 0 : item.text.length / CHARS_A_SECOND)

/** How long nobody is heard between two voices, in ms: as long as people take when one goes on where the other has stopped. */
export const CHANGE_MS = 300

/** What the queue needs of the page's time. */
export interface OutputClock {
  now(): number
  setTimer(handler: () => void, delayMs: number): number
  clearTimer(id: number): void
}

const PAGE_CLOCK: OutputClock = {
  now: () => performance.now(),
  setTimer: (handler, delayMs) => window.setTimeout(handler, delayMs),
  clearTimer: (id) => { window.clearTimeout(id) },
}

/**
 * The readable half of a thrown value.
 * @param error - whatever a rejected promise carried.
 * @returns the message, or a stand-in for a non-Error rejection.
 */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

/**
 * Build the queue for one session.
 * @param first - the engine to begin with.
 * @param events - the session's sinks.
 * @param clock - the time, which only the silence between two voices needs.
 * @returns the queue, empty and not held.
 */
export function createLiveOutput(first: SentenceVoice, events: LiveOutputEvents, clock = PAGE_CLOCK): LiveOutput {
  let voice = first
  let queue: Item[] = []
  let active: ActiveTurn | null = null
  /** Turns the host has finished, until they leave the queue. */
  const ended = new Set<number>()
  /** Turns that have had their opening sentence, so only the first is cut short. */
  let opened = -1
  /** The last turn of which something could not be spoken. */
  let lost = -1
  let held = false
  let newsHeld = false
  let blocked = false
  let synthesizing = 0
  /** Which of several avatars was heard last, and when that was over; null while one talks. */
  let lastVoice: { readonly avatar: string; readonly until: number } | null = null
  /** Ends the silence between two voices, while there is one. */
  let change: number | null = null

  const remove = (item: Item): void => {
    queue = queue.filter(one => one !== item)
  }

  /** How long nothing is to be heard before a piece, from now on when it is the next one. */
  const silenceBefore = (item: Item): number => {
    if (item.by === undefined) return 0
    const order = inPlayOrder()
    const before = order[order.indexOf(item) - 1]
    if (before !== undefined) return before.by === undefined || before.by.avatar === item.by.avatar ? 0 : CHANGE_MS
    return lastVoice === null || lastVoice.avatar === item.by.avatar ? 0 : Math.max(0, lastVoice.until + CHANGE_MS - clock.now())
  }

  const endChange = (): void => {
    if (change !== null) clock.clearTimer(change)
    change = null
  }

  /** Tell the host, once for a turn, that it could not be spoken as a whole: a yes counts only for a request that was heard to its end. */
  const recordLoss = ({ turn }: Item): void => {
    if (turn === lost) return
    lost = turn
    recordLine({ kind: 'cut', turn })
  }

  const finish = (item: Item, problem: string | undefined): void => {
    if (!queue.includes(item)) return
    remove(item)
    if (item.sounding) {
      lastVoice = item.by === undefined ? null : { avatar: item.by.avatar, until: clock.now() }
      if (active !== null) active.seconds += secondsOf(item)
    }
    if (isSound(item)) {
      pump()
      events.onChange()
      return
    }
    if (problem !== undefined) events.onError(problem)
    if (problem !== undefined || !item.sounding) recordLoss(item)
    if (!item.sounding) events.onSentence(item, false)
    else if (active !== null) active.heard.push(item.text)
    pump()
    events.onChange()
  }

  /** Take back what the speaker would not play, and all that waits behind it there, until the queue is unblocked. */
  const refused = (item: Item, problem: string): void => {
    if (!queue.includes(item) || !item.handed) return
    if (!events.onRefused()) {
      finish(item, problem)
      return
    }
    blocked = true
    for (const one of queue) if (!one.sounding) one.handed = false
    // Nothing of it has been heard, so a reply that comes meanwhile goes first.
    if (active?.started === false) active = null
    events.onChange()
  }

  /** The mood the face wears when a piece begins, by what is heard before it; a sound that changes none does not count. */
  const moodBefore = (item: Item): FaceMood | undefined => {
    const order = inPlayOrder()
    // While another avatar speaks, the face is quiet.
    const moods = order.slice(0, order.indexOf(item))
      .map(one => one.by?.avatar !== item.by?.avatar ? 'neutral' : isSound(one) ? soundMood(one.sound) : moodOf(one.mood))
    return moods.findLast(mood => mood !== undefined)
  }

  const synthesizeItem = (item: Item): void => {
    const place = (): number => inPlayOrder().indexOf(item)
    const { by } = item
    const audio = isSound(item) ? voice.record?.(item.sound, place, by) : voice.prepare(item.text, {
      mood: moodOf(item.mood),
      before: () => moodBefore(item),
      place,
      ...by === undefined ? {} : { silence: () => silenceBefore(item) },
      waits: () => blocked || isHeld(item),
      begun: () => active?.turn === item.turn && active.started,
      onBegun: (start) => { recordLine({ kind: 'face', turn: item.turn, ...start }) },
    }, by)
    if (audio === undefined) return
    synthesizing += 1
    item.audio = audio
    void audio.ready
      .then(() => { item.ready = true }, (error: unknown) => {
        // Dropped with its turn: the abort is our own.
        if (!queue.includes(item)) return
        if (!isSound(item)) {
          events.onError(`Speech error: ${errorText(error)}`)
          recordLoss(item)
          events.onSentence(item, false)
        }
        remove(item)
      })
      .then(() => {
        synthesizing -= 1
        pump()
        events.onChange()
      })
  }

  /** The queue in the order it is spoken: the turn on the speaker, then replies, then news, each as they arrived. */
  const inPlayOrder = (): Item[] => {
    const rank = (item: Item): number => item.turn === active?.turn ? 0 : item.source === 'reply' ? 1 : 2
    return [...queue].sort((one, other) => rank(one) - rank(other))
  }

  /** Keep the synthesizer busy, in the order of playing, up to the limit. */
  const synthesizeAhead = (): void => {
    for (const item of inPlayOrder()) {
      if (synthesizing >= MAX_SYNTH_IN_FLIGHT) return
      if (item.audio === null) synthesizeItem(item)
    }
  }

  /**
   * Whether nothing more is coming for a turn. The host speaks one turn at a time, so a later turn's sentence says this
   * one is over even when its own `turn-end` was lost to a reconnect. An earlier turn's says nothing: it is news this turn
   * went in front of.
   */
  const isOver = (turn: number): boolean => ended.has(turn) || queue.some(item => item.turn > turn)

  /** Let go of the active turn once nothing of it is left to say. */
  const retire = (): void => {
    if (active === null) return
    const { turn, heard, started } = active
    if (queue.some(item => item.turn === turn)) return
    // Only a sound of it has been heard, as while the model thinks. What comes of it later begins it.
    const hasNoWords = started && heard.length === 0
    if (!hasNoWords && !isOver(turn)) return
    ended.delete(turn)
    active = null
  }

  /** Let go of the sounds that fill the wait for a reply and have not begun: the reply is there, or the user speaks. */
  const dropFillers = (): void => {
    for (const item of queue) {
      if (!isSound(item) || !item.sound.thinking || item.handed) continue
      item.audio?.drop()
      remove(item)
    }
  }

  /** Take one turn's pieces out of the queue and give up on their audio. */
  const discard = (turn: number): void => {
    for (const item of queue) if (item.turn === turn) item.audio?.drop()
    queue = queue.filter(item => item.turn !== turn)
    ended.delete(turn)
    if (active?.turn !== turn) return
    active = null
    voice.cancel()
    voice.duck(false)
  }

  /** Whether the next turn may not begin with this piece. */
  const isHeld = (item: Item): boolean => held || (newsHeld && item.source === 'news')

  /** Tell the sentence whose turn comes after what is on the speaker, unless something may still go in front of it. */
  const tellNext = (): void => {
    const order = inPlayOrder()
    const now = order.find(item => item.sounding)
    const next = order.find(item => !item.sounding && !isSound(item))
    if (now === undefined || next === undefined || !next.ready || next.toldAt === now || blocked) return
    if (next.turn !== now.turn && (isHeld(next) || !isOver(now.turn))) return
    next.toldAt = now
    next.audio?.soon?.()
  }

  const hand = (item: Item, audio: SentenceAudio): void => {
    // Nothing is before it, so it is heard right away.
    if (inPlayOrder()[0] === item) audio.soon?.()
    item.handed = true
    item.tries += 1
    const { tries } = item
    audio.play({
      onStart: () => {
        if (!queue.includes(item)) return
        item.sounding = true
        if (active !== null) active.started = true
        if (isSound(item)) events.onSound?.(item)
        else {
          if (item.mood === 'wink' && !isFaceless(item.by)) faceWinks(item.by?.avatar)
          events.onSentence(item, true)
        }
        tellNext()
        events.onChange()
      },
      onEnd: (problem) => { finish(item, problem) },
      onRefused: (problem) => { if (item.tries === tries) refused(item, problem) },
    })
  }

  function pump(): void {
    synthesizeAhead()
    retire()
    tellNext()
    if (blocked) return
    for (;;) {
      const next = inPlayOrder().find(item => !item.handed)
      if (next === undefined || next.audio === null) return
      if (active === null) {
        if (isHeld(next)) return
        // Not before its audio is there: a turn put on the speaker early would
        // start by itself, hold or no hold.
        if (!next.ready) return
        const silence = silenceBefore(next)
        if (silence > 0) {
          change ??= clock.setTimer(() => {
            change = null
            pump()
            events.onChange()
          }, silence)
          return
        }
        endChange()
        active = { turn: next.turn, by: next.by, heard: [], seconds: 0, started: false }
      }
      if (next.turn !== active.turn) return
      hand(next, next.audio)
    }
  }

  return {
    add(piece: LivePiece): void {
      const fresh: Progress = { audio: null, ready: false, handed: false, tries: 0, sounding: false, toldAt: null }
      if (isSound(piece)) {
        const isLate = piece.sound.thinking && (held || blocked || active !== null || queue.length > 0)
        // A recording takes a slow line longer than the sentence behind it, which would wait for it.
        if (voice.record === undefined || isLate || isLightMode()) return
        queue.push({ ...piece, ...fresh })
      } else {
        const text = speakableString(piece.text)
        if (text === '') return
        dropFillers()
        const opening = piece.turn !== opened
        opened = piece.turn
        // One wink to a sentence, however many pieces it is cut into.
        voice.chunks(text, opening).forEach((part, at) => {
          queue.push({ ...piece, text: part, mood: at > 0 && piece.mood === 'wink' ? 'smile' : piece.mood, ...fresh })
        })
      }
      pump()
      events.onChange()
    },
    endTurn(turn: number): void {
      if (active?.turn !== turn && !queue.some(item => item.turn === turn)) return
      ended.add(turn)
      pump()
      events.onChange()
    },
    hold(on: boolean): void {
      if (held === on) return
      held = on
      if (on) dropFillers()
      pump()
      events.onChange()
    },
    holdNews(on: boolean): void {
      if (newsHeld === on) return
      newsHeld = on
      pump()
      events.onChange()
    },
    block(on: boolean): void {
      if (blocked === on) return
      blocked = on
      if (on) dropFillers()
      pump()
      events.onChange()
    },
    duck(on: boolean): void { voice.duck(on) },
    engaged: () => active !== null && active.started,
    turn: () => active?.started === true ? active.turn : null,
    changing: () => change !== null && !held && !blocked && queue.length > 0,
    next: () => inPlayOrder().find(item => !item.sounding && item.source === 'reply')?.by?.avatar,
    line(): SpokenLine | null {
      const [first] = inPlayOrder()
      const its = active ?? (first === undefined || blocked || isHeld(first) ? undefined : first)
      if (its?.by === undefined) return null
      const { turn, by } = its
      const rest = queue.reduce((sum, item) => item.turn === turn ? sum + secondsOf(item) : sum, 0)
      return { turn, avatar: by.avatar, seconds: (active?.seconds ?? 0) + rest, sounds: active?.started === true }
    },
    sounding: () => textOf(queue.find(item => item.sounding)) ?? '',
    pending: () => queue.length > 0,
    untold: () => [...new Set(queue.filter(item => item.source === 'news').map(item => item.turn))],
    idle: () => queue.length === 0 && active === null,
    setVoice(next: SentenceVoice): void { voice = next },
    cut(): { turn: number; heard: string } | null {
      if (active === null) return null
      const { turn, heard } = active
      const cutShort = textOf(queue.find(item => item.sounding))
      discard(turn)
      pump()
      events.onChange()
      return { turn, heard: [...heard, ...cutShort === undefined ? [] : [cutShort]].join(' ') }
    },
    dropReplies(): number[] {
      const spoken = active?.started === true ? active.turn : undefined
      const stale = new Set(queue.filter(item => item.source === 'reply' && item.turn !== spoken).map(item => item.turn))
      for (const turn of stale) discard(turn)
      if (stale.size > 0) pump()
      return [...stale]
    },
    dropUnheard(turn: number): LivePiece[] {
      if (active?.turn === turn && active.started) return []
      const dropped = queue.filter(item => item.turn === turn).map((item): LivePiece => {
        const { index, source, by } = item
        const whose = by === undefined ? {} : { by }
        return isSound(item)
          ? { turn, index, source, sound: item.sound, ...whose }
          : { turn, index, text: item.text, source, mood: item.mood, ...whose }
      })
      if (dropped.length === 0) return []
      discard(turn)
      pump()
      events.onChange()
      return dropped
    },
    close(): void {
      for (const item of queue) item.audio?.drop()
      queue = []
      active = null
      ended.clear()
      endChange()
      voice.cancel()
      voice.duck(false)
    },
  }
}

/** The longest a recording may be on its way; the sentence behind it does not wait for one any longer. */
const SOUND_CAP_MS = 1_500

/** The share of the set volume a reply drops to while the user may be interrupting it. */
const DUCKED_SHARE = 0.2

/**
 * Have the host say a text with the voice of an avatar. The default voice says it when the
 * avatar has none, and when that one fails, because the host may have it no more: an avatar never
 * silences the conversation.
 * @param fetchFn - fetches until the text is given up.
 * @param text - the text.
 * @param mood - how it is meant, which colours either voice.
 * @param by - whose it is while two talk; undefined for the chosen face.
 * @param usual - the default voice, read when it is needed; undefined for that of the host.
 * @param signal - gives the text up.
 * @returns the WAV bytes.
 */
async function synthesizeAsFace(
  fetchFn: Fetch, text: string, mood: FaceMood, by: SpokenBy | undefined, usual: () => string | undefined, signal: AbortSignal,
): Promise<ArrayBuffer> {
  const voice = by === undefined ? await faceVoice() : by.voice
  if (voice === '') return synthesize(fetchFn, text, usual(), mood, signal)
  return synthesize(fetchFn, text, voice, mood, signal).catch((error: unknown) => {
    // That was not the voice, and has been tried for long enough.
    if (error instanceof LineError) throw error
    return synthesize(fetchFn, text, usual(), mood, signal)
  })
}

/**
 * Fetch a recording of an avatar.
 * @param fetchFn - the page's fetch.
 * @param sound - the recording.
 * @param signal - gives it up.
 * @returns the WAV bytes; rejects when the host has no such recording any more.
 */
async function fetchSound(fetchFn: Fetch, { avatar, file }: SoundMark, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetchFn(faceSound(avatar, file), { signal })
  if (!response.ok) throw new Error(`The recording ${file} is not there`)
  return await response.arrayBuffer()
}

/**
 * How long a sound is, for {@link SentenceAudio.seconds}.
 * @param wav - its bytes, on their way.
 * @returns tells it once they are there.
 */
function lengthOf(wav: Promise<ArrayBuffer>): () => number | undefined {
  let seconds: number | undefined
  wav.then((bytes) => { seconds = wavSeconds(bytes) || undefined }, () => undefined)
  return () => seconds
}

/**
 * The host's Kokoro voice, played through the shared WAV player.
 * @param fetchFn - the page's fetch.
 * @param settings - the saved preferences; they and the voice of the face are read afresh for every sentence.
 * @returns the engine.
 */
export function createKokoroVoice(fetchFn: Fetch, settings: () => VoiceSettings): SentenceVoice {
  let ducked = false
  const applyVolume = (volume: number): void => {
    sharedPlayer().setVolume(ducked ? volume * DUCKED_SHARE : volume)
  }
  return {
    chunks: (text, opening) => opening ? localChunks(text) : splitUtterances(text, LOCAL_UTTERANCE_MAX_CHARS),
    prepare(text: string, said: PieceMood, by?: SpokenBy): SentenceAudio {
      const abort = new AbortController()
      const wav = synthesizeAsFace(
        // Each attempt of Light mode has a signal of its own, which ends with this one.
        (input, init) => fetchFn(input, { ...init, signal: init?.signal ?? abort.signal }),
        text,
        said.mood,
        by,
        () => settings().localVoice,
        abort.signal,
      )
      const face = isFaceless(by)
        ? followOther(wav, () => said.place?.() ?? 0, said.silence)
        : followPiece(wav, { ...said, mood: worn(said.mood, by), before: () => wornIf(said.before(), by) }, by?.avatar)
      return {
        ready: face.wav,
        seconds: lengthOf(wav),
        soon: () => { face.soon?.() },
        play(cue: SentenceCue): void {
          const current = settings()
          const player = prepareSpeech(current)
          // `prepareSpeech` applies the full volume, whatever the queue is ducked to.
          applyVolume(current.volume)
          player.enqueue(face.wav, text, face.cue(cue))
        },
        drop(): void {
          abort.abort()
          face.drop()
        },
      }
    },
    record(sound: SoundMark, place: () => number, by?: SpokenBy): SentenceAudio {
      const abort = new AbortController()
      const overdue = setTimeout(() => { abort.abort() }, SOUND_CAP_MS)
      const wav = fetchSound(fetchFn, sound, abort.signal).finally(() => { clearTimeout(overdue) })
      const face = isFaceless(by) ? followOther(wav, place) : followSound(wav, wornIf(soundMood(sound), by), place, by?.avatar)
      return {
        ready: face.wav,
        seconds: lengthOf(wav),
        play(cue: SentenceCue): void {
          const current = settings()
          const player = prepareSpeech(current)
          applyVolume(current.volume)
          player.enqueue(face.wav, undefined, face.cue(cue))
        },
        drop(): void {
          abort.abort()
          face.drop()
        },
      }
    },
    duck(on: boolean): void {
      if (ducked === on) return
      ducked = on
      applyVolume(settings().volume)
    },
    cancel: cancelSpeech,
  }
}

/** The browser synthesizer's members the voice drives; a test passes its own. */
export interface BrowserVoiceDeps {
  synthesis: Pick<SpeechSynthesis, 'speak' | 'pause' | 'resume'>
  createUtterance(text: string): SpeechSynthesisUtterance
  settings(): VoiceSettings
  /** `navigator.language`, which decides the voice while none is saved. */
  lang: string
}

/**
 * The browser's own synthesizer. A sentence already being spoken has no volume
 * to move, so ducking pauses it instead: just as immediate, and a false alarm
 * picks up where it stopped.
 * @param deps - the synthesizer and the saved preferences.
 * @returns the engine.
 */
export function createBrowserVoice(deps: BrowserVoiceDeps): SentenceVoice {
  let paused = false
  return {
    chunks: text => splitUtterances(text, UTTERANCE_MAX_CHARS),
    prepare: text => ({
      ready: Promise.resolve(),
      play(cue: SentenceCue): void {
        const settings = deps.settings()
        const utterance = deps.createUtterance(text)
        const voice = browserVoiceFor(settings, deps.lang)
        if (voice !== undefined) utterance.voice = voice
        prepareSpeech(settings, utterance)
        utterance.onstart = (): void => { cue.onStart() }
        utterance.onend = (): void => { cue.onEnd() }
        utterance.onerror = (event): void => {
          const title = utteranceErrorTitle(event.error)
          // No title is our own cancel, and the queue has already let go of it.
          if (title === undefined) return
          if (event.error === 'not-allowed') cue.onRefused(title)
          else cue.onEnd(title)
        }
        deps.synthesis.speak(utterance)
      },
      drop: () => undefined,
    }),
    duck(on: boolean): void {
      if (paused === on) return
      paused = on
      if (on) deps.synthesis.pause()
      else deps.synthesis.resume()
    },
    cancel(): void {
      cancelSpeech()
      // Chrome keeps the paused state across a cancel, and would then never
      // speak the next sentence.
      paused = false
      deps.synthesis.resume()
    },
  }
}
