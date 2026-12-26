// The Feed's look on the phone: the web's web/src/feed/feed.css in StyleSheet form,
// from the theme's palette only, so every Background recolours it.
import { StyleSheet } from 'react-native'
import { alpha, colors } from '../../theme'

/** Between the cards and the screen's edge. */
export const SLOT_SIDE = 12
const cardPadding = 20

export const feedStyles = StyleSheet.create({
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 14 },
  metaText: { fontSize: 14, color: colors.muted },
  src: { fontSize: 15, fontWeight: '600', color: colors.text },
  av: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent2 },
  tag: { fontSize: 13, color: colors.muted, backgroundColor: colors.bg3, borderRadius: 7, paddingHorizontal: 8, paddingVertical: 3, overflow: 'hidden' },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -0.4, color: colors.text, marginBottom: 10 },
  sum: { fontSize: 17, lineHeight: 26, color: alpha(colors.text, 0.86) },
  readCue: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 14, minHeight: 28 },
  post: { fontSize: 19, lineHeight: 28, color: colors.text },
  worth: { fontSize: 15, color: colors.accent2, marginTop: 10 },
  why: { flexDirection: 'row', gap: 7, alignItems: 'flex-start', marginTop: 16 },
  whyText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.accent2 },
  acts: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 50 },
  act: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 48, minWidth: 46, paddingHorizontal: 10, borderRadius: 14 },
  actText: { fontSize: 14, color: colors.muted },
  open: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 7, minHeight: 44, marginTop: 8 },
  thumb: { width: '100%', aspectRatio: 16 / 9, borderRadius: 14, marginBottom: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg3 },
  play: { width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.text, 0.92) },
  dur: { position: 'absolute', right: 8, bottom: 8, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, backgroundColor: alpha(colors.bg, 0.78) },
  player: { width: '100%', aspectRatio: 16 / 9, borderRadius: 14, overflow: 'hidden', marginBottom: 14, backgroundColor: colors.bg },
  topicIcon: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.accent2, 0.12) },
  topicName: { fontSize: 20, fontWeight: '700', color: colors.text, flexShrink: 1 },
  cover: {
    minHeight: 240, marginTop: -cardPadding, marginHorizontal: -cardPadding, marginBottom: 16,
    overflow: 'hidden', backgroundColor: colors.bg3, justifyContent: 'flex-end',
  },
  coverHeading: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 16,
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
  coverIcon: { width: 38, height: 38, backgroundColor: alpha(colors.white, 0.16) },
  coverDiscovery: { fontSize: 14, fontWeight: '600', color: colors.white },
  coverTitle: { fontSize: 24, lineHeight: 29, fontWeight: '700', color: colors.white },
  briefPending: { minHeight: 88, color: colors.muted },
  briefText: { fontSize: 17, lineHeight: 25, color: colors.text },
  briefDivider: { paddingBottom: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  line: { flexDirection: 'row', gap: 12, minHeight: 48, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  lineFirst: { borderTopWidth: 0, paddingTop: 0 },
  roundupFirst: { borderTopWidth: 0 },
  outlet: { width: '25%', maxWidth: 120, fontSize: 13, fontWeight: '600', color: colors.muted, paddingTop: 3 },
  lineText: { flex: 1, fontSize: 17, lineHeight: 23, color: colors.text },
  burst: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
})
