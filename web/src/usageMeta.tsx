// Shared usage vocabulary + tiny presentational pieces used by both the Usage
// view and the Overview tab. Kept in one place so the channel/provider colors,
// number formatting, and quota-bar rendering stay identical across the app.
import React, { useLayoutEffect, useRef, useState } from 'react'
import {
  Hi,
  ChatBubbleLeftRightIcon,
  DevicePhoneMobileIcon,
  SunIcon,
  BellAlertIcon,
  MicrophoneIcon,
  DocumentTextIcon,
  ServerStackIcon,
  FireIcon,
  CheckCircleIcon,
  PlusIcon,
  CalendarDaysIcon,
  SparklesIcon,
  CommandLineIcon,
} from './icons'

// ---- Number / time formatting ----
export const fmtInt = (n: number | null | undefined) => (n == null ? '-' : n.toLocaleString())
export const fmtUsd = (n: number | null | undefined) => (n == null ? '-' : `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`)
export const fmtTok = (n: number | null | undefined) => {
  if (n == null) return '-'
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(n)
}

export function relTime(ms: number | null | undefined): string | null {
  if (!ms) return null
  const diff = Date.now() - ms
  const s = Math.round(diff / 1000)
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

export function untilTime(ms: number | null | undefined): string | null {
  if (!ms) return null
  const diff = ms - Date.now()
  if (diff <= 0) return 'now'
  const m = Math.round(diff / 60000)
  if (m < 60) return `in ${m}m`
  const h = Math.round(m / 60)
  if (h < 48) return `in ${h}h`
  return `in ${Math.round(h / 24)}d`
}

// Where Totem actually got used - the real surface behind each channel id.
export const CHANNEL_ORDER = ['web', 'http', 'mcp', 'morning', 'digest', 'plaud-meetings', 'journal']
export const CHANNEL_META: Record<string, any> = {
  web: { label: 'Web app', icon: ChatBubbleLeftRightIcon, color: '#2563eb' },
  http: { label: 'iOS Shortcut', icon: DevicePhoneMobileIcon, color: '#16a34a' },
  mcp: { label: 'External client (MCP)', icon: ServerStackIcon, color: '#14b8a6' },
  morning: { label: 'Morning briefing', icon: SunIcon, color: '#f59e0b' },
  digest: { label: 'Scheduled digest', icon: BellAlertIcon, color: '#38bdf8' },
  'plaud-meetings': { label: 'Meeting ingest', icon: MicrophoneIcon, color: '#f43f5e' },
  journal: { label: 'Journal ingest', icon: DocumentTextIcon, color: '#a855f7' },
}

// Productivity activity kinds — every object created or completed through Totem.
// Order is the chart's stacking order (completions at the base). Shares the exact
// same shape as CHANNEL_META so the stacked ActivityChart renders it unchanged.
export const ACTIVITY_ORDER = ['habit.log', 'todo.complete', 'todo.create', 'event.create', 'habit.create', 'terminal.command']
export const ACTIVITY_META: Record<string, any> = {
  'habit.log': { label: 'Habit logged', icon: FireIcon, color: '#22c55e' },
  'todo.complete': { label: 'Todo completed', icon: CheckCircleIcon, color: '#2563eb' },
  'todo.create': { label: 'Todo added', icon: PlusIcon, color: '#38bdf8' },
  'event.create': { label: 'Event added', icon: CalendarDaysIcon, color: '#f59e0b' },
  'habit.create': { label: 'Habit added', icon: SparklesIcon, color: '#a855f7' },
  'terminal.command': { label: 'Terminal command', icon: CommandLineIcon, color: '#94a3b8' },
}

// Which agent backend served each request. Order pins the four known providers
// first; any other id falls through with a generic label/color.
export const PROVIDER_ORDER = ['cursor', 'codex', 'claude', 'antigravity', 'opencode']
export const PROVIDER_META: Record<string, any> = {
  cursor: { label: 'Grok Build', color: '#5b8cff' },
  codex: { label: 'Codex', color: '#f3f4f6' },
  claude: { label: 'Claude', color: '#d97757' },
  antigravity: { label: 'Antigravity', color: '#22d3ee' },
  opencode: { label: 'OpenCode', color: '#f0506e' },
}

// A "YYYY-MM-DD" day key -> a local Date (avoids the UTC-midnight off-by-one).
function dayKeyToDate(key: string): Date {
  if (typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key)) {
    const [y, m, d] = key.split('-').map(Number)
    return new Date(y, m - 1, d)
  }
  return new Date(key)
}

