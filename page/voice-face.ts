/**
 * The talking face on this page: whether it is shown, how its service stands, and
 * the few calls that tie it to the live voice.
 *
 * A piece of speech waits for its first picture at most {@link START_CAP_MS}. While the face is slower than that, the wait follows
 * how long such pictures took of late, up to {@link MOST_CAP_MS}, so that the mouth is there from the start. As long as that is not
 * known it is {@link SLOW_CAP_MS}, and there is none at all where a picture would not be there in time. In the middle of speech
 * nothing is held back for longer than something else is heard.
 *
 * The service draws one piece after the other, and on a slow computer it falls behind. So it is told of each piece it is still
 * at work on where the sound is as that begins, and that it is over when it is ({@link FaceHost.sounds}): it draws nothing then
 * that nobody would see.
 *
 * The voice does not speak to a face that is still loading. Where speech begins while the
 * face is asleep or on its way, the sound is held until the face is up and the first
 * picture is there, so that both begin together, and {@link FaceView.holding} says so. The
 * voice goes its own way at once when there is nothing to wait for: the face is hidden, has
 * failed, is on another page or cannot be reached, something else has its place, the
 * browser's own voice speaks, or nobody can see it, because the page is not on
 * show. It does so too when one of these comes about while a piece is held, and after
 * {@link LOAD_CAP_MS}, so that a broken face never silences the voice; until something is
 * heard of the face again nothing more is held then. Only a piece that speech begins with is
 * held: in the middle of a reply the voice goes on without the mouth. To keep the wait short
 * the face is woken as soon as the user begins to say something ({@link faceExpected}).
 *
 * Sentences are prepared long before they are heard, and the face may become ready in
 * between: when voice starts, after the user chose another face, hid it and showed it again,
 * after it was woken, or when a lost stream is back. Each piece is therefore remembered
 * until it is played or given up, for as long as the session lasts, with a copy of its sound
 * while a face is up or on its way. What is remembered when the face becomes ready is sent to it
 * then, in the order it will be heard, also if the face before it had it already. A piece that
 * sounds by then stays without a mouth. Every sending has a number of its own, so a picture
 * drawn for one face is never shown on another. While nobody sees the page nothing new is sent;
 * what waits is sent when somebody does.
 *
 * Where speech begins, the mouth opens {@link MOUTH_LEAD_S} before the sound is heard,
 * because it takes a moment to fade in and would trail the voice otherwise. The time
 * the output takes to reach the ear counts towards that, and the sound is put off by
 * what is left. A piece that follows directly on another is not put off, nor is one
 * whose first picture is missing. Each start of speech that the face follows leaves
 * one line of its timings in the log.
 *
 * A face with moods wears one at a time ({@link Face.mood}): under speech and in the
 * pause after it that of the sentence, `thinking` while the voice thinks, and neutral
 * otherwise. The service is told of each piece which mood it is in and what the face
 * wears as it begins, so that the change can be drawn into its pictures. That is why
 * nothing changes any more while a piece waits in silence, and why the moods that can
 * be worn stay the same for as long as something waits that has been drawn: a clip that is
 * loaded meanwhile counts afterwards. Another face begins with those it has.
 *
 * A mood is worn altogether or not at all, and each change of it is a short one (`voice-face-moods.ts`): two pictures laid over
 * each other have two mouths. Where nothing is heard before a sentence, the face turns to its mood in that silence, if the clip
 * is there and the silence is long enough: the sound is never held back for it. Where there is no silence, the mood comes with
 * the first sound, drawn by the service. After the last sentence it stays for {@link LINGER_MS}, also while another one
 * talks, and is gone then.
 *
 * A recorded sound, such as a chuckle, is played beside the face and never sent to the service: a mouth that is moved by
 * speech does badly on laughter ({@link Face.sound}). The face wears the smile during a chuckle and a laugh, and keeps on what
 * it wears during any other.
 *
 * The head goes on moving in its clip all the time, so the service has to draw each piece on the pictures of the clip that
 * will be there when it begins. From one piece to the next one it goes on by itself. Wherever anything else is heard before
 * a piece, a recorded sound or nothing at all, it is told the place, which follows from all that is still to be heard until
 * then. That is why the sounds are kept among the pieces until they begin, and why they are let go of like those. In which
 * order all of it is heard only the queue knows, where a reply goes in front of news that waits, so it is asked each time
 * ({@link PieceMood.place}).
 *
 * A piece can be drawn long before it is heard: news waits until the user has spoken, and behind their answer. By then the
 * clip is somewhere else. The queue therefore says when the turn of a piece comes ({@link FacePiece.soon}): as the sound right
 * before it begins, or as it is put on the speaker itself when there is none. A piece whose pictures do not belong there any
 * more is drawn once more then, and never while it only waits. The sound does not wait for that. One that begins right then
 * has its mouth a moment later, in place of a head that jumps; when the service still has something else to draw, that moment
 * would be a long one, and the pictures there are will do.
 *
 * What draws the face also moves its head and its eyes, and goes by what the face does
 * ({@link Face.doing}), how loud it is at the moment ({@link Face.loud}), which is
 * measured in the sound that passes through here, and what the service says with the picture that is shown ({@link Face.told}).
 *
 * A face listens as well ({@link Face.listens}, `voice-face-listener.ts`): to the user, of several avatars one of them at a time,
 * and to another avatar while that one talks. Nods are few, and never of two at once ({@link Face.nod}).
 *
 * In desktop full screen the face is large enough for HD, and what draws it says so
 * ({@link Face.sharpen}). The service is asked for HD pictures then, once for each stream,
 * and for small ones again afterwards. Nothing waits for them: small ones go on coming
 * until they are there, and whenever the service cannot keep pace with them, which
 * {@link FaceView.noHd} gives the reason for.
 *
 * In Light mode, which only the phone has, the stream brings the mouth alone ({@link FaceDeps.light}, `voice-face-light.ts`).
 * No sound is held for it then: a piece is sent as its sound arrives, and nothing is before there is a drawing to lay the mouth
 * over. The face stays neutral. A server that knows of no such stream would send whole pictures, so the page leaves it
 * again. Turning the mode on or off opens another stream; what is being said by then goes on without a mouth. With several avatars
 * the mouths of all come on that stream, each for what its own says.
 *
 * **Two or three avatars.** Where the server draws more than one, each has a place of its own ({@link FaceView.second},
 * {@link FaceView.third}), and with it all that belongs to one face: its state, its pictures, its drawing, its moods, and when its
 * mouth last moved. There is one of everything else, since only one of them speaks at a time: one stream, one order of what is
 * heard, one piece on the speaker. A piece belongs to whoever says it. What another one says before it counts for when it begins,
 * and so for its place in the clip, as a recorded sound does. Whoever does not speak rests, and is neutral once its own last mood
 * is over. An avatar that goes to another place takes along all there is of it. One that has left the talk is heard to its end,
 * and nobody's mouth moves with it.
 *
 * Speech is held for a face that is on its way as it is with one, but only while none of the others is up either, and for those no
 * longer than for the first: whoever loads or has failed holds up neither the others nor the talk. HD there is only for one alone.
 *
 * A server from before there were several faces draws the first alone, or the first two. Of what somebody without a face says no
 * more is known then than how long it lasts ({@link Face.other}), and the others rest meanwhile.
 *
 * A face can have a local voice of its own, which the live voice speaks with while that face
 * is chosen, shown or not ({@link Face.voice}). The server is asked for it as a session begins,
 * at once and without a stream, and the first sentence waits for the answer, for at most
 * {@link VOICE_CAP_MS}. From then on the stream says when it changes. While there is no stream,
 * because the face is hidden, the server is asked again whenever the voice begins to think.
 *
 * The voice files use nine calls: {@link openFace} for the length of a session,
 * {@link faceExpected} when there will be something to say, {@link faceVoice} and
 * {@link followPiece} for each piece of speech, {@link followSound} for each recorded sound, {@link followOther} for either of
 * an avatar that has no face here ({@link hasFace}), {@link faceThinks} as the voice begins and
 * stops thinking, and {@link cancelFace} wherever speech is silenced.
 *
 * Whether the face is shown is the server's to remember, not the page's: Hide holds for every page, and nothing but Show
 * undoes it.
 *
 * The faces and their stream are watched, because a browser does not leave either as it was in every case, above all while nobody
 * sees the page or the PC sleeps ({@link faceWatch}, `voice-face-watch.ts`).
 *
 * {@link createFace} takes everything it touches as arguments, for the tests; the
 * page has the one built at the end of this file.
 */

import type { ChunkCue } from './voice-player.ts'
import { createFaceFrames, FACE_FPS } from './voice-face-frames.ts'
import type { DueFrame, FaceFrames, FacePicture, FaceTally, Opening, SoundClock } from './voice-face-frames.ts'
import { createReceipts, packSound, STOCK } from './voice-face-light.ts'
import type { FaceDoing } from './voice-face-eyes.ts'
import { toldOf, turned } from './voice-face-feelings.ts'
import { faceReport } from './voice-face-report.ts'
import type { FrameTold } from './voice-face-feelings.ts'
import { createFaceHost, FACE_PLACES, NO_ANSWER } from './voice-face-host.ts'
import type { FaceExpression, FaceFacts, FaceHost, FaceInfo, FaceMood, FacePlace, FaceServiceState, FaceStatus, OtherFace } from './voice-face-host.ts'
import { AGREE_APART_MS, AGREE_CHANCE, NOD_APART_MS } from './voice-face-listener.ts'
import type { Listens } from './voice-face-listener.ts'
import { loudnessOf, wavSeconds } from './voice-face-loudness.ts'
import { chosenBeside, noteAvatars } from './voice-face-pair.ts'
import { FADE_OUT_MS } from './voice-face-stage.ts'
import { createFaceWatch } from './voice-face-watch.ts'
import type { FaceWatch, Going } from './voice-face-watch.ts'
import { pageStorage } from './shell.tsx'
import { isLightMode, lipPicturesOf, loadVoiceSettings, subscribeVoiceSettings } from './voice-settings.ts'
import type { LipPictures } from './voice-settings.ts'
import { voiceFetch } from './voice-status.ts'

/** The longest a piece of speech waits for its first pictures once its sound is ready. */
export const START_CAP_MS = 600
/** The same while the face is slow and nobody knows how slow, so that a slow start costs little and a quick one still gets its mouth. */
export const SLOW_CAP_MS = 450
/** The longest it waits where the first pictures are known to come by then, and how much longer than they took it may. */
export const MOST_CAP_MS = 1_200
const SPARE = 1.3
/** After so many pieces in a row that waited in vain none does any more, until a first picture has come. */
const MOST_MISSED = 3
/** The longest speech is held for a face that is not up, its first picture included. The longest load that was seen took 23 s. */
export const LOAD_CAP_MS = 30_000
/** The longest a sentence waits to learn which voice it is said with. The server as a rule has said so long before. */
export const VOICE_CAP_MS = 500
/** For how long something to say is expected, so that a face that falls asleep in that time is woken again. */
const EXPECT_MS = 60_000
/** How long before the sound is heard the mouth begins to open, in seconds. */
const MOUTH_LEAD_S = 0.1
/** How far from its place in the clip a piece may begin without being drawn once more, in pictures. */
const OFF_PLACE = 5
/** The same for one that begins right then, which costs its mouth a moment: more than the wait for its first picture can make of it. */
const OFF_PLACE_NOW = 12
/** How long the voice has to have been thinking before the face shows it; less is over before it can be seen. */
export const THINK_MS = 500
/** How long the mood of the last sentence stays after it. */
export const LINGER_MS = 1_500
/** How long before a sentence its clip is brought to where the others are, so that the face can turn to it at once. */
const PREPARE_MS = 1_500
/** A pause up to this long is one within a reply. */
const REPLY_GAP_MS = 700
/** How long to wait before the stream is opened again: doubled from the first to the last. */
const RETRY_FIRST_MS = 1_000
const RETRY_LAST_MS = 30_000
/** How nobody stands. */
const NOBODY: { readonly face: FaceInfo | null; readonly state: FaceState } = { face: null, state: 'off' }
/** Why there is no face in Light mode on a server that has none for it. */
const NO_LIGHT = 'Restart the app for the face in Light mode.'

