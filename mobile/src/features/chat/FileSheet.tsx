// Sheet detents: [0.75, 1] (formSheet, grabber, corner radius 22; registered in src/app/_layout.tsx).
//
// A text file from a chat, read in a sheet (the phone's take on the web's
// canvas panel, chat/ArtifactPanel.tsx): Markdown rendered, a CSV as a table,
// anything else as monospaced text. A Copy button in the corner, and Save or
// share, which downloads it with the app's credentials for the share sheet (the
// in-app browser it used to open can't send them, so behind Cloudflare Access it
// showed Access's login page).
import React, { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import { authHeaders } from '../../lib/api'
import { bridgeFetch } from '../../lib/connection'
import { pushError } from '../../lib/toast'
import Markdown from '../../ui/Markdown'
import { T } from '../../ui/Text'
import { Press, Spinner } from '../../ui/kit'
import { success, tap } from '../../ui/haptics'
import { colors, fonts } from '../../theme'
import { TI, vc, formatBytes } from './ui'
import { IconCopy, IconDownload, IconX } from './icons'
import { refusal, shareFile } from './openLink'
import { openDocumentText } from '../../lib/chat/openDocument'
import { bridgePath, fileView, uploadPath } from '../../lib/links'
import { ARCHIVE_LIMIT, TEXT_LIMIT, archiveEntries, artifactKind, textOrHexDump, parseDelimited, readPreviewBytes } from '../../lib/chat/filePreview'

export default function FileSheet() {
  const { id, name = 'File', mime = '', url = '' } = useLocalSearchParams<{ id: string; name?: string; mime?: string; url?: string }>()
  const insets = useSafeAreaInsets()
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const view = fileView(name, mime)
  // The params can arrive by deep link: only a `/`-relative bridge path or an upload id.
  const src = url ? bridgePath(url) : uploadPath(id)
  useEffect(() => {
    if (!src) { setError(`${name} can’t be opened from this link.`); return }
    const controller = new AbortController()
    const limit = view === 'archive' || view === 'opendocument' ? ARCHIVE_LIMIT : TEXT_LIMIT
    setNote('')
    setText(null)
    setError('')
    bridgeFetch(src, { headers: { ...authHeaders(), Range: 'bytes=0-' + limit }, signal: controller.signal })
      .then(async r => {
        const bytes = await readPreviewBytes(r, limit, status => refusal({ status }, name))
        if (controller.signal.aborted) return
        if (view === 'opendocument') {
          setNote('Text preview')
          setText(openDocumentText(bytes))
          return
        }
        if (view === 'archive') {
          const { entries, truncated } = archiveEntries(bytes)
          if (truncated) setNote('Showing the first 1,000 entries.')
          setText(entries.map(entry => entry.name + '   ' + (entry.name.endsWith('/') ? '—' : formatBytes(entry.size))).join('\n'))
          return
        }
        const { text, binary, truncated } = textOrHexDump(bytes, view === 'binary')
        if (binary) setNote(truncated ? 'Hex preview of the first 4 KB' : 'Hex preview')
        else if (truncated) setNote('Showing the first 1 MB')
        setText(text)
      })
      .catch(e => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [src, name, view])
  const kind = view === 'text' ? artifactKind(mime, name) : 'text'
  const table = kind === 'table' && text != null ? parseDelimited(text, /\.tsv$/i.test(name) || /tab-separated/.test(mime) ? '\t' : ',', !!note) : null
  // The header sits above the scroller, not in it: a drag on it (and on the grabber
  // over it) always moves the sheet, so the file closes from wherever it was read
  // to. Inside the scroller, a downward drag only scrolled back up until the top.
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={st.head}>
        <T size={15} weight={600} numberOfLines={1} style={{ flex: 1 }}>{name}</T>
        {text != null && !note ? (
          <Press style={st.btn} onPress={() => { Clipboard.setStringAsync(text).catch(() => {}); success() }} accessibilityLabel="Copy">
            <TI icon={IconCopy} size={18} color={colors.text} />
          </Press>
        ) : null}
        {src ? (
          <Press style={st.btn} onPress={() => { tap(); if (src) shareFile(src, name).catch((e) => pushError(e?.message || `Couldn’t download ${name}.`)) }} accessibilityLabel="Save or share">
            <TI icon={IconDownload} size={18} color={colors.text} />
          </Press>
        ) : null}
        <Press style={st.btn} onPress={() => { tap(); router.back() }} accessibilityLabel="Close">
          <TI icon={IconX} size={18} color={colors.text} />
        </Press>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}>
        {table?.truncated ? <T muted style={{ padding: 16 }}>Showing part of this table.</T> : null}
        {note ? <T muted style={{ padding: 16 }}>{note}</T> : null}
        {error ? <T muted style={{ padding: 20 }}>{error}</T> : text == null ? <View style={{ paddingTop: 40 }}><Spinner /></View> : !text ? <T muted style={{ padding: 16 }}>{view === 'archive' ? 'This archive is empty.' : 'This file is empty.'}</T> : table ? (
          <ScrollView horizontal contentContainerStyle={{ padding: 16 }}>
            <View>
              {table.rows.map((r, i) => (
                <View key={i} style={{ flexDirection: 'row' }}>
                  {r.map((c, j) => <T key={j} size={13.5} weight={i === 0 ? 600 : 400} style={[st.cell, i === 0 && { backgroundColor: '#1a1d26' }]} numberOfLines={3}>{c}</T>)}
                </View>
              ))}
            </View>
          </ScrollView>
        ) : (
          <View style={{ paddingHorizontal: 18, paddingTop: 8 }}>
            {kind === 'markdown' && !note ? <Markdown text={text} size={16} /> : <T selectable style={{ fontFamily: fonts.mono, fontSize: 13, lineHeight: 20, color: '#cfd4de' }}>{text}</T>}
          </View>
        )}
      </ScrollView>
    </View>
  )
}

const st = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 18, paddingBottom: 10, paddingHorizontal: 16, backgroundColor: colors.bg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: vc.line },
  btn: { width: 38, height: 38, borderRadius: 19, borderWidth: 1, borderColor: vc.line, alignItems: 'center', justifyContent: 'center' },
  cell: { borderWidth: StyleSheet.hairlineWidth, borderColor: vc.line, paddingHorizontal: 10, paddingVertical: 6, minWidth: 90, maxWidth: 240 },
})
