// One alarm's form: time, days and Save up front (the common alarm is three taps),
// everything else under "More". The draft is checked by the shared model as the
// bridge checks it (model.ts), so a Save is only offered for what the bridge takes,
// and a refusal reads in the bridge's own words.
import React, { useEffect, useId, useMemo, useState } from 'react'
import { Hi } from '../../icons'
import { Switch } from '../../components/settings/ui'
import { ChevronRightIcon, EntityPicker, TrashIcon } from '../controls'
import type { HomeEntity, HomeMedia } from '../types'
import PlaylistField from './PlaylistField'
import {
  alarmProblem, type AwayDays, moreSummary, nextWords, problemWords, type ProblemPlace, onceDay, ringsWords, SOUND_WORDS, todayKey, toggleDay, WEEKDAYS, WEEKDAY_SET,
} from './model'
import type { AlarmSpec, SoundKind, Weekday } from './types'

const DAY_LETTER: Record<Weekday, [string, string]> = {
  mon: ['M', 'Monday'], tue: ['T', 'Tuesday'], wed: ['W', 'Wednesday'], thu: ['T', 'Thursday'], fri: ['F', 'Friday'], sat: ['S', 'Saturday'], sun: ['S', 'Sunday'],
}
/** Monday first, as the week is read. */
const WEEK: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
type Props = {
  draft: AlarmSpec
  onChange: (next: AlarmSpec) => void
  onSave: () => void
  /** Shown only for a saved alarm. */
  onDelete?: () => void
  onCancel?: () => void
  /** Home Assistant's zone and the clock to check a one-off against. */
  tz: string
  /** The away days, for the quick add's line. */
  awayDays?: AwayDays
  now: number
  entities: HomeEntity[]
  saving: boolean
  /** The bridge's refusal of the last save, in its words. */
  error: string | null
  /** Open "More" from the start (the full editor). */
  expanded?: boolean
  /** The quick add: a compact card with a "More options" way into the full editor. */
  quick?: boolean
  onMore?: () => void
  saveLabel?: string
  clock24?: boolean
  /** The speakers, for the playlist field's "what's playing". */
  media?: HomeMedia[]
}