/** `elsewhere`: another page has the face. `unreachable`: the server does not answer. */
export type FaceState = FaceServiceState | 'elsewhere' | 'unreachable'

export interface FaceView {
  /** Whether a voice session is running here, which is when there is a face at all. */
  readonly live: boolean
  /** Whether the user has it shown; null until the server has said so. */
  readonly shown: boolean | null
  readonly state: FaceState
  /** Why it is not there, in words; '' when there is nothing to say. */
  readonly message: string
  /** What the setup has to bring before any face can be drawn, in words; '' when nothing is missing. */
  readonly setup: string
  /** The face in use, or null while none is chosen. */
  readonly face: FaceInfo | null
  /** Whether there is something to say that waits for the face. */
  readonly holding: boolean
  /** Why its speech is not in HD at the moment although that was asked for, in words; '' when there is nothing to say. */
  readonly noHd: string
  /** The second avatar; null while one talks, or only one is drawn. All but this and {@link third} is about the first. */
  readonly second: OtherFace | null
  /** The third avatar; null while there are fewer, or the server draws two at the most. */
  readonly third: OtherFace | null
  /** What else the server says of the first face; that of the others is with each of them. Nothing here reads it. */
  readonly facts?: FaceFacts | undefined
}

/** One piece of speech with the face following it. */
export interface FacePiece {
  /** The piece's sound, held back until the mouth can move with it. A piece that is given up is let go of at once. */
  readonly wav: Promise<ArrayBuffer>
  /**
   * The piece's edges for the player.
   * @param next - who else follows them; called after the face.
   */
  cue(next: { onStart(): void; onEnd(): void }): ChunkCue & {
    lead?(clock: SoundClock): number
    onStart(clock?: SoundClock, startsAt?: number): void
  }
  /**
   * Its turn comes: only what is on the speaker is heard before it, and sounds behind that, or nothing. Call it as that begins
   * to sound, and before {@link cue} when there is nothing. A recorded sound has none of this.
   */
  soon?(): void
  /** Give up on a piece that was never played. */
  drop(): void
}

/**
 * How speech began, in numbers and without a word of it: for the host's record of the turns.
 * Times are in milliseconds.
 */
export interface FaceStart {
  /** How long the sound was held back. */
  readonly held: number
  /** What for: 0 for nothing, 1 for the first picture, 2 for a face that was loading, 3 for one that was asleep. */
  readonly why: number
  /** 1 when the first picture was there as the sound was put on the speaker, 0 when it was not. */
  readonly picture: number
  /** How long after the sound the mouth began to move, below 0 before it; absent when it never did. */
  readonly mouth?: number
}

/** How a piece of speech is meant, and where it stands among the others. */
export interface PieceMood {
  readonly mood: FaceMood
  /**
   * The mood of the piece that is heard right before it, as the order is at the time of the call.
   * @returns undefined when nothing is heard before it.
   */
  before(): FaceMood | undefined
  /**
   * Where it stands among everything that is still to be heard, recorded sounds included, as the order is at the time of the call:
   * what has a lower number is heard before it. Without this the order is that in which all of it was announced.
   */
  place?(): number
  /** For how long nothing is heard right before it, because another avatar speaks last before that, in milliseconds. */
  readonly silence?: () => number
  /** Whether it is not to be heard yet, whatever is before it, as news while the user speaks. */
  waits?(): boolean
  /** Whether something of the same reply has been heard already, so that this piece is not where speech begins. */
  begun?(): boolean
  /** Takes the timings, when speech began with this piece and the face was up or waited for. */
  onBegun?(start: FaceStart): void
}

/** What became of one sentence, in numbers and without a word of it. Times are in milliseconds. */
export interface SentenceRecord {
  /** Which place its avatar has in the talk; undefined for one that has left. */
  readonly place: FacePlace | undefined
  /** How its face stood as it ended. */
  readonly state: FaceState
  /** How long its sound is, and for how long it was held back, and at most how long it might have been. */
  readonly lengthMs: number
  readonly heldMs: number
  readonly capMs: number
  /** How long after it was sent its first picture came, and its sound began; undefined when it was not sent, or none came. */
  readonly firstMs: number | undefined
  readonly startMs: number | undefined
  /** What became of its pictures; undefined when the face did not follow it. */
  readonly tally: FaceTally | undefined
}

export interface FaceDeps<P extends FacePicture> {
  readonly host: FaceHost
  decode(jpeg: Uint8Array<ArrayBuffer>): Promise<P>
  now(): number
  setTimer(handler: () => void, delayMs: number): number
  clearTimer(id: number): void
  /** Whether anybody can see the page. */
  visible(): boolean
  /** Whether the engine that speaks hands its sound over; the browser's own does not. */
  hasSound(): boolean
  /** Whether the face is to be the one for a slow line. Asked again with every {@link Face.refresh}. */
  light?(): boolean
  /** How many pictures of the lips are wanted; as many as the computer keeps up with when left out. Asked with every sentence. */
  pictures?(): LipPictures
  /** Takes what became of each sentence that was heard. */
  onSentence?(record: SentenceRecord): void
  /** Diagnostics: one line per start of speech. Carries nothing of what is said. */
  log(line: string): void
  /** Chance, 0 to 1; the browser's own when left out. */
  readonly random?: () => number
}

/** What draws the face. */
export interface FaceDrawing {
  /** Speech was announced: look for its pictures, if that has stopped. */
  wake(): void
  /**
   * Where the face's clip will be, so that speech goes on from there.
   * @param inMs - how far ahead.
   * @returns the clip's picture at that time; undefined for a face made from one picture.
   */
  clipAt(inMs: number): number | undefined
  /** The moods it can draw by now, besides neutral. */
  moods(): readonly FaceMood[]
  /** The mood it draws, or has begun to go over into. */
  wears(): FaceMood
  /** Whether it could begin to go over into a mood right now. */
  ready?(mood: FaceMood): boolean
  /** Have the head nod once, if it can. */
  nod?(): void
  /**
   * Have one eye wink once, if it can.
   * @param stands - whether there is still a reason for it; asked until it begins.
   */
  wink?(stands: () => boolean): void
}

/** What one avatar does at this moment, for what draws it. */
export interface FaceActs<P extends FacePicture> {
  /** What the face is to wear at this moment. */
  mood(): FaceMood
  /** What it is to wear soon; undefined when that is not known, or nothing new. */
  next(): FaceMood | undefined
  /** What the face service says of the speaking picture for this moment; null while there is none. */
  told(): FrameTold | null
  /** The picture for this moment, or null while the mouth is closed. */
  due(): DueFrame<P> | null
  /** Whether a piece is expected or sounding. */
  busy(): boolean
  /** What the face does at this moment. A reply goes on in the pauses between its sentences. */
  doing(): FaceDoing
  /** Whom it listens to at this moment. */
  listens(): Listens
  /** How loud it is at this moment, 0 to 1; null while nothing of it sounds. */
  loud(): number | null
  /**
   * Take the box that draws the face.
   * @param box - the box.
   * @returns lets go of it.
   */
  attach(box: FaceDrawing): () => void
}

/** The page's face, or all of them while more than one is drawn. What it says of itself as {@link FaceActs} is about the first. */
export interface Face<P extends FacePicture> extends FaceActs<P> {
  readonly view: () => FaceView
  readonly subscribe: (listener: () => void) => () => void
  /** Have the face for as long as a voice session runs. Returns the end of that. */
  open(): () => void
  /** Look again whether there is a use for the service, after a setting changed. */
  refresh(): void
  /** There will be something to say soon: have a face that sleeps loaded again. */
  expect(): void
  /**
   * The voice of the face that is chosen, whether it is shown or not.
   * @returns its name, or '' for the default one, also when the server does not say which face that is.
   */
  voice(): Promise<string>
  /**
   * What one of the avatars does.
   * @param avatar - its id.
   * @returns that, wherever the avatar goes; it rests while it is in no place.
   */
  of(avatar: string): FaceActs<P>
  /**
   * The face has a place on the page where it can be seen.
   * @param place - which one in the talk; the first when left out.
   * @returns it has none any more.
   */
  stand(place?: FacePlace): () => void
  /**
   * Follow a piece of speech.
   * @param wav - its sound, still in flight.
   * @param said - how it is meant; neutral when left out.
   * @param avatar - the id of whoever says it while more than one talk; the first when left out, or not known here.
   */
  follow(wav: Promise<ArrayBuffer>, said?: PieceMood, avatar?: string): FacePiece
  /**
   * Go along with a recorded sound, which nothing is held for.
   * @param wav - the recording, still in flight.
   * @param mood - what to wear meanwhile; undefined for what it wears already.
   * @param place - where it stands in the order, as {@link PieceMood.place}.
   * @param avatar - as for {@link follow}.
   */
  sound(wav: Promise<ArrayBuffer>, mood: FaceMood | undefined, place?: () => number, avatar?: string): FacePiece
  /**
   * Keep quiet while an avatar that has no face here says something.
   * @param wav - its sound, still in flight.
   * @param place - where it stands in the order, as {@link PieceMood.place}.
   * @param silence - as {@link PieceMood.silence}.
   */
  other(wav: Promise<ArrayBuffer>, place: () => number, silence?: () => number): FacePiece
  cancel(): void
  /**
   * The voice begins to think, or has stopped.
   * @param on - whether it does.
   * @param avatar - the id of whichever of several is to answer; left out for all, as long as that is not known.
   */
  think(on: boolean, avatar?: string): void
  /**
   * Have the pictures of speech in HD, or small again.
   * @param on - whether the face is drawn large enough for it, and has an HD version.
   */
  sharpen(on: boolean): void
  /** Hide or show it; resolves once the server has done so. */
  show(shown: boolean): Promise<void>
  /** Take the face back from another page, or try again after a failure. When only some of several have failed, only those are. */
  retry(): Promise<void>
  /** Take over what a request of the settings was answered. */
  adopt(status: FaceStatus): void
  /** Nod once: the user pauses, and is not finished. Several take turns, or they would do it as one. Not so soon after the last nod. */
  nod(): void
  /**
   * The user begins to speak, or has finished.
   * @param on - whether they speak; saying so again changes nothing.
   */
  hear(on: boolean): void
  /**
   * Wink once, during what sounds now; not at all when that is over before the eyes can.
   * @param avatar - as for {@link follow}.
   */
  wink(avatar?: string): void
  /** Ask the server what holds; it may have been changed on another page. */
  look(): Promise<void>
  /** How the stream is, for the watch. */
  streams(): Going
  /** Open the stream anew, because nothing comes on it any more. */
  reopen(): void
  /** Resolves when no sound is on its way to the page, which is when there is room on the line for something else. */
  lineFree(): Promise<void>
}

