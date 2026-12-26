import React, { useCallback, useEffect, useRef, useState } from 'react'
import { getInbox, resolveInboxItem, releaseInboxItem, getApprovalCodeStatus, AuthError, ApiError } from '../api'
import { approvalBanner, useHasApprovalCode, APPROVAL_REFUSALS, type ApprovalCodeStatus } from '../approvalCode'
import { notifyInboxChanged } from '../useInboxCount'
import { pushError, pushSuccess } from '../toast'
import { copyText } from '../clipboard'
import IconBrandLinkedin from '@tabler/icons-react/dist/esm/icons/IconBrandLinkedin.mjs'
import Markdown from './Markdown'
import {
  Hi, ArrowPathIcon, InboxStackIcon, CalendarDaysIcon,
  DocumentTextIcon, CircleStackIcon, ChevronRightIcon, WarnIcon,
  CommandLineIcon, ChatBubbleOvalLeftIcon, EnvelopeIcon, GlobeAltIcon,
  ArrowTopRightOnSquareIcon, ClipboardDocumentIcon, SparklesIcon,
} from '../icons'

// Tabler's stroke is 2; Heroicons' outline is 1.5, so the two sit together at 1.5.
const LinkedinIcon = (props: any) => <IconBrandLinkedin stroke={1.5} {...props} />

// Per-kind glyph for the destination chip, so "where is this going" reads at a
// glance. Unknown kinds (future sources) fall back to the generic inbox icon.
// `agent` is a retired kind that now files a plain issue, same as `github`.
export const KIND_ICON: Record<string, any> = { todo: DocumentTextIcon, calendar: CalendarDaysIcon, agent: CircleStackIcon, github: CircleStackIcon, command: CommandLineIcon, prompt: CommandLineIcon, imessage: ChatBubbleOvalLeftIcon, email: EnvelopeIcon, away: GlobeAltIcon, linkedin: LinkedinIcon, skill: SparklesIcon }

const ACTION_LABEL: Record<string, string> = {
  todo: 'Add task', calendar: 'Add event', away: 'Add time away',
  github: 'File issue', agent: 'File issue', command: 'Run command', prompt: 'Open in T3 Code',
  imessage: 'Send message', email: 'Send email', linkedin: 'Mark done', skill: 'Write section',
}

const DETAIL_LABEL: Record<string, string> = {
  imessage: 'message', email: 'email', prompt: 'prompt', linkedin: 'post and draft', command: 'command', skill: 'proposed section',
}

// Chips summarise the line; anything long or verbatim (the issue body, the gh
// command, the raw inbox line) belongs in the details drop-down instead.
// For a drafted message, `recipient` is the chip; `to` (a chat guid) and the text
// file path are noise.
// An email's file path is noise too; the email itself is shown in full below.
// `thread` and `run` name the chat that staged it, linked on the card instead.
// A LinkedIn card's link and file are shown on the card itself.
const CHIP_SKIP = new Set(['when', 'src', 'prompt', 'prompt_ref', 'issue', 'source', 'to', 'message', 'email', 'thread', 'run', 'card', 'target'])

function metaLabel(key: string, kind: string) {
  if (key === 'recipient') return 'To'
  if (key === 'when' && kind === 'todo') return 'Due'
  return key.charAt(0).toUpperCase() + key.slice(1)
}

function metaEntries(item) {
  const out = []
  if (item.when) out.push(['when', item.when])
  if (item.src) out.push(['src', item.src])
  if (item.meta?.repo) out.push(['repo', item.meta.repo])
  if (item.meta?.type) out.push(['type', item.meta.type])
  for (const [k, v] of Object.entries(item.meta || {})) {
    if (CHIP_SKIP.has(k) || !v || out.some(([seen]) => seen === k)) continue
    out.push([k, v])
  }
  return out
}

