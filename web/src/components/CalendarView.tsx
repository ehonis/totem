import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { getAway, getCalendarRange, updateCalendarEvent, AuthError } from '../api'
import { awayDaysIn, awayOn, dayKey, type AwaySpan } from '../away'
import { ArrowPathIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, Hi, XMarkIcon, WarnIcon } from '../icons'
import { useErrorToast } from '../toast'
import Menu from '../todos/Menu'
import { agendaDays, compactTitle, rangeTitle, VIEW_IDS, type AgendaEvent, type CalViewId } from '../calendar/agenda'
import '../calendar/calendar.css'

// Loosely-shaped bridge JSON.
type CalEvent = any

// ---------- date helpers ----------
const DAY_MS = 86_400_000
const WEEK_START = 0 // 0 = Sunday (matches Google/Outlook default)
const HOUR_PX = 44   // height of one hour row in time-grid views

// Google returns all-day events as a date-only string ("YYYY-MM-DD"). new Date()
// would read that as UTC midnight, which shifts to the previous day in negative-UTC
// timezones. Parse date-only values as a LOCAL date so they land on the right day.
const parseDate = (s: string | number | Date): Date => {
  if (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number)
    return new Date(y, m - 1, d)
  }
  return new Date(s)
}

const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const addMonths = (d: Date, n: number) => { const x = new Date(d); x.setMonth(x.getMonth() + n); return x }
const startOfWeek = (d: Date, ws = WEEK_START) => {
  const x = startOfDay(d)
  x.setDate(x.getDate() - ((x.getDay() - ws + 7) % 7))
  return x
}
const startOfMonth = (d: Date) => { const x = startOfDay(d); x.setDate(1); return x }
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
const isToday = (d: Date) => sameDay(d, new Date())
const minsOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes()

