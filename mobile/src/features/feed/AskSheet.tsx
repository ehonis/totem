// Everything that is not the deck, behind one button: ask for something, the saved
// chips, another round, the wraps and the settings (web/src/feed/AskPanel.tsx).
import React, { useState } from 'react'
import { ScrollView, StyleSheet, TextInput, View } from 'react-native'
import IconArrowUp from '@tabler/icons-react-native/dist/esm/icons/IconArrowUp.mjs'
import IconBookmark from '@tabler/icons-react-native/dist/esm/icons/IconBookmark.mjs'
import IconBookmarkFilled from '@tabler/icons-react-native/dist/esm/icons/IconBookmarkFilled.mjs'
import IconChevronRight from '@tabler/icons-react-native/dist/esm/icons/IconChevronRight.mjs'
import IconRefresh from '@tabler/icons-react-native/dist/esm/icons/IconRefresh.mjs'
import IconSettings from '@tabler/icons-react-native/dist/esm/icons/IconSettings.mjs'
import { leftLabel, refreshDots } from '../../lib/feed/model'
import type { FeedState } from '../../lib/feed/types'
import { wrapIntent } from '../../lib/feed/wrapped/model'
import { colors, fonts } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Press } from '../../ui/kit'
import { useWindowInsets } from '../../ui/windowInsets'
import type { Busy } from './deckSession'
import Sheet from './Sheet'
import { WeekBanner, WrapChips, type useWrapped } from './wrapped/Wrapped'

export default function AskSheet({ state, busy, error, wrapped, onAsk, onRound, onSettings, onClose, children }: {
  state: FeedState
  busy: Busy
  /** Why the last ask or round did not work: this sheet covers the toasts. */
  error: string
  wrapped: ReturnType<typeof useWrapped>
  onAsk: (text: string, save: boolean) => void
  onRound: () => void
  onSettings: () => void
  onClose: () => void
  /** A wrap's slides, which open over this sheet. */
  children?: React.ReactNode
}) {
  const insets = useWindowInsets()
  const [prompt, setPrompt] = useState('')
  const [save, setSave] = useState(false)
  const text = prompt.trim()
  const spent = state.refreshes.left <= 0
  const wantsWrap = wrapIntent(prompt)
  const off = !text || Boolean(busy) || (spent && !wantsWrap)
  const submit = () => {
    if (off) return
    if (wantsWrap) { setPrompt(''); setSave(false); void wrapped.ask(wantsWrap) }
    else onAsk(text, save)
  }
  const dots = refreshDots(state.refreshes)
  return (
    <Sheet title="Ask the Feed" onClose={onClose}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 24, gap: 14 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets>
        <View style={st.prompt}>
          <TextInput
            style={st.input}
            value={prompt}
            onChangeText={setPrompt}
            editable={!busy}
            maxLength={300}
            placeholder={spent ? 'No refreshes left · a wrap is free' : 'Ask for something, like “AI news”'}
            placeholderTextColor={colors.muted}
            selectionColor={colors.accent}
            keyboardAppearance="dark"
            returnKeyType="send"
            onSubmitEditing={submit}
            accessibilityLabel="Ask the Feed for something (costs one refresh; a wrap is free)"
          />
          {!spent && text && !wantsWrap ? (
            <Press onPress={() => setSave(!save)} style={st.icon} accessibilityRole="button" accessibilityState={{ selected: save }} accessibilityLabel="Save as a chip">
              {save ? <IconBookmarkFilled size={20} color={colors.accent} /> : <IconBookmark size={20} color={colors.muted} strokeWidth={1.75} />}
            </Press>
          ) : null}
          <Press onPress={submit} disabled={off} disabledOpacity={1} style={[st.icon, { backgroundColor: off ? colors.bg3 : colors.accent }]} accessibilityRole="button" accessibilityState={{ disabled: off }} accessibilityLabel={wantsWrap ? 'Wrap (free)' : 'Ask (one refresh)'}>
            <IconArrowUp size={20} color={off ? colors.muted : colors.bg} strokeWidth={2.25} />
          </Press>
        </View>
        {state.prompts.length ? (
          <View style={st.chips}>
            {state.prompts.map((p) => (
              <Press key={p.id} disabled={spent || Boolean(busy)} onPress={() => onAsk(p.text, false)} style={st.chip} accessibilityRole="button" accessibilityLabel={`Ask ${p.text}, one refresh`}>
                <T size={15} color={spent ? colors.muted : colors.text}>{p.text}</T>
              </Press>
            ))}
          </View>
        ) : null}
        <View style={st.round}>
          <Btn icon={IconRefresh} title={busy === 'refresh' ? 'Dealing…' : 'Another round'} disabled={spent || Boolean(busy)} onPress={onRound} />
          <View style={st.left} accessible accessibilityLabel={`${state.refreshes.left} of ${state.refreshes.perDay} refreshes left today`}>
            {dots.length ? <View style={{ flexDirection: 'row', gap: 4 }}>{dots.map((on, i) => <View key={i} style={[st.dot, !on && { backgroundColor: colors.line }]} />)}</View> : null}
            <T size={15} muted>{leftLabel(state.refreshes.left)}</T>
          </View>
        </View>
        {busy === 'prompt' ? <T size={15} muted accessibilityLiveRegion="polite">Searching the web…</T> : null}
        {error ? <T size={15} color={colors.red} lineHeight={21} accessibilityLiveRegion="assertive">{error}</T> : null}

        <T size={18} weight={600} accessibilityRole="header" style={{ marginTop: 14 }}>Wrap your week</T>
        <WeekBanner state={wrapped.state} onOpen={wrapped.openWeek} />
        <WrapChips asking={wrapped.asking} refused={wrapped.refused} onAsk={(part) => void wrapped.ask(part)} onDismiss={wrapped.dismissRefusal} />

        <Press onPress={onSettings} style={st.settings} accessibilityRole="button">
          <IconSettings size={20} color={colors.muted} strokeWidth={1.75} />
          <T size={16} style={{ flex: 1 }}>What the Feed deals you</T>
          <IconChevronRight size={18} color={colors.muted} />
        </Press>
      </ScrollView>
      {children}
    </Sheet>
  )
}

const st = StyleSheet.create({
  prompt: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.bg2, borderWidth: 1, borderColor: colors.line, borderRadius: 16, paddingLeft: 16, paddingRight: 5, minHeight: 54, marginTop: 4 },
  input: { flex: 1, color: colors.text, fontSize: 17, fontFamily: fonts[400], paddingVertical: 12 },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.bg2, borderWidth: 1, borderColor: colors.line },
  round: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14 },
  left: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent },
  settings: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, marginTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, paddingTop: 8 },
})
