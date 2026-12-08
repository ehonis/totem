// The Chat (web components/ChatView.tsx, phone layout): ChatGPT's top bar (☰,
// the chat's title, the usage pill, temporary-chat ghost; new chat is in the
// drawer), the conversation, and the composer docked at the bottom riding the
// keyboard.
// Everything about a chat's data lives in lib/chat/store (one sync loop shared
// with the drawer); this screen only renders it and turns taps into store calls.
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, AppState, ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { router, useFocusEffect, useIsFocused, useNavigation } from 'expo-router'
import { MenuView } from '@react-native-menu/menu'
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated'
import {
  useChat, send, stop, steer, queueMessage, updateQueue, regenerate, editAndResend, setActive, setThreadModel, keepThread, threadChoice, draftFor, type DraftPick,
  threadTitle, providerById, loadCapabilities, retryUnsent, discardUnsent, loadProviders, ensureModels, getState,
  takeVoiceRequest, openProject, threadProject, projectById, setProjectContext, respondToApproval, loadThread, loadEarlier,
} from '../../lib/chat/store'
import { isLoaded } from '../../lib/chat/history'
import { contextVersion, subscribeContext, takeContext } from '../../lib/chat/pendingContext'
import { useViewing } from '../../lib/chat/onScreen'
import { startQueueEdit, type QueueEdit } from '../../lib/chat/queueEdit'
import { EFFORT_LABELS, settingsForPick, visibleModels } from '../../lib/chat/models'
import type { Destination } from '../../lib/chat/destinations'
import { isSnoozed, settledAt, shelfOf, wakeDescription, wokeAt } from '../../lib/chat/settle'
import { attentionOf } from '../../lib/chat/attention'
import type { ChatThread } from '../../lib/chat/types'
import type { Attachment, ChatMessage, ChatMode, ModelSettings, QueuedMessage } from '../../lib/chat/types'
import { useOwnerName } from '../../lib/useOwnerName'
import { AuthError, getSkills } from '../../lib/api'
import { setChatCommands } from '../../lib/studio'
import { pushError, pushToast } from '../../lib/toast'
import { pickSnoozePreset, snoozeDroppedMessage } from '../../lib/snooze/presets'
import { chatSnoozePresets } from '../snooze/options'
import { openDrawer } from '../../shell/nav'
import { openVoice, takeDictationHandoff } from '../voice/handoff'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Press } from '../../ui/kit'
import { impact, tap } from '../../ui/haptics'
import Composer, { type ComposerHandle, type FollowUpPayload } from './Composer'
import QueuedMessages from './QueuedMessages'
import { UserMessage, AssistantMessage } from './Message'
import { useQuestionFlow } from './QuestionsPanel'
import HandoffBar from './HandoffBar'
import { DockedUndo, showUndo } from '../work/undoDock'
import TaskStrip from '../work/TaskStrip'
import { pendingQuestions } from '../../lib/chat/questions'
import { DECLINE_PLACEHOLDER, pendingApproval } from '../../lib/chat/approvals'
import { ModelChip } from './ModelPicker'
import HandoffMark from './HandoffMark'
import ContextMeter, { CompactChip } from './ContextMeter'
import { compactBeforeSendTokens, contextSnapshot, isCompactionTurn, latestContext } from '../../lib/chat/context'
import { providerSwitches } from '../../lib/chat/handoff'
import { AccessControl, ThinkingControl, hintFor } from './controls'
import UsageChips from './UsageChips'
import { AgentsChip } from './AgentsPanel'
import RunningChats from './RunningChats'
import ChatFrame, { type ChatFrameHandle } from './ChatFrame'
import { ThreadIcon, ProjectIcon } from './ThreadIcon'
import ProjectHome from './ProjectHome'
import { threadMenu } from './threadMenu'
import { markRead, unsettleThread, wakeThread } from './threadOps'
import { useChatPresence } from './presence'
import { useChatDrafts, fileNames } from './useChatDrafts'
import { openedIsTemporary } from './appDrafts'
import { TI, vc } from './ui'
import { TotemRunButton } from '../totems/shared'
import { PageGlow } from '../../ui/PageGlow'
import { chatGlow } from '../../lib/chat/glow'
import { useSettings } from '../../lib/settings'
import { useLanding, useLandOn, useStill } from '../../ui/landing'
import { farIndex } from '../../lib/landing'
import { IconPinned, IconX, IconZzz, IconArrowDown, IconGhost2, IconMenu, IconFolder, IconFolderOff, IconMicrophone, IconSparkles, IconChevronDown, IconSettings, IconUsersGroup, IconUserPlus } from './icons'
import { VOICE_CHAT_NOTE, VOICE_CHAT_TITLE } from './voiceHandoff'
import { holdReload } from '../../shell/otaUpdates'

function greeting(name: string) {
  const h = new Date().getHours()
  const part = h < 5 ? 'Still up' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  return name ? `${part}, ${name}` : part
}

// Starters for an empty chat. Things Totem can actually do with what it's
// connected to; "fill" puts text in the box for him to finish.
const STARTERS: { text: string; fill?: boolean }[] = [
  { text: 'What’s on my plate today?' },
  { text: 'How am I doing on this week’s goals?' },
  { text: 'Plan my week around my calendar' },
  { text: 'Remind me to ', fill: true },
]


/** `$pin` and `$snooze` picked for a new chat's draft (`key`), sent with its first message. */
interface StartOptions { key: string; pinned?: boolean; snooze?: { id: string; until: number; when: string } }

