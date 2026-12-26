import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AFTER_UNKNOWN, enqueueSend, pendingFor, subscribePending, updatePending, type Pending } from './pendingStore'
import { AuthError } from '../api'
import { Hi, ArrowUpIcon } from '../icons'
import { flashElement, prefersStill } from '../landing'
import { AppleError, draftReply, getThread, markSeen, sendFile as uploadFile, sendMessage, sendReaction, type ChatSummary, type Message, type MessageReaction, type ReactionKind } from './api'
import { createBoardTodo } from '../api'
import { announcing } from '../todos/bus'
import { pushError, pushSuccess } from '../toast'
import { attachmentWord, MessageMenu, REACTION_KINDS, useMessageMenu, type MenuTarget } from './Actions'
import Details from './Details'
import Replies from './Replies'
import { ChatAvatar, PersonAvatar } from './Avatar'
import { getDraft, setDraft } from './drafts'
import { dividerTime, displayTitle, firstName, formatHandle, isImage, jumboEmoji, joinWords, layoutThread, mergeLatest, prependOlder, receiptText, settlePending, upsertPending } from './format'
import { IconArrowDown, IconChevronLeft, IconDots, IconExclamationCircleFilled, IconInfoCircle, IconMoodSmile, IconPaperclip, IconPin, IconPinFilled, IconSparkles, IconX } from './icons'
import { onMessagesChanged, onLiveState } from './live'
import { Attachments, LinkCard, Lightbox } from './Media'
import { Tapbacks } from './Tapbacks'

/** With the live stream up, a slow poll only covers missed events; without it, poll as before. */
const POLL_LIVE_MS = 30_000
const POLL_FALLBACK_MS = 5_000
/** Within this many pixels of the end counts as "reading the latest". */
const BOTTOM_SLACK = 64
/** How long a sent message may take to show up in chat.db before it is called failed. */
const PENDING_GIVE_UP_MS = 90_000


interface Props {
  chatId: number
  /** The list's row for this chat, so the header shows before the thread loads. */
  summary: ChatSummary | null
  narrow: boolean
  /** Open at this message and flash it (a search hit). */
  landOn?: number | null
  onBack: () => void
  onAuthError: () => void
  /** Something changed that the conversation list should pick up (a send, a read). */
  onChanged: () => void
  onTogglePin?: (on: boolean) => void
  /** Totem can send tapbacks (the helper is installed and allowed). */
  reactionsReady?: boolean
  /** Why it cannot, for the message menu. */
  reactionsNote?: string | null
}

