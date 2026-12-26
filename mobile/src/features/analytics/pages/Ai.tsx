import React from 'react'
import { View } from 'react-native'
import { duration, percent, rankTools, rate, sources, type Stats } from '../../../lib/analytics/insights'
import { addUp, amount, HUES, inDays, inHours, largest, lineOf, REST_HUE, rowsOf, type Line, type Report } from '../../../lib/analytics/report'
import { byProject, UNNAMED, type Cell } from '../../../lib/analytics/reports/grids'
import { MagnifyingGlassIcon } from '../../../lib/icons'
import { colors, textAlpha } from '../../../theme'
import { Btn, Input } from '../../../ui/kit'
import { T } from '../../../ui/Text'
import { DayChart, HourChart, RED, Spark, Swatch } from '../Chart'
import { Choice, Picker } from '../controls'
import { useAnalytics, useHues, useKept, useReport, useTurn } from '../page'
import { Figures, Part, Quiet, Rows, st, Title, type RowItem } from '../parts'
import { isOneDay, spoken } from '../words'

export function Agents() {
  const { today } = useAnalytics()
  const cost = useReport('cost')
  const time = useReport('agent-time')
  const models = useReport('models')
  // Months of readings take the bridge seconds to go through, and it answers one question at a time.
  const limits = useReport('limits', { enabled: useTurn(cost, time, models) })
  const unpriced = cost.report ? lineOf(cost.report, 'unpriced').total : 0
  return <>
    {/* No price is not a price of nothing, so days with only unpriced replies have no cost to draw. */}
    <Part title="Chat cost at API prices" guess={760} day={630} state={cost} what="priced replies" never="A reply is counted once its account reports a price, as Claude and OpenCode do."
      lines={(r) => [lineOf(r, 'cost')]} nothing={unpriced ? `${unpriced === 1 ? 'The one reply' : `None of the ${amount(unpriced)} replies`} ${inDays(cost.report!.range, today)} has ${unpriced === 1 ? 'no' : 'a'} price.` : undefined}>
      {(report) => <Cost report={report} />}
    </Part>
    <Part title="How long agents worked" guess={700} day={684} state={time} what="agent time" never="Totem times each reply and background job from the first one it runs.">
      {(report) => <Time report={report} />}
    </Part>
    <Part title="Which model gets which work" guess={900} day={800} state={models} what="replies" never="Replies are counted here by project and model as agents answer.">
      {(report) => <Models report={report} />}
    </Part>
    <Part title="Time lost to limits" guess={400} state={limits} what="limits reached" never="Totem keeps each reading of a login’s limits from the day CLIProxy is connected." nothing="No login reached a limit."
      lines={(r) => [...r.series, ...rowsOf(r, 'logins')]}>
      {(report) => <Limits report={report} />}
    </Part>
  </>
}

function Cost({ report }: { report: Report }) {
  const [by, setBy] = useKept<'projects' | 'models'>('cost by', 'projects')
  const lines = rowsOf(report, by).filter((l) => l.total)
  const shown = largest(lines, 6, by === 'projects' ? 'other projects' : 'other models')
  const hues = useHues(`cost ${by}`, shown.map((l) => l.id).filter((id) => id !== 'rest'))
  const [total, priced, unpriced] = ['cost', 'priced', 'unpriced'].map((id) => lineOf(report, id))
  const each = (of: number | null, among: number | null) => of !== null && among ? of / among : null
  return <>
    <Figures items={[
      { label: 'At API prices', line: total },
      { label: 'Each priced reply', line: { id: 'each', label: 'Each', unit: 'usd', total: each(total.total, priced.total), previousTotal: each(total.previousTotal, priced.previousTotal) } },
      { label: 'Replies with a price', line: priced, value: `${amount(priced.total)} of ${amount((priced.total ?? 0) + (unpriced.total ?? 0))}` },
    ]} />
    <Choice name="Cost by" value={by} onChange={setBy} options={[['projects', 'Project'], ['models', 'Model']]} />
    {!isOneDay(report) && <DayChart report={report} title="Cost by day" lines={shown} hues={hues} />}
    <Rows title={by === 'projects' ? 'Projects' : 'Models'} first={5} rows={lines.map((l) => ({ id: l.id, label: l.label, color: hues.get(l.id) ?? REST_HUE, value: amount(l.total, 'usd'), line: l }))} />
  </>
}