export default function ChatScreen() {
  const glowOn = useSettings().chatGlow
  const insets = useSafeAreaInsets()
  const navigation = useNavigation()
  const focused = useIsFocused()
  const ownerName = useOwnerName()
  const threads = useChat((s) => s.threads)
  const runs = useChat((s) => s.runs)
  const activeId = useChat((s) => s.activeId)
  const caps = useChat((s) => s.caps)
  const providers = useChat((s) => s.providers)
  const models = useChat((s) => s.models)
  const loaded = useChat((s) => s.loaded)
  const page = useChat((s) => (s.activeId ? s.pages[s.activeId] : undefined))
  const retitling = useChat((s) => !!(s.activeId && s.retitling[s.activeId]))
  const autoSettleDays = useChat((s) => s.prefs.autoSettleDays ?? 3)
  // Opened from the Settled shelf, it stays settled while open; otherwise it keeps its place (settle.ts keptOpenId).
  const openedSettled = useChat((s) => s.openedSettled)
  // A chat waiting on him is never settled on its own (settle.ts settledAt's `waiting`).
  const handoffs = useChat((s) => s.handoffs)
  const scopeProject = useChat((s) => s.projects.find((p) => p.id === s.projectId))
  // A new chat started from a task (a task's page): linked to it on its first send.
  const draftTaskId = useChat((s) => (s.activeId ? null : s.draftTaskId))
  // Home's new chat offers the projects to start in, most recently used first.
  const allProjects = useChat((s) => s.projects)
  const startInProjects = useMemo(() => allProjects.filter((p) => !p.parentId).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6), [allProjects])
  // A temporary chat's draft opened from the drawer before this screen was first drawn starts it temporary.
  const [draftKind, setDraftKind] = useState<'regular' | 'temporary'>(() => (openedIsTemporary() ? 'temporary' : 'regular'))
  // A model picked for a new chat, for the place (project, folder or Home) it was picked in.
  const [draftPick, setDraftPick] = useState<DraftPick | null>(null)
  const [draftContextOff, setDraftContextOff] = useState(false)
  // `$pin` and `$snooze` picked for a new chat's draft (`key`), sent with its first message (web ChatView).
  const [startOpts, setStartOpts] = useState<StartOptions | null>(null)
  const [atEnd, setAtEnd] = useState(true)
  const composer = useRef<ComposerHandle>(null)
  const frame = useRef<ChatFrameHandle>(null)

  const active = (threads.find((t) => t.id === activeId) || null) as ChatThread | null
  // An id that isn't a thread (deleted, expired) is a new chat, once the bridge's list has arrived.
  useEffect(() => {
    if (loaded && activeId && !active && !runs[activeId]) setActive(null)
  }, [loaded, activeId, active, runs])

  // Finished replies push to the phone unless this chat is on screen,
  // and the running-chats pill leaves it out.
  useChatPresence(activeId, focused)
  useViewing('main', focused ? activeId : null)

  // The "/" skill menu is whatever skills the bridge has; refreshed when the app
  // comes back so a skill renamed on the web shows up here.
  useEffect(() => {
    const load = () => getSkills().then((p: any) => setChatCommands(p.skills || [], p.agentSkills || [])).catch((e) => { if (!(e instanceof AuthError)) console.warn('skills', e?.message) })
    load()
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') load() })
    return () => sub.remove()
  }, [])

  // Opening a chat that woke from a snooze is seeing it: the "Woke" mark goes.
  useEffect(() => { if (active && wokeAt(active, Date.now())) wakeThread(active.id) }, [activeId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Looking at a finished chat reads it, including a reply that lands while it's
  // open, but only while the app is in front of him. One he marked unread to
  // come back to stays unread until he replies or marks it read.
  const unread = !!(active?.needsReply && !active.keepUnread)
  useEffect(() => {
    if (!focused || !activeId || !unread) return
    const read = () => { if (AppState.currentState === 'active') markRead(activeId) }
    read()
    const sub = AppState.addEventListener('change', read)
    return () => sub.remove()
  }, [focused, activeId, unread])

  // Coming back to the screen: the Providers tab may have changed what's enabled.
  const wasFocused = useRef(focused)
  useEffect(() => {
    if (focused && !wasFocused.current) { loadProviders(); loadCapabilities() }
    wasFocused.current = focused
  }, [focused])

  // The voice button from anywhere: a fresh chat with voice mode over it. And
  // voice mode that couldn't run (no realtime on the bridge) hands back here to
  // dictate instead, saying why.
  useFocusEffect(useCallback(() => {
    if (takeVoiceRequest()) {
      setDraftKind('regular')
      const t = setTimeout(() => openVoice({ threadId: null, kind: 'regular' }), 50)
      return () => clearTimeout(t)
    }
    const why = takeDictationHandoff()
    if (!why) return
    const t = setTimeout(() => {
      composer.current?.dictate()
      pushToast(`${why} Dictating instead: talk, then tap ✓.`, 'error', { duration: 5000 })
    }, 350)
    return () => clearTimeout(t)
  }, []))

  // Search's "Add to chat": results waiting for the composer, as attachment chips.
  const pendingContext = useSyncExternalStore(subscribeContext, contextVersion, contextVersion)
  useEffect(() => {
    if (!focused) return
    const items = takeContext()
    if (!items.length) return
    requestAnimationFrame(() => { items.forEach((a) => composer.current?.addAttachment(a)); composer.current?.focus() })
  }, [focused, pendingContext])

  const busy = activeId ? !!runs[activeId] : false
  const run = activeId ? runs[activeId] : undefined
  const project = active ? threadProject(active) : scopeProject
  const parentProject = project?.parentId ? projectById(project.parentId) : undefined
  const contextOff = active ? !!active.projectContextOff : draftContextOff
  // A task's chat is kept like any project's: never a temporary one, whatever the draft was set to.
  const kind: 'regular' | 'temporary' = project || (!active && draftTaskId) ? 'regular' : active ? (active.kind === 'temporary' ? 'temporary' : 'regular') : draftKind
  const temporary = kind === 'temporary'
  // The Voice chat (spoken transcripts, written only by the bridge) has no composer,
  // and a chat a voice hand-off started stays Supervised on Claude (docs/home.md → Voice).
  const voiceChat = active?.kind === 'voice'
  const voiceHandoff = active?.origin === 'voice'
  // A queued message being edited in the composer, its words and files. The chat's
  // draft waits in the store meanwhile and is back in the box once the edit ends.
  const [queueEdit, setQueueEdit] = useState<QueueEdit | null>(null)
  const editing = !!queueEdit && queueEdit.threadId === activeId
  // A queued message being edited lives only here: it holds off an over-the-air reload (shell/otaUpdates.tsx).
  useEffect(() => (editing ? holdReload() : undefined), [editing])
  const onEditFiles = useCallback((files: Attachment[]) => setQueueEdit((e) => (e ? { ...e, files } : e)), [])
  // What the composer shows: an open chat's own draft, or the new-chat draft its place shows now.
  const {
    draftKey, input, setInput, askFresh, startIn: moveTo, pickDestination, takeForSend, fromDraft, onDiscarded,
    onAttachmentsChange, showEditFiles, missingFiles, removeMissing, keepEdit,
  } = useChatDrafts({
    activeId, active, scopeProject, draftTaskId, draftKind, setDraftKind, composer, focused, editing, onEditFiles,
    onNewChat: () => newChat('regular', false),
    // `$pin` / `$snooze` picked, then `$harbor`: the options go with the draft to its new key.
    onMoved: (from, to) => setStartOpts((o) => (o?.key === from ? { ...o, key: to } : o)),
  })
  // A new chat starts on what was picked for it here, else its folder's or
  // project's model (threadChoice). A pick never follows him to another place,
  // and an open chat keeps its own model.
  const draft = draftFor(draftPick, draftKey, { open: !!active, projectId: project?.id })
  const choice = threadChoice(active, draft)
  // A summary's messages are a cut preview of the last turn: never drawn as the
  // chat. It waits for the chat's window (loadThread), unless a reply is running.
  const waiting = !!activeId && !busy && (active ? !isLoaded(active) : !loaded || !!page?.loading)
  const messages = waiting ? NO_MESSAGES : active?.messages || NO_MESSAGES
  const empty = !waiting && messages.length === 0
  // Compact idle threads → When you return (lib/chat/context.ts, web ChatView): an
  // idle Claude chat whose prompt cache went cold offers to compact before the
  // next send. Keep is per send.
  const compactIdle = useChat((s) => s.prefs.compactIdle)
  const [keepHistory, setKeepHistory] = useState(false)
  useEffect(() => { setKeepHistory(false) }, [activeId])
  const compactTokens = active && !waiting ? compactBeforeSendTokens({
    thread: active, provider: choice.provider, claude: providerById(choice.provider)?.driver === 'claude',
    setting: compactIdle, text: input, idle: !busy, now: Date.now(),
  }) : null
  // How full this chat's context is on the account it would send on.
  const contextShown = active && !empty ? contextSnapshot(latestContext(messages, choice.provider)) : null
  useEffect(() => { ensureModels(choice.provider) }, [choice.provider])
  // A chat in the list that was opened before its summary arrived: read its window now.
  useEffect(() => { if (activeId && active && !isLoaded(active) && !page) void loadThread(activeId) }, [activeId, !!active, active && isLoaded(active), !!page]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Open a project for a new chat, taking the draft, words and files, along. */
  function startIn(id: string) {
    tap()
    moveTo(id)
  }

  function newChat(k: 'regular' | 'temporary' = 'regular', felt = true) {
    if (felt) impact()
    setActive(null)
    setDraftKind(k)
    setDraftPick(null)
    setDraftContextOff(false)
    setStartOpts(null)
    askFresh()
  }

  // Every run may use the browser, computer use and the long task budget; the
  // agent decides, so the app sends neither a mode switch nor a browser flag.
  function onSend({ text, attachments, mode }: { text: string; attachments: Attachment[]; mode: ChatMode }) {
    const onRefused = takeForSend()
    let opts = shownOpts
    // `$snooze` is worked out again now (web ChatView): a duration counts from the send, and a
    // set time that has passed since it was picked is dropped (the message still goes), with a word.
    if (opts?.snooze) {
      const { id: presetId, until, when } = opts.snooze
      const chosen = pickSnoozePreset({ shown: [{ id: presetId, label: '', when, until }], id: presetId, now: new Date(), presets: chatSnoozePresets() })
      if (!chosen) pushError(snoozeDroppedMessage(until))
      opts = { ...opts, snooze: chosen ? { id: presetId, until: chosen.until, when: wakeDescription(chosen.until, Date.now()) } : undefined }
    }
    const snoozed = opts?.snooze
    const id: string = send({
      threadId: activeId, text, attachments, mode, kind, provider: draft.provider, modelSettings: draft.modelSettings, projectId: active ? undefined : project?.id, projectContextOff: !active && !!project && draftContextOff, taskId: !active && draftTaskId ? draftTaskId : undefined, compactFirst: compactTokens != null && !keepHistory, pinned: opts?.pinned, snoozeUntil: snoozed?.until, onRefused,
      // Said once the bridge has it: one that never gets there is Not sent, and not snoozed (store.ts).
      // The app shows no info toasts, so the word and "Open now" are the Undo line over the composer.
      onStarted: snoozed ? () => {
        const said = text.replace(/\s+/g, ' ').trim()
        showUndo({ id: Date.now(), where: 'chat', text: `Sent${said ? ` “${said.length > 40 ? `${said.slice(0, 40)}…` : said}”` : ''}. Back ${snoozed.when}.`, action: { label: 'Open now', run: () => { wakeThread(id); setActive(id) } } })
      } : undefined,
    })
    setKeepHistory(false)
    if (id !== activeId) {
      setDraftPick(null)
      setStartOpts(null)
      // `$snooze`: it is answered out of sight, and he stays on a new chat.
      if (snoozed) {
        requestAnimationFrame(() => composer.current?.focus())
        return
      }
      setActive(id)
    }
    setAtEnd(true)
    requestAnimationFrame(() => frame.current?.scrollToEnd())
  }


  // The agent's questions (web ChatView): a panel above the composer, and the
  // box is the typed answer while they are open.
  const questionFlow = useQuestionFlow({
    threadId: activeId,
    pending: active ? pendingQuestions(active) : null,
    // The run that asked has ended: the answers are the next message.
    sendText: (text) => {
      if (!activeId) return
      if (busy) void steer(activeId, text)
      else send({ threadId: activeId, text, attachments: [], mode: 'chat', kind })
    },
    displace: (text) => setInput(input.trim() ? `${input.replace(/\s+$/, '')}\n${text}` : text),
  })

  // --- the queue (T3 Code's follow-ups; web ChatView) --------------------------
  // Sending while a reply runs queues or steers, as Settings → Chat says; a long press the other.
  const followUp = useChat((s) => s.prefs.followUp ?? 'queue')
  const queue = active?.queue || []
  function editQueued(q: QueuedMessage) {
    if (!activeId) return
    setQueueEdit(startQueueEdit(q, activeId))
    showEditFiles(q.attachments || [])
    requestAnimationFrame(() => composer.current?.focus())
  }
  const setEditText = (text: string) => setQueueEdit((e) => (e ? { ...e, text } : e))
  const cancelQueueEdit = () => setQueueEdit(null)
  // Leaving the chat drops the edit.
  useEffect(() => { if (queueEdit && queueEdit.threadId !== activeId) setQueueEdit(null) }, [activeId, queueEdit])
  // It started (or another device removed it) mid-edit: as T3 Code does, keep
  // the edit as the draft if the chat had none, otherwise his draft comes back.
  const editGone = !!queueEdit && queueEdit.threadId === activeId && !queue.some((q) => q.id === queueEdit.id)
  useEffect(() => {
    if (!editGone || !queueEdit) return
    setQueueEdit(null)
    if (keepEdit(queueEdit.threadId, queueEdit.restore(queueEdit.text), queueEdit.files)) pushToast('Queued message is no longer queued. Your unsaved edit was kept in the composer.', 'info')
    else pushToast('Queued message is no longer queued. Your unsaved edit was discarded.', 'error')
  }, [editGone]) // eslint-disable-line react-hooks/exhaustive-deps
  // A tool call waiting on his approval (lib/chat/approvals.ts): as in T3 Code, a
  // message declines it and its words tell the agent why. Files go on as a steer.
  const waitingApproval = active ? pendingApproval(active) : null
  const declineWith = async (p: FollowUpPayload) => {
    if (!activeId || !waitingApproval) return false
    const ok = await respondToApproval(activeId, waitingApproval.message.id, waitingApproval.part.id, 'decline', p.text.trim() || undefined)
    if (ok && p.attachments.length) await steer(activeId, '', p.attachments.map((a) => a.id))
    return ok
  }
  const onQueue = fromDraft((p) => (waitingApproval ? declineWith(p) : activeId ? queueMessage(activeId, p.text, p.attachments) : false))
  // A `/compact` running cannot take words mid-way: they wait behind it (T3).
  const compactingNow = busy && isCompactionTurn(messages[messages.length - 2])
  const onSteerNow = fromDraft((p) => (waitingApproval ? declineWith(p) : !activeId ? false : compactingNow ? queueMessage(activeId, p.text, p.attachments) : steer(activeId, p.text, p.attachments.map((a) => a.id))))
  const saveQueueEdit = async (p: FollowUpPayload) => {
    if (!queueEdit) return false
    const ok = await updateQueue(queueEdit.threadId, { action: 'edit', id: queueEdit.id, text: queueEdit.restore(p.text), attachments: p.attachments.map((a) => a.id) })
    if (ok) setQueueEdit(null)
    return ok
  }
  const missingEl = missingFiles.length > 0 && !editing ? (
    <View style={st.missing} accessibilityRole="alert">
      <T size={13} color={vc.soft} style={{ flex: 1 }}>{fileNames(missingFiles)} {missingFiles.length === 1 ? 'is' : 'are'} no longer on the server and won’t be sent.</T>
      <Press style={st.ghostBtn} onPress={() => { tap(); removeMissing() }}><T size={13} weight={500} color={vc.soft}>Remove</T></Press>
    </View>
  ) : null
  const queueEl = activeId && queue.length ? (
    <QueuedMessages
      queue={queue}
      canSteer={busy}
      editingId={editing ? queueEdit!.id : null}
      onEdit={editQueued}
      onCancelEdit={cancelQueueEdit}
      onSteer={(id) => { void updateQueue(activeId, { action: 'steer', id }) }}
      onRemove={(id) => { if (queueEdit?.id === id) cancelQueueEdit(); void updateQueue(activeId, { action: 'remove', id }) }}
    />
  ) : null

  // --- `$` in a new chat (lib/chat/destinations.ts; web ChatView) -------------------
  // Options picked with `$` belong to the draft they were picked in.
  const shownOpts = !active && startOpts?.key === draftKey ? startOpts : null
  const onStartOption = (d: Extract<Destination, { kind: 'pin' | 'snooze' }>) => setStartOpts((o) => ({
    ...(o?.key === draftKey ? o : {}), key: draftKey,
    ...(d.kind === 'pin' ? { pinned: true } : { snooze: { id: d.key.replace(/^snooze:/, ''), until: d.until, when: wakeDescription(d.until, Date.now()) } }),
  }))
  const onModel = (d: Extract<Destination, { kind: 'model' }>) => {
    const s = getState()
    changeModel({ provider: d.provider.id, modelSettings: settingsForPick(d.provider, d.modelId, s.defaultProvider, s.defaultModel) })
  }
  const destinations = { projectId: scopeProject?.id ?? null, taskId: draftTaskId, onPick: pickDestination, onModel, onStartOption, pinned: !!shownOpts?.pinned, draftKey }
  const optsEl = shownOpts && (shownOpts.pinned || shownOpts.snooze) ? (
    <View style={st.opts} accessibilityLabel="How this chat starts">
      {shownOpts.pinned ? (
        <View style={st.optChip}>
          <TI icon={IconPinned} size={13} color={vc.soft} /><T size={13} color={vc.soft}>Pinned</T>
          <Press hitSlop={8} onPress={() => { tap(); setStartOpts({ ...shownOpts, pinned: false }) }} accessibilityLabel="Don’t pin it"><TI icon={IconX} size={12} color={vc.faint} /></Press>
        </View>
      ) : null}
      {shownOpts.snooze ? (
        <View style={st.optChip}>
          <TI icon={IconZzz} size={13} color={vc.soft} /><T size={13} color={vc.soft}>Back {shownOpts.snooze.when}</T>
          <Press hitSlop={8} onPress={() => { tap(); setStartOpts({ ...shownOpts, snooze: undefined }) }} accessibilityLabel="Don’t snooze it"><TI icon={IconX} size={12} color={vc.faint} /></Press>
        </View>
      ) : null}
    </View>
  ) : null

  function changeModel(patch: { provider: string; modelSettings: ModelSettings }) {
    // Picking a model builds its settings afresh; the chat's access stays.
    const access = patch.modelSettings.access ?? choice.settings.access
    if (access) patch = { ...patch, modelSettings: { ...patch.modelSettings, access } }
    if (active) setThreadModel(active.id, patch)
    else setDraftPick({ key: draftKey, ...patch })
  }

  const providerState = caps?.providers?.[choice.provider]?.state

  // ChatGPT's "Thinking effort": the picked reasoning model's own effort levels.
  const effortEl = (() => {
    const st = choice.settings
    const m = visibleModels(models[choice.provider]).concat(models[choice.provider] || []).find((x) => x.id === st.modelId)
    if (!m?.efforts?.length) return null
    return (
      <ThinkingControl
        stops={m.efforts.map((e) => ({ value: e, label: EFFORT_LABELS[e] || e, hint: hintFor(e) }))}
        value={st.effort && st.effort !== 'default' ? st.effort : (m.defaultEffort || m.efforts[0])}
        onChange={(v) => changeModel({ provider: choice.provider, modelSettings: { ...st, effort: v } })}
      />
    )
  })()

  // A settled or snoozed chat says so above the composer, as T3 does.
  const parkedEl = (() => {
    if (!active || empty || busy) return null
    const at = Date.now()
    if (isSnoozed(active, at)) {
      return (
        <View style={st.parked}>
          <T size={13} color={vc.soft} style={{ flex: 1 }}>Snoozed until {wakeDescription(active.snoozedUntil!, at)}. Send a message to wake it.</T>
          <Press style={st.ghostBtn} onPress={() => { tap(); wakeThread(active.id) }}><T size={13} weight={500} color={vc.soft}>Wake now</T></Press>
        </View>
      )
    }
    if (!settledAt(active, at, autoSettleDays, false, active.id !== openedSettled, !!attentionOf(active, handoffs[active.id]))) return null
    return (
      <View style={st.parked}>
        <T size={13} color={vc.soft} style={{ flex: 1 }}>This chat is settled. Send a message to bring it back.</T>
        <Press style={st.ghostBtn} onPress={() => { tap(); unsettleThread(active.id) }}><T size={13} weight={500} color={vc.soft}>Un-settle</T></Press>
      </View>
    )
  })()

  const lastAssistantId = useMemo(() => [...messages].reverse().find((m) => m.role === 'assistant')?.id, [messages])
  // The chat moving to another account (lib/chat/handoff.ts): a divider where
  // each move happened, and a row over the composer once a new account is picked.
  const switches = useMemo(() => providerSwitches(messages), [messages])
  const lastProvider = useMemo(() => [...messages].reverse().find((m) => m.role === 'assistant' && m.provider)?.provider, [messages])
  const pendingHandoff = active && !temporary && lastProvider && lastProvider !== choice.provider
    ? <HandoffMark s={{ from: lastProvider, to: choice.provider }} pending />
    : null
  // A raw id ("gpt-6.1-sol", "composer-2.5[fast=true]") is shown as its catalog name.
  const modelNameFor = (provider?: string, model?: string) => {
    if (!provider || !model) return undefined
    const id = model.split('[')[0]
    return getState().models[provider]?.find((x) => x.id === id)?.name
  }

  // A search hit (src/lib/landing.ts): once the chat has opened at its end, scroll to
  // the matched message and flash it. Scrolled away from the end, the list stops following.
  // A far message is jumped to, a near one scrolled to (farIndex); the list stops
  // holding its end from the request until the flash is over.
  const still = useStill()
  const landing = useLanding('msg')
  // Earlier pages read while looking for a hit older than the loaded window.
  const landingPages = useRef<{ id: string; pages: number } | null>(null)
  const landed = useLandOn('msg', {
    ready: focused && messages.length > 0,
    delayMs: 400,
    locate: ({ id }) => {
      const index = messages.findIndex((m) => m.id === id)
      if (index < 0) {
        // Not in the window: read earlier pages for it (up to ten) while the landing waits.
        if (landingPages.current?.id !== id) landingPages.current = { id, pages: 0 }
        const t = activeId ? getState().threads.find((x) => x.id === activeId) : null
        // Not while a read is out or after one failed: no burst of failing reads on a bad link.
        if (activeId && isLoaded(t) && !t.messages.some((m) => m.id === id) && t.history?.hasMore && t.history.before
          && landingPages.current.pages < 10 && !getState().pages[activeId]?.earlier) {
          landingPages.current.pages += 1
          void loadEarlier(activeId)
        }
        return null
      }
      frame.current?.scrollToIndex(index, !still && !farIndex(messages.length - 1, index, 3))
      return id
    },
  })

  const renderItem = (m: ChatMessage, i: number) => {
    const last = i === messages.length - 1
    const moved = switches.get(m.id)
    // `/compact` (lib/chat/context.ts): its reply's divider stands for the whole turn.
    if (isCompactionTurn(m) && !m.unsent) return moved ? <HandoffMark s={moved} /> : <></>
    const compaction = isCompactionTurn(messages[i - 1])
    return (
      <>
      {moved ? <HandoffMark s={moved} /> : null}
      <View style={{ paddingHorizontal: 16, paddingBottom: last ? 16 : 24 }}>
        {m.role === 'user' ? (
          <UserMessage
            m={m}
            canEdit={!voiceChat && !busy && !m.id.startsWith('local-')}
            onEdit={(text) => active && editAndResend(active.id, m.id, text)}
            onRetry={m.unsent && active && !busy ? () => retryUnsent(active.id, () => onDiscarded(m.content, m.attachments, active.id)) : undefined}
            onDiscard={m.unsent && active && !busy ? () => { const text = discardUnsent(active.id); if (text || m.attachments?.length) onDiscarded(text, m.attachments) } : undefined}
            flash={landed === m.id}
          />
        ) : (
          <AssistantMessage
            m={m}
            live={busy && last}
            activity={last ? run?.activity : undefined}
            provider={providerById(m.provider || choice.provider) || providers.find((p) => p.driver === m.provider)}
            modelName={modelNameFor(m.provider, m.model)}
            isLast={m.id === lastAssistantId && last}
            onRegenerate={!voiceChat && !busy && active && !compaction ? () => regenerate(active.id) : undefined}
            flash={landed === m.id}
          />
        )}
      </View>
      </>
    )
  }

  const loadingEl = page?.error && waiting ? (
    <View style={st.waiting}>
      <T size={14} color={vc.soft} style={{ textAlign: 'center' }}>Couldn’t load this chat. {page.error}</T>
      <Press style={st.ghostBtn} onPress={() => { tap(); if (activeId) void loadThread(activeId) }} accessibilityLabel="Try loading this chat again">
        <T size={13} weight={500} color={colors.text}>Try again</T>
      </Press>
    </View>
  ) : (
    <View style={st.waiting} accessibilityLabel="Loading this chat"><ActivityIndicator color={vc.faint} /></View>
  )

  const history = active && isLoaded(active) ? active.history : undefined
  // No cursor yet (sent to before its window arrived): the run's end reads it, then the control shows.
  const headerEl = history?.hasMore && history.before ? (
    <View style={st.earlier}>
      {page?.earlier === 'loading' ? <ActivityIndicator size="small" color={vc.faint} /> : (
        <Press style={st.earlierBtn} onPress={() => { tap(); if (activeId) void loadEarlier(activeId) }} accessibilityLabel="Load earlier messages">
          <T size={13} weight={500} color={vc.soft}>{page?.earlier === 'error' ? 'Couldn’t load earlier messages · Try again' : 'Load earlier messages'}</T>
        </Press>
      )}
    </View>
  ) : null

  const emptyEl = waiting ? loadingEl : !empty ? null : project ? (
    <ProjectHome projectId={project.id} />
  ) : (
    <View style={st.empty}>
      <T size={26} weight={500} style={{ letterSpacing: -0.26, marginBottom: 18 }} lineHeight={34}>{temporary ? 'Ghost chat' : greeting(ownerName)}</T>
      {temporary ? <T size={14} lineHeight={21} color={vc.soft} style={{ marginTop: -8, marginBottom: 16 }}>Not kept: gone at midnight, or as soon as you settle it.</T> : null}
      {providerState && providerState !== 'ready' && providerState !== 'unknown' ? (
        <T size={14} lineHeight={21} color="#f0cd72" style={{ marginTop: -8, marginBottom: 16 }}>
          {providerById(choice.provider)?.name} is {providerState === 'missing' ? 'not installed on this machine' : providerState === 'logged-out' ? 'signed out' : 'not responding'}. Pick another account below{caps?.providers?.[choice.provider]?.fix ? `, or run ${caps.providers[choice.provider].fix}` : ''}.
        </T>
      ) : null}
      {!temporary ? (
        <View style={st.starters}>
          {STARTERS.map((s) => (
            <Press
              key={s.text}
              style={st.starter}
              onPress={() => {
                tap()
                if (s.fill) { setInput(s.text); requestAnimationFrame(() => composer.current?.focus()) }
                else { impact(); onSend({ text: s.text, attachments: [], mode: 'chat' }) }
              }}
            >
              <T size={13.5} color={vc.soft}>{s.text}{s.fill ? '…' : ''}</T>
            </Press>
          ))}
        </View>
      ) : null}
    </View>
  )

  const titleText = active && !empty ? threadTitle(active) : temporary ? 'Ghost chat' : 'New chat'
  const titleMenu = active && !empty ? threadMenu(active, shelfOf(active, Date.now(), autoSettleDays, busy, active.id !== openedSettled, !!attentionOf(active, handoffs[active.id])), busy) : null
  const titleEl = (
    <View style={st.titleRow}>
      {active && !empty ? <ThreadIcon t={active} size={17} busy={retitling} /> : null}
      <T size={17} weight={600} numberOfLines={1} style={{ flexShrink: 1, opacity: retitling ? 0.55 : 1 }}>{titleText}</T>
      {titleMenu ? <TI icon={IconChevronDown} size={14} color={vc.faint} /> : null}
    </View>
  )

  return (
    <View style={[st.screen, { paddingTop: insets.top }]}>
      {/* This chat's own colours; they wobble while the agent is replying. Off per device in Settings → Appearance. */}
      {glowOn ? <PageGlow colors={chatGlow(activeId)} live={busy} /> : null}
      <View style={st.top}>
        <Press style={st.iconBtn} onPress={() => { tap(); openDrawer(navigation) }} accessibilityLabel="Menu" hitSlop={6}>
          <TI icon={IconMenu} size={22} color={colors.text} />
        </Press>
        <View style={st.titleWrap}>
          {/* With a chat open there's room only for the project's glyph; its page shows the names. */}
          {parentProject && !(active && !empty) ? (
            <>
              <Press style={st.crumb} onPress={() => { tap(); openProject(parentProject.id) }} accessibilityLabel={`Open ${parentProject.name}`}>
                <ProjectIcon p={parentProject} size={16} /><T size={14} color={vc.soft} numberOfLines={1} style={{ flexShrink: 1 }}>{parentProject.name}</T>
              </Press>
              <T size={14} color={vc.faint}>/</T>
            </>
          ) : null}
          {project ? (
            <Press style={[st.crumb, contextOff && { opacity: 0.6 }]} onPress={() => { tap(); openProject(project.id) }} accessibilityLabel={`Open ${project.name}`}>
              <ProjectIcon p={project} size={16} />
              {!(active && !empty) ? <T size={14} color={vc.soft} numberOfLines={1} style={{ flexShrink: 1 }}>{project.name}</T> : null}
            </Press>
          ) : null}
          {project && active && !empty ? <T size={14} color={vc.faint}>/</T> : null}
          {active?.totemId || active?.members?.length ? (
            <>
              <Press style={st.crumb} onPress={() => { tap(); router.navigate('/totems') }} accessibilityLabel="All totems">
                <TI icon={IconSparkles} size={15} /><T size={14} color={vc.soft}>Totems</T>
              </Press>
              <T size={14} color={vc.faint}>/</T>
            </>
          ) : null}
          {!project || (active && !empty) ? (
            titleMenu ? (
              <MenuView style={{ flexShrink: 1 }} actions={titleMenu.actions} themeVariant="dark" onOpenMenu={tap} onPressAction={({ nativeEvent }) => { tap(); titleMenu.run(nativeEvent.event) }}>
                {titleEl}
              </MenuView>
            ) : titleEl
          ) : null}
        </View>
        <View style={st.topRight}>
          {project ? (
            <Press
              style={[st.iconBtn, contextOff && st.iconOn]}
              onPress={() => { tap(); if (active) setProjectContext(active.id, contextOff); else setDraftContextOff(!contextOff) }}
              accessibilityLabel={contextOff ? 'Project context is off for this chat' : 'Project context is on for this chat'}
              accessibilityState={{ selected: contextOff }}
            >
              <TI icon={contextOff ? IconFolderOff : IconFolder} size={20} color={contextOff ? colors.text : vc.soft} />
            </Press>
          ) : null}
          {active?.totemId ? <TotemRunButton totemId={active.totemId} style={st.iconBtn} /> : null}
          {active?.totemId ? (
            <Press style={st.iconBtn} onPress={() => { tap(); router.push({ pathname: '/totem/[id]', params: { id: active.totemId! } }) }} accessibilityLabel="This totem's settings, memory and runs">
              <TI icon={IconSettings} size={20} color={vc.soft} />
            </Press>
          ) : null}
          {active && !active.totemId && !empty && !voiceChat ? (
            <Press style={st.iconBtn} onPress={() => { tap(); router.push({ pathname: '/totem/group', params: { chat: active.id } }) }} accessibilityLabel={active.members?.length ? `Totems in this chat: ${active.members.length}` : 'Bring totems into this chat'}>
              <TI icon={active.members?.length ? IconUsersGroup : IconUserPlus} size={20} color={active.members?.length ? colors.text : vc.soft} />
            </Press>
          ) : null}
          <AgentsChip threadId={activeId} />
          <UsageChips />
          {temporary && active ? (
            <Press style={st.keep} onPress={() => { tap(); keepThread(active.id) }} accessibilityLabel="Keep this chat after midnight"><T size={13} weight={500}>Keep</T></Press>
          ) : null}
          {/* Not on a chat for a task: those are always kept, and the toggle would drop the task. */}
          {(!active || empty) && !project && !draftTaskId ? (
            <Press
              style={[st.iconBtn, temporary && st.iconOn]}
              onPress={() => newChat(temporary ? 'regular' : 'temporary')}
              accessibilityLabel={temporary ? 'Turn off ghost chat' : 'Ghost chat — not kept past midnight'}
              accessibilityState={{ selected: temporary }}
            >
              <TI icon={IconGhost2} size={21} color={temporary ? colors.text : vc.soft} />
            </Press>
          ) : null}
        </View>
      </View>

      <ChatFrame
        ref={frame}
        listKey={activeId || 'new'}
        header={headerEl}
        data={messages}
        keyExtractor={(m: ChatMessage) => m.id}
        renderItem={renderItem}
        extraData={`${busy}|${run?.activity || ''}|${lastAssistantId}|${providers.length}|${Object.keys(models).length}|${landed}`}
        empty={emptyEl}
        // Low, into the home-indicator gap, as ChatGPT sits.
        dockBottom={Math.max(insets.bottom - 12, 10)}
        onAtEndChange={setAtEnd}
        followEnd={!landing && !landed}
        dock={
          <View style={st.dock}>
            {!empty && !atEnd ? (
              <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} style={st.jumpWrap} pointerEvents="box-none">
                <Press style={st.jump} onPress={() => { tap(); setAtEnd(true); frame.current?.scrollToEnd() }} accessibilityLabel="Scroll to the latest message">
                  <TI icon={IconArrowDown} size={18} color={colors.text} />
                </Press>
              </Animated.View>
            ) : null}
            <RunningChats />
            {/* A chat settled from here with the drawer closed: its Undo, where he landed (threadOps.ts). */}
            <DockedUndo where="chat" />
            {voiceChat ? (
              // Read-only: where the composer would be, what this chat is.
              <View style={st.voiceNote} accessibilityRole="text">
                <TI icon={IconMicrophone} size={18} color={colors.text} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <T size={14} weight={600}>{VOICE_CHAT_TITLE}</T>
                  <T size={13} lineHeight={18} color={vc.faint}>{VOICE_CHAT_NOTE}</T>
                </View>
              </View>
            ) : null}
            {voiceChat ? null : questionFlow ? questionFlow.panel : <><HandoffBar threadId={activeId} />{parkedEl}{pendingHandoff}</>}
            {questionFlow || voiceChat ? null : <TaskStrip thread={active} draftTaskId={draftTaskId} />}
            {empty && !project && !temporary && !questionFlow && !draftTaskId && startInProjects.length ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={st.startIn} contentContainerStyle={st.startInRow}>
                <T size={12.5} color={vc.soft} style={{ marginRight: 2 }}>Start in</T>
                {startInProjects.map((p) => (
                  <Press key={p.id} style={st.startInChip} onPress={() => startIn(p.id)} accessibilityLabel={`New chat in ${p.name}`}>
                    <ProjectIcon p={p} size={15} />
                    <T size={13} color={vc.soft} numberOfLines={1} style={{ maxWidth: 160 }}>{p.name}</T>
                  </Press>
                ))}
              </ScrollView>
            ) : null}
            {voiceChat ? null : <Composer
              ref={composer}
              value={questionFlow ? questionFlow.value : editing ? queueEdit!.text : input}
              onChange={questionFlow ? questionFlow.onChange : editing ? setEditText : setInput}
              onAttachmentsChange={onAttachmentsChange}
              answering={questionFlow?.answering}
              onSend={onSend}
              onStop={() => activeId && stop(activeId)}
              onSteer={onSteerNow}
              onQueue={empty ? undefined : onQueue}
              followUp={followUp}
              queueEdit={editing ? { onSave: saveQueueEdit } : undefined}
              onResume={!busy && active?.queueHeld && queue.length && activeId ? () => { void updateQueue(activeId, { action: 'resume' }) } : undefined}
              above={missingEl || optsEl || queueEl ? <>{missingEl}{optsEl}{queueEl}</> : null}
              onVoice={() => openVoice({ threadId: activeId, kind })}
              busy={busy}
              placeholder={waitingApproval ? DECLINE_PLACEHOLDER : temporary ? 'Ghost chat — gone at midnight' : project && empty ? `New chat in ${project.name}` : 'Ask Totem anything'}
              allowCommands={!temporary}
              destinations={active ? undefined : destinations}
              // `$regular` / `$back` / `$keep`: out of a ghost chat, before it starts or after.
              ghost={temporary ? { started: !!active, onKeep: active ? () => keepThread(active.id) : undefined } : undefined}
              maxUploadBytes={caps?.maxUploadBytes}
              compacting={compactTokens != null && !keepHistory}
              rightSlot={questionFlow?.answering || queueEdit ? null : (
                <>
                  {/* A phone's footer holds one of them beside the model: the chip names the tokens itself. */}
                  {contextShown && (compactTokens == null || busy) ? <ContextMeter s={contextShown} /> : null}
                  {compactTokens != null && !busy ? <CompactChip tokens={compactTokens} keep={keepHistory} onToggle={() => setKeepHistory((k) => !k)} /> : null}
                </>
              )}
              leftSlot={
                <>
                  <ModelChip provider={choice.provider} settings={choice.settings} onChange={changeModel} started={!empty} locked={temporary && !empty} voiceHandoff={voiceHandoff} />
                  {/* Answering questions: effort and access make way for the answer buttons. */}
                  {questionFlow?.answering ? null : (
                    <>
                      {/* The meter or the Compact chip takes its room, so the model keeps its name; effort is in the model picker too. */}
                      {contextShown || (compactTokens != null && !busy) ? null : effortEl}
                      <AccessControl value={choice.settings.access} onChange={(v) => changeModel({ provider: choice.provider, modelSettings: { ...choice.settings, access: v } })} voiceHandoff={voiceHandoff} notClaude={providerById(choice.provider)?.driver !== 'claude'} />
                    </>
                  )}
                </>
              }
            />}
          </View>
        }
      />
    </View>
  )
}