export default function Thread({ chatId, summary, narrow, landOn = null, onBack, onAuthError, onChanged, onTogglePin, reactionsReady = false, reactionsNote = null }: Props) {
  const [chat, setChat] = useState<ChatSummary | null>(summary)
  const [messages, setMessages] = useState<Message[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  // Opened at a search hit: newer messages beyond the window are not loaded yet.
  const [hasNewer, setHasNewer] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  // Kept per chat outside this view (pendingStore.ts), so a remount mid-send still shows them.
  const pending = useSyncExternalStore(useCallback((l: () => void) => subscribePending(chatId, l), [chatId]), () => pendingFor(chatId))
  const setPending = useCallback((fn: (list: Pending[]) => Pending[]) => updatePending(chatId, fn), [chatId])
  const [atEnd, setAtEnd] = useState(true)
  const [newBelow, setNewBelow] = useState(0)
  const [lightbox, setLightbox] = useState<number | null>(null)
  const [live, setLive] = useState(false)
  // Where "New messages" goes: the first unread when the chat was opened.
  const [unreadFrom, setUnreadFrom] = useState<number | null>(null)
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [reacting, setReacting] = useState<number | null>(null)
  const [replies, setReplies] = useState<Message | null>(null)
  const [details, setDetails] = useState(false)
  const [dragging, setDragging] = useState(false)
  // Enter/leave fire for every child crossed; a count says when the drag has really left.
  const dragDepth = useRef(0)

  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const pendingScroll = useRef<{ kind: 'bottom' } | { kind: 'older'; height: number; top: number } | { kind: 'land'; id: number } | null>(landOn ? { kind: 'land', id: landOn } : { kind: 'bottom' })
  const seenSent = useRef(0)
  const lastNewest = useRef(0)
  const unreadAtOpen = useRef(summary?.unread || 0)

  const handle = useCallback((e: unknown) => {
    if (e instanceof AuthError) { onAuthError(); return null }
    return e instanceof Error ? e.message : String(e)
  }, [onAuthError])

  const refresh = useCallback((first = false) => {
    if (!first && hasNewerRef.current) return Promise.resolve()
    return getThread(chatId, first && landOn ? { around: landOn, limit: 40 } : {})
      .then((page) => {
        setChat(page.chat)
        setMessages((prev) => (prev && !first ? mergeLatest(prev, page.messages) : page.messages))
        if (first) {
          setHasMore(page.hasMore)
          setHasNewer(!!page.hasNewer)
          // The first of the newest `unread` incoming messages starts the unread part.
          const n = unreadAtOpen.current
          if (n > 0 && !landOn) {
            let seen = 0
            for (let i = page.messages.length - 1; i >= 0; i--) {
              const m = page.messages[i]
              if (!m.fromMe && !m.event) seen++
              if (seen === n) { setUnreadFrom(m.id); break }
            }
          }
        }
        setLoadError(null)
      })
      .catch((e) => { const msg = handle(e); if (msg && first) setLoadError(msg) })
  }, [chatId, handle, landOn])
  const hasNewerRef = useRef(false)
  hasNewerRef.current = hasNewer

  useEffect(() => { refresh(true) }, [refresh])
  useEffect(() => onLiveState(setLive), [])
  useEffect(() => onMessagesChanged((chats) => { if (chats.includes(chatId)) refresh() }), [chatId, refresh])
  useEffect(() => {
    if (messages === null) return
    const t = setInterval(() => { if (document.visibilityState === 'visible') refresh() }, live ? POLL_LIVE_MS : POLL_FALLBACK_MS)
    return () => clearInterval(t)
  }, [messages === null, live, refresh])

  // Seen: the newest message, once it is on screen in a visible tab. Totem keeps
  // this itself; the Mac's own read state is not touched (it can't be, from here).
  const newest = messages?.length ? messages[messages.length - 1].id : 0
  useEffect(() => {
    if (!newest || hasNewer || !atEnd || newest <= seenSent.current) return
    if (document.visibilityState !== 'visible') return
    seenSent.current = newest
    markSeen(chatId, newest).then(onChanged).catch(() => {})
  }, [newest, atEnd, hasNewer, chatId, onChanged])

  // The newest row loaded, for pending bubbles: only a row after it can be theirs.
  const lastIdRef = useRef(0)
  const titleRef = useRef('Messages')
  if (messages?.length) lastIdRef.current = Math.max(lastIdRef.current, messages[messages.length - 1].id)
  // A pending bubble goes once its message is in chat.db (settlePending says how).
  useEffect(() => {
    if (!messages || !pending.length) return
    setPending((list) => {
      // A failed one goes too when its words turn up after all (Messages sent it
      // after osascript gave up), so it never sits beside the real message.
      const { keep, settled } = settlePending(list, messages)
      if (!settled.length) return list
      for (const p of settled) if (p.file?.url) URL.revokeObjectURL(p.file.url)
      return keep
    })
  }, [messages])
  useEffect(() => {
    if (!pending.some((p) => p.state === 'sending')) return
    const t = setInterval(() => setPending((list) => {
      const late = (p: Pending) => p.state === 'sending' && Date.now() - p.at > PENDING_GIVE_UP_MS
      if (!list.some(late)) return list
      return list.map((p) => (late(p) ? { ...p, state: 'failed' as const, error: 'Messages did not record this message. It may not have been sent.' } : p))
    }), 5_000)
    return () => clearInterval(t)
  }, [pending])

  const loadOlder = useCallback(() => {
    if (!messages?.length || loadingOlder || !hasMore) return
    setLoadingOlder(true)
    getThread(chatId, { before: messages[0].id })
      .then((page) => {
        const el = scroller.current
        pendingScroll.current = el ? { kind: 'older', height: el.scrollHeight, top: el.scrollTop } : null
        setMessages((prev) => prependOlder(prev || [], page.messages))
        setHasMore(page.hasMore)
      })
      .catch((e) => { const msg = handle(e); if (msg) setLoadError(msg) })
      .finally(() => setLoadingOlder(false))
  }, [messages, loadingOlder, hasMore, chatId, handle])

  const jumpToLatest = () => {
    if (hasNewer) {
      // The one shared load (toLatest), so a send right after this still waits for it.
      pendingScroll.current = { kind: 'bottom' }
      void toLatest().catch(() => {})
      return
    }
    const el = scroller.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: prefersStill() ? 'auto' : 'smooth' })
  }

  // Keep the reader where they were: at the end if they were at it, on the same
  // message when older ones arrive above, on a hit when landing, else untouched.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !messages) return
    const want = pendingScroll.current
    pendingScroll.current = null
    if (want?.kind === 'older') el.scrollTop = want.top + (el.scrollHeight - want.height)
    else if (want?.kind === 'land') {
      const target = el.querySelector<HTMLElement>(`[data-msg="${want.id}"]`)
      if (target) {
        target.scrollIntoView({ block: 'center' })
        flashElement(matchedPart(target))
        atBottom.current = false
      } else el.scrollTop = el.scrollHeight
    } else if (want?.kind === 'bottom' || atBottom.current) el.scrollTop = el.scrollHeight
    // "N new" counts only messages after the newest one seen before, never older history.
    const last = messages.length ? messages[messages.length - 1].id : 0
    if (!atBottom.current && lastNewest.current && last > lastNewest.current && want?.kind !== 'older') {
      setNewBelow((n) => n + messages.filter((m) => m.id > lastNewest.current).length)
    }
    lastNewest.current = Math.max(lastNewest.current, last)
    onScroll()
  }, [messages, pending.length])

  // The composer growing (a tray of files, a long draft) or the window resizing
  // shrinks the thread: someone reading the end stays at the end.
  useEffect(() => {
    const el = scroller.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (atBottom.current) el.scrollTop = el.scrollHeight })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const end = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK
    atBottom.current = end && !hasNewer
    setAtEnd(end)
    if (end) setNewBelow(0)
    if (el.scrollTop < 240 && hasMore && !loadingOlder) loadOlder()
  }
  // An image finishing late grows the thread; follow it if the reader is at the end.
  const onMediaLoad = useCallback(() => {
    const el = scroller.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
  }, [])

  // A reply's quote: land on the original, loading around it if it is not here.
  const showOriginal = (id: number) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-msg="${id}"]`)
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: prefersStill() ? 'auto' : 'smooth' })
      flashElement(matchedPart(el))
      return
    }
    getThread(chatId, { around: id, limit: 40 }).then((page) => {
      pendingScroll.current = { kind: 'land', id }
      setMessages(page.messages)
      setHasMore(page.hasMore)
      setHasNewer(!!page.hasNewer)
    }).catch(() => {})
  }

  const isGroup = !!(chat?.isGroup ?? summary?.isGroup)
  const items = useMemo(() => layoutThread(messages || [], isGroup), [messages, isGroup])
  const lastMine = useMemo(() => {
    for (let i = (messages?.length || 0) - 1; i >= 0; i--) if (messages![i].fromMe && !messages![i].event) return messages![i].id
    return null
  }, [messages])
  const imageIds = useMemo(() => (messages || []).flatMap((m) => m.attachments.filter((a) => isImage(a) && !a.missing && !a.sticker).map((a) => a.id)), [messages])

  // Opened at an old search hit, the newest messages are not loaded: load them
  // first, so the sent message (and its "Delivered") shows where it belongs.
  // One load of the newest rows at a time: a second caller waits on the first.
  const latestLoad = useRef<Promise<void> | null>(null)
  const loadLatest = async () => {
    const page = await getThread(chatId)
    hasNewerRef.current = false
    setHasNewer(false)
    if (page.messages.length) lastIdRef.current = Math.max(lastIdRef.current, page.messages[page.messages.length - 1].id)
    setMessages(page.messages)
    setHasMore(page.hasMore)
  }
  const toLatest = () => {
    if (!hasNewerRef.current) return Promise.resolve()
    latestLoad.current ??= loadLatest().finally(() => { latestLoad.current = null })
    return latestLoad.current
  }

  const send = useCallback(async (text: string, retryOf?: string): Promise<boolean | 'signed-out'> => {
    const tempId = retryOf || `t${Date.now()}${Math.random().toString(36).slice(2, 6)}`
    await toLatest().catch(() => {})
    const after = lastIdRef.current
    setPending((list) => {
      // A retry keeps what it was queued with: its `after`, and the row it came from
      // (that row's Try again stays hidden while this one is on its way).
      const earlier = list.find((p) => p.tempId === tempId)
      return upsertPending(list, { tempId, text, at: Date.now(), state: 'sending' as const, after: keptAfter(earlier?.after, after), fromRow: earlier?.fromRow })
    })
    pendingScroll.current = { kind: 'bottom' }
    try {
      const out = await sendMessage({ chat: chatId, text })
      // Recorded with an error: chat.db's own row says Not Delivered (with Try
      // again), so the pending copy goes rather than showing the failure twice.
      setPending((list) => (out.recorded && out.failed
        ? list.filter((p) => p.tempId !== tempId)
        : list.map((p) => (p.tempId === tempId ? { ...p, messageId: out.messageId } : p))))
      refresh()
      onChanged()
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // Signed out: nothing reached Messages. The sign-in screen replaces the page at
      // once (no box, no toasts to see), so the bubble stays, failed with Try again: it
      // lives in the store, outside this view, and is there when he is back.
      if (e instanceof AuthError) {
        setPending((list) => list.map((p) => (p.tempId === tempId ? { ...p, state: 'failed', error: SIGNED_OUT } : p)))
        onAuthError()
        return 'signed-out'
      }
      // Refused before it reached Messages (approval code, permission): nothing was
      // sent, so the words go back in the box rather than into a failed bubble.
      if (e instanceof AppleError && (e.status === 401 || e.status === 403 || e.status === 400)) {
        setPending((list) => list.filter((p) => p.tempId !== tempId))
        throw e
      }
      setPending((list) => list.map((p) => (p.tempId === tempId ? { ...p, state: 'failed', error: msg } : p)))
      return false
    }
  }, [chatId, refresh, onChanged, onAuthError])

  // Try again from a failed bubble; a refusal puts the words back in the box.
  const composer = useRef<ComposerHandle | null>(null)
  // The composer showing this chat now, which may belong to a newer Thread (he
  // switched away and back mid-send): words that come back go there.
  useEffect(() => {
    const mine = composer.current
    if (mine) liveComposers.set(chatId, mine)
    return () => { if (liveComposers.get(chatId) === mine) liveComposers.delete(chatId) }
  }, [chatId])
  // Every send in this chat goes one at a time, Try again included, so nothing overtakes.
  const enqueue = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => enqueueSend(chatId, fn), [chatId])
  // Words that came back from a refusal: into the box showing this chat, else its draft.
  const putBack = useCallback((text: string, msg: string) => {
    const live = liveComposers.get(chatId)
    if (live) { live.restore(text, msg); return }
    setDraft(chatId, joinWords(text, getDraft(chatId)))
    pushError(`${titleRef.current}: ${msg} Your words are in that chat's draft.`)
  }, [chatId])
  // Try again (a failed bubble, or a Not Delivered row from chat.db). The bubble turns
  // "Sending…" at once, so its buttons go and a second press cannot queue it twice;
  // it is sent in its turn, and only if it is still there then.
  const retry = useCallback((text: string, tempId?: string, fromRow?: number) => {
    const id = tempId || `t${Date.now()}${Math.random().toString(36).slice(2, 6)}`
    setPending((list) => (tempId
      ? list.map((p) => (p.tempId === id ? { ...p, state: 'queued' as const, error: undefined } : p))
      : [...list, { tempId: id, text, at: Date.now(), state: 'queued' as const, fromRow, after: hasNewerRef.current || !lastIdRef.current ? AFTER_UNKNOWN : lastIdRef.current }]))
    pendingScroll.current = { kind: 'bottom' }
    void enqueue(async () => {
      if (!pendingFor(chatId).some((p) => p.tempId === id)) return true
      const out = await send(text, id)
      if (out === false && !liveComposers.get(chatId)) pushError(`Not sent to ${titleRef.current}: your message is waiting in that chat with Try again.`)
      return out
    }).catch((e) => putBack(text, e instanceof Error ? e.message : String(e)))
  }, [send, enqueue, chatId, setPending, putBack])
  const retryRow = useCallback((m: Message) => retry(m.text, undefined, m.id), [retry])
  const openImage = useCallback((id: number) => setLightbox(imageIds.indexOf(id)), [imageIds])
  // The tray of files to send makes the composer taller: stay at the end if there.
  const keepPinned = useCallback(() => {
    if (!atBottom.current) return
    requestAnimationFrame(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight })
  }, [])

  // A photo or file: shown at once as a pending bubble, sent through the bridge.
  // The bridge answers with the name it staged and the row Messages wrote, which
  // is what the bubble is matched against (never the browser's own spelling).
  const sendOneFile = useCallback(async (file: File, retryOf?: string): Promise<boolean | 'signed-out'> => {
    const tempId = retryOf || `f${Date.now()}${Math.random().toString(36).slice(2, 6)}`
    await toLatest().catch(() => {})
    // Made once, outside the updater (StrictMode runs updaters twice).
    const fresh = retryOf ? null : file.type.startsWith('image/') ? URL.createObjectURL(file) : null
    const after = lastIdRef.current
    setPending((list) => {
      const earlier = list.find((p) => p.tempId === tempId)
      const url = earlier?.file?.url ?? fresh
      return upsertPending(list, { tempId, text: '', at: Date.now(), state: 'uploading' as const, after: keptAfter(earlier?.after, after), file: { name: file.name, url, mime: file.type, blob: file } })
    })
    pendingScroll.current = { kind: 'bottom' }
    try {
      const out = await uploadFile(chatId, file)
      if (out.recorded && out.failed) {
        // chat.db's own row says Not Delivered; the pending copy goes, and its preview with it.
        const url = pendingFor(chatId).find((p) => p.tempId === tempId)?.file?.url
        if (url) URL.revokeObjectURL(url)
        setPending((list) => list.filter((p) => p.tempId !== tempId))
      } else {
        // The give-up clock starts once the upload is done, not while a big file is still going.
        setPending((list) => list.map((p) => (p.tempId === tempId && p.file ? { ...p, state: 'sending', at: Date.now(), messageId: out.messageId, file: { ...p.file, name: out.name } } : p)))
      }
      refresh()
      onChanged()
      return !out.failed
    } catch (e) {
      if (e instanceof AuthError) {
        // Signed out: as for words (send), the bubble stays failed with Try again.
        setPending((list) => list.map((p) => (p.tempId === tempId ? { ...p, state: 'failed', error: SIGNED_OUT } : p)))
        onAuthError()
        return 'signed-out'
      }
      setPending((list) => list.map((p) => (p.tempId === tempId ? { ...p, state: 'failed', error: e instanceof Error ? e.message : String(e) } : p)))
      return false
    }
  }, [chatId, refresh, onChanged, onAuthError])
  const retryFile = useCallback((p: Pending) => {
    if (!p.file) return
    const { blob } = p.file
    setPending((list) => list.map((x) => (x.tempId === p.tempId ? { ...x, state: 'queued' as const, error: undefined } : x)))
    void enqueue(async () => {
      if (!pendingFor(chatId).some((x) => x.tempId === p.tempId)) return
      if ((await sendOneFile(blob, p.tempId)) === false && !liveComposers.get(chatId)) pushError(`Not sent to ${titleRef.current}: ${blob.name} is waiting in that chat with Try again.`)
    })
  }, [enqueue, chatId, setPending, sendOneFile])
  // Remove is offered only on a failed bubble, which no send is working on.
  const dropPending = useCallback((tempId: string) => {
    const url = pendingFor(chatId).find((p) => p.tempId === tempId)?.file?.url
    if (url) URL.revokeObjectURL(url)
    setPending((list) => list.filter((p) => p.tempId !== tempId))
  }, [chatId, setPending])

  // What the composer sends: every bubble shows at once, in order (files, then the
  // words); then the files go one at a time and the words after them. A refusal of
  // the words puts them back in the box, or in this chat's draft if the box is gone.
  const sendBatch = useCallback(async (files: File[], body: string) => {
    const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`
    const fileIds = files.map((_, i) => `f${stamp}${i}`)
    const textId = body ? `t${stamp}` : null
    // Opened at an old search hit, or sent before the thread loaded: the newest rows are
    // read in its turn (below), and until then no row can settle these bubbles. The
    // bubbles and the chain slot are taken now, so two quick sends keep their order.
    const needLatest = hasNewerRef.current || !lastIdRef.current
    // At a search hit, start loading the newest rows now, so the bubbles show there at once.
    if (hasNewerRef.current) void toLatest().catch(() => {})
    const at = Date.now()
    const after = needLatest ? AFTER_UNKNOWN : lastIdRef.current
    // Made once, outside the updater (StrictMode runs updaters twice).
    const urls = files.map((f) => (f.type.startsWith('image/') ? URL.createObjectURL(f) : null))
    setPending((list) => [
      ...list,
      ...files.map((f, i) => ({ tempId: fileIds[i], text: '', at, state: 'queued' as const, after, file: { name: f.name, url: urls[i], mime: f.type, blob: f } })),
      ...(textId ? [{ tempId: textId, text: body, at, state: 'queued' as const, after }] : []),
    ])
    pendingScroll.current = { kind: 'bottom' }
    // One batch at a time, so a second one never overtakes the first in Messages.
    return enqueue(async () => {
      if (needLatest) {
        if (hasNewerRef.current) await toLatest().catch(() => {})
        else if (!lastIdRef.current) {
          const page = await getThread(chatId).catch(() => null)
          if (page?.messages.length) lastIdRef.current = Math.max(lastIdRef.current, page.messages[page.messages.length - 1].id)
        }
        const known = lastIdRef.current
        const mine = new Set([...fileIds, ...(textId ? [textId] : [])])
        if (known) setPending((list) => list.map((p) => (mine.has(p.tempId) && p.after === AFTER_UNKNOWN ? { ...p, after: known } : p)))
      }
      // No view shows this chat now (he moved to another): its bubbles are not on
      // screen, so a failure is said here. A newer view of it shows them itself.
      const gone = () => !liveComposers.get(chatId)
      const failed: string[] = []
      for (let i = 0; i < files.length; i++) {
        const out = await sendOneFile(files[i], fileIds[i])
        if (out === 'signed-out') {
          // Signed out: nothing more goes out. The rest wait, failed with Try again.
          const rest = new Set([...fileIds.slice(i + 1), ...(textId ? [textId] : [])])
          setPending((list) => list.map((p) => (rest.has(p.tempId) ? { ...p, state: 'failed', error: SIGNED_OUT } : p)))
          return
        }
        if (!out) failed.push(files[i].name)
      }
      // A refusal (nothing sent) puts the words back; a failure keeps its bubble with
      // Try again, so the words are not also put in the draft (that would send twice).
      const ok = textId ? await send(body, textId).catch((e) => { putBack(body, e instanceof Error ? e.message : String(e)); return null }) : true
      if (ok === 'signed-out') return
      if (ok === false) failed.push('your message')
      // One notice for the batch, and only when no view shows the chat.
      if (failed.length && gone()) pushError(`Not sent to ${titleRef.current}: ${failed.join(', ')}. ${failed.length > 1 ? 'They are' : 'It is'} waiting in that chat with Try again.`)
    })
  }, [sendOneFile, send, chatId, enqueue, setPending, putBack])

  // A Not Delivered row's Try again hides while its retry is on its way, and for good
  // once the same words of his were delivered after it (sent again, from here or the phone).
  // Only the newest failed row with given words offers it, so a retry that failed again
  // (a second Not Delivered row) never leaves two buttons that would send it twice.
  const retriedRows = useMemo(() => new Set(pending.map((p) => p.fromRow).filter((id): id is number => !!id)), [pending])
  // Words with a bubble of their own (on their way, or failed with its own Try again): no
  // row with them offers Try again meanwhile, even one that only became the newest failed
  // row once the newest rows loaded. Remove gives the row its button back.
  const onItsWay = useMemo(() => new Set(pending.filter((p) => !p.file).map((p) => p.text.trim())), [pending])
  const newestFailed = useMemo(() => {
    const by = new Map<string, number>()
    for (const m of messages || []) if (m.fromMe && m.failed && m.text) by.set(m.text.trim(), m.id)
    return by
  }, [messages])
  // Sent again: the same words of his delivered after it, however long after (a retry
  // the next morning counts). With no time limit a later, unrelated "ok" also hides an
  // old failed "ok"'s button; it still reads Not Delivered, which is the lesser harm
  // than a second Try again that sends the words twice.
  const resent = useCallback((m: Message) => !!messages?.some((x) => x.id > m.id && x.fromMe && !x.failed && x.text.trim() === m.text.trim()), [messages])

  // Tapbacks: only on the chat's newest message, when the helper is ready.
  const newestId = useMemo(() => {
    for (let i = (messages?.length || 0) - 1; i >= 0; i--) if (!messages![i].event) return messages![i].id
    return null
  }, [messages])
  const canReact = useCallback((m: Message) => reactionsReady && !hasNewer && m.id === newestId && !m.unsent, [reactionsReady, hasNewer, newestId])
  const myReaction = (m: Message): ReactionKind | null => {
    const r = [...m.reactions].reverse().find((x) => x.fromMe && REACTION_KINDS.includes(x.type as ReactionKind))
    return (r?.type as ReactionKind) || null
  }
  const react = useCallback(async (m: Message, kind: ReactionKind) => {
    setReacting(m.id)
    try {
      await sendReaction(chatId, m.id, kind)
      refresh()
    } catch (e) {
      if (e instanceof AuthError) { onAuthError(); return }
      pushError(e instanceof Error ? e.message : String(e))
    } finally {
      setReacting(null)
    }
  }, [chatId, refresh, onAuthError])
  const makeTask = useCallback(async (m: Message) => {
    const who = m.fromMe ? 'you' : firstName(m.senderName || m.sender)
    const body = m.text || attachmentWord(m)
    const title = body.replace(/\s+/g, ' ').trim().slice(0, 120)
    try {
      await announcing('board', createBoardTodo)({
        title,
        description: `From ${who} in Messages, ${dividerTime(m.at)}:\n\n${body}\n\n${window.location.origin}/messages?chat=${chatId}`,
      })
      pushSuccess('Task added')
    } catch (e) {
      if (e instanceof AuthError) { onAuthError(); return }
      pushError(e instanceof Error ? e.message : String(e))
    }
  }, [chatId, onAuthError])
  const openMenu = useCallback((m: Message, x: number, top: number, bottom: number, inner: number) => {
    setMenu({ message: m, x, y: top, bottom, inner, mine: m.fromMe, trigger: document.activeElement as HTMLElement | null })
    // On a phone the menu is a sheet at the bottom: scroll the message up above it.
    if (!window.matchMedia?.('(max-width: 720px)').matches) return
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = scroller.current
      const row = el?.querySelector<HTMLElement>(`[data-msg="${m.id}"]`)
      const sheet = document.querySelector<HTMLElement>('.msgs-msg-menu')
      if (!el || !row || !sheet) return
      const over = row.getBoundingClientRect().bottom - (sheet.getBoundingClientRect().top - 16)
      if (over > 0) el.scrollTop += over
    }))
  }, [])

  const title = displayTitle(chat?.title || summary?.title || 'Conversation')
  titleRef.current = title
  const service = chat?.service || summary?.service
  const people = chat?.participants || summary?.participants || []
  const pinned = !!(chat?.pinned ?? summary?.pinned)
  const subtitle = isGroup
    ? people.map((p) => firstName(p.name || p.handle)).join(', ')
    : (people[0] && people[0].name ? formatHandle(people[0].handle) : '')
  const headerChat = chat || summary

  return (
    <div
      className={`msgs-thread ${service === 'SMS' ? 'is-sms' : ''} ${dragging ? 'is-dragging' : ''} ${details && !narrow ? 'has-details' : ''} ${menu ? 'menu-open' : ''}`}
      onDragEnter={(e) => { if (e.dataTransfer.types.includes('Files')) { dragDepth.current++; setDragging(true) } }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }}
      onDrop={(e) => { dragDepth.current = 0; setDragging(false); if (!e.dataTransfer.files.length) return; e.preventDefault(); composer.current?.addFiles([...e.dataTransfer.files]) }}
    >
      {dragging && <div className="msgs-drop" aria-hidden><IconPaperclip size={26} stroke={1.6} />Drop to add to the message</div>}
      <header className="msgs-thread-head">
        {narrow && (
          <button type="button" className="msgs-icon-btn msgs-back" onClick={onBack} aria-label="Back to conversations">
            <IconChevronLeft size={24} stroke={2} aria-hidden />
          </button>
        )}
        {headerChat && <ChatAvatar chat={headerChat} size={narrow ? 34 : 36} />}
        <div className="msgs-thread-title">
          <strong>{title}</strong>
          <span className="muted">{[service === 'SMS' ? 'Text Message' : 'iMessage', subtitle].filter(Boolean).join(' · ')}</span>
        </div>
        <button type="button" className={`msgs-icon-btn ${details ? 'is-on' : ''}`} onClick={() => setDetails((v) => !v)} aria-pressed={details} aria-label="Details" title="Details">
          <IconInfoCircle size={20} stroke={1.7} aria-hidden />
        </button>
        {onTogglePin && (
          <button type="button" className={`msgs-icon-btn ${pinned ? 'is-on' : ''}`} onClick={() => onTogglePin(!pinned)} aria-pressed={pinned} aria-label={pinned ? 'Unpin conversation' : 'Pin conversation'} title={pinned ? 'Unpin' : 'Pin'}>
            {pinned ? <IconPinFilled size={18} aria-hidden /> : <IconPin size={19} stroke={1.7} aria-hidden />}
          </button>
        )}
      </header>

      <div className="msgs-scroll" ref={scroller} onScroll={onScroll}>
        <div className="msgs-log">
          {loadError && !messages && <p className="msgs-inline-error" role="alert">{loadError}</p>}
          {!messages && !loadError && <ThreadSkeleton />}
          {hasMore && <div className="msgs-older" aria-live="polite">{loadingOlder ? 'Loading earlier messages…' : <button type="button" onClick={loadOlder}>Load earlier messages</button>}</div>}
          {messages && messages.length === 0 && !pending.length && (
            <div className="msgs-empty-thread">
              {headerChat && <ChatAvatar chat={headerChat} size={64} />}
              <strong>{title}</strong>
              <span className="muted">No messages yet. Say hello.</span>
            </div>
          )}
          {items.map(({ message: m, divider, showSender, first, last }) => (
            <React.Fragment key={m.id}>
              {divider && <div className="msgs-divider">{divider}</div>}
              {unreadFrom === m.id && <div className="msgs-new-line" role="separator"><span>New messages</span></div>}
              {m.event || m.unsent ? (
                <div className="msgs-event" data-msg={m.id}>
                  {m.event || `${m.fromMe ? 'You' : firstName(m.senderName || m.sender)} unsent a message`}
                </div>
              ) : (
                <MessageRow
                  m={m} isGroup={isGroup} showSender={showSender} first={first} last={last}
                  receipt={m.failed ? 'Not Delivered' : m.id === lastMine && !pending.length ? receiptText(m, isGroup) : null}
                  participantPhoto={people.find((p) => p.handle === m.sender)?.photo}
                  onOpenImage={openImage}
                  onMediaLoad={onMediaLoad}
                  onShowOriginal={showOriginal}
                  onRetry={retryRow}
                  canRetry={m.failed && !!m.text && newestFailed.get(m.text.trim()) === m.id && !retriedRows.has(m.id) && !onItsWay.has(m.text.trim()) && !resent(m)}
                  onMenu={openMenu}
                  reactable={canReact(m)}
                  reacting={reacting === m.id}
                  menuTarget={menu?.message.id === m.id}
                  onShowReplies={setReplies}
                />
              )}
            </React.Fragment>
          ))}
          {/* Opened at an old search hit: bubbles wait at the bottom of the newest messages;
              a line here says so and goes there. */}
          {hasNewer && pending.length > 0 && (
            <button type="button" className={`msgs-pending-hint ${pending.some((p) => p.state === 'failed') ? 'is-failed' : ''}`} onClick={jumpToLatest}>
              {pending.some((p) => p.state === 'failed')
                ? `${pending.filter((p) => p.state === 'failed').length} not delivered · Show`
                : 'Sending… · Show'}
            </button>
          )}
          {!hasNewer && pending.map((p, i) => (
            <div key={p.tempId} className={`msgs-msg mine ${i === 0 ? 'first' : ''} last is-pending ${p.state === 'failed' ? 'is-failed' : ''}`}>
              <div className="msgs-line">
                {p.state === 'failed' && <IconExclamationCircleFilled className="msgs-fail-mark" size={20} aria-label="Not delivered" />}
                <div className="msgs-part">
                  {p.file ? (p.file.url ? <img className="msgs-pending-img" src={p.file.url} alt="" onLoad={onMediaLoad} /> : <div className="msgs-bubble">{p.file.name}</div>) : <div className="msgs-bubble">{p.text}</div>}
                </div>
              </div>
              {p.state !== 'failed' && i === pending.length - 1 && <span className="msgs-receipt">Sending…</span>}
              {p.state === 'failed' && (
                <span className="msgs-receipt is-failed">
                  Not Delivered{p.error ? ` · ${p.error}` : ''} · <button type="button" onClick={() => (p.file ? retryFile(p) : retry(p.text, p.tempId))}>Try again</button>
                  {' · '}<button type="button" onClick={() => dropPending(p.tempId)}>Remove</button>
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      {(!atEnd || hasNewer) && messages && (
        <button type="button" className={`msgs-jump ${newBelow ? 'has-new' : ''}`} onClick={jumpToLatest} aria-label="Jump to the latest message">
          <IconArrowDown size={16} stroke={2} aria-hidden />{newBelow ? `${newBelow} new` : hasNewer ? 'Latest' : ''}
        </button>
      )}

      <Composer ref={composer} chatId={chatId} sms={service === 'SMS'} name={isGroup ? title : firstName(title)} onSendBatch={sendBatch} onTray={keepPinned} />
      {lightbox !== null && lightbox >= 0 && <Lightbox ids={imageIds} index={lightbox} onIndex={setLightbox} onClose={() => setLightbox(null)} />}
      {menu && (
        <MessageMenu
          target={menu} canReact={canReact(menu.message) && reacting === null} current={myReaction(menu.message)}
          note={canReact(menu.message) ? null : reactionsReady ? (menu.message.id === newestId ? null : 'Tapbacks from Totem reach the newest message only.') : reactionsNote}
          onReact={react} onMakeTask={makeTask} onClose={() => { menu.trigger?.focus?.(); setMenu(null) }}
        />
      )}
      {replies?.guid && <Replies chatId={chatId} original={replies} isGroup={isGroup} onClose={() => setReplies(null)} onAuthError={onAuthError} />}
      {details && headerChat && <Details chat={headerChat} narrow={narrow} onClose={() => setDetails(false)} onAuthError={onAuthError} />}
    </div>
  )
}

function ThreadSkeleton() {
  return (
    <div className="msgs-skeleton" aria-label="Loading messages" role="status">
      {[62, 40, 75, 30, 54].map((w, i) => <span key={i} className={i % 2 ? 'mine' : ''} style={{ width: `${w}%` }} />)}
    </div>
  )
}

interface RowProps {
  m: Message
  /** The message menu is open on this one: it stays lit while the thread dims. */
  menuTarget?: boolean
  isGroup: boolean
  showSender: boolean
  first: boolean
  last: boolean
  receipt: string | null
  participantPhoto?: boolean
  onOpenImage: (id: number) => void
  onMediaLoad: () => void
  onShowOriginal: (id: number) => void
  onRetry: (m: Message) => void
  /** A Not Delivered row offers Try again unless a retry of it is on its way or its words went since. */
  canRetry?: boolean
  onMenu: (m: Message, x: number, top: number, bottom: number, inner: number) => void
  /** The newest message, with the helper ready: the hover shows a React button. */
  reactable: boolean
  reacting: boolean
  onShowReplies: (m: Message) => void
}

/** Which part of a message a tapback is on: attachments are parts 0…n-1, the text is part n. */
/** The part of a message a search hit or a reply points at: its words, else its first part. */
function matchedPart(row: HTMLElement): HTMLElement {
  return row.querySelector<HTMLElement>('.msgs-part:not(.is-media)') || row.querySelector<HTMLElement>('.msgs-part') || row
}

function reactionsByPart(m: Message): Map<'media' | 'text' | 'link', MessageReaction[]> {
  const out = new Map<'media' | 'text' | 'link', MessageReaction[]>()
  const n = m.attachments.length
  for (const r of m.reactions) {
    const where = m.link ? 'link' : !m.text ? 'media' : n && (r.part ?? 0) < n ? 'media' : 'text'
    out.set(where, [...(out.get(where) || []), r])
  }
  return out
}

const MessageRow = React.memo(function MessageRow({ m, isGroup, showSender, first, last, receipt, participantPhoto, onOpenImage, onMediaLoad, onShowOriginal, onRetry, canRetry, onMenu, reactable, reacting, menuTarget, onShowReplies }: RowProps) {
  const line = useRef<HTMLDivElement>(null)
  // The menu sits beside the message, never over it (Actions.tsx places it from this box).
  const open = () => { const el = line.current?.querySelector<HTMLElement>('.msgs-stack') || line.current; if (el) { const r = el.getBoundingClientRect(); onMenu(m, mine ? r.left : r.right, r.top, r.bottom, mine ? r.right : r.left) } }
  const press = useMessageMenu(() => open())
  const openFrom = () => open()
  const jumbo = !m.attachments.length && !m.link ? jumboEmoji(m.text) : 0
  // On a phone there is no hover: a tap on a bubble shows its time.
  const [showTime, setShowTime] = useState(false)
  const parts = reactionsByPart(m)
  const time = new Date(m.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const mine = m.fromMe
  const withAvatar = isGroup && !mine
  return (
    <div className={`msgs-msg ${mine ? 'mine' : 'theirs'} ${first ? 'first' : ''} ${last ? 'last' : ''} ${m.reactions.length ? 'has-tb' : ''} ${m.failed ? 'is-failed' : ''} ${showTime ? 'show-time' : ''} ${menuTarget ? 'is-menu-target' : ''}`} data-msg={m.id}>
      {showSender && <span className="msgs-sender">{firstName(m.senderName || m.sender)}</span>}
      {m.replyTo && (
        <button type="button" className={`msgs-quote ${m.replyTo.fromMe ? 'of-mine' : 'of-theirs'}`} onClick={() => onShowOriginal(m.replyTo!.id)} title="Show the original message">
          <span className="msgs-quote-who">{m.replyTo.fromMe ? 'You' : firstName(m.replyTo.senderName)}</span>
          <span className="msgs-quote-text">{m.replyTo.text || (m.replyTo.attachment ? (isImage(m.replyTo.attachment) ? 'Photo' : 'Attachment') : 'Message')}</span>
        </button>
      )}
      <div className="msgs-line" ref={line} {...press} onClick={(e) => {
        if (window.matchMedia?.('(hover: none)').matches && !(e.target as HTMLElement).closest('a, button, video, audio')) setShowTime((v) => !v)
      }}>
        {withAvatar && (last ? <PersonAvatar name={m.senderName} handle={m.sender} photo={participantPhoto} size={28} className="msgs-run-avatar" /> : <span className="msgs-run-avatar is-spacer" />)}
        {m.failed && <IconExclamationCircleFilled className="msgs-fail-mark" size={20} aria-label="Not delivered" />}
        <div className="msgs-stack">
          {m.attachments.length > 0 && (
            <div className="msgs-part is-media">
              <Attachments items={m.attachments} onOpenImage={onOpenImage} onLoad={onMediaLoad} />
              {parts.get('media') && <Tapbacks reactions={parts.get('media')!} mine={mine} />}
            </div>
          )}
          {m.text && (
            <div className={`msgs-part ${jumbo ? 'is-jumbo' : ''}`}>
              {jumbo
                ? <div className={`msgs-jumbo n${jumbo}`} title={time}>{m.text}</div>
                : <div className="msgs-bubble" title={time}><Linkified text={m.text} /></div>}
              {parts.get('text') && <Tapbacks reactions={parts.get('text')!} mine={mine} />}
            </div>
          )}
          {m.app && !m.text && !m.attachments.length && (
            <div className="msgs-part">
              <div className="msgs-bubble is-app" title={time}><strong>{m.app}</strong><span>Open it on your iPhone or Mac</span></div>
              {parts.get('text') && <Tapbacks reactions={parts.get('text')!} mine={mine} />}
            </div>
          )}
          {m.link && (
            <div className="msgs-part is-link">
              <LinkCard link={m.link} onLoad={onMediaLoad} />
              {parts.get('link') && <Tapbacks reactions={parts.get('link')!} mine={mine} />}
            </div>
          )}
        </div>
        <time className="msgs-time" dateTime={m.at}>{time}</time>
        <span className="msgs-hover">
          {reactable && <button type="button" className="msgs-hover-btn" onClick={openFrom} disabled={reacting} aria-label="React" title="React"><IconMoodSmile size={17} stroke={1.7} aria-hidden /></button>}
          <button type="button" className="msgs-hover-btn" onClick={openFrom} aria-label="More" title="More"><IconDots size={17} stroke={1.7} aria-hidden /></button>
        </span>
        {reacting && <span className="msgs-reacting" aria-hidden />}
      </div>
      {(m.edited || m.replyCount) && (
        <span className="msgs-meta">
          {m.edited && <span>Edited</span>}
          {m.replyCount ? <button type="button" className="msgs-replies-link" onClick={() => onShowReplies(m)}>{m.replyCount} {m.replyCount === 1 ? 'Reply' : 'Replies'}</button> : null}
        </span>
      )}
      {showTime && <span className="msgs-tap-time">{dividerTime(m.at)}</span>}
      {reacting && <span className="msgs-receipt is-reacting" role="status">Reacting… Messages comes to the front on the Mac for a moment.</span>}
      {receipt && (
        <span className={`msgs-receipt ${m.failed ? 'is-failed' : ''}`}>
          {receipt}{canRetry && <> · <button type="button" onClick={() => onRetry(m)}>Try again</button></>}
        </span>
      )}
    </div>
  )
})

const URL_RE = /(https?:\/\/[^\s<]+[^\s<.,;:!?)"'\]])/g

/** Message text with its web links clickable. */
function Linkified({ text }: { text: string }) {
  const parts = text.split(URL_RE)
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1
        ? <a key={i} href={p} target="_blank" rel="noreferrer noopener">{p}</a>
        : <React.Fragment key={i}>{p}</React.Fragment>))}
    </>
  )
}

export function useAutosize(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`
  }, [value])
  return ref
}

