/**
 * The talking face of the live voice: a picture whose mouth moves to what the
 * assistant says. The page plays the sound itself and draws the
 * pictures to the clock of that sound; this part of the server runs the program
 * that makes them, keeps the faces, and carries both ways between the two.
 *
 * Its own parts live beside this file:
 *
 * - `service.ts`: whether the service runs, and what goes through it
 * - `process.ts`: one of its processes in WSL, and `maker.ts`: one that makes the files of a face
 * - `samples.ts`: the avatars that come with the app
 * - `faces.ts`: the prepared faces, the one in use, and whether it is shown
 * - `memory.ts`: what each of them remembers, and `recall.ts`, the search in it
 * - `names.ts`: what a face can be called, and what one is called that nobody has named
 * - `pair.ts`: which faces chance picks, and what they speak with when some have the same voice
 * - `large.ts`: whether the page is drawn for in large pictures
 * - `light-feed.ts`: the pictures of speech on their way to a page in Light mode, and `light-files.ts`,
 *   the small files of a face for it
 * - `life.ts`: what the page moves a face by, besides its clip
 * - `wire.ts`: the records both sides speak
 *
 * The program itself is in the folder `avatar-engine/` and draws with Ditto. It runs in WSL, in the
 * app's own Linux, into which the setup brings all it needs (`../setup/face.ts`), or in another one that the settings name.
 *
 * ## When it runs
 *
 * Only while all of this holds: a page with a live voice session holds the stream
 * open, the face is shown, a face is chosen, and no new face is being prepared. Otherwise
 * there is no process, and nothing of it on the graphics card or in memory. Voice does not depend on any of it. With two or three
 * avatars it is one process with all their faces, see Two or three faces below.
 *
 * In the app's own Linux nothing is started while the setup says that it is not all there, or works on it (`engine-gate.ts`). A face
 * that should be up is `failed` then, with what the setup says of it, and `setup` has the same sentence in the status and in every
 * `state`, so that the page can lead there also when there is no face yet. What runs is ended before the setup begins, and as soon
 * as it has finished everything goes on by itself.
 *
 * Loading takes up to half a minute, and a page is often back sooner: it was reloaded, or the user pressed Hide
 * and then Show. So when the page has gone or the face was hidden, the process stays for `leaveGraceMs`, with all
 * faces it has, and they are `ready` at once for whoever comes back. Only the process stays: a hidden face is `off`
 * for every page from the first moment, nothing is drawn, and what was still to be said is dropped. Nothing is
 * loaded in that time that was not asked for before it, so of other avatars chosen meanwhile only those stay that were
 * there. Nor does it hold anything up: when a new face is prepared or one deleted, the process goes at once, and
 * so it does when it has failed or fallen asleep. With nothing loaded that is worth keeping, a page that has gone has
 * `DROP_MS` to come back.
 *
 * The switch is kept here, for all pages: hiding on one of them ends the face for every
 * one, and only pressing Show brings it back; a reload, a new session or another page never
 * does.
 *
 * With `loadAtStart` every start of the app is a Show as well, and the service
 * loads right then, before there is a page, so that the face is up when voice
 * begins. If no page comes, `idleMs` ends it, and the first page loads it again.
 *
 * A page does not let the voice speak to a face that is `loading` or `asleep`, but waits for
 * it. So `loading` is said from the moment the face is on its way, and `off` only while it is
 * not: something else has its place, such as a new face that is being prepared.
 *
 * Whoever is chosen stays until the user chooses somebody else.
 *
 * ## Who a face is
 *
 * A face can have a persona, which is for the talking model of the live voice and for nobody else:
 * `voice-agent.ts` asks for that of the chosen face, shown or not, through `voice-avatar.ts`.
 *
 * Every face has a name and a colour for it, which it is given when it is new. The user can change
 * the name. What `voice-avatar.ts` hands on begins with the name, so that the model knows it also
 * without a persona, and a new name counts as another persona.
 *
 * A face can also have a story and a diary, and all of them share a text about the user; see
 * `memory.ts` for the files. They are for the same model alone, which gets a passage when it looks something
 * up, and never the whole. It writes the diary; everything else is for the user to write.
 *
 * A face can have recordings of human sounds, such as a chuckle; see `sounds.ts` for the files. The live voice
 * decides when one is heard, and the page plays it as it is, without the service.
 *
 * ## Moods and the sharp version
 *
 * A face can have moods beside its neutral one, and a sharp version for desktop full screen. A mood comes with the face, or is made
 * by hand with `prepare.py`, see `avatar-engine/README.md`; here it can be deleted.
 *
 * The sharp version of a face with a clip is made when the user asks for it: that of its calm clip and of each mood, one after the other, on the
 * graphics card. So it follows the same rules as a new face, which is not prepared meanwhile, and the face is `off` until it is done.
 * Each clip that is finished stays, and the next time it goes on with the others. The face is `hd` once all of them have one.
 *
 * ## The avatars that come with the app
 *
 * The setup fetches their films, and has an avatar made of them here (`samples.ts`). That needs no graphics card, so a talk goes on meanwhile,
 * face included; it only waits for a face that is being prepared. The first avatar there is is chosen and shown by itself, also one the user has made.
 *
 * ## Moving it live
 *
 * The page moves the head and the eyes of a face on top of what its clip does: small movements, a nod, looks
 * aside, blinks and a wink. For that it needs to know how near everything on the face is, and where the eyes are in
 * every picture. `avatar-engine/life/` finds that out once for each clip, on the processor and in the background, while
 * voice is off and no new face is prepared; see `life.ts`. A face in the status and on the stream has `life: true`
 * when it is there. Without it, and where that part is not installed, a face moves as its clip does.
 *
 * ## What the voice does to the face
 *
 * Ditto hears more in a sentence than the mouth: the brows, which lift on stressed words, and how the head turns. Each `frame`
 * says both, and how much of a mood is in it, light ones too. An older face service sends none of these fields;
 * then they are not there, and the page moves the face without them.
 *
 * - `brow`, -1 to 1: how far the brows are up (above 0) or down against how they were filmed. 1 is as far as they ever go, and
 *   most of a sentence is within 0.3. A whole picture is drawn with them already. A light one is only the mouth, so there it is for
 *   the page to do something with the number, or nothing. It is not there while the service has them switched off (`--brows off`).
 * - `pose`, `[pitch, yaw, roll]` in degrees: how the voice turns the head against the clip. As the user sees the picture, above 0 is
 *   down, to the right, and leaning to the right. Most of it is within 5, and more than 8 is rare. No picture is drawn with it:
 *   the page turns the head if it wants to. `brow` and `pose` are 0 in the first and in the last picture of every sentence, so
 *   that nothing jumps where the clip goes on by itself.
 * - `level`, 0 to 1: how much of the `mood` of its sentence is in this picture.
 *
 * A mood need not stay as strong as it came. With `&ease=0.35` a sentence reaches its mood as always, has it in full until 1.8 s after
 * its beginning, and within the next 1.5 s falls softly to 0.35 of it, which stays to its end; the rest is the neutral mood. A sentence that is over
 * before that ends with more: `level` of its last picture says how much. What the page then still shows of `from` when the next one begins
 * goes with that as `&fromLevel=`, and the first picture is just that strong. Both are numbers from 0 to 1, and 400 for anything else.
 * Without them it is as if both were 1: a mood begins from the whole of the one before, and stays.
 *
 * ## Large pictures
 *
 * The pictures of a face are 640 (a clip) or 768 (a single picture) pixels wide. A face with
 * `hd` in the status has a sharp version as well, for desktop full screen, and that is always
 * 1920 x 1920. It shows the same part of the picture, so that a place given as a share of the
 * width is the same in both, and `base`, `n` and the mood count alike. Nothing is ever sent
 * large to a page that has not asked for it.
 *
 * 1. The page asks with `POST /voice-face/hd` `{ stream, hd: true }`, and with `hd: false` when
 *    it leaves full screen. The wish belongs to the stream and outlives everything else: the
 *    service loading, falling asleep and waking, another face. A new stream begins without it.
 * 2. The stream answers with `{ type: 'hd', state, why, message }`, at once and after every
 *    change: `loading` while the large pictures are read, `ready` when they are drawn from now
 *    on, and `off` while there are only small ones. `why` is then `''` (not asked for, or the
 *    face is not up), `none` (this face has no sharp version), `slow` (fewer than 25 pictures a
 *    second), `memory` or `failed`, and `message` says it to the user. After `slow` and
 *    `memory` it comes back by itself, with a new `ready`.
 *    With more than one face it is `double`: there are none then, and the wish holds again on Single.
 * 3. Each `frame` says with `side` how wide its picture is. That, and not the state, is what to
 *    go by: pictures are drawn ahead, so both sizes can be in one sentence, and small ones still
 *    come for a moment after `ready`. A frame without `side` is as wide as the face.
 *    A large one has about 370 kB.
 * 4. `GET /voice-face/file` with `hd=1` gives the large idle clip of each mood (VP9, 1920 x 1920,
 *    the same pictures in the same order as the small one, 10 to 33 MB), the picture and the
 *    lids. The lids belong where `hdLids` says, in pixels of the large picture.
 *
 * ## A PC that does not keep up
 *
 * 1. The page says with `POST /voice-face/heard` how far a sentence is heard, as it begins and when it is over. What would come too late
 *    is not drawn then: neither a sentence that is over, nor the part of one that has been heard by the time its pictures are there.
 *    Without that word every picture is drawn, one sentence after the other, and those behind come later and later.
 * 2. The service measures how many pictures a second it manages, and draws every second, third or fourth one where that is too few.
 *    The numbers `n` have gaps then. The state on the stream says so with `every` and `perSecond`, and the log with each change. Neither is there
 *    while every picture is drawn.
 * 3. A sentence can ask for every picture with `&pictures=all`, and for every second at most with `&pictures=fewer`. Both can be large ones, as long as
 *    the service keeps up with those.
 *
 * ## The light feed
 *
 * For a page in Light mode, whose line may carry 0.3 Mbit/s. The pictures above take 15 to 20. It has files and
 * pictures of its own, about a hundredth of that, and nothing of it changes anything for any other page.
 *
 * 1. The page asks for it with the stream: `GET /voice-face/stream?light=1`. `hello` says `light: true` then. A server
 *    that does not say so knows nothing of it and would send whole pictures, so the page closes the stream again.
 * 2. A face with `light` in the status and on the stream has small files, and that names them: see `light-files.ts`.
 *    They are made in the background, and at once for the face that such a page shows. The page never takes the large
 *    ones in their place. `GET /voice-face/file?id=&name=&light=<that>` gives `picture` (WebP) or `idle`, the calm clip
 *    alone (VP9, 480 pixels wide, the same pictures at the same moments); with `&from=&bytes=` only so many bytes from
 *    that one on, fewer at its end, so that a sentence need not wait behind a whole clip. The browser may keep them.
 * 3. The page sends its sound small, as IMA ADPCM (`../voice/adpcm.ts`), and in pieces for the same reason: `speak` with
 *    `&part=0..n-1&of=n`, in any order. The one that completes it is answered as the whole would be. There are no moods in it.
 * 4. A `frame` is only the mouth then, as WebP and with fewer pixels, and `at` says where in a picture that is `side` wide
 *    it belongs: `[left, top, width, height]`. Of each sentence there is every second one at most.
 * 5. The page says what has arrived, where in which sentence the sound is, and what it still waits for, with
 *    `POST /voice-face/wake` `{ stream, got, at: { job, n } | null, jobs, last }`; it shares that route, and wakes
 *    nothing. Only then the next pictures go, and those that would be too late never do:
 *    see `light-feed.ts`.
 *
 * ## Routes
 *
 * Every route answers 403 to a request that did not come straight from this PC, or that a page of
 * another site has sent ({@link isLocalRequest}). Bodies are JSON unless said otherwise.
 *
 * - `GET /voice-face/status` -> `{ shown, state, message, selected, faces,
 *   preparing, problem, sharp, setup }`: `preparing` is a percentage or null, and `problem` why the last
 *   preparation failed. `sharp` is null, or `{ id, percent, problem }` for the face whose sharp version is being made; with `percent` null
 *   it has failed, and `problem` says why. A face with a clip that has none, or not all of it, has `sharpen: { bytes, seconds,
 *   isBegun }`: what is still to be made of it takes that much. An avatar whose HD comes ready-made with the app never has that. It has
 *   `ready: { state, why?, error?, percent? }` instead, as {@link AvatarHd} says it: the setup unpacks that by itself, beside a talk. `setup` says what is missing that the setup can bring, or is ''. `shown` is the
 *   switch. With `?double=1` or `?triple=1` it has the other avatars of a talk as well; see Two or three avatars below.
 * - `POST /voice-face/show` `{ shown }` -> the status: Hide and Show. Both are answered
 *   at once. The process may stay for a while after hiding, see above.
 *   Showing also tries again after a failure.
 * - `GET /voice-face/stream` -> records of `wire.ts` for as long as the page wants
 *   the face: `hello` with the stream's id, `state` after every change, and
 *   `frame` (a JPEG) and `done` for each sentence. One page at a time: a newer stream ends
 *   the one before it with `taken`.
 * - `POST /voice-face/speak?stream=&job=&base=&mood=&from=&fromLevel=&ease=&pictures=&avatar=` with a WAV as body ->
 *   `{ ok }`; 409 when the face is not ready. `job` numbers the sentence. It is
 *   spoken in `mood`, and its first pictures lead over from the mood `from`, which is
 *   the one the page shows. Each is one of the face's `moods`; anything else, or
 *   nothing, is the neutral one. `fromLevel` and `ease` are for moods that come and go, see
 *   above, `pictures` is for a PC that does not keep up, and `avatar` is for two or three faces, see below.
 * - `POST /voice-face/heard` `{ stream, job, at }` -> `{ ok }`: `at` seconds of that sentence have been heard, below 0 just before it
 *   begins. With `null` it is over, or never will be heard. See above.
 * - `POST /voice-face/cancel` `{ stream }` -> `{ ok }`: drops every sentence.
 * - `POST /voice-face/hd` `{ stream, hd }` -> `{ ok }`: asks for large pictures or for small
 *   ones, see above.
 * - `POST /voice-face/wake` `{ stream }` -> `{ ok }`: loads it again after it was
 *   put away for being idle. With `got` in it, it says how far the light pictures have come, see above.
 * - `POST /voice-face/faces?generated=yes` with a picture or clip as body -> 202
 *   and the status: prepares a new face and uses it. `generated` is the user's
 *   word that it is drawn or computer-generated; without it the answer is 400. 409 while `setup` says something.
 * - `POST /voice-face/select` `{ id }`, `POST /voice-face/delete` `{ id }` -> the status.
 * - `POST /voice-face/select` `{ avatars }`, `{ double }`, `{ id, place }` or `{ random: true }` -> the status; see Two or three avatars below.
 * - `POST /voice-face/look` `{ id, voice?, effect?, name?, persona? }` -> the status: how the user wants a face, which
 *   is kept with it. `voice` is the name of a local voice, which the page speaks with in the live voice;
 *   `effect` is one of `FACE_EFFECTS`, which the page draws over the face. Only what is given
 *   changes, and `''` is the default voice, or no effect. Every face in the status and on the
 *   stream carries both. Nothing is loaded or made for it. 400 for an effect there is not, and for
 *   what cannot be the name of a voice; whether the voice exists is for the page to see. `persona`
 *   is who the face is in the voice chat, in at most `PERSONA_CAP` characters, and 400 over that;
 *   `''` is nobody in particular. `name` is what it is called, in at most `NAME_CAP` characters:
 *   letters, digits, spaces and `. ' -`, and 400 for any other; `''` is the name it was given. Every
 *   face carries `name`, which is never empty, and `colour`, as `#rrggbb`.
 * - `POST /voice-face/look` `{ id, story | diary, version }` or `{ user, version }` -> the status, once the text is saved. It is
 *   of the same route, because it is how the user wants a face too, and changes nothing else. `version` is what came with the
 *   text it was made from. Lines that were added to the end of the file since stay; when it was changed
 *   otherwise the answer is 409. 413 for more characters than `MEMORY_CAPS` has. With `clear`, which is `story`,
 *   `diary` or `user`, in place of a text, that one is emptied, the diary with its older lines.
 * - `GET /voice-face/file?id=&name=` with `story`, `diary` or `user` as name -> `{ text, version }`; `user` needs no `id`.
 *   The status has `remembers: true` where these are known, and never a word of them.
 * - `GET /voice-face/file?id=&name=` with a recording as name, as `chuckle-1.wav` -> the WAV; 404 for one that the face
 *   does not have, and for every name that no recording can have.
 * - `GET /voice-face/file?id=&name=` with `life` or `depth` -> what the page moves a face by, as JSON and as PNG; 404 for a
 *   face without `life`.
 * - `GET /voice-face/file?id=&name=&mood=&hd=` -> one of the files in `FACE_FILES`;
 *   `name=idle` with one of the face's `moods` is the clip of that mood. With `hd=1` it is the
 *   large one, and 404 unless the face has `hd`.
 * - `POST /voice-face/moods/delete` `{ id, mood }` -> the status: deletes a mood the face has.
 * - `POST /voice-face/sharp` `{ id }` -> 202 and the status: makes the sharp version of a face, or goes on with it. 409 for one that has it, while
 *   something else is prepared, and without the room for it. `{ stop: true }` -> the status, once it has ended; what is finished stays.
 *   For an avatar whose HD comes ready-made it has the setup unpack that once more, after it had failed.
 * - `POST /voice-face/sharp/delete` `{ id }` -> the status: deletes it. The face stays as it is otherwise. 409 for one that came ready-made.
 *
 * ## Two or three avatars
 *
 * On "Double" two avatars talk with the user, and on "Triple" three. The first is the face in use, `selected`; what is chosen for the second and
 * the third is kept beside it, and stays while there are fewer. How they talk is the business of `voice-agent.ts`, and which of them are drawn
 * depends on the page, see Two or three faces.
 *
 * Every route that answers with the status takes the query `?double=1`, for a page that knows of two, or `?triple=1`, for one that knows of three as
 * well. Then the status has one field more:
 * `double: { on, second, voice, possible }`. `on` is Double or Triple; `second` the id of the second avatar, also of one that is only remembered, or
 * `''`; `voice` what the second speaks with in this talk, which is not its own when the first has the same one, and `''` the default
 * voice; `possible` whether there are two avatars to choose from. With `?triple=1` there is `triple: { on, third, voice, possible }` too, which says
 * the same of Triple, the third avatar, and whether there are three. A page that asks an older server finds no such field, and does not offer
 * what is not there. Without the query it has neither.
 *
 * - `{ avatars: 1 | 2 | 3 }` with `?triple=1` says how many talk. Places that are empty then are filled by chance. 409 when there are not that many
 *   avatars. `{ double: true | false }` is the same for a page that knows only two: `true` leaves Triple as it is.
 * - `{ id }` and `{ id, place: 1 }` put an avatar in the first place, `{ id, place: 2 }` in the second, and with `?triple=1` `{ id, place: 3 }` in the
 *   third, also while fewer talk. One that has another place already changes with whoever is there, so that the same avatar is never in two.
 *   There is no empty place before one that is taken: whoever is put behind an empty one comes into that.
 * - `{ random: true }` picks others by chance for all places in use (`pair.ts`). 409 when there are not two avatars.
 * - When one is deleted, those behind it move up; on Single the first place stays empty. With one place empty the talk goes on with those there are.
 *
 * Avatars that talk together never have the same voice: a later place gets another one of the same kind for the talk.
 *
 * ## Two or three faces
 *
 * A page that can draw two says so with its stream, `GET /voice-face/stream?double=1`, and one that can draw three with `?triple=1`; with `light=1` as
 * well or without. `hello` says `double: true` then, and `triple: true`; an older server does not. A page that knows only two shows the first
 * two of three. Without the query, and on Single, there is one, only the first is loaded, and everything is as described above.
 *
 * All are in one process, which draws their sentences in the order they come: only one of them ever speaks. The first is loaded
 * as always, and the others beside it, one after the other, once that is `ready`. Changing one of them leaves the others as they are, also in the
 * middle of a sentence, and changing places loads nothing.
 *
 * 1. Every `state` on such a stream has `second`: null while there is no second face to draw, and otherwise `{ face, state, message }`.
 *    `face` is as that of the first, with the voice it has in this talk (`double.voice` above). `state` and `message` are its own; it can be
 *    `failed` while the first is `ready`, for want of memory or because of its files, and the first the same. `off` it is only together
 *    with the first. The `state` and `message` beside `second` are those of the first, as ever. One comes after every change of any of them.
 *    For a page that can draw three there is `third` as well, which is the same for the third: with no room for it the other two go on.
 * 2. `POST /voice-face/speak` with `&avatar=<id>` is for the face of that avatar, whose `base`, `mood` and `from` are meant. Without it,
 *    it is for the first. 409 when that face is not ready, and 400 for an avatar that is in no place, or not drawn for this page. The
 *    numbers of the sentences go on over all of them, so `frame`, `done`, `error` and the light feed say nothing more.
 * 3. `cancel` drops the sentences of all, `wake` wakes all, and Hide, falling asleep and giving the card back are for all. Show
 *    tries again what `failed`, also if that is only one. When the process dies it comes back with all, once, as described in `service.ts`.
 * 4. There are no large pictures: `{ type: 'hd', state: 'off', why: 'double', message }`.
 * 5. In Light mode the small files of all are made at once, in the order of the places.
 *
 * A face that leaves its place takes its unfinished sentences with it; no `done` comes for them, as when another face is chosen on Single.
 *
 * What the service says of a picture or of a face beyond what is written here goes to the page as it is: a field of `frame` that is not
 * known here stays in it, and one of `ready` is in every `state`, in `second` if it is of the second.
 *
 * An uploaded picture stays on this computer and is named in no log. It is deleted once the
 * face is ready; what was cut out of a large one stays with the face, for its sharp version.
 *
 * @module avatar/voice-face
 */
