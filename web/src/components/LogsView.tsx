import React, { useCallback, useEffect, useMemo, useState } from 'react'
import IconChevronRight from '@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs'
import { Hi, ArrowPathIcon, ExclamationTriangleIcon, StopSolidIcon } from '../icons'
import {
  getActionLogs, getActionLogSummary, getOutputs, getOutput,
  getApprovals, approveApprovalSession, denyApprovalSession, revokeApprovalSession,
  getRuns, getRun, stopRun, AuthError,
} from '../api'
import { TI } from '../chat/ui'
import { pushSuccess, pushError } from '../toast'
import { partitionApprovalLeases } from './approvalLeases'
import {
  ACTION_FILTERS, STATUS_FILTERS, WINDOWS, actorWords, entryWords, exactTime, foldEntries, rowTime, statusTone, statusWord, windowWords,
  type LogEntry, type LogRow, type LogState,
} from './settings/activityLog'
import { SettingsFold, SettingsNote, SettingsPage, SettingsRow, SettingsSection } from './settings/ui'
import { useActivityLog } from './settings/useActivityLog'

// Settings → Activity: what Totem is doing, what it did, and who asked it to.
//
//   1. RIGHT NOW. Approval sessions waiting on the owner (an assistant cannot accept inbox
//      items itself: it asks, and only this decides), and live runs, tailed as they go with
//      a stop button. A finished run stays half an hour.
//   2. ACTIVITY. Every action, with who asked and how it went. Repeats fold into one row
//      (settings/activityLog.ts says which may) and unfold to every entry.
//   3. COMMAND OUTPUTS. The saved output of finished commands.
//
// A run is polled on a `since` cursor rather than SSE: a tail that survives a page refresh,
// a dropped connection and a proxy timeout with no reconnect logic.

const REFRESH_MS = 15_000
const LIVE_REFRESH_MS = 3_000

interface Grant {
  approvalSessionId: string
  kind: string
  status: string
  explanation: string
  why: string
  requestedBy: string
  requestedAt: string
  expiresAt: string
  code: string | null
  useCount: number
  lastUsedAt?: string
  denyReason?: string
  revokeReason?: string
  legacy?: boolean
}

// ---- formatting ------------------------------------------------------------

function agoText(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** Minutes until a grant expires; negative once it has. */
function minutesLeft(iso: string): number {
  return Math.round((new Date(iso).getTime() - Date.now()) / 60000)
}

function elapsed(ms: number): string {
  if (!ms || ms < 1000) return `${ms || 0} ms`
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m ${s % 60}s`
}

function prettyDetail(detail?: string): string | null {
  if (!detail) return null
  try { return JSON.stringify(JSON.parse(detail), null, 2) } catch { return detail }
}

const DECIDED: Record<string, string> = { denied: 'Denied', revoked: 'Revoked', expired: 'Expired', approved: 'Approved', pending: 'Waiting', consumed: 'Used' }

// ---- approvals -------------------------------------------------------------

function ApprovalRow({ grant, onDecide }: { grant: Grant; onDecide: () => void }) {
  const active = grant.status === 'approved'
  const [busy, setBusy] = useState<'' | 'approve' | 'deny' | 'revoke'>('')
  const left = minutesLeft(grant.expiresAt)

  const decide = async (kind: 'approve' | 'deny' | 'revoke') => {
    setBusy(kind)
    try {
      if (kind === 'approve') await approveApprovalSession(grant.approvalSessionId)
      else if (kind === 'deny') await denyApprovalSession(grant.approvalSessionId, 'denied from the dashboard')
      else await revokeApprovalSession(grant.approvalSessionId, 'revoked from the dashboard')
      pushSuccess(kind === 'approve'
        ? `Approved ${grant.requestedBy}'s working session`
        : kind === 'revoke' ? 'Approval session revoked' : 'Approval session denied')
      onDecide()
    } catch (e: any) {
      pushError(e?.message || 'could not record that decision')
    } finally {
      setBusy('')
    }
  }

  return (
    <SettingsRow
      title={`${grant.requestedBy} ${active ? 'has a working session' : 'asks for a working session'}`}
      description={active
        ? `${grant.useCount.toLocaleString()} ${grant.useCount === 1 ? 'action' : 'actions'}${grant.lastUsedAt ? `, last used ${agoText(grant.lastUsedAt)}` : ', not used yet'}. ${left > 0 ? `Ends after ${left} quiet minutes.` : 'Expired.'}`
        : left > 0 ? `Waiting for you. ${left} minutes left.` : 'Expired.'}
      control={active ? (
        <button className="btn compact" disabled={!!busy} onClick={() => decide('revoke')}>{busy === 'revoke' ? 'Revoking…' : 'Revoke'}</button>
      ) : (
        <>
          <button className="btn compact" disabled={!!busy} onClick={() => decide('deny')}>{busy === 'deny' ? 'Denying…' : 'Deny'}</button>
          <button className="btn compact primary" disabled={!!busy || left <= 0} onClick={() => decide('approve')}>{busy === 'approve' ? 'Approving…' : 'Approve'}</button>
        </>
      )}
    >
      {/* The explanation is what is being decided, so it is never behind a click. */}
      <dl className="act-facts">
        <div><dt>What it does</dt><dd>{grant.explanation}</dd></div>
        <div><dt>Why</dt><dd>{grant.why}</dd></div>
        {/* Read to the assistant when no dashboard is at hand. */}
        {!active && grant.code && <div><dt>Code to read to the assistant</dt><dd><code>{grant.code}</code></dd></div>}
      </dl>
    </SettingsRow>
  )
}

