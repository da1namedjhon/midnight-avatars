/**
 * The group Avatar of the voice settings. First what is changed often: how many avatars talk, one, two or three, with
 * the places of those and their models (`VoiceFacePlaces.tsx`), the pictures to choose from
 * (`VoiceFacePicker.tsx`). Whether one is shown on this device is chosen where it is seen, with Hide face and Show face.
 * Then, folded away, what is set once: everything that belongs to one avatar (`VoiceFaceEdit.tsx`), the
 * text about the user (`VoiceFaceMemory.tsx`), adding an avatar, and how the page shows it: whether it is moved
 * live, on the PC how many pictures of its lips are drawn (`VoiceFaceLips.tsx`), and full screen, on the page or on the desktop. The
 * dropdown closes with that, because it would lie under it.
 * Full screen has a dropdown of its own, without that choice.
 *
 * What is wrong or under way is never only in a fold: it stands above them. The HD version of an avatar is another matter, for it takes
 * minutes and belongs to one of them.
 *
 * The avatars that come with the app are chosen in the setup, which a button beside adding one of the user's own leads to.
 *
 * The server takes a moment to say how things stand, and what is chosen for the talk counts at once, so that choice must not
 * come up under a press that was meant for something else. It has its place from the beginning: as a rule the page knows it
 * from the voice that is on (`voice-face-pair.ts`), and otherwise no side can be pressed until the answer is there. The
 * pictures that are known then are there as well, and can be pressed from the answer on. A server that knows of two avatars at the
 * most has no Triple, and one that knows of one only has no such choice at all.
 *
 * Only a computer-generated or drawn face is asked for, and the user says so with
 * each picture before it can be chosen. It is prepared on this computer and goes
 * nowhere else.
 */

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import { Busy } from './Busy.tsx'
import { canFillDesktop, FULL_WAYS, getFaceFull, openFaceFull, subscribeFaceFull } from './voice-face-full.ts'
import { FACE_PLACES, NO_ANSWER } from './voice-face-host.ts'
import type { FacePlace, FaceStatus } from './voice-face-host.ts'
import { chosenBeside, talkersOf } from './voice-face-pair.ts'
import { useAvatars } from './voice-face-two.ts'
import { faceHost, pageFace } from './voice-face.ts'
import { getFaceMoving, setFaceMoving, subscribeFaceMoving } from './voice-face-moving.ts'
import type { VoiceStatus } from './voice-local.ts'
import type { PlaceModels } from './voice-models-desk.ts'
import { isRemotePage } from './remote-page.ts'
import { useVoiceRecord } from './VoiceControls.tsx'
import { useLightMode } from './VoiceFace.tsx'
import { FaceEdit } from './VoiceFaceEdit.tsx'
import { isHdComing } from './VoiceFaceHd.tsx'
import { LipRows } from './VoiceFaceLips.tsx'
import { MemoryField } from './VoiceFaceMemory.tsx'
import { FacePicker } from './VoiceFacePicker.tsx'
import type { ShownFace } from './VoiceFacePicker.tsx'
import { nextPlace, pressOn, VoiceFacePlaces } from './VoiceFacePlaces.tsx'
import type { Places } from './VoiceFacePlaces.tsx'
import { Fold } from './VoiceFold.tsx'
import { HelpHint } from './VoiceHelpHint.tsx'
import { VoiceSides } from './VoiceSides.tsx'
import css from './VoiceFaceSettings.module.css'

const ACCEPT = 'image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm'
/** How often something that is under way on the server is asked about. */
const POLL_MS = 1_000
/** Why nothing can be chosen for the talk before the server has answered. */
const NOT_KNOWN = 'The settings are still loading.'
/** What is chosen for so many avatars, and what it takes. */
const TALKS = {
  1: { value: 'single', label: 'Single', needs: '' },
  2: { value: 'double', label: 'Double', needs: 'Two avatars are needed for this. Add another one first.' },
  3: { value: 'triple', label: 'Triple', needs: 'Three avatars are needed for this. Add more first.' },
} as const

/** Some words in a row, the first with a capital. */
function sentence(words: readonly string[]): string {
  const row = words.join(', ')
  return `${row.slice(0, 1).toUpperCase()}${row.slice(1)}`
}

/**
 * Adding an avatar: the user's word that it is no real person, which is asked for each time, and the
 * picture or clip.
 * @param props.busy - whether a change is on its way.
 * @param props.onAdd - takes the file.
 * @returns the controls, and what a good picture is.
 */
