import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useHosts } from '../hosts/store'
import TaskBadge from '../work/TaskBadge'
import { findTask, useWork } from '../work/state'
import { AgentGroup, useThreadAgents } from './AgentsPanel'
import { host } from './BrowserPanel'
import ProjectIcon from './ProjectIcon'
import { attentionOf, attentionStatus } from './attention'
import { IconBrandGithub, IconDeviceDesktop, IconHome, IconWorld } from './icons'
import { useOnScreen } from './onScreen'
import { placeLabel } from './sidebar'
import { browsingFrame, showBrowser, threadChoice, threadTitle, useChat } from './store'
import { ProviderLogo, TI, formatDuration, useDismiss } from './ui'
import type { ChatThread } from './types'

export function useThreadDetails(blocked: boolean) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number>()
  const cancel = useCallback(() => window.clearTimeout(timer.current), [])
  const close = useCallback(() => { cancel(); setOpen(false) }, [cancel])
  useEffect(() => cancel, [cancel])
  useEffect(() => { if (blocked) close() }, [blocked, close])
  const trigger = {
    onPointerEnter(e: React.PointerEvent) {
      if (blocked || e.pointerType === 'touch') return
      cancel()
      timer.current = window.setTimeout(() => setOpen(true), 350)
    },
    onPointerLeave() {
      cancel()
      if (open) timer.current = window.setTimeout(close, 160)
    },
    onFocus(e: React.FocusEvent) {
      if (!blocked && e.target.matches(':focus-visible')) { cancel(); setOpen(true) }
    },
    onBlur(e: React.FocusEvent) {
      if (!(e.relatedTarget as Element | null)?.closest?.('.sb-details')) close()
    },
    onClickCapture: close,
  }
  return { open: open && !blocked, trigger, cancel, close }
}

function TaskDetails({ id }: { id: string }) {
  const issue = useWork(() => findTask(id)?.todo?.issueLink)
  return <>
    <TaskBadge taskRef={id} />
    {issue && <a className="sb-detail" href={issue.url} target="_blank" rel="noopener noreferrer">
      <TI icon={IconBrandGithub} size={16} />{issue.repo}#{issue.number}
    </a>}
  </>
}

export function RunTime({ start }: { start: number }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => tick(n => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [])
  return <span className="sb-elapsed">{formatDuration(Date.now() - start)}</span>
}

function ChatDetails({ t, onOpen }: { t: ChatThread; onOpen: () => void }) {
  const projects = useChat(s => s.projects)
  const project = projects.find(p => p.id === t.projectId)
  const models = useChat(s => s.models)
  const run = useChat(s => s.runs[t.id])
  const needs = attentionOf(t, useChat(s => s.handoffs[t.id]))
  const agents = useThreadAgents(t.id)
  const frame = useChat(s => s.handoffs[t.id] ? s.browser[t.id] : browsingFrame(s, t.id))
  const inView = useOnScreen().open.has(t.id)
  const { provider, row, settings } = threadChoice(t)
  const model = models[provider]?.find(m => m.id === settings.modelId)?.name || settings.modelId
  const last = [...t.messages].reverse().find(m => m.role === 'assistant')
  const machine = useHosts(s => t.host ? s.hosts.find(h => h.id === t.host)?.name : s.serverName)
  const mentionedPr = last?.content.match(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b(?!…)/i)
  return <>
    <button type="button" className="sb-detail-title" onClick={onOpen}>{threadTitle(t)}</button>
    <div className="sb-detail">{project ? <ProjectIcon p={project} size={16} /> : <TI icon={IconHome} size={16} />}{placeLabel(t, projects) || 'Home'}</div>
    {(machine || t.host) && <div className="sb-detail"><TI icon={IconDeviceDesktop} size={16} />{machine || (last?.host === t.host && last?.hostName) || t.host}</div>}
    <div className="sb-detail">
      <ProviderLogo driver={row?.driver || provider} name={row?.name || provider} />
      {[model || row?.name || provider, settings.effort].filter(Boolean).join(' · ')}
    </div>
    {t.taskId && <TaskDetails id={t.taskId} />}
    {mentionedPr && <a className="sb-detail" href={mentionedPr[0]} target="_blank" rel="noopener noreferrer"><TI icon={IconBrandGithub} size={16} />PR in reply · {mentionedPr[1]}#{mentionedPr[2]}</a>}
    {(needs || run) && <div className={needs ? 'sb-needs' : 'sb-working'}>
      {needs ? attentionStatus(needs) : run.activity || 'Working'} {run && <RunTime start={run.startedAt} />}
    </div>}
    {last?.status === 'error' && <div className="sb-detail-error">{last.error || 'Reply failed'}</div>}
    {!!agents.length && <AgentGroup key={t.id} tools={agents.map(e => e.part)} onOpen={onOpen} />}
    {frame && <button type="button" className="sb-detail-page" onClick={() => { onOpen(); showBrowser(true) }}>
      <span className="sb-detail"><TI icon={IconWorld} size={16} />{host(frame.url) || 'Browser'}</span>
      {(!inView || frame.previewHidden) && <img src={frame.image} alt={frame.title || 'Browser preview'} decoding="async" />}
    </button>}
  </>
}

export default function ThreadDetails({ t, anchor, details, onOpen }: {
  t: ChatThread; anchor: React.RefObject<HTMLElement>; details: ReturnType<typeof useThreadDetails>; onOpen: () => void
}) {
  const pop = useRef<HTMLDivElement>(null)
  const { close, cancel } = details
  const dismiss = useCallback((how: 'outside' | 'escape') => {
    if (how === 'escape' && pop.current?.contains(document.activeElement)) anchor.current?.querySelector<HTMLElement>('.vc-thread-main')?.focus()
    close()
  }, [anchor, close])
  useDismiss(true, pop, dismiss)
  useLayoutEffect(() => {
    const row = anchor.current!
    const el = pop.current!
    const place = () => {
      const r = row.getBoundingClientRect()
      const right = innerWidth - r.right
      const left = r.left
      const beside = Math.max(left, right) >= el.offsetWidth + 16
      const x = right >= el.offsetWidth + 16 ? r.right + 8 : left - el.offsetWidth - 8
      el.style.left = (beside ? x : Math.max(8, Math.min(left, innerWidth - el.offsetWidth - 8))) + 'px'
      const below = innerHeight - r.bottom >= r.top
      el.style.maxHeight = beside ? '' : Math.max(0, (below ? innerHeight - r.bottom : r.top) - 16) + 'px'
      const top = beside ? r.top : below ? r.bottom + 8 : r.top - el.offsetHeight - 8
      el.style.top = Math.max(8, Math.min(top, innerHeight - el.offsetHeight - 8)) + 'px'
    }
    const scroll = (e: Event) => { if (e.target instanceof Element && e.target.contains(row)) close() }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' && row.contains(document.activeElement)) {
        e.preventDefault()
        pop.current?.querySelector('button')?.focus()
      }
    }
    place()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    ro?.observe(el)
    ro?.observe(row)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', scroll, true)
    row.addEventListener('keydown', key)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', scroll, true)
      row.removeEventListener('keydown', key)
    }
  }, [anchor, close])
  return createPortal(
    <div ref={pop} role="group" aria-label="Chat details" className="sb-details"
      onPointerEnter={cancel} onPointerLeave={details.trigger.onPointerLeave} onFocus={cancel}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) close() }}
      onClickCapture={e => { if ((e.target as Element).closest('a, button:not(.vc-agent-group-head)')) close() }}>
      <ChatDetails t={t} onOpen={onOpen} />
    </div>, document.body)
}