import { createReadStream, createWriteStream, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { freemem, homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { isLocalRequest } from '../host/local-request.ts'
import { AVATARS_DIR, ENGINE_DIR, isOwnLinux } from '../host/places.ts'
import type { Context, WebRoute } from '../host/platform.ts'
import z from '../host/schema.ts'
import { avatarsChanged, isTalking, provideAvatars, soundKindOf } from './voice-avatar.ts'
import type { Pair, Speaker } from './voice-avatar.ts'
import { ChangedMeanwhile, FaceMemory, MEMORY_CAPS } from './memory.ts'
import type { MemoryText } from './memory.ts'
import type { EngineGate } from './engine-gate.ts'
import { characterOf, clipOf, effectOf, FACE_FILES, FaceStore, HD_SIDE, levelOf, moodOf, PERSONA_CAP, personaOf, voiceOf } from './faces.ts'
import type { Face, FaceCount, SharpCost } from './faces.ts'
import { NAME_CAP, nameOf } from './names.ts'
import { LargePictures } from './large.ts'
import type { NotLarge } from './large.ts'
import { FaceLives, isLife } from './life.ts'
import { LightFeed, receiptOf } from './light-feed.ts'
import { isLight, LightFiles } from './light-files.ts'
import { MakeError, runMaker } from './maker.ts'
import { FaceProcess, faceTarget, installHint, linuxPath } from './process.ts'
import { drawBeside, drawOthers, voicesFor } from './pair.ts'
import { sharpenIn, takeIn } from './samples.ts'
import type { AvatarHd, SampleBringer, SampleHome } from './samples.ts'
import { FaceService } from './service.ts'
import type { ServiceState, Standing } from './service.ts'
import { soundFile } from './sounds.ts'
import { encodeRecord } from './wire.ts'
import type { Header } from './wire.ts'
import { expandWav } from '../voice/adpcm.ts'
import { freeBytes, sizeText } from '../voice/model-fetch.ts'

export const name = 'voice-face'

/** Required services: the HTTP carrier, and what every child process belongs to. */
export const inject = ['webServer', 'subprocess']

/** The settings: where the service and the faces are, and when it ends. */
export interface Config {
  /** `wsl.exe` to spawn. */
  wslExe: string
  /** The Linux of WSL that has the engine, when the user has installed it by hand in one of theirs; empty for the app's own. */
  distro: string
  /** Linux path that it is installed in; one that starts with `~/` is in the home folder of the Linux user. */
  root: string
  /** Folder of the prepared faces. */
  facesDir: string
  /** Whether every start of the app shows the face, also after it was hidden, and loads it before a page asks. */
  loadAtStart: boolean
  /** Memory this computer may have in use with the face loaded (GB); above it the face is not loaded. 0 is all but {@link SPARE_GB}. */
  maxMemoryGb: number
  /** How long without a sentence before the service gives the graphics card back. */
  idleMs: number
  /** How long the faces stay loaded when their page has gone or they were hidden, so that coming back does not cost a load. */
  leaveGraceMs: number
  /** How long the service may take to obey a closed stdin before it is killed. */
  stopGraceMs: number
  /** How long the preparation of a face may take. */
  prepareMs: number
  /** How often the memory of this computer is looked at while large pictures are drawn. */
  memoryWatchMs: number
  /** How long nothing else has to go on before a face is looked at, so that the page can move it live, or its small files are made. */
  lifeAfterMs: number
  /** The ffmpeg that makes the small files of a face for Light mode; empty means that there is no face in Light mode. */
  ffmpeg: string
  /** Largest picture accepted (bytes). */
  maxImageBytes: number
  /** Largest clip accepted (bytes). */
  maxClipBytes: number
}

/** What is left free of this computer's memory when the settings name no limit (GB): below that, Windows begins to move programs to the disk. */
const SPARE_GB = 5

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  wslExe: z.string().min(1).default('wsl.exe')
    .description('wsl.exe to spawn.'),
  distro: z.string().default('')
    .description('Linux of WSL that has the avatar engine, for whoever has installed it by hand; empty for the one of the app.'),
  root: z.string().min(1).default(ENGINE_DIR)
    .description('Linux path that the avatar engine is installed in; it may start with ~/.'),
  facesDir: z.string().min(1).default(AVATARS_DIR)
    .description('Folder of the prepared faces.'),
  loadAtStart: z.boolean().default(false)
    .description('Whether every start of the app shows the face and loads it before voice begins.'),
  maxMemoryGb: z.number().min(0).default(0)
    .description(`Memory this computer may have in use with the face loaded, in GB; above it the face is not loaded. 0 is all but ${SPARE_GB} GB.`),
  idleMs: z.natural().min(1).default(600_000)
    .description('How long without a sentence before the service gives the graphics card back.'),
  leaveGraceMs: z.natural().default(60_000)
    .description('How long the faces stay loaded when their page has gone or they were hidden; whatever needs their place has it at once.'),
  stopGraceMs: z.natural().min(1).default(2000)
    .description('How long the service may take to end by itself before it is killed.'),
  prepareMs: z.natural().min(1).default(600_000)
    .description('How long the preparation of a face may take.'),
  memoryWatchMs: z.natural().min(1).default(10_000)
    .description('How often the memory of this computer is looked at while large pictures are drawn.'),
  lifeAfterMs: z.natural().min(1).default(120_000)
    .description('How long to wait before a face is looked at in the background, so that the page can move it live, or its small files are made.'),
  ffmpeg: z.string().default('')
    .description('ffmpeg executable that makes the small files of a face for Light mode; empty means that there is no face in Light mode.'),
  maxImageBytes: z.natural().min(1).default(25_000_000)
    .description('Largest picture accepted, in bytes.'),
  maxClipBytes: z.natural().min(1).default(300_000_000)
    .description('Largest clip accepted, in bytes.'),
})

