import React, { useState } from 'react'
import { Linking, Pressable, StyleSheet, View } from 'react-native'
import IconChevronDown from '@tabler/icons-react-native/dist/esm/icons/IconChevronDown.mjs'
import IconChevronUp from '@tabler/icons-react-native/dist/esm/icons/IconChevronUp.mjs'
import type { DigestLine } from '../../../lib/feed/types'
import { digestArchiveCue, digestToggleLabel } from '../../../lib/feed/model'
import { alpha, colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { feedStyles as fs } from '../styles'
import type { BodyProps } from './index'

/**
 * The newsletter digest: one line that sums them up, opening into the list (sender,
 * subject, a line of it), each opening the email in Gmail. They are archived once
 * this card is shown (opened, when it folds some away), unless Settings → Feed says
 * not to, and the card says so under its toggle.
 */
export default function DigestBody({ card, onOpened, onMenu }: BodyProps) {
  const [open, setOpen] = useState(false)
  const lines: DigestLine[] = Array.isArray(card.data.lines) ? card.data.lines : []
  const summary = card.data.summary || card.summary || `${lines.length} newsletters`
  const cue = digestArchiveCue(card.data)
  return (
    <View>
      <Pressable onPress={() => { setOpen(!open); if (!open) onOpened(card) }} onLongPress={onMenu} delayLongPress={450} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <T style={fs.title}>{summary}</T>
        <View style={fs.readCue}>
          <T size={16} weight={600} color={colors.accent2}>{digestToggleLabel(open, lines.length)}</T>
          {open ? <IconChevronUp size={16} color={colors.accent2} /> : <IconChevronDown size={16} color={colors.accent2} />}
        </View>
      </Pressable>
      {cue ? <T style={s.note}>{cue}</T> : null}
      {open ? (
        <View style={s.list}>
          {lines.map((l, i) => {
            const link = l.url && /^https:\/\/mail\.google\.com\//i.test(l.url) ? l.url : null
            return (
              <Pressable key={l.itemId} disabled={!link} onPress={() => { if (link) void Linking.openURL(link) }} onLongPress={onMenu} delayLongPress={450} style={[s.row, i === 0 && fs.lineFirst]} accessibilityRole={link ? 'link' : undefined}>
                <T style={s.from}>{l.from}</T>
                <T style={s.subject}>{l.subject}</T>
                {l.snippet ? <T style={s.snippet} numberOfLines={2}>{l.snippet}</T> : null}
              </Pressable>
            )
          })}
        </View>
      ) : null}
    </View>
  )
}

const s = StyleSheet.create({
  list: { marginTop: 10 },
  note: { marginTop: 6, fontSize: 14, lineHeight: 20, color: colors.muted },
  row: { paddingVertical: 11, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  from: { fontSize: 14, fontWeight: '600', color: colors.muted },
  subject: { fontSize: 17, lineHeight: 23, color: colors.text },
  snippet: { marginTop: 3, fontSize: 15, lineHeight: 21, color: alpha(colors.text, 0.72) },
})
