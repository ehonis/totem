import { POWER_NAMES } from './models'
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import Markdown, { StreamingMarkdown } from '../components/Markdown'
import TotemProposal from './TotemProposal'
import ChangeCard from './ChangeCard'
import { QuestionsRecord } from './QuestionsPanel'
import SecretCard from './SecretCard'
import ApprovalRow from './ApprovalRow'
import InboxCardRow from './InboxCardRow'
import { outcomeLabel } from './inboxCards'
import { isAskTool } from './questions'
import { isRenderTool } from './visuals'
import VisualFrame from './VisualFrame'
import CompactionMark from './CompactionMark'
import WorkLog from './WorkLog'
import { foldWork } from './workFold'
import { AgentGroup } from './AgentsPanel'
import TurnStats from './TurnStats'
import type { ApprovalPart, Attachment, ChangePart, ChatMessage, CompactionPart, InboxPart, Part, ProviderRow, QuestionsPart, SecretPart, SteerPart, ToolPart, VisualPart } from './types'
import { TI, ProviderLogo, formatDuration } from './ui'
import { IconAlertCircle,
  IconCopy, IconCheck, IconRefresh, IconVolume, IconPencil, IconFileText, IconFileTypePdf, IconClipboardText,
  IconPlayerPause, IconBolt, IconDeviceDesktop, IconMicrophone, IconX, IconArrowForwardUp, IconArrowUpRight,
} from './icons'
import { readMessageAloud, speechSupported } from './speech'
import { FileCard } from './ArtifactPanel'
import { openArtifact, setActive } from './store'
import { downloadUrl } from '../downloads'
import { useSmoothText } from './smooth'
import { useTextTicks } from './ticks'
import { getChatCommands, subscribeChatCommands } from '../studio'
import { RefText, chipInfo } from './RefChip'
import { formatSize, plainRefs } from './refs'
import Spark, { WorkingLine } from './Spark'
import { foldTotemCalls, type TotemAnswer } from './totemReply'
import { TotemIcon, useTotemDirectory } from '../totems/shared'

// --- attachments ---------------------------------------------------------------

export function AttachmentChip({ a, onOpen, onRemove, status, progress, asking }: {
  a: { name: string; kind: string; mime: string; size: number; url?: string; preview?: string }
  onOpen?: () => void
  onRemove?: () => void
  status?: 'uploading' | 'ready' | 'error'
  progress?: number
  /** Its × is asking first (the composer's remove confirm): marked so it is clear which. */
  asking?: boolean
}) {
  if (a.kind === 'image' && a.url) {
    return (
      <div className={`vc-thumb ${status || ''}${asking ? ' asking' : ''}`}>
        <button type="button" className="vc-thumb-img" onClick={onOpen} title={a.name}>
          <img src={a.url} alt={a.name} loading="lazy" />
        </button>
        {status === 'uploading' && <span className="vc-thumb-progress" style={{ ['--p' as any]: `${Math.round((progress || 0) * 100)}%` }} />}
        {onRemove && <button type="button" className="vc-chip-x" onClick={onRemove} aria-label={`Remove ${a.name}`}><TI icon={IconX} size={12} /></button>}
      </div>
    )
  }
  const icon = a.kind === 'text' ? IconClipboardText : /pdf/.test(a.mime) ? IconFileTypePdf : IconFileText
  const pasted = /^Pasted text/i.test(a.name)
  return (
    <div className={`vc-file ${status || ''}${asking ? ' asking' : ''}`}>
      <button type="button" className="vc-file-main" onClick={onOpen} title={a.name}>
        <span className="vc-file-icon"><TI icon={icon} size={18} /></span>
        <span className="vc-file-text">
          <span className="vc-file-name">{pasted ? (a.preview || 'Pasted text') : a.name}</span>
          <span className="vc-file-meta">{status === 'uploading' ? `Uploading ${Math.round((progress || 0) * 100)}%` : status === 'error' ? 'Upload failed' : pasted ? `Pasted · ${formatSize(a.size)}` : `${(a.name.split('.').pop() || 'file').toUpperCase()} · ${formatSize(a.size)}`}</span>
        </span>
      </button>
      {onRemove && <button type="button" className="vc-chip-x" onClick={onRemove} aria-label={`Remove ${a.name}`}><TI icon={IconX} size={12} /></button>}
    </div>
  )
}