/** Largest JSON body accepted (bytes). */
const BODY_CAP = 65_536
/** The same for a text of the user's: in JSON a character can take six bytes, but the text is mostly letters. */
const TEXT_BODY_CAP = 4 * MEMORY_CAPS.diary
/** Largest sentence accepted (bytes): more than two minutes of the local voice. */
const WAV_CAP = 16 * 1024 * 1024
/** The most pieces that one is taken in, which is two and a half minutes as the page cuts them. */
const MOST_PIECES = 200
/** Bytes waiting for a page over which it is sent no more pictures; it draws the next that comes. */
const BACKLOG_CAP = 8 * 1024 * 1024
/** The same in large pictures: as many of them. */
const HD_BACKLOG_CAP = 48 * 1024 * 1024
/** How long a stream that only dropped may take to come back, when nothing is loaded that is worth more. */
const DROP_MS = 3_000
/** Interval of the records that find out whether a silent page is still there. */
const PING_MS = 15_000
/**
 * Normal memory the service takes, and what each picture of a clip adds to it (GB), as measured:
 * without moods, and in every mood of a face that has some. The service keeps less of each then.
 */
const SERVICE_GB = 3
const PICTURE_GB = 0.0055
const MOOD_PICTURE_GB = 0.0014
/** What drawing in large pictures adds to that, and what each picture of each mood does (GB), as measured. */
const HD_GB = 0.5
const HD_PICTURE_GB = 0.00045
/** Normal memory the preparation of a face takes (GB), as measured; that of its sharp version, and the unpacking of a sample. */
const [PREPARE_GB, SHARP_GB, UNPACK_GB, UNPACK_HD_GB] = [4, 3, 1, 1.5]
/** What is left free on the drive when a sharp version is made (bytes). It can also be larger than it was reckoned. */
const SPARE_BYTES = 1_000_000_000
/** How often it is looked whether a face is still being prepared, and whether the PC has room for unpacking HD by now. */
const [WAIT_MS, ROOM_WAIT_MS] = [250, 5_000]
/** Unpacking HD begins only when no avatar has said anything for so long: it needs the processor, and on a laptop the voice and the lips do as well. */
const QUIET_MS = 20_000
/** How a hidden face stands, whether or not it is still loaded. */
const HIDDEN: Standing = { state: 'off', message: '', more: {} }
/** The same for looking at a face, as measured. */
const LIFE_GB = 2
/** Bytes that tell what an upload is. */
const SNIFF_BYTES = 12

/** The page the face is drawn for. */
interface Viewer {
  readonly id: string
  readonly res: ServerResponse
  /** How many faces it can draw. */
  readonly faces: FaceCount
  /** What its pictures go through when it asked for the light feed. */
  readonly light: LightFeed | undefined
  /** The pieces of a sentence that has not arrived whole, each in its place. */
  pieces: { readonly job: number; readonly bodies: (Buffer | undefined)[] } | undefined
}

