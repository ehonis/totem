// Settings → Activity (web LogsView.tsx): what Totem is doing, what it did, and
// who asked: approval sessions and runs going now, every audited action (repeats
// folded into one row by the web's own rule), and the saved output of finished
// commands. A run, an output or an entry opens in the log sheet (activity/LogSheet.tsx). Approval sessions expire on a clock, so the pane
// refreshes while it is on screen, faster while something runs.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'
import { router, useIsFocused } from 'expo-router'
import {
  ApiError, AuthError, approveApprovalSession, denyApprovalSession, getActionLogSummary, getActionLogs,
  getApprovals, getOutputs, getRuns, revokeApprovalSession,
} from '../../../lib/api'
import { partitionApprovalLeases } from '../../../lib/components/approvalLeases'
import { Hi, CheckCircleIcon, ChevronDownIcon, ChevronRightIcon, CommandLineIcon, SparklesIcon, XMarkIcon, ArrowPathIcon } from '../../../lib/icons'
import { pushError, pushSuccess } from '../../../lib/toast'
import { colors, fonts } from '../../../theme'
import { T } from '../../../ui/Text'
import { Btn, IconBtn, Segmented } from '../../../ui/kit'
import { confirm } from '../../../ui/menu'
import {
  ACTION_FILTERS, STATUS_FILTERS, WINDOWS, actorWords, entryWords, exactTime, foldEntries, rowTime, statusTone, statusWord, windowWords,
  type LogEntry, type LogRow,
} from '../../../lib/components/settings/activityLog'
import { useActivityLog } from '../../../lib/components/settings/useActivityLog'
import { Fold, Notice, Picker, Pill, Row, Section } from '../ui'
import { agoText, elapsed, holdEntry, listenForChain, minutesLeft } from '../activity/format'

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

const DECIDED: Record<string, string> = { denied: 'Denied', revoked: 'Revoked', expired: 'Expired', approved: 'Approved', pending: 'Waiting', consumed: 'Used' }

// A refusal from the approval gate names what it needs (the approval code); say it as the bridge did.
const refusal = (e: any, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : '') || fallback

function GrantRow({ grant, onDecided }: { grant: Grant; onDecided: () => void }) {
  const active = grant.status === 'approved'
  const [busy, setBusy] = useState<'' | 'approve' | 'deny' | 'revoke'>('')
  const left = minutesLeft(grant.expiresAt)

  const decide = async (kind: 'approve' | 'deny' | 'revoke') => {
    if (kind === 'revoke' && !(await confirm('Revoke this session?', { message: `${grant.requestedBy} loses its approval at once.`, confirmLabel: 'Revoke' }))) return
    setBusy(kind)
    try {
      if (kind === 'approve') await approveApprovalSession(grant.approvalSessionId)
      else if (kind === 'deny') await denyApprovalSession(grant.approvalSessionId, 'denied from the app')
      else await revokeApprovalSession(grant.approvalSessionId, 'revoked from the app')
      pushSuccess(kind === 'approve' ? `Approved ${grant.requestedBy}'s working session` : kind === 'revoke' ? 'Approval session revoked' : 'Approval session denied')
      onDecided()
    } catch (e) {
      pushError(refusal(e, 'Could not record that decision.'))
    } finally {
      setBusy('')
    }
  }

  return (
    <Row
      stacked
      title={`${grant.requestedBy} ${active ? 'has a working session' : 'asks for a working session'}`}
      description={left <= 0 ? 'Expired.' : active ? `Ends after ${left} quiet minutes.` : `Waiting for you. ${left} minutes left.`}
    >
      {/* The explanation is the decision, so it is the row's content, not metadata. */}
      <View style={{ gap: 8 }}>
        <View style={{ gap: 2 }}>
          <T size={12} weight={600} muted>What it does</T>
          <T size={14} lineHeight={20}>{grant.explanation}</T>
        </View>
        <View style={{ gap: 2 }}>
          <T size={12} weight={600} muted>Why</T>
          <T size={14} lineHeight={20}>{grant.why}</T>
        </View>
        {active ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <T size={12.5} muted style={{ flex: 1 }}>
              {grant.useCount.toLocaleString()} {grant.useCount === 1 ? 'action' : 'actions'}{grant.lastUsedAt ? `, last used ${agoText(grant.lastUsedAt)}` : ', not used yet'}
            </T>
            <Btn compact icon={XMarkIcon} title={busy === 'revoke' ? 'Revoking…' : 'Revoke'} disabled={!!busy} onPress={() => void decide('revoke')} />
          </View>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Btn compact kind="primary" icon={CheckCircleIcon} title={busy === 'approve' ? 'Approving…' : 'Approve'} disabled={!!busy || left <= 0} onPress={() => void decide('approve')} />
            <Btn compact icon={XMarkIcon} title={busy === 'deny' ? 'Denying…' : 'Deny'} disabled={!!busy} onPress={() => void decide('deny')} />
            {/* Read to the assistant when no dashboard is at hand. */}
            {grant.code ? <T size={12.5} muted selectable>Code <T size={12.5} weight={700} style={{ fontFamily: fonts.mono }}>{grant.code}</T></T> : null}
          </View>
        )}
      </View>
    </Row>
  )
}

