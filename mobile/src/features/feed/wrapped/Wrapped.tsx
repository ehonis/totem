// Weekly Wrapped on the Feed page (the web's web/src/feed/wrapped/Wrapped.tsx,
// docs/feed.md → Wrapped): the Sunday wrap's banner, the chips that ask for a wrap
// now, the one-line refusal when there is too little, and the full-screen slides.
// Nothing here spends a refresh.
import React, { useCallback, useEffect, useState } from 'react'
import { Linking, Modal, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native'
import { useWindowInsets } from '../../../ui/windowInsets'
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg'
import IconChevronLeft from '@tabler/icons-react-native/dist/esm/icons/IconChevronLeft.mjs'
import IconChevronRight from '@tabler/icons-react-native/dist/esm/icons/IconChevronRight.mjs'
import IconConfetti from '@tabler/icons-react-native/dist/esm/icons/IconConfetti.mjs'
import IconExternalLink from '@tabler/icons-react-native/dist/esm/icons/IconExternalLink.mjs'
import IconX from '@tabler/icons-react-native/dist/esm/icons/IconX.mjs'
import { ApiError, AuthError } from '../../../lib/api'
import { acceptSuggestion, askWrap, declineSuggestion, getWrapped } from '../../../lib/feed/wrapped/api'
import { WRAP_CHIPS, clampSlide, rangeLabel, slideTone, suggestionStatus, weekBanner } from '../../../lib/feed/wrapped/model'
import type { Slide, Wrap, WrapAsk, WrapState, WrapSuggestion } from '../../../lib/feed/wrapped/model'
import { pushError } from '../../../lib/toast'
import { alpha, colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { IconBtn, Press } from '../../../ui/kit'
import { success, tap } from '../../../ui/haptics'

export function useWrapped(active: boolean) {
  const [state, setState] = useState<WrapState | null>(null)
  const [deck, setDeck] = useState<Wrap | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [asking, setAsking] = useState<WrapAsk | null>(null)

  const load = useCallback(async () => {
    try { setState(await getWrapped()) } catch { /* the banner just stays away */ }
  }, [])
  useEffect(() => { if (active) void load() }, [active, load])

  const ask = useCallback(async (part: WrapAsk) => {
    tap()
    setAsking(part)
    setRefused(null)
    try {
      const answer = await askWrap(part)
      if ('refused' in answer) setRefused(answer.refused)
      else { setDeck(answer.wrap); success() }
    } catch (e: any) {
      // Said where he asked: the sheet he is in covers the toasts.
      if (!(e instanceof AuthError)) setRefused(e?.message || String(e))
    } finally {
      setAsking(null)
    }
  }, [])

  const openWeek = useCallback(() => { if (state?.week) setDeck(state.week) }, [state])
  const close = useCallback(() => { setDeck(null); void load() }, [load])
  return { state, deck, refused, asking, ask, openWeek, close, dismissRefusal: () => setRefused(null), setDeck }
}

export function WeekBanner({ state, onOpen }: { state: WrapState | null; onOpen: () => void }) {
  const line = weekBanner(state)
  if (!line || !state?.week) return null
  return (
    <Press onPress={onOpen} style={ws.banner} accessibilityRole="button" accessibilityLabel={line}>
      <View style={ws.bannerIcon}><IconConfetti size={20} color={colors.accent2} /></View>
      <View style={{ flex: 1 }}>
        <T size={16} weight={600}>{line}</T>
        <T size={14} muted>{rangeLabel(state.week.range)}</T>
      </View>
      <IconChevronRight size={16} color={colors.muted} />
    </Press>
  )
}

export function WrapChips({ asking, refused, onAsk, onDismiss }: { asking: WrapAsk | null; refused: string | null; onAsk: (part: WrapAsk) => void; onDismiss: () => void }) {
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={ws.chips} accessibilityLabel="Wrapped (free)">
        {WRAP_CHIPS.map((c) => (
          <Press key={c.ask} disabled={Boolean(asking)} onPress={() => onAsk(c.ask)} style={[ws.chip, c.ask === 'week' && ws.chipWeek]}
            accessibilityRole="button" accessibilityLabel={`${c.label}: the last seven days, free`}>
            {c.ask === 'week' ? <IconConfetti size={13} color={colors.accent2} /> : null}
            <T size={15} color={asking && asking !== c.ask ? colors.muted : colors.text}>{asking === c.ask ? 'Wrapping…' : c.label}</T>
          </Press>
        ))}
      </ScrollView>
      {refused ? (
        <View style={ws.refused} accessibilityRole="text" accessibilityLiveRegion="polite">
          <T size={15} muted style={{ flex: 1 }}>{refused}</T>
          <IconBtn icon={IconX} size={14} box={30} label="Dismiss" onPress={onDismiss} />
        </View>
      ) : null}
    </>
  )
}

const TONES: Record<ReturnType<typeof slideTone>, [string, string]> = {
  a: [colors.accent2, colors.accent],
  b: [colors.accent, colors.away],
  c: [colors.red, colors.accent2],
  d: [colors.green, colors.accent],
}

/** The full-screen slides: tap the right two thirds for the next, the left third for the last.
 *  A slide with something to press (the suggestions, the best card's link) takes no taps
 *  itself: it scrolls, and the arrows below move on, so a tap on a card never skips it. */
export function Slides({ wrap, onClose, onChange }: { wrap: Wrap; onClose: () => void; onChange: (wrap: Wrap) => void }) {
  const [i, setI] = useState(0)
  const insets = useWindowInsets()
  const { width } = useWindowDimensions()
  const slides = wrap.slides
  const slide = slides[clampSlide(i, slides)]
  const next = () => setI((n) => clampSlide(n + 1, slides))
  const prev = () => setI((n) => clampSlide(n - 1, slides))
  if (!slide) return null
  const [a, b] = TONES[slideTone(slide.part)]
  const interactive = slide.part === 'suggestions' || Boolean(slide.card)

  return (
    <Modal visible animationType="fade" presentationStyle="overFullScreen" onRequestClose={onClose} statusBarTranslucent>
      <View style={[ws.deck, { paddingTop: Math.max(14, insets.top), paddingBottom: Math.max(18, insets.bottom) }]}
        accessibilityViewIsModal accessibilityLabel={wrap.kind === 'week' ? 'Your week, wrapped' : 'Wrapped'}>
        <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <RadialGradient id="wrap-a" cx="10%" cy="0%" rx="120%" ry="80%" fx="10%" fy="0%">
              <Stop offset="0" stopColor={a} stopOpacity={0.55} />
              <Stop offset="0.6" stopColor={a} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id="wrap-b" cx="100%" cy="100%" rx="120%" ry="90%" fx="100%" fy="100%">
              <Stop offset="0" stopColor={b} stopOpacity={0.5} />
              <Stop offset="0.65" stopColor={b} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect width="100%" height="100%" fill={colors.bg} />
          <Rect width="100%" height="100%" fill="url(#wrap-a)" />
          <Rect width="100%" height="100%" fill="url(#wrap-b)" />
        </Svg>
        <View style={ws.bars} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {slides.map((_, k) => <View key={k} style={[ws.bar, k <= i && ws.barOn]} />)}
        </View>
        <View style={ws.closeRow}>
          <IconBtn icon={IconX} size={20} color={colors.text} label="Close" onPress={onClose} />
        </View>
        {interactive ? (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={ws.slide} showsVerticalScrollIndicator indicatorStyle="white" key={i}>
            <SlideBody slide={slide} wrap={wrap} onChange={onChange} />
          </ScrollView>
        ) : (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} showsVerticalScrollIndicator indicatorStyle="white" key={i}>
            <Pressable style={ws.slide} accessible={false} onPress={(e) => { if (e.nativeEvent.pageX < width / 3) prev(); else next() }}>
              <SlideBody slide={slide} wrap={wrap} onChange={onChange} />
            </Pressable>
          </ScrollView>
        )}
        <View style={ws.nav}>
          <IconBtn icon={IconChevronLeft} size={18} color={colors.text} label="Previous" disabled={i === 0} onPress={prev} />
          <T size={13} muted>{i + 1} / {slides.length}</T>
          <IconBtn icon={IconChevronRight} size={18} color={colors.text} label="Next" disabled={i >= slides.length - 1} onPress={next} />
        </View>
      </View>
    </Modal>
  )
}

