// The chat screen's draft (web chat/useChatDrafts.ts; the logic is the shared
// lib/chat/draftsShared.ts): which draft the composer shows, its words, its files
// in the tray, and what happens to it on New chat, "Start in", `$`, send, a failed
// follow-up and a discarded unsent message.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import { createProject, getState, openProject, startTaskDraft, useChat } from '../../lib/chat/store'
import { draftKeyAt, placeKey } from '../../lib/chat/drafts'
import {
  arrive, keepEdit as keepEditIn, ownedBy, placeFor, placeOfThread, returnFollowUp, returnUnsent, takeForSend as takeOut, trayOf, writeTray,
  type ChatView,
} from '../../lib/chat/draftsShared'
import { pushError, pushToast } from '../../lib/toast'
import { placeAfter, stripTyped, type Destination } from '../../lib/chat/destinations'
import { taskHome } from '../work/state'
import { drafts, useDraftState, useMissingUploads, setShownDraft, takeOpenedDraft, openDraft, onDraftOpened, onNewChatRequest } from './appDrafts'
import type { ComposerHandle, FollowUpPayload } from './Composer'
import type { Attachment, ChatThread, Project } from '../../lib/chat/types'

const NO_FILES: Attachment[] = []
const sameFiles = (a: Attachment[], b: Attachment[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id)
export const fileNames = (list: Attachment[]) => list.map((a) => a.name).join(', ')

export function useChatDrafts({ activeId, active, scopeProject, draftTaskId, draftKind, setDraftKind, composer, focused, editing, onEditFiles, onNewChat, onMoved }: {
  activeId: string | null
  active: ChatThread | null
  /** The project or folder the drawer is in: a new chat starts there. */
  scopeProject: Project | undefined
  draftTaskId: string | null
  draftKind: 'regular' | 'temporary'
  setDraftKind: (k: 'regular' | 'temporary') => void
  composer: React.RefObject<ComposerHandle | null>
  focused: boolean
  /** A queued message is being edited in the composer: the tray is its files, not the draft's. */
  editing: boolean
  onEditFiles: (list: Attachment[]) => void
  /** "New chat" asked for from outside the screen (the drawer). */
  onNewChat: () => void
  /** A new chat's draft moved to another place under a new key: what was picked for it (`$pin`, `$snooze`) goes along. */
  onMoved?: (from: string, to: string) => void
}) {
  const state = useDraftState()
  const missing = useMissingUploads()
  const projects = useChat((s) => s.projects)
  const newPlace = useMemo(() => placeFor({ taskId: draftTaskId, projectId: scopeProject?.id ?? null }, projects), [draftTaskId, scopeProject?.id, scopeProject?.parentId]) // eslint-disable-line react-hooks/exhaustive-deps
  const newTemporary = !scopeProject && !draftTaskId && draftKind === 'temporary'
  const draftKey = activeId || draftKeyAt(state, newPlace, newTemporary)
  const rec = state.drafts[draftKey]
  const at = useMemo(() => (active ? { place: placeOfThread(active, projects) } : { place: newPlace, temporary: newTemporary }), [active?.id, active?.projectId, active?.taskId, projects, newPlace, newTemporary]) // eslint-disable-line react-hooks/exhaustive-deps
  const keyRef = useRef(draftKey)
  keyRef.current = draftKey
  const atRef = useRef(at)
  atRef.current = at

  const setInput = useCallback((v: string) => drafts.write(keyRef.current, { text: v }, atRef.current), [])

  // --- New chat --------------------------------------------------------------
  // "New chat" (anywhere) and arriving at a place from a chat or another place show
  // that place's draft if it is still empty, else a fresh one; the draft with words
  // in it stays a row in the drawer. A row opened shows its own draft instead.
  const [freshAsked, setFreshAsked] = useState(0)
  const askFresh = useCallback(() => setFreshAsked((n) => n + 1), [])
  const viewPlace = activeId ? null : placeKey(newPlace, newTemporary)
  const lastView = useRef<ChatView | null>(null)
  useLayoutEffect(() => {
    const was = lastView.current
    lastView.current = { activeId, place: viewPlace, fresh: freshAsked }
    arrive(was, lastView.current, { takeOpened: takeOpenedDraft, keyAt: () => drafts.keyAt(newPlace, newTemporary), fresh: () => drafts.fresh(newPlace, newTemporary) })
  }, [activeId, viewPlace, freshAsked]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onDraftOpened((temporary) => setDraftKind(temporary ? 'temporary' : 'regular')), [setDraftKind])
  const onNewChatRef = useRef(onNewChat)
  onNewChatRef.current = onNewChat
  useEffect(() => onNewChatRequest(() => onNewChatRef.current()), [])
  // The drawer marks the new-chat draft on screen and keeps its row in place.
  useEffect(() => { setShownDraft(focused && !activeId ? draftKey : null) }, [focused, activeId, draftKey])

  // --- moving a new chat's draft ("Start in", `$`) ----------------------------
  /** The same draft, words and files, now at that place. `ghost`: a ghost chat's draft, which is Home's. */
  function placeDraft(next: { taskId: string | null; projectId: string | null }, ghost = false, from = draftKey) {
    setDraftKind(ghost ? 'temporary' : 'regular')
    const key = drafts.move(from, placeFor(next, getState().projects), ghost)
    if (key !== from) onMoved?.(from, key)
    if (drafts.get().drafts[key]) { openDraft(key); return }
    if (next.taskId) startTaskDraft(next.taskId, next.projectId)
    else openProject(next.projectId)
  }
  /** "Start in" a project. */
  const startIn = (id: string) => placeDraft({ taskId: null, projectId: id })
  /** `$` (lib/chat/destinations.ts): the words, less the `$…`, and the tray's files go to the picked place. */
  const pickDestination = (d: Destination, text: string, _caret?: number, token?: string): Promise<boolean> | void => {
    if (d.kind === 'new-folder') return newFolder(d, text, token)
    drafts.write(draftKey, { text }, at)
    placeDraft(placeAfter(d, { taskId: draftTaskId, projectId: scopeProject?.id ?? null }, taskHome), d.kind === 'ghost')
    requestAnimationFrame(() => composer.current?.focus())
  }

  /**
   * "New folder …" once Create was pressed (the composer asked first): make the
   * folder or project, then move the draft there, keeping a task it was being
   * started for. If he moved on while it was being made, it is made and he stays.
   */
  async function newFolder(d: Extract<Destination, { kind: 'new-folder' }>, text: string, token?: string) {
    const key = draftKey
    const place = at
    const taskId = draftTaskId
    let project: Project
    try {
      project = await createProject({ name: d.name, ...(d.parent ? { parentId: d.parent.id } : {}) }, { open: false })
    } catch (e: any) {
      // The `$…` is still in the words, so he can try again or change it.
      pushError(`Couldn't make “${d.name}”: ${e?.message || e}`)
      return false
    }
    // Made: the words lose the `$…` only now, from the words as they stand (he may have typed on meanwhile).
    const now = drafts.get().drafts[key]?.text
    const words = token && now != null ? stripTyped(now, token) ?? now : text
    drafts.write(key, { text: words }, place)
    if (keyRef.current !== key) { pushToast(`Made “${project.name}”.`, 'success'); return true }
    placeDraft({ taskId, projectId: project.id }, false, key)
    requestAnimationFrame(() => composer.current?.focus())
    return true
  }

  // --- sending ---------------------------------------------------------------
  /**
   * The draft leaves the composer as it is sent. Returns what puts it back if the
   * bridge refuses the message. Files the bridge had lost were not in the tray; say so.
   */
  function takeForSend(): (() => void) | undefined {
    const { putBack, lost } = takeOut(drafts, draftKey, missing)
    if (lost.length) pushError(`Sent without ${fileNames(lost)}: no longer on the server.`)
    return putBack
  }
  /** A follow-up (queue, steer) that fails after he moved to another chat goes back into the draft it came from. */
  const fromDraft = (fn: (p: FollowUpPayload) => Promise<boolean> | boolean) => async (p: FollowUpPayload) => {
    const key = keyRef.current
    const place = atRef.current.place
    const ok = await fn(p)
    if (ok || keyRef.current === key) return ok
    returnFollowUp(drafts, key, place, p, Date.now())
    return true
  }
  /**
   * A message that never reached the bridge, discarded (in the open chat) or
   * retried and refused (`refusedIn`): its words and files go back into the chat's
   * draft, or, for a new chat the bridge never had, into a new-chat draft where it
   * would have started; a discard opens that one.
   */
  const onDiscarded = (text: string, attachments: Attachment[] = [], refusedIn?: string) => {
    const t = refusedIn ? getState().threads.find((x) => x.id === refusedIn) : active
    if (!t) return
    const live = getState().threads.find((x) => x.id === t.id)
    const { key, kept } = returnUnsent(drafts, { thread: t, live, refusedIn, projects: getState().projects, text, attachments, now: Date.now() })
    if (refusedIn) return
    if (!kept) openDraft(key)
    requestAnimationFrame(() => composer.current?.focus())
  }

  // --- the tray --------------------------------------------------------------
  // The tray is the open draft's files (or a queued message's, while it is
  // edited). The composer says when they change; they go back in whenever the
  // draft or its files change under it (another chat, Undo, a refused send).
  // Files the bridge no longer has never enter it.
  const trayRef = useRef<Attachment[]>(NO_FILES)
  const unfinishedRef = useRef(0)
  useLayoutEffect(() => () => drafts.uploading(null), [editing])
  const editingRef = useRef(editing)
  editingRef.current = editing
  const missingRef = useRef(missing)
  missingRef.current = missing
  const onEditFilesRef = useRef(onEditFiles)
  onEditFilesRef.current = onEditFiles
  const onAttachmentsChange = useCallback((list: Attachment[], unfinished: number) => {
    trayRef.current = list
    unfinishedRef.current = unfinished
    if (editingRef.current) { onEditFilesRef.current(list); return }
    drafts.uploading(unfinished ? keyRef.current : null, atRef.current)
    writeTray(drafts, keyRef.current, list, missingRef.current, atRef.current)
  }, [])
  /** Put a queued message's files in the tray for editing. */
  const showEditFiles = (files: Attachment[]) => {
    trayRef.current = files
    composer.current?.setAttachments(files)
  }
  const draftFiles = rec?.attachments || NO_FILES
  const { tray: trayFiles, lost: missingFiles } = useMemo(() => trayOf(draftFiles, missing), [draftFiles, missing])
  const shownKey = useRef(draftKey)
  useLayoutEffect(() => {
    const moved = shownKey.current !== draftKey
    shownKey.current = draftKey
    if (editing) return
    if (moved && drafts.isUploading(draftKey)) return
    if (moved) drafts.uploading(null)
    if (!moved && sameFiles(trayFiles, trayRef.current)) return
    if (moved && unfinishedRef.current) pushError('A file that hadn’t finished uploading wasn’t kept with that draft.')
    trayRef.current = trayFiles
    if (moved) unfinishedRef.current = 0
    // A file only this draft holds is deleted when he removes it from the tray.
    composer.current?.setAttachments(trayFiles, ownedBy(drafts.get(), draftKey), !moved)
  }, [draftKey, trayFiles, editing]) // eslint-disable-line react-hooks/exhaustive-deps
  const removeMissing = () => drafts.write(draftKey, { attachments: draftFiles.filter((a) => !missing.has(a.id)) }, at)

  /** Keep a queued message's edit as the chat's draft, unless the chat has one. */
  const keepEdit = (threadId: string, text: string, files: Attachment[]) => keepEditIn(drafts, threadId, text, files, atRef.current)

  return {
    draftKey, input: rec?.text || '', setInput, askFresh, startIn, pickDestination, takeForSend, fromDraft, onDiscarded,
    onAttachmentsChange, showEditFiles, missingFiles, removeMissing, keepEdit,
  }
}
