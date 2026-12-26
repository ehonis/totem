// Next alarm, now playing and device health (web/src/home/Panels.tsx). The next
// alarm opens the alarms page (features/home/alarms).
import React, { memo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { alpha, colors } from '../../theme'
import { Hi } from '../../lib/icons'
import { callHomeService } from '../../lib/home/api'
import { brownNoiseCalls, combine, isActive, isPlaying, optimisticEntity, optimisticMedia, nextAlarmWords, sourceLabel, type RoomSpeaker } from '../../lib/home/state'
import type { AlarmSummary, HomeHealth, HomeMedia } from '../../lib/home/types'
import { T } from '../../ui/Text'
import { Btn, IconBtn, Press } from '../../ui/kit'
import { homeStore } from './store'
import Level from './Level'
import { openAlarms } from './alarms/AlarmsScreen'
import { BellIcon, ChevronRightIcon, CardHead, Fold, HmCard, MusicalNoteIcon, PauseIcon, PlayIcon, SpeakerWaveIcon, SpeakerXMarkIcon, st as kit } from './parts'

const deviceZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return null } }

export function NextAlarm({ alarm }: { alarm: AlarmSummary | null }) {
  // On Home Assistant's clock, as the Alarms page shows it, with its zone named when this phone is in another.
  const next = alarm ? nextAlarmWords(alarm, new Date(), deviceZone()) : null
  const words = alarm && next ? `${next.when}${alarm.label ? `, ${alarm.label}` : ''}${next.note ? `. ${next.note}` : ''}` : 'None set'
  return (
    <Press haptic onPress={() => openAlarms()} style={[kit.card, p.alarm]} accessibilityRole="button" accessibilityLabel={`Next alarm: ${words}`} accessibilityHint="Opens Alarms">
      <View style={p.alarmIcon}><Hi icon={BellIcon} size={22} color={colors.amber} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {alarm
          ? <><T size={20} weight={700} style={{ fontVariant: ['tabular-nums'] }}>{next?.when}</T><T size={13} muted numberOfLines={1}>Next alarm{alarm.label ? ` · ${alarm.label}` : ''}</T>{next?.note ? <T size={12} muted numberOfLines={1}>{next.note}</T> : null}</>
          : <T size={17} weight={600} muted>No alarm set</T>}
      </View>
      <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
    </Press>
  )
}

const Speaker = memo(function Speaker({ media, name, disabled }: { media: HomeMedia; name: string; disabled: boolean }) {
  const [starting, setStarting] = useState(false)
  const playing = isPlaying(media)
  const label = sourceLabel(media)
  const call = (service: string, data?: Record<string, unknown>) =>
    () => callHomeService({ domain: 'media_player', service, target: { entity_id: media.id }, ...(data ? { data } : {}) })

  const playPause = () => {
    const next = playing ? 'paused' : 'playing'
    void homeStore.change(
      (s) => combine(s, (st) => optimisticMedia(st, media.id, { state: next }), (st) => optimisticEntity(st, media.id, { state: next })),
      call(playing ? 'media_pause' : 'media_play'),
      `Couldn't ${playing ? 'pause' : 'play'} ${name}`,
    )
  }
  const mute = () => void homeStore.change(
    (s) => optimisticMedia(s, media.id, { muted: !media.muted }),
    call('volume_mute', { is_volume_muted: !media.muted }),
    `Couldn't ${media.muted ? 'unmute' : 'mute'} ${name}`,
  )
  const volume = (pct: number) => void homeStore.change(
    (s) => optimisticMedia(s, media.id, { volume: pct / 100 }),
    call('volume_set', { volume_level: pct / 100 }),
    `Couldn't change ${name}'s volume`,
  )
  const brown = async () => {
    setStarting(true)
    await homeStore.change(
      (s) => optimisticMedia(s, media.id, { state: 'playing', title: 'Brown noise', artist: undefined, source: 'local' }),
      // The file must start; repeat is best effort, as in totem-home's script (it then plays once).
      async () => {
        const [play, ...after] = brownNoiseCalls(media)
        const result = await call(play.service, play.data)()
        for (const c of after) await call(c.service, c.data)().catch(() => {})
        return result
      },
      `Couldn't start brown noise on ${name}`,
    )
    setStarting(false)
  }

  return (
    <View style={[p.speaker, playing && p.speakerOn]}>
      <View style={p.speakerHead}>
        <T size={15} weight={600} numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>{name}</T>
        {label ? <View style={[p.badge, media.source === 'spotify' && p.spotify]}><T size={11.5} weight={600} color={media.source === 'spotify' ? colors.green : colors.muted}>{label}</T></View> : null}
      </View>
      <View style={p.track}>
        <View style={p.art}><Hi icon={MusicalNoteIcon} size={22} color={playing ? colors.accent : colors.muted} /></View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          {isActive(media) && media.title
            ? <><T size={15} weight={600} numberOfLines={1}>{media.title}</T>{media.artist ? <T size={13} muted numberOfLines={1}>{media.artist}</T> : null}</>
            : <T size={13} muted>{media.state === 'off' ? 'Turned off' : 'Nothing playing'}</T>}
        </View>
        <IconBtn
          icon={playing ? PauseIcon : PlayIcon} size={22} box={48} bordered color={colors.text}
          onPress={playPause} disabled={disabled || !isActive(media)} label={playing ? 'Pause' : 'Play'}
        />
      </View>
      <View style={p.foot}>
        <IconBtn
          icon={media.muted ? SpeakerXMarkIcon : SpeakerWaveIcon} size={18} box={44} color={media.muted ? colors.amber : colors.muted}
          onPress={mute} disabled={disabled} label={media.muted ? 'Unmute' : 'Mute'}
        />
        <View style={{ flex: 1 }}>
          <Level label="Volume" min={0} max={100} value={Math.round((media.volume ?? 0) * 100)} disabled={disabled} format={(v) => `${v}%`} onCommit={volume} />
        </View>
      </View>
      <Btn
        title={starting ? 'Starting…' : label === 'Brown noise' ? 'Restart brown noise' : 'Play brown noise'}
        onPress={() => void brown()} disabled={disabled || starting} style={{ minHeight: 44 }}
      />
    </View>
  )
})