// Where a chart's hover tooltip sits: level with the top of the bars, beside the
// hovered column (on whichever side has more room), and kept inside the chart, so
// it neither covers that column nor leaves the screen. It is measured before
// paint, so it never shows in the wrong place first.
function useTipPosition(hover: number | null, count: number) {
  const chartRef = useRef<HTMLDivElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (hover == null || !chartRef.current || !tipRef.current) return
    const width = chartRef.current.clientWidth
    const tip = tipRef.current.offsetWidth
    const column = width / count
    const center = (hover + 0.5) * column
    const beside = center > width / 2 ? center - column / 2 - 8 - tip : center + column / 2 + 8
    setLeft(Math.min(Math.max(0, beside), Math.max(0, width - tip)))
  }, [hover, count])
  const style: React.CSSProperties = left == null ? { visibility: 'hidden' } : { left, transform: 'none' }
  return { chartRef, tipRef, style }
}

// Shared 30-day stacked activity graph. One column per day, each split into the
// segments that made up that day. Hovering a column reveals a floating tooltip
// with the day's total and per-segment breakdown. Defaults to the AI-request
// channel palette (Settings › Usage), but `order`/`meta`/`unit` let the Overview
// reuse the identical chart for productivity activity (todos/habits/events).
interface ActivityChartProps {
  daily?: any[]
  height?: number
  order?: string[]
  meta?: Record<string, any>
  unit?: string
  // A click on a column; `picked` keeps that column lit after the pointer leaves.
  onPick?: (index: number) => void
  picked?: number | null
}

