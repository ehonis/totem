import React, { useState } from 'react'
import { Framed } from '../Charts'
import { HOURS, hourSpan } from '../plot'
import { WEEKDAYS } from '../range'
import { amount, amountOf } from '../report'
import type { Weekday } from './grids'

const average = ({ days, hours }: Weekday, hour: number) => Number((hours[hour] / days).toFixed(1))
/** One hue, from the page to the accent; nothing is the page's own grey. */
const shade = (share: number) => share ? `color-mix(in srgb, var(--accent) ${Math.round(18 + share * 82)}%, var(--bg))` : 'var(--bg-3)'

/** A weekday by hour grid; of `one` day, its own hours and no average. A weekday with no finished day recorded is hatched, and says so. */
export function HourGrid({ title, rows, one }: { title: string; rows: Weekday[]; one: boolean }) {
  const [at, setAt] = useState<number | null>(null)
  const most = Math.max(0, ...rows.flatMap((r) => r.days ? r.hours.map((_, h) => average(r, h)) : []))
  const last = rows.length * 24 - 1
  const read = (i: number): [string, string] => {
    const row = rows[Math.floor(i / 24)]
    const day = WEEKDAYS[row.weekday]
    if (!row.days) return [day, `No finished ${day} recorded`]
    return [`${day}, ${hourSpan(i % 24)}`, amountOf(average(row, i % 24), 'messages') + (one ? '' : ` on average over ${row.days} ${row.days === 1 ? day : `${day}s`}`)]
  }
  const from = (e: React.PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect()
    const cell = (value: number, size: number, count: number) => Math.min(count - 1, Math.max(0, Math.floor(value / size * count)))
    return cell(e.clientY - box.top, box.height, rows.length) * 24 + cell(e.clientX - box.left, box.width, 24)
  }
  return <Framed title={title} table={<Table rows={rows} />}>
    <div className="an-week">
      <div className="an-week-days" aria-hidden="true">{rows.map((r) => <span key={r.weekday}>{WEEKDAYS[r.weekday].slice(0, 3)}</span>)}</div>
      <div className="an-plot an-cells" onPointerMove={(e) => setAt(from(e))} onPointerDown={(e) => setAt(from(e))} onPointerLeave={() => setAt(null)}>
        {rows.map((r, n) => r.days
          ? r.hours.map((_, h) => <i key={`${n} ${h}`} className={at === n * 24 + h ? 'on' : undefined} style={{ background: shade(most && average(r, h) / most) }} />)
          : <i key={n} className="an-cells-none" />)}
        <input type="range" min={0} max={last} value={at ?? 0} aria-label={title} aria-valuetext={read(at ?? 0).join(': ')}
          onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setAt(at ?? 0) }} onBlur={() => setAt(null)}
          onChange={(e) => setAt(Number(e.target.value))}
          onKeyDown={(e) => {
            const by = e.key === 'ArrowUp' ? -24 : e.key === 'ArrowDown' ? 24 : 0
            if (by) { e.preventDefault(); const next = (at ?? 0) + by; if (next >= 0 && next <= last) setAt(next) }
            if (e.key === 'Escape' && at !== null) { e.stopPropagation(); setAt(null) }
          }} />
        {at !== null && <div className="an-tip" style={{ ...(at % 24 > 11 ? { right: `calc(${(24 - at % 24) / 24 * 100}% + 8px)` } : { left: `calc(${(at % 24 + 1) / 24 * 100}% + 8px)` }) }}>
          <b>{read(at)[0]}</b><p>{read(at)[1]}</p>
        </div>}
      </div>
      <div className="an-week-hours" aria-hidden="true">{HOURS.filter((_, h) => h % 3 === 0).map((h) => <span key={h}>{h}</span>)}</div>
      <p className="an-scale"><span>0</span>{[0, .25, .5, .75, 1].map((s) => <i key={s} style={{ background: shade(s) }} />)}<span>{amountOf(most, 'messages')} in an hour{!one && ', on average'}</span></p>
    </div>
  </Framed>
}

const Table = ({ rows }: { rows: Weekday[] }) => <div className="an-table-scroll" tabIndex={0} role="group" aria-label="Figures">
  <table className="an-table">
    <thead><tr><th scope="col">Hour</th>{rows.map((r) => <th scope="col" key={r.weekday}>{WEEKDAYS[r.weekday].slice(0, 3)}</th>)}</tr></thead>
    <tbody>{HOURS.map((_, h) => <tr key={h}><th scope="row">{hourSpan(h)}</th>{rows.map((r) => <td key={r.weekday} className={r.days ? undefined : 'none'}>{r.days ? amount(average(r, h)) : '–'}</td>)}</tr>)}</tbody>
  </table>
</div>
