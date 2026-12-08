// A playlist for an alarm (web/src/home/alarms/PlaylistField.tsx): a Music Assistant
// URI or name typed is taken as it is; words typed search Music Assistant's playlists
// (GET /api/home/music/search) and one is picked. "What's playing" searches for the
// speaker's current title: HA does not say which playlist a speaker plays.
import React, { useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { colors } from '../../../theme'
import { ApiError } from '../../../lib/api'
import { playlistOk, playlistQuery } from '../../../lib/home/alarms/model'
import type { PlaylistHit } from '../../../lib/home/alarms/types'
import { isPlaying } from '../../../lib/home/state'
import type { HomeMedia } from '../../../lib/home/types'
import { T } from '../../../ui/Text'
import { Press } from '../../../ui/kit'
import { FieldInput } from '../../productivity/SheetFrame'
import { searchPlaylists } from './api'

type Status = 'idle' | 'searching' | 'done' | 'off' | 'failed' | 'slow'

export default function PlaylistField({ value, onChange, label, placeholder, media }: {
  value: string; onChange: (value: string) => void; label: string; placeholder: string; media: HomeMedia[]
}) {
  const [query, setQuery] = useState<string | null>(null)
  const [hits, setHits] = useState<PlaylistHit[]>([])
  const [status, setStatus] = useState<Status>('idle')
  const [picked, setPicked] = useState<PlaylistHit | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    if (!query) { setHits([]); setStatus('idle'); return }
    const mine = ++seq.current
    setStatus('searching')
    const timer = setTimeout(() => {
      const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000))
      Promise.race([searchPlaylists(query), late]).then((out) => {
        if (mine !== seq.current) return
        setHits(out.playlists.filter((p) => playlistOk(p.uri)).slice(0, 8))
        setStatus('done')
      }, (e) => {
        if (mine !== seq.current) return
        setHits([])
        setStatus(e instanceof ApiError && e.status === 404 ? 'off' : e instanceof Error && e.message === 'timeout' ? 'slow' : 'failed')
      })
    }, 350)
    return () => clearTimeout(timer)
  }, [query])

  const playing = media.find((m) => isPlaying(m) && m.title)
  const note = status === 'searching' ? 'Searching Music Assistant…'
    : status === 'slow' ? 'Music Assistant didn\'t answer in time. A URI or name still works.'
    : status === 'off' ? 'Music Assistant isn\'t set up in Home Assistant, so nothing to search. A URI or name still works.'
      : status === 'failed' ? 'Couldn\'t search Music Assistant. A URI or name still works.'
        : status === 'done' && !hits.length ? `No playlists match “${query}”.` : null

  return (
    <View style={{ gap: 6 }}>
      <FieldInput
        value={value} placeholder={placeholder} autoCapitalize="none" autoCorrect={false} accessibilityLabel={label}
        onChangeText={(t) => { onChange(t); setPicked(null); setQuery(playlistQuery(t)) }}
      />
      <T size={11.5} muted lineHeight={17}>{picked && picked.uri === value ? picked.name : 'A Spotify URI, a playlist\'s name, or words to search Music Assistant.'}</T>
      {playing && !query ? (
        <Press haptic onPress={() => setQuery(playing.title!.slice(0, 100))} style={p.playing} accessibilityRole="button">
          <T size={13} muted numberOfLines={1}>Search by the playing track's name: {playing.title}</T>
        </Press>
      ) : null}
      {query ? (
        <View style={p.hits} accessibilityLabel={`Playlists for ${query}`}>
          {note ? <T size={13} muted lineHeight={18} style={{ padding: 12 }}>{note}</T> : null}
          {status === 'done' && hits.map((h, i) => (
            <Press key={h.uri} haptic onPress={() => { onChange(h.uri); setPicked(h); setQuery(null) }} style={[p.hit, i > 0 && p.rule]}
              accessibilityRole="button" accessibilityLabel={`${h.name}, ${h.uri}`}>
              <T size={15} weight={500} numberOfLines={1}>{h.name}</T>
              <T size={12} muted numberOfLines={1}>{h.uri}</T>
            </Press>
          ))}
        </View>
      ) : null}
    </View>
  )
}

const p = StyleSheet.create({
  playing: { alignSelf: 'flex-start', maxWidth: '100%', minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: colors.line },
  hits: { borderWidth: 1, borderColor: colors.line, borderRadius: 10, overflow: 'hidden' },
  hit: { minHeight: 52, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center', backgroundColor: colors.bg3 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
})
