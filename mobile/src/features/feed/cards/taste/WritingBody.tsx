import React, { useState } from 'react'
import { Pressable, View } from 'react-native'
import IconNote from '@tabler/icons-react-native/dist/esm/icons/IconNote.mjs'
import IconCheck from '@tabler/icons-react-native/dist/esm/icons/IconCheck.mjs'
import { cleanNote, contextLine, originLabel, pickPrompt, realDraftsLine, tasteOf, writingNotePlaceholder } from '../../../../lib/feed/taste/model'
import type { WritingData } from '../../../../lib/feed/types'
import { colors } from '../../../../theme'
import { T } from '../../../../ui/Text'
import type { BodyProps } from '../index'
import NoteBox from './NoteBox'
import { tasteStyles as ts } from './styles'

/**
 * A writing context to train (the web's WritingBody): channel and audience, what
 * came in, and two drafts to pick from or note on.
 */
export default function WritingBody({ card, onTaste }: BodyProps) {
  const d = card.data as WritingData
  const taste = tasteOf(card)
  const [noting, setNoting] = useState(false)
  const drafts = Array.isArray(d.drafts) ? d.drafts : []
  // Rejects when the save fails, which the screen has already shown: a tap lets it go.
  const rate = (kind: 'pick' | 'note', value: unknown) => Promise.resolve(onTaste?.(card, kind, value))
  return (
    <View style={ts.wrap}>
      <View style={ts.origin}>
        <View style={[ts.badge, ts.badgeCtx]}><T style={ts.badgeText}>{contextLine(d) || 'Writing'}</T></View>
        <T style={ts.muted}>{originLabel('writing', d)}</T>
      </View>
      {d.scenario ? <T style={ts.scenario}>{d.scenario}</T> : null}
      {d.incoming ? (
        <View style={ts.incoming}>
          {d.from ? <T style={ts.from}>{d.from}</T> : null}
          <T style={ts.inText} selectable>{d.incoming}</T>
        </View>
      ) : d.situationLabel ? <T style={ts.scenario}>{d.situationLabel}.</T> : null}
      {realDraftsLine(d) ? <T style={ts.tip}>{realDraftsLine(d)}</T> : null}
      <View style={{ gap: 7 }} accessibilityRole="radiogroup" accessibilityLabel="Which would you send?">
        {drafts.map((x) => {
          const on = taste.pick === x.id
          return (
            <Pressable key={x.id} style={[ts.draft, on && ts.draftOn]} onPress={() => { rate('pick', x.id).catch(() => {}) }} accessibilityRole="radio" accessibilityState={{ checked: on }}>
              <View style={[ts.letter, on && ts.letterOn]}>
                {on ? <IconCheck size={13} color={colors.bg} strokeWidth={2.5} /> : <T style={ts.letterText}>{x.id.toUpperCase()}</T>}
              </View>
              <T style={ts.draftText}>{x.text}</T>
            </Pressable>
          )
        })}
      </View>
      {noting ? <NoteBox initial={taste.note || ''} placeholder={writingNotePlaceholder(d)} onSave={(t) => rate('note', cleanNote(t))} onClose={() => setNoting(false)} /> : null}
      {!noting && taste.note ? <T style={ts.said}>“{taste.note}”</T> : null}
      <View style={ts.acts}>
        <T style={ts.hint}>{pickPrompt(d, taste)}</T>
        <Pressable style={ts.act} onPress={() => setNoting(!noting)} accessibilityRole="button" accessibilityLabel="Add a note">
          <IconNote size={17} color={noting ? colors.accent2 : colors.muted} strokeWidth={1.75} /><T style={ts.actText}>Note</T>
        </Pressable>
      </View>
    </View>
  )
}