export function Lightbox({ src, alt, onClose }: { src: string; alt?: string; onClose: () => void }) {
  useEffect(() => {
    // On document, ahead of a side panel's window listener, and marked, so the panel stays open (chat/escape.ts).
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  // On <body>: the chat's scroller is a size container, which makes it the box a
  // `position: fixed` inside it fills, so the image was sized and placed against
  // the scrolled log instead of the window.
  return createPortal(
    <div className="vc-lightbox" onClick={onClose} role="dialog" aria-label={alt || 'Image'}>
      <img src={src} alt={alt || ''} onClick={(e) => e.stopPropagation()} />
      <button type="button" className="vc-lightbox-close" onClick={onClose} aria-label="Close"><TI icon={IconX} size={20} /></button>
      <a className="vc-lightbox-download" href={downloadUrl(src)} download={alt || 'image'} onClick={(e) => e.stopPropagation()}>Download image</a>
    </div>,
    document.body,
  )
}

function openAttachment(a: Attachment, setLightbox: (s: { src: string; alt: string }) => void) {
  if (!a.url) return
  if (a.kind === 'image') setLightbox({ src: a.url, alt: a.name })
  // Documents open in the canvas beside the chat, like the ones Totem makes.
  else openArtifact({ uploadId: a.id, name: a.name, mime: a.mime, url: a.url, size: a.size })
}

// --- user ----------------------------------------------------------------------

// Messages sent with the retired Task mode / Use this computer toggles keep their badge.
const MODE_BADGE: Record<string, { icon: any; label: string }> = {
  task: { icon: IconBolt, label: 'Task' },
  computer: { icon: IconDeviceDesktop, label: 'Computer use' },
}

/**
 * Every command a message can cite, under both prefixes (the bridge accepts
 * either), for drawing `/name` as a skill rather than as text.
 */
export function useMentionSet() {
  const catalog = useSyncExternalStore(subscribeChatCommands, getChatCommands, getChatCommands)
  return useMemo(() => {
    const set = new Set<string>()
    for (const c of catalog) { const name = c.cmd.slice(1).toLowerCase(); set.add(`/${name}`); set.add(`$${name}`) }
    return set
  }, [catalog])
}

/** His words: each skill he cited tinted, each file he named a chip from the message's own attachments. */
function MessageText({ text, attachments, onOpen }: { text: string; attachments?: Attachment[]; onOpen?: (a: Attachment) => void }) {
  const known = useMentionSet()
  const commands = useSyncExternalStore(subscribeChatCommands, getChatCommands, getChatCommands)
  const describe = useCallback((mention: string) => {
    const c = commands.find((x) => x.cmd.slice(1).toLowerCase() === mention.slice(1))
    return c ? `${c.title}${c.source ? ` · ${c.source} skill` : ''}\n${c.desc}` : undefined
  }, [commands])
  return <RefText text={text} attachments={attachments} known={known} describe={describe} onOpen={onOpen} />
}

// The box for editing a sent message is the composer's editor, so its chips stay chips.
const PromptEditor = lazy(() => import('./editor/PromptEditor'))

export function UserMessage({ m, canEdit, onEdit, onRetry, onDiscard }: { m: ChatMessage; canEdit: boolean; onEdit: (text: string) => void; onRetry?: () => void; onDiscard?: () => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(m.content)
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const known = useMentionSet()
  const lookup = useMemo(() => {
    const byId = new Map((m.attachments || []).map((a) => [a.id, chipInfo(a)]))
    return (id: string) => byId.get(id)
  }, [m.attachments])
  const open = useCallback((a: Attachment) => openAttachment(a, setLightbox), [])
  const badge = m.mode ? MODE_BADGE[m.mode] : null
  // His decision on an inbox card, written by the bridge for the agent: a label, and his note if he wrote one.
  const outcome = outcomeLabel(m)
  if (outcome) {
    return (
      <div className="vc-steer vc-inbox-outcome" data-land={`msg:${m.id}`}>
        <div className="vc-steer-label" title={m.content}><TI icon={IconArrowForwardUp} size={12} />{outcome.label}</div>
        {outcome.text && <div className="vc-bubble"><MessageText text={outcome.text} /></div>}
      </div>
    )
  }
  return (
    <div className={`vc-row vc-user ${m.unsent ? 'unsent' : ''}`} data-land={`msg:${m.id}`}>
      {!!m.attachments?.length && (
        <div className="vc-user-attachments">
          {m.attachments.map((a) => <AttachmentChip key={a.id} a={a} onOpen={() => open(a)} />)}
        </div>
      )}
      {editing ? (
        <div className="vc-edit">
          <Suspense fallback={<div className="vc-ed" />}>
            <PromptEditor
              value={draft}
              onChange={setDraft}
              lookup={lookup}
              known={known}
              label="Edit message"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Escape') { setEditing(false); setDraft(m.content); return true }
                if (e.key === 'Enter' && !e.shiftKey) { if (draft.trim()) { setEditing(false); onEdit(draft.trim()) } return true }
                return false
              }}
            />
          </Suspense>
          <div className="vc-edit-actions">
            <button type="button" className="vc-btn ghost" onClick={() => { setEditing(false); setDraft(m.content) }}>Cancel</button>
            <button type="button" className="vc-btn primary" disabled={!draft.trim()} onClick={() => { setEditing(false); onEdit(draft.trim()) }}>Send</button>
          </div>
        </div>
      ) : m.content ? (
        <div className="vc-bubble">
          {(badge || m.voice) && (
            <span className="vc-bubble-badge">
              {badge && <><TI icon={badge.icon} size={13} />{badge.label}</>}
              {m.voice && <><TI icon={IconMicrophone} size={13} />Voice</>}
            </span>
          )}
          <MessageText text={m.content} attachments={m.attachments} onOpen={open} />
        </div>
      ) : null}
      {m.unsent && (
        <div className="vc-unsent" role="status">
          <TI icon={IconAlertCircle} size={15} />
          <span>Not sent{m.sendError && m.sendError !== 'Not sent' ? ` · ${m.sendError}` : ''}. Saved on this device.</span>
          {onRetry && <button type="button" className="vc-btn sm primary" onClick={onRetry}>Try again</button>}
          {onDiscard && <button type="button" className="vc-btn sm ghost" onClick={onDiscard}>Edit</button>}
        </div>
      )}
      {!editing && m.content && !m.unsent && (
        <div className="vc-actions vc-actions-user">
          <button type="button" className="vc-act" title={copied ? 'Copied' : 'Copy'} onClick={() => { navigator.clipboard?.writeText(plainRefs(m.content)); setCopied(true); setTimeout(() => setCopied(false), 1200) }}>
            <TI icon={copied ? IconCheck : IconCopy} size={15} />
          </button>
          {canEdit && <button type="button" className="vc-act" title="Edit" onClick={() => { setDraft(m.content); setEditing(true) }}><TI icon={IconPencil} size={15} /></button>}
        </div>
      )}
      {lightbox && <Lightbox {...lightbox} onClose={() => setLightbox(null)} />}
    </div>
  )
}

// --- assistant -------------------------------------------------------------------

type Block = { kind: 'text'; text: string; key: string } | { kind: 'tools'; tools: ToolPart[]; key: string } | { kind: 'agents'; tools: ToolPart[]; key: string } | { kind: 'image'; part: any; key: string } | { kind: 'file'; part: any; key: string } | { kind: 'proposal'; part: any; key: string } | { kind: 'change'; part: ChangePart; key: string } | { kind: 'steer'; part: SteerPart; key: string } | { kind: 'totem'; answer: TotemAnswer; key: string } | { kind: 'questions'; part: QuestionsPart; key: string } | { kind: 'secret'; part: SecretPart; key: string } | { kind: 'approval'; part: ApprovalPart; key: string } | { kind: 'inbox'; part: InboxPart; key: string } | { kind: 'visual'; part: VisualPart; key: string } | { kind: 'compaction'; part: CompactionPart; key: string }

// A totem proposal arrives as a fenced block while streaming; the bridge turns it
// into a card when the reply settles. Until then, don't show the raw JSON.
const PROPOSAL_FENCE = /```totem-proposal[\s\S]*?(```|$)/g