/** Where in the clip the pictures of a piece begin. */
interface Beginning {
  /** The sending whose pictures it goes on from, without being told a place. */
  readonly behind: number | undefined
  /** The place it was told; undefined behind another, and for a face made from one picture. */
  readonly base: number | undefined
}

/** One sending of a piece to the service, under a number that is never used again. */
interface Sending {
  readonly job: number
  /** Resolves when its first picture can be drawn, or when it is let go before that. */
  readonly begun: Promise<void>
  /** Whether it tells how long the service takes to begin. */
  readonly timed: boolean
  /** Whether it is in place of one whose first picture was there, so that the mouth would have led. */
  readonly leads: boolean
  /** When its sound was sent; undefined until then. */
  sentAt: number | undefined
  /** How its pictures are to look; undefined until it was sent, and for a face without moods. */
  meant: FaceExpression | undefined
  /** Where in the clip it begins; null until that was settled. */
  beginning: Beginning | null
  /** Whether its first picture came while it was expected. */
  drawable: boolean
}

/** How loud a sound is at a time in it, in seconds. */
type Loudness = (seconds: number) => number

/** All there is of one avatar here, and of nobody else. */
interface Seat<P extends FacePicture> {
  /** Whose it was when that was last looked at, and how that one stood. */
  id: string | undefined
  state: FaceState
  /** The pictures of what it says. */
  readonly frames: FaceFrames<P>
  /** The face the service is up for, by the stream's last word; undefined while it is not up. */
  upFor: string | undefined
  /** What the host was sent of it last: the service goes on from the end of that in its clip. */
  lastSent: number
  /** The sendings of pieces that had waited for the face, while the service is at work on them. */
  readonly late: Set<number>
  /** All sendings that the service may still be at work on. */
  readonly undone: Set<number>
  /** Whether the host may still be drawing something it was sent. */
  posted: boolean
  /** When the last piece left the speaker that the mouth moved with. */
  spokeUntil: number
  drawing: FaceDrawing | null
  /** The moods that can be worn. */
  moods: readonly FaceMood[]
  /** What the face keeps on until the next piece begins, or turns to before that; null while none of its own waits in silence. */
  held: FaceMood | null
  /** What it wore as the last piece left the speaker, and when that was. */
  last: FaceMood
  lastAt: number
  /** What came with the speaking picture for this moment; null while there is none. */
  told: FrameTold | null
  /** The face was waited for in vain. Nothing is held for it before its state is another one. */
  gaveUp: boolean
}

/**
 * Make room for an avatar.
 * @param frames - its pictures.
 * @returns its seat, with nobody in it.
 */
const emptySeat = <P extends FacePicture>(frames: FaceFrames<P>): Seat<P> => ({
  id: undefined, state: 'off', frames, upFor: undefined, lastSent: 0, late: new Set(), undone: new Set(), posted: false,
  spokeUntil: -Infinity, drawing: null, moods: [], held: null, last: 'neutral', lastAt: -Infinity, told: null, gaveUp: false,
})

/**
 * Put three things in the order of places. Whoever is wanted in a place goes there, the others stay where they are as far as that is
 * free, and who is left fills the rest.
 * @param there - who is where, the first place first.
 * @param idOf - the id of one of them; undefined for nobody.
 * @param wanted - the ids for the places; undefined or '' where any will do, or nobody.
 * @returns the same three, one in each place.
 */
function placed<T>(
  there: readonly [T, T, T], idOf: (one: T) => string | undefined, wanted: readonly (string | undefined)[],
): readonly [T, T, T] {
  const from: number[] = [-1, -1, -1]
  const isFree = (at: number): boolean => !from.includes(at)
  for (const [at, id] of wanted.entries()) {
    const found = id === undefined || id === '' ? -1 : there.findIndex(one => idOf(one) === id)
    if (found >= 0 && isFree(found)) from[at] = found
  }
  for (const at of there.keys()) if (from[at] === -1 && isFree(at)) from[at] = at
  for (const at of there.keys()) if (from[at] === -1) from[at] = [...there.keys()].findIndex(isFree)
  return from.map(at => there[at]) as [T, T, T]
}

/** The one that comes after another in a list that goes round; the first when that is not in it. */
const after = <T>(list: readonly T[], one: T | null): T | undefined => list[(list.findIndex(other => other === one) + 1) % list.length]

/** Whose something is that is heard. */
interface Voiced<P extends FacePicture> {
  /** Null for an avatar that has no face here. */
  readonly seat: Seat<P> | null
  /** The id of whoever says it while two are drawn: a seat can have another avatar by the time it is heard. */
  readonly avatar: string | undefined
}

/** A piece of speech, as far as the face is concerned. */
interface Speech<P extends FacePicture> extends Voiced<P> {
  readonly seat: Seat<P>
  /** Its sound as the player will have it; null until that is made, and once the piece has begun or was given up. */
  original: ArrayBuffer | null
  /** A copy of it, for as long as it may have to be sent. */
  sound: ArrayBuffer | null
  /** Whether its sound was handed on, so that nothing holds it back for a picture any more. */
  out: boolean
  /** How long it sounds; 0 until that is known. */
  seconds: number
  /** How loud it is at a time in it; null until that is known, and where it cannot be measured. */
  loudness: Loudness | null
  readonly said: PieceMood
  /** Its last sending; null while the face has never followed it. */
  sending: Sending | null
  /** How its sound was held back. */
  wait: Wait
  /** Called when something may have changed for a piece that is held for the face. */
  nudge: () => void
}

/** A recorded sound that has not begun, or something that an avatar without a face says. */
interface Recording<P extends FacePicture> extends Voiced<P> {
  /** How long it sounds; 0 until that is known. */
  seconds: number
  /** Resolves when that is known, or when it did not load. */
  readonly read: Promise<void>
  /** What the face wears meanwhile; undefined for what it wears already. */
  readonly mood: FaceMood | undefined
  readonly place: () => number
  /** As {@link PieceMood.silence}. */
  readonly silence?: (() => number) | undefined
}

const isRecording = <P extends FacePicture>(one: Speech<P> | Recording<P>): one is Recording<P> => 'read' in one

/** How the sound of a piece was held back: what for, how long, at most how long it might have been, and whether it was that long. */
interface Wait {
  readonly why: 'nothing' | 'picture' | 'loading' | 'asleep'
  readonly heldMs: number
  readonly capMs: number
  readonly capHit: boolean
}

/** The names of {@link FaceStart.why}, and the words for the log. */
const WHY: Readonly<Record<Wait['why'], readonly [code: number, words: string]>> = {
  nothing: [0, ''], picture: [1, ' for the picture'], loading: [2, ' for a face that was loading'], asleep: [3, ' for a face that was asleep'],
}

/** The timings of one start of speech; times are in milliseconds, on the page's clock where they are moments. */
interface StartRecord {
  /** The number it was last sent under; undefined when it never was. */
  readonly job: number | undefined
  /** When its sound was sent to the service; undefined when it never was. */
  readonly sentAt: number | undefined
  /** When its first picture arrived; undefined when none has. */
  readonly pictureAt: number | undefined
  readonly wait: Wait
  /** Whether that picture was there when it was put on the speaker. */
  readonly begunWith: boolean
  /** When it was put on the speaker, and how long after that its sound began. */
  readonly startedAt: number
  readonly leadMs: number
  readonly latencyMs: number
  /** See {@link Opening.onMouth}. */
  readonly heard: number | null
}

/**
 * Put a start of speech into one line.
 * @param record - its timings.
 * @returns the line.
 */
function startLine(record: StartRecord): string {
  const { job, sentAt, pictureAt, wait, begunWith, startedAt, leadMs, latencyMs, heard } = record
  const ms = (value: number): string => `${Math.round(value)} ms`
  const picture = sentAt === undefined || pictureAt === undefined
    ? 'no first picture'
    : `first picture ${ms(pictureAt - sentAt)} after sending${
      pictureAt > startedAt ? `, ${ms(pictureAt - startedAt)} after the sound started` : ''}`
  const mouth = heard === null ? 'never moved' : `${ms(Math.abs(heard) * 1_000)} ${heard < 0 ? 'before' : 'after'} the sound`
  return `voice face ${job ?? 'not sent'}: ${picture}, sound held ${ms(wait.heldMs)}${WHY[wait.why][1]} `
    + `(cap ${ms(wait.capMs)}, ${wait.capHit ? 'hit' : 'not hit'}), begun ${begunWith ? 'with the' : 'without a'} picture, `
    + `lead ${ms(leadMs)}, output latency ${ms(latencyMs)}, mouth ${mouth}`
}

/**
 * Build the face.
 * @param deps - the server, the decoder, the clocks and the page.
 * @returns the face, with no session and nothing asked yet.
 */
