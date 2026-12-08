// One alarm's form on the phone (web/src/home/alarms/AlarmForm.tsx): the time wheel,
// the days and the save up front, so the common alarm is three touches; every other
// option under More. The draft is checked by the shared model as the bridge checks
// it (lib/home/alarms/model.ts), so Save is only offered for what the bridge takes,
// and a refusal reads in the bridge's own words.
import React, { useEffect, useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { alpha, colors } from '../../../theme'
import { Hi } from '../../../lib/icons'
import {
  alarmProblem, moreSummary, onceDay, problemWords, type ProblemPlace, SOUND_WORDS, todayKey, toggleDay, WEEKDAYS, WEEKDAY_SET,
} from '../../../lib/home/alarms/model'
import type { AlarmSpec, SoundKind, Weekday } from '../../../lib/home/alarms/types'
import type { HomeEntity, HomeMedia } from '../../../lib/home/types'
import PlaylistField from './PlaylistField'
import { T } from '../../../ui/Text'
import { Press, Segmented, Toggle } from '../../../ui/kit'
import { tap } from '../../../ui/haptics'
import DateField from '../../calendar/DateField'
import { Field, FieldInput } from '../../productivity/SheetFrame'
import Level from '../Level'
import { openPick } from '../PickSheet'
import { ChevronRightIcon, PlusIcon, XMarkIcon } from '../parts'
import TimeWheel from './TimeWheel'
import { dateOfKey, keyOfDate } from './time'

const WEEK: [Weekday, string, string][] = [
  ['mon', 'M', 'Monday'], ['tue', 'T', 'Tuesday'], ['wed', 'W', 'Wednesday'], ['thu', 'T', 'Thursday'],
  ['fri', 'F', 'Friday'], ['sat', 'S', 'Saturday'], ['sun', 'S', 'Sunday'],
]

export type FormProps = {
  draft: AlarmSpec
  onChange: (next: AlarmSpec) => void
  tz: string
  now: number
  entities: HomeEntity[]
  /** The bridge's refusal of the last save, in its words. */
  error: string | null
  /** The quick add: time and days only. */
  quick?: boolean
  /** Open More from the start. */
  expanded?: boolean
  /** The speakers, for the playlist field's "what's playing". */
  media?: HomeMedia[]
}

/** The bridge's words for what is wrong with the draft, or null. */
export const useProblem = (draft: AlarmSpec, now: number, tz: string) =>
  useMemo(() => alarmProblem({ ...draft }, { now: new Date(now), tz }), [draft, now, tz])

export default function AlarmForm({ draft, onChange, tz, now, entities, error, quick = false, expanded = false, media = [] }: FormProps) {
  const [more, setMore] = useState(expanded)
  const [touched, setTouched] = useState(false)
  const problem = useProblem(draft, now, tz)
  const set = (patch: Partial<AlarmSpec>) => { setTouched(true); onChange({ ...draft, ...patch }) }
  const once = draft.date !== null
  const shown = error ?? (touched ? problem : null)
  // Where the refusal is shown, in the owner's words.
  const issue = shown ? problemWords(shown, draft) : null
  useEffect(() => { if (issue && MORE_PLACES.includes(issue.place)) setMore(true) }, [issue?.place]) // eslint-disable-line react-hooks/exhaustive-deps
  const errAt = (...places: ProblemPlace[]) => (issue && places.includes(issue.place)
    ? <T size={13} color={colors.red} accessibilityRole="alert" lineHeight={18}>{issue.text}</T> : null)
  const pickDays = (days: Weekday[]) => set({ days, date: null })

  return (
    <View style={{ gap: 14 }}>
      <TimeWheel
        value={draft.time}
        onChange={(time) => {
          const date = draft.date !== null && draft.date === todayKey(now, tz) ? onceDay(time, now, tz) : draft.date
          set({ time, date })
        }}
      />
      <View style={f.days} accessibilityLabel="Repeat">
        {WEEK.map(([d, letter, name]) => {
          const on = !once && Boolean(draft.days?.includes(d))
          return (
            <Press
              key={d} haptic onPress={() => pickDays(toggleDay(once ? [] : draft.days, d))}
              style={[f.day, on && f.dayOn]} accessibilityRole="checkbox" accessibilityLabel={name} accessibilityState={{ checked: on }}
            >
              <T size={15} weight={600} color={on ? colors.text : colors.muted}>{letter}</T>
            </Press>
          )
        })}
      </View>
      <View style={f.presets}>
        <Preset label="Weekdays" on={!once && draft.days?.join() === WEEKDAY_SET.join()} onPress={() => pickDays([...WEEKDAY_SET])} />
        <Preset label="Every day" on={!once && draft.days?.length === 7} onPress={() => pickDays([...WEEKDAYS])} />
        <Preset label="Once" on={once} onPress={() => set({ days: null, date: draft.date ?? onceDay(draft.time, now, tz) })} />
        {once && draft.date ? <DateField value={dateOfKey(draft.date)} mode="date" onChange={(d) => set({ date: keyOfDate(d) })} /> : null}
      </View>
      {errAt('time', 'repeat')}

      {!quick && (
        <Field label="Label">
          <FieldInput value={draft.label} maxLength={60} placeholder="Spoken when it rings (optional)" onChangeText={(label) => set({ label })} accessibilityLabel="Label" />
        </Field>
      )}

      {errAt('label', 'save')}

      {!quick && (
        <View style={f.more}>
          <Press haptic onPress={() => setMore(!more)} style={f.moreHead} accessibilityRole="button" accessibilityState={{ expanded: more }} accessibilityLabel={`More: ${moreSummary(draft)}`}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <T size={15} weight={600}>More</T>
              <T size={13} muted lineHeight={18}>{moreSummary(draft)}</T>
              {!more && issue && MORE_PLACES.includes(issue.place) ? <T size={13} color={colors.red} accessibilityRole="alert" lineHeight={18}>{issue.text}</T> : null}
            </View>
            <Hi icon={ChevronRightIcon} size={16} color={colors.muted} style={{ transform: [{ rotate: more ? '90deg' : '0deg' }] }} />
          </Press>
          {more && <More draft={draft} set={set} entities={entities} media={media} errAt={errAt} />}
        </View>
      )}
    </View>
  )
}

function Preset({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Press haptic onPress={onPress} style={[f.preset, on && f.presetOn]} accessibilityRole="button" accessibilityState={{ selected: on }}>
      <T size={13} weight={on ? 600 : 400} color={on ? colors.text : colors.muted}>{label}</T>
    </Press>
  )
}

function Section({ title, hint, control, children }: { title: string; hint?: string; control?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <View style={f.sec} accessibilityLabel={title}>
      <View style={f.secHead}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <T size={14} weight={600} accessibilityRole="header">{title}</T>
          {hint ? <T size={12.5} muted lineHeight={17}>{hint}</T> : null}
        </View>
        {control}
      </View>
      {children}
    </View>
  )
}

/** Chosen entities as chips, and "Add" for another, picked in the Home picker sheet. */
function EntityChips({ label, value, entities, domain, max, single, onChange }: {
  label: string; value: string[]; entities: HomeEntity[]; domain: string; max: number; single?: boolean; onChange: (next: string[]) => void
}) {
  const nameOf = (id: string) => entities.find((e) => e.id === id)?.name ?? id
  const offered = entities.filter((e) => e.domain === domain && !value.includes(e.id)).sort((a, b) => a.name.localeCompare(b.name))
  const add = () => openPick({
    title: label,
    noun: domain === 'light' ? 'lights' : domain === 'calendar' ? 'calendars' : 'entities',
    items: offered.map((e) => ({ id: e.id, name: e.name })),
    empty: offered.length || value.length ? `Every ${domain} is already chosen.` : `Home Assistant has no ${domain} entities.`,
    onPick: (id) => onChange(single ? [id] : [...value, id].slice(0, max)),
  })
  return (
    <View style={f.chips} accessibilityLabel={label}>
      {value.map((id) => (
        <Press key={id} haptic onPress={() => onChange(value.filter((v) => v !== id))} style={f.chip} accessibilityRole="button" accessibilityLabel={`Remove ${nameOf(id)}`}>
          <T size={13} weight={600} numberOfLines={1} style={{ flexShrink: 1 }}>{nameOf(id)}</T>
          <Hi icon={XMarkIcon} size={13} color={colors.muted} />
        </Press>
      ))}
      {(single ? !value.length : value.length < max) ? (
        <Press haptic onPress={add} style={[f.chip, f.addChip]} accessibilityRole="button" accessibilityLabel={`Add ${label.toLowerCase()}`}>
          <Hi icon={PlusIcon} size={13} color={colors.muted} />
          <T size={13} muted>{value.length ? 'Add' : 'Choose'}</T>
        </Press>
      ) : null}
    </View>
  )
}

const minutes = (v: number) => `${v} min`

const MORE_PLACES: ProblemPlace[] = ['sound', 'volume', 'escalate', 'sunrise', 'snooze', 'dismiss']

function More({ draft, set, entities, media, errAt }: { draft: AlarmSpec; set: (patch: Partial<AlarmSpec>) => void; entities: HomeEntity[]; media: HomeMedia[]; errAt: (...p: ProblemPlace[]) => React.ReactNode }) {
  const v = draft.volume
  return (
    <View>
      <Section title="Sound" hint={draft.sound.kind === 'spotify' ? 'Through Music Assistant; the tone plays if it can\'t start.' : draft.sound.kind === 'brown' ? 'The brown-noise loop from Home Assistant\'s media folder.' : 'The alarm tone from Home Assistant\'s media folder.'}>
        <Segmented<SoundKind>
          options={(['tone', 'spotify', 'brown'] as SoundKind[]).map((k) => ({ value: k, label: SOUND_WORDS[k] }))}
          value={draft.sound.kind}
          onChange={(k) => set({ sound: { kind: k, playlist: k === 'spotify' ? draft.sound.playlist ?? '' : null } })}
        />
        {draft.sound.kind === 'spotify' && (
          <Field label="Playlist">
            <PlaylistField label="Playlist" placeholder="spotify:playlist:…, a name, or words" media={media}
              value={draft.sound.playlist ?? ''} onChange={(playlist) => set({ sound: { kind: 'spotify', playlist } })} />
          </Field>
        )}
        {errAt('sound')}
      </Section>

      <Section title="Volume" hint="Starts quiet and ramps up, every 10 s.">
        <Level label="Start" value={Math.round(v.start * 100)} min={1} max={100} format={(n) => `${n}%`}
          onCommit={(n) => set({ volume: { ...v, start: n / 100, max: Math.max(v.max, n / 100) } })} />
        <Level label="Up to" value={Math.round(v.max * 100)} min={5} max={100} format={(n) => `${n}%`}
          onCommit={(n) => set({ volume: { ...v, max: n / 100, start: Math.min(v.start, n / 100) } })} />
        <Level label="Over" value={v.rampMinutes} min={0} max={30} format={(n) => (n ? minutes(n) : 'at once')}
          onCommit={(n) => set({ volume: { ...v, rampMinutes: n } })} />
        {errAt('volume')}
      </Section>

      <Section title="Escalate" hint="Still ringing after this: a harsher tone at full volume, and these lights to 100%.">
        <Level label="After" value={draft.escalate.afterMinutes} min={0} max={45} format={(n) => (n ? minutes(n) : 'at once')}
          onCommit={(n) => set({ escalate: { ...draft.escalate, afterMinutes: n } })} />
        <Field label="Lights to 100%">
          <EntityChips label="Lights to 100%" value={draft.escalate.lights} entities={entities} domain="light" max={10}
            onChange={(lights) => set({ escalate: { ...draft.escalate, lights } })} />
        </Field>
        {errAt('escalate')}
      </Section>

      <Section title="Sunrise" hint="Lights brighten slowly before it rings."
        control={<Toggle label="Sunrise" value={Boolean(draft.sunrise)} onChange={(on) => set({ sunrise: on ? { minutes: 20, lights: draft.sunrise?.lights ?? [] } : null })} />}>
        {draft.sunrise ? (
          <>
            <Level label="Starting" value={draft.sunrise.minutes} min={1} max={60} format={(n) => `${n} min before`}
              onCommit={(n) => set({ sunrise: { ...draft.sunrise!, minutes: n } })} />
            <Field label="Lights">
              <EntityChips label="Sunrise lights" value={draft.sunrise.lights} entities={entities} domain="light" max={10}
                onChange={(lights) => set({ sunrise: { ...draft.sunrise!, lights } })} />
            </Field>
          </>
        ) : null}
        {errAt('sunrise')}
      </Section>

      <Section title="Snooze">
        <Level label="For" value={draft.snooze.minutes} min={1} max={30} format={minutes}
          onCommit={(n) => set({ snooze: { ...draft.snooze, minutes: n } })} />
        <Level label="At most" value={draft.snooze.max} min={0} max={10} format={(n) => (n ? `${n} time${n === 1 ? '' : 's'}` : 'never')}
          onCommit={(n) => set({ snooze: { ...draft.snooze, max: n } })} />
        {errAt('snooze')}
      </Section>

      <Section title="When dismissed" hint={'"Good morning", then the rest in this order.'}>
        <Field label="Lights on">
          <EntityChips label="Lights on" value={draft.dismiss.lights} entities={entities} domain="light" max={10}
            onChange={(lights) => set({ dismiss: { ...draft.dismiss, lights } })} />
        </Field>
        <Field label="Say the weather">
          <EntityChips label="Weather" single value={draft.dismiss.weather ? [draft.dismiss.weather] : []} entities={entities} domain="weather" max={1}
            onChange={(w) => set({ dismiss: { ...draft.dismiss, weather: w[0] ?? null } })} />
        </Field>
        <Field label="Read calendars">
          <EntityChips label="Calendars" value={draft.dismiss.calendars} entities={entities} domain="calendar" max={5}
            onChange={(calendars) => set({ dismiss: { ...draft.dismiss, calendars } })} />
        </Field>
        <Field label="Then play">
          <PlaylistField label="Playlist when dismissed" placeholder="A playlist (optional)" media={media}
            value={draft.dismiss.playlist ?? ''} onChange={(v) => set({ dismiss: { ...draft.dismiss, playlist: v || null } })} />
        </Field>
        {errAt('dismiss')}
      </Section>

      <Section title="Skip on away days" hint="No ring on days you're away (trips and days off in Totem)."
        control={<Toggle label="Skip on away days" value={draft.skipAway} onChange={(on) => set({ skipAway: on })} />} />
      <Section title="Phone alert" hint="A time-sensitive push when it first rings, with Snooze and Dismiss."
        control={<Toggle label="Phone alert" value={draft.phoneAlert} onChange={(on) => { tap(); set({ phoneAlert: on }) }} />} />
    </View>
  )
}

const f = StyleSheet.create({
  days: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  day: {
    flex: 1, height: 44, maxWidth: 52, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg,
  },
  dayOn: { borderColor: colors.accent, backgroundColor: alpha(colors.accent, 0.18) },
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  preset: { minHeight: 44, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: colors.line, justifyContent: 'center' },
  presetOn: { borderColor: colors.accent, backgroundColor: alpha(colors.accent, 0.14) },
  more: { borderTopWidth: 1, borderTopColor: colors.line },
  moreHead: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingTop: 10 },
  sec: { gap: 10, paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  secHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, maxWidth: '100%', paddingHorizontal: 12, borderRadius: 999,
    backgroundColor: alpha(colors.accent, 0.14),
  },
  addChip: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.line, borderStyle: 'dashed' },
})