function blocks(parts: Part[]): Block[] {
  const out: Block[] = []
  // A totem asked in the chat speaks for itself: one message per ask, not a tool row.
  const totems = foldTotemCalls(parts)
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (totems.skip.has(i)) continue
    const answer = totems.at.get(i)
    if (answer) out.push({ kind: 'totem', answer, key: `k${i}` })
    // The questions themselves stand for the call that asked them.
    else if (p.type === 'tool' && isAskTool(p.tool)) continue
    // So does a chart for the call that showed it; a failed call keeps its card.
    else if (p.type === 'tool' && isRenderTool(p.tool) && p.status !== 'error') continue
    else if (p.type === 'visual') out.push({ kind: 'visual', part: p, key: `v${i}` })
    else if (p.type === 'questions') out.push({ kind: 'questions', part: p, key: `q${i}` })
    // A tool call waiting on (or decided by) the owner stands on its own, never folded.
    else if (p.type === 'secret') out.push({ kind: 'secret', part: p, key: p.id })
    else if (p.type === 'approval') out.push({ kind: 'approval', part: p, key: `ap${i}` })
    // An inbox proposal it staged: the approval card, on its own (InboxCardRow.tsx).
    else if (p.type === 'inbox') out.push({ kind: 'inbox', part: p, key: `ib${i}` })
    // A call that started another agent stands on its own, never folded into the
    // steps; agents started back to back share one group.
    else if (p.type === 'tool' && p.agent) {
      const last = out[out.length - 1]
      if (last?.kind === 'agents') last.tools.push(p)
      else out.push({ kind: 'agents', tools: [p], key: `a${i}` })
    }
    else if (p.type === 'tool') {
      const last = out[out.length - 1]
      if (last?.kind === 'tools') last.tools.push(p)
      else out.push({ kind: 'tools', tools: [p], key: `w${i}` })
    } else if (p.type === 'image') out.push({ kind: 'image', part: p, key: `i${i}` })
    else if (p.type === 'file') out.push({ kind: 'file', part: p, key: `f${i}` })
    else if (p.type === 'totem-proposal') out.push({ kind: 'proposal', part: p, key: `p${i}` })
    else if (p.type === 'change-pr') out.push({ kind: 'change', part: p, key: `c${i}` })
    else if (p.type === 'steer') out.push({ kind: 'steer', part: p, key: `s${i}` })
    // The context was compacted here: a divider, never folded into the steps.
    else if (p.type === 'compaction') out.push({ kind: 'compaction', part: p, key: `cm${i}` })
    else if (p.type === 'text' && p.text) {
      const last = out[out.length - 1]
      // Two text parts with no tool between them are one paragraph run.
      if (last?.kind === 'text') last.text += p.text
      else out.push({ kind: 'text', text: p.text, key: `t${i}` })
    }
  }
  for (const b of out) if (b.kind === 'text') b.text = b.text.replace(PROPOSAL_FENCE, '')
  return out
}