function AddFace({ busy, onAdd }: { busy: boolean; onAdd: (file: File) => void }): ReactElement {
  const [generated, setGenerated] = useState(false)
  const file = useRef<HTMLInputElement | null>(null)
  return (
    <>
      <div className="cc-voice-hint">
        One face looking straight ahead with the mouth closed, sharp, at least 720 pixels wide.{' '}
        {isRemotePage() ? 'It goes to your PC and stays there, and can have 8 MB from here.' : 'It stays on this computer.'}{' '}
        The mouth moves with the local voice only.
      </div>
      <label className="cc-voice-toggle">
        <input type="checkbox" checked={generated} onChange={(event) => { setGenerated(event.target.checked) }} />
        The face I add is computer-generated or drawn, not a real person
      </label>
      <div>
        <button
          type="button"
          className="cc-action"
          disabled={!generated || busy}
          onClick={() => {
            // The browser leaves the desktop to ask for a file, and the view would close with it.
            if (getFaceFull()?.way === 'desktop') openFaceFull('settings', 'page')
            file.current?.click()
          }}
        >
          Add a face…
        </button>
        <input
          ref={file}
          className={css.file}
          type="file"
          accept={ACCEPT}
          tabIndex={-1}
          aria-label="Picture or clip of the face"
          onChange={(event) => {
            const chosen = event.target.files?.[0]
            // Emptied, so the same file can be chosen again.
            event.target.value = ''
            if (chosen === undefined || !generated) return
            setGenerated(false)
            onAdd(chosen)
          }}
        />
      </div>
    </>
  )
}

/**
 * The group.
 * @param props.engines - the host's speech engines, or null before the first answer.
 * @param props.models - the talking models of the places; null or absent where they are not known.
 * @param props.onSetup - opens the setup, at its avatars if so wished; absent where the server has none.
 * @returns the talking face's settings; only a hint when the server has none.
 */
