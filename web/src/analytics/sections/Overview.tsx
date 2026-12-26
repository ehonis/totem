import React, { useEffect } from 'react'
import { Spark } from '../Charts'
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, Hi, WarnIcon } from '../../icons'
import { Change, Refused, Waiting } from '../parts'
import { amount, changeOf, comparisons, inDays, listed, missing, standing, unanswered } from '../report'
import { SUMMARIES, whatChanged, type Summary, type SummaryId } from '../summary'
import { GITHUB_DAYS, isIn, useAnalytics, useReport, useTurn, type Loaded } from '../useReport'
import type { SectionId } from './index'

interface Row extends Summary {
  state: Loaded
  /** Not asked for from here. */
  later?: boolean
}

export function Overview() {
  const page = useAnalytics()
  const { proxy, view, range, today, kept, onNavigate } = page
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
  // The bridge works out one answer at a time, and this is the one that can be slow.
  const limits = useReport('limits', { enabled: useTurn(...quick) && proxy })
  const states: Record<SummaryId, Loaded> = { tools, activity, habits, ai, cliproxy: limits, dev: development }
  const sections = SUMMARIES.filter((s) => proxy || s.id !== 'cliproxy').map((s): Row => ({
    ...s, state: states[s.id],
    later: s.id === 'dev' && !asks && (!development.report || development.stale) && !development.loading && !development.failed,
  }))
  const own = sections.filter((s) => s.movers)
  const ready = own.filter((s) => s.state.report && !s.state.stale).map((s) => ({ id: s.id, label: s.label, report: s.state.report!, movers: s.movers!(s.state.report!) }))
  const moves = whatChanged(ready)
  const measured = comparisons(ready, today)
  const broken = own.filter((s) => s.state.failed).map((s) => s.label)
  const without = broken.length ? ` Without ${listed(broken)}, which didn’t load.` : ''
  // The list gives up its room once every answer is in and none could be compared. Until the next
  // dates are answered, and when nothing loads at all, it stays as it was: the rows under it don't move.
  const bare = settled && measured ? false : settled && ready.length && own.every((s) => isIn(s.state)) ? true : kept.get('overview bare') === true
  useEffect(() => { if (view.compare) kept.set('overview bare', bare) })
  const open = (id: SectionId) => onNavigate({ tab: 'analytics', sub: id })
  return <>
    {view.compare && <section className="an-moves" aria-label="What changed" aria-busy={!settled}>
      <div className="an-title"><h2>What changed</h2></div>
      <div className={`an-moves-room${bare ? ' bare' : ''}`}>{!settled ? <Waiting small what="what changed" /> : <>
        {moves.length ? <ul>{moves.map((m) => {
          const change = changeOf(m.line)!
          return <li key={`${m.id} ${m.of ?? ''} ${m.line.id}`}><button onClick={() => open(m.id)}>
            <Hi icon={change.by > 0 ? ArrowUpIcon : ArrowDownIcon} size={15} />
            <b title={m.label}>{m.label}</b><span className="an-by">{change.text}</span>
            <span className="an-was">{amount(change.now, m.line.unit)}, from {amount(change.before, m.line.unit)}</span>
            <span className="an-to">{m.section}<Hi icon={ChevronRightIcon} size={14} /></span>
          </button></li>
        })}</ul> : <p className="an-quiet">{measured ? 'Nothing moved much.' : ready.length ? `There are not enough recorded days before these to compare with yet.${without}` : 'None of the figures loaded.'}</p>}
        {measured && <p className="an-quiet">{measured}{without}</p>}
      </>}</div>
    </section>}
    <section className="an-summaries" aria-label="Sections">
      {sections.map((s) => <SummaryRow key={s.id} section={s} open={() => open(s.id)} />)}
    </section>
  </>
}

function SummaryRow({ section: { label, state, figures, later }, open }: { section: Row; open: () => void }) {
  const { today } = useAnalytics()
  const { report, failed, stale, retry } = state
  const kind = report && standing(report)
  const shown = report && kind !== 'never' && kind !== 'outside' ? figures(report) : null
  const gaps = report && shown ? missing(report, today) : []
  const no = report ? unanswered(report) : ''
  return <div className={`an-summary${stale ? ' stale' : ''}`} aria-busy={state.loading}>
    <h2><button onClick={open}>{label}<Hi icon={ChevronRightIcon} size={15} /></button></h2>
    {failed ? <p className="an-quiet" role="alert"><WarnIcon size={14} />Didn’t load. <button className="link-btn inline" onClick={retry}>Try again</button></p>
      : later ? <p className="an-quiet"><span>More than {GITHUB_DAYS} days take GitHub a while, so they are read when you open this. <button className="link-btn inline" onClick={open}>Open {label}</button></span></p>
      : !report ? <Waiting small what={label} />
        : !shown ? no ? <Refused report={report} state={state} /> : <p className="an-quiet">{kind === 'never' ? 'Nothing recorded yet.' : `Not recorded ${inDays(report.range, today)}.`}</p>
          : <>
            <dl>{shown.map((f) => <div key={f.label}><dt>{f.label}</dt><dd><strong>{amount(f.line.total, f.line.unit)}</strong><Change bare line={f.line} report={report} /></dd></div>)}</dl>
            {report.range.days > 1 && shown[0].line.values && <Spark report={report} line={shown[0].line} />}
            {gaps.length > 0 && <p className="an-partly">{gaps[0]}</p>}
            {no && <Refused report={report} state={state} />}
          </>}
  </div>
}