export function createFace<P extends FacePicture>(deps: FaceDeps<P>): Face<P> {
  const { host } = deps
  /** What became of the pictures of the last piece that was on the speaker. */
  let tally: FaceTally | undefined
  const freshSeat = (): Seat<P> => emptySeat(createFaceFrames<P>({
    decode: jpeg => deps.decode(jpeg), now: () => deps.now(), onOver: (its) => { tally = its },
  }))
  /** The avatars in the order of their places. While one is drawn the first is all there is, and the other seats are empty. */
  let seats: readonly [Seat<P>, Seat<P>, Seat<P>] = [freshSeat(), freshSeat(), freshSeat()]
  const listeners = new Set<() => void>()
  const { random = Math.random } = deps
  let view: FaceView = {
    live: false, shown: null, state: 'off', message: '', setup: '', face: null, holding: false, noHd: '', second: null, third: null,
  }
  /** Closes the stream; null while there is none. */
  let hangUp: (() => void) | null = null
  let retryTimer: number | undefined
  let retryMs = RETRY_FIRST_MS
  /** How often something has come on the stream since it was asked for. */
  let came = 0
  /** Counts the sessions, so an answer that comes after one ended is dropped. */
  let session = 0
  let lastJob = 0
  /** The pieces that may yet be played with a face. */
  const waiting = new Set<Speech<P>>()
  /** The same with the recorded sounds, as they were announced ({@link inOrder}). Each is in here until it begins or is let go of. */
  const ahead = new Set<Speech<P> | Recording<P>>()
  /** The last piece the speaker waited for came too late. The wait is another one until a piece is in time again. */
  let slow = false
  /** How long the first pictures took since then, of the last three that came; and how many pieces in a row waited for one in vain. */
  let firsts: readonly number[] = []
  let missed = 0
  /** The piece on the speaker, with its end on its clock, if that is known; null while there is none. */
  let sounding: Voiced<P> & {
    readonly clock: SoundClock | undefined
    readonly startsAt: number
    readonly endsAt: number
    readonly loudness: Loudness | null
    /** What whoever says it wears during it. */
    feels: FaceMood
    /** Which piece it is; null for a recorded sound. */
    readonly speech: Speech<P> | null
  } | null = null
  /** Pieces and cancels reach the host in the order they were made. */
  let line: Promise<void> = Promise.resolve()
  /** Since when the voice has been thinking; null while it is not. */
  let thinkingSince: number | null = null
  /** The id of whichever of several is to answer; undefined while that is not known. */
  let thinker: string | undefined
  /** Who nodded last, and when. */
  let nodded: Seat<P> | null = null
  let noddedAt = -Infinity
  /** Whether the user speaks, and which of them shows that it listens: the next one each time. */
  let hears = false
  let listener: Seat<P> | null = null
  /** What the server was last asked for, while it has not confirmed it. */
  let wish: boolean | null = null
  let wishing: Promise<void> | null = null
  /** How many places on the page each can be seen in, by its place in the talk: one, or none while the page is not on show. */
  const places: Record<FacePlace, number> = { 1: 0, 2: 0, 3: 0 }
  /** The pieces whose sound is held until the face is up. */
  const heldBack = new Set<Speech<P>>()
  /** A sleeping face has been asked to load, and its state does not say so yet. */
  let waking = false
  /** Whether the server has said since the session began which face is chosen. */
  let known = false
  /** The question what holds that is on its way; null while there is none. */
  let looking: Promise<void> | null = null
  /** When something to say was last announced. */
  let expectedAt = -Infinity
  /** Whether HD pictures are wanted. */
  let sharp = false
  /** What the open stream was last asked for, which begins with small ones; null while there is none that can be asked. */
  let sharpAsked: boolean | null = null
  let asking = false
  /** Whether it is the face for a slow line. */
  let light = false
  /** The server has none of that. */
  let noLight = false
  /** How many sounds are on their way to the page, and who waits until there is none. */
  let arriving = 0
  let whenFree: (() => void)[] = []

  /** Have the pieces that are held look again whether there still is something to wait for. */
  const nudge = (): void => { for (const speech of heldBack) speech.nudge() }

  /** Who is in a seat, and how that face stands. */
  const standing = (seat: Seat<P>): { readonly face: FaceInfo | null; readonly state: FaceState } =>
    [view, view.second, view.third][seats.indexOf(seat)] ?? NOBODY

  /** Whether one avatar is all there is. */
  const isAlone = (): boolean => view.second === null && view.third === null

  const set = (patch: Partial<FaceView>): void => {
    const next = { ...view, ...patch }
    if ((Object.keys(next) as (keyof FaceView)[]).every(key => next[key] === view[key])) return
    view = next
    for (const seat of seats) {
      const { face, state } = standing(seat)
      const isAnother = seat.id !== face?.id
      // The pictures there are belong to the face before; the settings may name the new one before the stream does.
      if (isAnother) seat.frames.clear()
      if (isAnother || seat.state !== state) {
        seat.gaveUp = false
        waking = false
      }
      seat.id = face?.id
      seat.state = state
    }
    for (const listener of [...listeners]) listener()
    nudge()
  }

  /** A face is a new object with every record; keep the one that says the same. */
  const same = (face: FaceInfo | null): FaceInfo | null =>
    [view.face, view.second?.face, view.third?.face].find(one => one != null && JSON.stringify(one) === JSON.stringify(face)) ?? face
  const sameOther = (one: OtherFace | null): OtherFace | null => {
    if (one === null) return null
    const known = [view.second, view.third].find(other => JSON.stringify(one) === JSON.stringify(other))
    return known ?? { ...one, face: same(one.face) ?? one.face }
  }

  /**
   * Put the avatars in their places. One that goes to another place takes its seat along.
   * @returns what is new of that in the view.
   */
  const seatThem = (face: FaceInfo | null, second: OtherFace | null, third: OtherFace | null): Pick<FaceView, 'face' | 'second' | 'third'> => {
    seats = placed(seats, seat => seat.id, [face?.id, second?.face.id, third?.face.id])
    return { face, second, third }
  }

  /** What else is said of the first; the object there is, when that says the same. */
  const sameFacts = (facts: FaceFacts | undefined): FaceFacts | undefined =>
    JSON.stringify(facts) === JSON.stringify(view.facts) ? view.facts : facts

  /** The others than the first in another state, as far as they are there. */
  const othersAs = (state: FaceServiceState): Pick<FaceView, 'second' | 'third'> => {
    const as = (one: OtherFace | null): OtherFace | null => one === null || one.state === state ? one : { ...one, state, message: '' }
    return { second: as(view.second), third: as(view.third) }
  }

  /** Ask the stream for the pictures that are wanted, one request after the other, so that the last one holds. */
  const askSharp = async (): Promise<void> => {
    if (asking) return
    asking = true
    while (sharpAsked !== null && sharpAsked !== sharp) {
      sharpAsked = sharp
      // Refused, or not known to this server: they stay small, and nothing depends on it.
      await host.hd(sharp).catch(() => undefined)
    }
    asking = false
  }

  /**
   * Tell the service how far a piece is heard. One it has drawn already is no matter.
   * @param seat - of whoever says it.
   * @param job - what it was sent under.
   * @param at - how many seconds of it have been heard; null when it is over, or will never be heard with those pictures.
   */
  const tellHeard = (seat: Seat<P>, job: number, at: () => number | null): void => {
    if (!light && seat.undone.has(job)) line = line.then(() => host.sounds(job, at())).catch(() => undefined)
  }

  /** The service is not up for one of them: it draws nothing of that one any more, and none of its pictures is shown. */
  const down = (seat: Seat<P>): void => {
    seat.upFor = undefined
    seat.frames.clear()
    seat.late.clear()
    seat.undone.clear()
    seat.posted = false
  }

  /** Whether a face is up or on its way, so that a piece may yet be played with it. */
  const coming = (seat: Seat<P>): boolean => {
    const { face, state } = standing(seat)
    return view.live && view.shown === true && face !== null && state !== 'failed' && deps.hasSound()
      && !(light && face.light === undefined)
      && (hangUp !== null || retryTimer !== undefined || wish === true)
  }

  /** Whether whoever says something is still the one in that seat. */
  const isTheirs = ({ seat, avatar }: Voiced<P>): boolean => seat !== null && (avatar === undefined || avatar === standing(seat).face?.id)

  /** The same as {@link coming} of the face that says a piece. */
  const isWanted = (speech: Speech<P>): boolean => isTheirs(speech) && coming(speech.seat)

  /** Whether anybody can see a face where it is. */
  const seen = (seat: Seat<P>): boolean => FACE_PLACES.some(place => seats[place - 1] === seat && places[place] > 0) && deps.visible()

  /** Whether the service is up for the face that is in a seat. */
  const isUp = (seat: Seat<P>): boolean => seat.upFor !== undefined && seat.upFor === standing(seat).face?.id

  /** Whether a face will be up soon where somebody sees it. */
  const onItsWay = (seat: Seat<P>): boolean => {
    const { state } = standing(seat)
    return coming(seat) && !light && !seat.gaveUp && seen(seat)
      // Ready for the face before, when the settings have named another one already.
      && (state === 'asleep' || state === 'loading' || (state === 'ready' && !isUp(seat)))
  }

  /** Whether speech had better begin with a face that is on its way. None is waited for while another one is up, nor without the first. */
  const isWaitedFor = (seat: Seat<P>): boolean => onItsWay(seat) && !seats.some(isUp) && (seat === seats[0] || onItsWay(seats[0]))

  /** Whether the service can be sent something to draw for the face that is shown, and somebody sees it. */
  const up = (seat: Seat<P>): boolean => isUp(seat) && deps.visible() && !(light && seat.drawing === null)

  /** A piece is not sent any more, unless its turn comes all the same ({@link FacePiece.soon}). */
  const forget = (speech: Speech<P>): void => {
    waiting.delete(speech)
    ahead.delete(speech)
    speech.sound = null
    speech.nudge()
    if (!awaits(speech.seat)) speech.seat.held = null
  }

  /** Whether something waits that an avatar is to say. */
  const awaits = (seat: Seat<P>): boolean => [...waiting].some(speech => speech.seat === seat)

  /** Have the faces loaded that were put away for being idle, which they are together. */
  const wake = (): void => {
    if (hangUp === null || waking || !seats.some(seat => standing(seat).state === 'asleep')) return
    waking = true
    host.wake().catch(() => {
      if (!waking) return
      waking = false
      // They do not come. The next one who speaks tries again.
      for (const seat of seats) seat.gaveUp = true
      nudge()
    })
  }

  /** What a face can show of a mood. */
  const able = (seat: Seat<P>, mood: FaceMood): FaceMood => seat.moods.includes(mood) ? mood : 'neutral'

  /** Whether the service has a piece to draw, or has drawn it, for the face that is up. */
  const isDrawn = ({ seat, sending }: Speech<P>): boolean => sending !== null && seat.frames.expects(sending.job)

  /** Look which moods there are by now, unless something that waits is drawn in those there were. */
  const takeMoods = (seat: Seat<P>): void => {
    if (![...waiting].some(speech => speech.seat === seat && isDrawn(speech))) seat.moods = seat.drawing?.moods() ?? []
  }

  /** What the face wears during a piece of its own: what the pictures of it are drawn in, when it has any. */
  const lookOf = (speech: Speech<P>): FaceMood =>
    (isDrawn(speech) ? speech.sending?.meant?.mood : undefined) ?? able(speech.seat, speech.said.mood)

  /** What sounds, if it is the avatar in a seat that is heard. */
  const heardOf = (seat: Seat<P>): typeof sounding => sounding !== null && sounding.seat === seat && isTheirs(sounding) ? sounding : null

  /** Take a piece among those that wait. */
  const join = (speech: Speech<P>): void => {
    const { seat } = speech
    takeMoods(seat)
    // Nobody knows for how long news has to wait.
    if (sounding === null && speech.said.waits?.() !== true) seat.held ??= able(seat, seat.drawing?.wears() ?? 'neutral')
    waiting.add(speech)
    ahead.add(speech)
  }

  /** Copy the sound of a piece, because the player's decoder will take it away. It is empty once that has it. */
  const copy = (speech: Speech<P>): void => {
    if (speech.original !== null && speech.original.byteLength > 0) speech.sound ??= speech.original.slice(0)
  }

  /** Another drawing begins neutral and without its clips, whatever is being said. */
  const undress = (seat: Seat<P>): void => {
    seat.moods = []
    seat.last = 'neutral'
    if (seat.held !== null) seat.held = 'neutral'
    if (sounding?.seat === seat) sounding.feels = 'neutral'
  }

  /** What has not begun, in the order it is heard. */
  const inOrder = (): (Speech<P> | Recording<P>)[] => [...ahead]
    .map(one => ({ one, at: (isRecording(one) ? one.place() : one.said.place?.()) ?? 0 }))
    .sort((one, other) => one.at - other.at)
    .map(({ one }) => one)

  /** What is heard before a piece and has not begun, in its order. */
  const aheadOf = (speech: Speech<P>): (Speech<P> | Recording<P>)[] => {
    const order = inOrder()
    return order.slice(0, Math.max(0, order.indexOf(speech)))
  }

  /** How long nothing is heard right before it, in milliseconds, because another voice was heard last. */
  const silenceOf = (one: Speech<P> | Recording<P>): number => (isRecording(one) ? one.silence : one.said.silence)?.() ?? 0

  /** The piece whose pictures are the last ones before those of this one; null when anything else is in between, or nothing. */
  const pieceBefore = (speech: Speech<P>): Speech<P> | null => {
    const before = aheadOf(speech).at(-1) ?? sounding?.speech ?? null
    return before === null || isRecording(before) || before.seat !== speech.seat ? null : before
  }

  /** How the pictures of a piece are to look, from the first on; undefined for a face without moods. */
  const expressionOf = (speech: Speech<P>): FaceExpression | undefined => {
    const { seat } = speech
    const { face } = standing(seat)
    if (light || face === null || face.moods.length === 0) return undefined
    // A sound that changes no mood is no matter, unless somebody else makes it: whoever does not speak goes back to neutral.
    const before = aheadOf(speech).findLast(one => one.seat !== seat || !isRecording(one) || one.mood !== undefined)
    const mood = able(seat, speech.said.mood)
    /** What it has turned to in the silence behind another voice. */
    const after = (): FaceMood => turned('neutral', mood, gapBefore(speech, before ?? sounding), true)
    const worn = (): FaceMood => {
      if (before === undefined) return sounding === null ? moodNow(seat) : heardOf(seat)?.feels ?? after()
      if (before.seat !== seat || !isTheirs(before)) return after()
      return isRecording(before) ? able(seat, before.mood ?? 'neutral') : lookOf(before)
    }
    return { mood, from: worn() }
  }

  /**
   * How much later than right behind another one something begins, in milliseconds: the silence, and the lead of a mouth at rest,
   * which it has not in Light mode.
   */
  const gapBefore = (one: Speech<P> | Recording<P>, previous: Voiced<P> | null | undefined): number =>
    silenceOf(one) + (!light && !isRecording(one) && previous?.seat != null && previous.seat !== one.seat ? MOUTH_LEAD_S * 1_000 : 0)

  /** Whether speech begins with this piece: nothing sounds, and nothing is heard before it. */
  const begins = ({ said }: Speech<P>): boolean => sounding === null && said.before() === undefined && said.begun?.() !== true

  /** The longest the sound of a piece is held back for its first picture; see the head of this file. */
  const capOf = (speech: Speech<P>): number => {
    if (!slow) return START_CAP_MS
    if (missed >= MOST_MISSED) return 0
    if (!begins(speech)) return Math.min(SLOW_CAP_MS, Math.max(0, untilBefore(speech)))
    if (firsts.length === 0) return SLOW_CAP_MS
    const longest = Math.max(...firsts)
    return longest < MOST_CAP_MS ? Math.min(MOST_CAP_MS, SPARE * longest) : 0
  }

  /** How long the first picture of a piece takes that is sent now, in milliseconds, or how long it is waited for when that is less. */
  const firstOf = (speech: Speech<P>): number =>
    slow ? Math.min(capOf(speech), Math.max(START_CAP_MS / 2, ...firsts)) : START_CAP_MS / 2

  /**
   * How soon a piece begins, in milliseconds: after all that is heard before it, but not before it has its pictures when its
   * sound still waits for them. Below 0 when it has begun.
   */
  const untilBegins = (speech: Speech<P>): number => {
    if (speech.out || sounding?.speech === speech) return untilBefore(speech)
    return Math.max(firstOf(speech), untilBefore(speech))
  }

  /** The same without that wait: when all is over that is heard before it. */
  const untilBefore = (speech: Speech<P>): number => {
    const { clock, startsAt, endsAt } = sounding ?? {}
    if (clock !== undefined && startsAt !== undefined && sounding?.speech === speech) return (startsAt - clock.currentTime) * 1_000
    const before = aheadOf(speech)
    const [next] = before
    const rest = clock !== undefined && endsAt !== undefined ? Math.max(0, endsAt - clock.currentTime) * 1_000
      // The silence before that one is counted below.
      : sounding === null && next !== undefined && !isRecording(next) ? untilBegins(next) - silenceOf(next) : 0
    const until = before.reduce((sum, one, at) => sum + gapBefore(one, before[at - 1] ?? sounding) + one.seconds * 1_000, rest)
      + gapBefore(speech, before.at(-1) ?? sounding)
    return speech.out && sounding === null && next === undefined && atRest(speech.seat) ? silenceOf(speech) + MOUTH_LEAD_S * 1_000 : until
  }

  /** Where in the clip a piece begins: the service goes on by itself from the piece that is heard right before it, if it drew that last. */
  const beginningOf = (speech: Speech<P>): Beginning => {
    const { frames, lastSent, drawing } = speech.seat
    return pieceBefore(speech)?.sending?.job === lastSent && frames.expects(lastSent)
      ? { behind: lastSent, base: undefined }
      : { behind: undefined, base: drawing?.clipAt(untilBegins(speech)) }
  }

  /**
   * Whether the pictures of a piece are those that belong where it begins, as far as that is known by now.
   * @param speech - the piece.
   * @param sending - what it was drawn under.
   * @param most - how many pictures it may be off.
   */
  const isInPlace = (speech: Speech<P>, { job, meant, beginning }: Sending, most: number): boolean => {
    // It is only just being sent, or there is nothing to go by.
    const { drawing: box, frames } = speech.seat
    if (beginning === null || box === null) return true
    const due = expressionOf(speech)
    if (due?.from !== meant?.from) return false
    if (beginning.behind !== undefined && pieceBefore(speech)?.sending?.job === beginning.behind) return true
    const until = untilBegins(speech)
    if (box.clipAt(until) === undefined) return true
    const place = frames.drawnFrom(job) ?? beginning.base
    // Asked for each of them, because the clip goes round, and only what draws it knows where.
    return Array.from({ length: 2 * most + 1 }, (_none, at) => box.clipAt(until + (at - most) * 1_000 / FACE_FPS)).includes(place)
  }

  /**
   * Expect the pictures of a piece, under a new number: those of an earlier sending may still be on their way.
   * @param speech - the piece.
   * @param leads - see {@link Sending.leads}.
   */
  const announce = (speech: Speech<P>, leads = false): Sending => {
    const { frames, drawing } = speech.seat
    lastJob += 1
    const job = lastJob
    // One that comes behind others is not timed, nor one that waited for the face, whose service has just begun.
    const timed = !seats.some(seat => seat.frames.busy() || seat.late.size > 0) && speech.sound === null
    const begun = new Promise<void>((resolve) => {
      frames.open(job, () => {
        if (sending.sentAt !== undefined && frames.expects(job)) {
          sending.drawable = true
          // Measured by the long cap after a short wait, too: that is the one it has to keep to.
          const tookMs = deps.now() - sending.sentAt
          if (timed) {
            slow = tookMs > START_CAP_MS
            firsts = slow ? [...firsts.slice(-2), tookMs] : []
            missed = 0
          }
        }
        resolve()
      })
    })
    const sending: Sending = {
      job, begun, timed, leads, sentAt: undefined, meant: undefined, beginning: null, drawable: false,
    }
    speech.sending = sending
    drawing?.wake()
    return sending
  }

  /**
   * The next thing that is heard, and nothing sounds: have the face turn to its mood, if there is time for that before it begins,
   * which is at least as long as its first picture takes. That picture shows what it wears then.
   */
  const turn = (speech: Speech<P>): void => {
    const { seat, said } = speech
    if (sounding !== null || said.waits?.() === true || inOrder()[0] !== speech) return
    const mood = able(seat, said.mood)
    seat.held = turned(moodNow(seat), mood, untilBegins(speech), seat.drawing?.ready?.(mood) === true)
  }

  /** Have an announced piece drawn. It is let go when the server does not take it. */
  const send = (speech: Speech<P>, sending: Sending, sound: ArrayBuffer): void => {
    const { seat } = speech
    const { job } = sending
    turn(speech)
    const expression = expressionOf(speech)
    sending.sentAt = deps.now()
    sending.meant = expression
    seat.posted = true
    seat.undone.add(job)
    line = line
      .then(async () => {
        const sounds = aheadOf(speech).filter(isRecording)
        // How long they are is known in a moment, but not at once.
        if (sounds.length > 0) await within(Promise.all(sounds.map(({ read }) => read)), START_CAP_MS / 2)
        if (!seat.frames.expects(job)) return false
        const beginning = beginningOf(speech)
        sending.beginning = beginning
        seat.lastSent = job
        const { face } = standing(seat)
        const whose = isAlone() || face === null ? [] : [face.id]
        const pictures = deps.pictures?.() ?? 'auto'
        if (!light) return await host.speak(job, sound, beginning.base, expression, ...pictures === 'auto' ? whose : [whose[0], pictures] as const)
        const small = packSound(sound)
        return small !== null && await host.speakSmall(job, small, beginning.base, () => seat.frames.expects(job), ...whose)
      })
      .catch(() => false)
      .then((taken) => {
        if (taken) return
        seat.late.delete(job)
        seat.undone.delete(job)
        seat.frames.drop(job)
      })
  }

  /** Have the pieces that wait drawn, if the face is up. */
  const catchUp = (): void => {
    if (!view.live) {
      for (const speech of waiting) forget(speech)
      return
    }
    for (const speech of waiting) {
      if (isWanted(speech)) copy(speech)
      // It is copied again should there be a face before it is heard.
      else speech.sound = null
    }
    if (!seats.every(coming)) nudge()
    for (const seat of seats) if (up(seat)) takeMoods(seat)
    // What is heard next is drawn first: a reply goes before news that was announced sooner.
    for (const speech of inOrder()) {
      if (isRecording(speech) || !isWanted(speech) || !up(speech.seat) || isDrawn(speech)) continue
      // The player is decoding it: it begins this very moment.
      if (speech.sound === null && speech.original !== null) continue
      const sending = announce(speech)
      // Otherwise it is sent as soon as its sound is made.
      if (speech.sound === null) continue
      speech.seat.late.add(sending.job)
      send(speech, sending, speech.sound)
    }
  }

  /** The turn of a piece comes: have it drawn, if it is not, or once more, if its pictures do not belong where it begins. */
  const soon = (speech: Speech<P>): void => {
    // One whose sound is not made is sent when it is.
    if (!view.live || speech.original === null) return
    // It was silenced along with a reply that the user cut off, as news is that waits behind one, and is heard after all.
    if (!waiting.has(speech)) join(speech)
    if (!isWanted(speech)) return
    copy(speech)
    const { seat: { frames }, sending, sound } = speech
    if (sound === null || !up(speech.seat)) return
    let leads = false
    if (sending !== null && frames.expects(sending.job)) {
      const isNow = sounding === null && aheadOf(speech).length === 0
      if (isInPlace(speech, sending, isNow ? OFF_PLACE_NOW : OFF_PLACE)) return
      if ((slow || seats.some(seat => seat.undone.size > 0)) && untilBegins(speech) < firstOf(speech)) return
      leads = frames.canOpen(sending.job)
      frames.drop(sending.job)
      tellHeard(speech.seat, sending.job, () => null)
    }
    send(speech, announce(speech, leads), sound)
  }

  const disconnect = (): void => {
    if (retryTimer !== undefined) deps.clearTimer(retryTimer)
    retryTimer = undefined
    hangUp?.()
    hangUp = null
    sharpAsked = null
    receipts.reset()
    set({ noHd: '', ...othersAs('off') })
    for (const seat of seats) down(seat)
  }

  /** Look again at what the face is wanted for: open or close the stream, and see to the pieces that wait. */
  const refresh = (): void => {
    if (light !== (deps.light?.() === true)) {
      light = !light
      noLight = false
      disconnect()
      // Neither what it was, nor why it was not there, holds for the other one.
      if (view.state !== 'elsewhere') set({ state: 'off', message: '' })
    }
    connect()
    catchUp()
    nudge()
  }

  /** Open or close the stream, whichever is due. The host runs the service for exactly as long as it is open. */
  const connect = (): void => {
    if (!view.live || view.shown !== true || wish !== null || !deps.hasSound()) {
      disconnect()
      if (view.state !== 'elsewhere' || view.shown !== true) set({ state: 'off', message: '' })
      return
    }
    if (hangUp !== null || retryTimer !== undefined || view.state === 'elsewhere') return
    if (noLight) {
      set({ state: 'failed', message: NO_LIGHT, second: null, third: null })
      return
    }
    set({ state: view.face === null ? 'off' : 'loading', message: '', ...othersAs('loading') })
    slow = false
    firsts = []
    missed = 0
    came = 0
    hangUp = host.stream({
      onAlive: () => { came += 1 },
      onOpen: (isLight) => {
        if (light && isLight !== true) {
          noLight = true
          disconnect()
          connect()
          return
        }
        // The small face has no HD.
        if (light) return
        sharpAsked = false
        void askSharp()
      },
      onState: ({ shown, state, message, face, facts, second = null, third = null, setup = '' }) => {
        retryMs = RETRY_FIRST_MS
        known = true
        const seated = seatThem(same(face), sameOther(second), sameOther(third))
        const all = [{ state, face }, seated.second, seated.third]
        for (const [at, seat] of seats.entries()) {
          const one = all[at]
          const id = one?.state === 'ready' ? one.face?.id : undefined
          // Whoever has left has taken along what was still being drawn, and nothing says that it is done.
          if (id === undefined || id !== seat.upFor) down(seat)
          seat.upFor = id
        }
        set({ shown, state, message, setup, facts: sameFacts(facts), ...seated })
        // Hidden from another page.
        if (view.shown !== true) refresh()
        else catchUp()
        if (deps.now() - expectedAt < EXPECT_MS) wake()
      },
      onFrame: (job, n, base, jpeg, patch, facts) => {
        // A whole picture has no place on the small face.
        if (light && patch === undefined) return
        seats.find(({ frames }) => frames.expects(job))?.frames.add(job, n, base, jpeg, patch, facts)
        if (light) receipts.arrived(jpeg.length)
      },
      onDone: (job) => {
        for (const { late, undone } of seats) {
          late.delete(job)
          undone.delete(job)
        }
      },
      onHd: (message) => { set({ noHd: sharp ? message : '' }) },
      onEnd: (taken) => {
        disconnect()
        if (taken) {
          set({ state: 'elsewhere', message: isAlone() ? 'The face is on another page.' : 'The faces are on another page.' })
          catchUp()
          return
        }
        set({ state: 'unreachable', message: isAlone() ? 'The face lost its connection.' : 'The faces lost their connection.' })
        retryTimer = deps.setTimer(() => {
          retryTimer = undefined
          refresh()
        }, retryMs)
        retryMs = Math.min(retryMs * 2, RETRY_LAST_MS)
      },
    }, ...light ? [true] : [])
  }

  const adopt = (status: FaceStatus): void => {
    const face = same(status.faces.find(one => one.id === status.selected) ?? null)
    known = true
    const beside = chosenBeside({ double: status.double ?? null, triple: status.triple ?? null })
    const { state, message, facts } = view
    // What is wrong with the connection is said of the first and is about all of them.
    const isCut = state === 'elsewhere' || state === 'unreachable'
    const first: OtherFace | null = view.face === null
      ? null : { face: view.face, facts, ...isCut ? { state: view.second?.state ?? 'off', message: '' } : { state, message } }
    // Who is where now, as far as those are known who were there before; the stream says the rest soon.
    const [now, ...others] = placed([first, view.second, view.third], one => one?.face.id, [face?.id, ...beside])
    const moved: Partial<FaceView> = now === null || now === first || now.face.id !== face?.id
      ? {} : { facts: now.facts, ...isCut ? {} : { state: now.state, message: now.message } }
    // Without a stream nothing says so when it is another one by now, or none.
    const [second, third] = others.map((one, at) => hangUp === null && one?.face.id !== beside[at] ? null : one)
    // A wish still on its way is newer than this answer.
    set({ ...moved, setup: status.setup ?? '', ...seatThem(face, second ?? null, third ?? null), ...wish === null ? { shown: status.shown } : {} })
    refresh()
  }

  const look = (): Promise<void> => {
    const mine = session
    const asked: Promise<void> = host.status()
      .then((status) => { if (session === mine) adopt(status) })
      // Without a server there is no face, and voice has its own word for the second.
      .catch(() => undefined)
      .finally(() => { if (looking === asked) looking = null })
    looking = asked
    return asked
  }

  /** Bring the server in line with the last wish; those overtaken on the way are never sent. */
  const settle = async (): Promise<void> => {
    let status: FaceStatus | null = null
    let sent: boolean | null = null
    while (sent !== wish && wish !== null) {
      sent = wish
      try {
        status = await host.show(sent)
      } catch (error) {
        wish = null
        const message = error instanceof Error ? error.message : NO_ANSWER
        set({ state: view.shown === true ? 'unreachable' : 'off', message })
        catchUp()
        return
      }
    }
    wish = null
    if (status !== null) adopt(status)
  }

  /** Ask the server to show or hide it. */
  const show = async (shown: boolean): Promise<void> => {
    wish = shown
    set({ shown, ...shown ? { state: view.face === null ? 'off' as const : 'loading' as const, message: '', ...othersAs('loading') } : {} })
    // Gone from this page at once, whatever the server is doing.
    if (!shown) refresh()
    wishing ??= settle().finally(() => { wishing = null })
    await wishing
  }

  /** Resolves with the gate, or when the wait is over. */
  const within = (gate: Promise<unknown>, ms: number): Promise<void> => new Promise((resolve) => {
    const timer = deps.setTimer(resolve, ms)
    void gate.then(() => {
      deps.clearTimer(timer)
      resolve()
    })
  })

  /** The piece on the speaker is over or was cut; nothing changes when there was none. */
  const quiet = (): void => {
    if (sounding === null) return
    const now = deps.now()
    const next = inOrder()[0]
    for (const seat of seats) {
      const [mine, mood] = [heardOf(seat), moodNow(seat)]
      if (mine !== null) {
        seat.last = mood
        seat.lastAt = now
        if (mine.speech !== null) seat.spokeUntil = now
      }
      // It keeps on what its next piece was drawn to begin with, or turns to that in the silence before it.
      const isNext = next !== undefined && next.seat === seat && !isRecording(next) && next.said.waits?.() !== true
      seat.held = isNext ? able(seat, (isDrawn(next) ? next.sending?.meant?.from : undefined) ?? mood) : null
    }
    sounding = null
  }

  /** A piece or a sound begins: nobody waits for one in silence any more. */
  const begin = (piece: NonNullable<typeof sounding>): void => {
    sounding = piece
    for (const seat of seats) seat.held = null
  }

  /** Whether the mouth of a face has closed after the last piece, so that the next one begins speech anew. */
  const atRest = (seat: Seat<P>): boolean => deps.now() - seat.spokeUntil >= FADE_OUT_MS

  /** A piece is on the speaker or will never be. */
  const part = (speech: Speech<P>): void => {
    speech.original = null
    forget(speech)
  }

  /** Let go of a piece altogether, its pictures too. */
  const drop = (speech: Speech<P>): void => {
    part(speech)
    if (speech.sending === null) return
    speech.seat.frames.drop(speech.sending.job)
    tellHeard(speech.seat, speech.sending.job, () => null)
  }

  /**
   * Wait until the face is up and has the first picture of a piece, for as long as that can be expected.
   * @param speech - the piece, its sound made.
   * @param from - since when its sound is held back.
   */
  const untilFace = async (speech: Speech<P>, from: number): Promise<void> => {
    const { seat } = speech
    const why = standing(seat).state === 'asleep' ? 'asleep' : 'loading'
    let capHit = false
    heldBack.add(speech)
    set({ holding: true })
    while (waiting.has(speech)) {
      const { sending } = speech
      // From catchUp(), as soon as the face is up.
      const sent = sending !== null && seat.frames.expects(sending.job) ? sending : null
      if (sent === null ? !isTheirs(speech) || !isWaitedFor(seat) : sent.drawable || !seen(seat)) break
      wake()
      const left = from + LOAD_CAP_MS - deps.now()
      if (left <= 0) {
        capHit = true
        // The others that are held have waited long enough as well.
        if (sent === null) seat.gaveUp = true
        break
      }
      const changed = new Promise<void>((resolve) => { speech.nudge = resolve })
      await within(sent === null ? changed : Promise.race([changed, sent.begun]), left)
    }
    speech.wait = { why, heldMs: deps.now() - from, capMs: LOAD_CAP_MS, capHit }
    speech.nudge = () => undefined
    heldBack.delete(speech)
    set({ holding: heldBack.size > 0 })
    nudge()
  }

  /** The sound of a piece is made. */
  const take = (speech: Speech<P>, bytes: ArrayBuffer): void => {
    speech.original = bytes
    speech.seconds = wavSeconds(bytes)
    speech.loudness = loudnessOf(bytes)
    if (waiting.has(speech) && isWanted(speech)) copy(speech)
  }

  /** Have a piece drawn, and wait until the mouth can move with it. */
  const untilDrawn = async (speech: Speech<P>): Promise<void> => {
    const { seat: { frames }, sending, sound } = speech
    // Given up in the meantime, or there is no face for it any more.
    if (sound === null) return
    const from = deps.now()
    if (sending !== null && frames.expects(sending.job)) {
      send(speech, sending, sound)
      const capMs = capOf(speech)
      await within(sending.begun, capMs)
      const capHit = frames.expects(sending.job) && !sending.drawable
      speech.wait = { why: 'picture', heldMs: deps.now() - from, capMs, capHit }
      if (sending.timed && capHit) {
        slow = true
        // It was waited for as long as they took of late, and in vain: that is not how long they take now.
        if (capMs >= Math.max(SLOW_CAP_MS, ...firsts)) {
          firsts = []
          missed += 1
        }
      }
      if (capHit || sending.drawable) return
    }
    // The face is not up, or went away just now. catchUp() sends the piece when it is.
    if (waiting.has(speech) && begins(speech) && isTheirs(speech) && isWaitedFor(speech.seat)) await untilFace(speech, from)
  }

  /** Have a piece drawn when its sound is made, and hand that on as soon as the mouth can move with it. */
  const hold = async (speech: Speech<P>, wav: Promise<ArrayBuffer>): Promise<ArrayBuffer> => {
    let bytes: ArrayBuffer
    try {
      bytes = await wav
    } catch (error) {
      drop(speech)
      throw error
    }
    take(speech, bytes)
    await untilDrawn(speech)
    speech.out = true
    return bytes
  }

  /** Take the sound of a piece that is not held, because there was no face when it was announced. One may come before it is heard. */
  const watch = (speech: Speech<P>, wav: Promise<ArrayBuffer>): void => {
    speech.out = true
    wav.then((bytes) => {
      take(speech, bytes)
      const { seat, sending, sound } = speech
      if (sound !== null && sending !== null && seat.frames.expects(sending.job)) send(speech, sending, sound)
    }, () => { drop(speech) })
  }

  /** Count a sound that is on its way to the page. */
  const track = (wav: Promise<ArrayBuffer>): void => {
    arriving += 1
    const there = (): void => {
      arriving -= 1
      if (arriving > 0) return
      const waiters = whenFree
      whenFree = []
      for (const go of waiters) go()
    }
    wav.then(there, there)
  }

  /** What the server has to know in Light mode to send the pictures that are still of use, and no other. */
  const receipts = createReceipts({
    read: () => arriving > 0 && seats.reduce((sum, { frames }) => sum + frames.stock(), 0) >= STOCK ? null : ({
      at: seats.map(({ frames }) => frames.sounds()).find(at => at !== null) ?? null,
      jobs: [...sounding?.speech == null ? [] : [sounding.speech], ...inOrder()]
        .flatMap(one => isRecording(one) || one.sending === null || !isDrawn(one) ? [] : [one.sending.job]),
      last: lastJob,
    }),
    send: receipt => host.heard(receipt),
    setTimer: (handler, delayMs) => deps.setTimer(handler, delayMs),
    clearTimer: (id) => { deps.clearTimer(id) },
  })

  /** Speech begins with this piece: let the mouth lead, and write its timings down once they are all in. */
  const openingOn = ({ seat, said, sending, wait }: Speech<P>, clock: SoundClock, startsAt: number): Opening => {
    const begunWith = sending !== null && seat.frames.canOpen(sending.job)
    const startedAt = deps.now()
    const leadMs = (startsAt - clock.currentTime) * 1_000
    const latencyMs = (clock.outputLatency ?? 0) * 1_000
    return {
      lead: MOUTH_LEAD_S,
      onMouth: (heard, pictureAt) => {
        deps.log(startLine({ job: sending?.job, sentAt: sending?.sentAt, pictureAt, wait, begunWith, startedAt, leadMs, latencyMs, heard }))
        said.onBegun?.({
          held: wait.heldMs, why: WHY[wait.why][0], picture: begunWith ? 1 : 0, ...heard === null ? {} : { mouth: heard * 1_000 },
        })
      },
    }
  }

  /** A piece has been heard: say what became of it. */
  const noteOn = ({ seat, sending, seconds, wait }: Speech<P>, startedAt: number | undefined): void => {
    if (deps.onSentence === undefined || startedAt === undefined || light) return
    const its = tally !== undefined && tally.job === sending?.job ? tally : undefined
    const since = (at: number | undefined): number | undefined =>
      sending?.sentAt === undefined || at === undefined ? undefined : at - sending.sentAt
    deps.onSentence({
      place: FACE_PLACES.find(place => seats[place - 1] === seat), state: standing(seat).state, lengthMs: seconds * 1_000,
      heldMs: wait.heldMs, capMs: wait.capMs, firstMs: since(its?.cameAt), startMs: since(startedAt), tally: its,
    })
  }

  /** Whether a face is to look as if it thought: with several that of whoever answers, or all as long as nobody knows who does. */
  const thinks = (seat: Seat<P>): boolean => thinkingSince !== null && deps.now() - thinkingSince >= THINK_MS
    && (isAlone() || thinker === undefined || thinker === standing(seat).face?.id)

  /** What a face is to wear at this moment; see {@link FaceActs.mood}. */
  const moodNow = (seat: Seat<P>): FaceMood => {
    const mine = heardOf(seat)
    if (mine !== null) return mine.feels
    if (sounding === null) {
      if (seat.held !== null) return seat.held
      takeMoods(seat)
      if (thinks(seat) && seat.moods.includes('thinking')) return 'thinking'
    }
    return deps.now() - seat.lastAt < LINGER_MS ? able(seat, seat.last) : 'neutral'
  }

  /** What the face will wear soon, as far as that is known, so that its clip is there in time. */
  const moodSoon = (seat: Seat<P>): FaceMood | undefined => {
    if (ahead.size === 0 || heardOf(seat) !== null) return undefined
    const [next] = inOrder()
    if (next === undefined || isRecording(next) || next.seat !== seat || next.said.waits?.() === true) return undefined
    return sounding !== null && untilBegins(next) > PREPARE_MS ? undefined : able(seat, next.said.mood)
  }

  /** Whether something is said by another one of those that are drawn. */
  const others = (voiced: Voiced<P>, seat: Seat<P>): boolean =>
    !isAlone() && voiced.seat !== null && voiced.seat !== seat && isTheirs(voiced)

  /** Have a face nod, if it can. No other one nods soon after that. */
  const nodWith = (seat: Seat<P>): void => {
    if (seat.drawing?.nod === undefined) return
    nodded = seat
    noddedAt = deps.now()
    seat.drawing.nod()
  }

  /** Another one has ended a sentence: now and then one that listens nods to that, unless it is about to speak itself. */
  const agree = (piece: Voiced<P>): void => {
    const next = inOrder()[0]?.seat
    const listening = seats.filter(seat => seat.drawing !== null && seat !== next && others(piece, seat))
    if (listening.length === 0 || deps.now() - noddedAt < AGREE_APART_MS || random() >= AGREE_CHANCE) return
    const one = after(listening, nodded)
    if (one !== undefined) nodWith(one)
  }

  /** The seat of an avatar; undefined while it has none. */
  const seatOf = (avatar: string): Seat<P> | undefined => seats.find(seat => standing(seat).face?.id === avatar)

  /** Whose something is that is said or heard: that of whoever says it, and of the first for one who is not known here. */
  const voiced = (avatar: string | undefined): { seat: Seat<P>; avatar: string | undefined } => isAlone() || avatar === undefined
    ? { seat: seats[0], avatar: undefined }
    : { seat: seatOf(avatar) ?? seats[0], avatar }

  /** What the avatar in a seat does, whichever seat that is by then. */
  const actsOf = (whose: () => Seat<P> | undefined): FaceActs<P> => {
    const ask = <T>(what: (seat: Seat<P>) => T, none: T): T => {
      const seat = whose()
      return seat === undefined ? none : what(seat)
    }
    return {
      mood: () => ask<FaceMood>(moodNow, 'neutral'),
      next: () => ask(moodSoon, undefined),
      told: () => ask(({ told }) => told, null),
      due: () => ask((seat) => {
        const due = seat.frames.due()
        seat.told = due === null ? null : toldOf(due.facts)
        return due
      }, null),
      busy: () => ask(({ frames }) => frames.busy(), false),
      doing: () => ask<FaceDoing>((seat) => {
        if (sounding === null ? deps.now() - seat.spokeUntil < REPLY_GAP_MS : heardOf(seat) !== null) return 'speaking'
        return thinks(seat) ? 'thinking' : 'rest'
      }, 'rest'),
      listens: () => ask<Listens>((seat) => {
        if (sounding !== null) return others(sounding, seat) ? 'other' : null
        if (hears) return listener === seat ? 'user' : null
        // The reply of another one goes on in the pauses between its sentences.
        const isGap = !isAlone() && seats.some(one => one !== seat && deps.now() - one.spokeUntil < REPLY_GAP_MS)
        return isGap ? 'other' : null
      }, null),
      loud: () => ask((seat) => {
        const heard = heardOf(seat)
        if (heard === null) return null
        const { clock, startsAt, loudness } = heard
        return clock === undefined || loudness === null ? 0 : loudness(clock.currentTime - startsAt - (clock.outputLatency ?? 0))
      }, null),
      attach(box: FaceDrawing): () => void {
        const seat = whose()
        // It has just left, and its box goes as well.
        if (seat === undefined) return () => undefined
        seat.drawing = box
        undress(seat)
        // What is said can be drawn from now on.
        if (light) catchUp()
        return () => {
          if (seat.drawing !== box) return
          seat.drawing = null
          undress(seat)
        }
      },
    }
  }

  return {
    ...actsOf(() => seats[0]),
    of: avatar => actsOf(() => seatOf(avatar)),
    view: () => view,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    open(): () => void {
      session += 1
      const mine = session
      known = false
      noLight = false
      // How long the server was gone before says nothing about now.
      retryMs = RETRY_FIRST_MS
      // Nothing of an older one is heard any more.
      for (const speech of waiting) forget(speech)
      set({ live: true })
      if (view.state === 'elsewhere') set({ state: 'off', message: '' })
      refresh()
      void look()
      return () => {
        if (session !== mine) return
        session += 1
        thinkingSince = null
        thinker = undefined
        expectedAt = -Infinity
        set({ live: false })
        refresh()
      }
    },
    refresh,
    expect(): void {
      expectedAt = deps.now()
      wake()
    },
    async voice(): Promise<string> {
      // Asked anew where the question before found no server, as when that has just been started as well.
      if (!known) await within(looking ?? look(), VOICE_CAP_MS)
      return view.face?.voice ?? ''
    },
    stand(place: FacePlace = 1): () => void {
      places[place] += 1
      let isThere = true
      return () => {
        if (!isThere) return
        isThere = false
        places[place] -= 1
        nudge()
      }
    },
    follow(wav: Promise<ArrayBuffer>, said: PieceMood = { mood: 'neutral', before: () => undefined }, avatar?: string): FacePiece {
      wake()
      const speech: Speech<P> = {
        ...voiced(avatar), said, original: null, sound: null, out: false, seconds: 0, loudness: null, sending: null,
        wait: { why: 'nothing', heldMs: 0, capMs: 0, capHit: false }, nudge: () => undefined,
      }
      const { seat } = speech
      const { frames } = seat
      /** When it was put on the speaker. */
      let startedAt: number | undefined
      track(wav)
      // In Light mode nothing is held back for a picture.
      const wanted = isWanted(speech) && !light
      if (view.live) {
        join(speech)
        if (!wanted) watch(speech, wav)
        if (isWanted(speech) && up(seat)) announce(speech)
      }
      return {
        wav: wanted ? hold(speech, wav) : wav,
        cue: next => ({
          lead(clock: SoundClock): number {
            const { sending } = speech
            if (light || sending === null || !(sending.leads || frames.canOpen(sending.job))) return 0
            if (!atRest(seat) || seat.drawing === null || !deps.visible()) return 0
            return Math.max(0, MOUTH_LEAD_S - (clock.outputLatency ?? 0))
          },
          onStart(clock?: SoundClock, startsAt = clock?.currentTime ?? 0): void {
            const { sending, seconds, loudness } = speech
            const opens = atRest(seat)
            startedAt = deps.now()
            takeMoods(seat)
            // Noted for a piece without the face as well: the one behind it may have it.
            begin({
              seat, avatar: speech.avatar, clock: seconds > 0 ? clock : undefined, startsAt, endsAt: startsAt + seconds, loudness,
              feels: lookOf(speech), speech,
            })
            part(speech)
            const opening = opens && clock !== undefined ? openingOn(speech, clock, startsAt) : undefined
            // First: whoever comes next may cancel from here.
            if (sending !== null) {
              if (clock === undefined) frames.drop(sending.job)
              else frames.start(sending.job, clock, seconds, startsAt, opening)
              tellHeard(seat, sending.job, () => clock === undefined ? null : clock.currentTime - startsAt - (clock.outputLatency ?? 0))
              if (light) receipts.tell()
            } else if (speech.wait.why !== 'nothing') {
              // It was waited for, and never came.
              opening?.onMouth(null, undefined)
            }
            next.onStart()
          },
          onEnd(): void {
            const isOver = sounding?.speech === speech
            quiet()
            drop(speech)
            noteOn(speech, startedAt)
            if (isOver) agree(speech)
            next.onEnd()
          },
        }),
        soon: () => { soon(speech) },
        drop: () => { drop(speech) },
      }
    },
    sound(wav: Promise<ArrayBuffer>, mood: FaceMood | undefined, place = (): number => 0, avatar?: string): FacePiece {
      const whose = voiced(avatar)
      const { seat } = whose
      let loudness: Loudness | null = null
      track(wav)
      const measured = wav.then((bytes) => {
        recording.seconds = wavSeconds(bytes)
        loudness = loudnessOf(bytes)
        return bytes
      })
      /** It has begun, or will never be heard. */
      const over = (): void => { ahead.delete(recording) }
      const recording: Recording<P> = { ...whose, seconds: 0, read: measured.then(() => undefined, over), mood, place }
      ahead.add(recording)
      return {
        wav: measured,
        cue: next => ({
          onStart(clock?: SoundClock, startsAt = clock?.currentTime ?? 0): void {
            const { seconds } = recording
            over()
            takeMoods(seat)
            begin({
              ...whose, clock: seconds > 0 ? clock : undefined, startsAt, endsAt: startsAt + seconds, loudness,
              feels: mood === undefined ? moodNow(seat) : able(seat, mood), speech: null,
            })
            next.onStart()
          },
          onEnd(): void {
            quiet()
            // The player may have refused it, and it never began.
            over()
            next.onEnd()
          },
        }),
        drop: over,
      }
    },
    other(wav: Promise<ArrayBuffer>, place: () => number, silence?: () => number): FacePiece {
      track(wav)
      const measured = wav.then((bytes) => {
        recording.seconds = wavSeconds(bytes)
        return bytes
      })
      const over = (): void => { ahead.delete(recording) }
      const nobody = { seat: null, avatar: undefined }
      const recording: Recording<P> = { ...nobody, seconds: 0, read: measured.then(() => undefined, over), mood: 'neutral', place, silence }
      ahead.add(recording)
      return {
        wav: measured,
        cue: next => ({
          onStart(clock?: SoundClock, startsAt = clock?.currentTime ?? 0): void {
            const { seconds } = recording
            over()
            begin({
              ...nobody, clock: seconds > 0 ? clock : undefined, startsAt, endsAt: startsAt + seconds, loudness: null,
              feels: 'neutral', speech: null,
            })
            next.onStart()
          },
          onEnd(): void {
            quiet()
            over()
            next.onEnd()
          },
        }),
        drop: over,
      }
    },
    cancel(): void {
      quiet()
      for (const speech of waiting) forget(speech)
      ahead.clear()
      const isPosted = seats.some(({ posted }) => posted)
      for (const seat of seats) {
        seat.last = 'neutral'
        seat.told = null
        seat.frames.clear()
        seat.late.clear()
        seat.undone.clear()
        seat.posted = false
      }
      if (isPosted) line = line.then(() => host.cancel()).catch(() => undefined)
    },
    think(on: boolean, avatar?: string): void {
      thinker = on ? avatar : undefined
      if (!on) {
        thinkingSince = null
        return
      }
      if (thinkingSince !== null) return
      thinkingSince = deps.now()
      // Another face, or voice, may have been chosen on another page, which nothing else tells without a stream.
      if (view.live && hangUp === null) void look()
    },
    sharpen(on: boolean): void {
      sharp = on
      if (!on) set({ noHd: '' })
      void askSharp()
    },
    show,
    async retry(): Promise<void> {
      // Another stream would have those that are up load anew as well.
      const drawn = [view, view.second, view.third].filter(one => one !== null)
      const failed = drawn.filter(({ state }) => state === 'failed')
      if (hangUp !== null && failed.length > 0 && failed.length < drawn.length) {
        await host.show(true).then(adopt, () => undefined)
        return
      }
      if (view.state === 'elsewhere') set({ state: 'off', message: '' })
      disconnect()
      noLight = false
      retryMs = RETRY_FIRST_MS
      // A new stream alone would find a service that has failed as it is.
      await show(true)
    },
    adopt,
    nod: () => {
      if (deps.now() - noddedAt < NOD_APART_MS) return
      const next = after(seats.filter(({ drawing }) => drawing !== null), nodded)
      if (next !== undefined) nodWith(next)
    },
    hear: (on) => {
      if (on === hears) return
      hears = on
      if (on) listener = after(seats.filter(seat => standing(seat).face !== null), listener) ?? null
    },
    wink: (avatar) => {
      const during = sounding
      const whose = voiced(avatar)
      if (isTheirs(whose)) whose.seat.drawing?.wink?.(() => sounding === during)
    },
    look,
    streams: () => hangUp === null ? { is: 'resting' } : came === 0 ? { is: 'calling' } : { is: 'hearing', at: came },
    reopen(): void {
      disconnect()
      refresh()
    },
    lineFree: () => arriving === 0 ? Promise.resolve() : new Promise((resolve) => { whenFree.push(resolve) }),
  }
}

