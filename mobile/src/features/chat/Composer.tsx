// The chat's composer (web chat/Composer.tsx): the box, the files waiting in it,
// the + menu, the model and effort chips, the mic, and one round button that is
// Send, Stop, Queue, Steer, Resume or Voice depending on what's going on. Sending
// while a reply is running queues the message or steers the reply (T3 Code's
// follow-ups, Settings → Chat), files and all; a long press does the other. If
// it can't go, it all goes back in the box.
//
// Typing "/" or "$" anywhere opens the skills menu above the box (mentions.ts);
// a cited skill is tinted in the text, as the web marks it. In a chat not started
// yet, `$` first offers where it goes, as on the web (lib/chat/destinations.ts and
// destinationRows.ts, the web's files byte for byte): Home, a project or folder,
// a task, a ghost chat, a model, Pin it, a snooze time, and for a name no place
// has, "New folder …", which asks before anything is made. Task mode, the
// browser and computer use are no longer switches: every run may use them and
// the agent decides, so a message is always sent as mode 'chat'.
import React, { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState, useEffect, useSyncExternalStore } from 'react'
import { ActivityIndicator, Keyboard, Platform, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native'
import Animated, { FadeIn, FadeOut, useAnimatedStyle, withTiming } from 'react-native-reanimated'
import { MenuView, type MenuAction } from '@react-native-menu/menu'
import { GlassView, isGlassEffectAPIAvailable } from 'expo-glass-effect'
import * as ImagePicker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import { deleteUpload } from '../../lib/chat/api'
import { insertMention, mentionAtCaret, splitMentions } from '../../lib/chat/mentions'
import { ghostDestinations, rankDestinations, stripToken, type Destination } from '../../lib/chat/destinations'
import { cleanFolderName, destDesc, destGroup, destTitle, folderPick, folderQuestion, menuRows, placeHeldBy, sameNamed, stays, type NewFolder } from '../../lib/chat/destinationRows'
import { ensureModels, useChat } from '../../lib/chat/store'
import { chatSnoozePresets } from '../snooze/options'
import { useWorkTasksWhile } from '../work/state'
import { ProjectIcon } from './ThreadIcon'
import type { Attachment, ChatMode, DraftAttachment, ModelRow, Project, ProviderRow } from '../../lib/chat/types'
import type { Answering } from './QuestionsPanel'
import { getChatCommands, subscribeChatCommands, type ChatCommand } from '../../lib/studio'
import { pushError } from '../../lib/toast'
import { Hi } from '../../lib/icons'
import { alpha, colors, fonts } from '../../theme'
import { T } from '../../ui/Text'
import { Press } from '../../ui/kit'
import { impact, tap } from '../../ui/haptics'
import { AttachmentChip, useMentionSet } from './Message'
import { uploadLocalFile, type LocalFile } from './upload'
import { useDictation } from './dictation'
import { ProviderLogo, TI, vc } from './ui'
import {
  IconArrowUp, IconPlayerStopFilled, IconPlus, IconMicrophone, IconWaveSine, IconX, IconCheck, IconCornerUpRight, IconPuzzle,
  IconPlaylistAdd, IconPlayerPlayFilled, IconHome, IconFolder, IconFolderPlus, IconChecklist, IconTable, IconGhost2, IconGhostOff,
  IconPinned, IconZzz,
} from './icons'
import { holdReload } from '../../shell/otaUpdates'

export interface ComposerHandle {
  /** An upload that already exists (Search's "Add to chat"). */
  addAttachment: (a: Attachment) => void
  /**
   * Put uploads in the box in place of what is there (a queued message being edited, a draft opened).
   * Those `own` says are the draft's alone are deleted when removed, as a fresh upload is.
   */
  setAttachments: (list: Attachment[], own?: (a: Attachment) => boolean, keepPending?: boolean) => void
  focus: () => void
  /** Start the mic: voice mode falls back to this when the bridge has no realtime voice. */
  dictate: () => void
}

export type FollowUp = 'queue' | 'steer'
export interface FollowUpPayload { text: string; attachments: Attachment[] }

export interface ComposerProps {
  value: string
  onChange: (v: string) => void
  /**
   * The box's finished uploads changed, or how many are still uploading or failed
   * (not on mounting): they belong to the open draft (lib/chat/drafts.ts).
   */
  onAttachmentsChange?: (attachments: Attachment[], unfinished: number) => void
  onSend: (payload: { text: string; attachments: Attachment[]; mode: ChatMode }) => void
  onStop: () => void
  /**
   * A message while the reply is still running (T3 Code's follow-ups): it waits
   * its turn (`onQueue`) or the agent takes it in mid-turn (`onSteer`). The
   * button does `followUp`, a long press the other. Resolves false when it could
   * not be sent, and the words and files go back in the box.
   */
  onSteer?: (p: FollowUpPayload) => Promise<boolean> | boolean
  onQueue?: (p: FollowUpPayload) => Promise<boolean> | boolean
  followUp?: FollowUp
  /** A queued message is in the box being edited: sending saves it. */
  queueEdit?: { onSave: (p: FollowUpPayload) => Promise<boolean> | boolean }
  /** The queue is held (the last reply was stopped or failed): an empty box offers Resume. */
  onResume?: () => void
  /** Attached to the box's top edge: the queued messages (QueuedMessages.tsx). */
  above?: React.ReactNode
  onVoice?: () => void
  busy: boolean
  placeholder?: string
  /** Instead of the steer or queue hint: what a message does right now (declines a waiting approval). */
  busyPlaceholder?: string
  /** Temporary chats don't offer skills, as on the web. */
  allowCommands?: boolean
  maxUploadBytes?: number
  leftSlot?: React.ReactNode
  /** Before the mic: how full the context is and the Compact chip (ContextMeter.tsx). */
  rightSlot?: React.ReactNode
  /** The next send compacts the idle chat first (T3's Compact idle threads): Send says so. */
  compacting?: boolean
  /** Tells the chat the box grew, so the list keeps its last message above it. */
  onFocus?: () => void
  /** The agent's questions are open (QuestionsPanel.tsx): the box is the typed answer. */
  answering?: Answering
  /**
   * A chat not started yet (web Composer's `destinations`): `$` also offers where it
   * goes and the task it is for. Picking one takes the `$…` out of the words and
   * hands them over, since they move to the new place's draft.
   */
  destinations?: {
    projectId: string | null
    taskId: string | null
    /** A new folder's pick resolves once it is made (true) or refused (false: the question stays). */
    onPick: (d: Destination, text: string, caret: number, token?: string) => Promise<boolean> | void
    /** `$opus`: start on this model (the model chip shows it). */
    onModel?: (d: Extract<Destination, { kind: 'model' }>) => void
    /** `$pin`, `$snooze`: how the chat starts, sent with its first message. */
    onStartOption?: (d: Extract<Destination, { kind: 'pin' | 'snooze' }>) => void
    /** Pinned by `$pin` already. */
    pinned?: boolean
    /** The draft on screen: a question about another draft's words is dropped. */
    draftKey?: string
  }
  /**
   * A ghost chat. Its `/` and `$` menus are off (`allowCommands` false) but for one
   * row, the way out: `$regular`, `$back`, `$keep`. Not started yet, it goes through
   * `destinations.onPick`; started, `onKeep`.
   */
  ghost?: { started: boolean; onKeep?: () => void }
}

type MenuItem = { kind: 'dest'; d: Destination } | { kind: 'cmd'; c: ChatCommand }
const itemKey = (it: MenuItem) => (it.kind === 'dest' ? it.d.key : it.c.cmd)
const itemGroup = (it: MenuItem) => (it.kind === 'dest' ? destGroup(it.d) : it.c.kind === 'agent' ? 'Your agent skills' : 'Totem skills')
const NO_PROVIDERS: ProviderRow[] = []
const NO_CATALOGS: Record<string, ModelRow[]> = {}

function DestIcon({ d }: { d: Destination }) {
  if (d.kind === 'home') return <TI icon={IconHome} size={17} />
  if (d.kind === 'ghost') return <TI icon={IconGhost2} size={17} />
  if (d.kind === 'leave-ghost') return <TI icon={IconGhostOff} size={17} />
  if (d.kind === 'new-folder') return <TI icon={IconFolderPlus} size={17} />
  if (d.kind === 'model') return <ProviderLogo driver={d.provider.driver} name={d.provider.name} size={17} />
  if (d.kind === 'pin') return <TI icon={IconPinned} size={17} />
  if (d.kind === 'snooze') return <TI icon={IconZzz} size={17} />
  if (d.kind === 'project') return d.project.icon || d.project.imageUrl ? <ProjectIcon p={d.project} size={17} /> : <TI icon={IconFolder} size={17} />
  if (d.kind === 'task') return <TI icon={d.task.kind === 'sheet' ? IconTable : IconChecklist} size={17} />
  return <TI icon={IconChecklist} size={17} />
}

/**
 * A picked "New folder …" row (web NewFolderConfirm.tsx): in place of the menu, the
 * question naming what will be made and where, the name still editable for a typo,
 * Cancel and Create (Start there for a name a place there already has). Return creates.
 */
function NewFolderQuestion({ d, name, onName, existing, busy = false, held, onCreate, onCancel }: {
  d: NewFolder
  name: string
  onName: (name: string) => void
  existing?: Project
  /** Create is under way: the name and Cancel hold still until the folder lands or is refused. */
  busy?: boolean
  held: string
  onCreate: () => void
  onCancel: () => void
}) {
  const { question, action, label, ready } = folderQuestion(d, name, existing, held)
  return (
    <View style={st.ask} accessibilityRole="none" accessibilityLabel={question}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={st.cmdIcon}><TI icon={IconFolderPlus} size={17} /></View>
        <T size={14.5} weight={500} style={{ flex: 1 }} accessibilityRole="header">{question}</T>
      </View>
      <TextInput
        value={name}
        onChangeText={onName}
        editable={!busy}
        autoFocus
        selectTextOnFocus
        maxLength={80}
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="done"
        submitBehavior="submit"
        onSubmitEditing={() => { if (ready) onCreate() }}
        keyboardAppearance="dark"
        selectionColor={colors.accent}
        placeholder={label}
        placeholderTextColor={vc.faint}
        style={st.askName}
        accessibilityLabel={label}
      />
      <View style={st.askRow}>
        {held ? <T size={12.5} color={vc.faint} style={{ flex: 1 }}>{held}</T> : <View style={{ flex: 1 }} />}
        <Press style={[st.askBtn, busy && { opacity: 0.45 }]} disabled={busy} onPress={() => { tap(); onCancel() }} accessibilityLabel="Cancel" accessibilityState={{ disabled: busy }}><T size={14} weight={500} color={vc.soft}>Cancel</T></Press>
        <Press style={[st.askBtn, st.askGo, !ready && st.sendOff]} disabled={!ready} onPress={() => { impact(); onCreate() }} accessibilityLabel={action} accessibilityState={{ disabled: !ready }}>
          <T size={14} weight={600} color={ready ? '#0f1115' : colors.muted}>{action}</T>
        </Press>
      </View>
    </View>
  )
}

type Draft = DraftAttachment & { progress?: number; localUri?: string }

/**
 * The menu for a `/` or `$` token: Totem's skills with that prefix, then (for `/`)
 * the owner's agent skills. Names that start with the term come first.
 */
function rankCommands(catalog: ChatCommand[], prefix: string, term: string, alone: boolean) {
  const score = (c: ChatCommand) => {
    const name = c.cmd.slice(1)
    if (name.startsWith(term)) return 0
    if (name.includes(term) || c.title.toLowerCase().includes(term)) return 1
    return -1
  }
  const pick = (list: ChatCommand[]) => list
    .map((c) => ({ c, s: score(c) })).filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s).map((x) => x.c)
  const own = pick(catalog.filter((c) => c.kind !== 'agent' && c.cmd.startsWith(prefix) && (alone || c.mode !== 'fill')))
  const agent = prefix === '/' ? pick(catalog.filter((c) => c.kind === 'agent')) : []
  return [...own, ...agent].slice(0, 40)
}

