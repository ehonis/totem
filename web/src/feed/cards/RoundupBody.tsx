import { useState } from 'react'
import IconShirt from '@tabler/icons-react/dist/esm/icons/IconShirt.mjs'
import IconMountain from '@tabler/icons-react/dist/esm/icons/IconMountain.mjs'
import IconBackpack from '@tabler/icons-react/dist/esm/icons/IconBackpack.mjs'
import IconBike from '@tabler/icons-react/dist/esm/icons/IconBike.mjs'
import IconRun from '@tabler/icons-react/dist/esm/icons/IconRun.mjs'
import IconMusic from '@tabler/icons-react/dist/esm/icons/IconMusic.mjs'
import IconPalette from '@tabler/icons-react/dist/esm/icons/IconPalette.mjs'
import IconCompass from '@tabler/icons-react/dist/esm/icons/IconCompass.mjs'
import IconFlask from '@tabler/icons-react/dist/esm/icons/IconFlask.mjs'
import IconSun from '@tabler/icons-react/dist/esm/icons/IconSun.mjs'
import IconBuildingArch from '@tabler/icons-react/dist/esm/icons/IconBuildingArch.mjs'
import IconLanguage from '@tabler/icons-react/dist/esm/icons/IconLanguage.mjs'
import IconWorld from '@tabler/icons-react/dist/esm/icons/IconWorld.mjs'
import { TI } from '../../chat/ui'
import { useBridgeImage } from '../taste/useBridgeImage'
import type { RoundupLine } from '../types'
import type { BodyProps } from './index'

const TOPIC_ICONS = new Map([
  ['shirt', IconShirt], ['mountain', IconMountain], ['backpack', IconBackpack], ['bike', IconBike],
  ['run', IconRun], ['music', IconMusic], ['palette', IconPalette], ['compass', IconCompass],
  ['flask', IconFlask], ['sun', IconSun], ['architecture', IconBuildingArch], ['language', IconLanguage],
])

/** The news roundup: one line a story, its outlet beside it when the desk names one. A tap opens the story. */
export default function RoundupBody({ card, onOpened }: BodyProps) {
  const TopicIcon = TOPIC_ICONS.get(card.data.icon) || (card.source?.id === 'good' ? IconSun : IconWorld)
  const label = card.data.label || card.source?.label || 'News'
  const lines: RoundupLine[] = Array.isArray(card.data.lines) ? card.data.lines : []
  const image = useBridgeImage(card.data.coverItem ? '/api/feed/cards/' + encodeURIComponent(card.id) + '/cover' : null)
  const [failed, setFailed] = useState(false)
  const brief = card.summary || (card.summarizing ? 'Summarizing…' : null)
  const outlets = lines.some((l) => l.outlet)
  const showPhoto = card.data.coverItem && !image.failed && !failed
  return (
    <>
      {showPhoto ? (
        <header className="feed-cover">
          {image.url && <img alt="" src={image.url} loading="lazy" onError={() => setFailed(true)} />}
          <div className="feed-cover-heading">
            <span className="feed-topic-icon"><TI icon={TopicIcon} size={22} /></span>
            <div>
              {card.data.discovery && <span className="feed-cover-discovery">Discovery</span>}
              <h2>{label}</h2>
            </div>
          </div>
        </header>
      ) : (
        <div className="feed-meta">
          <span className="feed-topic-icon"><TI icon={TopicIcon} size={19} /></span>
          <h2 className="feed-topic-name">{label}</h2>
          {card.data.discovery && <span className="feed-tag">Discovery</span>}
        </div>
      )}
      {brief && <p className={card.summarizing ? 'feed-brief feed-pending' : 'feed-brief'}>{brief}</p>}
      <ul className="feed-lines">
        {lines.map((l) => (
          <li key={l.itemId}>
            {outlets && <b>{l.outlet || '·'}</b>}
            {l.url && /^https?:\/\//i.test(l.url)
              ? <a href={l.url} target="_blank" rel="noopener noreferrer" onClick={() => onOpened(card)}>{l.title}</a>
              : <span>{l.title}</span>}
          </li>
        ))}
      </ul>
    </>
  )
}