/** The server's side of the page's face; the settings ask it as well. */
export const faceHost = createFaceHost(voiceFetch, noteAvatars)

/** The page's face. */
export const pageFace: Face<ImageBitmap> = createFace<ImageBitmap>({
  host: faceHost,
  // A WebP, as the pictures of Light mode are, begins with the letter R.
  decode: jpeg => createImageBitmap(new Blob([jpeg], { type: jpeg[0] === 0x52 ? 'image/webp' : 'image/jpeg' })),
  now: () => performance.now(),
  setTimer: (handler, delayMs) => window.setTimeout(handler, delayMs),
  clearTimer: (id) => { window.clearTimeout(id) },
  visible: () => !document.hidden,
  hasSound: () => loadVoiceSettings(pageStorage).tts === 'local',
  light: isLightMode,
  pictures: () => lipPicturesOf(loadVoiceSettings(pageStorage)),
  onSentence: (record) => { faceReport.sentence(record) },
  log: (line) => { console.debug(line) },
})

/** What the watch hears of the page. A button that is pressed with a key gives a click alone. */
function followPage({ onBack, onPress }: { readonly onBack: () => void; readonly onPress: () => void }): () => void {
  document.addEventListener('visibilitychange', onBack)
  const backs = ['pageshow', 'focus']
  for (const back of backs) window.addEventListener(back, onBack)
  const presses = ['pointerup', 'click']
  for (const press of presses) window.addEventListener(press, onPress, true)
  return () => {
    document.removeEventListener('visibilitychange', onBack)
    for (const back of backs) window.removeEventListener(back, onBack)
    for (const press of presses) window.removeEventListener(press, onPress, true)
  }
}

