import React, { useEffect, useState, useCallback, useRef } from 'react'
import { getUsage, getAssistantUsage, AuthError } from '../api'
import { useSettings } from '../settings'
import { ProviderLogo } from '../chat/ui'
import AiUsagePanel from './AiUsagePanel'
import AiUsageSettings from './AiUsageSettings'
import { SettingsFailed, SettingsFold, SettingsPage, SettingsRow, SettingsSection } from './settings/ui'
import { driverName, driverOfId } from './settings/loginRows'
import {
  fmtInt, fmtUsd, fmtTok, relTime,
  CHANNEL_ORDER, CHANNEL_META, PROVIDER_ORDER, PROVIDER_META,
  ActivityChart, UsageChip,
} from '../usageMeta'
import { Hi, Cog6ToothIcon } from '../icons'

function renewLabel(iso: any) {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d as any)) return ''
  const days = Math.round((d as any - Date.now()) / 86400000)
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return days >= 0 ? `renews ${date}` : `renewed ${date}`
}

const joined = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' · ')

/** One subscription: what it costs and what it did. Its limits are in Live quota, above. */
export function ServiceRow({ s }: { s: any }) {
  const u = s.usage || {}
  const name = s.name || driverName(s.id)
  const stats = s.error ? [] : s.id === 'claude' ? [
    u.totalTokens != null && `${fmtTok(u.totalTokens)} tokens`,
    u.messages != null && `${fmtInt(u.messages)} messages`,
    u.estCostUsd != null && `worth about ${fmtUsd(u.estCostUsd)}`,
  ] : s.id === 'codex' ? [
    u.windows?.length ? `${fmtTok(u.totalTokens)} tokens in the last session` : 'No recent session',
  ] : [
    u.totalPercentUsed != null && `${Math.round(u.totalPercentUsed)}% of what is included used`,
    u.units && `${fmtInt(u.units.used)} of ${fmtInt(u.units.limit)} units`,
    u.aiEdits != null && `${fmtInt(u.aiEdits)} AI edits`,
  ]
  const models = !s.error && s.id === 'claude' && u.byModel
    ? Object.entries(u.byModel)
        .map(([model, m]: [string, any]) => ({ model, ...m }))
        .sort((a, b) => (b.tokens || 0) - (a.tokens || 0))
        .slice(0, 3)
    : []
  const notes = s.error ? [] : [u.note, u.message, u.apiMessage].filter(Boolean)
  const facts = joined(stats)
  return (
    <div className="setting-row sr lg-row">
      <span className="lg-logo"><ProviderLogo driver={s.id} name={name} size={18} /></span>
      <div className="setting-copy">
        <div className="sr-title"><strong>{name}</strong></div>
        <span className="sr-desc">
          {joined([s.plan, renewLabel(s.renewsAt), u.lastActivity && `active ${relTime(u.lastActivity)}`]) || 'No plan on record'}
        </span>
      </div>
      <div className="setting-control">
        {s.error ? <span className="lg-state bad">Can’t read</span>
          : s.priceUsd != null && <span className="lg-price">{fmtUsd(s.priceUsd)} a month</span>}
      </div>
      {(s.error || facts || models.length > 0 || notes.length > 0) && (
        <div className="sr-body lg-body">
          {s.error && <p>{s.error}</p>}
          {facts && <p className="lg-facts">{facts}</p>}
          {models.map((m: any) => (
            <p key={m.model}>{m.model.replace('claude-', '')} · {fmtTok(m.tokens)} · {fmtUsd(Math.round((m.costUsd || 0) * 100) / 100)}</p>
          ))}
          {notes.map((n: string) => <p key={n}>{n}</p>)}
        </div>
      )}
    </div>
  )
}

