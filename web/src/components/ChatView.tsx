import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { COMMANDS } from '../shortcuts'
import { useCommand } from '../useShortcuts'
import { getSkills, AuthError } from '../api'
import { setChatCommands } from '../studio'
import {
  useChat, initChat, send, newId, stop, steer, queueMessage, updateQueue, setActive, setThreadModel, keepThread, threadChoice, draftFor, type DraftPick,
  threadTitle, providerById, loadCapabilities, loadProviders, ensureModels, getState, takeVoiceRequest, regenerateTitle,
  openProject, threadProject, projectById, setProjectContext, unsettleThread, wakeThread, markRead, setMembers,
  loadFiles, openArtifact, openFile, openResource, takePendingFile, respondToApproval, openThread, loadEarlier, startTaskDraft,
} from '../chat/store'
import { compactBeforeSendTokens, contextSnapshot, isCompactionTurn, latestContext } from '../chat/context'
import ContextMeter from '../chat/ContextMeter'
import { settleByOwner } from '../chat/settleOpen'
import { startDraftSync } from '../chat/draftsWeb'
import { useChatDrafts, fileNames } from '../chat/useChatDrafts'
import { isLoaded } from '../chat/history'
import { useTotemDirectory } from '../totems/shared'
import { GroupPicker } from '../totems/GroupPicker'
import { isSnoozed, settledAt, wakeDescription } from '../chat/settle'
import { attentionOf } from '../chat/attention'
import ProjectHome from '../chat/ProjectHome'
import ProjectCard from '../chat/ProjectCard'
import TaskBar from '../work/TaskBar'
import { findTask, followUpTask, useWork } from '../work/state'
import type { SubtaskLine } from '../chat/Composer'
import { PinnedTask } from '../work/TaskCard'
import ProjectIcon from '../chat/ProjectIcon'
import Composer, { type ComposerHandle, type FollowUpPayload } from '../chat/Composer'
import QueuedMessages from '../chat/QueuedMessages'
import { pushError, pushToast } from '../toast'
import { pickSnoozePreset, snoozeDroppedMessage } from '../snooze/presets'
import { chatSnoozePresets } from '../snooze/settings'
import MessageLog from '../chat/MessageLog'
import { usePinMarks } from '../chat/pinMarks'
import { useQuestionFlow } from '../chat/QuestionsPanel'
import { pendingQuestions } from '../chat/questions'
import { DECLINE_PLACEHOLDER, pendingApproval } from '../chat/approvals'
import ModelPicker from '../chat/ModelPicker'
import HostChip, { type HostPick } from '../hosts/HostChip'
import { chatHostId, clearHostPick, getHostsState, hostStatus, pickHost, useHosts, useHostsPolling } from '../hosts/store'
import HandoffMark from '../chat/HandoffMark'
import VoiceMode from '../chat/VoiceMode'
import ArtifactPanel from '../chat/ArtifactPanel'
import BrowserPreview from '../chat/BrowserPreview'
import BrowserPanel from '../chat/BrowserPanel'
import AgentsPanel from '../chat/AgentsPanel'
import ChatHeader, { MembersPop } from '../chat/ChatHeader'
import { usePanelItems } from '../chat/HeaderPanels'
import FilesPanel from '../chat/FilesPanel'
import { useChatPresence } from '../chat/presence'
import { useViewing } from '../chat/onScreen'
import { contextVersion, subscribeContext, takeContext } from '../chat/pendingContext'
import { TI } from '../chat/ui'
import { IconArrowDown, IconMicrophone, IconPaperclip, IconPinned, IconX, IconZzz } from '../chat/icons'
import { settingsForPick } from '../chat/models'
import type { Destination } from '../chat/destinations'
import HandoffBar from '../chat/HandoffBar'
import WaitsBar from '../chat/WaitsBar'
import type { Attachment, ChatMessage, ModelSettings, QueuedMessage } from '../chat/types'
import '../chat/chat.css'
import { chatGlow } from '../chat/glow'
import { ChatScenery } from '../chat/scenery/ChatScenery'
import { useSettings } from '../settings'
import { useOwnerName } from '../useOwnerName'
import { findLanding, landKey, useLandOn } from '../landing'
import { AT_BOTTOM_PX, createFollow } from '../chat/follow'
import { settleOpened } from '../chat/openSettle'
import ChatFind from '../chat/ChatFind'
import ChatMinimap from '../chat/ChatMinimap'
import ResizeHandle, { SIDE_PANEL_VAR } from './ResizeHandle'
import { installTaskPicker } from '../tasksnav/pick'

function greeting(name: string) {
  const h = new Date().getHours()
  const part = h < 5 ? 'Still up' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  return name ? `${part}, ${name}` : part
}

// Starters for an empty chat. Things Totem can actually do with what it's
// connected to; "fill" puts text in the box for him to finish.
const STARTERS: { text: string; fill?: boolean }[] = [
  { text: 'What’s on my plate today?' },
  { text: 'How are my habits going this week?' },
  { text: 'Plan my week around my calendar' },
  { text: 'Remind me to ', fill: true },
]

// One empty list for a chat with nothing to draw, so effects keyed on it stay put.
/** `$pin` and `$snooze` picked for a new chat's draft (`key`), sent with its first message. */
interface StartOptions { key: string; pinned?: boolean; snooze?: { id: string; until: number; when: string } }

const NO_MESSAGES: ChatMessage[] = []

/** The Totems tab, on one totem's settings when given its id. */
function goTotems(id?: string) {
  window.history.pushState({}, '', id ? `/totems?totem=${encodeURIComponent(id)}` : '/totems')
  window.dispatchEvent(new PopStateEvent('popstate'))
}

function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.('(max-width: 720px)').matches ?? false)
  useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 720px)')
    if (!mq) return
    const on = (e: MediaQueryListEvent) => setNarrow(e.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return narrow
}

interface ChatViewProps {
  /** Opens the CLIProxy tab from the usage panel; unset when the proxy is not set up. */
  onManageUsage?: () => void
  onAuthError: () => void
  visible?: boolean
  /** Phone: open the app drawer (tabs + chats). */
  onOpenMenu?: () => void
  /** Desktop: whether the chats panel is showing, and a way to bring it back. */
  panelOpen?: boolean
  onShowPanel?: () => void
}

/** A message row's top in the scroller's content pixels, or null when it is not drawn. */
function rowTop(el: HTMLElement, id: string) {
  const row = el.querySelector<HTMLElement>(`[data-land="${CSS.escape(`msg:${id}`)}"]`)
  return row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : null
}