/** Watches the faces that are drawn, and their stream. */
export const faceWatch: FaceWatch = createFaceWatch({
  now: () => performance.now(),
  setTimer: (handler, delayMs) => window.setTimeout(handler, delayMs),
  clearTimer: (id) => { window.clearTimeout(id) },
  visible: () => !document.hidden,
  follow: followPage,
  onRescue: ({ name, was, stillMs, tries }) => {
    const done = was === 'refused' ? 'and wants a press to play' : tries === 0 ? 'told to play' : `begun anew, try ${tries}`
    console.debug(`voice face watch: ${name} was ${was} for ${Math.round(stillMs)} ms, ${done}`)
  },
})

/**
 * Have the face for the length of a voice session.
 * @returns ends that; the service goes with it.
 */
export function openFace(): () => void {
  const close = pageFace.open()
  const unwatch = faceWatch.add({ name: 'the stream', look: () => pageFace.streams(), anew: () => { pageFace.reopen() }, isCheap: true })
  const forget = subscribeVoiceSettings(() => { pageFace.refresh() })
  const turned = (): void => {
    // Nothing is held for a face that nobody sees any more.
    if (document.hidden) pageFace.refresh()
    else void pageFace.look()
  }
  document.addEventListener('visibilitychange', turned)
  return () => {
    forget()
    unwatch()
    document.removeEventListener('visibilitychange', turned)
    close()
  }
}