/** The speakers Home Assistant can't reach, in one row: nothing on them can be used, so only their names are kept. */
function OfflineSpeakers({ speakers }: { speakers: RoomSpeaker[] }) {
  const [open, setOpen] = useState(false)
  return (
    <View>
      <Fold title={`${speakers.length} offline`} open={open} onPress={() => setOpen(!open)} />
      {open ? <View style={{ gap: 8, paddingBottom: 4 }}>{speakers.map((s) => <T key={s.media.id} size={14} muted lineHeight={20}>{s.name}</T>)}</View> : null}
    </View>
  )
}

export function NowPlaying({ speakers, offline, disabled }: { speakers: RoomSpeaker[]; offline: RoomSpeaker[]; disabled: boolean }) {
  if (!speakers.length && !offline.length) return null
  return (
    <HmCard label="Now playing">
      <CardHead title="Now playing" />
      {speakers.map(({ media, name }) => <Speaker key={media.id} media={media} name={name} disabled={disabled} />)}
      {offline.length > 0 && <OfflineSpeakers speakers={offline} />}
    </HmCard>
  )
}

const HEALTH_ROWS: { key: keyof HomeHealth; name: string }[] = [
  { key: 'ha', name: 'Home Assistant' },
  { key: 'satellite', name: 'Voice satellite' },
  { key: 'speaker', name: 'Speaker' },
]

export function Health({ health, version }: { health: HomeHealth | null; version: string | null }) {
  return (
    <HmCard label="Devices" style={{ gap: 6 }}>
      <CardHead title="Devices" />
      {HEALTH_ROWS.map(({ key, name }) => {
        const h = health?.[key]
        const tone = !h ? colors.muted : h.ok ? colors.green : colors.red
        const detail = key === 'ha' && h?.ok && version && !h.detail.includes(version) ? `${h.detail} · ${version}` : h?.detail
        return (
          <View key={key} style={p.health} accessible accessibilityLabel={`${name}: ${h ? (h.ok ? 'working' : 'not working') : 'unknown'}. ${detail || ''}`}>
            <View style={[p.dot, { backgroundColor: tone }]} />
            {/* The detail under the name, wrapping: beside it, a phone cut "Connected to Home Assistant" short. */}
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <T size={15} weight={600}>{name}</T>
              <T size={13} muted lineHeight={18}>{detail || 'Waiting for Home Assistant'}</T>
            </View>
          </View>
        )
      })}
    </HmCard>
  )
}

const p = StyleSheet.create({
  alarm: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  alarmIcon: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.amber, 0.14) },
  speaker: { gap: 10, padding: 12, borderRadius: 14, backgroundColor: colors.bg3, borderWidth: 1, borderColor: colors.line },
  speakerOn: { borderColor: alpha(colors.accent, 0.45) },
  speakerHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.bg2 },
  spotify: { backgroundColor: alpha(colors.green, 0.14) },
  track: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  art: { width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg2 },
  foot: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  health: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
})