const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  const { value, onChange, onAttachmentsChange, onSend, onStop, onSteer, onQueue, followUp = 'queue', queueEdit, onResume, above, onVoice, busy, busyPlaceholder, placeholder: idlePlaceholder = 'Ask Totem anything', allowCommands = true, maxUploadBytes = 25 * 1024 * 1024, leftSlot, rightSlot, compacting, onFocus, answering, destinations, ghost } = props
  const input = useRef<TextInput>(null)
  const { height } = useWindowDimensions()
  const [drafts, setDrafts] = useState<Draft[]>([])
  const selection = useRef({ start: value.length, end: value.length })
  // Where the caret is, so "/" opens the skills menu mid-sentence, not only at the start.
  const [caret, setCaret] = useState(value.length)
  // The token whose menu was closed (its start), so it stays closed while he types on.
  const [dismissed, setDismissed] = useState<number | null>(null)
  const valueRef = useRef(value)
  valueRef.current = value

  // Dictated words go in where the cursor was, with a space if they need one.
  const dictation = useDictation(useCallback((text: string) => {
    const v = valueRef.current
    const { start, end } = selection.current
    const s = Math.min(start, v.length)
    const before = v.slice(0, s)
    const joiner = before && !/\s$/.test(before) ? ' ' : ''
    onChange(before + joiner + text + v.slice(Math.min(end, v.length)))
    requestAnimationFrame(() => input.current?.focus())
  }, [onChange]))
  const [, tick] = useState(0)
  useEffect(() => {
    if (dictation.state?.state !== 'recording') return
    const t = setInterval(() => tick((n) => n + 1), 500)
    return () => clearInterval(t)
  }, [dictation.state?.state])

  const upload = useCallback((f: LocalFile) => {
    if (f.size && f.size > maxUploadBytes) { pushError(`${f.name} is larger than ${Math.round(maxUploadBytes / 1e6)} MB`); return }
    const key = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const isImage = /^image\//.test(f.mime)
    setDrafts((d) => [...d, { key, name: f.name, mime: f.mime || 'application/octet-stream', size: f.size || 0, kind: isImage ? 'image' : 'file', localUri: isImage ? f.uri : undefined, status: 'uploading', progress: 0 }])
    uploadLocalFile(f, { onProgress: (p) => setDrafts((d) => d.map((x) => (x.key === key ? { ...x, progress: p } : x))) })
      .then((uploaded) => setDrafts((d) => d.map((x) => (x.key === key ? { ...x, status: 'ready', uploaded, size: uploaded.size || x.size } : x))))
      .catch((e) => {
        setDrafts((d) => d.map((x) => (x.key === key ? { ...x, status: 'error', error: e.message } : x)))
        pushError(e.message)
      })
  }, [maxUploadBytes])

  const addAttachment = useCallback((a: Attachment, own = false) => {
    setDrafts((d) => (d.some((x) => x.uploaded?.id === a.id) ? d : [...d, {
      key: `${own ? 'own' : 'ctx'}-${a.id}`, name: a.name, mime: a.mime, size: a.size, kind: a.kind, textPreview: a.preview, status: 'ready', uploaded: a,
    }]))
  }, [])

  const setAttachments = useCallback((list: Attachment[], own?: (a: Attachment) => boolean, keepPending = false) => {
    setDrafts((d) => keepPending ? d.filter((x) => x.status !== 'ready') : [])
    list.forEach((a) => addAttachment(a, !!own?.(a)))
  }, [addAttachment])

  useImperativeHandle(ref, () => ({ addAttachment: (a: Attachment) => addAttachment(a), setAttachments, focus: () => input.current?.focus(), dictate: () => { void dictation.start() } }), [addAttachment, setAttachments, dictation])

  function removeDraft(key: string) {
    tap()
    setDrafts((d) => {
      const gone = d.find((x) => x.key === key)
      // One that was already an upload (Search's, a queued message's) may still be in use there.
      if (gone?.uploaded && !gone.key.startsWith('ctx-')) deleteUpload(gone.uploaded.id)
      return d.filter((x) => x.key !== key)
    })
  }

  // --- the + menu: photos, camera, files, and skills -----------------------------
  async function pickPhotos() {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 10, quality: 0.85 })
    if (r.canceled) return
    for (const a of r.assets) upload({ uri: a.uri, name: a.fileName || `photo-${Date.now()}.jpg`, mime: a.mimeType || 'image/jpeg', size: a.fileSize })
  }
  async function takePhoto() {
    const perm = await ImagePicker.requestCameraPermissionsAsync()
    if (!perm.granted) { pushError('Camera access is off. Turn it on in Settings → Totem.'); return }
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 })
    if (r.canceled) return
    const a = r.assets[0]
    upload({ uri: a.uri, name: a.fileName || `photo-${Date.now()}.jpg`, mime: a.mimeType || 'image/jpeg', size: a.fileSize })
  }
  async function pickFiles() {
    const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
    if (r.canceled) return
    for (const a of r.assets) upload({ uri: a.uri, name: a.name, mime: a.mimeType || 'application/octet-stream', size: a.size })
  }
  // --- skills ("/" or "$" anywhere) -------------------------------------------------
  // Picking a skill puts `/name` in the message where he typed it, so he can say
  // what to use it on; the bridge sends the skill's instructions with his words.
  // A message that is only a Totem command still runs that skill on its own.
  const catalog = useSyncExternalStore(subscribeChatCommands, getChatCommands, getChatCommands)
  const known = useMentionSet()
  // A ghost chat reads only `$`, for its way out (no skills, no places).
  const ghostOnly = !allowCommands && !!ghost
  const rawToken = (allowCommands || ghostOnly) && !dictation.state ? mentionAtCaret(value, Math.min(caret, value.length)) : null
  const token = rawToken && (!ghostOnly || rawToken.prefix === '$') ? rawToken : null
  const query = token && token.start !== dismissed ? token : null
  // Only the token in an otherwise empty box can take a fill-mode skill's prefix.
  const alone = !!query && query.start === 0 && !value.slice(query.end).trim()
  const matches = useMemo(() => (query && !ghostOnly ? rankCommands(catalog, query.prefix, query.term, alone) : []), [catalog, query?.prefix, query?.term, alone, ghostOnly]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!token) setDismissed(null) }, [token?.start]) // eslint-disable-line react-hooks/exhaustive-deps

  // `$` in a chat not started yet: where it goes and which task it is for, before the `$` skills (web Composer).
  const dollar = !!query && query.prefix === '$' && !!destinations && !ghostOnly
  const projects = useChat((s) => s.projects)
  const providers = useChat((s) => s.providers) || NO_PROVIDERS
  const catalogs = useChat((s) => s.models) || NO_CATALOGS
  // The tasks, only while the `$` menu is open (read once then, if no screen has yet): a
  // started chat's composer never re-renders for the task board.
  const { tasks: workTasks, sheetName } = useWorkTasksWhile(dollar)
  const wantModels = dollar && !!destinations?.onModel && query!.term.length >= 2
  // Every account's models, so `$opus` finds a model on any of them (the picker loads them the same way).
  useEffect(() => { if (wantModels) for (const p of providers) ensureModels(p.id) }, [wantModels, providers])
  const accounts = useMemo(() => providers.map((provider) => ({ provider, models: catalogs[provider.id] || [] })), [providers, catalogs])
  const places = useMemo(() => (ghostOnly && query?.prefix === '$'
    ? ghostDestinations(query.term, ghost!.started)
    : dollar && destinations
    ? rankDestinations({
      projects, tasks: workTasks, projectId: destinations.projectId, taskId: destinations.taskId,
      models: destinations.onModel ? accounts : [], startOptions: !!destinations.onStartOption, pinned: destinations.pinned,
      snoozePresets: chatSnoozePresets(),
    }, query!.term, value.slice(query!.start + 1, query!.end))
      // `$task`'s task line is the web's alone so far: the app offers no New task row.
      .filter((d) => d.kind !== 'new-task')
    : []), [value, ghostOnly, dollar, query?.prefix, query?.term, query?.start, query?.end, ghost?.started, projects, workTasks, accounts, destinations?.projectId, destinations?.taskId, destinations?.pinned, !!destinations?.onModel, !!destinations?.onStartOption]) // eslint-disable-line react-hooks/exhaustive-deps
  const items: MenuItem[] = menuRows(places, matches, query?.term ?? '')
  const here = destinations?.projectId ? projects.find((p) => p.id === destinations.projectId) : undefined

  // A "New folder …" row picked from `$`: it asks first, with the token's place, the words it was picked over and the draft they are.
  const [confirming, setConfirming] = useState<null | { d: NewFolder; name: string; start: number; end: number; value: string; draftKey?: string }>(null)
  const [creating, setCreating] = useState(false)
  // Only while the same words are in the same draft: typing on, or another draft, drops the question.
  const asking = confirming && confirming.value === value && destinations && confirming.draftKey === destinations.draftKey ? confirming : null
  useEffect(() => { if (confirming && !asking) setConfirming(null) }, [confirming, asking])
  const existing = asking ? sameNamed(projects, asking.d, asking.name) : undefined

  function placeCaret(next: string, pos: number) {
    onChange(next)
    setCaret(pos)
    selection.current = { start: pos, end: pos }
    requestAnimationFrame(() => { input.current?.focus(); (input.current as any)?.setSelection?.(pos, pos) })
  }

  function chooseCommand(c: ChatCommand) {
    if (!query) return
    tap()
    if (c.mode === 'fill' && alone) { placeCaret(c.text, c.text.length); return }
    const { value: next, caret: pos } = insertMention(value, query.start, query.end, c.cmd)
    placeCaret(next, pos)
  }

  function chooseItem(it: MenuItem) {
    if (it.kind === 'cmd') { chooseCommand(it.c); return }
    if (!query) return
    // Only a move waits for uploads: a model, pin, snooze or Keep leaves the files where they are.
    if (placeHeld && !stays(it.d)) return
    tap()
    const { value: next, caret: pos } = stripToken(value, query.start, query.end)
    if (it.d.kind === 'leave-ghost' && it.d.started) {
      setDismissed(null)
      placeCaret(next, pos)
      ghost?.onKeep?.()
      return
    }
    if (!destinations) return
    // A new folder asks first, so a typo makes nothing: the menu becomes the question.
    if (it.d.kind === 'new-folder') { setConfirming({ d: it.d, name: it.d.name, start: query.start, end: query.end, value, draftKey: destinations.draftKey }); return }
    setDismissed(null)
    // These change how the chat starts, not where: the words stay in this draft.
    if (it.d.kind === 'model') { placeCaret(next, pos); destinations.onModel?.(it.d); return }
    if (it.d.kind === 'pin' || it.d.kind === 'snooze') { placeCaret(next, pos); destinations.onStartOption?.(it.d); return }
    destinations.onPick(it.d, next, pos)
  }

  /** Create: only now is the folder made (or, named like a place that is there, that place picked) and the chat moved. */
  async function createFolder() {
    if (!asking || !destinations || placeHeld || creating) return
    const picked = folderPick(projects, asking.d, asking.name)
    if (!picked) return
    const { value: next, caret: pos } = stripToken(value, asking.start, asking.end)
    const made = destinations.onPick(picked, next, pos, value.slice(asking.start, asking.end))
    if (made) {
      // The folder is being made: the question waits, saying so; refused, it stays to try again or Cancel.
      setCreating(true)
      let ok = false
      try { ok = await made } finally { setCreating(false) }
      if (!ok) return
    }
    setConfirming(null)
    setDismissed(null)
  }


  /** Cancel: nothing made, the `$…` left as typed and the caret back on it, so the menu offers it again. */
  function cancelFolder() {
    // Once Create is under way the folder is being made; the question goes when it lands.
    if (creating) return
    const at = asking?.end ?? value.length
    setConfirming(null)
    setDismissed(null)
    setCaret(at)
    selection.current = { start: at, end: at }
    requestAnimationFrame(() => { input.current?.focus(); (input.current as any)?.setSelection?.(at, at) })
  }

  function startMention(prefix: '/' | '$' = '/') {
    const sep = value && !/\s$/.test(value) ? ' ' : ''
    const next = `${value}${sep}${prefix}`
    setDismissed(null)
    placeCaret(next, next.length)
  }

  // SF Symbols for every row: the native menu draws them at the system's weight.
  const plusActions: MenuAction[] = [
    { id: 'photos', title: 'Photo library', image: 'photo.on.rectangle' },
    { id: 'camera', title: 'Take a photo', image: 'camera' },
    { id: 'files', title: 'Add files', image: 'paperclip' },
    ...(allowCommands && (catalog.length || destinations) ? [{
      id: 'skills', title: '', displayInline: true, subactions: [
        ...(catalog.length ? [{ id: 'skill', title: 'Use a skill', subtitle: 'Or type / anywhere in the message', image: 'sparkles' }] : []),
        ...(destinations ? [{ id: 'place', title: 'Put it in a folder or task', subtitle: 'Or type $ anywhere in the message', image: 'folder' }] : []),
      ],
    }] : []),
  ]
  function onPlus(id: string) {
    tap()
    if (id === 'photos') pickPhotos().catch((e) => pushError(e.message))
    else if (id === 'camera') takePhoto().catch((e) => pushError(e.message))
    else if (id === 'files') pickFiles().catch((e) => pushError(e.message))
    else if (id === 'skill') startMention()
    else if (id === 'place') startMention('$')
  }

  // --- sending ------------------------------------------------------------------
  const uploading = drafts.some((d) => d.status === 'uploading')
  const failed = drafts.some((d) => d.status === 'error')
  const ready = drafts.filter((d) => d.status === 'ready' && d.uploaded).map((d) => d.uploaded!)
  // A pick that moves the draft waits for its files (web Composer's placeHeld).
  const placeHeld = placeHeldBy(uploading, failed)
  const unfinished = drafts.length - ready.length
  // Files still uploading (or failed) live only here: they hold off an over-the-air reload (shell/otaUpdates.tsx).
  const pendingFiles = unfinished > 0
  useEffect(() => (pendingFiles ? holdReload() : undefined), [pendingFiles])
  const trayState = `${ready.map((a) => a.id).join(',')}|${unfinished}`
  const reported = useRef(trayState)
  useEffect(() => {
    if (reported.current === trayState) return
    reported.current = trayState
    onAttachmentsChange?.(ready, unfinished)
  }, [trayState]) // eslint-disable-line react-hooks/exhaustive-deps
  const hasContent = value.trim().length > 0 || drafts.length > 0
  const sendable = !uploading && !failed && (value.trim().length > 0 || ready.length > 0)
  const canSend = !busy && sendable
  // While a reply runs, a message waits its turn or steers it (T3 Code). The
  // button does the chosen one, a long press the other; with one on offer, that one.
  const followUps = busy && !!(onQueue || onSteer)
  const actionFor = (alternate: boolean): FollowUp => {
    if (!onSteer) return 'queue'
    if (!onQueue) return 'steer'
    return alternate ? (followUp === 'queue' ? 'steer' : 'queue') : followUp
  }
  const action = actionFor(false)
  const placeholder = answering ? answering.placeholder
    : followUps ? busyPlaceholder || (action === 'steer' ? 'Steer this reply: add context or change course' : 'Queue a message for when this reply finishes')
    : idlePlaceholder
  const handing = useRef(false)

  /** Empty the box into a follow-up (or a queued edit); put it all back if that fails. */
  async function hand(fn: (p: FollowUpPayload) => Promise<boolean> | boolean) {
    if (!sendable || handing.current) return
    handing.current = true
    impact()
    const text = value.trim()
    const attachments = ready
    const kept = drafts
    onChange('')
    setDrafts([])
    Keyboard.dismiss()
    try {
      if (await fn({ text, attachments })) return
      // Not sent: give it back, unless he has started on something else.
      if (!valueRef.current.trim()) onChange(text)
      setDrafts((d) => (d.length ? d : kept))
    } finally {
      handing.current = false
    }
  }

  function followUpNow(alternate: boolean) {
    const fn = actionFor(alternate) === 'queue' ? onQueue : onSteer
    if (fn) void hand(fn)
  }

  function send() {
    if (queueEdit) { void hand(queueEdit.onSave); return }
    if (!canSend) return
    impact()
    onSend({ text: value.trim(), attachments: ready, mode: 'chat' })
    setDrafts([])
    // Sent: put the keyboard away so the reply has the screen, as ChatGPT does.
    Keyboard.dismiss()
  }

  const d = dictation.state
  const secs = d ? Math.floor((Date.now() - d.startedAt) / 1000) : 0
  const showVoice = !!onVoice && !busy && !value.trim() && !drafts.length && !d && !onResume
  const dot = useAnimatedStyle(() => ({ transform: [{ scale: withTiming(1 + Math.min((d?.level || 0) * 6, 0.8), { duration: 90 }) }] }), [d?.level])

  // The cited skills, tinted inside the box. iOS takes styled runs as the input's
  // children; react-native-web can't, so the preview keeps plain text.
  const marked = Platform.OS !== 'web' && known.size > 0 && /[/$]/.test(value)
  const runs = marked ? splitMentions(value, known) : null

  return (
    <View>
    {asking ? (
      <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(100)} style={st.cmdMenu}>
        <NewFolderQuestion d={asking.d} name={asking.name} onName={(name) => setConfirming((c) => (c ? { ...c, name } : c))}
          existing={existing} busy={creating} held={creating ? `Creating “${cleanFolderName(asking.name)}”…` : placeHeld} onCreate={() => { void createFolder() }} onCancel={cancelFolder} />
      </Animated.View>
    ) : items.length > 0 ? (
      <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(100)} style={st.cmdMenu}>
        <ScrollView keyboardShouldPersistTaps="always" style={{ maxHeight: Math.min(300, Math.round(height * 0.32)) }} contentContainerStyle={{ padding: 6 }}>
          {items.map((it, i) => {
            const group = itemGroup(it)
            const prev = i > 0 ? itemGroup(items[i - 1]) : ''
            const held = it.kind === 'dest' && !stays(it.d) && !!placeHeld
            return (
              <React.Fragment key={itemKey(it)}>
                {group !== prev ? <T size={12} color={vc.faint} style={{ paddingTop: i ? 10 : 4, paddingBottom: 4, paddingHorizontal: 10 }}>{group}</T> : null}
                {it.kind === 'dest' ? (
                  <Press style={[st.cmd, held && { opacity: 0.5 }]} onPress={() => chooseItem(it)} accessibilityLabel={`${destTitle(it.d)}: ${(held && placeHeld) || destDesc(it.d, { sheetName, here, forTask: !!destinations?.taskId })}`} accessibilityState={{ disabled: held }}>
                    <View style={st.cmdIcon}><DestIcon d={it.d} /></View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <T size={14.5} numberOfLines={1}>{destTitle(it.d)}</T>
                      <T size={12.5} color={vc.faint} numberOfLines={2}>{(held && placeHeld) || destDesc(it.d, { sheetName, here, forTask: !!destinations?.taskId })}</T>
                    </View>
                  </Press>
                ) : (
                  <Press style={st.cmd} onPress={() => chooseItem(it)} accessibilityLabel={`${it.c.cmd}: ${it.c.desc}`}>
                    <View style={st.cmdIcon}>{it.c.kind === 'agent' || !it.c.icon ? <TI icon={IconPuzzle} size={17} /> : <Hi icon={it.c.icon} size={17} color={vc.soft} />}</View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                        <T size={14} style={{ fontFamily: fonts.mono }} numberOfLines={1}>{it.c.cmd}</T>
                        {it.c.source ? <T size={11} color={vc.faint}>{it.c.source}</T> : null}
                      </View>
                      <T size={12.5} color={vc.faint} numberOfLines={1}>{it.c.desc}</T>
                    </View>
                  </Press>
                )}
              </React.Fragment>
            )
          })}
        </ScrollView>
        <Press style={st.cmdClose} hitSlop={8} onPress={() => { tap(); setDismissed(query!.start) }} accessibilityLabel={dollar ? 'Close the menu' : 'Close the skills menu'}>
          <TI icon={IconX} size={14} color={vc.faint} />
        </Press>
      </Animated.View>
    ) : null}
    {above}
    <Box>
      {drafts.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.tray} style={{ flexGrow: 0 }}>
          {drafts.map((x) => (
            <AttachmentChip
              key={x.key}
              a={{ name: x.name, kind: x.kind, mime: x.mime, size: x.size, localUri: x.localUri, url: x.uploaded?.url, preview: x.textPreview }}
              status={x.status}
              progress={x.progress}
              onRemove={() => removeDraft(x.key)}
            />
          ))}
        </ScrollView>
      ) : null}
      {d ? (
        <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(100)} style={st.dictation}>
          <Animated.View style={[st.recDot, dot]} />
          <T size={15} color={vc.soft} style={{ fontVariant: ['tabular-nums'] }}>
            {d.state === 'recording' ? `Listening · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : 'Transcribing…'}
          </T>
        </Animated.View>
      ) : (
        <TextInput
          ref={input}
          multiline
          {...(runs ? {} : { value })}
          onChangeText={(v) => { onChange(v); if (v.length !== value.length) setCaret(selection.current.end + v.length - value.length) }}
          onSelectionChange={(e) => { selection.current = e.nativeEvent.selection; setCaret(e.nativeEvent.selection.end) }}
          // Back in the box, the question about a new folder goes (Cancel, or a tap on the words).
          onFocus={() => { if (confirming && !creating) setConfirming(null); onFocus?.() }}
          placeholder={placeholder}
          placeholderTextColor={vc.faint}
          keyboardAppearance="dark"
          selectionColor={colors.accent}
          // On a phone, Return is a newline and the button sends, as in every messaging app.
          returnKeyType="default"
          style={[st.input, { maxHeight: Math.round(height * 0.3) }]}
          accessibilityLabel="Message"
        >
          {runs ? runs.map((p, i) => (p.mention ? <Text key={i} style={st.mention}>{p.text}</Text> : <Text key={i}>{p.text}</Text>)) : null}
        </TextInput>
      )}
      <View style={st.bar}>
        <View style={st.left}>
          {!d ? (
            <MenuView style={{ flexShrink: 0 }} actions={plusActions} themeVariant="dark" onOpenMenu={tap} onPressAction={({ nativeEvent }) => onPlus(nativeEvent.event)}>
              <View style={st.iconBtn} accessibilityRole="button" accessibilityLabel="Add files and more">
                <TI icon={IconPlus} size={20} color={vc.soft} />
              </View>
            </MenuView>
          ) : null}
          {!d ? leftSlot : null}
        </View>
        <View style={st.right}>
          {d ? (
            <>
              <Press style={st.iconBtn} onPress={() => { tap(); dictation.cancel() }} accessibilityLabel="Cancel dictation"><TI icon={IconX} size={18} color={vc.soft} /></Press>
              <Press style={st.send} disabled={d.state !== 'recording'} onPress={() => { impact(); dictation.finish() }} accessibilityLabel="Finish dictation">
                {d.state === 'recording' ? <TI icon={IconCheck} size={18} color="#0f1115" stroke={2.25} /> : <ActivityIndicator size="small" color="#0f1115" />}
              </Press>
            </>
          ) : (
            <>
              {rightSlot}
              {!busy || followUps ? (
                <Press style={st.iconBtn} onPress={() => { tap(); dictation.start() }} accessibilityLabel="Dictate">
                  <TI icon={IconMicrophone} size={20} color={vc.soft} />
                </Press>
              ) : null}
              {answering ? (
                <>
                  {answering.onBack ? (
                    <Press style={st.textBtn} onPress={() => { tap(); answering.onBack!() }} accessibilityLabel="Previous question"><T size={13} weight={500} color={vc.soft}>Previous</T></Press>
                  ) : null}
                  {busy ? <Press style={st.iconBtn} onPress={() => { impact(); onStop() }} accessibilityLabel="Stop the reply"><TI icon={IconPlayerStopFilled} size={14} color={vc.soft} /></Press> : null}
                  <Press style={[st.answerBtn, !answering.canSubmit && st.sendOff]} disabled={!answering.canSubmit} onPress={() => { Keyboard.dismiss(); answering.onSubmit() }} accessibilityLabel={answering.submitLabel}>
                    {answering.submitting ? <ActivityIndicator size="small" color={colors.muted} /> : <T size={13} weight={600} color={answering.canSubmit ? '#0f1115' : colors.muted}>{answering.submitLabel}</T>}
                  </Press>
                </>
              ) : queueEdit ? (
                <Press style={[st.send, !sendable && st.sendOff]} onPress={send} disabled={!sendable} accessibilityLabel={uploading ? 'Waiting for uploads' : 'Update queued message'}>
                  {uploading ? <ActivityIndicator size="small" color={colors.muted} /> : <TI icon={IconCheck} size={18} color={sendable ? '#0f1115' : colors.muted} stroke={2.25} />}
                </Press>
              ) : followUps && hasContent ? (
                // T3 Code's follow-up button: what Settings → Chat chose, and the other on a long press.
                <Press style={[st.send, !sendable && st.sendOff]} onPress={() => followUpNow(false)} onLongPress={onQueue && onSteer ? () => followUpNow(true) : undefined} disabled={!sendable}
                  accessibilityLabel={uploading ? 'Waiting for uploads' : action === 'queue' ? 'Queue message' : 'Steer message'}
                  accessibilityHint={onQueue && onSteer ? `Long press to ${action === 'queue' ? 'steer' : 'queue'} instead` : undefined}>
                  {uploading ? <ActivityIndicator size="small" color={colors.muted} /> : <TI icon={action === 'queue' ? IconPlaylistAdd : IconCornerUpRight} size={18} color={sendable ? '#0f1115' : colors.muted} stroke={2.25} />}
                </Press>
              ) : busy ? (
                <Press style={st.send} onPress={() => { impact(); onStop() }} accessibilityLabel="Stop"><TI icon={IconPlayerStopFilled} size={14} color="#0f1115" /></Press>
              ) : onResume && !hasContent ? (
                <Press style={st.send} onPress={() => { impact(); onResume() }} accessibilityLabel="Resume thread"><TI icon={IconPlayerPlayFilled} size={16} color="#0f1115" /></Press>
              ) : showVoice ? (
                <Press style={st.send} onPress={() => { impact(); onVoice!() }} accessibilityLabel="Start voice"><TI icon={IconWaveSine} size={19} color="#0f1115" stroke={2} /></Press>
              ) : (
                <Press style={[st.send, !canSend && st.sendOff]} onPress={send} disabled={!canSend} accessibilityLabel={uploading ? 'Waiting for uploads' : compacting ? 'Compact and send' : 'Send'}>
                  {uploading ? <ActivityIndicator size="small" color={colors.muted} /> : <TI icon={IconArrowUp} size={18} color={canSend ? '#0f1115' : colors.muted} stroke={2.25} />}
                </Press>
              )}
            </>
          )}
        </View>
      </View>
    </Box>
    </View>
  )
})

export default Composer

// iOS 26's liquid glass, as T3 Code's composer: the chat's glow shows through,
// bent and blurred. Older iOS and the web preview keep the solid box.
const GLASS = Platform.OS === 'ios' && isGlassEffectAPIAvailable()

function Box({ children }: { children: React.ReactNode }) {
  if (!GLASS) return <View style={st.box}>{children}</View>
  return (
    <GlassView glassEffectStyle="clear" isInteractive tintColor="rgba(23,26,34,0.45)" colorScheme="dark" style={[st.box, st.glass]}>
      {children}
    </GlassView>
  )
}

const st = StyleSheet.create({
  box: {
    backgroundColor: vc.surface, borderWidth: 1, borderColor: vc.line, borderRadius: 24,
    paddingTop: 8, paddingRight: 8, paddingBottom: 6, paddingLeft: 10,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 14, shadowOffset: { width: 0, height: 8 },
  },
  glass: { backgroundColor: 'transparent', borderColor: 'rgba(255,255,255,0.09)' },
  tray: { gap: 10, paddingTop: 8, paddingBottom: 10, paddingHorizontal: 2 },
  input: {
    color: colors.text, fontSize: 16, lineHeight: 24, fontFamily: fonts[400],
    paddingTop: Platform.OS === 'ios' ? 8 : 6, paddingBottom: 4, paddingHorizontal: 6, minHeight: 36,
  },
  dictation: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 40, paddingHorizontal: 8 },
  recDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.red, shadowColor: colors.red, shadowOpacity: 0.4, shadowRadius: 4 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4, marginTop: 4 },
  left: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 1, minWidth: 0 },
  right: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0, justifyContent: 'flex-end' },
  iconBtn: { flexShrink: 0, width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  send: { flexShrink: 0, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.text },
  sendOff: { backgroundColor: '#3a3f4d' },
  answerBtn: { flexShrink: 0, height: 36, paddingHorizontal: 14, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.text },
  textBtn: { flexShrink: 0, height: 36, paddingHorizontal: 10, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  mention: { color: '#b7c9ff', backgroundColor: alpha(colors.accent, 0.24), fontFamily: fonts[500] },
  cmdMenu: {
    marginBottom: 8, backgroundColor: vc.menu, borderWidth: 1, borderColor: vc.line, borderRadius: 16,
    shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 24, shadowOffset: { width: 0, height: 12 },
  },
  cmd: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 50, paddingVertical: 7, paddingLeft: 10, paddingRight: 30, borderRadius: 10 },
  cmdIcon: { width: 32, height: 32, borderRadius: 8, backgroundColor: '#12141b', alignItems: 'center', justifyContent: 'center' },
  ask: { padding: 12, gap: 10 },
  askName: {
    color: colors.text, fontSize: 16, fontFamily: fonts[400], height: 40, paddingHorizontal: 12, borderRadius: 10,
    borderWidth: 1, borderColor: vc.line, backgroundColor: '#12141b',
  },
  askRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  askBtn: { height: 36, paddingHorizontal: 14, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  askGo: { backgroundColor: colors.text },
  cmdClose: { position: 'absolute', top: 8, right: 8, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: vc.raise },
})