/** A totem's answer in the chat, under its name: what the host's totems__ask brought back. */
function TotemSays({ answer: a, live }: { answer: TotemAnswer; live: boolean }) {
  const dir = useTotemDirectory()
  const known = a.totemId ? dir.get(a.totemId) : undefined
  const name = a.name || known?.name || 'A totem'
  const waiting = a.status === 'asking' || a.status === 'working'
  return (
    <div className={`vc-totem-say ${a.status}`}>
      <div className="vc-totem-say-head" title={a.question ? `Asked: ${a.question}` : undefined}>
        <span className="vc-totem-say-icon"><TotemIcon name={a.icon || known?.iconName} size={15} /></span>
        <span className="vc-totem-say-name">{name}</span>
        {waiting && (live ? <span className="vc-totem-say-state"><Spark size={12} />{a.status === 'working' ? 'still working' : 'thinking'}</span> : <span className="vc-totem-say-state">no answer</span>)}
      </div>
      {a.status === 'done' && <Markdown text={a.reply || '(nothing to say)'} />}
      {a.status === 'error' && <div className="vc-totem-say-error">Couldn’t answer: {a.error}</div>}
    </div>
  )
}

/** What the owner sent mid-reply, where it landed: his bubble and files, under T3 Code's "Steer" label. */
function SteerNote({ part }: { part: SteerPart }) {
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)
  const how = part.via === 'restart' ? 'Steered the active turn: it was interrupted and carried on with this' : 'Steered the active turn'
  return (
    <div className="vc-steer">
      <div className="vc-steer-label" title={how}><TI icon={IconArrowForwardUp} size={12} />Steer</div>
      {!!part.attachments?.length && (
        <div className="vc-user-attachments">
          {part.attachments.map((a) => <AttachmentChip key={a.id} a={a} onOpen={() => openAttachment(a, setLightbox)} />)}
        </div>
      )}
      {part.text && <div className="vc-bubble"><MessageText text={part.text} attachments={part.attachments} onOpen={(a) => openAttachment(a, setLightbox)} /></div>}
      {lightbox && <Lightbox src={lightbox.src} alt={lightbox.alt} onClose={() => setLightbox(null)} />}
    </div>
  )
}