function SlideBody({ slide, wrap, onChange }: { slide: Slide; wrap: Wrap; onChange: (wrap: Wrap) => void }) {
  return (
    <>
      <T size={12} weight={700} muted style={ws.kicker}>{slide.kicker.toUpperCase()}</T>
      <T size={64} weight={700} lineHeight={70} style={{ letterSpacing: -1.5 }} accessibilityRole="header">{slide.big}</T>
      {slide.unit ? <T size={22} weight={600} muted lineHeight={28}>{slide.unit}</T> : null}
      <T size={17} lineHeight={24} style={{ marginTop: 6 }}>{slide.line}</T>
      {slide.facts && slide.facts.length > 0 ? (
        <View style={ws.facts}>
          {slide.facts.map((f) => (
            <View key={f.label} style={ws.fact}><T size={18} weight={700}>{f.value}</T><T size={11.5} muted>{f.label}</T></View>
          ))}
        </View>
      ) : null}
      {slide.list && slide.list.length > 0 ? (
        <View style={{ gap: 6, marginTop: 14 }}>
          {slide.list.map((t, k) => <T key={k} size={14} lineHeight={20} style={{ color: alpha(colors.text, 0.88) }}>• {t}</T>)}
        </View>
      ) : null}
      {slide.card ? (
        <View style={ws.card}>
          <T size={15} weight={600}>{slide.card.title}</T>
          {slide.card.reason ? <T size={13} muted lineHeight={19}>{slide.card.reason}</T> : null}
          {slide.card.url && /^https?:\/\//i.test(slide.card.url) ? (
            <Press onPress={() => void Linking.openURL(slide.card!.url!)} style={ws.cardLink} accessibilityRole="link">
              <IconExternalLink size={13} color={colors.accent2} /><T size={13} color={colors.accent2}>{slide.card.source || 'Open'}</T>
            </Press>
          ) : null}
        </View>
      ) : null}
      {slide.part === 'suggestions' ? <Suggestions wrap={wrap} onChange={onChange} /> : null}
    </>
  )
}