const PARTS = ['chats', 'jobs', 'voice']

function Time({ report }: { report: Report }) {
  const [by, setBy] = useKept<'projects' | 'jobs'>('time by', 'projects')
  const { today } = useAnalytics()
  const hues = useHues('agent time', PARTS)
  const parts = PARTS.map((id) => inHours(lineOf(report, id)))
  const lines = rowsOf(report, by).filter((l) => l.total).map(inHours)
  return <>
    <Figures items={[
      { label: 'In all', line: addUp('all', 'In all', 'hours', parts) },
      { label: 'Chats', line: parts[0] },
      { label: 'Background jobs', line: parts[1] },
      { label: 'Voice', line: parts[2] },
    ]} />
    {!isOneDay(report) && <DayChart report={report} title="Hours by day" lines={parts} hues={hues} />}
    <Rows title={by === 'projects' ? 'In chats' : 'In the background'} first={4} empty={`${by === 'projects' ? 'No chat has a time' : 'No job ran'} ${inDays(report.range, today)}.`}
      actions={<Choice name="Time by" value={by} onChange={setBy} options={[['projects', 'Project'], ['jobs', 'Job']]} />}
      rows={lines.map((l) => ({ id: l.id, label: l.label, bar: (l.total ?? 0) / lines[0].total!, value: amount(l.total, 'hours'), line: l }))} />
  </>
}

/** Replies by model, and each project's own replies split by model, every part named with its count. */
function Models({ report }: { report: Report }) {
  const lines = rowsOf(report, 'models')
  const unnamed = lineOf(report, 'unnamed')
  const { models, projects } = byProject((report.breakdowns.matrix ?? []) as Cell[], 6, HUES.length)
  const id = (m: typeof models[number]) => m.models.length > 1 ? 'others' : m.label
  const hues = useHues('models', models.map(id).filter((m) => m !== UNNAMED))
  const color = (m: typeof models[number]) => hues.get(id(m)) ?? REST_HUE
  return <>
    <Figures items={[
      { label: 'Replies', line: lineOf(report, 'replies') },
      { label: 'Models used', line: unnamed, value: amount(lines.filter((l) => l.id !== 'unknown' && l.total).length), note: '' },
      { label: 'With no model recorded', line: unnamed },
    ]} />
    <Rows title="Every project" rows={models.map((m) => {
      const line = addUp(m.label, m.label, 'replies', lines.filter((l) => m.models.includes(l.label)))
      return { id: m.label, label: m.label, color: color(m), value: amount(line.total), says: 'replies', line, note: m.models.length > 1 ? m.models.join(', ') : undefined }
    })} />
    <View>
      <Title>By project</Title>
      {projects.map((p, n) => {
        const parts = models.flatMap((m, i) => p.replies[i] ? [{ m, n: p.replies[i] }] : [])
        return <View key={p.id} accessible accessibilityLabel={spoken(`${p.label}: ${amount(p.total)} replies`, ...parts.map((x) => `${x.m.label} ${amount(x.n)}`))} style={[st.row, n < projects.length - 1 && st.rule]}>
          <View style={{ flexDirection: 'row', gap: 12 }}><T weight={500} style={{ flex: 1 }}>{p.label}</T><T weight={600} style={st.number}>{amount(p.total)}</T></View>
          <View style={{ flexDirection: 'row', gap: 2, height: 8, borderRadius: 2, overflow: 'hidden' }}>{parts.map((x) => <View key={x.m.label} style={{ flex: x.n, backgroundColor: color(x.m) }} />)}</View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 2 }}>{parts.map((x) => <View key={x.m.label} style={{ flexDirection: 'row', gap: 6, flexShrink: 1 }}>
            <Swatch color={color(x.m)} /><T size={13} color={textAlpha(80)} style={{ flexShrink: 1 }}>{x.m.label} <T size={13} weight={600} style={st.number}>{amount(x.n)}</T></T>
          </View>)}</View>
        </View>
      })}
    </View>
  </>
}

