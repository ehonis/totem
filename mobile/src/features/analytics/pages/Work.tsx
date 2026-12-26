import React, { useState } from 'react'
import { View } from 'react-native'
import { HOURS } from '../../../lib/analytics/plot'
import { dayLabel, longDayLabel, WEEKDAYS } from '../../../lib/analytics/range'
import { addUp, amount, amountOf, inDays, largest, lineOf, refusal, REST_HUE, rowsOf, unanswered, type Line, type Report } from '../../../lib/analytics/report'
import { busiest, type Weekday } from '../../../lib/analytics/reports/grids'
import { ArrowTopRightOnSquareIcon, Hi } from '../../../lib/icons'
import { colors, textAlpha } from '../../../theme'
import { Btn, Press, Spinner } from '../../../ui/kit'
import { T } from '../../../ui/Text'
import { followLink } from '../../chat/openLink'
import { DayChart, HourChart, Spark } from '../Chart'
import { Choice } from '../controls'
import { HourGrid } from '../HourGrid'
import { GITHUB_DAYS, useAnalytics, useHues, useKept, useReport } from '../page'
import { Failed, Figures, Loosen, Note, Part, Quiet, Rows, st, Title, Warning, type RowItem } from '../parts'
import { Sheet } from '../Sheet'
import { isOneDay, spoken } from '../words'

const GITHUB_LATER = `More than ${GITHUB_DAYS} days take GitHub a while, so they are read only when you ask.`

export function Work() {
  const { range, view } = useAnalytics()
  const pattern = useReport('work-pattern')
  // GitHub allows few searches a minute, shared with the Dev page, so more than a month is only
  // read when asked. With Compare off an answer that was compared does as well.
  const asks = range.days <= GITHUB_DAYS
  const shipped = useReport('shipped', { enabled: asks, either: !view.compare })
  const later = !asks && (!shipped.report || shipped.stale) && !shipped.loading && !shipped.failed
  const tasks = useReport('tasks')
  return <>
    <Part title="When you work with agents" guess={430} day={442} state={pattern} what="messages to agents" never="The messages you write in chats are counted here, by the hour.">
      {(report) => <Pattern report={report} />}
    </Part>
    <Part title="What shipped" guess={480} day={658} state={shipped} what="finished work" never="Merged pull requests come from GitHub, through the login the dashboard’s Dev page uses, and finished tasks from Tasks."
      lines={(r) => unanswered(r) ? [{ ...r.series[0], total: 1 }] : [lineOf(r, 'merged'), lineOf(r, 'tasks')]}
      instead={later && <Note text={GITHUB_LATER}><Btn title="Read them" onPress={shipped.retry} style={st.button} /></Note>}>
      {(report) => <Shipped report={report} />}
    </Part>
    <Part title="Task pace" guess={430} state={tasks} what="tasks added or finished" never="Tasks are counted from the first one you add." lines={(r) => [lineOf(r, 'added'), lineOf(r, 'finished')]}>
      {(report) => <Pace report={report} />}
    </Part>
  </>
}

function Pattern({ report }: { report: Report }) {
  const { today } = useAnalytics()
  const rows = (report.breakdowns.heatmap ?? []) as Weekday[]
  const top = busiest(rows)
  const one = isOneDay(report)
  return <>
    <Figures items={[
      { label: 'Your messages', line: lineOf(report, 'messages') },
      { label: 'Chats you wrote in', line: lineOf(report, 'chats') },
      { label: 'Busiest hour', line: lineOf(report, 'messages'), value: top ? `${one ? '' : `${WEEKDAYS[top.weekday].slice(0, 3)} `}${HOURS[top.hour]}` : '–', note: !top ? '' : one ? amountOf(top.average, 'messages') : `${amount(Number(top.average.toFixed(1)))} on average over ${top.days} ${WEEKDAYS[top.weekday]}${top.days === 1 ? '' : 's'}` },
    ]} />
    <HourGrid title={one ? 'Messages by hour' : 'Messages by weekday and hour'} rows={one ? rows.filter((r) => r.days) : rows} one={one}
      waiting={report.range.to === today ? 'Its hours are added once today is over.' : 'Its hours were not recorded.'} />
  </>
}