function Suggestions({ wrap, onChange }: { wrap: Wrap; onChange: (wrap: Wrap) => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const update = (id: string, patch: Partial<WrapSuggestion>) =>
    onChange({ ...wrap, suggestions: wrap.suggestions.map((s) => (s.id === id ? { ...s, ...patch } : s)) })
  const act = async (s: WrapSuggestion, yes: boolean) => {
    setBusy(s.id)
    try {
      if (yes) { await acceptSuggestion(s.id); update(s.id, { decision: 'accepted', applied: true }); success() }
      else { await declineSuggestion(s.id); update(s.id, { decision: 'declined' }) }
    } catch (e: any) {
      if (!(e instanceof AuthError)) pushError(e instanceof ApiError && e.code === 'APPROVAL_CODE_REQUIRED' ? 'Enter your approval code to accept.' : e?.message || String(e))
    } finally {
      setBusy(null)
    }
  }
  if (!wrap.suggestions.length) return <T size={15} muted style={{ marginTop: 12 }}>Nothing stood out enough to suggest this week.</T>
  return (
    <View style={{ gap: 10, marginTop: 14 }}>
      {wrap.suggestions.map((s) => {
        const open = !s.applied && s.decision !== 'declined'
        return (
          <View key={s.id} style={ws.sug}>
            <T size={15} weight={600}>{s.title}</T>
            <T size={13.5} lineHeight={19} style={{ color: alpha(colors.text, 0.86) }}>{s.body}</T>
            {s.evidence ? <T size={12} muted>{s.evidence}</T> : null}
            <View style={ws.sugActs}>
              <T size={12} muted style={{ flex: 1, fontStyle: 'italic' }}>{suggestionStatus(s)}</T>
              {open ? (
                <>
                  {s.decision !== 'accepted' ? (
                    <Press disabled={busy === s.id} onPress={() => void act(s, false)} style={ws.sugBtn} accessibilityRole="button"><T size={13}>No thanks</T></Press>
                  ) : null}
                  <Press disabled={busy === s.id} onPress={() => void act(s, true)} style={[ws.sugBtn, ws.sugYes]} accessibilityRole="button">
                    <T size={13} weight={600} color={colors.bg}>{s.decision === 'accepted' ? 'Do it now' : 'Accept'}</T>
                  </Press>
                </>
              ) : null}
            </View>
          </View>
        )
      })}
    </View>
  )
}

const ws = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 12, borderRadius: 16, backgroundColor: alpha(colors.accent2, 0.1), borderWidth: 1, borderColor: alpha(colors.accent2, 0.3) },
  bannerIcon: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.accent2, 0.16) },
  chips: { gap: 6, paddingRight: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 40, paddingHorizontal: 14, borderRadius: 999, backgroundColor: colors.bg2, borderWidth: 1, borderColor: colors.line },
  chipWeek: { borderColor: alpha(colors.accent2, 0.45) },
  refused: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingVertical: 4, paddingRight: 4, borderRadius: 12, backgroundColor: colors.bg2, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.line },
  deck: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 18 },
  bars: { flexDirection: 'row', gap: 4 },
  bar: { flex: 1, height: 3, borderRadius: 2, backgroundColor: alpha(colors.text, 0.2) },
  barOn: { backgroundColor: colors.text },
  closeRow: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 6 },
  slide: { flexGrow: 1, justifyContent: 'center', paddingVertical: 20 },
  kicker: { letterSpacing: 1.2, marginBottom: 10 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 18 },
  fact: { minWidth: '30%', flexGrow: 1, padding: 10, borderRadius: 14, backgroundColor: alpha(colors.bg, 0.55), borderWidth: 1, borderColor: alpha(colors.text, 0.12) },
  card: { gap: 6, marginTop: 18, padding: 14, borderRadius: 16, backgroundColor: alpha(colors.bg, 0.6), borderWidth: 1, borderColor: alpha(colors.text, 0.12) },
  cardLink: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44 },
  sug: { gap: 5, padding: 12, borderRadius: 16, backgroundColor: alpha(colors.bg, 0.6), borderWidth: 1, borderColor: alpha(colors.text, 0.12) },
  sugActs: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  sugBtn: { minHeight: 44, paddingHorizontal: 12, borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: alpha(colors.text, 0.2) },
  sugYes: { backgroundColor: colors.text, borderColor: colors.text },
  nav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 },
})