function Limits({ report }: { report: Report }) {
  const { proxy, open, has } = useAnalytics()
  const blocked = report.series.filter((l) => l.provider).map((l): Line => ({ ...l, label: l.label.replace(/ fully blocked$/, '') }))
  const hues = useHues('blocked', blocked.map((l) => l.id))
  return <>
    <Figures items={[{ label: 'Limits reached', line: lineOf(report, 'hits') }, ...blocked.map((l) => ({ label: `${l.label} blocked`, line: l }))]} />
    {!isOneDay(report) && blocked.length > 0 && <DayChart report={report} title="Hours with no login left, by day" lines={blocked} hues={hues} unit="hours" />}
    {proxy && has('proxy') && <Btn compact title="By login" onPress={() => open('cliproxy')} style={st.button} />}
  </>
}

// ---- AI usage --------------------------------------------------------------------------

export function AiUsage() {
  const { onNavigate } = useAnalytics()
  const state = useReport('ai-usage')
  return <>
    <View style={{ gap: 8 }}>
      <Quiet>What Totem’s own chats used.</Quiet>
      <Btn compact title="What is left of each limit now" onPress={() => onNavigate({ tab: 'settings', sub: 'usage' })} style={st.button} />
    </View>
    <Part state={state} what="AI usage" guess={800} never="Replies and tokens appear here after a chat’s first reply." nothing="No chat was answered.">
      {(report) => <AiBody report={report} />}
    </Part>
  </>
}

function AiBody({ report }: { report: Report }) {
  const [measure, setMeasure] = useKept<'replies' | 'output'>('ai measure', 'replies')
  const accounts = rowsOf(report, 'accounts')
  const output = new Map(rowsOf(report, 'outputByAccount').map((a) => [a.id, a]))
  const models = rowsOf(report, 'outputByModel')
  const shown = largest(accounts, 6, 'other accounts')
  const hues = useHues('accounts', shown.map((a) => a.id).filter((id) => id !== 'rest'))
  const [input, cached, written, thinking] = ['input', 'cached', 'output', 'reasoning'].map((id) => lineOf(report, id))
  const share = (part: Line, of: Line) => part.total !== null && of.total ? amount((part.total / of.total) * 100, 'percent') : null
  const many = !isOneDay(report)
  return <>
    <Figures items={[
      { label: 'Replies', line: lineOf(report, 'replies') },
      { label: 'Tokens written', line: written },
      { label: 'Tokens read', line: input },
      ...(share(cached, input) ? [{ label: 'Read from cache', line: cached, value: share(cached, input)!, note: 'of tokens read' }] : []),
      ...(share(thinking, written) ? [{ label: 'Spent thinking', line: thinking, value: share(thinking, written)!, note: 'of tokens written' }] : []),
    ]} />
    {many && <DayChart report={report} title={measure === 'replies' ? 'Replies by day' : 'Tokens written by day'} unit={measure === 'replies' ? 'replies' : 'tokens'}
      lines={measure === 'output' ? [written] : shown.length ? shown : [lineOf(report, 'replies')]} hues={measure === 'replies' ? hues : undefined}
      actions={<Choice name="Show" value={measure} onChange={setMeasure} options={[['replies', 'Replies'], ['output', 'Tokens written']]} />} />}
    <Rows title="Accounts" rows={accounts.map((a): RowItem => ({
      id: a.id, label: a.label, color: hues.get(a.id) ?? REST_HUE, value: amount(a.total), says: 'replies', line: a, mini: <Spark report={report} line={a} color={hues.get(a.id) ?? REST_HUE} />,
      details: output.get(a.id) ? `${amount(output.get(a.id)!.total, 'tokens')} tokens written` : undefined,
    }))} />
    <Rows title="Models" empty="No reply reported its tokens." rows={models.map((m): RowItem => ({
      id: m.id, label: m.id === 'unknown' ? 'Model not recorded' : m.label, bar: (m.total ?? 0) / (models[0].total || 1), value: amount(m.total, m.unit), says: 'tokens written', line: m,
    }))} />
  </>
}

// ---- MCP tools -------------------------------------------------------------------------

type Scope = 'interactive' | 'automation' | 'all'
type Sort = 'calls' | 'errors' | 'rate' | 'time'
const SORTS: [Sort, string][] = [['calls', 'Most calls'], ['errors', 'Most failures'], ['rate', 'Highest share failed'], ['time', 'Slowest']]

/** A row as the shared ranking reads it (lib/analytics/insights.ts). */
const stats = (t: Line): Stats & { line: Line } => ({
  name: t.label, calls: t.total ?? 0, errors: t.errors ?? 0, elapsed: t.averageMs ?? 0, timed: t.averageMs == null ? 0 : 1,
  daily: [], failed: [], hours: t.hours ?? [], sources: t.sources ?? {}, line: t,
})
type Tool = ReturnType<typeof stats>

