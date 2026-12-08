// A playlist for an alarm: type a Music Assistant URI or a name (taken as it is), or
// type words and pick one of Music Assistant's playlists (GET /api/home/music/search).
// "Search by the playing track's name" searches for the speaker's current title: HA does not say which
// playlist a speaker plays, so its title is the best handle there is.
import React, { useEffect, useRef, useState } from 'react'
import { ApiError } from '../../api'
import { isPlaying } from '../state'
import type { HomeMedia } from '../types'
import { searchPlaylists } from './api'
import { playlistOk, playlistQuery } from './model'
import type { PlaylistHit } from './types'

type Status = 'idle' | 'searching' | 'done' | 'off' | 'failed' | 'slow'

export default function PlaylistField({ value, onChange, label, placeholder, media }: {
  value: string
  onChange: (value: string) => void
  label: string
  placeholder: string
  media: HomeMedia[]
}) {
  // What to search: the words typed, or what's playing when that was asked for.
  const [query, setQuery] = useState<string | null>(null)
  const [hits, setHits] = useState<PlaylistHit[]>([])
  const [status, setStatus] = useState<Status>('idle')
  const [picked, setPicked] = useState<PlaylistHit | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    if (!query) { setHits([]); setStatus('idle'); return }
    const mine = ++seq.current
    setStatus('searching')
    const timer = window.setTimeout(() => {
      // Music Assistant asks its providers; past 8 s say so rather than spin.
      const late = new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('timeout')), 8000))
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
    return () => window.clearTimeout(timer)
  }, [query])

  const playing = media.find((m) => isPlaying(m) && m.title)
  const pick = (hit: PlaylistHit) => { onChange(hit.uri); setPicked(hit); setQuery(null) }

  return (
    <div className="al-playlist">
      <input
        className="hm-input" value={value} placeholder={placeholder} aria-label={label} autoComplete="off" spellCheck={false}
        onChange={(e) => { onChange(e.target.value); setPicked(null); setQuery(playlistQuery(e.target.value)) }}
      />
      {picked && picked.uri === value
        ? <span className="hm-meta al-hint">{picked.name}</span>
        : <span className="hm-meta al-hint">A Spotify URI, a playlist's name, or words to search Music Assistant.</span>}
      {playing && !query && (
        <button type="button" className="pk-chip al-playing" onClick={() => setQuery(playing.title!.slice(0, 100))}>
          Search by the playing track's name: {playing.title}
        </button>
      )}
      {query && status !== 'done' && (
        <span className="hm-meta al-hint" role="status">
          {status === 'searching' ? 'Searching Music Assistant…'
            : status === 'off' ? 'Music Assistant isn\'t set up in Home Assistant, so there is nothing to search. A URI or name still works.'
              : status === 'slow' ? 'Music Assistant didn\'t answer in time. A URI or name still works.'
                : status === 'failed' ? 'Couldn\'t search Music Assistant. A URI or name still works.' : ''}
        </span>
      )}
      {query && status === 'done' && !hits.length && <span className="hm-meta al-hint" role="status">No playlists match “{query}”.</span>}
      {query && status === 'done' && hits.length > 0 && (
        <div className="al-hits" role="listbox" aria-label={`Playlists for ${query}`}>
          {hits.map((h) => (
            <button key={h.uri} type="button" role="option" aria-selected={h.uri === value} className="al-hit" onClick={() => pick(h)}>
              <span className="hm-name">{h.name}</span>
              <span className="hm-meta">{h.uri}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