interface Item { kind: 'pull' | 'task'; day: string; title: string; repo?: string; number?: number; url?: string; id?: string }
const FIRST = 5

/** Merged in these days or the ones before: the rest have nothing to say. */
const there = (l: Line) => !!l.total || !!l.previousTotal
/** Two repositories can share a name; the owner is worth its room only then. */
const caller = (repos: string[]) => (repo: string) => { const name = repo.split('/').pop()!; return repos.some((o) => o !== repo && o.split('/').pop() === name) ? repo : name }

/** Finished things, each on its own line; a pull request opens on GitHub. */
function Items({ items, called, today }: { items: Item[]; called: (repo: string) => string; /** Set to say which day each is from. */ today?: string }) {
  return <View>{items.map((item, i) => {
    const from = `${item.kind === 'pull' ? `${called(item.repo!)} #${item.number}` : 'Task'}${today ? `, ${dayLabel(item.day, today)}` : ''}`
    const body = <><View style={{ flexDirection: 'row', gap: 10 }}>
      <T weight={500} style={{ flex: 1 }}>{item.title}</T>{item.url && <View style={{ paddingTop: 2 }}><Hi icon={ArrowTopRightOnSquareIcon} size={15} color={colors.muted} /></View>}
    </View><T size={13} color={textAlpha(72)}>{from}</T></>
    const style = [st.row, { gap: 2 }, i < items.length - 1 && st.rule]
    return item.url ? <Press key={item.url} haptic accessibilityRole="link" accessibilityLabel={spoken(item.title, from)} onPress={() => followLink(item.url!)} style={style}>{body}</Press>
      : <View key={item.id ?? i} accessible accessibilityLabel={spoken(item.title, from)} style={style}>{body}</View>
  })}</View>
}

function Shipped({ report }: { report: Report }) {
  const { today, open, has } = useAnalytics()
  const [all, showAll] = useState(false)
  const loosen = React.useContext(Loosen)
  const items = (report.breakdowns.items ?? []) as Item[]
  const left = (report.breakdowns.itemsLeftOut ?? 0) as number
  return <>
    <Figures items={[
      { label: 'Pull requests merged', line: lineOf(report, 'merged') },
      { label: 'Tasks finished', line: lineOf(report, 'tasks') },
      { label: 'Opened to merged, typical', line: lineOf(report, 'hoursOpen') },
    ]} />
    <View style={{ gap: 4 }}>
      <Title>Latest</Title>
      {items.length ? <Items items={all ? items : items.slice(0, FIRST)} called={caller([...new Set(items.flatMap((i) => i.repo ?? []))])} today={isOneDay(report) ? undefined : today} />
        : <Quiet>{unanswered(report) ? `No tasks were finished ${inDays(report.range, today)}.` : 'Nothing was finished.'}</Quiet>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 6 }}>
        {items.length > FIRST && <Btn compact title={all ? 'Show fewer' : left ? `Show the latest ${items.length}` : `Show all ${items.length}`} onPress={() => { loosen(); showAll(!all) }} />}
        {has('development') && <Btn compact title="By repository" onPress={() => open('dev')} />}
      </View>
    </View>
  </>
}

const PACE = ['finished', 'added']

function Pace({ report }: { report: Report }) {
  const hues = useHues('tasks', PACE)
  const now = report.breakdowns.now as { open: number; overdue: number } | undefined
  return <>
    <Figures items={[
      { label: 'Finished', line: lineOf(report, 'finished') },
      { label: 'Added', line: lineOf(report, 'added') },
      { label: 'Time to finish, typical', line: lineOf(report, 'daysToFinish') },
      { label: 'Open now', line: lineOf(report, 'added'), value: amount(now?.open), note: now?.overdue ? `${amount(now.overdue)} past due` : '' },
    ]} />
    {!isOneDay(report) && <DayChart report={report} title="Finished and added by day" kind="lines" unit="tasks" hues={hues} lines={PACE.map((id) => lineOf(report, id))} />}
  </>
}