export function Tools() {
  const [scope, setScope] = useKept<Scope>('tools scope', 'interactive')
  const state = useReport('tools', { params: `&scope=${scope}` })
  return <>
    <Choice name="Which calls" value={scope} onChange={setScope} options={[['interactive', 'Asked for'], ['automation', 'Checks'], ['all', 'All calls']]} />
    <Part state={state} what="tool calls" guess={900} lines={(r) => [lineOf(r, 'calls')]} never="They appear here once a chat, a job or a connected app uses one of Totem’s tools."
      nothing={state.report && lineOf(state.report, 'automatic').total ? 'Only background checks ran. Choose All calls to include them.' : undefined}>
      {(report) => <Ranking report={report} />}
    </Part>
  </>
}

function Ranking({ report }: { report: Report }) {
  const [query, setQuery] = useKept('tools query', '')
  const [sort, setSort] = useKept<Sort>('tools sort', 'calls')
  const calls = lineOf(report, 'calls')
  const errors = lineOf(report, 'errors')
  const tools = rowsOf(report, 'tools').map(stats)
  const { filtered, measure, largest: longest } = rankTools(tools, query, sort)
  const ok: Line = { ...calls, id: 'ok', label: 'Worked', values: calls.values?.map((v, i) => v === null ? null : v - (errors.values?.[i] ?? 0)) }
  const hours = tools.reduce((sum, t) => sum.map((n, i) => n + (t.hours[i] ?? 0)), Array(24).fill(0) as number[])
  const from = tools.reduce((all, t) => { for (const [k, n] of Object.entries(t.sources)) all[k] = (all[k] ?? 0) + n; return all }, {} as Record<string, number>)
  const many = !isOneDay(report)
  const value = (t: Tool) => sort === 'rate' ? percent(rate(t)) : sort === 'time' ? duration(t) : sort === 'errors' ? amount(t.errors) : amount(t.calls)
  const says = { calls: 'calls', errors: 'failed', rate: 'failed', time: 'on average' }[sort]
  // The figure it is ranked by leads; the others are under it in words.
  const details = (t: Tool) => [sort !== 'calls' && amountCalls(t.calls), sort !== 'errors' && t.errors > 0 && `${amount(t.errors)} failed`, sort !== 'time' && t.timed > 0 && `${duration(t)} on average`].filter(Boolean).join(', ')
  return <>
    <Figures items={[
      { label: 'Calls', line: calls },
      { label: 'Failed', line: errors, ...(calls.total ? { value: `${amount(errors.total)} (${percent((errors.total ?? 0) / calls.total)})` } : {}) },
      { label: 'Average time', line: lineOf(report, 'averageMs') },
      { label: 'Tools used', line: calls, value: amount(tools.filter((t) => t.calls).length), note: '' },
    ]} />
    {many && <DayChart report={report} title="Calls by day" lines={[ok, { ...errors, label: 'Failed' }]} hues={HOW} unit="calls" />}
    <Rows title="Tools" first={10} empty="No tool has that in its name."
      actions={<>
        <Input accessibilityLabel="Filter tools" icon={MagnifyingGlassIcon} placeholder="Filter tools" autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" value={query} onChangeText={setQuery} />
        <Picker name="Rank tools by" value={sort} onChange={setSort} options={SORTS} />
      </>}
      rows={(filtered as Tool[]).map((t): RowItem => ({
        id: t.name, label: t.name, code: true, value: value(t), says, details: details(t), line: t.line, bar: longest ? measure(t) / longest : 0,
        sheet: () => <ToolDetail tool={t} report={report} total={calls.total ?? 0} />,
      }))} />
    <HourChart title="Time of day" hours={hours} unit="calls" />
    <From counts={from} total={calls.total ?? 0} />
  </>
}

const amountCalls = (n: number) => `${amount(n)} ${n === 1 ? 'call' : 'calls'}`
const HOW = new Map([['ok', colors.accent], ['errors', RED]])

const From = ({ counts, total }: { counts: Record<string, number>; total: number }) =>
  <Rows title="Called from" rows={Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ id, label: sources[id] || id, bar: total ? n / total : 0, value: amount(n), says: 'calls' }))} />

