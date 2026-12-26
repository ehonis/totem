import React, { useMemo, useState } from 'react'
import IconShirt from '@tabler/icons-react-native/dist/esm/icons/IconShirt.mjs'
import IconMountain from '@tabler/icons-react-native/dist/esm/icons/IconMountain.mjs'
import IconBackpack from '@tabler/icons-react-native/dist/esm/icons/IconBackpack.mjs'
import IconBike from '@tabler/icons-react-native/dist/esm/icons/IconBike.mjs'
import IconRun from '@tabler/icons-react-native/dist/esm/icons/IconRun.mjs'
import IconMusic from '@tabler/icons-react-native/dist/esm/icons/IconMusic.mjs'
import IconPalette from '@tabler/icons-react-native/dist/esm/icons/IconPalette.mjs'
import IconCompass from '@tabler/icons-react-native/dist/esm/icons/IconCompass.mjs'
import IconFlask from '@tabler/icons-react-native/dist/esm/icons/IconFlask.mjs'
import IconSun from '@tabler/icons-react-native/dist/esm/icons/IconSun.mjs'
import IconBuildingArch from '@tabler/icons-react-native/dist/esm/icons/IconBuildingArch.mjs'
import IconLanguage from '@tabler/icons-react-native/dist/esm/icons/IconLanguage.mjs'
import IconWorld from '@tabler/icons-react-native/dist/esm/icons/IconWorld.mjs'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import { Linking, Pressable, StyleSheet, View } from 'react-native'
import { authHeaders } from '../../../lib/api'
import { bridgeUrl } from '../../../lib/connection'
import type { RoundupLine } from '../../../lib/feed/types'
import { colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { feedStyles as fs } from '../styles'
import type { BodyProps } from './index'

const TOPIC_ICONS = new Map([
  ['shirt', IconShirt], ['mountain', IconMountain], ['backpack', IconBackpack], ['bike', IconBike],
  ['run', IconRun], ['music', IconMusic], ['palette', IconPalette], ['compass', IconCompass],
  ['flask', IconFlask], ['sun', IconSun], ['architecture', IconBuildingArch], ['language', IconLanguage],
])

/** The news roundup: one line a story, its outlet beside it when the desk names one. A tap opens the story. */
export default function RoundupBody({ card, onOpened, onMenu }: BodyProps) {
  const TopicIcon = TOPIC_ICONS.get(card.data.icon) || (card.source?.id === 'good' ? IconSun : IconWorld)
  const label = card.data.label || card.source?.label || 'News'
  const lines: RoundupLine[] = Array.isArray(card.data.lines) ? card.data.lines : []
  const [failed, setFailed] = useState(false)
  const brief = card.summary || (card.summarizing ? 'Summarizing…' : null)
  const outlets = lines.some((l) => l.outlet)
  // Kept between renders: a new object has the picture fetched again.
  const source = useMemo(() => ({ uri: bridgeUrl('/api/feed/cards/' + encodeURIComponent(card.id) + '/cover'), headers: authHeaders() }), [card.id])
  const showPhoto = card.data.coverItem && !failed
  return (
    <>
      {showPhoto ? (
        <View style={fs.cover} pointerEvents="none">
          <Image
            source={source}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            onError={() => setFailed(true)}
          />
          <LinearGradient colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.7)']} style={{ height: 90 }} />
          <View style={fs.coverHeading}>
            <View style={[fs.topicIcon, fs.coverIcon]}><TopicIcon size={22} color={colors.white} strokeWidth={1.75} /></View>
            <View style={{ flex: 1 }}>
              {card.data.discovery ? <T style={fs.coverDiscovery}>Discovery</T> : null}
              <T style={fs.coverTitle} accessibilityRole="header">{label}</T>
            </View>
          </View>
        </View>
      ) : (
        <View style={fs.meta}>
          <View style={fs.topicIcon}><TopicIcon size={19} color={colors.accent2} strokeWidth={1.75} /></View>
          <T style={fs.topicName} accessibilityRole="header">{label}</T>
          {card.data.discovery ? <T style={fs.tag}>Discovery</T> : null}
        </View>
      )}
      {brief ? (
        <View style={fs.briefDivider}>
          <T style={[fs.briefText, card.summarizing && fs.briefPending]}>{brief}</T>
        </View>
      ) : null}
      {lines.map((l, i) => {
        const link = l.url && /^https?:\/\//i.test(l.url) ? l.url : null
        return (
          <Pressable
            key={l.itemId}
            disabled={!link}
            onPress={() => { if (link) { onOpened(card); void Linking.openURL(link) } }}
            onLongPress={onMenu}
            delayLongPress={450}
            style={[fs.line, i === 0 && fs.roundupFirst]}
            accessibilityRole={link ? 'link' : undefined}
          >
            {outlets && <T style={fs.outlet}>{l.outlet || '·'}</T>}
            <T style={fs.lineText}>{l.title}</T>
          </Pressable>
        )
      })}
    </>
  )
}