/** Enter sends, Shift+Enter is a new line; nothing fires mid-IME composition. */
export const isSendKey = (e: React.KeyboardEvent) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing

interface ComposerHandle { restore: (text: string, error: string) => void; addFiles: (files: File[]) => void }
// The composer on screen for each chat, so a send from a Thread that has since unmounted
// (he switched away and back) puts its words back where he can see them.
const liveComposers = new Map<number, ComposerHandle>()
const SIGNED_OUT = 'Signed out. Sign in, then Try again.'
// A retried bubble keeps the `after` it was queued with, unless that was not known yet.
const keptAfter = (earlier: number | undefined, now: number) => (earlier !== undefined && earlier !== AFTER_UNKNOWN ? earlier : now)

const Composer = React.forwardRef(function Composer(
  { chatId, sms, name, onSendBatch, onTray }: { chatId: number; sms: boolean; name: string; onSendBatch: (files: File[], text: string) => Promise<void>; onTray?: () => void },
  handle: React.Ref<ComposerHandle>,
) {
  const [text, setText] = useState(() => getDraft(chatId))
  // What restore() last put in the box, to keep returned words in order.
  const restored = useRef<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [files, setFiles] = useState<{ file: File; url: string | null }[]>([])
  const [draftError, setDraftError] = useState<string | null>(null)
  const [draftOpen, setDraftOpen] = useState(false)
  const [context, setContext] = useState('')
  const [drafting, setDrafting] = useState(false)
  const request = useRef<AbortController | null>(null)
  const brief = useRef<HTMLTextAreaElement>(null)
  const [beforeDraft, setBeforeDraft] = useState<string | null>(null)
  const ref = useAutosize(text)
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => { setDraft(chatId, text) }, [chatId, text])
  useEffect(() => { if (window.matchMedia?.('(pointer: fine)').matches) ref.current?.focus() }, [chatId])
  const filesRef = useRef(files)
  filesRef.current = files
  useEffect(() => () => { for (const f of filesRef.current) if (f.url) URL.revokeObjectURL(f.url) }, [])
  const addFiles = (list: File[]) => {
    onTray?.()
    const add = list.filter((f) => f.size > 0).slice(0, 10).map((file) => ({ file, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : null }))
    if (add.length) setFiles((now) => [...now, ...add].slice(0, 10))
    ref.current?.focus()
  }
  const stopDraft = () => {
    request.current?.abort()
    setDrafting(false)
  }
  React.useImperativeHandle(handle, () => ({
    restore(body: string, err: string) {
      stopDraft()
      setBeforeDraft(null)
      // Never drops words: what he typed since stays, under the message that came back.
      // A box holding only words put back before keeps their order (A, then B).
      setText((now) => {
        const next = restored.current !== null && now === restored.current ? joinWords(now, body) : joinWords(body, now)
        restored.current = next
        return next
      })
      setError(err)
    },
    addFiles,
  }), [])

  const send = () => {
    if (draftOpen) return
    const body = text.trim()
    if (!body && !files.length) return
    setContext('')
    setError(null)
    setBeforeDraft(null)
    // The box empties at once; the thread shows every bubble as "Sending…" in order.
    const queue = files.map((f) => f.file)
    for (const f of files) if (f.url) URL.revokeObjectURL(f.url)
    setFiles([])
    setText('')
    ref.current?.focus()
    void onSendBatch(queue, body)
  }

  const closeDraft = () => {
    stopDraft()
    setDraftOpen(false)
    setDraftError(null)
    ref.current?.focus()
  }

  const draft = async () => {
    if (drafting) return
    const controller = new AbortController()
    request.current = controller
    brief.current?.focus()
    setDrafting(true)
    setDraftError(null)
    try {
      const out = await draftReply(chatId, text, context.trim(), controller.signal)
      if (controller.signal.aborted) return
      setBeforeDraft(text)
      setText(out.text)
      setDraftOpen(false)
      ref.current?.focus()
    } catch (e) {
      if (!controller.signal.aborted) setDraftError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!controller.signal.aborted) setDrafting(false)
    }
  }

  return (
    <div className="msgs-compose" onKeyDown={(e) => {
      if (draftOpen && e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); closeDraft() }
    }}>
      {error && <p className="msgs-send-error" role="alert">{error}</p>}
      {draftOpen && (
        <div className="msgs-brief">
          <label>
            What should the text say?
            <textarea
              ref={brief} autoFocus rows={2} value={context} readOnly={drafting}
              placeholder="Write a good night text. I loved our walk after dinner."
              onChange={(e) => setContext(e.target.value)}
              onKeyDown={(e) => { if (isSendKey(e)) { e.preventDefault(); void draft() } }}
            />
          </label>
          {draftError && <p className="msgs-send-error" role="alert">{draftError}</p>}
          <div className="msgs-brief-actions">
            <button type="button" className="btn" onClick={() => { setContext(''); closeDraft() }}>Cancel</button>
            <button type="button" className="btn primary" onClick={draft} disabled={drafting}>
              {drafting ? 'Drafting…' : context.trim() || text.trim() ? 'Generate draft' : 'Draft a reply'}
            </button>
          </div>
        </div>
      )}
      {!draftOpen && beforeDraft !== null && (
        <p className="msgs-draft-note" role="status">
          <IconSparkles size={13} stroke={1.8} aria-hidden /> Drafted by Totem. Edit it, then send.
          <button type="button" onClick={() => { setText(beforeDraft); setBeforeDraft(null) }}>Undo</button>
        </p>
      )}
      {files.length > 0 && (
        <div className="msgs-compose-files">
          {files.map((f, i) => (
            <span key={i} className="msgs-compose-file">
              {f.url ? <img src={f.url} alt="" /> : <span className="msgs-compose-file-name">{f.file.name}</span>}
              <button type="button" aria-label={`Remove ${f.file.name}`} onClick={() => setFiles((now) => { if (now[i]?.url) URL.revokeObjectURL(now[i].url!); return now.filter((_, j) => j !== i) })}><IconX size={12} stroke={2.4} /></button>
            </span>
          ))}
        </div>
      )}
      <div className={`msgs-compose-box ${drafting ? 'is-drafting' : ''}`}>
        <button type="button" className="msgs-compose-tool" onClick={() => picker.current?.click()} aria-label="Add a photo or file" title="Add a photo or file">
          <IconPaperclip size={18} stroke={1.7} aria-hidden />
        </button>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles([...(e.target.files || [])]); e.target.value = '' }} />
        <textarea
          ref={ref}
          rows={1}
          value={text}
          readOnly={draftOpen}
          placeholder={drafting ? 'Totem is drafting…' : sms ? 'Text Message' : 'iMessage'}
          aria-label={`Message ${name}`}
          onChange={(e) => { setText(e.target.value); if (beforeDraft !== null && !e.target.value) setBeforeDraft(null) }}
          onPaste={(e) => { const list = [...e.clipboardData.files]; if (list.length) { e.preventDefault(); addFiles(list) } }}
          onKeyDown={(e) => { if (isSendKey(e)) { e.preventDefault(); if (!e.repeat) send() } }}
        />
        <button
          type="button" className="msgs-compose-tool is-draft" onClick={() => { if (draftOpen) closeDraft(); else { onTray?.(); setDraftOpen(true) } }}
          aria-label="Draft with Totem" title={draftOpen ? 'Close draft instructions' : 'Draft with Totem'} aria-expanded={draftOpen}
        >
          {drafting ? <span className="msgs-send-spin is-dark" aria-hidden /> : <IconSparkles size={18} stroke={1.7} aria-hidden />}
          <span className="msgs-compose-tool-label">Draft</span>
        </button>
        <button type="button" className={`msgs-send ${sms ? 'sms' : ''}`} onClick={send} disabled={(!text.trim() && !files.length) || draftOpen} aria-label="Send">
          <Hi icon={ArrowUpIcon} size={17} strokeWidth={2.4} />
        </button>
      </div>
    </div>
  )
})