export default function AlarmForm({ draft, onChange, onSave, onDelete, onCancel, tz, awayDays = null, now, entities, saving, error, expanded = false, quick = false, onMore, saveLabel = 'Save', clock24 = false, media = [] }: Props) {
  const ids = useId()
  const [more, setMore] = useState(expanded)
  const [touched, setTouched] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const problem = useMemo(() => alarmProblem({ ...draft }, { now: new Date(now), tz }), [draft, now, tz])
  const set = (patch: Partial<AlarmSpec>) => { setTouched(true); onChange({ ...draft, ...patch }) }
  const once = draft.date !== null
  const shown = error ?? (touched ? problem : null)
  // Where the refusal is shown, in the owner's words; the bridge's own stays in its title.
  const issue = shown ? problemWords(shown, draft) : null
  const MORE_PLACES: ProblemPlace[] = ['sound', 'volume', 'escalate', 'sunrise', 'snooze', 'dismiss']
  useEffect(() => { if (issue && MORE_PLACES.includes(issue.place)) setMore(true) }, [issue?.place]) // eslint-disable-line react-hooks/exhaustive-deps
  const errAt = (...places: ProblemPlace[]) => (issue && places.includes(issue.place)
    ? <p className="hm-error" role="alert" title={shown ?? undefined}>{issue.text}</p> : null)

  const pickDays = (days: Weekday[]) => set({ days, date: null })
  const pickOnce = () => set({ days: null, date: draft.date ?? onceDay(draft.time, now, tz) })

  return (
    <form
      className={`al-form${quick ? ' quick' : ''}`}
      onSubmit={(e) => { e.preventDefault(); setTouched(true); if (!problem && !saving) onSave() }}
      aria-label={quick ? 'New alarm' : 'Alarm'}
    >
      <div className="al-when">
        <label className="al-time-field">
          <span className="sr-only">Time</span>
          <input
            type="time" className="hm-input al-time" value={draft.time} required
            onChange={(e) => {
              const time = e.target.value
              // A one-off picked for today whose time moves into the past rolls to tomorrow.
              const date = draft.date !== null && draft.date === todayKey(now, tz) ? onceDay(time, now, tz) : draft.date
              set({ time, date })
            }}
          />
        </label>
        <div className="al-days" role="group" aria-label="Repeat">
          {WEEK.map((d) => (
            <button
              key={d} type="button" className="pk-chip al-day" aria-pressed={!once && Boolean(draft.days?.includes(d))}
              aria-label={DAY_LETTER[d][1]} title={DAY_LETTER[d][1]}
              onClick={() => pickDays(toggleDay(once ? [] : draft.days, d))}
            >{DAY_LETTER[d][0]}</button>
          ))}
        </div>
        <div className="al-presets" role="group" aria-label="Repeat presets">
          <button type="button" className="pk-chip" aria-pressed={!once && draft.days?.join() === WEEKDAY_SET.join()} onClick={() => pickDays([...WEEKDAY_SET])}>Weekdays</button>
          <button type="button" className="pk-chip" aria-pressed={!once && draft.days?.length === 7} onClick={() => pickDays([...WEEKDAYS])}>Every day</button>
          <button type="button" className="pk-chip" aria-pressed={once} onClick={pickOnce}>Once</button>
          {once && (
            <label className="al-date">
              <span className="sr-only">Date</span>
              <input type="date" className="hm-input" value={draft.date ?? ''} min={todayKey(now, tz)} onChange={(e) => set({ date: e.target.value || null })} />
            </label>
          )}
        </div>
      </div>

      {errAt('time', 'repeat')}

      {!quick && (
        <label className="hm-field">
          Label
          <input
            className="hm-input" value={draft.label} maxLength={60} placeholder="Spoken when it rings (optional)"
            onChange={(e) => set({ label: e.target.value })}
          />
        </label>
      )}

      {errAt('label')}

      {!quick && (
        <div className="al-more">
          <button type="button" className="al-more-head" aria-expanded={more} aria-controls={`${ids}-more`} onClick={() => setMore(!more)}>
            <span className="hm-light-text"><span className="hm-name">More</span><span className="hm-meta">{moreSummary(draft)}</span>
              {/* Folded away, an error inside More still shows here. */}
              {!more && issue && MORE_PLACES.includes(issue.place) && <span className="hm-error" role="alert">{issue.text}</span>}</span>
            <Hi icon={ChevronRightIcon} size={16} className={`al-chev${more ? ' open' : ''}`} />
          </button>
          {more && <More id={`${ids}-more`} draft={draft} set={set} entities={entities} media={media} errAt={errAt} />}
        </div>
      )}

      {errAt('save')}
      <div className="hm-ed-foot al-foot">
        <button type="submit" className="pk-btn pk-primary" disabled={saving || Boolean(problem)}>{saving ? 'Saving…' : saveLabel}</button>
        {quick && onMore && <button type="button" className="pk-btn pk-ghost" onClick={onMore}>More options</button>}
        {onCancel && <button type="button" className="pk-btn pk-ghost" onClick={onCancel}>Cancel</button>}
        {quick && !problem && <span className="hm-meta al-quick-words">{ringsWords(nextWords({ ...draft, nextAt: null }, now, tz, { clock24, awayDays }))}</span>}
        {onDelete && (
          <span className="al-delete">
            {confirmDelete ? (
              <span className="hm-confirm" role="group" aria-label="Delete this alarm?">
                Delete this alarm?
                <button type="button" className="pk-btn pk-danger pk-compact" onClick={onDelete}>Delete</button>
                <button type="button" className="pk-btn pk-compact" onClick={() => setConfirmDelete(false)}>Keep</button>
              </span>
            ) : (
              <button type="button" className="pk-btn pk-ghost pk-compact" onClick={() => setConfirmDelete(true)}><Hi icon={TrashIcon} size={14} /> Delete</button>
            )}
          </span>
        )}
      </div>
    </form>
  )
}

