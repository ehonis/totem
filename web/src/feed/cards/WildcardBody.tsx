import IconArrowsShuffle from '@tabler/icons-react/dist/esm/icons/IconArrowsShuffle.mjs'
import { TI } from '../../chat/ui'
import { WILDCARD_LABEL, WILDCARD_NOTE, drawnType } from '../extras/model'
import type { BodyProps } from './index'
import PostBody from './PostBody'
import ReadBody from './ReadBody'
import VideoBody from './VideoBody'

const INNER = { read: ReadBody, video: VideoBody } as const

/** The edition's one off-topic card: labelled, then drawn as the card it wraps. */
export default function WildcardBody(props: BodyProps) {
  const Inner = INNER[drawnType(props.card) as keyof typeof INNER] || PostBody
  return (
    <>
      <div className="feed-wild"><TI icon={IconArrowsShuffle} size={13} /><b>{WILDCARD_LABEL}</b><span>· {WILDCARD_NOTE}</span></div>
      <Inner {...props} />
    </>
  )
}
