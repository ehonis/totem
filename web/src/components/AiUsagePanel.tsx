/**
 * Settings → Usage › Live quota: what is left in every login's limits, drawn from the
 * bridge's own snapshot (ai-usage/), which arrives over GET /api/ai-usage/stream.
 * Refresh forces a read; it is not how you find out a bar moved.
 *
 * Bars draw what is left, so a short bar always means running out, and a colour never
 * says it alone: the percentage is beside it, and a word joins it once it is low.
 * What a row says is loginRows.ts, shared with the iPhone app.
 */
import React from 'react'
import IconExternalLink from '@tabler/icons-react/dist/esm/icons/IconExternalLink.mjs'
import { useAiUsageLive } from '../useAiUsageLive'
import { relTime } from '../usageMeta'
import { ProviderLogo, TI } from '../chat/ui'
import { Hi, ArrowPathIcon } from '../icons'
import { SettingsFailed, SettingsRow, SettingsSection } from './settings/ui'
import { leftWords, loginRows, meterState, resetWords } from './settings/loginRows'
import type { LoginRow, State } from './settings/loginRows'

export function StateWord({ state }: { state: State }) {
  return state.word ? <span className={`lg-state ${state.tone}`}>{state.word}</span> : null
}

/** One window: its name, a bar of what is left, and when it resets. */
export function QuotaMeter({ meter, compact }: { meter: any; compact?: boolean }) {
  const state = meterState(meter.remainingPct)
  const width = Math.max(0, Math.min(100, meter.remainingPct ?? 0))
  const reset = resetWords(meter)
  return (
    <div className={`quota-meter${compact ? ' compact' : ''}`} data-tone={state.tone || 'ok'}>
      <span className="quota-meter-label">{meter.label}</span>
      <div className="quota-track" aria-hidden="true"><div className="quota-fill" style={{ width: `${width}%` }} /></div>
      <span className="quota-meter-value"><StateWord state={state} /> {leftWords(meter.remainingPct)}</span>
      {!compact && <span className="quota-meter-reset">{reset}</span>}
    </div>
  )
}

function Login({ row }: { row: LoginRow }) {
  return (
    <div className="setting-row sr lg-row">
      <span className="lg-logo"><ProviderLogo driver={row.driver} name={row.title} size={18} /></span>
      <div className="setting-copy">
        <div className="sr-title"><strong>{row.title}</strong></div>
        {row.line && <span className="sr-desc">{row.line}</span>}
      </div>
      <div className="setting-control">
        <StateWord state={row.state} />
        {row.url && (
          <a className="icon-btn small" href={row.url} target="_blank" rel="noreferrer" title="Open its usage page" aria-label={`Open the usage page for ${row.title}`}>
            <TI icon={IconExternalLink} size={15} />
          </a>
        )}
      </div>
      {(row.problem || row.meters.length > 0 || row.notes || row.state.tone === '') && (
        <div className="sr-body lg-body">
          {row.meters.map((m) => <QuotaMeter key={m.key || m.label} meter={m} />)}
          {row.problem && <p>{row.problem}</p>}
          {!row.meters.length && !row.problem && <p>No limits reported.</p>}
          {row.notes && <p>{row.notes}</p>}
        </div>
      )}
    </div>
  )
}

interface AiUsagePanelProps {
  onAuthError: () => void
  description?: string
  /** Bump to force an immediate re-read, e.g. after the tracking editor saves. */
  reloadKey?: number
  /** Beside Refresh in the heading. */
  action?: React.ReactNode
  /** Shown in place of the readings: the tracking editor. */
  editor?: React.ReactNode
}

export default function AiUsagePanel({ onAuthError, description, reloadKey = 0, action, editor }: AiUsagePanelProps) {
  const { data, err, busy, forceRefresh } = useAiUsageLive({ onAuthError, reloadKey })
  const rows = data?.ok ? loginRows(data) : []
  const failed = err || (data && !data.ok ? data.error || 'The server did not say why.' : '')
  return (
    <SettingsSection
      id="quota"
      title="Live quota"
      description={description}
      plain={!!editor || (!!failed && !data?.ok)}
      action={
        <>
          {!editor && data?.ok && data.updatedAt && <span className="muted ss-meta">Updated {relTime(data.updatedAt)}</span>}
          {!editor && (
            <button type="button" className="icon-btn small" onClick={() => { void forceRefresh() }} disabled={busy} title="Read the limits again" aria-label="Read the limits again">
              <Hi icon={ArrowPathIcon} size={16} className={busy ? 'spin' : ''} />
            </button>
          )}
          {action}
        </>
      }
    >
      {editor || (failed && !data?.ok ? (
        <SettingsFailed title="The limits could not be read" error={failed} onRetry={() => { void forceRefresh() }} />
      ) : !data ? (
        <SettingsRow title={<span className="muted" role="status">Reading limits…</span>} />
      ) : (
        <>
          {failed && (
            <SettingsRow
              title="The limits could not be read again"
              description={<span role="alert">These are the last readings. {failed}</span>}
              control={<button type="button" className="btn compact" onClick={() => { void forceRefresh() }}>Try again</button>}
            />
          )}
          {data.proxy?.configured && data.proxy.reachable === false && (
            <SettingsRow title="CLIProxy is not answering" description="These are its last readings." />
          )}
          {rows.map((row) => <Login key={row.id} row={row} />)}
          {!rows.length && (
            <SettingsRow title="No login reports its limits yet" description="Sign in to Claude or Codex on the server, or turn quota polling on under Edit tracking." />
          )}
        </>
      ))}
    </SettingsSection>
  )
}
