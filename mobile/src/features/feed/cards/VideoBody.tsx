import React, { useEffect, useState } from 'react'
import { ImageBackground, Pressable, View } from 'react-native'
import IconPlayerPlayFilled from '@tabler/icons-react-native/dist/esm/icons/IconPlayerPlayFilled.mjs'
import { clock, videoEmbedUrl, videoThumb, worthFromLabel } from '../../../lib/feed/model'
import { colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { feedStyles as fs } from '../styles'
import { videoAt, videoStart } from '../videoPlace'
import VideoPlayer from './VideoPlayer'
import type { BodyProps } from './index'

/**
 * A video: thumbnail, its summary and where it is worth watching from; a tap plays
 * it in place from that point. It stops when he leaves the card or something covers it,
 * and Play goes on from there (videoPlace.ts), or from the start once it has ended.
 */
export default function VideoBody({ card, active, covered, onOpened, onWatchedHalf, onMenu }: BodyProps) {
  // The player's address, settled when he presses Play: the card changes under it as he likes it or passes half.
  const [playing, setPlaying] = useState<string | null>(null)
  const thumb = videoThumb(card.data)
  const worth = worthFromLabel(card.data)
  useEffect(() => { if (!active || covered) setPlaying(null) }, [active, covered])

  return (
    <>
      {playing ? (
        <View style={fs.player}><VideoPlayer uri={playing} title={card.title || 'Video'} onAt={(at, duration) => { if (videoAt(card, at, duration)) onWatchedHalf(card) }} /></View>
      ) : (
        <Pressable disabled={!videoEmbedUrl(card.data)} onPress={() => { setPlaying(videoStart(card)); onOpened(card) }} onLongPress={onMenu} delayLongPress={450} accessibilityRole="button" accessibilityLabel={`Play ${card.title || 'video'}`}>
          <ImageBackground source={thumb ? { uri: thumb } : undefined} style={fs.thumb} imageStyle={{ borderRadius: 14 }}>
            <View style={fs.play}><IconPlayerPlayFilled size={24} color={colors.bg} /></View>
            {card.data.durationSec ? <View style={fs.dur}><T size={13} color={colors.text}>{clock(card.data.durationSec)}</T></View> : null}
          </ImageBackground>
        </Pressable>
      )}
      {card.title ? <T style={fs.title}>{card.title}</T> : null}
      {card.summary ? <T style={fs.sum}>{card.summary}</T> : null}
      {worth ? <T style={fs.worth}>{worth}</T> : null}
    </>
  )
}
