// The right-hand column: next alarm, now playing, and device health.
import React, { memo, useState } from 'react'
import { Hi } from '../icons'
import { callHomeService } from './api'
import { BellIcon, ChevronRightIcon, Level, MicrophoneIcon, MusicalNoteIcon, PauseIcon, PlayIcon, SpeakerWaveIcon, SpeakerXMarkIcon } from './controls'
import { brownNoiseCalls, combine, isActive, isPlaying, optimisticEntity, optimisticMedia, nextAlarmWords, sourceLabel } from './state'
import type { AlarmSummary, HomeHealth, HomeMedia } from './types'
import type { HomeControl } from './useHome'

const deviceZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return null } }

export function NextAlarm({ alarm, onOpen }: { alarm: AlarmSummary | null; onOpen: () => void }) {
  // On Home Assistant's clock, as the Alarms page shows it, with its zone named when this device is in another.
  const words = alarm ? nextAlarmWords(alarm, new Date(), deviceZone()) : null
  return (
    <section className="pk-card hm-card hm-alarm" aria-label="Next alarm">
      <span className="hm-alarm-icon" aria-hidden><Hi icon={BellIcon} size={22} /></span>
      <div className="hm-alarm-text">
        <span className="hm-eyebrow">Next alarm</span>
        {alarm
          ? <><strong className="hm-alarm-when">{words?.when}</strong>{alarm.label && <span className="hm-meta">{alarm.label}</span>}{words?.note && <span className="hm-meta hm-alarm-zone">{words.note}</span>}</>
          : <strong className="hm-alarm-when hm-quiet">None set</strong>}
      </div>
      <button type="button" className="pk-btn pk-compact" onClick={onOpen}>Alarms <Hi icon={ChevronRightIcon} size={14} /></button>
    </section>
  )
}

const Speaker = memo(function Speaker({ media, change, disabled }: { media: HomeMedia; change: HomeControl['change']; disabled: boolean }) {
  const [starting, setStarting] = useState(false)
  const offline = media.state === 'unavailable' || media.state === 'off'
  const off = disabled || media.state === 'unavailable'
  const playing = isPlaying(media)
  const label = sourceLabel(media)
  const call = (service: string, data?: Record<string, unknown>) =>
    () => callHomeService({ domain: 'media_player', service, target: { entity_id: media.id }, ...(data ? { data } : {}) })

  const playPause = () => {
    const next = playing ? 'paused' : 'playing'
    void change(
      (s) => combine(s, (st) => optimisticMedia(st, media.id, { state: next }), (st) => optimisticEntity(st, media.id, { state: next })),
      call(playing ? 'media_pause' : 'media_play'),
      `Couldn't ${playing ? 'pause' : 'play'} ${media.name}`,
    )
  }
  const mute = () => void change(
    (s) => optimisticMedia(s, media.id, { muted: !media.muted }),
    call('volume_mute', { is_volume_muted: !media.muted }),
    `Couldn't ${media.muted ? 'unmute' : 'mute'} ${media.name}`,
  )
  const volume = (pct: number) => void change(
    (s) => optimisticMedia(s, media.id, { volume: pct / 100 }),
    call('volume_set', { volume_level: pct / 100 }),
    `Couldn't change ${media.name}'s volume`,
  )
  const brown = async () => {
    setStarting(true)
    await change(
      (s) => optimisticMedia(s, media.id, { state: 'playing', title: 'Brown noise', artist: undefined, source: 'local' }),
      // The file must start; repeat is best effort, as in totem-home's script (it then plays once).
      async () => {
        const [play, ...after] = brownNoiseCalls(media)
        const result = await call(play.service, play.data)()
        for (const c of after) await call(c.service, c.data)().catch(() => {})
        return result
      },
      `Couldn't start brown noise on ${media.name}`,
    )
    setStarting(false)
  }

  return (
    <div className={`hm-speaker${playing ? ' playing' : ''}`}>
      <div className="hm-speaker-head">
        <span className="hm-name">{media.name}</span>
        {label && <span className={`hm-badge${media.source === 'spotify' ? ' spotify' : ''}`}>{label}</span>}
      </div>
      <div className="hm-track">
        <span className="hm-art" aria-hidden><Hi icon={MusicalNoteIcon} size={22} /></span>
        <span className="hm-track-text">
          {isActive(media) && media.title
            ? <><strong>{media.title}</strong>{media.artist && <span className="hm-meta">{media.artist}</span>}</>
            : <span className="hm-meta">{offline ? 'Speaker offline' : 'Nothing playing'}</span>}
        </span>
        <button
          type="button" className="pk-icon-btn hm-play" onClick={playPause} disabled={off || !isActive(media)}
          aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'}
        >
          <Hi icon={playing ? PauseIcon : PlayIcon} size={22} />
        </button>
      </div>
      <div className="hm-speaker-foot">
        <button
          type="button" className="pk-icon-btn pk-compact pk-ghost" onClick={mute} disabled={off}
          aria-label={media.muted ? 'Unmute' : 'Mute'} aria-pressed={Boolean(media.muted)} title={media.muted ? 'Unmute' : 'Mute'}
        >
          <Hi icon={media.muted ? SpeakerXMarkIcon : SpeakerWaveIcon} size={16} />
        </button>
        <Level
          className="hm-volume" label="Volume" min={0} max={100} value={Math.round((media.volume ?? 0) * 100)} disabled={off}
          format={(v) => `${v}%`} onCommit={volume}
        />
      </div>
      <button type="button" className="pk-btn pk-compact hm-brown" onClick={() => void brown()} disabled={off || starting}>
        {starting ? 'Starting…' : label === 'Brown noise' ? 'Restart brown noise' : 'Play brown noise'}
      </button>
    </div>
  )
})

