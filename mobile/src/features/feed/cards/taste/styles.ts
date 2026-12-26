// Taste cards on the phone: the web's taste rules in web/src/feed/feed.css, from the
// theme's palette only.
import { StyleSheet } from 'react-native'
import { alpha, colors } from '../../../../theme'

export const tasteStyles = StyleSheet.create({
  wrap: { gap: 12 },
  origin: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, backgroundColor: colors.bg3 },
  badgeGen: { backgroundColor: alpha(colors.accent, 0.24) },
  badgeCtx: { backgroundColor: alpha(colors.accent2, 0.2) },
  badgeText: { fontSize: 13, fontWeight: '600', color: colors.text },
  muted: { fontSize: 14, color: colors.muted },
  pic: { width: '100%', borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg3 },
  pin: { position: 'absolute', width: 26, height: 26, marginLeft: -13, marginTop: -13, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent2, borderWidth: 2, borderColor: alpha(colors.bg, 0.55) },
  pinNew: { backgroundColor: colors.text },
  pinText: { fontSize: 13, fontWeight: '700', color: colors.bg },
  notice: { fontSize: 14, lineHeight: 20, color: colors.muted },
  said: { fontSize: 15, lineHeight: 21, fontStyle: 'italic', color: alpha(colors.text, 0.85) },
  spot: { fontSize: 15, lineHeight: 21, color: alpha(colors.text, 0.85) },
  scenario: { fontSize: 15, lineHeight: 21, color: colors.muted },
  incoming: { alignSelf: 'flex-start', maxWidth: '88%', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 16, borderBottomLeftRadius: 5, backgroundColor: colors.bg3 },
  from: { fontSize: 13, fontWeight: '600', color: colors.muted, marginBottom: 2 },
  inText: { fontSize: 16, lineHeight: 23, color: colors.text },
  draft: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.line },
  draftOn: { borderColor: alpha(colors.accent2, 0.7), backgroundColor: alpha(colors.accent2, 0.1) },
  letter: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg3, marginTop: 1 },
  letterOn: { backgroundColor: colors.accent2 },
  letterText: { fontSize: 13, fontWeight: '700', color: colors.muted },
  draftText: { flex: 1, fontSize: 16, lineHeight: 23, color: colors.text },
  // The box on its own line, Cancel and Save under it, so a long note stays in view.
  note: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', justifyContent: 'flex-end' },
  noteInput: { flexBasis: '100%', flexGrow: 1, minHeight: 44, maxHeight: 132, paddingHorizontal: 10, paddingTop: 11, paddingBottom: 11, textAlignVertical: 'top', borderRadius: 10, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg, color: colors.text, fontSize: 16 },
  noteBtn: { minHeight: 44, paddingHorizontal: 16, borderRadius: 9, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.line },
  noteSave: { backgroundColor: colors.accent2, borderColor: colors.accent2 },
  acts: { flexDirection: 'row', alignItems: 'center', gap: 2, flexWrap: 'wrap' },
  act: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 44, minWidth: 44, paddingHorizontal: 8, borderRadius: 8 },
  actText: { fontSize: 14, color: colors.muted },
  hint: { flexBasis: '100%', fontSize: 14, color: colors.muted, paddingHorizontal: 4 },
  tip: { fontSize: 14, color: colors.muted },
  picFailed: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
})