// ---- Activity --------------------------------------------------------------------------

const ASKED = ['chats', 'phone', 'speaker', 'apps', 'drafts']
const DONE = ['tasksDone', 'tasksAdded', 'habits', 'events', 'terminal']

export function Activity() {
  const state = useReport('activity')
  return <Part state={state} what="activity" guess={900} never="Requests, background jobs, finished tasks and habits appear here as they happen.">
    {(report) => <ActivityBody report={report} />}
  </Part>
}

function ActivityBody({ report }: { report: Report }) {
  const many = !isOneDay(report)
  const asked = ASKED.map((id) => lineOf(report, id))
  const hues = useHues('activity', ASKED)
  const shown = asked.filter((l) => l.total)
  const row = (line: Line, color?: string): RowItem => ({
    id: line.id, label: line.label, color, value: amount(line.total, line.unit), says: line.unit, line,
    mini: <Spark report={report} line={line} color={color} />,
    ...(many && line.values ? { sheet: () => <DayChart report={report} title="By day" lines={[line]} hues={color ? new Map([[line.id, color]]) : undefined} /> } : {}),
  })
  const clients = rowsOf(report, 'clients')
  const hours: number[] = report.breakdowns.hours ?? []
  return <>
    <Figures items={[
      { label: 'Requests', line: addUp('asked', 'Requests', 'requests', asked) },
      { label: 'Tasks finished', line: lineOf(report, 'tasksDone') },
      { label: 'Habits done', line: lineOf(report, 'habits') },
      { label: 'Background jobs', line: lineOf(report, 'jobs') },
    ]} />
    {many && <DayChart report={report} title="Requests" lines={shown.length ? shown : [asked[0]]} hues={hues} unit="requests" />}
    <Rows title="Asked of Totem" rows={asked.map((l) => row(l, hues.get(l.id)))} />
    {hours.some(Boolean) && <HourChart title="Time of day" note="Chats, phone and speaker requests." hours={hours} unit="requests" />}
    <Rows title="Done" rows={DONE.map((id) => row(lineOf(report, id)))} />
    <Rows title="In the background" first={7} rows={[...['agents', 'jobs'].map((id) => row(lineOf(report, id))), ...rowsOf(report, 'jobs').map((j) => row({ ...j, id: `job ${j.id}` }))]} />
    {clients.length > 0 && <Rows title="Connected apps" first={5} rows={clients.map((c) => ({ ...row(c), mini: undefined, bar: (c.total ?? 0) / (clients[0].total || 1) }))} />}
  </>
}

// ---- Development -----------------------------------------------------------------------

const ONLY_HIDDEN = 'Only repositories hidden on the Dev page had one.'

export function Development() {
  const state = useReport('development')
  // Hidden repositories are left out of the total, so a total of 0 is not always a quiet day.
  const hidden = !!state.report && rowsOf(state.report, 'repos').some((r) => r.hidden && r.total)
  return <Part state={state} what="merged pull requests" guess={700} nothing={hidden ? ONLY_HIDDEN : undefined} never="They come from GitHub, through the login the dashboard’s Dev page uses." lines={(r) => [lineOf(r, 'merged')]}>
    {(report) => <DevelopmentBody report={report} stale={state.stale} />}
  </Part>
}

