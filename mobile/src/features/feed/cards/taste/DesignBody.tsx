import React, { useMemo, useState } from 'react'
import { Linking, Pressable, View } from 'react-native'
import type { GestureResponderEvent } from 'react-native'
import { Image } from 'expo-image'
import IconThumbUp from '@tabler/icons-react-native/dist/esm/icons/IconThumbUp.mjs'
import IconThumbUpFilled from '@tabler/icons-react-native/dist/esm/icons/IconThumbUpFilled.mjs'
import IconThumbDown from '@tabler/icons-react-native/dist/esm/icons/IconThumbDown.mjs'
import IconThumbDownFilled from '@tabler/icons-react-native/dist/esm/icons/IconThumbDownFilled.mjs'
import IconNote from '@tabler/icons-react-native/dist/esm/icons/IconNote.mjs'
import IconWand from '@tabler/icons-react-native/dist/esm/icons/IconWand.mjs'
import IconExternalLink from '@tabler/icons-react-native/dist/esm/icons/IconExternalLink.mjs'
import { authHeaders } from '../../../../lib/api'
import { bridgeUrl } from '../../../../lib/connection'
import { MAX_REGIONS, aspectOf, cleanNote, originLabel, regionAt, tasteOf } from '../../../../lib/feed/taste/model'
import type { DesignData } from '../../../../lib/feed/types'
import { colors } from '../../../../theme'
import { T } from '../../../../ui/Text'
import { feedStyles as fs } from '../../styles'
import type { BodyProps } from '../index'
import NoteBox from './NoteBox'
import { tasteStyles as ts } from './styles'

/**
 * Where on the picture a press landed. On iOS `locationX` is measured from the
 * view touched, which is the frame itself since nothing inside takes touches; on
 * the web export the press is a plain click with no `locationX`, so it is read
 * against the frame's own box.
 */
function tapAt(e: GestureResponderEvent, size: { width: number; height: number }) {
  const n = e.nativeEvent as GestureResponderEvent['nativeEvent'] & { clientX?: number; clientY?: number }
  const frame = e.currentTarget as unknown as { getBoundingClientRect?: () => { left: number; top: number; width: number; height: number } }
  if (typeof frame?.getBoundingClientRect === 'function' && typeof n.clientX === 'number' && typeof n.clientY === 'number') {
    return regionAt(n.clientX, n.clientY, frame.getBoundingClientRect())
  }
  return regionAt(n.locationX, n.locationY, { left: 0, top: 0, ...size })
}

/**
 * A design to rate (the web's DesignBody): a real example, or a variation Totem
 * made (always labelled). Thumbs, a note, or a tap on the picture to point at a spot.
 */