/** True once `signature` has stopped changing for QUIET_MS while `live`. */
const QUIET_MS = 700
function useQuiet(live: boolean, signature: string) {
  const [quiet, setQuiet] = useState(false)
  useEffect(() => {
    setQuiet(false)
    if (!live) return
    const t = setTimeout(() => setQuiet(true), QUIET_MS)
    return () => clearTimeout(t)
  }, [live, signature])
  return live && quiet
}

/** The reply's last text block while it streams: released word by word. */
function StreamingText({ text }: { text: string }) {
  const shown = useSmoothText(text, true)
  useTextTicks(shown)
  return <StreamingMarkdown text={shown} className="vc-streaming" />
}

export function AssistantMessage({ m, live, activity, provider, modelName, isLast, onRegenerate }: {
  m: ChatMessage
  live: boolean
  activity?: string
  provider?: ProviderRow
  /** The model's display name, when the provider has a picker. */
  modelName?: string
  isLast: boolean
  onRegenerate?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [speaking, setSpeaking] = useState<null | (() => void)>(null)
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)
  // A picture a step returned, opened from the steps (WorkLog.tsx).
  const openShot = useCallback((src: string, alt: string) => setLightbox({ src, alt }), [])
  // The steps before the answer fold into one line above it once the reply is
  // in (workFold.ts); a stopped or failed reply has no answer, so it stays open.
  const settled = !live && m.status !== 'stopped' && m.status !== 'error'
  const list = useMemo(() => (m.parts?.length ? foldWork(blocks(m.parts), settled) : m.content ? [{ kind: 'text', text: m.content, key: 'c' } as Block] : []), [m.parts, m.content, settled])
  useEffect(() => () => speaking?.(), []) // eslint-disable-line react-hooks/exhaustive-deps
  const thinking = live && !list.length
  // Mid-reply silence — between tools, or the model thinking before its next
  // sentence — gets the working line too, so a live reply never looks stalled.
  const asking = !!m.parts?.some((p) => (p.type === 'questions' || p.type === 'approval' || p.type === 'secret') && p.status === 'pending')
  const approving = !!m.parts?.some((p) => (p.type === 'approval' || p.type === 'secret') && p.status === 'pending')
  // A running compaction shimmers in its own divider (CompactionMark.tsx).
  const toolRunning = !asking && !!m.parts?.some((p) => (p.type === 'tool' || p.type === 'compaction') && p.status === 'running')
  const quiet = useQuiet(live, `${m.content.length}:${m.parts?.length || 0}`)
  // Replies from the retired Auto/Instant/Thinking presets say which lane answered: "Thought for 14s" reads the
  // way ChatGPT's does and tells you the slower answer was deliberate.
  const secs = m.durationMs && m.durationMs > 2000 ? formatDuration(m.durationMs) : null
  const lane = m.power ? [POWER_NAMES[String(m.power)], m.route === 'thinking' && secs ? `thought for ${secs}` : null].filter(Boolean).join(', ')
    : m.route === 'thinking' ? (secs ? `Thought for ${secs}` : 'Thinking') : m.route === 'instant' ? 'Instant' : null
  // The account's logo leads the line; its name is in the details (TurnStats).
  const meta = [lane, modelName, lane ? null : secs].filter(Boolean).join(' · ')

  return (
    <div className={`vc-row vc-assistant ${live ? 'live' : ''}`} data-land={`msg:${m.id}`}>
      <div className="vc-assistant-body">
        {list.map((b, i) => {
          if (b.kind === 'work') return <WorkLog key={b.key} items={b.items} live={live && i === list.length - 1} onOpenImage={openShot} />
          if (b.kind === 'agents') return <AgentGroup key={b.key} tools={b.tools} />
          if (b.kind === 'proposal') return <TotemProposal key={b.key} part={b.part} messageId={m.id} />
          if (b.kind === 'change') return <ChangeCard key={b.key} part={b.part} />
          if (b.kind === 'steer') return <SteerNote key={b.key} part={b.part} />
          if (b.kind === 'totem') return <TotemSays key={b.key} answer={b.answer} live={live} />
          if (b.kind === 'questions') return <QuestionsRecord key={b.key} part={b.part} />
          if (b.kind === 'secret') return <SecretCard key={b.key} part={b.part} messageId={m.id} live={live} />
          if (b.kind === 'approval') return <ApprovalRow key={b.key} part={b.part} messageId={m.id} live={live} />
          if (b.kind === 'inbox') return <InboxCardRow key={b.key} part={b.part} messageId={m.id} />
          if (b.kind === 'visual') return <VisualFrame key={b.key} part={b.part} />
          if (b.kind === 'compaction') return <CompactionMark key={b.key} p={b.part} />
          if (b.kind === 'file') return <FileCard key={b.key} file={b.part} onOpen={() => openArtifact(b.part)} />
          if (b.kind === 'image') {
            const src = b.part.url || `/api/chat/uploads/${b.part.uploadId}`
            return (
              <button key={b.key} type="button" className="vc-shot" onClick={() => setLightbox({ src, alt: b.part.alt || 'Screenshot' })}>
                <img src={src} alt={b.part.alt || 'Screenshot'} loading="lazy" />
              </button>
            )
          }
          // A run of calls is always inside a work block (workFold.ts).
          if (b.kind !== 'text') return null
          if (live && i === list.length - 1) return <StreamingText key={b.key} text={b.text} />
          return <Markdown key={b.key} text={b.text} />
        })}
        {thinking && <WorkingLine text={activity ? activity.split('\n')[0].replace(/^(Working|Running|Done):\s*/, '') : m.route === 'thinking' ? 'Thinking longer for a better answer' : 'Thinking'} />}
        {live && asking && !approving && <WorkingLine text="Waiting for your answers" />}
        {live && !asking && !thinking && quiet && !toolRunning && <WorkingLine text={activity && !/^Done:/.test(activity) ? activity.split('\n')[0].replace(/^(Working|Running):\s*/, '') : 'Working'} />}
        {m.status === 'error' && (
          <div className="vc-error">
            <div>{m.error || 'Something went wrong before the reply finished.'}</div>
            {isLast && onRegenerate && <button type="button" className="vc-btn" onClick={onRegenerate}><TI icon={IconRefresh} size={14} />Try again</button>}
          </div>
        )}
        {/* A stopped compaction says so in its own divider. */}
        {m.status === 'stopped' && !m.parts?.some((p) => p.type === 'compaction' && p.status === 'stopped') && <div className="vc-note">Stopped</div>}
        {/* A Voice chat answer that handed the request off links to the chat it started. */}
        {m.handoffThreadId && (
          <button type="button" className="vc-handoff-link" onClick={() => setActive(m.handoffThreadId!)}>
            <TI icon={IconArrowUpRight} size={14} />Open the chat it started
          </button>
        )}
      </div>
      {!live && (m.content || m.status === 'error') && (
        <div className="vc-actions">
          {m.content && (
            <button type="button" className="vc-act" title={copied ? 'Copied' : 'Copy'} onClick={() => { navigator.clipboard?.writeText(m.content); setCopied(true); setTimeout(() => setCopied(false), 1200) }}>
              <TI icon={copied ? IconCheck : IconCopy} size={15} />
            </button>
          )}
          {m.content && speechSupported() && (
            <button
              type="button"
              className={`vc-act ${speaking ? 'on' : ''}`}
              title={speaking ? 'Stop reading' : 'Read aloud'}
              onClick={() => {
                if (speaking) { speaking(); setSpeaking(null); return }
                const cancel = readMessageAloud(m.content, () => setSpeaking(null))
                setSpeaking(() => cancel)
              }}
            >
              <TI icon={speaking ? IconPlayerPause : IconVolume} size={15} />
            </button>
          )}
          {isLast && onRegenerate && <button type="button" className="vc-act" title="Regenerate" onClick={onRegenerate}><TI icon={IconRefresh} size={15} /></button>}
          {meta && (
            <TurnStats m={m} modelName={modelName} account={provider?.name}>
              {provider && <ProviderLogo driver={provider.driver} name={provider.name} size={12} />}
              {meta}
              {/* Where it ran, when that was another computer (docs/agent-hosts.md). */}
              {(m.hostName || m.host) && <span className="vc-meta-host"> · {m.hostName || m.host}</span>}
            </TurnStats>
          )}
        </div>
      )}
      {lightbox && <Lightbox {...lightbox} onClose={() => setLightbox(null)} />}
    </div>
  )
}