export function AssistantActivity({ a }: { a: any }) {
  if (!(a?.total > 0)) {
    return <SettingsRow title="No requests yet" description="Every request Totem answers from the chat, the phone shortcut or an MCP client is counted here." />
  }
  const counted = (order: string[], counts: Record<string, number> = {}) =>
    [...order, ...Object.keys(counts).filter((id) => !order.includes(id))]
      .map((id) => [id, counts[id] || 0] as const)
      .filter(([, n]) => n > 0)
  const channels = counted(CHANNEL_ORDER, a.byChannel)
  const providers = counted(PROVIDER_ORDER, a.byProvider)
  const recent: any[] = (a.recent || []).slice(0, 8)
  return (
    <>
      <SettingsRow
        title="Requests"
        description={joined([
          a.since && `Since ${new Date(a.since).toLocaleDateString([], { month: 'short', day: 'numeric' })}`,
          a.avgMs != null && `about ${(a.avgMs / 1000).toFixed(1)}s a reply`,
          a.errorRate > 0 && `${a.errorRate}% failed`,
          a.lastUsed && `last ${relTime(a.lastUsed)}`,
        ])}
        control={
          <dl className="us-stats">
            {([['Today', a.today], ['7 days', a.last7d], ['30 days', a.last30d], ['All time', a.total]] as const).map(([label, n]) => (
              <div key={label}><dt>{label}</dt><dd>{fmtInt(n)}</dd></div>
            ))}
          </dl>
        }
      >
        <ActivityChart daily={a.daily} />
      </SettingsRow>
      {channels.length > 0 && (
        <SettingsRow title="Asked from" control={channels.map(([id, n]) => (
          <UsageChip key={id} label={CHANNEL_META[id]?.label || id} count={n} color={CHANNEL_META[id]?.color} />
        ))} />
      )}
      {providers.length > 0 && (
        <SettingsRow title="Answered by" control={providers.map(([id, n]) => (
          <UsageChip key={id} label={driverName(id)} count={n} color={PROVIDER_META[driverOfId(id)]?.color || 'var(--muted)'} />
        ))} />
      )}
      {recent.length > 0 && (
        <SettingsFold title="Recent requests" description={`The last ${recent.length}`}>
          {recent.map((e, i) => (
            <SettingsRow
              key={i}
              title={e.preview || 'No preview'}
              description={joined([relTime(e.ts), CHANNEL_META[e.channel]?.label || e.channel])}
              control={e.ok ? undefined : <span className="lg-state bad">Failed</span>}
            />
          ))}
        </SettingsFold>
      )}
    </>
  )
}

interface UsageViewProps {
  onAuthError: () => void
}

export default function UsageView({ onAuthError }: UsageViewProps) {
  const { autoRefresh } = useSettings()
  const [data, setData] = useState<any>(null)
  const [assistant, setAssistant] = useState<any>(null)
  const [err, setErr] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  // Bumped after a save in the editor, so the live readings take the new names.
  const [reloadKey, setReloadKey] = useState(0)
  const timer = useRef<any>(null)

  const load = useCallback(async () => {
    try {
      const [d, a] = await Promise.all([getUsage(), getAssistantUsage()])
      setData(d); setAssistant(a); setErr(null)
    } catch (e: any) {
      if (e instanceof AuthError) { onAuthError(); return }
      setErr(e.message)
    }
  }, [onAuthError])

  const onSettingsChanged = useCallback(() => {
    setReloadKey((k) => k + 1)
    load()
  }, [load])

  useEffect(() => {
    load()
    if (!autoRefresh) return undefined
    timer.current = setInterval(load, 30000)
    return () => clearInterval(timer.current)
  }, [load, autoRefresh])

  const services: any[] = data?.services || []
  const priced = services.filter((s) => s.priceUsd)
  const monthly = priced.reduce((sum, s) => sum + s.priceUsd, 0)

  return (
    <SettingsPage>
      {/* Not behind the reads below: a broken /api/usage is one of the things this is opened to fix. */}
      <AiUsagePanel
        onAuthError={onAuthError}
        reloadKey={reloadKey}
        description={editing ? 'Which logins are tracked, what they are called and what they cost.' : 'What is left in each login’s limits. A short bar means running out.'}
        action={
          <button type="button" className={`btn compact ${editing ? 'on' : ''}`} onClick={() => setEditing((v) => !v)} aria-pressed={editing}>
            <Hi icon={Cog6ToothIcon} size={15} /> {editing ? 'Done' : 'Edit tracking'}
          </button>
        }
        editor={editing ? <AiUsageSettings onAuthError={onAuthError} onChanged={onSettingsChanged} /> : undefined}
      />
      {err && (
        <SettingsFailed title="Activity and subscriptions could not be read" error={err} onRetry={() => { void load() }} />
      )}
      {(data || !err) && (
        <>
          <SettingsSection id="activity" title="Assistant activity" description="Requests Totem answered.">
            {data ? <AssistantActivity a={assistant} /> : <SettingsRow title={<span className="muted" role="status">Loading activity…</span>} />}
          </SettingsSection>
          <SettingsSection id="subscriptions" title="Subscriptions" description={monthly ? `${fmtUsd(monthly)} a month across ${priced.length}.` : 'What each one costs and when it renews.'}>
            {!data ? <SettingsRow title={<span className="muted" role="status">Loading subscriptions…</span>} />
              : services.length ? services.map((s) => <ServiceRow key={s.id} s={s} />)
                : <SettingsRow title="No subscriptions found" description="A login found on the server shows here. Its price and renewal date are set under Edit tracking." />}
          </SettingsSection>
        </>
      )}
    </SettingsPage>
  )
}