export default function ChatView({ onAuthError, visible = true, onOpenMenu, panelOpen = true, onShowPanel, onManageUsage }: ChatViewProps) {
  const ownerName = useOwnerName()
  const narrow = useNarrow()
  const activeId = useChat((s) => s.activeId)
  // Only the open chat and its run: another chat's streamed words leave this view alone.
  const active = useChat((s) => (s.activeId ? s.threads.find((t) => t.id === s.activeId) || null : null))
  const run = useChat((s) => (s.activeId ? s.runs[s.activeId] : undefined))
  const caps = useChat((s) => s.caps)
  const artifact = useChat((s) => s.artifact)
  const browserShown = useChat((s) => s.browserOpen && !!(s.activeId && s.browser[s.activeId]))
  const agentsShown = useChat((s) => s.agentsOpen && !!s.activeId)
  const filesShown = useChat((s) => s.filesOpen && !!s.activeId)
  const retitling = useChat((s) => !!(s.activeId && s.retitling[s.activeId]))
  const [artifactWide, setArtifactWide] = useState(false)
  const providers = useChat((s) => s.providers)
  const defaultProvider = useChat((s) => s.defaultProvider)
  const defaultModel = useChat((s) => s.defaultModel)
  const models = useChat((s) => s.models)
  const [draftKind, setDraftKind] = useState<'regular' | 'temporary'>('regular')
  // A model picked for a new chat, for the place (project, folder or Home) it was picked in.
  const [draftPick, setDraftPick] = useState<DraftPick | null>(null)
  // A new project chat can start without the project's instructions, memory and files.
  const [draftContextOff, setDraftContextOff] = useState(false)
  // `$pin` and `$snooze` for the new chat on screen: sent with its first message.
  const [startOpts, setStartOpts] = useState<StartOptions | null>(null)
  // The project the panel is showing. A new chat here starts in it, on its default model.
  const scopeId = useChat((s) => s.projectId)
  const scopeProject = useChat((s) => s.projects.find((p) => p.id === s.projectId))
  // A new chat started from a task (Chats panel → Tasks); its first send links it.
  const draftTaskId = useChat((s) => s.draftTaskId)
  // Home's new chat offers the projects to start in instead, most recently used first.
  const allProjects = useChat((s) => s.projects)
  const startInProjects = useMemo(() => allProjects.filter((p) => !p.parentId).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6), [allProjects])
  const [voice, setVoice] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [atBottom, setAtBottom] = useState(true)
  const [picking, setPicking] = useState(false)
  const totemDir = useTotemDirectory()
  const panelItems = usePanelItems(activeId)
  const membersRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const vcRef = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const dragDepth = useRef(0)

  useEffect(() => { initChat(onAuthError); startDraftSync() }, [onAuthError])
  // Finished replies push to the phone unless this chat is on screen.
  useChatPresence(activeId, visible)
  // and the running-chats panel leaves it out.
  useViewing('main', visible ? activeId : null, visible)

  // The "/" skill menu is whatever skills the bridge has; refreshed on focus so a
  // skill renamed in Studio shows up here without a reload.
  useEffect(() => {
    const load = () => getSkills().then((p) => setChatCommands(p.skills || [], p.agentSkills || [])).catch((e) => { if (e instanceof AuthError) onAuthError() })
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [onAuthError])

  // The phone's one-tap voice button: arrive on a new chat already talking.
  useEffect(() => {
    if (visible && takeVoiceRequest()) { setDraftKind('regular'); setVoice(true) }
  }, [visible])

  // Search's "Add to chat": results waiting for the composer, as attachment chips.
  const pendingContext = useSyncExternalStore(subscribeContext, contextVersion, contextVersion)
  useEffect(() => {
    if (!visible) return
    const items = takeContext()
    if (!items.length) return
    // The composer mounts with the tab; wait a frame for its ref.
    requestAnimationFrame(() => {
      items.forEach((a) => composer.current?.addAttachment(a))
      composer.current?.focus()
    })
  }, [visible, pendingContext])

  // Coming back to the tab: the Providers tab may have changed what's enabled.
  const wasVisible = useRef(visible)
  useEffect(() => {
    if (visible && !wasVisible.current) { loadProviders(); loadCapabilities() }
    wasVisible.current = visible
  }, [visible])

  const autoSettleDays = useChat((s) => s.prefs.autoSettleDays ?? 3)
  // Opened from the Settled shelf, it stays settled while open; otherwise it keeps its place (settle.ts keptOpenId).
  const openedSettled = useChat((s) => s.openedSettled)
  // A chat waiting on him is never settled on its own (settle.ts settledAt's `waiting`).
  const handoff = useChat((s) => (s.activeId ? s.handoffs[s.activeId] : undefined))
  // An id in the URL that isn't a thread (deleted, expired) is a new chat —
  // but only once the bridge's list has arrived, not against a cold cache.
  const loaded = useChat((s) => s.loaded)
  useEffect(() => {
    if (loaded && activeId && !active && !run) setActive(null)
  }, [loaded, activeId, active, run])

  // Looking at a finished chat reads it, including a reply that lands while it's
  // open, but only while the tab is in front of him. One he marked unread to
  // come back to stays unread until he replies or marks it read.
  const unread = !!(active?.needsReply && !active.keepUnread)
  useEffect(() => {
    if (!visible || !activeId || !unread) return
    const read = () => { if (document.visibilityState === 'visible') markRead(activeId) }
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [visible, activeId, unread])

  // Mirror the open chat into the address bar while this tab is showing, so a
  // reload or a shared link lands on it.
  useEffect(() => {
    if (!visible) return
    const url = new URL(window.location.href)
    if (scopeId) url.searchParams.set('project', scopeId)
    else url.searchParams.delete('project')
    if (activeId) url.searchParams.set('thread', activeId)
    else url.searchParams.delete('thread')
    const next = url.pathname + url.search + url.hash
    if (next !== window.location.pathname + window.location.search + window.location.hash) window.history.replaceState(window.history.state, '', next)
  }, [activeId, scopeId, visible])
  useEffect(() => {
    const onPop = () => {
      const q = new URLSearchParams(window.location.search)
      const thread = q.get('thread')
      if (thread) setActive(thread)
      else openProject(q.get('project'))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const busy = !!run

  // The chat's saved files, listed on opening it and again when a reply ends.
  useEffect(() => { if (activeId && !busy) loadFiles(activeId) }, [activeId, busy])
  // A file path in a reply opens in the canvas (links.ts routes the click), and so
  // does one the bridge redirected here (?file=, read at load by the store). In the
  // desktop app, anything else on the Totem server a link points at opens here too.
  useEffect(() => {
    if (!visible) return
    const onFile = (e: Event) => { e.preventDefault(); openFile((e as CustomEvent<string>).detail) }
    const onResource = (e: Event) => { e.preventDefault(); openResource((e as CustomEvent<string>).detail) }
    window.addEventListener('totem:open-file', onFile)
    window.addEventListener('totem:open-resource', onResource)
    return () => { window.removeEventListener('totem:open-file', onFile); window.removeEventListener('totem:open-resource', onResource) }
  }, [visible])
  useEffect(() => {
    const path = visible ? takePendingFile() : null
    if (path) openFile(path)
  }, [visible])

  const sceneryOn = useSettings().chatGlow
  // The chat's project (or, for a new chat, the one the panel is in).
  const project = active ? threadProject(active) : scopeProject
  const parentProject = project?.parentId ? projectById(project.parentId) : undefined
  const contextOff = active ? !!active.projectContextOff : draftContextOff
  const kind: 'regular' | 'temporary' = project ? 'regular' : active ? (active.kind === 'temporary' ? 'temporary' : 'regular') : draftKind
  const temporary = kind === 'temporary'
  const voiceChat = active?.kind === 'voice'
  const voiceHandoff = active?.origin === 'voice'
  // A summary's messages are a preview of its last turn, never the chat: until its
  // window arrives (history.ts) the log says it is loading.
  const pending = !!active && !isLoaded(active)
  const threadLoad = useChat((s) => (activeId ? s.loads[activeId] : undefined))
  const messages = pending ? NO_MESSAGES : active?.messages || NO_MESSAGES
  const empty = !pending && messages.length === 0
  // A queued message being edited in the composer, its words and files. The chat's
  // draft waits in the store meanwhile and is back in the box once the edit ends.
  const [queueEdit, setQueueEdit] = useState<{ id: string; threadId: string; text: string; files: Attachment[] } | null>(null)
  const editing = !!queueEdit && queueEdit.threadId === activeId
  const onEditFiles = useCallback((files: Attachment[]) => setQueueEdit((e) => (e ? { ...e, files } : e)), [])
  // What the composer shows: an open chat's own draft, or the new-chat draft its place shows now.
  const {
    draftKey, input, setInput, askFresh, startIn, startForTask, pickDestination, newTask, followUpDraft, takeForSend, fromDraft, onDiscarded,
    onAttachmentsChange, showEditFiles, missingFiles, removeMissing, keepEdit,
  } = useChatDrafts({
    activeId, active, scopeProject, draftTaskId, draftKind, setDraftKind, composer, visible, editing, onEditFiles,
    // `$pin` / `$snooze` picked, then `$harbor`: the options go with the draft to its new key.
    onMoved: (from, to) => setStartOpts((o) => (o?.key === from ? { ...o, key: to } : o)),
    slot: !visible ? '' : empty && project ? 'project' : empty && !narrow ? 'empty' : 'dock',
  })
  const [previewVersion, setPreviewVersion] = useState(0)
  // Reserve the thread id before sending: the background's colours come from it, so the
  // pair a new chat previews is the one it keeps.
  const preview = useMemo(() => visible && !activeId ? { id: newId() } : null,
    [visible, activeId, draftKey, previewVersion])
  const sceneryId = activeId || preview?.id
  // A task picked in the chats panel while this page shows: what is typed goes with it (tasksnav/pick.ts).
  const startForTaskRef = useRef(startForTask)
  startForTaskRef.current = startForTask
  useEffect(() => {
    if (!visible) return
    return installTaskPicker((ref) => { startForTaskRef.current(ref); requestAnimationFrame(() => composer.current?.focus()) })
  }, [visible])
  // A new chat starts on what was picked for it here, else its folder's or
  // project's model (threadChoice). A pick never follows him to another place,
  // and an open chat keeps its own model.
  const draft = draftFor(draftPick, draftKey, { open: !!active, projectId: project?.id })
  const choice = threadChoice(active, draft)
  // Where this chat's AI runs (docs/agent-hosts.md): a computer picked here goes with the next send.
  useHostsPolling(visible)
  const hostKey = active ? active.id : draftKey
  const hostId = useHosts((s) => chatHostId(s, active, hostKey))
  const hostRow = useHosts((s) => (hostId ? s.hosts.find((h) => h.id === hostId) || null : null))
  // A pick stays until the bridge's thread runs there (a refused move keeps it, so the
  // next send asks again); then the thread's own `host` says it.
  const activeHost = active?.host || null
  useEffect(() => {
    if (active && hostKey in getHostsState().picks && (getHostsState().picks[hostKey] || null) === activeHost) clearHostPick(hostKey)
  }, [activeHost, hostKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (activeId && pending && !threadLoad) openThread(activeId) }, [activeId, pending, threadLoad])
  const earlier: 'more' | 'loading' | 'error' | undefined = pending || !active?.history?.hasMore || !active.history.before ? undefined
    : threadLoad?.earlier === 'loading' ? 'loading' : threadLoad?.earlier === 'error' ? 'error' : 'more'
  useEffect(() => { ensureModels(choice.provider) }, [choice.provider])

  // --- scrolling ---------------------------------------------------------------
  // Every chat opens at its latest message. Follow the reply while you're at the
  // bottom; stop the moment you scroll up to read something, and offer a way back.
  const follow = useRef(createFollow()).current
  // The chat the scroller is showing.
  const shownId = useRef<string | null>(null)
  const fromBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight
  const onScroll = () => {
    const el = scrollRef.current
    // Hidden behind another tab there is no layout to judge by.
    if (!el || !el.clientHeight) return
    const atEnd = follow.scrolled(fromBottom(el), el.scrollTop)
    if (atEnd !== null) setAtBottom(atEnd)
    // He may keep scrolling while an older page is on its way: hold the place he is at when it lands.
    if (prepend.current) prepend.current.scrollTop = el.scrollTop
    if (atEnd !== null) readEarlierSoon()
  }
  const onScrollRef = useRef(onScroll)
  onScrollRef.current = onScroll
  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }
  // His own wheel, touch, key or click: the view is his again.
  const onUserInput = () => { follow.interrupt() }
  // Finding something in the chat: a reply still arriving must not pull the view away from the match.
  const onJump = useCallback(() => follow.release(), [follow])
  const finding = useRef(false)
  const onFindOpen = useCallback((open: boolean) => { finding.current = open; follow.hold(open); if (!open) onScrollRef.current() }, [follow])
  // Send and the jump arrow glide down; the glide's own scroll events keep it following.
  const glideToBottom = () => { follow.glide(); setAtBottom(true); scrollToBottom(true) }
  // The view isn't rendered behind another tab, so showing it is opening the chat too.
  useLayoutEffect(() => {
    shownId.current = activeId
    follow.open()
    // A project's page is read from the top; a chat from its latest message.
    if (empty) scrollRef.current?.scrollTo({ top: 0 })
    else scrollToBottom(false)
    setAtBottom(true)
  }, [activeId, visible, empty ? project?.id : null]) // eslint-disable-line react-hooks/exhaustive-deps
  // The chat's scroller is a new element for each chat (its `key`): see it drawn (openSettle.ts).
  useEffect(() => {
    const el = scrollRef.current
    if (!visible || !activeId || empty || pending || !el) return undefined
    return settleOpened(el, activeId, () => follow.following)
  }, [visible, activeId, empty, pending]) // eslint-disable-line react-hooks/exhaustive-deps
  // Reading an older page: the message that was first stays where it was on screen.
  const prepend = useRef<{ id: string; firstId: string; top: number; scrollTop: number } | null>(null)
  const onLoadEarlier = useCallback(() => {
    const id = shownId.current
    const el = scrollRef.current
    if (!id) return
    const firstId = getState().threads.find((x) => x.id === id)?.messages[0]?.id
    const top = el && firstId ? rowTop(el, firstId) : null
    prepend.current = el && firstId && top !== null ? { id, firstId, top, scrollTop: el.scrollTop } : null
    void loadEarlier(id)
  }, [])
  useLayoutEffect(() => {
    const p = prepend.current
    const el = scrollRef.current
    if (!p || !el || p.id !== activeId || messages[0]?.id === p.firstId) return
    prepend.current = null
    const top = rowTop(el, p.firstId)
    if (top !== null) el.scrollTop = p.scrollTop + (top - p.top)
  }, [messages]) // eslint-disable-line react-hooks/exhaustive-deps
  // Older messages load by themselves as he scrolls up towards the first one, early enough
  // that he rarely reaches it, and when what is loaded does not fill the view. Not after a
  // read failed: its row offers to try again.
  const readEarlierSoon = () => {
    const el = scrollRef.current
    if (!el || !el.clientHeight || earlier !== 'more') return
    // Within AT_BOTTOM_PX of filling it, scrolling up never leaves the end, so it counts as not filled.
    if (el.scrollHeight <= el.clientHeight + AT_BOTTOM_PX || (!follow.following && el.scrollTop < el.clientHeight * 1.5)) onLoadEarlier()
  }
  useEffect(() => { if (visible && !empty) readEarlierSoon() }, [visible, empty, activeId, earlier, messages.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const lastContent = messages[messages.length - 1]?.content.length || 0
  const lastParts = messages[messages.length - 1]?.parts?.length || 0
  useLayoutEffect(() => { if (follow.following && !empty) scrollToBottom(false) }, [messages.length, lastContent, lastParts, run?.activity]) // eslint-disable-line react-hooks/exhaustive-deps
  // A search hit lands on its message (landing.ts): no following the bottom until it
  // has landed (chat/follow.ts says why); if it never turns up, go back down. The
  // flash goes on the bubble or the reply's text, not the whole row.
  // Earlier pages read while looking for a search hit older than the loaded window.
  const landingPages = useRef<{ id: string; pages: number } | null>(null)
  useLandOn('msg', {
    ready: visible && messages.length > 0,
    prepare: () => { follow.startLanding() },
    find: ({ id }) => {
      const row = findLanding(landKey('msg', id), scrollRef.current ?? document)
      if (!row) {
        // Not in the loaded window: read earlier pages for it (up to ten) while the landing waits.
        if (landingPages.current?.id !== id) landingPages.current = { id, pages: 0 }
        const t = activeId ? getState().threads.find((x) => x.id === activeId) : null
        // Not while a read is out or after one failed: no burst of failing reads on a bad link.
        if (activeId && isLoaded(t) && !t.messages.some((m) => m.id === id) && t.history?.hasMore && t.history.before
          && landingPages.current.pages < 10 && !getState().loads[activeId]?.earlier) {
          landingPages.current.pages += 1
          void loadEarlier(activeId)
        }
        return null
      }
      return row.querySelector<HTMLElement>(':scope > .vc-bubble, :scope > .vc-assistant-body') ?? row
    },
    onLanded: () => {
      const el = scrollRef.current
      setAtBottom(follow.endLanding(true, el ? el.scrollHeight - el.scrollTop - el.clientHeight : Infinity))
    },
    onMiss: () => { follow.endLanding(false); scrollToBottom(false); setAtBottom(true) },
  })
  // Code blocks, images and Markdown keep growing the log after its first layout:
  // stay at the bottom through that while following.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => {
      // A project's page (no chat open) is read from the top: nothing to follow.
      if (follow.following && !empty) el.scrollTop = el.scrollHeight
      // Find holds the view while the reply grows below it: no scroll event says the end is gone.
      else if (finding.current) onScrollRef.current()
    })
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [empty, pending, activeId, visible]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- actions -----------------------------------------------------------------
  function newChat(k: 'regular' | 'temporary' = 'regular') {
    // Leaving a chat for a new one keeps the panel's project: the new chat is in it.
    setActive(null)
    setDraftKind(k)
    setDraftPick(null)
    setDraftContextOff(false)
    askFresh()
    setPreviewVersion((version) => version + 1)
    requestAnimationFrame(() => composer.current?.focus())
  }
  useEffect(() => {
    const onNew = () => newChat('regular')
    window.addEventListener('totem:new-chat', onNew)
    return () => window.removeEventListener('totem:new-chat', onNew)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useCommand(COMMANDS.chatNew, () => newChat('regular'))
  // A blank chat at Home from anywhere (⌘/Ctrl+Shift+O by default): out of any
  // project or task, ready to type into; `$` then puts it where it belongs.
  useCommand(COMMANDS.chatNewHome, () => {
    openProject(null)
    newChat('regular')
  })
  // A new chat started from anywhere (the panel, the rail, a project) is ready to type
  // into; not on a touch screen, where focusing would throw up the keyboard.
  useEffect(() => {
    if (!visible || activeId || window.matchMedia?.('(pointer: coarse)').matches) return undefined
    const raf = requestAnimationFrame(() => composer.current?.focus())
    return () => cancelAnimationFrame(raf)
  }, [visible, activeId, draftKey])
  // T3's settle toggle, on the leader (`g c s`).
  useCommand(COMMANDS.chatSettle, () => {
    const id = getState().activeId
    const t = id ? getState().threads.find((x) => x.id === id) : null
    if (!t || !(t.messageCount || t.messages.length)) return
    if (t.settledOverride === 'settled') unsettleThread(t.id)
    else settleByOwner(t.id)
  })

  function onSend({ text, attachments }: { text: string; attachments: Attachment[] }) {
    const onRefused = takeForSend()
    let opts = shownOpts
    // `$snooze` is worked out again now: a duration counts from the send, and a set time that has
    // passed since it was picked is dropped (the message still goes) and he is told so.
    if (opts?.snooze) {
      const { id: presetId, until, when } = opts.snooze
      const chosen = pickSnoozePreset({ shown: [{ id: presetId, label: '', when, until }], id: presetId, now: new Date(), presets: chatSnoozePresets() })
      if (!chosen) pushError(snoozeDroppedMessage(until))
      opts = { ...opts, snooze: chosen ? { id: presetId, until: chosen.until, when: wakeDescription(chosen.until, Date.now()) } : undefined }
    }
    const snoozed = opts?.snooze
    const id: string = send({
      host: hostId,
      threadId: activeId || preview?.id, text, attachments, kind: !active && draftTaskId ? 'regular' : kind, provider: draft.provider, modelSettings: draft.modelSettings,
      projectId: active ? undefined : project?.id, projectContextOff: !active && !!project && draftContextOff, taskId: active ? undefined : draftTaskId || undefined,
      compactFirst: compactTokens != null && !keepHistory, pinned: opts?.pinned, snoozeUntil: opts?.snooze?.until, onRefused,
      // Said once the bridge has it: one that never gets there is Not sent, and not snoozed (store.ts).
      onStarted: snoozed ? () => {
        const said = text.replace(/\s+/g, ' ').trim()
        pushToast(`Sent${said ? ` “${said.length > 40 ? `${said.slice(0, 40)}…` : said}”` : ''}. Back ${snoozed.when}.`, 'info', { action: { label: 'Open now', onClick: () => { wakeThread(id); setActive(id) } } })
      } : undefined,
    })
    setKeepHistory(false)
    if (id !== activeId) {
      setDraftPick(null)
      setStartOpts(null)
      // `$snooze`: it is answered out of sight, and he stays on a new chat.
      if (snoozed) {
        setPreviewVersion((version) => version + 1)
        requestAnimationFrame(() => composer.current?.focus())
        return
      }
      setActive(id)
    }
    requestAnimationFrame(glideToBottom)
  }

  // --- the queue (T3 Code's follow-ups) ----------------------------------------
  // Enter while a reply runs queues or steers, as Settings → Chat says; Ctrl/⌘ the other.
  const followUp = useChat((s) => s.prefs.followUp ?? 'queue')
  // Compact idle threads → When you return (context.ts): an idle Claude chat whose
  // prompt cache went cold offers to compact before the next send. Keep is per send.
  const compactIdle = useChat((s) => s.prefs.compactIdle)
  const [keepHistory, setKeepHistory] = useState(false)
  useEffect(() => { setKeepHistory(false) }, [activeId])
  const compactTokens = active && !pending ? compactBeforeSendTokens({
    thread: active, provider: choice.provider, claude: providerById(choice.provider)?.driver === 'claude',
    setting: compactIdle, text: input, idle: !busy, now: Date.now(),
  }) : null
  const queue = active?.queue || []
  function editQueued(q: QueuedMessage) {
    if (!activeId) return
    const files = q.attachments || []
    setQueueEdit({ id: q.id, threadId: activeId, text: q.text, files })
    showEditFiles(files)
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
    pushToast(keepEdit(queueEdit.threadId, queueEdit.text, queueEdit.files)
      ? 'Queued message is no longer queued. Your unsaved edit was kept in the composer.'
      : 'Queued message is no longer queued. Your unsaved edit was discarded.', 'info')
  }, [editGone])
  // A tool call waiting on his approval (chat/approvals.ts): as in T3 Code, a
  // message declines it and its words tell the agent why. Files go on as a steer.
  const waitingApproval = active ? pendingApproval(active) : null
  const declineWith = async (p: FollowUpPayload) => {
    if (!activeId || !waitingApproval) return false
    const ok = await respondToApproval(activeId, waitingApproval.message.id, waitingApproval.part.id, 'decline', p.text.trim() || undefined)
    if (ok && p.attachments.length) await steer(activeId, '', p.attachments.map((a) => a.id))
    return ok
  }
  const onQueue = fromDraft((p) => (waitingApproval ? declineWith(p) : activeId ? queueMessage(activeId, p.text, p.attachments, hostId) : false))
  // A `/compact` running cannot take words mid-way: they wait behind it (T3).
  const compactingNow = busy && isCompactionTurn(messages[messages.length - 2])
  const onSteerNow = fromDraft((p) => (waitingApproval ? declineWith(p) : !activeId ? false : compactingNow ? queueMessage(activeId, p.text, p.attachments) : steer(activeId, p.text, p.attachments.map((a) => a.id))))
  const saveQueueEdit = async (p: FollowUpPayload) => {
    if (!queueEdit) return false
    const ok = await updateQueue(queueEdit.threadId, { action: 'edit', id: queueEdit.id, text: p.text, attachments: p.attachments.map((a) => a.id) })
    if (ok) setQueueEdit(null)
    return ok
  }
  const queueEl = activeId && queue.length ? (
    <QueuedMessages
      queue={queue}
      canSteer={busy}
      editingId={queueEdit?.threadId === activeId ? queueEdit.id : null}
      onEdit={editQueued}
      onCancelEdit={cancelQueueEdit}
      onSteer={(id) => { void updateQueue(activeId, { action: 'steer', id }) }}
      onRemove={(id) => { if (queueEdit?.id === id) cancelQueueEdit(); void updateQueue(activeId, { action: 'remove', id }) }}
      onMove={(id, beforeId) => { void updateQueue(activeId, { action: 'move', id, beforeId }) }}
    />
  ) : null

  // Picking a computer whose CLIs or access differ moves the model or access with it (HostChip pickFor).
  function changeHost(pick: HostPick) {
    pickHost(hostKey, pick.host, { newChat: !active })
    if (!pick.driver && !pick.access) return
    const p = pick.driver ? providers.find((x) => x.driver === pick.driver) : null
    const base = p ? settingsForPick(p, undefined, defaultProvider, defaultModel) : choice.settings
    changeModel({ provider: p ? p.id : choice.provider, modelSettings: { ...base, ...(pick.access ? { access: pick.access } : { access: choice.settings.access }) } as ModelSettings })
  }

  function changeModel(patch: { provider: string; modelSettings: ModelSettings }) {
    // Picking a model builds its settings afresh; the chat's access stays.
    const access = patch.modelSettings.access ?? choice.settings.access
    if (access) patch = { ...patch, modelSettings: { ...patch.modelSettings, access } }
    if (active) setThreadModel(active.id, patch)
    else setDraftPick({ key: draftKey, ...patch })
  }

  // --- drag and drop anywhere on the chat --------------------------------------
  const onDragEnter = (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return
    dragDepth.current += 1
    setDragging(true)
  }
  const onDragLeave = () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (e.dataTransfer.files?.length) composer.current?.addFiles(e.dataTransfer.files)
  }

  const providerState = caps?.providers?.[choice.provider]?.state

  // The agent's questions (T3's pending user input): a panel above the composer,
  // and the composer's box is the typed answer while they are open.
  const questionFlow = useQuestionFlow({
    threadId: activeId,
    pending: active ? pendingQuestions(active) : null,
    // The run that asked has ended: the answers are the next message.
    sendText: (text, files) => {
      if (!activeId) return
      if (busy) void steer(activeId, text, files.map((f) => f.id))
      else send({ threadId: activeId, text, attachments: files, kind })
    },
    displace: (text) => setInput(input.trim() ? `${input.replace(/\s+$/, '')}\n${text}` : text),
  })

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
  const destinations = { projectId: scopeProject?.id ?? null, taskId: draftTaskId, onPick: pickDestination, onNewTask: newTask, onModel, onStartOption, pinned: !!shownOpts?.pinned, draftKey }
  const optsEl = shownOpts && (shownOpts.pinned || shownOpts.snooze) ? (
    <div className="vc-newtask vc-start-opts" aria-label="How this chat starts">
      {shownOpts.pinned && (
        <span className="vc-newtask-chip"><TI icon={IconPinned} size={12} />Pinned
          <button type="button" aria-label="Don’t pin it" onMouseDown={(e) => e.preventDefault()} onClick={() => setStartOpts({ ...shownOpts, pinned: false })}><TI icon={IconX} size={11} /></button>
        </span>
      )}
      {shownOpts.snooze && (
        <span className="vc-newtask-chip"><TI icon={IconZzz} size={12} />Back {shownOpts.snooze.when}
          <button type="button" aria-label="Don’t snooze it" onMouseDown={(e) => e.preventDefault()} onClick={() => setStartOpts({ ...shownOpts, snooze: undefined })}><TI icon={IconX} size={11} /></button>
        </span>
      )}
    </div>
  ) : null

  const missingEl = missingFiles.length > 0 && !editing ? (
    <div className="vc-draft-missing" role="status">
      <span>{fileNames(missingFiles)} {missingFiles.length === 1 ? 'is' : 'are'} no longer on the server and won’t be sent.</span>
      <button type="button" className="vc-btn sm ghost" onClick={removeMissing}>Remove</button>
    </div>
  ) : null
  // A follow-up out of this chat's task (`$sub`, or the strip's Follow-up): a sub-task
  // filed under it (todos/service.ts followUp), then a new chat for the sub-task, whose
  // agent is told of this one (linkedTaskBlock). In a new chat for a task, the new chat
  // starts on the sub-task instead (followUpDraft). Only for a local task.
  const linkedRef = temporary ? null : active ? (!empty ? active.taskId || null : null) : visible ? draftTaskId : null
  // Read without loading or polling the task list in a chat with no task.
  const linkedTask = useWork(() => (linkedRef ? findTask(linkedRef) : null), !!linkedRef)
  const linkedParent = useWork(() => (linkedTask?.todo?.parentId ? findTask(linkedTask.todo.parentId) : null), !!linkedRef)
  const openSub = useCallback(() => composer.current?.startFollowUp(), [])
  const inputNow = useRef(input)
  inputNow.current = input
  // A task with parts of its own takes the follow-up under it, and stays open.
  const isParent = !!linkedTask?.todo?.subtasks?.total && !linkedTask.todo.parentId
  const subtask: SubtaskLine | undefined = linkedTask?.kind === 'local' ? {
    // A new chat's draft keeps its key when moved to another task: the line is that task's.
    key: active ? active.id : `${draftKey}|${linkedTask.ref}`,
    title: linkedTask.title,
    parentTitle: isParent ? linkedTask.title : linkedParent?.title ?? null,
    canComplete: !isParent && !linkedTask.done,
    projectId: linkedTask.folderId ?? null,
    onCreate: async (fields, { text, ...opts }) => {
      if (!active) return followUpDraft(linkedTask.ref, fields, { ...opts, text })
      const from = active.id
      const made = await followUpTask(linkedTask.ref, fields, { ...opts, fromThread: from })
      if (!made) return false
      // He moved on while it was being added: it is made, and he stays where he is.
      if (getState().activeId !== from) { pushToast(`Added “${made.task.title}” under “${made.parent.title}”.`, 'info'); return true }
      // The words were the follow-up's title: this chat's box is empty again, unless
      // something else was typed there meanwhile.
      if (inputNow.current === text) setInput('')
      startTaskDraft(made.task.ref, made.task.folderId ?? null)
      requestAnimationFrame(() => composer.current?.focus())
      return true
    },
  } : undefined
  // How full this chat's context is on the account it would send on (context.ts).
  const contextShown = active && !empty ? contextSnapshot(latestContext(messages, choice.provider)) : null
  const composerEl = (
    <Composer
      leftSlot={contextShown ? <ContextMeter s={contextShown} /> : null}
      compactSend={compactTokens != null ? { tokens: compactTokens, keep: keepHistory, onToggle: () => setKeepHistory((k) => !k) } : null}
      rightSlot={
        <div className="vc-model-group">
          {/* T3 Code's chip: the model and its effort as one control, whose picker also
              holds speed and the chat's access. Answering questions, it names the model
              only, to leave room for the answer buttons. */}
          {/* A chat started by voice always runs on the server (startChatTurn refuses a move). */}
          {!voiceHandoff && <HostChip hostId={hostId} driver={choice.row?.driver} access={choice.settings.access || 'full'} started={!empty} compact={!!questionFlow?.answering} onPick={changeHost} />}
          <ModelPicker provider={choice.provider} settings={choice.settings} onChange={changeModel} started={!empty} locked={temporary && !empty} align="end" traits compact={!!questionFlow?.answering} voiceHandoff={voiceHandoff} host={hostRow} />
        </div>
      }
      ref={composer}
      value={questionFlow ? questionFlow.value : editing && queueEdit ? queueEdit.text : input}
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
      above={<div className="vc-above">{missingEl}{optsEl}<TaskBar thread={active && !empty ? active : null} draftTaskId={active ? null : draftTaskId} projectId={project?.id || null} onFollowUp={subtask ? openSub : undefined} />{queueEl}</div>}
      onVoice={() => setVoice(true)}
      busy={busy}
      autoFocus={visible}
      busyPlaceholder={waitingApproval ? DECLINE_PLACEHOLDER : undefined}
      placeholder={!active && draftTaskId ? 'What should we do about it?' : temporary ? 'Ghost chat — gone at midnight' : project && empty ? `New chat in ${project.name}` : 'Ask Totem anything'}
      allowCommands={!temporary}
      destinations={active ? undefined : destinations}
      // `$regular` / `$back` / `$keep`: out of a ghost chat, before it starts or after.
      ghost={temporary ? { started: !!active, onKeep: active ? () => keepThread(active.id) : undefined } : undefined}
      subtask={subtask}
      maxUploadBytes={caps?.maxUploadBytes}
      onAuthError={onAuthError}
    />
  )

  // Where the composer would be in the Voice chat: what it is, and that it is read-only.
  const voiceNoteEl = (
    <div className="vc-voice-note" role="note">
      <TI icon={IconMicrophone} size={18} />
      <span>
        <strong>What you said to the speaker at home</strong>
        Spoken transcripts and Totem&rsquo;s answers, kept for 30 days. Read-only: ask by voice, or start a chat to follow up.
      </span>
    </div>
  )
  const dockEl = voiceChat ? voiceNoteEl : composerEl

  // A settled or snoozed chat says so above the composer, as T3 does.
  const parkedEl = (() => {
    if (!active || empty || busy) return null
    const at = Date.now()
    if (isSnoozed(active, at)) {
      return (
        <div className="vc-parked">
          <span>Snoozed until {wakeDescription(active.snoozedUntil!, at)}. Send a message to wake it.</span>
          <button type="button" className="vc-btn sm ghost" onClick={() => wakeThread(active.id)}>Wake now</button>
        </div>
      )
    }
    if (!settledAt(active, at, autoSettleDays, false, active.id !== openedSettled, !!attentionOf(active, handoff))) return null
    return (
      <div className="vc-parked">
        <span>This chat is settled. Send a message to bring it back.</span>
        <button type="button" className="vc-btn sm ghost" onClick={() => unsettleThread(active.id)}>Un-settle</button>
      </div>
    )
  })()

  // Hooks above this line only: a hidden chat view draws nothing.
  usePinMarks(vcRef, visible)
  // The page shows a chat (it was `.app:has(.vc)`, chat.css): only while the view is drawn,
  // since a hidden view returns nothing.
  useLayoutEffect(() => {
    if (!visible) return
    const root = document.documentElement
    root.classList.add('has-chat')
    return () => root.classList.remove('has-chat')
  }, [visible])

  if (!visible) return null

  // The chat moving to another account (chat/handoff.ts): a row over the
  // composer once a new account is picked (MessageLog marks each move).
  const lastProvider = [...messages].reverse().find((m) => m.role === 'assistant' && m.provider)?.provider
  const pendingHandoff = active && !temporary && lastProvider && lastProvider !== choice.provider
    ? <HandoffMark s={{ from: lastProvider, to: choice.provider }} pending />
    : null

  // The task the strip over the composer names (TaskBar), pinned at the top right.
  const pinnedTaskRef = (active && !empty ? active.taskId : null) || (active ? null : draftTaskId) || null
  // A project's or folder's page pins its card above the task's (on a phone it sits in the page).
  const pinnedProject = empty && project && !narrow ? project.id : null

  // The greeting page (a new chat, not a project's): no veil, no fade at the foot, popovers unclipped (chat.css).
  const home = empty && !project

  // The one side panel showing, if any, and its own remembered width.
  const sidePanel = artifact ? { id: 'canvas', label: 'Resize the canvas' }
    : agentsShown ? { id: 'agents', label: 'Resize the agents panel' }
    : filesShown ? { id: 'files', label: 'Resize the files panel' }
    : browserShown ? { id: 'browser', label: 'Resize the browser panel' }
    : null

  return (
    <div className={`vc-split${artifact || browserShown || agentsShown || filesShown ? ' has-artifact' : ''}${artifact && artifactWide ? ' artifact-wide' : ''}`}>
    <div ref={vcRef} className={`vc${sceneryOn ? '' : ' no-glow'}${home ? ' has-empty' : ''}`} onDragEnter={onDragEnter} onDragOver={(e) => e.preventDefault()} onDragLeave={onDragLeave} onDrop={onDrop}>
      {sceneryOn && sceneryId && <ChatScenery threadId={sceneryId} palette={chatGlow(sceneryId)} layout={home ? 'empty' : 'chat'} />}
      {sceneryOn && <div className="vc-veil" aria-hidden />}
      <ChatHeader
        start={narrow ? 'menu' : !panelOpen ? 'panel' : null}
        onOpenMenu={onOpenMenu}
        onShowPanel={onShowPanel}
        onNewChat={() => newChat()}
        parentProject={parentProject}
        project={project}
        projectIsLast={!(active && !empty)}
        contextOff={contextOff}
        onOpenProject={openProject}
        onToggleContext={project ? () => (active ? setProjectContext(active.id, contextOff) : setDraftContextOff(!contextOff)) : undefined}
        totemsCrumb={!!(active?.totemId || active?.members?.length)}
        onTotems={goTotems}
        thread={active && !empty ? active : undefined}
        title={!project || (active && !empty) ? (active && !empty ? threadTitle(active) : temporary ? 'Ghost chat' : 'New chat') : undefined}
        retitling={retitling}
        onRetitle={active && !empty && !voiceChat ? () => regenerateTitle(active.id) : undefined}
        totem={active?.totemId ? { id: active.totemId, job: totemDir.get(active.totemId) } : undefined}
        members={active && !active.totemId && !voiceChat ? { ids: active.members || [], dir: totemDir, onPick: () => setPicking((v) => !v), ref: membersRef } : undefined}
        panels={panelItems}
        onManageUsage={onManageUsage}
        onKeep={temporary && active ? () => keepThread(active.id) : undefined}
        temporary={(!active || empty) && !project ? { on: temporary, onToggle: () => newChat(temporary ? 'regular' : 'temporary') } : undefined}
        newChatAtEnd={narrow}
      />
      {/* T3 Code's cards at the top right, stacked: a project's or folder's own card on
          its page (chat/ProjectCard.tsx), and the chat's task while the chat is open
          (work/TaskCard.tsx). Neither is pinned on a phone. */}
      {(pinnedProject || pinnedTaskRef) && (
        <div className={`vc-pins${empty ? ' home' : ''}`}>
          {pinnedProject && <ProjectCard projectId={pinnedProject} mode="pinned" maxUploadBytes={caps?.maxUploadBytes} />}
          {pinnedTaskRef && <PinnedTask taskRef={pinnedTaskRef} visible={visible} />}
        </div>
      )}
      {picking && active && !active.totemId && (
        <MembersPop anchor={membersRef} onClose={() => setPicking(false)}>
          <GroupPicker
            jobs={[...totemDir.values()]}
            initial={active.members?.length ? active.members : []}
            title={active.members?.length ? 'Totems in this chat' : 'Bring totems into this chat'}
            action="Save"
            allowEmpty={!!active.members?.length}
            onCancel={() => setPicking(false)}
            onDone={(ids) => { setMembers(active.id, ids); setPicking(false) }}
          />
        </MembersPop>
      )}

      {/* The fade above the composer is on `.vc-view`, which does not scroll: a mask on the
          scroller itself is redrawn with every scroll, and is the suspected cause of chats
          that opened blank in WebKit. Each chat gets a scroller of its own, so none starts from another's
          scroll position. */}
      <div className={`vc-view${home ? ' has-empty' : ''}`}>
      <div key={`scroll:${activeId || 'home'}`} className={`vc-scroll${home ? ' has-empty' : ''}`} ref={scrollRef} onScroll={onScroll} onWheel={onUserInput} onTouchStart={onUserInput} onPointerDown={onUserInput} onKeyDown={onUserInput}>
        {empty && project ? (
          <ProjectHome projectId={project.id} composer={composerEl} maxUploadBytes={caps?.maxUploadBytes} cardInline={narrow} />
        ) : empty ? (
          <div className="vc-empty">
            <h1 className="vc-greet">{temporary ? 'Ghost chat' : greeting(ownerName)}</h1>
            {temporary && <p className="vc-empty-note">Not kept: gone at midnight, or as soon as you settle it.</p>}
            {hostRow ? (hostStatus(hostRow).tone !== 'ok' && (
              <p className="vc-empty-warn">{hostRow.name} can't run this chat right now: {hostStatus(hostRow).text.toLowerCase()}. Pick where it runs in the composer.</p>
            )) : providerState && providerState !== 'ready' && providerState !== 'unknown' && (
              <p className="vc-empty-warn">{providerById(choice.provider)?.name} is {providerState === 'missing' ? 'not installed on this machine' : providerState === 'logged-out' ? 'signed out' : 'not responding'}. Pick another account above{caps?.providers?.[choice.provider]?.fix ? `, or run ${caps.providers[choice.provider].fix}` : ''}.</p>
            )}
            {!narrow && <div className="vc-empty-composer">{dockEl}</div>}
            {!temporary && startInProjects.length > 0 && (
              <div className="vc-start-in">
                <span className="vc-start-in-label">Start in</span>
                {startInProjects.map((p) => (
                  <button key={p.id} type="button" className="vc-start-in-chip" onClick={() => startIn(p.id)} title={`New chat in ${p.name}`}>
                    <ProjectIcon p={p} size={15} />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            )}
            {!temporary && (
              <div className="vc-starters">
                {STARTERS.map((s) => (
                  <button key={s.text} type="button" className="vc-starter" onClick={() => {
                    if (s.fill) { setInput(s.text); requestAnimationFrame(() => composer.current?.focus()) }
                    else onSend({ text: s.text, attachments: [] })
                  }}>
                    {s.text}{s.fill ? '…' : ''}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : pending ? (
          <div className="vc-log">
            <div className="vc-history opening">
              {threadLoad?.latest === 'error' ? (
                <>
                  <span role="status">Couldn’t open this chat{threadLoad.error ? ` · ${threadLoad.error}` : ''}.</span>
                  <button type="button" className="vc-btn sm ghost" onClick={() => { if (activeId) openThread(activeId) }}>Try again</button>
                </>
              ) : <span className="vc-history-note vc-shimmer" role="status">Loading the chat…</span>}
            </div>
          </div>
        ) : (
          <MessageLog
            threadId={active?.id ?? null}
            messages={messages}
            busy={busy}
            activity={run?.activity}
            provider={choice.provider}
            providers={providers}
            models={models}
            onDiscarded={onDiscarded}
            earlier={earlier}
            onLoadEarlier={onLoadEarlier}
            readOnly={voiceChat}
          />
        )}
      </div>
      {activeId && !empty && !pending && (
        <React.Fragment key={`tools:${activeId}`}>
          {run && <BrowserPreview threadId={activeId} />}
          {!narrow && <ChatMinimap scroller={scrollRef} threadId={activeId} messages={messages} onJump={onJump} />}
          <ChatFind scroller={scrollRef} earlier={earlier} onLoadEarlier={onLoadEarlier} onOpenChange={onFindOpen} />
        </React.Fragment>
      )}
      </div>

      {(!empty || (narrow && !project)) && (
        <div className="vc-dock">
          {!empty && !atBottom && (
            <button type="button" className="vc-jump" onClick={glideToBottom} aria-label="Scroll to the latest message"><TI icon={IconArrowDown} size={18} /></button>
          )}
          {!voiceChat && (questionFlow ? questionFlow.panel : <><HandoffBar threadId={activeId} /><WaitsBar threadId={activeId} />{parkedEl}{pendingHandoff}</>)}
          {dockEl}
        </div>
      )}

      {dragging && (
        <div className="vc-drop">
          <div className="vc-drop-inner"><TI icon={IconPaperclip} size={28} /><span>Drop files to add them to the chat</span></div>
        </div>
      )}

      {voice && (
        <VoiceMode
          threadId={activeId}
          kind={kind}
          onThread={(id) => setActive(id)}
          onClose={() => setVoice(false)}
        />
      )}
    </div>
    {sidePanel && (
      <ResizeHandle
        key={`${sidePanel.id}${artifact && artifactWide ? ':wide' : ''}`}
        role="side"
        className="inline"
        storageKey={`totem.panel.${sidePanel.id}.width`}
        cssVar={SIDE_PANEL_VAR}
        label={sidePanel.label}
      />
    )}
    {artifact && <ArtifactPanel threadId={activeId} expanded={artifactWide} onExpand={setArtifactWide} />}
    {!artifact && <AgentsPanel threadId={activeId} />}
    {!artifact && <FilesPanel threadId={activeId} />}
    {browserShown && !artifact && <BrowserPanel key={activeId} threadId={activeId} />}
    </div>
  )
}