/** What is said where a face would be drawn while a sharp version is made. */
const SHARPENING = 'An avatar is being made HD. None is drawn until that is done, and the talk goes on.'

/** A face being prepared, or its sharp version. */
interface Preparation {
  readonly id: string
  readonly what: 'face' | 'sharp'
  percent: number
  /** Ends it, with a {@link MakeError} that says why to the user; its text is '' when nobody has to know. */
  readonly end: AbortController
}

/** The last sharp version that was asked for, unless it is finished. */
export interface SharpState {
  readonly id: string
  /** How far it is; null when it has failed. */
  readonly percent: number | null
  /** Why it has. */
  readonly problem: string
}

/** A face as the pages are told of it. */
export interface LiveFace extends Face {
  /** Whether there is what the page needs to move it live; left out when there is not. */
  readonly life?: true
  /** What names its small files for Light mode; left out when there are none. */
  readonly light?: string
  /** What its sharp version would take, in the status alone; left out when it has one, or cannot have one that way. */
  readonly sharpen?: SharpCost
  /** How its HD stands, in the status alone, when that comes ready-made with the app. */
  readonly ready?: AvatarHd
}

/** What `/voice-face/status` answers. */
export interface FaceStatus {
  /** The switch. */
  readonly shown: boolean
  /** That a face can have a story and a diary; an older server does not say it. */
  readonly remembers: true
  readonly state: ServiceState
  readonly message: string
  readonly selected: string
  readonly faces: readonly LiveFace[]
  readonly preparing: number | null
  readonly problem: string
  readonly sharp: SharpState | null
  /** What is missing that the setup can bring, as a sentence; '' when nothing is. */
  readonly setup: string
  /** That only every so-manyth picture of the lips is drawn, because this PC manages no more than about `perSecond`; not there otherwise. */
  readonly every?: number
  readonly perSecond?: number
  /** The second avatar of a talk, for a page that asks for it. */
  readonly double?: DoubleStatus
  /** The third, likewise. */
  readonly triple?: TripleStatus
}

/** The choice between one avatar and two. */
export interface DoubleStatus {
  readonly on: boolean
  /** The second avatar, also while it is only remembered; '' for none. */
  readonly second: string
  /** What the second speaks with beside the first; '' for the default voice. */
  readonly voice: string
  /** Whether there are two to choose from. */
  readonly possible: boolean
}

/** The choice of three. */
export interface TripleStatus {
  readonly on: boolean
  /** The third avatar, also while it is only remembered; '' for none. */
  readonly third: string
  /** What the third speaks with beside the others; '' for the default voice. */
  readonly voice: string
  /** Whether there are three to choose from. */
  readonly possible: boolean
}

/** The time and the chance, which the checks set themselves. */
export interface FaceClock {
  /** Epoch ms. */
  now(): number
  /** From 0 up to, but not including, 1. */
  random(): number
}

/** A number of avatars, or a place; undefined for anything else. */
function countIn(value: unknown): FaceCount | undefined {
  return value === 1 || value === 2 || value === 3 ? value : undefined
}

/** Write a JSON response body and end the request. */
function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** Read a request body, or undefined when it is over the cap; the rest is drained so the refusal arrives. */
function readBody(req: IncomingMessage, cap: number): Promise<Buffer | undefined> {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > cap) chunks.length = 0
      else chunks.push(chunk)
    })
    req.on('end', () => { resolvePromise(size > cap ? undefined : Buffer.concat(chunks)) })
    req.on('error', reject)
    req.on('close', () => { reject(new Error('the request was given up')) })
  })
}

/** Parse a JSON object body; anything else is undefined. */
function jsonObject(raw: Buffer): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw.toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/**
 * What an upload is, by its own first bytes; its name and declared type say nothing.
 * @param start - the first bytes.
 * @returns the kind, or undefined for anything that cannot be a face.
 */
export function sniffUpload(start: Buffer): 'image' | 'video' | undefined {
  const text = start.toString('latin1')
  if (text.startsWith('\u0089PNG\r\n\u001A\n') || text.startsWith('\u00FF\u00D8\u00FF')) return 'image'
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image'
  if (text.slice(4, 8) === 'ftyp' || text.startsWith('\u001A\u0045\u00DF\u00A3')) return 'video'
  return undefined
}

/**
 * Install the talking face routes.
 * @param ctx - context carrying the web server and subprocess services.
 * @param config - the validated paths, limits and timings.
 * @param clock - the time, and the chance that picks a face; the checks have their own.
 * @param gate - whether anything may be started in the app's own Linux; without one it may at any time.
 * @param samples - whoever brings the avatars that come with the app.
 */
