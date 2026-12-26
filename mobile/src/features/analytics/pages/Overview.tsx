// What moved, and a line for each section. What is told, and in which order, is the dashboard's
// (lib/analytics/summary.ts).
import React, { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import { amount, changeOf, comparisons, inDays, listed, missing, standing, unanswered } from '../../../lib/analytics/report'
import { MOST, SUMMARIES, whatChanged, type Summary, type SummaryId } from '../../../lib/analytics/summary'
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, Hi, WarnIcon } from '../../../lib/icons'
import { colors, textAlpha } from '../../../theme'
import { Btn, Press, Spinner } from '../../../ui/kit'
import { T } from '../../../ui/Text'
import { Spark } from '../Chart'
import { useBig } from '../controls'
import { GITHUB_DAYS, isIn, useAnalytics, useReport, useTurn, type Loaded } from '../page'
import { Quiet, Room, st, Title, Warning } from '../parts'
import { moveOf, spoken } from '../words'

/** What changed with every place in it taken, and what it is measured against under it. */
const FULL = MOST * 61 + 86

interface Row extends Summary {
  state: Loaded
  /** Not asked for from here. */
  later: boolean
}

export function Overview() {
  const { proxy, view, range, today, kept, open } = useAnalytics()
  const tools = useReport('tools', { params: '&scope=interactive' })
  const activity = useReport('activity')
  const habits = useReport('habits')
  const ai = useReport('ai-usage')
  // GitHub allows few searches a minute and the Dev page needs some of them, so this row asks for
  // no more than a month, never for the days before it, and nothing here waits for it.
  const asks = range.days <= GITHUB_DAYS
  const development = useReport('development', { compare: false, enabled: asks, either: true })
  const quick = [tools, activity, habits, ai]
  const settled = quick.every(isIn)
  const limits = useReport('limits', { enabled: useTurn(...quick) && proxy })
  const states: Record<SummaryId, Loaded> = { tools, activity, habits, ai, cliproxy: limits, dev: development }
  const sections = SUMMARIES.filter((s) => !states[s.id].absent && (proxy || s.id !== 'cliproxy')).map((s): Row => ({
    ...s, state: states[s.id],
    later: s.id === 'dev' && !asks && (!development.report || development.stale) && !development.loading && !development.failed,
  }))
  const own = sections.filter((s) => s.movers)
  const ready = own.filter((s) => s.state.report && !s.state.stale).map((s) => ({ id: s.id, label: s.label, report: s.state.report!, movers: s.movers!(s.state.report!) }))
  const moves = whatChanged(ready)
  const measured = comparisons(ready, today)
  const broken = own.filter((s) => s.state.failed).map((s) => s.label)
  const without = broken.length ? ` Without ${listed(broken)}, which didn’t load.` : ''
  // The list gives up its room once every answer is in and none could be compared, and stays as it
  // was until the next dates are answered: the rows under it don't move.
  const bare = settled && measured ? false : settled && ready.length && own.every((s) => isIn(s.state)) ? true : kept.get('overview bare') === true
  useEffect(() => { if (view.compare) kept.set('overview bare', bare) })
  return <>
    {view.compare && own.length > 0 && <View style={{ gap: 6 }}>
      <Title size={18}>What changed</Title>
      <Room name={bare ? 'nothing changed' : 'changes'} guess={bare ? 0 : FULL} day={bare ? undefined : FULL} drawn={settled && moves.length > 0}>
        {!settled ? <Spinner label="Loading what changed…" /> : <>
          {moves.map((m, i) => {
            const change = changeOf(m.line)!
            const was = `${amount(change.now, m.line.unit)}, from ${amount(change.before, m.line.unit)}`
            return <Press key={`${m.id} ${m.of ?? ''} ${m.line.id}`} haptic accessibilityRole="button" accessibilityLabel={spoken(m.label, change.text, was)} accessibilityHint={`Opens ${m.section}`} onPress={() => open(m.id)}
              style={[look.move, i < moves.length - 1 && st.rule]}>
              <View style={{ paddingTop: 3 }}><Hi icon={change.by > 0 ? ArrowUpIcon : ArrowDownIcon} size={15} color={textAlpha(72)} /></View>
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12 }}>
                  <T weight={500} style={{ flexShrink: 1 }}>{m.label}</T><T weight={600} style={st.number}>{change.text}</T>
                </View>
                <T size={13} color={textAlpha(72)} style={st.number}>{was}</T>
              </View>
            </Press>
          })}
          <View style={{ gap: 6, paddingTop: 8 }}>
            {!moves.length && <T>{measured ? 'Nothing moved much.' : ready.length ? `There are not enough recorded days before these to compare with yet.${without}` : 'None of the figures loaded.'}</T>}
            {!!measured && <Quiet>{measured}{without}</Quiet>}
          </View>
        </>}
      </Room>
    </View>}
    <View>{sections.map((s, i) => <SummaryRow key={s.id} section={s} last={i === sections.length - 1} />)}</View>
  </>
}