function ToolDetail({ tool, report, total }: { tool: Tool; report: Report; total: number }) {
  return <>
    <Figures items={[
      { label: 'Calls', line: tool.line },
      { label: 'Share of all calls', line: tool.line, value: percent(tool.calls / (total || 1)), note: '' },
      { label: 'Failed', line: tool.line, value: `${amount(tool.errors)} (${percent(rate(tool))})`, note: '' },
      { label: 'Average time', line: tool.line, value: tool.timed ? duration(tool) : '–', note: '' },
    ]} />
    {!isOneDay(report) && <DayChart report={report} title="Calls by day" lines={[tool.line]} unit="calls" />}
    {tool.hours.length > 0 && <HourChart title="Time of day" hours={tool.hours} unit="calls" />}
    <From counts={tool.sources} total={tool.calls} />
  </>
}

// ---- CLIProxy --------------------------------------------------------------------------

export function ProxyHistory() {
  const { onNavigate } = useAnalytics()
  const readings = useReport('proxy')
  // Months of readings take the bridge seconds to go through, and it answers one question at a
  // time: the quick one is asked first, and neither waits on the other's report.
  const limits = useReport('limits', { enabled: useTurn(readings) })
  return <>
    <Btn title="Live and forecast" onPress={() => onNavigate('cliproxy')} style={st.button} />
    <Part title="Readings" state={readings} what="quota readings" guess={600} never="Totem keeps each reading of a login’s limits from the day CLIProxy is connected." compare={false} lines={(r) => r.series.some((l) => l.values?.some((v) => v !== null)) ? [{ ...r.series[0], total: 1 }] : []}>
      {(report) => <Readings report={report} />}
    </Part>
    <Part title="Limits reached" state={limits} what="limits" guess={400} never="A limit counts from the first reading at 99% until it resets." nothing="No login reached a limit." lines={(r) => [...r.series, ...rowsOf(r, 'logins')]}>
      {(report) => <Reached report={report} />}
    </Part>
  </>
}

function Readings({ report }: { report: Report }) {
  const lines = report.series.filter((l) => l.values?.some((v) => v !== null)).sort((a, b) => String(a.providerName).localeCompare(b.providerName) || String(a.name).localeCompare(b.name) || a.windowLabel.localeCompare(b.windowLabel))
  const top = [...lines].sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0]
  const chart = (l: Line, title: string) => <DayChart report={report} title={title} note="The highest reading each day." lines={[l]} unit="percent" most={100} none="No reading" />
  const full = (l: Line) => l.values!.filter((v) => v !== null && v >= 99.5).length
  const many = !isOneDay(report)
  return <>
    {many && chart(top, `${top.providerName} ${top.name}, ${String(top.windowLabel).toLowerCase()}`)}
    {[...new Set(lines.map((l) => l.providerName as string))].map((provider) => <Rows key={provider} title={provider} first={12} rows={lines.filter((l) => l.providerName === provider).map((l): RowItem => ({
      id: l.id, label: l.name, note: l.windowLabel, value: amount(l.total, 'percent'), says: 'at its highest', details: full(l) ? `${full(l)} ${full(l) === 1 ? 'day' : 'days'} at 100%` : undefined,
      mini: <Spark report={report} line={l} most={100} full={99.5} />, ...(many ? { sheet: () => chart(l, l.windowLabel) } : {}),
    }))} />)}
  </>
}

function Reached({ report }: { report: Report }) {
  const hits = new Map(rowsOf(report, 'hits').map((l) => [l.id, l.total]))
  const limits = (n: number | null | undefined) => n == null ? 'Limits not recorded' : `${amount(n)} ${n === 1 ? 'limit' : 'limits'} reached`
  return <>
    <Figures items={[
      { label: 'Limits reached', line: lineOf(report, 'hits') },
      ...report.series.filter((l) => l.provider).map((l) => ({ label: l.logins > 1 ? `Every ${String(l.label).replace(/ fully blocked$/, '')} login blocked` : String(l.label).replace(/ fully/, ''), line: l })),
    ]} />
    <Rows title="By login" first={12} rows={rowsOf(report, 'logins').filter((l) => l.total || hits.get(l.id)).map((l): RowItem => ({
      id: l.id, label: l.label, note: l.providerName, value: amount(l.total, 'hours'), says: 'blocked', line: l, details: limits(hits.get(l.id)), mini: <Spark report={report} line={l} most={24} />,
    }))} />
  </>
}