export function NowPlaying({ media, change, disabled }: { media: HomeMedia[]; change: HomeControl['change']; disabled: boolean }) {
  if (!media.length) return null
  return (
    <section className="pk-card hm-card hm-playing" aria-label="Now playing">
      <div className="hm-card-head"><h2 className="hm-h">Now playing</h2></div>
      <div className="hm-speakers">
        {media.map((m) => <Speaker key={m.id} media={m} change={change} disabled={disabled} />)}
      </div>
    </section>
  )
}

const HEALTH_ROWS: { key: keyof HomeHealth; name: string }[] = [
  { key: 'ha', name: 'Home Assistant' },
  { key: 'satellite', name: 'Voice satellite' },
  { key: 'speaker', name: 'Speaker' },
]

export function Health({ health, version, onVoiceTest }: { health: HomeHealth | null; version: string | null; onVoiceTest?: () => void }) {
  return (
    <section className="pk-card hm-card hm-health-card" aria-label="Device health">
      <div className="hm-card-head">
        <h2 className="hm-h">Devices</h2>
        {onVoiceTest && (
          <button type="button" className="pk-btn pk-compact hm-voice-test" onClick={onVoiceTest} title="Talk to the house through Home Assistant's voice pipeline, as the Voice PE will">
            <Hi icon={MicrophoneIcon} size={15} /> Voice test
          </button>
        )}
      </div>
      <ul className="hm-health">
        {HEALTH_ROWS.map(({ key, name }) => {
          const h = health?.[key]
          const tone = !h ? 'unknown' : h.ok ? 'ok' : 'bad'
          const detail = key === 'ha' && h?.ok && version && !h.detail.includes(version) ? `${h.detail} · ${version}` : h?.detail
          return (
            <li key={key} className={`hm-health-row ${tone}`}>
              <span className="pk-dot" aria-hidden />
              <span className="hm-name">{name}</span>
              <span className="hm-meta" title={detail}>{detail || 'Waiting for Home Assistant'}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
