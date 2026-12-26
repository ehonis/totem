// Settings → Usage (web UsageView.tsx): what is left in each AI account's limits,
// read live; what Totem answered, by channel and account; and each subscription's
// price, renewal and token use. "Edit tracking" (AiUsageSettings.tsx) is its own
// pushed screen; this pane re-reads when it comes back.
import React, { useCallback, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { AuthError, getAssistantUsage, getUsage } from '../../../lib/api'
import { useAiUsageLive } from '../../../lib/useAiUsageLive'
import { useSettings } from '../../../lib/settings'
import {
  CHANNEL_META, CHANNEL_ORDER, PROVIDER_META, PROVIDER_ORDER, fmtInt, fmtTok, fmtUsd, relTime,
} from '../../../lib/usageMeta'
import { Hi, ArrowPathIcon, Cog6ToothIcon } from '../../../lib/icons'
import { colors, alpha } from '../../../theme'
import { T } from '../../../ui/Text'
import { Btn } from '../../../ui/kit'
import { ProviderLogo } from '../../chat/ui'
import { ActivityChart } from '../usage/ActivityChart'
import { driverName, driverOfId, leftWords, loginRows, meterState, resetWords } from '../../../lib/components/settings/loginRows'
import type { LoginRow } from '../../../lib/components/settings/loginRows'
import type { UsageMeter } from '../../../lib/usagePools'
import { Fold, Row, Section, StateWord } from '../ui'

const POLL_MS = 30_000

const joined = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' · ')

function renewLabel(iso: any) {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return d.getTime() >= Date.now() - 43_200_000 ? `renews ${date}` : `renewed ${date}`
}

/** A number over its caption. */
function Stat({ value, label }: { value: string; label: string }) {
  return (
    <View style={{ flex: 1, minWidth: 64 }} accessible accessibilityLabel={`${label}, ${value}`}>
      <T size={18} weight={600} style={{ fontVariant: ['tabular-nums'] }}>{value}</T>
      <T size={12} muted>{label}</T>
    </View>
  )
}

function Chip({ label, count, color, icon }: { label: string; count: number; color?: string; icon?: any }) {
  const c = color || colors.muted
  return (
    <View style={[st.chip, { borderColor: alpha(c, 0.4), backgroundColor: alpha(c, 0.1) }]}>
      {icon ? <Hi icon={icon} size={12} color={c} /> : null}
      <T size={12}>{label}</T>
      <T size={12} weight={600}>{fmtInt(count)}</T>
    </View>
  )
}

/** One window: its name, what is left, a bar of the same, and when it resets. */
function Meter({ meter }: { meter: UsageMeter }) {
  const state = meterState(meter.remainingPct)
  const color = state.tone === 'bad' ? colors.red : state.tone === 'warn' ? colors.amber : colors.green
  const left = joined([state.word, leftWords(meter.remainingPct)])
  const reset = resetWords(meter)
  return (
    <View style={{ gap: 5 }} accessible accessibilityLabel={joined([meter.label, left, reset])}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
        <T size={13} numberOfLines={1} style={{ flexShrink: 1 }}>{meter.label}</T>
        {reset ? <T size={12} muted numberOfLines={1} style={{ flexShrink: 1, fontVariant: ['tabular-nums'] }}>{reset}</T> : null}
        <T size={13} style={{ marginLeft: 'auto', fontVariant: ['tabular-nums'] }} color={state.tone ? color : undefined}>{left}</T>
      </View>
      <View style={[st.track, { backgroundColor: alpha(color, 0.18) }]}>
        <View style={[st.fill, { backgroundColor: color, width: `${Math.max(0, Math.min(100, meter.remainingPct ?? 0))}%` }]} />
      </View>
    </View>
  )
}

function Login({ row }: { row: LoginRow }) {
  return (
    <Row
      icon={<ProviderLogo driver={row.driver} name={row.title} size={17} />}
      title={row.title}
      description={row.line || undefined}
      accessory={row.state.word ? <StateWord state={row.state} /> : undefined}
    >
      <View style={{ gap: 10 }}>
        {row.meters.map((m) => <Meter key={m.key || m.label} meter={m} />)}
        {row.problem ? <T size={12.5} muted lineHeight={17}>{row.problem}</T> : null}
        {!row.meters.length && !row.problem && !row.state.word ? <T size={12.5} muted>No limits reported.</T> : null}
        {row.notes ? <T size={12.5} muted lineHeight={17}>{row.notes}</T> : null}
      </View>
    </Row>
  )
}