export default function ActivityPane(_: { target?: string }) {
  const focused = useIsFocused()
  const [summary, setSummary] = useState<any>(null)
  const [grants, setGrants] = useState<Grant[] | null>(null)
  const [outputs, setOutputs] = useState<any[]>([])
  const [runs, setRuns] = useState<any[]>([])
  const [action, setAction] = useState('')
  const [status, setStatus] = useState('')
  const [hours, setHours] = useState<number>(24)
  const [chain, setChain] = useState('')
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState('')

  const fail = useCallback((e: any) => (e instanceof AuthError ? '' : e?.message || 'Totem did not answer.'), [])
  const query = useMemo(() => ({ action, status, hours, ...(chain ? { correlationId: chain } : {}) }), [action, status, hours, chain])
  const { log, error: logError, loadingOlder, refresh, loadOlder } = useActivityLog(getActionLogs, query, focused, fail)
  const rows = useMemo(() => foldEntries(log?.entries || []), [log])
  useEffect(() => listenForChain(setChain), [])

  const loadRest = useCallback(async () => {
    try {
      const [sum, appr, outs, live] = await Promise.all([getActionLogSummary(hours), getApprovals(), getOutputs(50), getRuns()])
      setSummary({ ...sum, hours })
      setGrants(appr.grants || [])
      setOutputs(outs.outputs || [])
      setRuns(live.runs || [])
      setError('')
    } catch (e) {
      setError(fail(e))
    }
  }, [hours, fail])
  const reload = useCallback(() => { void refresh(); void loadRest() }, [refresh, loadRest])

  const anyRunning = runs.some((r) => r.status === 'running')
  useEffect(() => {
    if (!focused) return
    void loadRest()
    const t = setInterval(loadRest, REFRESH_MS)
    return () => clearInterval(t)
  }, [loadRest, focused])
  // While something runs, only the run list is read fast; the log, approvals and
  // outputs keep the slow tick, and are read once more when the last run ends.
  useEffect(() => {
    if (!focused || !anyRunning) return
    const t = setInterval(() => {
      getRuns().then((live) => {
        const next = live.runs || []
        setRuns(next)
        if (!next.some((r: any) => r.status === 'running')) reload()
      }).catch(() => {})
    }, LIVE_REFRESH_MS)
    return () => clearInterval(t)
  }, [focused, anyRunning, reload])

  // A fold is remembered by its entries, so one that grows at either end stays open.
  const isOpen = (row: LogRow) => row.entries.some((e) => open.has(e.id))
  const toggle = (row: LogRow) => setOpen((prev) => {
    const next = new Set(prev)
    if (row.entries.some((e) => next.has(e.id))) row.entries.forEach((e) => next.delete(e.id))
    else next.add(row.entries[0].id)
    return next
  })

  const { pending, active, decided } = useMemo(() => {
    const g = partitionApprovalLeases(grants || [])
    return { ...g, decided: g.decided.slice(0, 8) }
  }, [grants])
  const counted = summary?.hours === hours ? summary : null
  const failures = counted?.byStatus?.error || 0
  const quiet = !pending.length && !active.length && !runs.length

  const entryRow = (e: LogEntry, inFold: boolean) => {
    const state = statusWord(e.status)
    return (
      <Row
        key={e.id}
        title={inFold ? <T size={13.5}>{exactTime(e.ts, log?.timezone)}</T> : <T size={14} weight={500} lineHeight={19} numberOfLines={2}>{entryWords(e)}</T>}
        description={inFold ? undefined : `${actorWords(e.actor, log?.owner)} · ${rowTime({ key: e.id, entries: [e] }, log?.timezone)}`}
        accessory={state ? <Pill label={state} tone={statusTone(e.status)} /> : undefined}
        chevron
        onPress={() => { holdEntry(e, log?.timezone, log?.owner); router.push({ pathname: '/settings/log', params: { kind: 'entry', id: e.id } }) }}
      />
    )
  }

  return (
    <>
      {error && !logError ? <Notice tone="error">{`Approvals and runs could not be read: ${error}`}</Notice> : null}

      <Section
        title="Right now"
        description={pending.length ? 'Approving from the phone needs its approval code (Settings → Security).' : undefined}
      >
        {!grants ? <Row title={<T size={14} muted>{error ? 'Not known' : 'Loading…'}</T>} /> : quiet ? (
          <Row title="Nothing waiting or running" description="Assistants asking to work through your inbox, and commands and agent runs you accepted from it, show here." />
        ) : null}
        {pending.map((g) => <GrantRow key={g.approvalSessionId} grant={g} onDecided={reload} />)}
        {active.map((g) => <GrantRow key={g.approvalSessionId} grant={g} onDecided={reload} />)}
        {runs.map((r) => {
          const running = r.status === 'running'
          return (
            <Row
              key={`${r.id}-${r.startedAt}`}
              icon={<Hi icon={r.kind === 'agent' ? SparklesIcon : CommandLineIcon} size={14} color={colors.muted} />}
              title={r.label || r.id}
              description={running ? `Running, ${elapsed(r.ms)}` : r.status === 'ok' ? `Finished in ${elapsed(r.ms)}` : undefined}
              accessory={!running && r.status !== 'ok' ? <Pill label={r.error || 'Failed'} tone="error" /> : undefined}
              chevron
              onPress={() => router.push({ pathname: '/settings/log', params: { kind: 'run', id: r.id } })}
            />
          )
        })}
        {decided.length ? (
          <Fold title="Recently decided" description={`${decided.length} ${decided.length === 1 ? 'session' : 'sessions'}`}>
            {decided.map((g) => (
              <Row
                key={g.approvalSessionId}
                title={g.explanation || 'A working session'}
                description={[DECIDED[g.status] || g.status, g.requestedBy, g.denyReason, g.revokeReason].filter(Boolean).join(' · ')}
              />
            ))}
          </Fold>
        ) : null}
      </Section>

      <Section
        id="logs"
        title="Activity"
        action={<IconBtn icon={ArrowPathIcon} label="Refresh" size={16} box={30} onPress={reload} />}
        description={counted ? `${counted.count.toLocaleString()} ${counted.count === 1 ? 'action' : 'actions'} in ${windowWords(hours)}${failures ? `, ${failures.toLocaleString()} failed` : ''}.` : undefined}
      >
        {chain ? (
          <Row title="One chain of actions" control={<Btn compact title="Show everything" onPress={() => setChain('')} />} />
        ) : (
          <>
            <Row
              title="How far back"
              stacked
              control={<Segmented options={WINDOWS.map((w) => ({ value: String(w.value), label: w.label }))} value={String(hours)} onChange={(v) => setHours(Number(v))} />}
            />
            <Row title="Kind" control={<Picker label="Kind" value={action} options={[...ACTION_FILTERS]} onChange={setAction} />} />
            <Row title="Result" control={<Picker label="Result" value={status} options={[...STATUS_FILTERS]} onChange={setStatus} />} />
          </>
        )}
        {logError ? <Row title="The log could not be read" description={logError} control={<Btn compact title="Try again" onPress={reload} />} /> : null}
        {!log ? (logError ? null : <Row title={<T size={14} muted>Loading the log…</T>} />) : !rows.length ? (
          <Row title={chain ? 'Nothing is left of this chain in the log' : action || status ? `Nothing like that in ${windowWords(hours)}` : `Totem did nothing in ${windowWords(hours)}`} />
        ) : rows.map((row) => {
          const e = row.entries[0]
          if (row.entries.length === 1) return entryRow(e, false)
          const shown = isOpen(row)
          return (
            <React.Fragment key={row.entries[row.entries.length - 1].id}>
              <Row
                title={<T size={14} weight={500} lineHeight={19} numberOfLines={2}>{entryWords(e)}</T>}
                description={`${actorWords(e.actor, log.owner)} · ${rowTime(row, log.timezone)}`}
                accessibilityLabel={`${entryWords(e)}, ${row.entries.length} times, ${rowTime(row, log.timezone)}. ${shown ? 'Hide' : 'Show'} each one`}
                accessory={
                  <>
                    <T size={13.5} muted style={{ fontVariant: ['tabular-nums'] }}>×{row.entries.length}</T>
                    <Hi icon={shown ? ChevronDownIcon : ChevronRightIcon} size={15} color={colors.muted} strokeWidth={2} />
                  </>
                }
                onPress={() => toggle(row)}
              />
              {shown ? row.entries.map((x) => entryRow(x, true)) : null}
            </React.Fragment>
          )
        })}
        {log && log.entries.length < log.total ? (
          <Row
            title={`Newest ${log.entries.length.toLocaleString()} of ${log.total.toLocaleString()}`}
            control={<Btn compact title={loadingOlder ? 'Loading…' : 'Load older'} disabled={loadingOlder} onPress={() => void loadOlder()} />}
          />
        ) : null}
      </Section>

      {outputs.length ? (
        <Section title="Command outputs" description="What commands you accepted from the inbox printed.">
          {outputs.map((o) => (
            <Row
              key={o.id}
              title={<T size={13.5} style={{ fontFamily: fonts.mono }} numberOfLines={1}>{o.label || o.id}</T>}
              description={[o.ms != null ? elapsed(o.ms) : '', o.finishedAt ? agoText(o.finishedAt) : ''].filter(Boolean).join(' · ') || undefined}
              accessory={o.ok ? undefined : <Pill label={`Exit ${o.exitCode ?? 'unknown'}`} tone="error" />}
              chevron
              onPress={() => router.push({ pathname: '/settings/log', params: { kind: 'output', id: o.id } })}
            />
          ))}
        </Section>
      ) : null}
    </>
  )
}