const NO_MESSAGES: ChatMessage[] = []

const st = StyleSheet.create({
  voiceNote: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginHorizontal: 12, marginBottom: 6, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: vc.line, backgroundColor: vc.raise },
  waiting: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 24, paddingBottom: 60 },
  earlier: { alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingTop: 4, paddingBottom: 12 },
  earlierBtn: { height: 32, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: vc.line, alignItems: 'center', justifyContent: 'center' },
  screen: { flex: 1, backgroundColor: colors.bg },
  top: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, zIndex: 3 },
  iconBtn: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  iconOn: { backgroundColor: vc.raise },
  titleWrap: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0 },
  crumb: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, maxWidth: 160, minHeight: 36 },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  keep: { height: 30, paddingHorizontal: 12, borderRadius: 999, backgroundColor: vc.raise, borderWidth: 1, borderColor: vc.line, alignItems: 'center', justifyContent: 'center' },
  empty: { paddingHorizontal: 20, paddingBottom: 40 },
  starters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  starter: { height: 36, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: vc.line, justifyContent: 'center' },
  dock: { paddingHorizontal: 10, backgroundColor: 'transparent' },
  startIn: { marginHorizontal: -10, marginBottom: 8 },
  startInRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14 },
  startInChip: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 30, paddingLeft: 10, paddingRight: 12, borderRadius: 999, borderWidth: 1, borderColor: vc.line },
  opts: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 },
  optChip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 28, paddingLeft: 10, paddingRight: 10, borderRadius: 999, backgroundColor: vc.raise, borderWidth: 1, borderColor: vc.line },
  missing: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6, paddingVertical: 4, paddingLeft: 14, paddingRight: 4, borderRadius: 12, backgroundColor: vc.raise },
  parked: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6, paddingVertical: 4, paddingLeft: 14, paddingRight: 4, borderRadius: 12, backgroundColor: vc.raise },
  ghostBtn: { height: 30, paddingHorizontal: 12, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  jumpWrap: { position: 'absolute', top: -50, left: 0, right: 0, alignItems: 'center', zIndex: 3 },
  jump: {
    width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
    backgroundColor: vc.raise, borderWidth: 1, borderColor: vc.line,
    shadowColor: '#000', shadowOpacity: 0.45, shadowRadius: 9, shadowOffset: { width: 0, height: 6 },
  },
})