function LiveQuota({ live }: { live: any }) {
  const data = live.data
  const failed = live.err || (data && !data.ok ? data.error || 'The server did not say why.' : '')
  const failure = failed ? (
    <Row
      title={data?.ok ? 'The limits could not be read again' : 'The limits could not be read'}
      description={data?.ok ? `These are the last readings. ${failed}` : failed}
      control={<Btn compact title="Try again" disabled={live.busy} onPress={() => { void live.forceRefresh() }} />}
    />
  ) : null
  if (failure && !data?.ok) return failure
  if (!data) return <Row title={<T size={14} muted>Reading limits…</T>} />
  const rows = loginRows(data)
  return (
    <>
      {failure}
      {data.proxy?.configured && data.proxy.reachable === false
        ? <Row title="CLIProxy is not answering" description="These are its last readings." /> : null}
      {rows.map((row) => <Login key={row.id} row={row} />)}
      {!rows.length ? <Row title="No login reports its limits yet" description="Sign in to Claude or Codex on the server, or turn quota polling on under Edit tracking." /> : null}
    </>
  )
}

function AssistantActivity({ a }: { a: any }) {
  if (!(a?.total > 0)) {
    return <Row title="No requests yet" description="Every request Totem answers from the chat, the phone shortcut or an MCP client is counted here." />
  }
  const counted = (order: string[], counts: Record<string, number> = {}) =>
    [...order, ...Object.keys(counts).filter((id) => !order.includes(id))]
      .map((id) => [id, counts[id] || 0] as const).filter(([, n]) => n > 0)
  const channels = counted(CHANNEL_ORDER, a.byChannel)
  const providers = counted(PROVIDER_ORDER, a.byProvider)
  const recent: any[] = (a.recent || []).slice(0, 8)
  return (
    <>
      <Row
        title="Requests"
        description={joined([
          a.since && `Since ${new Date(a.since).toLocaleDateString([], { month: 'short', day: 'numeric' })}`,
          a.avgMs != null && `about ${(a.avgMs / 1000).toFixed(1)}s a reply`,
          a.errorRate > 0 && `${a.errorRate}% failed`,
          a.lastUsed && `last ${relTime(a.lastUsed)}`,
        ])}
      >
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Stat value={fmtInt(a.today)} label="Today" />
            <Stat value={fmtInt(a.last7d)} label="7 days" />
            <Stat value={fmtInt(a.last30d)} label="30 days" />
            <Stat value={fmtInt(a.total)} label="All time" />
          </View>
          <ActivityChart daily={a.daily} />
        </View>
      </Row>
      {channels.length ? (
        <Row title="Asked from">
          <View style={st.chips}>
            {channels.map(([id, n]) => <Chip key={id} label={CHANNEL_META[id]?.label || id} count={n} color={CHANNEL_META[id]?.color} icon={CHANNEL_META[id]?.icon} />)}
          </View>
        </Row>
      ) : null}
      {providers.length ? (
        <Row title="Answered by">
          <View style={st.chips}>
            {providers.map(([id, n]) => <Chip key={id} label={driverName(id)} count={n} color={PROVIDER_META[driverOfId(id)]?.color} />)}
          </View>
        </Row>
      ) : null}
      {recent.length ? (
        <Fold title="Recent requests" description={`The last ${recent.length}`}>
          {recent.map((e, i) => (
            <Row
              key={i}
              title={e.preview || 'No preview'}
              description={joined([relTime(e.ts), CHANNEL_META[e.channel]?.label || e.channel])}
              accessory={e.ok ? undefined : <StateWord state={{ word: 'Failed', tone: 'bad' }} />}
            />
          ))}
        </Fold>
      ) : null}
    </>
  )
}