export function apply(
  ctx: Context, config: Config, clock: FaceClock = { now: Date.now, random: Math.random }, gate?: EngineGate, samples?: SampleBringer,
): void {
  const log = (message: string): void => { ctx.logger.info(`voice-face: ${message}`) }
  const warn = (message: string): void => { ctx.logger.warn(`voice-face: ${message}`) }
  const { facesDir } = config
  const store = new FaceStore(facesDir, warn)
  const memory = new FaceMemory({ folder: id => store.path(id), shared: facesDir, renamed: () => store.renamed(), now: () => clock.now(), log: warn })
  const target = faceTarget(config)
  const isOwn = isOwnLinux(target.distro)
  /** What the setup has to do before anything can be started in there, as sentences; '' when it can. */
  const lacking = (): string => isOwn && gate !== undefined ? gate.why() : ''
  const common = { subprocess: ctx.subprocess, target, hostCwd: homedir(), graceMs: config.stopGraceMs }
  const maker = { ...common, longestMs: config.prepareMs }

  /** Whether the service is up ahead of the first page of this start. */
  let early = config.loadAtStart
  let viewer: Viewer | undefined
  /**
   * For whom the faces are kept: a page that has gone and may come back, or one that has hidden them and may show them again.
   * Not there while somebody sees them. `faces` is how many that page draws.
   */
  let leaving: { readonly faces: FaceCount; readonly timer: ReturnType<typeof setTimeout> } | undefined
  let preparation: Preparation | undefined
  /** Settles when the preparation under way, if any, is over. */
  let prepared: Promise<void> = Promise.resolve()
  /** Whether that has got as far as running a program. */
  let isMaking = false
  let problem = ''
  /** The sharp version that failed last, and why. */
  let blurred: SharpState | null = null
  /** An avatar that is being made of a sample or gets its HD from that, or waits for it, and how to end it. `sharp` is the one that gets HD. */
  let taking: { readonly done: Promise<void>; readonly end: AbortController; readonly sharp?: string | undefined } | undefined
  /** When an avatar was last given something to say. */
  let spokenAt = -Infinity
  /** Settles when what an earlier run left is gone. */
  let swept: Promise<void> = Promise.resolve()
  /** Set on disposal, so a request already being read starts nothing after it. */
  let disposed = false

  const push = (header: Header, body?: Buffer): void => {
    // A write after the end is an error event nobody hears, which would take the app down.
    if (viewer !== undefined && !viewer.res.destroyed && !viewer.res.writableEnded) viewer.res.write(encodeRecord(header, body))
  }
  /** The faces that are drawn, by place: as many as there are to be, and as the page can draw. */
  const shownFaces = (): Face[] => {
    const { selected, second, third } = store
    const count = Math.min(store.count, (viewer ?? leaving)?.faces ?? 1)
    return selected === undefined ? [] : [selected, second, third].slice(0, count).filter(face => face !== undefined)
  }
  /** Their ids. */
  const drawn = (): string[] => shownFaces().map(({ id }) => id)
  /** What an avatar speaks with in a talk, also one that is only remembered. */
  const voiceAt = (place: 2 | 3): string => {
    const { selected, second, third } = store
    // Those that talk together are looked at together, so that every page and the talk hear of the same voice.
    const together = [selected, second, ...third !== undefined && (store.count > 2 || place > 2) ? [third] : []]
    return voicesFor(together.map(face => face?.voice ?? ''))[place - 1] ?? ''
  }
  /**
   * How a face stands, as the pages are told.
   * @param id - which one; the first when it is left out.
   */
  const standing = (id = store.selected?.id): Standing => {
    if (!store.shown) return HIDDEN
    const setup = lacking()
    if (setup !== '') return { state: 'failed', message: setup, more: {} }
    const one = service.of(id)
    if (one.state === 'off' && preparation?.what === 'sharp') return { ...one, message: SHARPENING }
    return service.coming && one.state !== 'failed' ? { ...one, state: 'loading' } : one
  }
  /** The face in a later place and how it stands, for a page that can draw it. */
  const besideNow = (place: 2 | 3): Record<string, unknown> | null => {
    const face = shownFaces()[place - 1]
    if (face === undefined) return null
    const { state, message, more } = standing(face.id)
    return { ...more, face: { ...lively(face), voice: voiceAt(place) }, state, message }
  }
  /** What the page was told last. */
  let told: ServiceState | undefined
  /** Of how many pictures the service draws one, and how many a second it manages; undefined while it draws all. */
  let pace: { readonly every: number; readonly perSecond: number } | undefined
  /** What was said last of the first face as it was loaded, so that it is taken once. */
  let taken: unknown
  /** Take what the service says of its pace, and note each change of it. */
  const hearPace = ({ every, perSecond }: Record<string, unknown>): boolean => {
    if (typeof every !== 'number' || typeof perSecond !== 'number' || every === (pace?.every ?? 1)) return false
    const which = every === 1 ? 'every picture' : every === 2 ? 'every 2nd picture' : every === 3 ? 'every 3rd picture' : `every ${every}th picture`
    log(`this PC manages about ${perSecond} pictures of a face a second, so ${which} of the lips is drawn from here on`)
    pace = every === 1 ? undefined : { every, perSecond }
    return true
  }
  const pushState = (): void => {
    const { state, message, more } = standing()
    told = state
    push({
      ...more, every: pace?.every, perSecond: pace?.perSecond, type: 'state', shown: store.shown, state, message, setup: lacking(), face: store.selected === undefined ? null : lively(store.selected),
      ...(viewer?.faces ?? 1) > 1 ? { second: besideNow(2) } : {}, ...viewer?.faces === 3 ? { third: besideNow(3) } : {},
    })
    large.look()
    lights.want(viewer?.light === undefined ? [] : drawn())
    avatarsChanged()
  }

  /** Why there is no room for so much more in memory; '' when there is. */
  const crowded = (need: number, what = 'the face'): string => {
    const [total, used] = [totalmem() / 2 ** 30, (totalmem() - freemem()) / 2 ** 30]
    if (used + need <= (config.maxMemoryGb || total - SPARE_GB)) return ''
    return `There is not enough free memory for ${what}: ${used.toFixed(0)} of ${total.toFixed(0)} GB are in use and it needs ${need.toFixed(0)}. Close something and try again.`
  }

  /** What the pictures of these faces take in memory. */
  const picturesOf = (ids: readonly string[]): number => ids.reduce((sum, id) => {
    const { frames, moods } = store.find(id) ?? { frames: 1, moods: [] }
    return sum + frames * (moods.length === 0 ? PICTURE_GB : MOOD_PICTURE_GB * (1 + moods.length))
  }, 0)
  const baked = (id: string): string => linuxPath(join(store.home(id), 'baked'))

  const service: FaceService = new FaceService({
    refusal: (ids, instead) => {
      if (instead === undefined) return crowded(SERVICE_GB + picturesOf(ids))
      const need = picturesOf(ids) - picturesOf(instead)
      return need <= 0 ? '' : crowded(need, 'another face')
    },
    folder: baked,
    installHint: installHint(target.distro),
    start: (face, onData, onExit) => {
      pace = undefined
      return new FaceProcess({ ...common, script: 'serve.py', args: ['--face', baked(face)], onData, onExit })
    },
    idleMs: config.idleMs,
    onState: () => {
      // Failed, asleep, or let go of for another choice: nothing is left to keep.
      if (leaving !== undefined && !isLoaded()) giveBack()
      const { more } = service.of(store.selected?.id)
      if (more !== taken) {
        taken = more
        hearPace(more)
      }
      pushState()
    },
    onJob: (header, body) => {
      if (header['type'] === 'done' && hearPace(header)) pushState()
      if (header['type'] === 'frame' && viewer?.light !== undefined) {
        viewer.light.take(header, body)
        return
      }
      const cap = header['side'] === HD_SIDE ? HD_BACKLOG_CAP : BACKLOG_CAP
      if (header['type'] === 'frame' && (viewer?.res.writableLength ?? 0) > cap) return
      push(header, body)
    },
    onLarge: (header) => {
      if (header['state'] === 'off' && header['why'] !== '') log(`no large pictures: ${String(header['why'])}`)
      large.heard(header)
    },
    log,
  })

  /** Why the face cannot be drawn in large pictures now. */
  const notLarge = (loaded: boolean): NotLarge | undefined => {
    const face = store.selected
    const count = drawn().length
    if (count > 1) return { why: 'double', message: `There is no sharp picture while ${count > 2 ? 'three' : 'two'} avatars are shown.` }
    if (standing().state !== 'ready' || face === undefined) return { why: '', message: '' }
    if (!face.hd) return { why: 'none', message: 'This face has no sharp version yet.' }
    const full = crowded(loaded ? 0 : HD_GB + HD_PICTURE_GB * face.frames * (1 + face.moods.length), 'the sharp picture')
    return full === '' ? undefined : { why: 'memory', message: full }
  }
  const large: LargePictures = new LargePictures({
    obstacle: notLarge, ask: on => service.large(on), tell: push, watchMs: config.memoryWatchMs,
  })

  const lives = new FaceLives({
    subprocess: ctx.subprocess,
    target,
    code: join(target.code, 'life'),
    hostCwd: homedir(),
    faces: () => store.list(),
    home: id => store.home(id),
    busy: making => lacking() !== '' || viewer !== undefined || leaving !== undefined || isTalking() || service.coming || preparation !== undefined || taking !== undefined
      || crowded(making ? 0 : LIFE_GB) !== '',
    waitMs: config.lifeAfterMs,
    onMade: () => { pushState() },
    log,
  })
  const lights: LightFiles = new LightFiles({
    subprocess: ctx.subprocess,
    ffmpeg: config.ffmpeg,
    hostCwd: homedir(),
    faces: () => store.list(),
    home: id => store.home(id),
    busy: () => viewer !== undefined || leaving !== undefined || isTalking() || service.coming || preparation !== undefined || taking !== undefined,
    waitMs: config.lifeAfterMs,
    onMade: () => { pushState() },
    log,
  })
  /** Change the files of a face while nothing in the background reads them. */
  const withoutReaders = (work: () => Promise<void>): Promise<void> => lives.without(() => lights.without(work))
  /** A face with whether the page can move it live, and what its small files are called. */
  const lively = (face: Face): LiveFace => {
    const light = lights.name(face.id)
    return { ...face, ...lives.has(face.id) ? { life: true } : {}, ...light === undefined ? {} : { light } }
  }

  /**
   * Bring the service in line with the switch, the choice, the page and what else needs its place.
   */
  const follow = (): void => {
    const isAwaited = store.shown && (early || viewer !== undefined)
    if (isAwaited) unhold()
    const drawing = (isAwaited || leaving !== undefined) && !disposed && preparation === undefined && lacking() === ''
    const faces = drawn()
    // The large pictures go first, for another face is loaded in their place.
    if (faces.length > 1) large.look()
    const wanted = drawing ? faces : []
    if (isAwaited) service.want(wanted)
    else service.keep(wanted)
    // The service itself does not change when it is wanted, or no more, while its last process is still on its way out.
    if (viewer !== undefined && told !== standing().state) pushState()
    lives.look()
    lights.look()
  }

  /** Whether the service has faces, or is on its way to them. */
  const isLoaded = (): boolean => service.up || service.coming
  /** Keep the faces for nobody any more; what becomes of them is for {@link follow}. */
  const unhold = (): void => {
    clearTimeout(leaving?.timer)
    leaving = undefined
  }
  /** Nobody has come back in time, or something needs the graphics card or the memory: let go of what is only kept. */
  const giveBack = (): void => {
    if (leaving === undefined) return
    unhold()
    follow()
  }
  /**
   * Keep the faces from now on for somebody who may come back.
   * @param faces - how many that page draws.
   */
  const hold = (faces: FaceCount): void => {
    unhold()
    if (disposed) return
    const timer = setTimeout(giveBack, isLoaded() ? config.leaveGraceMs : Math.min(DROP_MS, config.leaveGraceMs))
    timer.unref()
    leaving = { faces, timer }
  }

  /** The faces that are being deleted. */
  const going = new Set<string>()
  const random = (): number => clock.random()
  /** Those that chance may pick from. */
  const candidates = (): Face[] => store.list().filter(({ id }) => !going.has(id))

  /** How the HD stands of the avatars that it comes ready-made with, by their ids. */
  const readyMade = (): ReadonlyMap<string, AvatarHd> => new Map(samples === undefined ? [] : [...store.samples()].flatMap(([sample, face]): [string, AvatarHd][] => {
    const hd = samples.hdOf(sample, face)
    return hd === undefined ? [] : [[face.id, hd]]
  }))

  const status = (): FaceStatus => {
    const { state, message } = standing()
    const hds = readyMade()
    return {
      shown: store.shown,
      remembers: true,
      state,
      message,
      selected: store.selected?.id ?? '',
      faces: store.list().map((face) => {
        const ready = hds.get(face.id)
        const sharpen = ready === undefined ? store.sharpCost(face) : undefined
        return { ...lively(face), ...ready === undefined ? {} : { ready }, ...sharpen === undefined ? {} : { sharpen } }
      }),
      preparing: preparation?.what === 'face' ? preparation.percent : null,
      problem,
      sharp: preparation?.what === 'sharp' ? { id: preparation.id, percent: preparation.percent, problem: '' } : blurred,
      setup: lacking(),
      ...pace,
    }
  }

  const doubleStatus = (): DoubleStatus => {
    const { second } = store
    return { on: store.count > 1, second: second?.id ?? '', voice: second === undefined ? '' : voiceAt(2), possible: store.list().length > 1 }
  }
  const tripleStatus = (): TripleStatus => {
    const { third } = store
    return { on: store.count > 2, third: third?.id ?? '', voice: third === undefined ? '' : voiceAt(3), possible: store.list().length > 2 }
  }
  /** How many avatars the page knows of that an answer goes to. */
  const known = new WeakMap<ServerResponse, FaceCount>()
  /** Answer with the status, as the page that asks understands it. */
  const sendStatus = (res: ServerResponse, statusCode: number): void => {
    const count = known.get(res) ?? 1
    sendJson(res, statusCode, { ...status(), ...count > 1 ? { double: doubleStatus() } : {}, ...count > 2 ? { triple: tripleStatus() } : {} })
  }

  /** The page is gone, or no longer wants the face. */
  const leave = (gone: Viewer): void => {
    if (viewer !== gone) return
    viewer = undefined
    large.leave()
    service.cancel()
    // Hidden before, they are kept already, and no longer for this.
    if (store.shown) hold(gone.faces)
  }

  const openStream = (res: ServerResponse, light: boolean, faces: FaceCount): void => {
    if (viewer !== undefined) {
      push({ type: 'taken' })
      viewer.res.end()
      large.leave()
      service.cancel()
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
    const mine: Viewer = { id: randomUUID(), res, faces, light: light ? new LightFeed({ send: push, now: () => performance.now() }) : undefined, pieces: undefined }
    viewer = mine
    push({ type: 'hello', stream: mine.id, ...light ? { light: true } : {}, ...faces > 1 ? { double: true } : {}, ...faces > 2 ? { triple: true } : {} })
    const ping = setInterval(() => { if (viewer === mine) push({ type: 'ping' }) }, PING_MS)
    ping.unref()
    res.on('close', () => {
      clearInterval(ping)
      leave(mine)
    })
    const first = early
    early = false
    follow()
    // It may have fallen asleep or failed before anybody was there to see it.
    if (first) service.wake()
    pushState()
  }

  /**
   * Make files of a face on the graphics card, while that has nothing else to do.
   * @param mine - what is being prepared.
   * @param need - how much normal memory that takes (GB).
   * @param work - what makes them.
   * @returns why they were not made; '' when they were, or when nobody has to know.
   */
  const making = async (mine: Preparation, need: number, work: () => Promise<void>): Promise<string> => {
    const obstacle = lacking() || crowded(need)
    if (obstacle !== '') return obstacle
    isMaking = true
    try {
      mine.end.signal.throwIfAborted()
      await work()
      return ''
    } catch (error) {
      if (!(error instanceof MakeError)) throw error
      if (error.message !== '') log(`${mine.what === 'face' ? 'a face' : 'a sharp version'} was not made: ${error.message}${error.cause === undefined ? '' : ` | ${String(error.cause)}`}`)
      return error.message
    } finally {
      isMaking = false
    }
  }

  /** Prepare an upload that is already on disk, and use the face it makes. */
  const prepare = async (mine: Preparation, kind: 'image' | 'video', upload: string): Promise<void> => {
    problem = await making(mine, PREPARE_GB, async () => {
      await runMaker({
        ...maker, script: 'prepare.py', args: ['--source', linuxPath(upload), '--kind', kind, '--out', linuxPath(store.path(mine.id))],
        signal: mine.end.signal, onPercent: (percent) => { mine.percent = percent }, what: 'Preparing the face',
      })
      if (store.find(mine.id) === undefined) throw new MakeError('The face could not be prepared.')
      const isFirst = store.selected === undefined
      store.select(mine.id)
      if (isFirst) store.show(true)
      log('a new face is ready')
    })
  }

  /** Make the sharp version of all clips of a face that have none, one after the other. */
  const sharpen = async (mine: Preparation): Promise<void> => {
    const why = await making(mine, SHARP_GB, async () => {
      const clips = store.unsharp(mine.id)
      for (const [at, clip] of clips.entries()) {
        await runMaker({
          ...maker, script: 'prepare.py', args: ['--hd', linuxPath(clip)],
          signal: mine.end.signal, onPercent: (percent) => { mine.percent = Math.floor((100 * at + percent) / clips.length) }, what: 'Making this avatar HD',
        })
      }
      if (store.unsharp(mine.id).length > 0) throw new MakeError('Not all of the HD version is there. Try it again.')
      log('a sharp version is ready')
    })
    blurred = why === '' ? null : { id: mine.id, percent: null, problem: why }
  }

  /**
   * Unpack something of a sample, once nothing else is being prepared. A talk goes on meanwhile, with its face.
   * @param signal - ends it.
   * @param work - what does it.
   * @param sharp - the avatar that gets its HD that way; none when an avatar is made.
   * @returns when it is done.
   */
  const unpacking = async (signal: AbortSignal, work: (signal: AbortSignal) => Promise<void>, sharp?: string): Promise<void> => {
    const end = new AbortController()
    const either = AbortSignal.any([signal, end.signal])
    const begin = async (): Promise<void> => {
      await swept
      while (preparation !== undefined) await sleep(WAIT_MS, undefined, { signal: either }).catch(() => { either.throwIfAborted() })
      const obstacle = lacking()
      if (obstacle !== '') throw new MakeError(obstacle)
      await work(either)
    }
    const done = begin()
    const mine = { done: done.catch(() => undefined), end, sharp }
    taking = mine
    follow()
    try {
      await done
    } finally {
      if (taking === mine) taking = undefined
      follow()
      pushState()
    }
  }

  /** Make an avatar of a sample. */
  const take: SampleHome['take'] = (sample, film, { signal, onPercent }) => unpacking(signal, async (either) => {
    const obstacle = crowded(UNPACK_GB, `unpacking ${sample.name}`)
    if (obstacle !== '') throw new MakeError(obstacle)
    await takeIn({ ...maker, store, memory }, sample, film, { signal: either, onPercent })
  })

  /** Put its HD into it. Nobody waits for that, so while there is a talk, and where memory is short, it is what waits. */
  const sharpenSample: SampleHome['sharpen'] = async (sample, film, { signal, onPercent, onWait }) => {
    for (;;) {
      const isTalk = clock.now() - spokenAt < QUIET_MS
      if (!isTalk && crowded(UNPACK_HD_GB) === '') break
      onWait(isTalk ? 'HD waits for a pause in the talk, and then comes by itself.' : 'HD waits until there is enough free memory, and goes on by itself.')
      await sleep(ROOM_WAIT_MS, undefined, { signal })
      if (disposed) throw new MakeError('')
    }
    await unpacking(signal, either => sharpenIn({ ...maker, store }, sample, film, { signal: either, onPercent }), store.samples().get(sample.id)?.id)
  }

  /** Take an upload to disk, up to what its kind may be. */
  const receive = (req: IncomingMessage, path: string): Promise<'image' | 'video' | { readonly status: number; readonly error: string }> =>
    new Promise((resolvePromise, reject) => {
      let kind: 'image' | 'video' | undefined
      let start = Buffer.alloc(0)
      let size = 0
      let refusal: { status: number; error: string } | undefined
      const file = createWriteStream(path, { mode: 0o600 })
      file.on('error', reject)
      req.on('data', (chunk: Buffer) => {
        // What is refused is still read to its end, or the answer would not arrive.
        if (refusal !== undefined) return
        size += chunk.length
        if (kind === undefined) {
          start = Buffer.concat([start, chunk])
          if (start.length < SNIFF_BYTES) return
          kind = sniffUpload(start)
          chunk = start
        }
        const cap = kind === 'image' ? config.maxImageBytes : config.maxClipBytes
        if (kind === undefined) refusal = { status: 415, error: 'Choose a PNG, JPEG or WebP picture, or an MP4, MOV or WebM clip.' }
        else if (size > cap) refusal = { status: 413, error: `This file is too large. The most is ${Math.floor(cap / 1_000_000)} MB.` }
        else if (!file.write(chunk)) {
          req.pause()
          file.once('drain', () => { req.resume() })
        }
      })
      req.on('end', () => {
        file.end(() => {
          resolvePromise(refusal ?? kind ?? { status: 415, error: 'This file is empty.' })
        })
      })
      req.on('close', () => {
        if (req.complete) return
        file.destroy()
        reject(new Error('the upload was given up'))
      })
    })

  /** How many avatars, or faces to draw, the page that asks knows of. */
  const countOf = (query: URLSearchParams): FaceCount => query.get('triple') === '1' ? 3 : query.get('double') === '1' ? 2 : 1

  /** Refuse everything that did not come from this PC or that another site has sent, and every other method, before the handler sees it. */
  const route = (method: 'GET' | 'POST', path: string, handler: (req: IncomingMessage, res: ServerResponse, query: URLSearchParams) => void | Promise<void>): void => {
    const registered: WebRoute = {
      kind: 'exact',
      path,
      handler: async (req, res) => {
        if (!isLocalRequest(req)) sendJson(res, 403, { error: 'voice-face: only pages of this app on this PC can use this' })
        else if (req.method !== method) sendJson(res, 405, { error: `voice-face: use ${method} ${path}` })
        else if (disposed) sendJson(res, 503, { error: 'voice-face: shutting down' })
        else {
          const query = new URL(req.url ?? '/', 'http://x').searchParams
          known.set(res, countOf(query))
          try {
            await handler(req, res, query)
          } catch (error) {
            warn(`${path}: ${error instanceof Error ? error.message : String(error)}`)
            if (!res.headersSent && !res.destroyed) sendJson(res, 500, { error: 'voice-face: the request failed' })
          }
        }
      },
    }
    ctx.effect(() => ctx.webServer.register(registered), `voice-face: ${path}`)
  }

  /** A route whose body is a JSON object. */
  const post = (
    path: string, handler: (body: Record<string, unknown>, res: ServerResponse) => void | Promise<void>, cap = BODY_CAP,
  ): void => {
    route('POST', path, async (req, res) => {
      const raw = await readBody(req, cap)
      const body = raw === undefined ? undefined : jsonObject(raw)
      if (body === undefined) sendJson(res, 400, { error: 'voice-face: the body must be a JSON object' })
      else await handler(body, res)
    })
  }

  /** Whether a request comes from the page the face is drawn for; answers it when not. */
  const fromViewer = (stream: unknown, res: ServerResponse): boolean => {
    if (viewer !== undefined && stream === viewer.id) return true
    sendJson(res, 404, { error: 'voice-face: no such stream' })
    return false
  }

  route('GET', '/voice-face/status', (_req, res) => { sendStatus(res, 200) })

  route('GET', '/voice-face/stream', (_req, res, query) => {
    openStream(res, query.get('light') === '1', countOf(query))
  })

  post('/voice-face/show', (body, res) => {
    const { shown } = body
    if (typeof shown !== 'boolean') {
      sendJson(res, 400, { error: 'voice-face: shown must be true or false' })
      return
    }
    const wasShown = store.shown
    store.show(shown)
    if (wasShown && !shown) {
      service.cancel()
      viewer?.light?.clear()
      if (isLoaded()) hold((viewer ?? leaving)?.faces ?? 1)
      else unhold()
    } else if (shown && leaving !== undefined) {
      // The page opens its stream when it has the answer, and is to find them there.
      hold(leaving.faces)
    }
    follow()
    if (shown) service.wake()
    pushState()
    sendStatus(res, 200)
  })

  /**
   * Put a sentence together that comes in pieces.
   * @returns all of it once the last one is there, and what came when it is no piece; null while some are missing, and
   *   undefined for one that belongs to nothing.
   */
  const together = (query: URLSearchParams, job: number, body: Buffer): Buffer | null | undefined => {
    const [part, of] = [Number(query.get('part') ?? 0), Number(query.get('of') ?? 1)]
    if (viewer === undefined || of === 1) return body
    if (!Number.isSafeInteger(of) || of < 1 || of > MOST_PIECES || !Number.isSafeInteger(part) || part < 0 || part >= of) return undefined
    // Those of an earlier one that was given up on the way are let go of.
    if (viewer.pieces === undefined || viewer.pieces.job < job) viewer.pieces = { job, bodies: Array.from({ length: of }) }
    const { pieces } = viewer
    if (pieces.job !== job || pieces.bodies.length !== of) return undefined
    pieces.bodies[part] = body
    const there = pieces.bodies.filter(one => one !== undefined)
    const isWhole = there.length === of
    const isTooLong = there.reduce((sum, { length }) => sum + length, 0) > WAV_CAP
    if (isWhole || isTooLong) viewer.pieces = undefined
    return isTooLong ? undefined : isWhole ? Buffer.concat(there) : null
  }

  route('POST', '/voice-face/speak', async (req, res, query) => {
    spokenAt = clock.now()
    const body = await readBody(req, WAV_CAP)
    const job = Number(query.get('job') ?? '')
    const base = query.get('base')
    const first = Number(query.get('part') ?? 0) === 0
    const [fromLevel, ease] = [levelOf(query.get('fromLevel')), levelOf(query.get('ease'))]
    const pictures = query.get('pictures') ?? undefined
    if (body === undefined) sendJson(res, 413, { error: 'voice-face: the sentence is too long' })
    else if (!Number.isSafeInteger(job) || job < 1 || !/^\d{0,9}$/.test(base ?? '') || (first && body.toString('latin1', 0, 4) !== 'RIFF')) {
      sendJson(res, 400, { error: 'voice-face: a job number and a WAV are needed' })
    } else if (fromLevel === null || ease === null) sendJson(res, 400, { error: 'voice-face: the strength of a mood is a number from 0 to 1' })
    else if (pictures !== undefined && pictures !== 'all' && pictures !== 'fewer') sendJson(res, 400, { error: 'voice-face: pictures must be all or fewer' })
    else if (fromViewer(query.get('stream'), res)) {
      const avatar = query.get('avatar')
      const face = avatar === null ? store.selected : shownFaces().find(({ id }) => id === avatar)
      if (avatar !== null && face === undefined) {
        sendJson(res, 400, { error: 'voice-face: this avatar is in no place' })
        return
      }
      const { state } = standing(avatar ?? undefined)
      // Said with the first piece already, so that the others need not come.
      const wav = state === 'ready' ? together(query, job, body) : undefined
      const small = viewer?.light === undefined || wav == null ? null : expandWav(wav)
      if (wav === null) sendJson(res, 202, { ok: true })
      else if (wav !== undefined && service.speak(job, small === null ? wav : Buffer.from(small.buffer), {
        base: base === null || base === '' ? undefined : Number(base),
        mood: moodOf(face, query.get('mood')),
        from: moodOf(face, query.get('from')),
        fromLevel,
        ease,
        light: viewer?.light === undefined ? undefined : true,
        pictures,
      }, avatar ?? undefined)) sendJson(res, 202, { ok: true })
      else sendJson(res, 409, { error: 'voice-face: the face is not ready' })
    }
  })

  post('/voice-face/heard', (body, res) => {
    const { job, at } = body
    if (typeof job !== 'number' || !Number.isSafeInteger(job) || (at !== null && (typeof at !== 'number' || !Number.isFinite(at)))) {
      sendJson(res, 400, { error: 'voice-face: a job number and how many seconds of it were heard, or null, are needed' })
    } else if (fromViewer(body['stream'], res)) {
      service.sounds(job, at)
      sendJson(res, 200, { ok: true })
    }
  })

  post('/voice-face/cancel', (body, res) => {
    if (!fromViewer(body['stream'], res)) return
    service.cancel()
    viewer?.light?.clear()
    sendJson(res, 200, { ok: true })
  })

  post('/voice-face/hd', (body, res) => {
    const { hd } = body
    if (typeof hd !== 'boolean') sendJson(res, 400, { error: 'voice-face: hd must be true or false' })
    else if (fromViewer(body['stream'], res)) {
      large.want(hd)
      sendJson(res, 200, { ok: true })
    }
  })

  post('/voice-face/wake', (body, res) => {
    if (!fromViewer(body['stream'], res)) return
    const receipt = receiptOf(body)
    if (receipt !== undefined) viewer?.light?.heard(receipt)
    else if (service.state === 'asleep') service.wake()
    sendJson(res, 200, { ok: true })
  })

  /** Why nothing else can be prepared now. */
  const occupied = ({ what }: Preparation): string => what === 'face' ? 'Another face is still being prepared.' : 'An avatar is being made HD. Wait until that is done, or stop it.'

  route('POST', '/voice-face/faces', async (req, res, query) => {
    const refuse = (code: number, error: string): void => {
      req.resume()
      sendJson(res, code, { error })
    }
    if (query.get('generated') !== 'yes') {
      refuse(400, 'The face has to be drawn or computer-generated. Confirm that first.')
      return
    }
    const setup = lacking()
    if (setup !== '') {
      refuse(409, setup)
      return
    }
    if (preparation !== undefined) {
      refuse(409, occupied(preparation))
      return
    }
    const mine: Preparation = { id: store.create(), what: 'face', percent: 0, end: new AbortController() }
    const hangUp = (): void => { req.destroy() }
    mine.end.signal.addEventListener('abort', hangUp, { once: true })
    preparation = mine
    problem = ''
    const upload = join(store.path(mine.id), 'upload')
    const drop = async (): Promise<void> => {
      preparation = undefined
      if (store.find(mine.id) === undefined) await store.remove(mine.id)
      follow()
      pushState()
    }
    let kind: Awaited<ReturnType<typeof receive>>
    try {
      kind = await receive(req, upload)
    } catch (error) {
      await drop()
      throw error
    }
    if (typeof kind === 'object') {
      await drop()
      sendJson(res, kind.status, { error: kind.error })
      return
    }
    mine.end.signal.removeEventListener('abort', hangUp)
    // The card holds one of them at a time.
    giveBack()
    follow()
    prepared = service.settled()
      .then(() => disposed ? undefined : prepare(mine, kind, upload))
      .then(() => rm(upload, { force: true, maxRetries: 10, retryDelay: 100 }))
      .catch((error: unknown) => { warn(`the upload could not be removed: ${String(error)}`) })
      .then(drop)
    sendStatus(res, 202)
  })

  /**
   * Have so many avatars talk with the user. Places that are empty are filled by chance.
   * @param count - how many.
   * @param atLeast - whether more than that may stay.
   * @returns false when there are not enough avatars.
   */
  const gather = (count: FaceCount, atLeast = false): boolean => {
    const { selected, second, third } = store
    const chosen = [selected, second, third].slice(0, count).flatMap(face => face === undefined ? [] : [face.id])
    if (count > 1 && chosen.length < count) {
      const faces = candidates()
      const seated = chosen.length === 0 ? drawOthers(faces, Array.from({ length: count }, () => ''), random) ?? [] : chosen
      while (seated.length < count) {
        const next = drawBeside(faces, seated, random)
        if (next === undefined) return false
        seated.push(next)
      }
      store.seat(seated)
    }
    store.gather(atLeast && store.count > count ? store.count : count)
    follow()
    pushState()
    return true
  }

  /**
   * Have others talk by chance, as many as do now.
   * @returns false when there is nobody else.
   */
  const shuffle = (): boolean => {
    const { selected, second, third } = store
    const next = drawOthers(candidates(), [selected, second, third].slice(0, store.count).map(face => face?.id ?? ''), random)
    if (next === undefined) return false
    store.seat(next)
    follow()
    pushState()
    return true
  }

  post('/voice-face/select', (body, res) => {
    const { id, double, place = 1, random: byChance } = body
    const count = known.get(res) ?? 1
    const avatars = count > 2 ? countIn(body['avatars']) : undefined
    if (id === undefined && (avatars !== undefined || typeof double === 'boolean' || byChance === true)) {
      const isDone = byChance === true ? shuffle() : avatars !== undefined ? gather(avatars) : gather(double === true ? 2 : 1, double === true)
      if (isDone) sendStatus(res, 200)
      else sendJson(res, 409, { error: `There have to be ${avatars === 3 && byChance !== true ? 'three' : 'two'} avatars for that.` })
      return
    }
    const face = typeof id === 'string' ? store.find(id) : undefined
    const to = countIn(place)
    if (face === undefined || to === undefined || (to === 3 && count < 3)) {
      sendJson(res, 404, { error: `voice-face: no such ${face === undefined ? 'face' : 'place'}` })
      return
    }
    if (store.put(face.id, to)) {
      follow()
      pushState()
    }
    sendStatus(res, 200)
  })

  /** The texts that a request names, of which it may name one in place of a voice, a name and so on. */
  const textsOf = (body: Record<string, unknown>): MemoryText[] =>
    (['story', 'diary', 'user'] as const).filter(name => body[name] !== undefined || body['clear'] === name)

  /** Save or empty a text that the talking model can look something up in. */
  const keepText = async (name: MemoryText, id: string, body: Record<string, unknown>, res: ServerResponse): Promise<void> => {
    const { [name]: text, version, clear } = body
    if (clear === undefined && (typeof text !== 'string' || typeof version !== 'string')) {
      sendJson(res, 400, { error: `voice-face: expected { ${name}, version } or { clear }` })
    } else if (typeof text === 'string' && text.length > MEMORY_CAPS[name]) {
      sendJson(res, 413, { error: `This text is too long. The most is ${MEMORY_CAPS[name]} characters.` })
    } else {
      try {
        await (typeof text === 'string' && typeof version === 'string' && clear === undefined ? memory.save(name, id, text, version) : memory.clear(name, id))
      } catch (error) {
        if (!(error instanceof ChangedMeanwhile)) throw error
        sendJson(res, 409, { error: 'The file was changed since you opened this. Copy what you wrote, then close this text and open it again.' })
        return
      }
      sendStatus(res, 200)
    }
  }

  post('/voice-face/look', async (body, res) => {
    const [text, another] = textsOf(body)
    if (another !== undefined || (text === undefined && body['clear'] !== undefined)) {
      sendJson(res, 400, { error: 'voice-face: one text at a time, and there are story, diary and user' })
      return
    }
    if (text === 'user') {
      await keepText(text, '', body, res)
      return
    }
    const face = typeof body['id'] === 'string' ? store.find(body['id']) : undefined
    if (face === undefined) {
      sendJson(res, 404, { error: 'voice-face: no such face' })
      return
    }
    if (text !== undefined) {
      await keepText(text, face.id, body, res)
      return
    }
    // What is not given stays as it is.
    const { voice = face.voice, effect = face.effect, name, persona } = body
    const look = { voice: voiceOf(voice), effect: effectOf(effect) }
    if (look.voice === undefined || look.effect === undefined) {
      sendJson(res, 400, { error: `voice-face: no such ${look.voice === undefined ? 'voice' : 'effect'}` })
      return
    }
    const called = nameOf(name)
    if (name !== undefined && called === undefined) {
      sendJson(res, 400, { error: `A name has at most ${NAME_CAP} characters: letters, digits, spaces, and . ' -` })
      return
    }
    if (persona !== undefined) {
      const text = personaOf(persona)
      if (text === undefined) {
        sendJson(res, 400, { error: `A persona is a text of at most ${PERSONA_CAP} characters.` })
        return
      }
      store.describe(face.id, text)
    }
    if (look.voice !== face.voice || look.effect !== face.effect || called !== undefined || persona === undefined) {
      store.dress(face.id, { voice: look.voice, effect: look.effect, ...called === undefined ? {} : { name: called } })
    }
    pushState()
    sendStatus(res, 200)
  }, TEXT_BODY_CAP)

  /** Whether the sharp version of a face is being made. */
  const isSharpened = (id: string): boolean => preparation?.what === 'sharp' && preparation.id === id
  /** Why nothing can be changed at its clips now; '' when it can. */
  const atWork = (id: string): string => isSharpened(id) ? 'This avatar is being made HD. Stop that first.' : taking?.sharp === id ? 'The HD of this avatar is being unpacked. Wait until that is done.' : ''

  post('/voice-face/delete', async (body, res) => {
    const id = typeof body['id'] === 'string' ? body['id'] : ''
    const face = store.find(id)
    if (face === undefined) {
      sendJson(res, 404, { error: 'voice-face: no such face' })
      return
    }
    // Meanwhile it is still there, and chance must not pick it.
    going.add(face.id)
    if (isSharpened(face.id)) preparation?.end.abort(new MakeError(''))
    const unpacked = taking?.sharp === face.id ? taking : undefined
    unpacked?.end.abort(new MakeError(''))
    giveBack()
    try {
      store.leave(face.id)
      follow()
      pushState()
      // The service has the face in memory; that goes too.
      if (isSharpened(face.id)) await prepared
      await unpacked?.done
      await service.settled()
      await memory.settled()
      await withoutReaders(() => store.remove(face.id))
    } finally {
      going.delete(face.id)
    }
    sendStatus(res, 200)
  })

  /** Send a file that is there now, and is not to be kept by the browser: a deleted face is gone everywhere. */
  const sendFile = (res: ServerResponse, path: string | undefined, type: string): void => {
    const size = path === undefined ? undefined : statSync(path, { throwIfNoEntry: false })?.size
    if (path === undefined || size === undefined) {
      sendJson(res, 404, { error: 'voice-face: no such file' })
      return
    }
    res.writeHead(200, { 'content-type': type, 'content-length': size, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    createReadStream(path).on('error', () => { res.destroy() }).pipe(res)
  }

  /**
   * Send a small file of a face, or a piece of it. The browser keeps it: another one has another address.
   * @param res - the answer.
   * @param file - the file, if it is there.
   * @param query - may say from which byte on, and how many.
   */
  const sendLight = (res: ServerResponse, file: ReturnType<LightFiles['file']>, query: URLSearchParams): void => {
    const size = file === undefined ? undefined : statSync(file.path, { throwIfNoEntry: false })?.size
    const [from, bytes] = [Number(query.get('from') ?? 0), Number(query.get('bytes') ?? size)]
    if (file === undefined || size === undefined || !Number.isSafeInteger(from) || from < 0 || !Number.isSafeInteger(bytes) || bytes < 1) {
      sendJson(res, 404, { error: 'voice-face: no such file' })
      return
    }
    const length = Math.max(0, Math.min(bytes, size - from))
    res.writeHead(200, {
      'content-type': file.type, 'content-length': length, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
    })
    if (length === 0) res.end()
    else createReadStream(file.path, { start: from, end: from + length - 1 }).on('error', () => { res.destroy() }).pipe(res)
  }

  route('GET', '/voice-face/file', (_req, res, query) => {
    const face = store.find(query.get('id') ?? '')
    const name = query.get('name') ?? ''
    if (Object.hasOwn(MEMORY_CAPS, name)) {
      if (face === undefined && name !== 'user') sendJson(res, 404, { error: 'voice-face: no such face' })
      else sendJson(res, 200, memory.text(name as MemoryText, face?.id ?? ''))
      return
    }
    if (soundKindOf(name) !== undefined) {
      sendFile(res, face === undefined ? undefined : soundFile(store.path(face.id), name), 'audio/wav')
      return
    }
    if (isLife(name)) {
      const life = face === undefined ? undefined : lives.file(face.id, name)
      sendFile(res, life?.path, life?.type ?? '')
      return
    }
    const light = query.get('light')
    if (light !== null) {
      sendLight(res, face === undefined || !isLight(name) ? undefined : lights.file(face.id, name, light), query)
      return
    }
    const wanted = Object.hasOwn(FACE_FILES, name) ? FACE_FILES[name] : undefined
    const mood = name === 'idle' ? moodOf(face, query.get('mood')) : undefined
    const hd = query.get('hd') === '1'
    sendFile(res, face === undefined || wanted === undefined || (hd && !face.hd) ? undefined : store.file(face.id, wanted.file, mood, hd), wanted?.type ?? '')
  })

  post('/voice-face/moods/delete', async (body, res) => {
    const face = typeof body['id'] === 'string' ? store.find(body['id']) : undefined
    const mood = clipOf(body['mood'])
    if (face === undefined || mood === undefined) sendJson(res, 404, { error: `voice-face: no such ${face === undefined ? 'face' : 'mood'}` })
    else if (mood === 'neutral') sendJson(res, 409, { error: 'The face consists of its calm clip.' })
    else if (atWork(face.id) !== '') sendJson(res, 409, { error: atWork(face.id) })
    else {
      await store.removeMood(face.id, mood)
      pushState()
      sendStatus(res, 200)
    }
  })

  post('/voice-face/sharp', async (body, res) => {
    if (body['stop'] === true) {
      if (preparation?.what === 'sharp') {
        preparation.end.abort(new MakeError(''))
        await prepared
      }
      sendStatus(res, 200)
      return
    }
    const face = typeof body['id'] === 'string' && !going.has(body['id']) ? store.find(body['id']) : undefined
    if (face === undefined) {
      sendJson(res, 404, { error: 'voice-face: no such face' })
      return
    }
    const [sample] = [...store.samples()].find(([, { id }]) => id === face.id) ?? []
    if (samples !== undefined && sample !== undefined && readyMade().has(face.id)) {
      const refusal = await samples.bring(sample)
      if (refusal === '') sendStatus(res, 202)
      else sendJson(res, 409, { error: refusal })
      return
    }
    const cost = store.sharpCost(face)
    const free = await freeBytes(facesDir)
    const obstacle = cost === undefined ? face.hd ? 'This avatar is in HD already.' : 'This avatar has no clip that could be made HD.'
      : lacking() || (preparation === undefined ? '' : occupied(preparation))
        || (free < cost.bytes + SPARE_BYTES ? `The drive of the avatars has ${sizeText(free)} free, and ${sizeText(cost.bytes + SPARE_BYTES)} are needed.` : '')
    if (obstacle !== '') {
      sendJson(res, 409, { error: obstacle })
      return
    }
    const mine: Preparation = { id: face.id, what: 'sharp', percent: 0, end: new AbortController() }
    preparation = mine
    blurred = null
    // As for a new face, the card holds one of them at a time.
    giveBack()
    follow()
    pushState()
    prepared = service.settled()
      .then(() => disposed ? undefined : sharpen(mine))
      .catch((error: unknown) => { warn(`a sharp version: ${String(error)}`) })
      .then(() => {
        preparation = undefined
        follow()
        pushState()
      })
    sendStatus(res, 202)
  })

  post('/voice-face/sharp/delete', async (body, res) => {
    const face = typeof body['id'] === 'string' ? store.find(body['id']) : undefined
    if (face === undefined) sendJson(res, 404, { error: 'voice-face: no such face' })
    else if (face.kind !== 'video') sendJson(res, 409, { error: 'The HD version of a picture belongs to the avatar.' })
    else if (readyMade().has(face.id)) sendJson(res, 409, { error: 'The HD of this avatar came with the app, and belongs to it.' })
    else if (atWork(face.id) !== '') sendJson(res, 409, { error: atWork(face.id) })
    else {
      if (blurred?.id === face.id) blurred = null
      await store.blur(face.id, pushState)
      sendStatus(res, 200)
    }
  })

  /** A face as one of several that talk. */
  const speaker = (face: Face, voice: string): Speaker => ({
    name: face.name, persona: characterOf(face), about: face.persona, voice, memory: memory.of(face.id),
  })

  ctx.effect(() => provideAvatars({
    persona: () => store.character,
    memory: () => store.inUse === '' ? undefined : memory.of(store.inUse),
    pair: (): Pair | undefined => {
      const { count, selected, second, third } = store
      if (count === 1 || selected === undefined || second === undefined) return undefined
      const [one, two] = [speaker(selected, selected.voice), speaker(second, voiceAt(2))]
      return count === 3 && third !== undefined ? [one, two, speaker(third, voiceAt(3))] : [one, two]
    },
  }), 'voice-face: avatars')

  if (isOwn && gate !== undefined) {
    ctx.effect(() => gate.join({
      letGo: async () => {
        const why = 'The face was installed or removed meanwhile, so this was not finished. Begin it again after that.'
        // One whose file is still on its way finds out by itself.
        if (isMaking) preparation?.end.abort(new MakeError(why))
        taking?.end.abort(new MakeError(why))
        follow()
        await Promise.all([service.settled(), lives.without(() => Promise.resolve()), prepared, taking?.done])
      },
      changed: () => {
        follow()
        lives.again()
        pushState()
      },
    }), 'voice-face: setup')
  }

  ctx.effect(() => async () => {
    disposed = true
    unhold()
    viewer?.res.end()
    for (const work of [preparation, taking]) work?.end.abort(new MakeError(''))
    large.leave()
    await Promise.all([service.dispose(), lives.dispose(), lights.dispose(), prepared, taking?.done, memory.settled()])
  }, 'voice-face: service')

  if (samples !== undefined) {
    ctx.effect(() => samples.join({ why: lacking, there: () => store.samples(), take, sharpen: sharpenSample }), 'voice-face: the avatars that come with the app')
  }

  if (early) {
    store.show(true)
    follow()
  }
  lives.look()
  lights.look()
  swept = store.sweep().catch((error: unknown) => { warn(`old uploads could not be removed: ${String(error)}`) })
}
