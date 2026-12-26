import React from 'react'
import { DayChart, Spark } from '../Charts'
import { Choice, changes, Figures, Panel, Rows } from '../parts'
import { amount, largest, lineOf, rowsOf, type Line, type Report } from '../report'
import { useAnalytics, useHues, useKept, useReport } from '../useReport'

export function AiUsage() {
  const { onNavigate } = useAnalytics()
  const state = useReport('ai-usage')
  return <>
    <p className="an-lead">What Totem’s own chats used. <button className="link-btn inline" onClick={() => onNavigate({ tab: 'settings', sub: 'usage' })}>See what is left of each limit now</button></p>
    <Panel state={state} what="AI usage" never="Replies and tokens appear here after a chat’s first reply." nothing="No chat was answered.">
      {(report) => <Body report={report} />}
    </Panel>
  </>
}

function Body({ report }: { report: Report }) {
  const [measure, setMeasure] = useKept<'replies' | 'output'>('ai measure', 'replies')
  const accounts = rowsOf(report, 'accounts')
  const output = new Map(rowsOf(report, 'outputByAccount').map((a) => [a.id, a]))
  const models = rowsOf(report, 'outputByModel')
  const shown = largest(accounts, 6, 'other accounts')
  const hues = useHues('accounts', shown.map((a) => a.id).filter((id) => id !== 'rest'))
  const input = lineOf(report, 'input')
  const cached = lineOf(report, 'cached')
  const written = lineOf(report, 'output')
  const thinking = lineOf(report, 'reasoning')
  const share = (part: Line, of: Line) => part.total !== null && of.total ? `${amount((part.total / of.total) * 100, 'percent')}` : null
  const accountsMoved = changes(report, accounts)
  const modelsMoved = changes(report, models)
  const cell = (line: Line | undefined) => line ? amount(line.total, line.unit) : '–'
  return <>
    <Figures report={report} items={[
      { label: 'Replies', line: lineOf(report, 'replies') },
      { label: 'Tokens read', line: input },
      { label: 'Tokens written', line: written },
      ...(share(cached, input) ? [{ label: 'Read from cache', line: cached, value: share(cached, input)!, note: 'of tokens read' }] : []),
      ...(share(thinking, written) ? [{ label: 'Spent thinking', line: thinking, value: share(thinking, written)!, note: 'of tokens written' }] : []),
    ]} />
    {report.range.days > 1 && <DayChart report={report} title={measure === 'replies' ? 'Replies' : 'Tokens written'} unit={measure === 'replies' ? 'replies' : 'tokens'}
      lines={measure === 'replies' ? shown : [written]} hues={measure === 'replies' ? hues : undefined}
      actions={<Choice name="Show" value={measure} onChange={setMeasure} options={[['replies', 'Replies'], ['output', 'Tokens written']]} />} />}
    <div className="an-two">
      <Rows title="Accounts" head={['Replies', ...accountsMoved.head, 'Written']} rows={accounts.map((a) => ({
        id: a.id, label: a.label, color: hues.get(a.id), mini: <Spark report={report} line={a} color={hues.get(a.id)} />,
        cells: [amount(a.total), ...accountsMoved.cell(a), cell(output.get(a.id))],
      }))} />
      <Rows title="Models" head={['Written', ...modelsMoved.head]} empty="No reply reported its tokens." rows={models.map((m) => ({
        id: m.id, label: m.id === 'unknown' ? 'Model not recorded' : m.label, bar: (m.total ?? 0) / (models[0].total || 1),
        cells: [cell(m), ...modelsMoved.cell(m)],
      }))} />
    </div>
  </>
}