/**
 * Tell the face that there will be something to say soon, so that one that sleeps is up by
 * then: the user has begun to speak or to type. Saying so again changes nothing.
 */
export function faceExpected(): void {
  pageFace.expect()
}

/**
 * Whose voice the next sentence of the live voice is said with.
 * @returns the local voice of the chosen face, or '' for the default one; it never rejects.
 */
export function faceVoice(): Promise<string> {
  return pageFace.voice()
}

/**
 * Whether an avatar has a place among the faces that are shown here, though its face may not be up yet.
 * @param avatar - its id.
 * @returns false as well for the others while only the first is drawn.
 */
export function hasFace(avatar: string): boolean {
  const { face, second, third } = pageFace.view()
  return [face, second?.face, third?.face].some(one => one?.id === avatar)
}

/**
 * Have the face of whoever says it speak one piece along with the speaker.
 * @param wav - the piece's sound, still in flight.
 * @param said - how it is meant; neutral when left out.
 * @param avatar - the id of whoever says it, while more than one talk.
 * @returns what to play instead, and the edges to report.
 */
export function followPiece(wav: Promise<ArrayBuffer>, said?: PieceMood, avatar?: string): FacePiece {
  return pageFace.follow(wav, said, avatar)
}

/**
 * Have the face go along with a recorded sound, with its mouth closed.
 * @param wav - the recording, still in flight.
 * @param mood - what to wear meanwhile; undefined for what it wears already.
 * @param place - where it stands in the order, as {@link PieceMood.place}.
 * @param avatar - as for {@link followPiece}.
 * @returns what to play, and the edges to report. It has to be dropped when it is not played after all.
 */