function Section({ title, hint, children, control }: { title: string; hint?: string; children?: React.ReactNode; control?: React.ReactNode }) {
  return (
    <section className="al-sec" aria-label={title}>
      <div className="al-sec-head">
        <span className="hm-light-text"><span className="al-sec-title">{title}</span>{hint && <span className="hm-meta">{hint}</span>}</span>
        {control}
      </div>
      {children}
    </section>
  )
}

/** A form slider: shows and sets as it moves (nothing is sent until Save). */
function Slide({ label, value, min, max, step = 1, format, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; format: (v: number) => string; onChange: (v: number) => void
}) {
  return (
    <label className="hm-level al-slide">
      <span className="hm-level-l">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={format(value)} onChange={(e) => onChange(Number(e.target.value))} />
      <output className="hm-level-v">{format(value)}</output>
    </label>
  )
}

const minutes = (v: number) => `${v} min`

function More({ id, draft, set, entities, media, errAt }: { id: string; draft: AlarmSpec; set: (patch: Partial<AlarmSpec>) => void; entities: HomeEntity[]; media: HomeMedia[]; errAt: (...p: ProblemPlace[]) => React.ReactNode }) {
  const v = draft.volume
  const lights = entities.filter((e) => e.domain === 'light')
  return (
    <div className="al-more-body" id={id}>
      <Section title="Sound" hint={draft.sound.kind === 'spotify' ? 'Through Music Assistant; the tone plays if it can\'t start.' : draft.sound.kind === 'brown' ? 'The brown-noise loop from Home Assistant\'s media folder.' : 'The alarm tone from Home Assistant\'s media folder.'}>
        <div className="hm-seg" role="radiogroup" aria-label="Sound">
          {(['tone', 'spotify', 'brown'] as SoundKind[]).map((k) => (
            <button key={k} type="button" role="radio" className={`pk-chip${draft.sound.kind === k ? ' pk-on' : ''}`} aria-checked={draft.sound.kind === k}
              onClick={() => set({ sound: { kind: k, playlist: k === 'spotify' ? draft.sound.playlist ?? '' : null } })}>{SOUND_WORDS[k]}</button>
          ))}
        </div>
        {draft.sound.kind === 'spotify' && (
          <div className="hm-field">Playlist
            <PlaylistField label="Playlist" placeholder="spotify:playlist:…, a name, or words to search" media={media}
              value={draft.sound.playlist ?? ''} onChange={(playlist) => set({ sound: { kind: 'spotify', playlist } })} />
          </div>
        )}
        {errAt('sound')}
      </Section>

      <Section title="Volume" hint="Starts quiet and ramps up, every 10 s.">
        <Slide label="Start" value={Math.round(v.start * 100)} min={1} max={100} format={(n) => `${n}%`}
          onChange={(n) => set({ volume: { ...v, start: n / 100, max: Math.max(v.max, n / 100) } })} />
        <Slide label="Up to" value={Math.round(v.max * 100)} min={5} max={100} format={(n) => `${n}%`}
          onChange={(n) => set({ volume: { ...v, max: n / 100, start: Math.min(v.start, n / 100) } })} />
        <Slide label="Over" value={v.rampMinutes} min={0} max={30} format={(n) => (n ? minutes(n) : 'at once')}
          onChange={(n) => set({ volume: { ...v, rampMinutes: n } })} />
        {errAt('volume')}
      </Section>

      <Section title="Escalate" hint="Still ringing after this: a harsher tone at full volume, and these lights to 100%.">
        <Slide label="After" value={draft.escalate.afterMinutes} min={0} max={45} format={(n) => (n ? minutes(n) : 'at once')}
          onChange={(n) => set({ escalate: { ...draft.escalate, afterMinutes: n } })} />
        <div className="hm-field">Lights to 100%
          <EntityPicker label="Lights" value={draft.escalate.lights} entities={lights} domains={['light']}
            onChange={(next) => set({ escalate: { ...draft.escalate, lights: next.slice(0, 10) } })} />
        </div>
        {errAt('escalate')}
      </Section>

      <Section
        title="Sunrise" hint="Lights brighten slowly before it rings."
        control={<Switch label="Sunrise" checked={Boolean(draft.sunrise)} onChange={(on) => set({ sunrise: on ? { minutes: 20, lights: draft.sunrise?.lights ?? [] } : null })} />}
      >
        {draft.sunrise && (
          <>
            <Slide label="Starting" value={draft.sunrise.minutes} min={1} max={60} format={(n) => `${n} min before`}
              onChange={(n) => set({ sunrise: { ...draft.sunrise!, minutes: n } })} />
            <div className="hm-field">Lights
              <EntityPicker label="Lights" value={draft.sunrise.lights} entities={lights} domains={['light']}
                onChange={(next) => set({ sunrise: { ...draft.sunrise!, lights: next.slice(0, 10) } })} />
            </div>
            {!lights.length && <span className="hm-meta al-hint">Home Assistant has no lights to brighten.</span>}
          </>
        )}
        {errAt('sunrise')}
      </Section>

      <Section title="Snooze">
        <Slide label="For" value={draft.snooze.minutes} min={1} max={30} format={minutes}
          onChange={(n) => set({ snooze: { ...draft.snooze, minutes: n } })} />
        <Slide label="At most" value={draft.snooze.max} min={0} max={10} format={(n) => (n ? `${n} time${n === 1 ? '' : 's'}` : 'never')}
          onChange={(n) => set({ snooze: { ...draft.snooze, max: n } })} />
        {errAt('snooze')}
      </Section>

      <Section title="When dismissed" hint="&quot;Good morning&quot;, then the rest in this order.">
        <div className="hm-step-grid">
          <span className="hm-step-kind">Lights on</span>
          <EntityPicker label="Lights on" value={draft.dismiss.lights} entities={lights} domains={['light']}
            onChange={(next) => set({ dismiss: { ...draft.dismiss, lights: next.slice(0, 10) } })} />
          <span className="hm-step-kind">Say the weather</span>
          <div className="hm-pick">
            <EntityPicker label="Weather" single value={draft.dismiss.weather ? [draft.dismiss.weather] : []} entities={entities} domains={['weather']}
              onChange={(next) => set({ dismiss: { ...draft.dismiss, weather: next[0] ?? null } })} />
            {draft.dismiss.weather && <button type="button" className="pk-btn pk-ghost pk-compact" onClick={() => set({ dismiss: { ...draft.dismiss, weather: null } })}>Don't</button>}
          </div>
          <span className="hm-step-kind">Read calendars</span>
          <EntityPicker label="Calendars" value={draft.dismiss.calendars} entities={entities} domains={['calendar']}
            onChange={(next) => set({ dismiss: { ...draft.dismiss, calendars: next.slice(0, 5) } })} />
          <span className="hm-step-kind">Then play</span>
          <PlaylistField label="Playlist when dismissed" placeholder="A playlist (optional)" media={media}
            value={draft.dismiss.playlist ?? ''} onChange={(p) => set({ dismiss: { ...draft.dismiss, playlist: p || null } })} />
        </div>
        {errAt('dismiss')}
      </Section>

      <Section
        title="Skip on away days" hint="No ring on days you're away (trips and days off in Totem)."
        control={<Switch label="Skip on away days" checked={draft.skipAway} onChange={(on) => set({ skipAway: on })} />}
      />
      <Section
        title="Phone alert" hint="A time-sensitive push when it first rings, with Snooze and Dismiss."
        control={<Switch label="Phone alert" checked={draft.phoneAlert} onChange={(on) => set({ phoneAlert: on })} />}
      />
    </div>
  )
}
