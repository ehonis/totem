import React from 'react'
import { Change, changes } from '../parts'
import { addUp, amount, rowsOf, type Report } from '../report'
import { byProject, type Cell } from './grids'

/** Which project's replies came from which model: counts, shaded by their share of the project's. */
export function ModelGrid({ report }: { report: Report }) {
  const { models, projects } = byProject((report.breakdowns.matrix ?? []) as Cell[], 6, 6)
  const lines = rowsOf(report, 'models')
  const totals = models.map((m) => addUp(m.label, m.label, 'replies', lines.filter((l) => m.models.includes(l.label))))
  const compared = changes(report, totals).head.length > 0
  return <div className="an-models"><table aria-label="Replies by project and model">
    <thead><tr><th scope="col"><span className="sr-only">Project</span></th>{models.map((m) => <th scope="col" key={m.label} title={m.models.join(', ')}>{m.label}</th>)}</tr></thead>
    <tbody>{projects.map((p) => <tr key={p.id}>
      <th scope="row" title={p.label}>{p.label}</th>
      {p.replies.map((n, i) => <td key={models[i].label} title={`${amount(n)} of ${amount(p.total)} replies in ${p.label}, ${amount(n / p.total * 100, 'percent')}`}
        style={n ? { background: `color-mix(in srgb, var(--accent) ${Math.round(8 + n / p.total * 52)}%, transparent)` } : undefined}>{n ? amount(n) : <span className="none">0</span>}</td>)}
    </tr>)}</tbody>
    <tfoot><tr><th scope="row">Every project</th>{totals.map((l) => <td key={l.id}>{amount(l.total)}{compared && <Change bare line={l} report={report} />}</td>)}</tr></tfoot>
  </table></div>
}