export default function DesignBody({ card, onTaste }: BodyProps) {
  const d = card.data as DesignData
  const taste = tasteOf(card)
  const [size, setSize] = useState({ width: 0, height: 0 })
  // Kept between renders: a new object has the picture fetched again.
  const source = useMemo(() => (d.image ? { uri: bridgeUrl(d.image), headers: authHeaders() } : null), [d.image])
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null)
  const [noting, setNoting] = useState(false)
  const [picture, setPicture] = useState<'loading' | 'ready' | 'failed'>(d.image ? 'loading' : 'failed')
  const ready = picture === 'ready'
  const generated = d.origin === 'generated'
  const full = taste.regions.length >= MAX_REGIONS
  // Rejects when the save fails, which the screen has already shown: a tap lets it go.
  const rate = (kind: 'verdict' | 'note' | 'region', value: unknown) => Promise.resolve(onTaste?.(card, kind, value))
  const page = d.pageUrl && /^https?:\/\//i.test(d.pageUrl) ? d.pageUrl : null
  return (
    <View style={ts.wrap}>
      <View style={ts.origin}>
        <View style={[ts.badge, generated && ts.badgeGen]}>
          {generated ? <IconWand size={13} color={colors.text} strokeWidth={1.75} /> : null}
          <T style={ts.badgeText}>{originLabel('design', d)}</T>
        </View>
        {generated && d.changed ? <T style={ts.muted}>Changed: {d.changed}</T> : null}
      </View>
      {d.title ? <T style={[fs.title, { marginBottom: 0 }]}>{d.title}</T> : null}
      <Pressable
        style={[ts.pic, { aspectRatio: 1 / aspectOf(d) }]}
        disabled={full || !ready}
        onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
        onPress={(e) => {
          const at = tapAt(e, size)
          if (at) setSpot(at)
        }}
        accessibilityRole="imagebutton"
        accessibilityLabel={picture === 'failed' ? 'The picture could not be loaded' : full || !ready ? 'Picture of the design' : 'Tap a spot on the design to say something about it'}
      >
        {d.image ? (
          <View pointerEvents="none" style={{ width: '100%', height: '100%' }}>
            <Image source={source} style={{ width: '100%', height: '100%' }} contentFit={d.width && d.height ? 'cover' : 'contain'} contentPosition="top" accessibilityIgnoresInvertColors
              onLoad={() => setPicture('ready')} onError={() => setPicture('failed')} />
          </View>
        ) : null}
        {picture === 'failed' ? <View pointerEvents="none" style={ts.picFailed}><T style={ts.muted}>Picture unavailable</T></View> : null}
        {taste.regions.map((r, i) => (
          <View key={i} pointerEvents="none" style={[ts.pin, { left: `${r.x * 100}%`, top: `${r.y * 100}%` }]}><T style={ts.pinText}>{i + 1}</T></View>
        ))}
        {spot ? <View pointerEvents="none" style={[ts.pin, ts.pinNew, { left: `${spot.x * 100}%`, top: `${spot.y * 100}%` }]}><T style={ts.pinText}>{taste.regions.length + 1}</T></View> : null}
      </Pressable>
      {d.notice ? <T style={ts.notice}>Look at: {d.notice}</T> : null}
      {ready ? <T style={ts.tip}>{full ? 'Eight spots marked.' : 'Tap the picture to point at a spot.'}</T> : null}
      {spot ? (
        <NoteBox initial="" placeholder="What about this spot? (optional)" onSave={async (t) => { await rate('region', { ...spot, note: cleanNote(t) }) }} onClose={() => setSpot(null)} />
      ) : null}
      {taste.regions.map((r, i) => (r.note ? <T key={i} style={ts.spot}>{i + 1}. {r.note}</T> : null))}
      {noting ? <NoteBox initial={taste.note || ''} placeholder="What do you think of it?" onSave={(t) => rate('note', cleanNote(t))} onClose={() => setNoting(false)} /> : null}
      {!noting && taste.note ? <T style={ts.said}>“{taste.note}”</T> : null}
      <View style={ts.acts}>
        <Pressable style={ts.act} onPress={() => { rate('verdict', taste.verdict === 'up' ? null : 'up').catch(() => {}) }} accessibilityRole="button" accessibilityState={{ selected: taste.verdict === 'up' }} accessibilityLabel="I like this design">
          {taste.verdict === 'up' ? <IconThumbUpFilled size={17} color={colors.accent2} /> : <IconThumbUp size={17} color={colors.muted} strokeWidth={1.75} />}
        </Pressable>
        <Pressable style={ts.act} onPress={() => { rate('verdict', taste.verdict === 'down' ? null : 'down').catch(() => {}) }} accessibilityRole="button" accessibilityState={{ selected: taste.verdict === 'down' }} accessibilityLabel="I don't like this design">
          {taste.verdict === 'down' ? <IconThumbDownFilled size={17} color={colors.accent2} /> : <IconThumbDown size={17} color={colors.muted} strokeWidth={1.75} />}
        </Pressable>
        <Pressable style={ts.act} onPress={() => setNoting(!noting)} accessibilityRole="button" accessibilityLabel="Add a note">
          <IconNote size={17} color={noting ? colors.accent2 : colors.muted} strokeWidth={1.75} /><T style={ts.actText}>Note</T>
        </Pressable>
        <View style={{ flex: 1 }} />
        {page ? (
          <Pressable style={ts.act} onPress={() => void Linking.openURL(page)} accessibilityRole="link" accessibilityLabel="Open page">
            <IconExternalLink size={14} color={colors.muted} strokeWidth={1.75} />
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}