const VIEWS: { id: CalViewId; label: string }[] = [
  { id: 'day', label: 'Day' },
  { id: 'workweek', label: 'Work Week' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
  { id: 'agenda', label: 'Agenda' },
]

const fmtTime = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const pad2 = (n: number) => String(n).padStart(2, '0')
const toDateInput = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
const toDateTimeInput = (d: Date) => `${toDateInput(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
// A time on the form as an exact instant, since the bridge may be in another time zone.
// Untouched, it is the event's own (`was`). When clocks go back an hour happens twice and
// reads the same here: a changed time is taken on the side of the change `was` is on.
const instantForApi = (value: string, was: string) => {
  const own = parseDate(was)
  if (toDateTimeInput(own) === value) return own.toISOString()
  const first = new Date(value)
  const same = new Date(+first + (own.getTimezoneOffset() - first.getTimezoneOffset()) * 60_000)
  return (toDateTimeInput(same) === value ? same : first).toISOString()
}
const allDayEndForInput = (value?: string) => {
  if (!value) return ''
  const d = parseDate(value)
  d.setDate(d.getDate() - 1)
  return toDateInput(d)
}
const allDayEndForApi = (value: string) => {
  const d = parseDate(value)
  d.setDate(d.getDate() + 1)
  return toDateInput(d)
}

function eventTimeLabel(ev: CalEvent) {
  if (ev.allDay) return 'all day'
  const s = fmtTime(parseDate(ev.start))
  const e = ev.end ? fmtTime(parseDate(ev.end)) : ''
  return e ? `${s} – ${e}` : s
}

// The window of events to request from the API for a given view + anchor.
function fetchRange(view: string, anchor: Date): [Date, Date] {
  if (view === 'day') return [startOfDay(anchor), addDays(startOfDay(anchor), 1)]
  if (view === 'week') { const s = startOfWeek(anchor); return [s, addDays(s, 7)] }
  if (view === 'workweek') { const s = startOfWeek(anchor); return [s, addDays(s, 7)] }
  if (view === 'agenda') return [startOfDay(anchor), addDays(startOfDay(anchor), 14)]
  if (view === 'month') {
    const s = startOfWeek(startOfMonth(anchor))
    return [s, addDays(s, 42)] // full 6-week grid
  }
  // year
  const s = new Date(anchor.getFullYear(), 0, 1)
  return [s, new Date(anchor.getFullYear() + 1, 0, 1)]
}

// Greedy column packing for overlapping timed events within one day.
function packDay(items: CalEvent[]) {
  const evs: any[] = items
    .map((e) => ({ ev: e, s: minsOfDay(parseDate(e.start)), e: Math.max(minsOfDay(parseDate(e.end || e.start)), minsOfDay(parseDate(e.start)) + 25) }))
    .sort((a, b) => a.s - b.s || a.e - b.e)
  const out: any[] = []
  let cluster: any[] = []
  let clusterEnd = -1
  const flush = () => {
    const columns: any[][] = []
    for (const it of cluster) {
      let placed = false
      for (let i = 0; i < columns.length; i++) {
        if (it.s >= columns[i][columns[i].length - 1].e) { columns[i].push(it); it.col = i; placed = true; break }
      }
      if (!placed) { columns.push([it]); it.col = columns.length - 1 }
    }
    for (const it of cluster) { it.cols = columns.length; out.push(it) }
    cluster = []; clusterEnd = -1
  }
  for (const it of evs) {
    if (cluster.length && it.s >= clusterEnd) flush()
    cluster.push(it); clusterEnd = Math.max(clusterEnd, it.e)
  }
  if (cluster.length) flush()
  return out
}

// A visible slice of an away span: a band that rounds off at the span's own ends and
// names it where it starts, or where the visible row picks it up.
function AwaySegment({ span, day, through = day, labelled }: { span: AwaySpan; day: Date; through?: Date; labelled: boolean }) {
  const key = dayKey(day)
  const cls = `away-band${key === span.start ? ' start' : ''}${dayKey(through) === span.end ? ' end' : ''}`
  return <span className={cls} title={`Away: ${span.label}`}>{labelled || key === span.start ? span.label : '\u00a0'}</span>
}

interface TimeGridProps {
  anchor: Date
  days: Date[]
  away: AwaySpan[]
  events: CalEvent[]
  onPickDay?: (d: Date) => void
  onSelectEvent: (ev: CalEvent) => void
}

// ---------- time-grid (day / week / workweek) ----------
function TimeGrid({ anchor, days, away, events, onPickDay, onSelectEvent }: TimeGridProps) {
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Scroll to ~7am so the morning is visible without manual scrolling.
    if (scroller.current) scroller.current.scrollTop = 7 * HOUR_PX
  }, [days[0]?.getTime()])

  const allDayByDay = days.map((d) => events.filter((e) => e.allDay && sameDay(parseDate(e.start), d)))
  const hasAllDay = allDayByDay.some((l) => l.length)
  const awayByDay = days.map((d) => awayOn(away, dayKey(d)))
  const now = new Date()

  return (
    <div className="tg">
      <div className="tg-head">
        <div className="tg-gutter" />
        {days.map((d, i) => (
          <div key={d.getTime()} className={`tg-daycol-h ${isToday(d) ? 'today' : ''}${awayByDay[i] ? ' away' : ''}`} onClick={() => onPickDay?.(d)}>
            <span className="tg-dow">{d.toLocaleDateString([], { weekday: 'short' })}</span>
            <span className={sameDay(d, anchor) ? 'tg-dnum cal-selected' : 'tg-dnum'}>{d.getDate()}</span>
          </div>
        ))}
      </div>
      {awayByDay.some(Boolean) && (
        <div className="tg-away">
          <div className="tg-gutter">Away</div>
          {awayByDay.map((span, i) => {
            // Use the full width of consecutive away days for the label.
            if (span && span === awayByDay[i - 1]) return null
            let end = i
            while (span && span === awayByDay[end + 1]) end++
            return (
              <div key={days[i].getTime()} className="tg-away-col" style={{ flex: end - i + 1 }}>
                {span && <AwaySegment span={span} day={days[i]} through={days[end]} labelled />}
              </div>
            )
          })}
        </div>
      )}
      {hasAllDay && (
        <div className="tg-allday">
          <div className="tg-gutter">All day</div>
          {days.map((d, i) => (
            <div key={d.getTime()} className="tg-allday-col">
              {allDayByDay[i].map((ev) => (
                <EventChip key={ev.id} ev={ev} compact onClick={() => onSelectEvent(ev)} />
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="tg-body" ref={scroller}>
        <div className="tg-grid" style={{ height: 24 * HOUR_PX }}>
          <div className="tg-gutter-col">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="tg-hour" style={{ height: HOUR_PX }}>
                <span>{h === 0 ? '' : new Date(0, 0, 0, h).toLocaleTimeString([], { hour: 'numeric' })}</span>
              </div>
            ))}
          </div>
          {days.map((d) => {
            const dayEvents = events.filter((e) => !e.allDay && sameDay(parseDate(e.start), d))
            const packed = packDay(dayEvents)
            return (
              <div key={d.getTime()} className={isToday(d) ? 'tg-daycol today' : 'tg-daycol'}>
                {Array.from({ length: 24 }, (_, h) => (
                  <div key={h} className="tg-slot" style={{ height: HOUR_PX }} />
                ))}
                {isToday(d) && (
                  <div className="tg-now" style={{ top: (minsOfDay(now) / 60) * HOUR_PX }} />
                )}
                {packed.map(({ ev, s, e, col, cols }) => {
                  const time = fmtTime(parseDate(ev.start))
                  const label = `${ev.title}, ${time}`
                  return (
                    <button
                      key={ev.id}
                      className={`tg-event acct-${(ev.accountIndex ?? 0) % 4}${e - s < 50 ? ' short' : ''}`}
                      title={label}
                      aria-label={label}
                      onClick={() => onSelectEvent(ev)}
                      style={{
                        top: (s / 60) * HOUR_PX,
                        height: Math.max(((e - s) / 60) * HOUR_PX - 2, 16),
                        left: `calc(${(col / cols) * 100}% + 2px)`,
                        width: `calc(${(1 / cols) * 100}% - 4px)`,
                      }}
                    >
                      <span className="tg-event-t">{ev.title}</span>
                      <span className="tg-event-time">{time}</span>
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function EventChip({ ev, compact, onClick }: { ev: CalEvent; compact?: boolean; onClick: () => void }) {
  const time = ev.allDay ? null : fmtTime(parseDate(ev.start))
  const label = time ? `${ev.title}, ${time}` : ev.title
  const inner = (
    <>
      {time && <span className="chip-time">{time}</span>}
      <span className="chip-t">{ev.title}</span>
    </>
  )
  const cls = `cal-chip acct-${(ev.accountIndex ?? 0) % 4} ${compact ? 'compact' : ''} ${ev.allDay ? 'allday' : ''}`
  return <button className={cls} onClick={onClick} title={label} aria-label={label}>{inner}</button>
}

interface MonthGridProps {
  anchor: Date
  away: AwaySpan[]
  events: CalEvent[]
  onPickDay: (d: Date) => void
  onSelectEvent: (ev: CalEvent) => void
}

// ---------- month ----------
function MonthGrid({ anchor, away, events, onPickDay, onSelectEvent }: MonthGridProps) {
  const gridStart = startOfWeek(startOfMonth(anchor))
  const cells = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i))
  const dows = Array.from({ length: 7 }, (_, i) => addDays(gridStart, i).toLocaleDateString([], { weekday: 'short' }))
  return (
    <div className="month">
      <div className="month-dow">{dows.map((d) => <div key={d}>{d}</div>)}</div>
      <div className="month-grid">
        {cells.map((d, i) => {
          const awaySpan = awayOn(away, dayKey(d))
          const dayEvents = events
            .filter((e) => sameDay(parseDate(e.start), d))
            .sort((a, b) => (a.allDay === b.allDay ? (a.start < b.start ? -1 : 1) : a.allDay ? -1 : 1))
          const off = d.getMonth() !== anchor.getMonth()
          const shown = dayEvents.slice(0, 3)
          return (
            <div key={d.getTime()} className={`month-cell ${off ? 'off' : ''} ${isToday(d) ? 'today' : ''}${awaySpan ? ' away' : ''}`}>
              <button className={sameDay(d, anchor) ? 'month-daynum cal-selected' : 'month-daynum'} onClick={() => onPickDay(d)}>{d.getDate()}</button>
              {awaySpan && <AwaySegment span={awaySpan} day={d} labelled={i % 7 === 0} />}
              <div className="month-events">
                {shown.map((ev) => <EventChip key={ev.id} ev={ev} compact onClick={() => onSelectEvent(ev)} />)}
                {dayEvents.length > shown.length && (
                  <button className="month-more" onClick={() => onPickDay(d)}>+{dayEvents.length - shown.length} more</button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface MiniMonthProps {
  anchor: Date
  month: Date
  eventDays: Set<string>
  onPickDay: (d: Date) => void
  onPickMonth: (d: Date) => void
}

// ---------- year ----------
function MiniMonth({ anchor, month, eventDays, onPickDay, onPickMonth }: MiniMonthProps) {
  const gridStart = startOfWeek(startOfMonth(month))
  const cells = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i))
  return (
    <div className="mini-month">
      <button className="mini-title" onClick={() => onPickMonth(month)}>
        {month.toLocaleDateString([], { month: 'long' })}
      </button>
      <div className="mini-dow">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i}>{d}</span>)}
      </div>
      <div className="mini-grid">
        {cells.map((d) => {
          const off = d.getMonth() !== month.getMonth()
          const has = !off && eventDays.has(d.toDateString())
          return (
            <button
              key={d.getTime()}
              className={`mini-day ${off ? 'off' : ''} ${!off && isToday(d) ? 'today' : ''} ${!off && sameDay(d, anchor) ? 'cal-selected' : ''} ${has ? 'has' : ''}`}
              onClick={() => !off && onPickDay(d)}
            >
              {d.getDate()}
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface YearGridProps {
  anchor: Date
  events: CalEvent[]
  onPickDay: (d: Date) => void
  onPickMonth: (d: Date) => void
}

function YearGrid({ anchor, events, onPickDay, onPickMonth }: YearGridProps) {
  const eventDays = useMemo(() => {
    const s = new Set<string>()
    for (const e of events) s.add(parseDate(e.start).toDateString())
    return s
  }, [events])
  const months = Array.from({ length: 12 }, (_, m) => new Date(anchor.getFullYear(), m, 1))
  return (
    <div className="year">
      {months.map((m) => (
        <MiniMonth key={m.getTime()} anchor={anchor} month={m} eventDays={eventDays} onPickDay={onPickDay} onPickMonth={onPickMonth} />
      ))}
    </div>
  )
}

// ---------- agenda (list) ----------
// The app's agenda (mobile/src/features/calendar/Agenda.tsx): a heading per day (Today,
// Tomorrow, then weekdays) over one card of rows, the time on the left and a bar in the
// event's account colour. Today and tomorrow always show, empty ones as a plain
// "Nothing scheduled"; today's finished events dim and a red line marks now.

/** The time, moved on at each minute, so "Now" and the dimming keep up. */
function useMinute() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    let t: number
    const tick = () => { setNow(new Date()); t = window.setTimeout(tick, 60_000 - (Date.now() % 60_000)) }
    t = window.setTimeout(tick, 60_000 - (Date.now() % 60_000))
    const back = () => { if (!document.hidden) setNow(new Date()) }
    document.addEventListener('visibilitychange', back)
    return () => { window.clearTimeout(t); document.removeEventListener('visibilitychange', back) }
  }, [])
  return now
}

interface AgendaProps {
  range: [Date, Date]
  away: AwaySpan[]
  events: CalEvent[]
  onSelectEvent: (ev: CalEvent) => void
  onMore: () => void
}

function Agenda({ range, away, events, onSelectEvent, onMore }: AgendaProps) {
  const now = useMinute()
  const days = useMemo(() => agendaDays(events, away, range, now), [events, away, range, now])
  return (
    <div className="cal-agenda">
      {!days.length ? (
        <p className="pk-empty">Nothing scheduled in these two weeks.</p>
      ) : days.map((day) => (
        <section className="ag-day" key={day.key} aria-labelledby={`ag-${day.key}`}>
          <h2 className="ag-day-h" id={`ag-${day.key}`}>
            <span className={day.today ? 'ag-today' : undefined}>{day.heading}</span>
            <span className="ag-date">{day.date.toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
            {day.away && <span className="ag-away">Away · {day.away.label}</span>}
          </h2>
          {day.events.length ? (
            <div className="ag-card">
              {day.events.map((item, i) => (
                <React.Fragment key={item.ev.id}>
                  {day.nowAt === i && <NowLine now={now} />}
                  <AgendaRow item={item} onClick={() => onSelectEvent(item.ev)} />
                </React.Fragment>
              ))}
              {day.nowAt === day.events.length && <NowLine now={now} />}
            </div>
          ) : !day.away ? (
            <p className="ag-free">Nothing scheduled</p>
          ) : null}
        </section>
      ))}
      <button type="button" className="pk-btn ag-more" onClick={onMore}><Hi icon={ChevronRightIcon} size={16} />Next two weeks</button>
    </div>
  )
}

function AgendaRow({ item, onClick }: { item: AgendaEvent; onClick: () => void }) {
  const { ev, past, ongoing } = item
  const start = ev.allDay ? null : parseDate(ev.start)
  const end = ev.allDay || !ev.end ? null : parseDate(ev.end)
  const time = start ? fmtTime(start) : 'All day'
  return (
    <button
      type="button"
      className={`ag-row${past ? ' past' : ''}`}
      onClick={onClick}
      aria-label={`${ev.title}, ${start ? `${time}${end ? ` to ${fmtTime(end)}` : ''}` : 'all day'}${ev.location ? `, ${ev.location}` : ''}${ongoing && !ev.allDay ? ', happening now' : ''}`}
    >
      <span className="ag-time">
        <span>{time}</span>
        {end && <span className="ag-end">{fmtTime(end)}</span>}
      </span>
      <span className={`ag-bar acct-${(ev.accountIndex ?? 0) % 4}`} />
      <span className="ag-text">
        <span className="ag-title">{ev.title}</span>
        {ev.location && <span className="ag-loc">{ev.location}</span>}
      </span>
      {ongoing && !ev.allDay && <span className="ag-now-tag">Now</span>}
    </button>
  )
}

function NowLine({ now }: { now: Date }) {
  return <div className="ag-now" role="img" aria-label={`Now, ${fmtTime(now)}`}><i /></div>
}

interface EventModalProps {
  event: CalEvent
  onClose: () => void
  onSave: (saved: CalEvent) => void
  onAuthError: () => void
}

function EventModal({ event, onClose, onSave, onAuthError }: EventModalProps) {
  const [form, setForm] = useState(() => ({
    title: event.title === '(no title)' ? '' : event.title,
    location: event.location || '',
    description: event.description || '',
    allDay: Boolean(event.allDay),
    start: event.allDay ? event.start : toDateTimeInput(parseDate(event.start)),
    end: event.allDay ? allDayEndForInput(event.end || event.start) : toDateTimeInput(parseDate(event.end || event.start)),
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useErrorToast(error)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const set = (key: string, value: any) => setForm((f) => ({ ...f, [key]: value }))
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const payload = {
        id: event.id,
        title: form.title.trim() || '(no title)',
        location: form.location,
        description: form.description,
        allDay: form.allDay,
        start: form.allDay ? form.start : instantForApi(form.start, event.start),
        end: form.allDay ? allDayEndForApi(form.end || form.start) : instantForApi(form.end, event.end || event.start),
      }
      const { event: saved } = await updateCalendarEvent(payload)
      onSave(saved)
    } catch (e: any) {
      if (e instanceof AuthError) return onAuthError()
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form className="event-modal" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-kicker">{event.account} calendar</div>
            <h2>Event details</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Hi icon={XMarkIcon} size={20} /></button>
        </div>

        <label className="field">
          <span>Title</span>
          <input value={form.title} onChange={(e) => set('title', e.target.value)} autoFocus required />
        </label>

        <label className="field checkbox-field">
          <input type="checkbox" checked={form.allDay} onChange={(e) => {
            const checked = e.target.checked
            setForm((f) => checked
              ? { ...f, allDay: true, start: f.start.slice(0, 10), end: f.end.slice(0, 10) }
              : { ...f, allDay: false, start: `${f.start.slice(0, 10)}T09:00`, end: `${f.end.slice(0, 10)}T10:00` })
          }} />
          <span>All day</span>
        </label>

        <div className="field-row">
          <label className="field">
            <span>Starts</span>
            <input type={form.allDay ? 'date' : 'datetime-local'} value={form.start} onChange={(e) => set('start', e.target.value)} required />
          </label>
          <label className="field">
            <span>{form.allDay ? 'Ends on' : 'Ends'}</span>
            <input type={form.allDay ? 'date' : 'datetime-local'} value={form.end} onChange={(e) => set('end', e.target.value)} required />
          </label>
        </div>

        <label className="field">
          <span>Location</span>
          <input value={form.location} onChange={(e) => set('location', e.target.value)} />
        </label>

        <label className="field">
          <span>Description</span>
          <textarea rows={5} value={form.description} onChange={(e) => set('description', e.target.value)} />
        </label>

        <div className="modal-actions">
          {event.htmlLink && <a className="btn" href={event.htmlLink} target="_blank" rel="noreferrer">Open in Google</a>}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={saving}>{saving ? 'Saving...' : 'Save changes'}</button>
        </div>
      </form>
    </div>
  )
}

interface CalendarViewProps {
  onAuthError: () => void
}

// The view last picked on this device; with none, a phone opens on the agenda (as the
// app does) and a wider screen on the week grid. Storage may be missing (a private
// window), and then the default is simply used every time.
const VIEW_KEY = 'totem.calendar.view'
const PHONE = '(max-width: 720px)'
function startView(): CalViewId {
  try {
    const raw = localStorage.getItem(VIEW_KEY)
    if (raw && (VIEW_IDS as string[]).includes(raw)) return raw as CalViewId
  } catch { /* not kept */ }
  return typeof window !== 'undefined' && window.matchMedia?.(PHONE).matches ? 'agenda' : 'week'
}

// ---------- main ----------
export default function CalendarView({ onAuthError }: CalendarViewProps) {
  const [view, setViewState] = useState<CalViewId>(startView)
  const setView = (next: CalViewId) => {
    setViewState(next)
    try { localStorage.setItem(VIEW_KEY, next) } catch { /* not kept; nothing depends on it */ }
  }
  const [viewMenu, setViewMenu] = useState<HTMLElement | null>(null)
  const [anchor, setAnchor] = useState(() => new Date())
  const [events, setEvents] = useState<CalEvent[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  useErrorToast(error)
  const [selectedEvent, setSelectedEvent] = useState<CalEvent | null>(null)
  // Trips and days off, past ones included: the views can page back in time. Small, so
  // fetched whole with every load, which also picks up a span edited on another device.
  const [away, setAway] = useState<AwaySpan[]>([])

  const [rStart, rEnd] = useMemo(() => fetchRange(view, anchor), [view, anchor])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    getAway({ all: true }).then((r) => setAway(r.spans || [])).catch((e) => { if (e instanceof AuthError) onAuthError() })
    try {
      const { events, errors } = await getCalendarRange(rStart.toISOString(), rEnd.toISOString())
      setEvents(events)
      setErrors(errors || [])
    } catch (e: any) {
      if (e instanceof AuthError) return onAuthError()
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [rStart, rEnd, onAuthError])

  useEffect(() => { load() }, [load])

  const step = (dir: number) => {
    if (view === 'day') setAnchor((a) => addDays(a, dir))
    else if (view === 'week' || view === 'workweek') setAnchor((a) => addDays(a, dir * 7))
    else if (view === 'month') setAnchor((a) => addMonths(a, dir))
    else if (view === 'year') setAnchor((a) => addMonths(a, dir * 12))
    else setAnchor((a) => addDays(a, dir * 14)) // agenda
  }

  const pickDay = (d: Date) => { setAnchor(d); setView('day') }
  const pickMonth = (d: Date) => { setAnchor(d); setView('month') }
  const saveEvent = (saved: CalEvent) => {
    setEvents((list) => list.map((ev) => (ev.id === saved.id ? saved : ev)).sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)))
    setSelectedEvent(saved)
  }

  const gridDays = useMemo(() => {
    if (view === 'day') return [startOfDay(anchor)]
    if (view === 'workweek') return Array.from({ length: 5 }, (_, i) => addDays(startOfWeek(anchor), i + (WEEK_START === 0 ? 1 : 0)))
    if (view === 'week') return Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(anchor), i))
    return []
  }, [view, anchor])

  const agendaRange = useMemo<[Date, Date]>(() => [rStart, rEnd], [rStart, rEnd])
  const viewLabel = VIEWS.find((v) => v.id === view)?.label ?? 'Week'
  const fullTitle = rangeTitle(view, anchor)

  return (
    <div className={`view cal-view cal-v-${view}`}>
      <header className="cal-head">
        <div className="cal-period">
          <h1 className="cal-title" aria-label={fullTitle}>
            <span className="cal-title-full">{fullTitle}</span>
            <span className="cal-title-short" aria-hidden="true">{compactTitle(view, anchor)}</span>
          </h1>
          {loading && <Hi icon={ArrowPathIcon} size={16} className="spin cal-loading" aria-label="Loading" />}
        </div>
        <div className="cal-controls">
          <button type="button" className="pk-icon-btn pk-ghost" onClick={() => step(-1)} aria-label="Previous" title="Previous"><Hi icon={ChevronLeftIcon} size={18} /></button>
          <button type="button" className="pk-icon-btn pk-ghost" onClick={() => step(1)} aria-label="Next" title="Next"><Hi icon={ChevronRightIcon} size={18} /></button>
          <button type="button" className="pk-btn cal-today" onClick={() => setAnchor(new Date())}>Today</button>
          <button
            type="button"
            className="pk-btn cal-view-btn"
            aria-haspopup="menu"
            aria-expanded={Boolean(viewMenu)}
            aria-label={`View: ${viewLabel}`}
            onClick={(e) => setViewMenu(viewMenu ? null : e.currentTarget)}
          >
            {viewLabel}<Hi icon={ChevronDownIcon} size={14} />
          </button>
        </div>
      </header>
      {viewMenu && (
        <Menu
          anchor={viewMenu}
          label="View"
          width={180}
          onClose={() => setViewMenu(null)}
          items={VIEWS.map((v) => ({ key: v.id, label: v.label, checked: v.id === view, onSelect: () => setView(v.id) }))}
        />
      )}

      {errors.map((e) => <div key={e} className="cal-warn"><WarnIcon /> <span>{e}</span></div>)}

      {(view === 'day' || view === 'week' || view === 'workweek') && (
        <TimeGrid anchor={anchor} days={gridDays} away={away} events={events} onPickDay={pickDay} onSelectEvent={setSelectedEvent} />
      )}
      {view === 'month' && <MonthGrid anchor={anchor} away={away} events={events} onPickDay={pickDay} onSelectEvent={setSelectedEvent} />}
      {view === 'year' && <YearGrid anchor={anchor} events={events} onPickDay={pickDay} onPickMonth={pickMonth} />}
      {view === 'agenda' && <Agenda range={agendaRange} away={away} events={events} onSelectEvent={setSelectedEvent} onMore={() => step(1)} />}
      {selectedEvent && (
        <EventModal
          event={selectedEvent}
          onClose={() => setSelectedEvent(null)}
          onSave={saveEvent}
          onAuthError={onAuthError}
        />
      )}
    </div>
  )
}