// A staged email laid out the way it will arrive: subject, the address lines,
// the body exactly as written, and the message it answers quoted underneath, as
// a mail client would. Plain text only, so this is precisely what is sent.
function EmailPreview({ email }: { email: any }) {
  const q = email.inReplyTo
  return (
    <div className="inbox-email">
      <div className="inbox-email-subject">{email.subject}</div>
      <dl className="inbox-email-head">
        <dt>From</dt><dd>{email.from || email.account}</dd>
        <dt>To</dt><dd>{email.to}</dd>
        {email.cc && <><dt>Cc</dt><dd>{email.cc}</dd></>}
        {email.bcc && <><dt>Bcc</dt><dd>{email.bcc}</dd></>}
      </dl>
      <div className="inbox-email-body">{email.body}</div>
      {q && (
        <div className="inbox-email-quote">
          <div className="inbox-email-quote-head">On {q.date || 'an earlier date'}, {q.from || 'they'} wrote:</div>
          {q.snippet}
        </div>
      )}
    </div>
  )
}

// Something to do on LinkedIn, which the owner does himself: what they wrote, the
// draft (his to edit before copying; nothing here sends it), and the link. Totem
// never acts on LinkedIn, so Open and Copy are the whole of the action; the card's
// Mark done only records that he did it.
export function LinkedinCard({ card }: { card: { action: string; url: string; author: string; excerpt?: string; draft?: string } }) {
  const [draft, setDraft] = useState(card.draft || '')
  useEffect(() => { setDraft(card.draft || '') }, [card.draft])
  const copy = async () => {
    if (await copyText(draft)) pushSuccess('Copied. Paste it on LinkedIn.')
    else pushError('Could not copy; select the text and copy it yourself.')
  }
  const what = { like: 'Like this post', repost: 'Repost this', comment: 'Comment on this post', reply: 'Reply', connect: 'Send a connection request' }[card.action] || card.action
  return (
    <div className="inbox-email inbox-linkedin">
      <div className="inbox-email-subject">{what}</div>
      <div className="inbox-linkedin-author">{card.author}</div>
      {card.excerpt && <div className="inbox-email-quote">{card.excerpt}</div>}
      {card.action !== 'like' && (
        <label className="inbox-linkedin-draft">
          <span className="inbox-detail-label">{card.action === 'connect' ? 'Note (optional, 300 characters)' : card.action === 'repost' ? 'Your words (optional)' : 'Draft, yours to edit'}</span>
          {/* Sized for a phone's width; a wider screen just has room to spare. */}
          <textarea value={draft} rows={Math.min(8, Math.max(3, Math.ceil(draft.length / 40) + 1))} onChange={(e) => setDraft(e.target.value)} />
        </label>
      )}
      <div className="inbox-linkedin-actions">
        <a className="btn compact" href={card.url} target="_blank" rel="noopener noreferrer"><Hi icon={ArrowTopRightOnSquareIcon} size={14} /> Open on LinkedIn</a>
        {card.action !== 'like' && draft.trim() && (
          <button type="button" className="btn compact" onClick={() => void copy()}><Hi icon={ClipboardDocumentIcon} size={14} /> Copy {card.action === 'connect' ? 'note' : card.action === 'reply' ? 'reply' : 'text'}</button>
        )}
      </div>
    </div>
  )
}