function SummaryRow({ section: { id, label, state, figures, later }, last }: { section: Row; last: boolean }) {
  const { today, open, view } = useAnalytics()
  const big = useBig()
  const { report, failed, stale, retry, loading } = state
  const kind = report && standing(report)
  const shown = report && kind !== 'never' && kind !== 'outside' ? figures(report) : null
  const gaps = report && shown ? missing(report, today) : []
  const no = report ? unanswered(report) : ''
  return <View style={[look.section, !last && st.rule, stale && { opacity: .5 }]} accessibilityState={{ busy: loading }}>
    <Press haptic accessibilityRole="button" accessibilityLabel={label} accessibilityHint={`Opens ${label}`} onPress={() => open(id)} style={look.head}>
      <Title>{label}</Title><Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
    </Press>
    {failed ? <View style={{ gap: 8 }} accessibilityRole="alert"><View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}><WarnIcon /><T size={13}>{label} didn’t load.</T></View><Btn compact title="Try again" label={`Try ${label} again`} onPress={retry} style={st.button} /></View>
      : later ? <Quiet>More than {GITHUB_DAYS} days take GitHub a while, so they are read when you open this.</Quiet>
      : !report ? <View style={{ minHeight: 64, justifyContent: 'center' }} accessible accessibilityLabel={`Loading ${label}`}><T size={13} muted>Loading…</T></View>
      : !shown ? no ? <Warning retry={retry} loading={loading}>{no}</Warning> : <Quiet>{kind === 'never' ? 'Nothing recorded yet.' : `Not recorded ${inDays(report.range, today)}.`}</Quiet>
      : <>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 8 }}>
          {shown.map((f) => <View key={f.label} accessible accessibilityLabel={spoken(`${f.label}: ${f.line.total === null ? 'not recorded' : amount(f.line.total, f.line.unit)}`, moveOf(f.line))} style={big ? { width: '100%' } : { flex: 1 }}>
            <T size={13} color={textAlpha(72)}>{f.label}</T>
            <T size={17} weight={600} style={st.number}>{amount(f.line.total, f.line.unit)}</T>
            {(!!moveOf(f.line) || view.compare) && <T size={13} color={textAlpha(72)} style={st.number}>{moveOf(f.line) || ' '}</T>}
          </View>)}
        </View>
        {report.range.days > 1 && shown[0].line.values && <Spark report={report} line={shown[0].line} />}
        {gaps.length > 0 && <Quiet>{gaps[0]}</Quiet>}
        {!!no && <Warning retry={retry} loading={loading}>{no}</Warning>}
      </>}
  </View>
}

const look = StyleSheet.create({
  move: { flexDirection: 'row', gap: 10, paddingVertical: 10, minHeight: 44 },
  section: { paddingBottom: 16, paddingTop: 4, gap: 8 },
  head: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 },
})
