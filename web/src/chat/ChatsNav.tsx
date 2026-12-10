import React, { useCallback, useMemo, useRef, useState } from 'react'
import { useChat, openProject, setActive, createProject } from './store'
import { useLiveIds } from './liveIds'
import { setSidebarScope, useScope } from './chatsScope'
import ProjectIcon from './ProjectIcon'
import { TI } from './ui'
import { IconChevronDown, IconFolderPlus, IconHome, IconLayoutList, IconArrowUpRight, IconX } from './icons'
import { pushError } from '../toast'
import { ThreadItem, ShelfSection, useNow } from './ThreadList'
import ChatsPanelDrafts from './ChatsPanelDrafts'
import ComboPicker, { type ComboItem } from '../work/ComboPicker'
import { folderOrder } from '../work/groups'
import { attentionOf } from './attention'
import { keptOpenId } from './settle'
import { useTaskData, TaskGroupRows, TaskSections, TasksEmpty, SnoozedShelf, NavSeg, type PickTask } from '../tasksnav/parts'
import { dueNow, playByTask, t3InPlay, t3SnoozedRows, withT3, type T3Row } from '../tasksnav/lists'
import T3ThreadItem from '../work/T3ThreadItem'
import { setChatsOrder, useChatsOrder } from '../tasksnav/order'
import { pickTask } from '../tasksnav/pick'
import { sidebarLists, placeLabel, scopeLabel, inScope, inPlay, type SidebarScope } from './sidebar'
import type { ChatThread, Project } from './types'

// The chats panel, T3 Code's way (sidebar.ts has the rules): one list of every
// chat in every project and folder, nothing filed away out of sight. Unsent
// drafts first, then Pinned, then everything still in play (latest first), then
// the shelves at the bottom: Working (open), Snoozed and Settled (folded). Each
// live chat is a card naming where it lives and what it is doing, with its
// linked task under the title, as T3 shows a thread's pull request.
//
// Recent / By task at the top orders what is in play: latest first, or (the default)
// chats on one task gathered under it, latest group first, with the owner's next
// tasks under the chats (tasksnav/). A task's row starts a chat for it; its zzz
// snoozes it. The T3 Code threads linked to open tasks are listed among the chats,
// drawn as they are, and open in T3 Code (work/T3ThreadItem.tsx).
//
// The scope button narrows the list to one project (with its folders) or Home,
// the way T3's project filter does; it never moves him anywhere, and the open
// project's page is one click from it. Totems' own chats are not here: they
// live on the Totems page (the rail).

// The scope lives in chatsScope.ts; these names are still imported from here.
export { setSidebarScope, newChatInScope } from './chatsScope'

const ALL = '__all__'
const HOME = '__home__'

/** The scope button: All chats, Home, or one project or folder, searchable, with "New project …". */
function ScopeBar({ value, projects, outside, onOpenPage }: { value: SidebarScope; projects: Project[]; outside: boolean; onOpenPage: () => void }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => setOpen(false), [])
  const project = value !== 'all' && value !== 'home' ? projects.find((p) => p.id === value) : undefined
  const items = useMemo<ComboItem[]>(() => [
    { key: ALL, label: 'All chats', icon: <TI icon={IconLayoutList} size={16} /> },
    { key: HOME, label: 'Home', icon: <TI icon={IconHome} size={16} />, muted: true },
    ...folderOrder(projects).map((p, i) => {
      const parent = p.parentId ? projects.find((x) => x.id === p.parentId) : undefined
      return { key: p.id, label: p.name, icon: <ProjectIcon p={p} size={16} />, indent: !!parent, searchDetail: parent?.name, keywords: parent?.name, section: i === 0 ? 'Projects' : undefined }
    }),
  ], [projects])
  const make = async (name: string) => {
    try { const p = await createProject({ name }, { open: false }); setSidebarScope(p.id); openProject(p.id) } catch (e: any) { pushError(`Couldn't create it: ${e.message}`) }
  }
  return (
    <div className="sb-scope">
      <button ref={btn} type="button" className={`sb-scope-btn ${value !== 'all' ? 'on' : ''}`} onClick={() => setOpen((v) => !v)} aria-haspopup="listbox" aria-expanded={open} title="Show every chat, or one project's">
        {project ? <ProjectIcon p={project} size={14} /> : <TI icon={value === 'home' ? IconHome : IconLayoutList} size={14} />}
        <span className="sb-scope-name">{scopeLabel(value, projects)}</span>
        {/* Something outside the scope is waiting on him: say so, so nothing hides behind the filter. */}
        {outside && <span className="vc-reply-dot" aria-label="A chat outside this view is waiting on you" title="A chat outside this view is waiting on you" />}
        <TI icon={IconChevronDown} size={13} className="sb-scope-chev" />
      </button>
      {project && (
        <button type="button" className="vc-icon-btn sm" onClick={() => { openProject(project.id); onOpenPage() }} aria-label={`Open ${project.name}`} title={`${project.name}: files, instructions and memory`}>
          <TI icon={IconArrowUpRight} size={15} />
        </button>
      )}
      {value !== 'all' && (
        <button type="button" className="vc-icon-btn sm" onClick={() => setSidebarScope('all')} aria-label="Show all chats" title="Show all chats">
          <TI icon={IconX} size={14} />
        </button>
      )}
      <ComboPicker
        open={open} anchor={btn as React.RefObject<HTMLElement>} onClose={close} label="Show chats in"
        items={items} value={value === 'all' ? ALL : value === 'home' ? HOME : value}
        placeholder="Search projects…" empty="No matching projects."
        onPick={(key) => setSidebarScope(key === ALL ? 'all' : key === HOME ? 'home' : key)}
        create={(q) => [{ key: 'new-project', label: `New project “${q}”`, icon: <TI icon={IconFolderPlus} size={16} /> }]}
        onAction={(key, q) => { if (key === 'new-project' && q) void make(q) }}
      />
    </div>
  )
}

