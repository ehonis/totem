import { useEffect, useRef, useState } from 'react'
import IconPlayerPlayFilled from '@tabler/icons-react/dist/esm/icons/IconPlayerPlayFilled.mjs'
import { TI } from '../../chat/ui'
import { clock, videoEmbedUrl, videoThumb, worthFromLabel } from '../model'
import type { BodyProps } from './index'

const PLAYER_ORIGINS = new Set(['https://www.youtube-nocookie.com', 'https://www.youtube.com'])

/**
 * A video: thumbnail, its summary and where it is worth watching from; a tap plays
 * it in place (the privacy-enhanced embed, from that point). Past half is read from
 * the player's own progress messages (enablejsapi), never a guess. It stops when its
 * card leaves the stage, where he could not reach it, and picks up from there, or from
 * the start again once it has played to its end.
 */
export default function VideoBody({ card, active, covered, onOpened, onWatchedHalf }: BodyProps) {
  // The player's address, settled when he presses Play: a new one loads the video again, and the card changes under it as he likes it or passes half.
  const [playing, setPlaying] = useState<string | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const halfSent = useRef(false)
  /** Where the player has got to; null before it starts and once it has ended. */
  const place = useRef<number | null>(null)
  const embed = videoEmbedUrl(card.data)
  const thumb = videoThumb(card.data)
  const worth = worthFromLabel(card.data)

  useEffect(() => { if (!active || covered) setPlaying(null) }, [active, covered])
  useEffect(() => {
    if (!playing) return
    const listen = () => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: card.id }), '*')
    const onMessage = (e: MessageEvent) => {
      if (!PLAYER_ORIGINS.has(e.origin) || e.source !== frame.current?.contentWindow) return
      let msg: any
      try { msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data } catch { return }
      const info = msg?.info
      const duration = Number(info?.duration) || Number(card.data.durationSec) || 0
      const at = Number(info?.currentTime)
      if (at > 0) place.current = duration > 0 && at >= duration - 1 ? null : at
      if (!halfSent.current && duration > 0 && Number.isFinite(at) && at >= duration / 2) {
        halfSent.current = true
        onWatchedHalf(card)
      }
    }
    window.addEventListener('message', onMessage)
    const timer = window.setInterval(listen, 2000)
    return () => { window.removeEventListener('message', onMessage); window.clearInterval(timer) }
  }, [playing, card, onWatchedHalf])

  return (
    <>
      {playing ? (
        <div className="feed-player">
          <iframe
            ref={frame}
            src={`${playing}&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`}
            title={card.title || 'Video'}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      ) : (
        <button
          type="button"
          className="feed-thumb"
          disabled={!embed}
          aria-label={`Play ${card.title || 'video'}`}
          onClick={() => { setPlaying(videoEmbedUrl({ ...card.data, worthFrom: place.current ?? card.data.worthFrom })); onOpened(card) }}
          style={thumb ? { backgroundImage: `url(${thumb})` } : undefined}
        >
          <span className="feed-play"><TI icon={IconPlayerPlayFilled} size={20} /></span>
          {card.data.durationSec ? <span className="feed-dur">{clock(card.data.durationSec)}</span> : null}
        </button>
      )}
      {card.title && <div className="feed-title">{card.title}</div>}
      {card.summary && <p className="feed-sum">{card.summary}</p>}
      {worth && <p className="feed-worth">{worth}</p>}
    </>
  )
}