function DevelopmentBody({ report, stale }: { report: Report; stale: boolean }) {
  const { today, has } = useAnalytics()
  const [by, setBy] = useKept<'repos' | 'groups'>('dev by', 'repos')
  const [day, pick] = useState<string | null>(null)
  const repos = rowsOf(report, 'repos')
  const counted = repos.filter((r) => !r.hidden)
  const named = (report.breakdowns.groups ?? []) as { name: string; repos: string[] }[]
  const groups: Line[] = named.map((g) => addUp(g.name, g.name, 'pull requests', counted.filter((r) => g.repos.includes(r.id)))).filter((g) => g.total)
  const loose = counted.filter((r) => !named.some((g) => g.repos.includes(r.id)))
  if (loose.length) groups.push(addUp('ungrouped', 'In no group', 'pull requests', loose))
  const grouped = by === 'groups' && named.length > 0
  const called = caller(repos.map((r) => r.id))
  const lines: Line[] = (grouped ? groups : counted.map((r): Line => ({ ...r, label: called(r.id) }))).slice().sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
  const shown = largest(lines, 6, grouped ? 'other groups' : 'other repositories')
  const hues = useHues(grouped ? 'groups' : 'repos', shown.map((l) => l.id).filter((id) => id !== 'rest'))
  const merged = lineOf(report, 'merged')
  const values = merged.values ?? []
  const most = values.reduce<number>((at, v, i) => (v ?? 0) > (values[at] ?? 0) ? i : at, 0)
  const one = isOneDay(report)
  const list = has('shipped') && !stale
  const hiddenOn = (d: string) => repos.some((r) => r.hidden && r.values?.[report.dates.indexOf(d)])
  return <>
    <Figures items={[
      { label: 'Merged', line: merged },
      { label: 'Repositories', line: merged, value: amount(counted.filter((r) => r.total).length), note: '' },
      ...(one ? [] : [{ label: 'Busiest day', line: merged, value: amount(values[most]), note: longDayLabel(report.dates[most], today) }]),
    ]} />
    {named.length > 0 && <Choice name="Split by" value={by} onChange={setBy} options={[['repos', 'Repositories'], ['groups', 'Groups']]} />}
    {!one && <DayChart report={report} title="Merged by day" unit="pull requests" lines={shown} hues={hues}
      footer={list ? (d) => { const n = values[report.dates.indexOf(d)]; return <Btn compact title={n ? `List ${longDayLabel(d, today)}` : 'None to list'} disabled={!n} onPress={() => pick(d)} style={st.button} /> } : undefined} />}
    {one && list && <View style={{ gap: 4 }}><Title>Merged on {longDayLabel(report.range.to, today)}</Title><Merged day={report.range.to} called={called} hidden={hiddenOn(report.range.to)} /></View>}
    <Rows title={grouped ? 'Groups' : 'Repositories'} first={10} rows={[...lines.filter(there), ...(grouped ? [] : repos.filter((r) => r.hidden && there(r)).map((r): Line => ({ ...r, label: called(r.id) })))].map((l): RowItem => ({
      id: l.id, label: l.label, color: l.hidden ? undefined : hues.get(l.id) ?? REST_HUE, note: l.hidden ? 'Hidden on the Dev page' : undefined, value: amount(l.total), says: 'merged', line: l,
      mini: <Spark report={report} line={l} color={hues.get(l.id) ?? REST_HUE} />,
      ...(one || !l.values ? {} : { sheet: () => <DayChart report={report} title="Merged by day" lines={[l]} hues={hues} unit="pull requests" /> }),
    }))} />
    {day && <Sheet title={`Merged on ${longDayLabel(day, today)}`} close={() => pick(null)}><Merged day={day} called={called} hidden={hiddenOn(day)} /></Sheet>}
  </>
}

/** What was merged on one day. */
function Merged({ day, called, hidden }: { day: string; called: (repo: string) => string; hidden: boolean }) {
  const { report, loading, failed, retry } = useReport('shipped', { range: { from: day, to: day }, compare: false })
  const items = report && report.range.to === day ? (report.breakdowns.items as Item[] ?? []).filter((i) => i.kind === 'pull') : null
  if (failed) return <Failed what="The list" retry={retry} />
  if (!items) return <Spinner label="Loading the list…" />
  if (lineOf(report!, 'merged').total === null) return refusal(report!) ? <Warning retry={retry} loading={loading}>{refusal(report!)}</Warning> : <Quiet>This day was not recorded.</Quiet>
  return items.length ? <Items items={items} called={called} /> : <Quiet>{hidden ? ONLY_HIDDEN : 'Nothing was merged.'}</Quiet>
}