type Place = { project: Project | null; label: string }

/**
 * A chat's place for its row, one object per project for as long as the projects are
 * the same, so a row's `place` prop stays the same object across renders.
 */
function usePlaces(projects: Project[]) {
  return useMemo(() => {
    const cache = new Map<string, Place>()
    return (t: ChatThread): Place => {
      const key = t.projectId || ''
      let place = cache.get(key)
      if (!place) {
        place = { project: t.projectId ? projects.find((p) => p.id === t.projectId) || null : null, label: placeLabel(t, projects) }
        cache.set(key, place)
      }
      return place
    }
  }, [projects])
}

/**
 * Everything under "New chat" in the panel and the phone drawer. `chatShowing`: the chat page is
 * on screen, so the open chat is in sight and keeps its place (settle.ts keptOpenId); on another
 * page it is just the chat last opened, and settles like any other.
 */
export function ChatsNav({ onOpenChat, chatShowing = true }: { onOpenChat: () => void; chatShowing?: boolean }) {
  const threads = useChat((s) => s.threads)
  const projects = useChat((s) => s.projects)
  // Which chats are running, as a string: the run objects change with every streamed word.
  const running = useLiveIds()
  const handoffs = useChat((s) => s.handoffs)
  const activeId = useChat((s) => s.activeId)
  const openedSettled = useChat((s) => s.openedSettled)
  const autoDays = useChat((s) => s.prefs.autoSettleDays ?? 3)
  const loaded = useChat((s) => s.loaded)
  const scoped = useScope(projects)
  const now = useNow(threads)
  // Stable for the rows' memo (ThreadItem), whatever the caller passes: the phone drawer's is made each render.
  const onOpenRef = useRef(onOpenChat)
  onOpenRef.current = onOpenChat
  const open = useCallback((id: string) => { setActive(id); onOpenRef.current() }, [])
  const placeOf = usePlaces(projects)
  const live = useCallback((id: string) => running.has(id), [running])
  const needsYou = useCallback((t: ChatThread) => !!attentionOf(t, handoffs[t.id]), [handoffs])
  const lists = useMemo(
    () => sidebarLists(threads, { now, autoDays, live, needsYou, openId: chatShowing ? keptOpenId(activeId, openedSettled) : null, activeId, scope: scoped, projects }),
    [threads, now, autoDays, live, needsYou, activeId, openedSettled, chatShowing, scoped, projects],
  )
  // Waiting on him somewhere the scope hides (finished and unread, or asking).
  const outside = useMemo(() => scoped !== 'all' && threads.some((t) => !t.totemId && !inScope(t, scoped, projects) && ((t.needsReply && !running.has(t.id)) || !!attentionOf(t, handoffs[t.id]))), [threads, scoped, projects, running, handoffs])
  const card = (t: ChatThread) => <ThreadItem key={t.id} t={t} card now={now} active={t.id === activeId} live={running.has(t.id)} onOpen={open} place={placeOf(t)} />
  const slim = (shelf: 'snoozed' | 'settled') => (t: ChatThread) => <ThreadItem key={t.id} t={t} shelf={shelf} now={now} active={t.id === activeId} live={running.has(t.id)} onOpen={open} place={placeOf(t)} />
  // By task: the tasks in the panel's scope, and the chats in play gathered under theirs.
  const order = useChatsOrder()
  const byTask = order === 'task'
  const d = useTaskData(scoped, now)
  const pick = useCallback<PickTask>((ref) => { pickTask(ref); onOpenRef.current() }, [])
  const due = dueNow(d.sections)
  const { pinned, inbox, working, snoozed, settled } = lists
  // T3 Code threads on the open tasks in the scope, listed with the chats while their task is open.
  const t3 = useMemo(() => t3InPlay(d.tasks, scoped, projects, now), [d.tasks, scoped, projects, now])
  const t3Card = (r: T3Row) => {
    const project = r.task.folderId ? projects.find((p) => p.id === r.task.folderId) || null : null
    return <T3ThreadItem key={r.key} row={r} card place={{ project, label: placeLabel({ projectId: r.task.folderId ?? undefined }, projects) }} />
  }
  // Snoozed ones wait on the Snoozed shelf with the chats, as a snoozed chat does.
  const t3Snoozed = useMemo(() => t3SnoozedRows(d.tasks, scoped, projects, now), [d.tasks, scoped, projects, now])
  const recent = useMemo(() => (byTask ? [] : withT3(inbox, t3, now)), [byTask, inbox, t3, now])
  // Everything in play (Working too), latest first, gathered under the task each chat works on.
  const play = useMemo(() => (byTask ? playByTask(inPlay(lists, now), d.tasks, t3, now) : []), [byTask, lists, now, d.tasks, t3])
  const grouped = useMemo(() => new Set(play.flatMap((i) => (i.kind === 'task' ? [i.group.task.ref] : []))), [play])
  const nothing = !pinned.length && !inbox.length && !working.length && !t3.length
  const draftsProject = scoped !== 'all' && scoped !== 'home' ? scoped : null
  const tasksBadge = due > 0 ? <span className="tn-badge" title={`${due} task${due === 1 ? '' : 's'} due today or overdue`}>{due}</span> : null
  // By task folds Working into the list, so its shelf is left out there.
  const workingShelf = !byTask && working.length > 0
  const shelves = (
    <>
      {workingShelf && (
        <ShelfSection kind="working" scope={scoped} threads={working} activeId={activeId} first>
          {(rows) => rows.map(card)}
        </ShelfSection>
      )}
      {(snoozed.length > 0 || t3Snoozed.length > 0) && (
        <ShelfSection kind="snoozed" scope={scoped} threads={snoozed} activeId={activeId} first={!workingShelf}
          more={t3Snoozed.map((r) => <T3ThreadItem key={r.key} row={r} />)}>
          {(rows) => rows.map(slim('snoozed'))}
        </ShelfSection>
      )}
      {settled.length > 0 && (
        <ShelfSection kind="settled" scope={scoped} threads={settled} activeId={activeId} first={!workingShelf && !snoozed.length && !t3Snoozed.length}>
          {(rows) => rows.map(slim('settled'))}
        </ShelfSection>
      )}
    </>
  )
  const empty = loaded && nothing && (
    <div className="vc-threads-empty">
      {snoozed.length || settled.length || t3Snoozed.length ? 'All settled. Nothing is waiting on you.' : scoped === 'all' ? 'Your chats will show up here.' : 'Chats here will show up in this list.'}
    </div>
  )
  let list: React.ReactNode
  if (byTask) {
    // The panel's list with chats on the same task gathered under it, then the next tasks.
    list = (
      <div className="vc-threads-list sb-list tn-list">
        <ChatsPanelDrafts projectId={draftsProject} homeOnly={scoped === 'home'} onOpen={onOpenChat} />
        {pinned.length > 0 && <div className="sb-pinned" aria-label="Pinned">{pinned.map(card)}</div>}
        {pinned.length > 0 && play.length > 0 && <div className="sb-divider" role="separator" />}
        {play.map((i) => (i.kind === 'task'
          ? <TaskGroupRows key={i.group.task.ref} group={i.group} d={d} pick={pick} activeId={activeId} onOpen={open} />
          : card(i.chat)))}
        {empty}
        <div className="tn-next">
          <TaskSections d={d} pick={pick} skip={grouped} />
          <TasksEmpty d={d} />
          <SnoozedShelf d={d} pick={pick} />
        </div>
        {shelves}
      </div>
    )
  } else {
    list = (
      <div className="vc-threads-list sb-list">
        <ChatsPanelDrafts projectId={draftsProject} homeOnly={scoped === 'home'} onOpen={onOpenChat} />
        {pinned.length > 0 && <div className="sb-pinned" aria-label="Pinned">{pinned.map(card)}</div>}
        {pinned.length > 0 && recent.length > 0 && <div className="sb-divider" role="separator" />}
        {recent.map((i) => (i.kind === 'chat' ? card(i.chat) : t3Card(i.row)))}
        {empty}
        {shelves}
      </div>
    )
  }
  return (
    <div className="vc-threads sb-panel">
      <div className="tn-top">
        <NavSeg label="Order chats" value={order} onChange={setChatsOrder} options={[
          { id: 'recent', label: 'Recent', title: 'Every chat, latest first' },
          { id: 'task', label: <>By task{tasksBadge}</>, title: 'Chats gathered under their task, your next tasks below' },
        ]} />
      </div>
      <ScopeBar value={scoped} projects={projects} outside={outside} onOpenPage={onOpenChat} />
      {list}
    </div>
  )
}