export function ActivityChart({
  daily,
  height = 104,
  order = CHANNEL_ORDER,
  meta = CHANNEL_META,
  unit = 'request',
  onPick,
  picked = null,
}: ActivityChartProps) {
  const [hover, setHover] = useState<number | null>(null) // hovered column index, or null
  const tip = useTipPosition(hover, daily?.length || 0)
  if (!daily?.length) return null
  const max = Math.max(1, ...daily.map((d) => d.count))
  const active = hover != null ? daily[hover] : null

  return (
    <div className="activity-chart" ref={tip.chartRef} style={{ '--activity-h': `${height}px` } as React.CSSProperties}>
      <div className="activity-bars" onMouseLeave={() => setHover(null)}>
        {daily.map((d, i) => (
          <div
            key={d.date}
            className={`activity-col${hover === i || picked === i ? ' is-hover' : ''}${onPick ? ' is-pickable' : ''}`}
            onMouseEnter={() => setHover(i)}
            onClick={onPick ? () => onPick(i) : undefined}
          >
            <div
              className="activity-bar"
              style={{ height: `${d.count ? Math.max(4, Math.round((d.count / max) * 100)) : 0}%` }}
            >
              {order.map((id) => {
                const n = d.channels?.[id] || 0
                if (!n) return null
                return (
                  <div
                    key={id}
                    className="activity-seg"
                    style={{ height: `${(n / d.count) * 100}%`, background: meta[id]?.color }}
                  />
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {active && (
        <div className="activity-tip" ref={tip.tipRef} style={tip.style}>
          <div className="activity-tip-day">
            {dayKeyToDate(active.date).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
          </div>
          <div className="activity-tip-total">{fmtInt(active.count)} {unit}{active.count === 1 ? '' : 's'}</div>
          {active.count > 0 && (
            <div className="activity-tip-rows">
              {order.filter((id) => active.channels?.[id]).map((id) => (
                <div className="activity-tip-row" key={id}>
                  <span className="activity-tip-dot" style={{ background: meta[id]?.color }} />
                  <span className="activity-tip-label">{meta[id]?.label || id}</span>
                  <b>{fmtInt(active.channels[id])}</b>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// A single series feeding one half of the diverging combo chart below.
interface ComboSeries {
  daily?: any[] // [{ date, count, channels: {segId: n} }]
  order: string[] // segment stacking order
  meta: Record<string, any> // segId -> { label, color, icon }
  label: string // legend/tooltip heading, e.g. "AI chat"
  unit: string // "request" / "action"
}

// Diverging 30-day activity graph — the AI-usage graph and the productivity
// graph fused into one picture. `top` rises above a center baseline, `bottom`
// descends below it, so a glance reads as "conversations in ↑ / things done ↓".
// Each half is scaled to its own peak (the two datasets differ by an order of
// magnitude), and both halves share one hovered column + a two-part tooltip.
export function ComboActivityChart({ top, bottom, height = 160 }: { top: ComboSeries; bottom: ComboSeries; height?: number }) {
  const [hover, setHover] = useState<number | null>(null)
  // Align the two series by date (both are last-30-days from the bridge, but
  // merge on the key rather than trust index parity).
  const dates = (top.daily?.length ? top.daily : bottom.daily || []).map((d) => d.date)
  const topByDate: Record<string, any> = Object.fromEntries((top.daily || []).map((d) => [d.date, d]))
  const botByDate: Record<string, any> = Object.fromEntries((bottom.daily || []).map((d) => [d.date, d]))
  const cols = dates.map((date) => ({ date, top: topByDate[date], bottom: botByDate[date] }))
  const tip = useTipPosition(hover, cols.length)
  if (!cols.length) return null
  const topMax = Math.max(1, ...cols.map((c) => c.top?.count || 0))
  const botMax = Math.max(1, ...cols.map((c) => c.bottom?.count || 0))
  const half = Math.floor((height - 1) / 2)
  const active = hover != null ? cols[hover] : null

  const halfBar = (day: any, series: ComboSeries, max: number, dir: 'up' | 'down') => (
    <div className={`combo-bar ${dir}`} style={{ height: `${day?.count ? Math.max(5, Math.round((day.count / max) * 100)) : 0}%` }}>
      {series.order.map((id) => {
        const n = day?.channels?.[id] || 0
        if (!n) return null
        return <div key={id} className="combo-seg" style={{ height: `${(n / day.count) * 100}%`, background: series.meta[id]?.color }} />
      })}
    </div>
  )

  const tipRows = (day: any, series: ComboSeries, dir: 'up' | 'down') => (
    <div className="combo-tip-half">
      <div className={`combo-tip-head ${dir}`}>
        <span className="combo-arrow">{dir === 'up' ? '▲' : '▼'}</span>
        {fmtInt(day?.count || 0)} {series.label} {series.unit}{(day?.count || 0) === 1 ? '' : 's'}
      </div>
      {(day?.count || 0) > 0 && (
        <div className="activity-tip-rows">
          {series.order.filter((id) => day.channels?.[id]).map((id) => (
            <div className="activity-tip-row" key={id}>
              <span className="activity-tip-dot" style={{ background: series.meta[id]?.color }} />
              <span className="activity-tip-label">{series.meta[id]?.label || id}</span>
              <b>{fmtInt(day.channels[id])}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  )

  return (
    <div className="activity-chart combo-chart" ref={tip.chartRef} style={{ '--combo-half': `${half}px` } as React.CSSProperties}>
      <div className="combo-axis up">{top.label}</div>
      <div className="combo-bars" onMouseLeave={() => setHover(null)}>
        <div className="combo-baseline" />
        {cols.map((c, i) => (
          <div key={c.date} className={`combo-col${hover === i ? ' is-hover' : ''}`} onMouseEnter={() => setHover(i)}>
            <div className="combo-top">{halfBar(c.top, top, topMax, 'up')}</div>
            <div className="combo-bottom">{halfBar(c.bottom, bottom, botMax, 'down')}</div>
          </div>
        ))}
      </div>
      <div className="combo-axis down">{bottom.label}</div>

      {active && (
        <div className="activity-tip combo-tip" ref={tip.tipRef} style={tip.style}>
          <div className="activity-tip-day">
            {dayKeyToDate(active.date).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
          </div>
          {tipRows(active.top, top, 'up')}
          <div className="combo-tip-div" />
          {tipRows(active.bottom, bottom, 'down')}
        </div>
      )}
    </div>
  )
}

// Channel/provider chip (colored dot + label + count). Used by both views.
export function UsageChip({ color, icon, label, count, sm = false }: { color?: string; icon?: any; label?: string; count?: number | null; sm?: boolean }) {
  return (
    <span className={`chan-chip${sm ? ' sm' : ''}`} style={{ '--chan-color': color } as React.CSSProperties}>
      {icon && <span className="chan-ico"><Hi icon={icon} size={sm ? 12 : 14} /></span>}
      {label}
      {count != null && <b>{fmtInt(count)}</b>}
    </span>
  )
}