// Everything the bridge says accepting will actually do: the payload fields, the
// literal gh command for issues, and the finished issue body rendered as it will
// appear on GitHub. Expanded on demand so the list stays scannable.
// Chat also renders these details. Only the Inbox page already shows the
// proposal title and any preview error immediately above the disclosure.
export function InboxDetails({ item, inInbox = false }: { item: any; inInbox?: boolean }) {
  const p = item.preview || {}
  const isMessage = item.kind === 'imessage'
  const repeatsCommand = inInbox && item.kind === 'command' && p.body === p.command
  const isSkill = item.kind === 'skill'
  const showBody = p.body && !isMessage && !isSkill && !repeatsCommand
  const fields = inInbox
    ? p.fields?.filter(([key, value]: [string, string]) => value !== item.title || !['Task', 'Event', 'Issue title'].includes(key))
    : p.fields
  return (
    <div className="inbox-details">
      {p.summary && <div className="inbox-details-lede">{p.summary}</div>}
      {!inInbox && p.error && <div className="inbox-details-err inline-warn"><WarnIcon /> {p.error}</div>}
      {p.email && <EmailPreview email={p.email} />}
      {p.linkedin && <LinkedinCard card={p.linkedin} />}
      {fields?.length > 0 && (
        <dl className="inbox-fields">
          {fields.map(([k, v]: [string, string]) => (
            <React.Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {p.command && (
        <div className="inbox-detail-block">
          <div className="inbox-detail-label">Runs on accept</div>
          <pre className="inbox-command">{p.command}</pre>
        </div>
      )}
      {isMessage && p.body && (
        <div className="inbox-detail-block">
          <div className="inbox-detail-label">Message, exactly as it will be sent</div>
          <pre className="inbox-command" style={{ whiteSpace: 'pre-wrap' }}>{p.body}</pre>
        </div>
      )}
      {isSkill && p.skill && (
        <div className="inbox-detail-block">
          <div className="inbox-detail-label">Section it writes at the end of /{p.skill.name}, between Totem's markers, exactly as it will be written</div>
          <pre className="inbox-command" style={{ whiteSpace: 'pre-wrap' }}>{p.skill.section}</pre>
          <div className="inbox-detail-label">{p.skill.previous ? 'Replaces' : 'Replaces nothing: the skill has no taste section yet'}</div>
          {p.skill.previous && <pre className="inbox-command" style={{ whiteSpace: 'pre-wrap', opacity: 0.7 }}>{p.skill.previous}</pre>}
        </div>
      )}
      {showBody && (
        <div className="inbox-detail-block">
          <div className="inbox-detail-label">{item.kind === 'prompt' ? 'Prompt' : 'Issue body'}</div>
          <div className="inbox-issue-body"><Markdown text={p.body} /></div>
        </div>
      )}
      {item.raw && (
        <div className="inbox-detail-block">
          <div className="inbox-detail-label">Inbox line</div>
          <pre className="inbox-command muted">{item.raw}</pre>
        </div>
      )}
    </div>
  )
}

interface InboxCardProps {
  item: any
  busy: boolean
  focused: boolean
  onResolve: (item: any, action: string) => void
  /** For a held card: show it with the open ones after all. */
  onRelease?: (item: any) => void
}

function InboxCard({ item, busy, focused, onResolve, onRelease }: InboxCardProps) {
  const KindIcon = KIND_ICON[item.kind] || InboxStackIcon
  // A card arrived at from a notification opens with its details already showing:
  // the whole point of the deep link is to read what will run before saying yes.
  // An email opens showing itself: reading it is the decision.
  const isEmail = item.kind === 'email'
  // A LinkedIn card opens showing its draft and link too: they are the action.
  const isLinkedin = item.kind === 'linkedin'
  const actionLabel = ACTION_LABEL[item.kind] || 'Accept'
  // A proposed skill edit opens showing the section: reading it is the decision.
  const isSkill = item.kind === 'skill'
  const [open, setOpen] = useState(focused || isEmail || isLinkedin || isSkill)
  const isPrompt = item.kind === 'prompt'
  // Refused (a hidden character) or unreadable as staged: the bridge refuses the
  // accept, and never reads the file again to send it, so there is nothing to accept.
  const blocked = Boolean(item.refused || item.preview?.error)
  const detailLabel = DETAIL_LABEL[item.kind] || (item.preview?.body ? 'proposed issue' : 'details')
  // A prompt is accepted by opening it as a new T3 Code thread. The tab opens in
  // the click itself, before the resolve call, or Safari blocks it as a popup.
  const t3Url: string | undefined = isPrompt ? item.preview?.openUrl : undefined
  const warning = item.refused
    ? `Refused: ${item.refused}`
    : item.preview?.error || (isPrompt && !t3Url && 'Missing T3 Code link.')
  const accept = () => {
    if (t3Url) window.open(t3Url, '_blank', 'noopener')
    onResolve(item, 'accept')
  }
  return (
    <div className={`inbox-card${open ? ' open' : ''}${focused ? ' focused' : ''}`} id={`inbox-${item.id}`}>
      <div className="inbox-card-top">
        <span className="inbox-dest"><Hi icon={KindIcon} size={16} /> {item.destination}</span>
        <span className="inbox-source">{item.source}</span>
        {item.chat && <a className="inbox-source" href={`/chat?thread=${encodeURIComponent(item.chat.threadId)}`} title="Open the chat that asked; it hears what you decide">Open chat</a>}
        <span className="inbox-id">{item.id}</span>
      </div>
      <div className="inbox-title">{item.title}</div>
      {warning && <div className="inbox-details-err inline-warn"><WarnIcon /> {warning}</div>}
      {item.held && (
        <div className="inbox-held">
          You denied this proposal ({item.held.id}) on {new Date(item.held.deniedAt).toLocaleDateString()}. Choose “Show anyway” to reconsider.
        </div>
      )}
      <div className="inbox-meta">
        {metaEntries(item).map(([k, v]) => (
          <span key={k}><span className="inbox-meta-key">{metaLabel(k, item.kind)}</span> {v}</span>
        ))}
        {!item.when && (item.kind === 'todo' || item.kind === 'calendar') && <span className="muted">No date</span>}
      </div>
      <div className="inbox-card-row">
        <button
          type="button"
          className={`inbox-disclose${open ? ' open' : ''}`}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Hi icon={ChevronRightIcon} size={13} className="inbox-disclose-chevron" />
          {open ? `Hide ${detailLabel}` : `Show ${detailLabel}`}
        </button>
        <div className="inbox-actions">
          {item.held && onRelease ? (
            <button className="inbox-btn" disabled={busy} title="Decide it after all" onClick={() => onRelease(item)}>Show anyway</button>
          ) : (
            <button
              className="inbox-btn accept"
              disabled={busy || (isPrompt && !t3Url) || blocked}
              title={item.kind === 'imessage' ? `Send this message to ${item.meta?.recipient || 'them'}`
                : isEmail ? `Send this email to ${item.meta?.recipient || 'them'} now`
                  : isPrompt ? 'Open this prompt in a new T3 Code thread'
                    : isLinkedin ? 'Mark done - you did it on LinkedIn'
                      : isSkill ? `Write this section into your /${item.meta?.skill || ''} skill`
                      : item.kind === 'github' || item.kind === 'agent' ? 'File a GitHub issue'
                        : item.kind === 'away' ? actionLabel : `${actionLabel} in ${item.destination}`}
              onClick={accept}
            >
              {actionLabel}
            </button>
          )}
          {isEmail && !item.held && !blocked && (
            <button
              className="inbox-btn draft"
              disabled={busy}
              title={`Save as a draft in ${item.meta?.account || 'Gmail'} instead, to finish and send from Gmail`}
              onClick={() => onResolve(item, 'draft')}
            >
              Save as draft
            </button>
          )}
          <button
            className="inbox-btn deny"
            disabled={busy}
            title="Deny - skip this item"
            onClick={() => onResolve(item, 'deny')}
          >
            Deny
          </button>
        </div>
      </div>
      {open && <InboxDetails item={item} inInbox />}
    </div>
  )
}

interface InboxViewProps {
  onAuthError: () => void
  /** Proposal id from the URL hash — `/inbox#P12`, which is where a release
   *  notification's "tap to update" lands. */
  focusId?: string | null
}

export default function InboxView({ onAuthError, focusId = null }: InboxViewProps) {
  const [items, setItems] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<any>(null)
  const [busyId, setBusyId] = useState<any>(null) // proposal being resolved
  const [notice, setNotice] = useState<any>(null) // success confirmation { text }
  const [approval, setApproval] = useState<ApprovalCodeStatus | null>(null)
  const hasCode = useHasApprovalCode()

  const listed = useRef(false)
  listed.current = items.length > 0

  const loadApproval = useCallback(() => { getApprovalCodeStatus().then(setApproval).catch(() => {}) }, [])
  useEffect(() => { loadApproval() }, [loadApproval])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const { items } = await getInbox()
      setItems(items)
      // Keep the sidebar badge in step with the list actually on screen — the
      // badge polls on its own clock and would otherwise sit a minute behind.
      notifyInboxChanged()
    } catch (e) {
      if (e instanceof AuthError) return onAuthError()
      setError(e.message)
      // A list that could not be refreshed looks current, so every failed try is said; with none, the page itself says so.
      if (listed.current) pushError(e.message)
    } finally {
      setLoading(false)
    }
  }, [onAuthError])

  useEffect(() => { load() }, [load])

  // Scroll the deep-linked proposal into view once the list it is in has
  // rendered. Runs on the id, not on every load, so a background refresh does
  // not yank the page back to it while he is reading something else.
  const scrolledTo = useRef<string | null>(null)
  useEffect(() => {
    if (!focusId || loading || scrolledTo.current === focusId) return
    const el = document.getElementById(`inbox-${focusId}`)
    if (!el) return
    scrolledTo.current = focusId
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focusId, loading, items])

  const onResolve = useCallback(async (item, action) => {
    setBusyId(item.id)
    setNotice(null)
    try {
      const res = await resolveInboxItem(item.id, action, item.digest)
      // Drop the resolved item out of the list; it won't come back from the API.
      setItems((prev) => prev.filter((it) => it.id !== item.id))
      notifyInboxChanged()
      setNotice({
        text: action === 'accept'
          ? item.kind === 'linkedin' ? `Marked done: “${item.title}”`
            : `${item.kind === 'email' ? 'Sent' : 'Accepted'} “${item.title}” - ${res.note || `added to ${item.destination}`}`
          : action === 'draft'
            ? `Saved “${item.title}” as a draft - ${res.note}`
            : `Skipped “${item.title}”`,
      })
    } catch (e) {
      if (e instanceof AuthError) return onAuthError()
      // Refused by the approval gate: the banner says what this device is missing.
      if (e instanceof ApiError && APPROVAL_REFUSALS.has(e.code)) loadApproval()
      pushError(`Couldn't ${action} “${item.title}”: ${e.message}`)
      // It may have changed, been held, or been settled as uncertain: show it as it is now.
      load()
    } finally {
      setBusyId(null)
    }
  }, [onAuthError, loadApproval, load])

  const onRelease = useCallback(async (item) => {
    setBusyId(item.id)
    try {
      await releaseInboxItem(item.id)
      setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, held: null } : it)))
      notifyInboxChanged()
    } catch (e) {
      if (e instanceof AuthError) return onAuthError()
      pushError(`Couldn't show “${item.title}”: ${e.message}`)
    } finally {
      setBusyId(null)
    }
  }, [onAuthError])

  const waiting = items.filter((it) => !it.held)
  const held = items.filter((it) => it.held)
  const banner = approvalBanner(approval, hasCode)

  return (
    <div className="view inbox-view">
      <div className="view-head">
        <h1>
          <span className="inbox-page-title">Inbox</span>
          {!loading && items.length > 0 && <span className="inbox-count">{waiting.length} waiting</span>}
        </h1>
        <button className="btn compact" onClick={load} title="Refresh" aria-label="Refresh inbox">
          <Hi icon={ArrowPathIcon} size={15} />
        </button>
      </div>

      {banner && (
        <div className={`inbox-notice${banner.tone === 'warn' ? ' err' : ''}`}>
          <WarnIcon />
          <span>{banner.text} <a href="/settings/security#approval-code">Approval code settings</a></span>
        </div>
      )}

      {notice && (
        <div className="inbox-notice ok">
          {notice.text}
          <button className="link-btn" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}

      {loading ? (
        <div className="inbox-empty" role="status">Loading your inbox…</div>
      ) : items.length === 0 && error ? (
        <div className="inbox-empty" role="alert">
          <h2>Couldn’t load your inbox</h2>
          <p>{String(error)}</p>
          <button className="btn" onClick={load}>Try again</button>
        </div>
      ) : items.length === 0 ? (
        <div className="inbox-empty">
          <Hi icon={InboxStackIcon} size={28} />
          <h2>Nothing is waiting on you</h2>
          <p>When Totem needs a yes or no from you, it shows up here.</p>
        </div>
      ) : (
        <div className="inbox-list">
          {/* Disable every card's buttons while any resolve is in flight, so a
              second click can't race the first against the same inbox file. */}
          {waiting.map((item) => (
            <InboxCard
              key={item.id}
              item={item}
              busy={busyId !== null}
              focused={item.id === focusId}
              onResolve={onResolve}
            />
          ))}
          {held.length > 0 && (
            <>
              <h2 className="inbox-held-head">Held · {held.length}</h2>
              {held.map((item) => (
                <InboxCard
                  key={item.id}
                  item={item}
                  busy={busyId !== null}
                  focused={item.id === focusId}
                  onResolve={onResolve}
                  onRelease={onRelease}
                />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}