// ---- outputs ---------------------------------------------------------------

function OutputRow({ row, onOpen, open, body }: any) {
  return (
    <div className="act-item">
      <button className="act-line" onClick={onOpen} aria-expanded={open}>
        <TI icon={IconChevronRight} size={14} className={`act-caret${open ? ' open' : ''}`} />
        <code className="act-words">{row.label || row.id}</code>
        {!row.ok && <span className="act-state error"><Hi icon={ExclamationTriangleIcon} size={13} /> Exit {row.exitCode ?? 'unknown'}</span>}
        <span className="act-time">{[row.ms != null ? elapsed(row.ms) : '', row.finishedAt ? agoText(row.finishedAt) : ''].filter(Boolean).join(' · ')}</span>
      </button>
      {open && (
        <div className="act-detail">
          {!body ? <p className="muted">Loading…</p> : (
            <>
              <p className="muted">Exit {body.exitCode ?? 'unknown'}{body.timedOut ? ', timed out' : ''} in <code>{body.cwd}</code></p>
              {body.stdout ? <pre className="act-pre">{body.stdout}</pre> : null}
              {body.stderr ? <><p className="muted">Errors</p><pre className="act-pre stderr">{body.stderr}</pre></> : null}
              {!body.stdout && !body.stderr && <p className="muted">It printed nothing.</p>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ---- live runs -------------------------------------------------------------

// Agent output arrives as three interleaved kinds and they mean different things,
// so they are not rendered as one flat blob: `activity`/`tool` is what it DID,
// `text` is what it is SAYING. Commands only ever emit stdout/stderr.
const STREAM_CLASS: Record<string, string> = {
  stderr: 'chunk-stderr',
  activity: 'chunk-did',
  tool: 'chunk-did',
  system: 'chunk-system',
}

function RunPanel({ run, onChanged }: { run: any; onChanged: () => void }) {
  const [open, setOpen] = useState(run.status === 'running')
  const [chunks, setChunks] = useState<any[]>([])
  const [stopping, setStopping] = useState(false)
  const [live, setLive] = useState(run)
  const tailRef = React.useRef<HTMLPreElement | null>(null)
  // The cursor is a ref, NOT state. As state it belongs in the effect's dep array,
  // and then every poll that returned output would tear the effect down and
  // immediately re-run it — a tight request loop precisely while output is
  // streaming. Same reasoning for onChanged, which is a fresh closure per render.
  const sinceRef = React.useRef(0)
  const onChangedRef = React.useRef(onChanged)
  onChangedRef.current = onChanged

  // Poll only while this panel is open, and only while the run is live. A closed
  // panel costs nothing; a finished run is already complete.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    let timer: any

    const tick = async () => {
      try {
        const d = await getRun(run.id, sinceRef.current)
        if (cancelled) return
        if (d.chunks?.length) {
          sinceRef.current = d.lastSeq
          setChunks((prev) => [...prev, ...d.chunks])
        }
        setLive(d)
        if (d.status === 'running') timer = setTimeout(tick, 1500)
        else onChangedRef.current()   // finished: refresh the list so the status settles
      } catch {
        // A run that aged out of the registry stops polling rather than hammering
        // a 404 — its durable copy is in the Outputs panel below.
        if (!cancelled) setLive((p: any) => ({ ...p, status: p.status === 'running' ? 'gone' : p.status }))
      }
    }
    tick()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [open, run.id])

  // Follow the tail, the way `tail -f` does.
  useEffect(() => {
    if (open && tailRef.current) tailRef.current.scrollTop = tailRef.current.scrollHeight
  }, [chunks, open])

  const doStop = async () => {
    setStopping(true)
    try {
      await stopRun(run.id)
      pushSuccess(`Stopping ${run.id}`)
    } catch (e: any) {
      pushError(e?.message || 'could not stop that run')
    } finally {
      setStopping(false)
      onChanged()
    }
  }

  const running = live.status === 'running'
  return (
    <div className="act-item">
      <div className="act-run">
        <button className="act-line" onClick={() => setOpen((o: boolean) => !o)} aria-expanded={open}>
          <TI icon={IconChevronRight} size={14} className={`act-caret${open ? ' open' : ''}`} />
          <span className="act-words">{run.label || run.id}</span>
          {!running && live.status !== 'ok' && <span className="act-state error"><Hi icon={ExclamationTriangleIcon} size={13} /> {live.status === 'gone' ? 'Not live any more' : live.error || 'Failed'}</span>}
          <span className="act-time">{running ? <><span className="act-dot" /> Running, {elapsed(live.ms)}</> : `Finished in ${elapsed(live.ms)}`}</span>
        </button>
        {running && live.canStop && (
          <button className="btn compact danger" disabled={stopping} onClick={doStop}>
            <Hi icon={StopSolidIcon} size={12} /> {stopping ? 'Stopping…' : 'Stop'}
          </button>
        )}
      </div>
      {open && (
        <div className="act-detail">
          <p className="muted">{[run.id, run.provider ? `${run.provider}${run.model ? `/${run.model}` : ''}` : '', live.exitCode != null ? `exit ${live.exitCode}` : ''].filter(Boolean).join(' · ')}</p>
          {live.truncated && <p className="muted">Earlier output was dropped. This is the most recent 256 KB.</p>}
          {chunks.length === 0 ? (
            <p className="muted">{running ? 'Waiting for output…' : 'It printed nothing.'}</p>
          ) : (
            <pre className="act-pre" ref={tailRef}>
              {chunks.map((c) => (
                <span key={c.seq} className={STREAM_CLASS[c.stream] || ''}>
                  {c.stream === 'activity' || c.stream === 'tool' ? `▸ ${c.text}` : c.text}
                </span>
              ))}
              {running && <span className="act-cursor">▋</span>}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

// ---- the log ---------------------------------------------------------------

function EntryDetail({ e, tz, onChain }: { e: LogEntry; tz?: string; onChain?: (id: string) => void }) {
  const detail = prettyDetail(e.detail)
  const words = entryWords(e)
  return (
    <div className="act-detail">
      <p className="muted">
        <code>{e.action}</code> {[exactTime(e.ts, tz), e.ms != null ? `took ${elapsed(e.ms)}` : '', e.channel ? `through ${e.channel}` : ''].filter(Boolean).join(', ')}
        {e.correlationId && onChain && <>{'. '}<button className="s-link" onClick={() => onChain(e.correlationId!)}>Show everything in this chain</button></>}
      </p>
      {e.error && <p className="act-error">{e.error}</p>}
      {e.why && e.why !== words && <p>{e.why}</p>}
      {e.target && e.target !== words && <p className="muted">On {e.target}</p>}
      {detail && <pre className="act-pre">{detail}</pre>}
    </div>
  )
}

function State({ status }: { status: string }) {
  const word = statusWord(status)
  if (!word) return null
  const tone = statusTone(status)
  return <span className={`act-state ${tone || ''}`}>{tone && <Hi icon={ExclamationTriangleIcon} size={13} />} {word}</span>
}

function Entry({ row, open, onToggle, log, onChain }: { row: LogRow; open: Set<string>; onToggle: (row: LogRow) => void; log: LogState; onChain: (id: string) => void }) {
  const e = row.entries[0]
  const many = row.entries.length > 1
  // A fold goes by its own marks: its key is also the id of its newest entry, which opens by itself.
  const isOpen = many ? row.entries.some((x) => open.has(`fold:${x.id}`)) : open.has(row.key)
  return (
    <div className="act-item">
      <button className="act-line" onClick={() => onToggle(row)} aria-expanded={isOpen}>
        <TI icon={IconChevronRight} size={14} className={`act-caret${isOpen ? ' open' : ''}`} />
        <span className="act-words" title={entryWords(e)}>{entryWords(e)}</span>
        {many && <span className="act-count" aria-label={`${row.entries.length} times`}>×{row.entries.length}</span>}
        <State status={e.status} />
        <span className="act-who">{actorWords(e.actor, log.owner)}</span>
        <span className="act-time">{rowTime(row, log.timezone)}</span>
      </button>
      {isOpen && (many ? (
        <div className="act-nested">
          {row.entries.map((x) => <Entry key={x.id} row={{ key: x.id, entries: [x] }} open={open} onToggle={onToggle} log={log} onChain={onChain} />)}
        </div>
      ) : <EntryDetail e={e} tz={log.timezone} onChain={onChain} />)}
    </div>
  )
}

export default function LogsView({ onAuthError }: { onAuthError?: () => void }) {
  const [summary, setSummary] = useState<any>(null)
  const [grants, setGrants] = useState<Grant[] | null>(null)
  const [outputs, setOutputs] = useState<any[]>([])
  const [runs, setRuns] = useState<any[]>([])
  const [openOutput, setOpenOutput] = useState<string>('')
  const [outputBody, setOutputBody] = useState<any>(null)
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [action, setAction] = useState('')
  const [status, setStatus] = useState('')
  const [hours, setHours] = useState<number>(24)
  const [chain, setChain] = useState('')
  const [error, setError] = useState('')

  const fail = useCallback((e: any) => {
    if (e instanceof AuthError) { onAuthError?.(); return '' }
    return e?.message || 'Totem did not answer.'
  }, [onAuthError])

  const query = useMemo(() => ({ action, status, hours, ...(chain ? { correlationId: chain } : {}) }), [action, status, hours, chain])
  const { log, error: logError, loadingOlder, refresh, loadOlder } = useActivityLog(getActionLogs, query, true, fail)
  const rows = useMemo(() => foldEntries(log?.entries || []), [log])

  const loadRest = useCallback(async () => {
    try {
      const [sum, appr, outs, live] = await Promise.all([getActionLogSummary(hours), getApprovals(), getOutputs(50), getRuns()])
      setSummary({ ...sum, hours })
      setGrants(appr.grants || [])
      setOutputs(outs.outputs || [])
      setRuns(live.runs || [])
      setError('')
    } catch (e: any) {
      setError(fail(e))
    }
  }, [hours, fail])
  const reload = useCallback(() => { void refresh(); void loadRest() }, [refresh, loadRest])

  // Approvals expire on a clock, so a stale page is actively misleading here.
  useEffect(() => {
    void loadRest()
    const t = setInterval(loadRest, REFRESH_MS)
    return () => clearInterval(t)
  }, [loadRest])
  // While something runs, only the run list is read fast; everything is read once more when
  // the last one ends. The open tail polls on its own.
  const anyRunning = runs.some((r) => r.status === 'running')
  useEffect(() => {
    if (!anyRunning) return
    const t = setInterval(() => {
      getRuns().then((live: any) => {
        const next = live.runs || []
        setRuns(next)
        if (!next.some((r: any) => r.status === 'running')) reload()
      }).catch(() => {})
    }, LIVE_REFRESH_MS)
    return () => clearInterval(t)
  }, [anyRunning, reload])

  const toggle = useCallback((row: LogRow) => setOpen((prev) => {
    const next = new Set(prev)
    if (row.entries.length > 1) {
      // A fold is remembered by its entries, so one that grows at either end stays open.
      const ids = row.entries.map((e) => `fold:${e.id}`)
      if (ids.some((id) => next.has(id))) ids.forEach((id) => next.delete(id))
      else next.add(ids[0])
    } else if (!next.delete(row.key)) next.add(row.key)
    return next
  }), [])

  const openOutputRow = async (id: string) => {
    if (openOutput === id) { setOpenOutput(''); setOutputBody(null); return }
    setOpenOutput(id); setOutputBody(null)
    try { setOutputBody(await getOutput(id)) } catch (e: any) { setOpenOutput(''); pushError(e?.message || 'could not read that output') }
  }

  const { pending, active, decided } = useMemo(() => {
    const groups = partitionApprovalLeases(grants || [])
    return { ...groups, decided: groups.decided.slice(0, 8) }
  }, [grants])
  const counted = summary?.hours === hours ? summary : null
  const failures = counted?.byStatus?.error || 0
  const waiting = pending.length + active.length + runs.length > 0
  const filtered = !!(action || status)

  return (
    <SettingsPage>
      {error && !logError && <SettingsNote tone="error">Approvals and runs could not be read: {error}</SettingsNote>}

      <SettingsSection title="Right now">
        {!grants ? <p className="muted">{error ? 'Not known.' : 'Loading…'}</p> : !waiting && (
          <SettingsRow title="Nothing waiting or running" description="Assistants asking to work through your inbox, and commands and agent runs you accepted from it, show here." />
        )}
        {pending.map((g) => <ApprovalRow key={g.approvalSessionId} grant={g} onDecide={reload} />)}
        {active.map((g) => <ApprovalRow key={g.approvalSessionId} grant={g} onDecide={reload} />)}
        {runs.map((r) => <RunPanel key={`${r.id}-${r.startedAt}`} run={r} onChanged={reload} />)}
        {decided.length > 0 && (
          <SettingsFold title="Recently decided" description={`${decided.length} ${decided.length === 1 ? 'session' : 'sessions'}`}>
            {decided.map((g) => (
              <SettingsRow key={g.approvalSessionId} title={g.explanation || 'A working session'} description={[DECIDED[g.status] || g.status, g.requestedBy, g.denyReason, g.revokeReason].filter(Boolean).join(' · ')} />
            ))}
          </SettingsFold>
        )}
      </SettingsSection>

      <SettingsSection
        id="logs"
        title="Activity"
        description={counted ? `${counted.count.toLocaleString()} ${counted.count === 1 ? 'action' : 'actions'} in ${windowWords(hours)}${failures ? `, ${failures.toLocaleString()} failed` : ''}.` : 'What Totem did, who asked, and whether it worked.'}
        action={<button className="icon-btn" onClick={reload} title="Refresh" aria-label="Refresh"><Hi icon={ArrowPathIcon} size={15} /></button>}
      >
        {chain ? (
          <div className="act-filters">
            <span>One chain of actions, from first to last</span>
            <button className="btn compact" onClick={() => setChain('')}>Back to everything</button>
          </div>
        ) : (
          <div className="act-filters">
            <select className="model-select" aria-label="Kind" value={action} onChange={(e) => setAction(e.target.value)}>
              {ACTION_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
            <select className="model-select" aria-label="Result" value={status} onChange={(e) => setStatus(e.target.value)}>
              {STATUS_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
            <div className="act-windows" role="group" aria-label="How far back">
              {WINDOWS.map((w) => (
                <button key={w.value} className={`seg${hours === w.value ? ' active' : ''}`} aria-pressed={hours === w.value} aria-label={w.words} onClick={() => setHours(w.value)}>{w.label}</button>
              ))}
            </div>
          </div>
        )}
        {logError && (
          <div className="act-filters">
            <span className="s-error" role="alert">The log could not be read: {logError}</span>
            <button className="btn compact" onClick={reload}>Try again</button>
          </div>
        )}
        {!log ? (!logError && <p className="muted">Loading…</p>) : !rows.length ? (
          <p className="muted">{chain ? 'Nothing is left of this chain in the log.' : filtered ? `Nothing like that in ${windowWords(hours)}.` : `Totem did nothing in ${windowWords(hours)}.`}</p>
        ) : (
          <div className="act-list">
            {rows.map((row) => <Entry key={row.entries[row.entries.length - 1].id} row={row} open={open} onToggle={toggle} log={log} onChain={setChain} />)}
          </div>
        )}
        {log && rows.length > 0 && (
          <div className="act-foot">
            <span>{log.entries.length < log.total
              ? `Showing the newest ${log.entries.length.toLocaleString()} of ${log.total.toLocaleString()}`
              : `${log.total.toLocaleString()} ${log.total === 1 ? 'entry' : 'entries'}`}</span>
            {log.entries.length < log.total && <button className="btn compact" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? 'Loading…' : 'Load older'}</button>}
          </div>
        )}
      </SettingsSection>

      {outputs.length > 0 && (
        <SettingsSection title="Command outputs" description="What commands you accepted from the inbox printed.">
          {outputs.map((row) => (
            <OutputRow key={row.id} row={row} open={openOutput === row.id} body={openOutput === row.id ? outputBody : null} onOpen={() => openOutputRow(row.id)} />
          ))}
        </SettingsSection>
      )}
    </SettingsPage>
  )
}