/** One subscription: what it costs and what it did. Its limits are in Live quota, above. */
function ServiceRow({ s }: { s: any }) {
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
    ? Object.entries(u.byModel).map(([model, m]: [string, any]) => ({ model, ...m })).sort((a, b) => (b.tokens || 0) - (a.tokens || 0)).slice(0, 3)
    : []
  const facts = joined(stats)
  const small = s.error ? [s.error]
    : [...models.map((m) => joined([m.model.replace('claude-', ''), fmtTok(m.tokens), fmtUsd(Math.round((m.costUsd || 0) * 100) / 100)])),
      ...[u.note, u.message, u.apiMessage].filter(Boolean)]
  return (
    <Row
      icon={<ProviderLogo driver={s.id} name={name} size={17} />}
      title={name}
      description={joined([s.plan, renewLabel(s.renewsAt), u.lastActivity && `active ${relTime(u.lastActivity)}`]) || 'No plan on record'}
      accessory={s.error ? <StateWord state={{ word: 'Can’t read', tone: 'bad' }} />
        : s.priceUsd != null ? <T size={13} style={{ fontVariant: ['tabular-nums'] }}>{`${fmtUsd(s.priceUsd)} a month`}</T> : undefined}
    >
      {facts || small.length ? (
        <View style={{ gap: 2 }}>
          {facts ? <T size={12.5} lineHeight={17}>{facts}</T> : null}
          {small.map((line) => <T key={line} size={12.5} muted lineHeight={17}>{line}</T>)}
        </View>
      ) : null}
    </Row>
  )
}

export default function UsagePane(_: { target?: string }) {
  const { autoRefresh } = useSettings()
  const [data, setData] = useState<any>(null)
  const [assistant, setAssistant] = useState<any>(null)
  const [err, setErr] = useState<string | null>(null)
  const alive = useRef(true)

  const load = useCallback(async () => {
    try {
      const [d, a] = await Promise.all([getUsage(), getAssistantUsage()])
      if (!alive.current) return
      setData(d); setAssistant(a); setErr(null)
    } catch (e: any) {
      if (e instanceof AuthError || !alive.current) return
      setErr(e?.message || String(e))
    }
  }, [])

  // Re-read on every return (Edit tracking may have renamed or hidden something),
  // and poll only while the pane is on screen.
  useFocusEffect(useCallback(() => {
    alive.current = true
    void load()
    const timer = autoRefresh ? setInterval(load, POLL_MS) : null
    return () => { alive.current = false; if (timer) clearInterval(timer) }
  }, [load, autoRefresh]))

  const live = useAiUsageLive() as any
  const services: any[] = data?.services || []
  const priced = services.filter((s) => s.priceUsd)
  const monthly = priced.reduce((sum, s) => sum + s.priceUsd, 0)
  return (
    <>
      <Section
        id="quota"
        title="Live quota"
        action={
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Btn compact icon={ArrowPathIcon} label="Read the limits again" hitSlop={8} disabled={live.busy} onPress={() => { void live.forceRefresh() }} />
            <Btn compact icon={Cog6ToothIcon} title="Edit tracking" onPress={() => router.push('/settings/usage-tracking')} />
          </View>
        }
        description={`What is left in each login’s limits. A short bar means running out.${live.data?.updatedAt ? ` Updated ${relTime(live.data.updatedAt)}.` : ''}`}
      >
        <LiveQuota live={live} />
      </Section>
      {err ? (
        <Section>
          <Row title="Activity and subscriptions could not be read" description={err} control={<Btn compact title="Try again" onPress={() => { void load() }} />} />
        </Section>
      ) : null}
      {data || !err ? (
        <>
          <Section id="activity" title="Assistant activity" description="Requests Totem answered.">
            {data ? <AssistantActivity a={assistant} /> : <Row title={<T size={14} muted>Loading activity…</T>} />}
          </Section>
          <Section id="subscriptions" title="Subscriptions" description={monthly ? `${fmtUsd(monthly)} a month across ${priced.length}.` : 'What each one costs and when it renews.'}>
            {!data ? <Row title={<T size={14} muted>Loading subscriptions…</T>} />
              : services.length ? services.map((s) => <ServiceRow key={s.id} s={s} />)
                : <Row title="No subscriptions found" description="A login found on the server shows here. Its price and renewal date are set under Edit tracking." />}
          </Section>
        </>
      ) : null}
    </>
  )
}

const st = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, borderWidth: 1 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3 },
})