export function followSound(wav: Promise<ArrayBuffer>, mood: FaceMood | undefined, place?: () => number, avatar?: string): FacePiece {
  return pageFace.sound(wav, mood, place, avatar)
}

/**
 * Have the faces keep quiet while an avatar that has none here says something, or makes a sound.
 * @param wav - its sound, still in flight.
 * @param place - where it stands in the order, as {@link PieceMood.place}.
 * @param silence - as {@link PieceMood.silence}.
 * @returns what to play, and the edges to report. It has to be dropped when it is not played after all.
 */
export function followOther(wav: Promise<ArrayBuffer>, place: () => number, silence?: () => number): FacePiece {
  return pageFace.other(wav, place, silence)
}

/**
 * Tell the face whether the voice is thinking.
 * @param on - true from when it begins; saying so again changes nothing.
 * @param avatar - the id of whichever of several is to answer, once that is known.
 */
export function faceThinks(on: boolean, avatar?: string): void {
  pageFace.think(on, avatar)
}

/** Have the face nod once: the user pauses, and is not finished. Nothing while it speaks, or where its head cannot move. */
export function faceNods(): void {
  pageFace.nod()
}

/**
 * Have the face wink once, during the sentence that sounds now. Nothing for a face whose eyes are not known well enough.
 * @param avatar - as for {@link followPiece}.
 */
export function faceWinks(avatar?: string): void {
  pageFace.wink(avatar)
}

/** Close the mouth: the speaker has been silenced. */
export function cancelFace(): void {
  pageFace.cancel()
}