export function VoiceFaceSettings({ engines, models = null, onSetup }: {
  engines: VoiceStatus | null
  models?: PlaceModels | null
  onSetup?: ((isForAvatars: boolean) => void) | undefined
}): ReactElement {
  const { live, face } = useSyncExternalStore(pageFace.subscribe, pageFace.view)
  const inFull = useSyncExternalStore(subscribeFaceFull, () => getFaceFull() !== null)
  const { settings: { tts } } = useVoiceRecord()
  const id = useId()
  const moving = useSyncExternalStore(subscribeFaceMoving, getFaceMoving)
  const [status, setStatus] = useState<FaceStatus | null>(null)
  const [problem, setProblem] = useState('')
  /** The server did not answer the last time something under way was asked about. */
  const [lost, setLost] = useState(false)
  const [busy, setBusy] = useState(false)
  const known = useAvatars()
  /** Whether the server has said how things stand, or that it cannot. */
  const isAnswered = status !== null || problem !== ''
  /** What the page knew before counts only until then. */
  const { double, triple } = status === null && isAnswered ? { double: null, triple: null } : known
  /** The place that was marked last; null for the last one in use. */
  const [chosenPlace, setChosenPlace] = useState<FacePlace | null>(null)
  /** What such a press came to, where that is more than can be seen, and who had the places then: it is over when they have changed. */
  const [news, setNews] = useState({ text: '', of: '' })
  /** Whether Double or Triple was chosen here, and not found chosen. */
  const [opened, setOpened] = useState(false)
  const there = useRef(true)

  const take = (next: FaceStatus): void => {
    pageFace.adopt(next)
    if (!there.current) return
    setStatus(next)
    setLost(false)
  }
  const failed = (error: unknown): void => {
    if (there.current) setProblem(error instanceof Error ? error.message : NO_ANSWER)
  }
  const ask = (request: () => Promise<FaceStatus>, then?: () => void): void => {
    setBusy(true)
    setProblem('')
    request().then((next) => {
      take(next)
      then?.()
    }).catch(failed).finally(() => { if (there.current) setBusy(false) })
  }
  /** What is saved here and asked about goes out one after the other, so that the last answer is the newest state. */
  const line = useRef<Promise<unknown>>(Promise.resolve())
  const inTurn = (request: () => Promise<FaceStatus>): Promise<FaceStatus> => {
    const answer = line.current.then(request)
    line.current = answer.catch(() => undefined)
    return answer
  }
  /** Nothing is disabled meanwhile: a control that is used with the keyboard would lose it. */
  const save = (request: () => Promise<FaceStatus>): Promise<boolean> => {
    setProblem('')
    return inTurn(request).then((next) => {
      take(next)
      return true
    }, (error: unknown) => {
      failed(error)
      return false
    })
  }

  useEffect(() => {
    there.current = true
    ask(() => inTurn(() => faceHost.status()))
    return () => { there.current = false }
  }, [])

  const preparing = status?.preparing ?? null
  const isMakingHd = (status?.hdWork?.percent ?? null) !== null
  const isAnyHdComing = status?.faces.some(isHdComing) === true
  useEffect(() => {
    if (status === null || (preparing === null && !isMakingHd && !isAnyHdComing)) return
    // After each answer, also one that says the same, and after none: it goes on in the server.
    const timer = setTimeout(() => {
      inTurn(() => faceHost.status()).then(take, () => {
        if (!there.current) return
        setLost(true)
        setStatus({ ...status })
      })
    }, POLL_MS)
    return () => { clearTimeout(timer) }
  }, [status])

  const count = talkersOf({ double, triple })
  /** The button that switches by chance does so while this is open, too. */
  const places: Places = [face?.id ?? status?.selected ?? known.first, ...chosenBeside({ double, triple })]
  /** The place that the next press on a picture fills, while more than one talk. */
  const marked = chosenPlace === null || chosenPlace > count ? count : chosenPlace
  /** The first place that nobody has; it is what the next press is for. */
  const empty = FACE_PLACES.find(place => place > 1 && places[place - 1] === '')
  useEffect(() => { if (empty !== undefined) setChosenPlace(empty) }, [empty])
  const mark = (place: FacePlace | null): void => {
    setChosenPlace(place)
    setNews({ text: '', of: '' })
  }
  const pick = (chosen: string): void => {
    if (count === 1) {
      ask(() => faceHost.select(chosen))
      return
    }
    const press = pressOn(chosen, places, marked)
    const nameOf = (id: string): string => faces.find(one => one.face.id === id)?.name ?? ''
    setNews({ text: press === 'taken' ? `${nameOf(chosen)} is in the talk already. Press another avatar.` : '', of: places.join(' ') })
    if (press === 'fill') ask(() => faceHost.select(chosen, marked), () => { setChosenPlace(nextPlace(marked, count)) })
    if (press !== 'swap') return
    const other = places[marked - 1] ?? ''
    const then = places.map(id => id === chosen ? other : id === other ? chosen : id)
    const both = then.filter(id => id === chosen || id === other).map(nameOf)
    ask(() => faceHost.select(chosen, marked), () => {
      setNews({ text: `${both.join(' and ')} have changed places.`, of: then.join(' ') })
    })
  }

  /** What the setup has to bring first; '' when nothing is missing. */
  const lacking = status?.setup ?? ''
  const said = problem || (lost ? NO_ANSWER : '') || status?.problem || ''
  const voices = engines?.voices ?? []
  /** Why the voices of the faces do not count at the moment, or '' when they do, or it is not known yet. */
  const noVoices = tts === 'browser' ? 'the browser’s voice is in use' : engines !== null && voices.length === 0 ? 'that is not ready' : ''
  /** Why there is nothing to see in full screen, or '' when there is. */
  const noFull = !live ? 'Full screen is there while voice is on. Start voice first.' : face === null ? 'Full screen needs a face. Add one first.' : ''
  const light = useLightMode()
  const nowBusy = busy || preparing !== null
  const faces: readonly ShownFace[] = (status?.faces ?? (isAnswered ? [] : known.faces)).map((one, at) => ({
    face: one,
    name: one.named?.name ?? `Face ${at + 1}`,
    called: one.named?.name ?? `face ${at + 1}`,
  }))
  const [first] = faces
  /** What can be set for each; an older server knows of less. */
  const each = [...first?.face.named == null ? [] : ['name'], 'voice', ...first?.face.persona == null ? [] : ['persona'], 'moods']
  // A face that the server does not know enough of could not be moved, whatever the switch says, and in Light mode none is.
  const movable = !light && faces.some(one => one.face.life === true)
  const hasLips = !isRemotePage() && faces.length > 0
  const screen = [...movable ? ['movement'] : [], ...hasLips ? ['lip pictures'] : [], ...inFull ? [] : ['full screen']]
  const add = (
    <>
      {onSetup !== undefined && (
        <div className={css.sample}>
          <span className="cc-voice-hint">Some avatars come with the app. Choose from them in the setup, or add one of your own.</span>
          <button type="button" className="cc-action" onClick={() => { onSetup(true) }}>Choose an avatar…</button>
        </div>
      )}
      <AddFace busy={busy || isMakingHd} onAdd={(chosen) => { ask(() => faceHost.upload(chosen)) }} />
      {isMakingHd && <div className="cc-voice-hint">HD is being made for an avatar. One of your own can be added when that is done.</div>}
    </>
  )
  return (
    <div className="cc-voice-group" role="group" aria-labelledby={`${id}-head`}>
      <h3 className="cc-voice-head" id={`${id}-head`}>Avatar</h3>
      {(double !== null || !isAnswered) && (
        <VoiceSides
          label="In the talk"
          sides={FACE_PLACES.filter(talk => talk < 3 || triple !== null || double === null).map((talk) => {
            const { value, label, needs } = TALKS[talk]
            const isPossible = talk === 1 || (talk === 2 ? double : triple)?.possible === true
            return { value, label, off: double === null ? NOT_KNOWN : isPossible ? undefined : needs }
          })}
          value={double === null ? '' : TALKS[count].value}
          onChoose={(side) => {
            const talk = FACE_PLACES.find(one => TALKS[one].value === side) ?? 1
            void save(() => faceHost.talkers(talk)).then((done) => {
              if (!done) return
              setOpened(talk > 1)
              mark(null)
            })
          }}
        />
      )}
      {double !== null && (count > 1 || (models !== null && faces.length > 0)) && (
        <VoiceFacePlaces
          faces={faces}
          places={places}
          voices={[double.voice, triple?.voice ?? '']}
          marked={marked}
          news={news.of === places.join(' ') ? news.text : ''}
          opened={opened}
          models={models}
          onMark={mark}
        />
      )}
      {faces.length > 0 && (
        <FacePicker
          faces={faces}
          selected={places}
          numbered={count > 1}
          busy={nowBusy}
          onPick={pick}
        />
      )}
      {said !== '' && <div className="cc-voice-notice" role="alert">{said}</div>}
      {lacking !== '' && (
        <div className="cc-voice-setup">
          <span className="cc-voice-hint">{lacking} No avatar can be added or drawn without it.</span>
          {onSetup !== undefined && <button type="button" className="cc-action" onClick={() => { onSetup(false) }}>Open the setup</button>}
        </div>
      )}
      {/* Without a face this is what there is to do, so it is not folded away. */}
      {status !== null && faces.length === 0 && preparing === null && lacking === '' && (
        <>
          <div className="cc-voice-hint">There is no face yet. Add one below.</div>
          {add}
        </>
      )}
      {preparing !== null && (
        <div className="cc-voice-hint" role="status">
          <Busy />Preparing the face. This takes about half a minute for a picture.
          <progress className={css.progress} max={100} value={preparing} aria-label="Preparing the face" />
        </div>
      )}
      <div className="cc-voice-folds">
        {status !== null && faces.length > 0 && (
          <>
            <Fold key="edit" title="Edit avatars" note={sentence(each)}>
              {noVoices !== '' && (
                <div className="cc-voice-hint" id={`${id}-voices`}>A face’s own voice is for the local voice only, and {noVoices}.</div>
              )}
              <FaceEdit
                faces={faces}
                status={status}
                voices={voices}
                mute={noVoices === '' ? undefined : `${id}-voices`}
                busy={nowBusy}
                ask={ask}
                dress={(one, look) => save(() => faceHost.look(one, look))}
              />
            </Fold>
            {preparing === null && lacking === '' && <Fold key="add" title="Add an avatar" note={onSetup === undefined ? 'From a picture or a clip' : 'One of ours, or your own'}>{add}</Fold>}
            {status.remembers && <MemoryField key="user" name="user" face={null} />}
          </>
        )}
        {screen.length > 0 && (
          <Fold key="screen" title={sentence(screen)}>
            {movable && (
              <HelpHint about="Live movement" text="Small movements of the head, looks aside, blinks and a nod while you talk, on top of what the clip of the face does.">
                <label className="cc-voice-toggle">
                  <input type="checkbox" checked={moving} onChange={(event) => { setFaceMoving(event.target.checked) }} />
                  Live movement
                </label>
              </HelpHint>
            )}
            {hasLips && <LipRows />}
            {!inFull && (
              <div className={`cc-voice-row ${css.full ?? ''}`} role="group" aria-labelledby={`${id}-ways`}>
                <span className="cc-voice-label" id={`${id}-ways`}>Full screen</span>
                <span className={css.choices}>
                  {(canFillDesktop() ? ['page', 'desktop'] as const : ['page'] as const).map(way => (
                    <button
                      key={way}
                      type="button"
                      className="cc-action"
                      title={noFull === '' ? FULL_WAYS[way].title : noFull}
                      aria-describedby={noFull === '' ? undefined : `${id}-full`}
                      disabled={noFull !== ''}
                      onClick={() => { openFaceFull('settings', way) }}
                    >
                      {FULL_WAYS[way].label}
                    </button>
                  ))}
                </span>
              </div>
            )}
            {!inFull && noFull !== '' && <div className="cc-voice-hint" id={`${id}-full`}>{noFull}</div>}
          </Fold>
        )}
      </div>
    </div>
  )
}
