// Markdown, drawn by T3 Code's native text renderer (react-native-enriched-markdown, its
// build in deps/) with T3's spacing and sizes and Totem's colours and fonts: real iOS text
// that can be selected, highlighted code with Wrap and Copy, tables that scroll sideways.
//
//   <Markdown text={md} size={15} muted? streaming? />
//
// Like the web (marked, breaks: true), a single newline is a line break. What the native
// parser reads differently from the web's is evened out in lib/chat/nativeMarkdown.ts.
import React, { useMemo, useState } from 'react'
import { Image as RNImage, Share, StyleSheet, useWindowDimensions, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { Image } from 'expo-image'
import { EnrichedMarkdownText, type LinkContextMenuItem, type MarkdownImageBlock, type MarkdownImageOccurrence, type MarkdownStyle } from 'react-native-enriched-markdown'
import { alpha, colors, fonts, surfaces, textAlpha } from '../theme'
import { nativeMarkdown } from '../lib/chat/nativeMarkdown'
import { bridgeUrl, withAccess } from '../lib/connection'
import { followLink } from '../features/chat/openLink'

const LINK = '#8fb0ff'
const LINE = '#2a2f3c'
const FILE_ICON = RNImage.resolveAssetSource(require('../../assets/images/file-link.png'))?.uri
/** A link to a file on the box (lib/links.ts FS_PATH), which wears a file icon. */
const FILE_LINK = '^(file://(localhost)?)?/(Users|home|root|tmp|private|var|opt|mnt|Volumes|srv)/'

/** A tapped link: the app follows every kind itself (features/chat/openLink.ts). */
export function openLink(href: string) {
  void followLink(href)
}

const LOCAL_FILE = /^(file:\/\/|\/(?!api\/))/
/** A picture in a reply. Bridge paths resolve against the bridge; a local file the turn hasn't uploaded yet shows nothing. */
function MdImage({ url, alt }: { url: string; alt?: string }) {
  const [ratio, setRatio] = useState(16 / 10)
  const [failed, setFailed] = useState(false)
  if (!url || failed || LOCAL_FILE.test(url)) return <View />
  return (
    <Image
      source={url.startsWith('/') ? { uri: bridgeUrl(url), headers: withAccess() } : { uri: url }}
      accessibilityLabel={alt}
      contentFit="cover"
      onLoad={(e) => { const { width, height } = e.source; if (width && height) setRatio(width / height) }}
      onError={() => setFailed(true)}
      style={{ width: '100%', aspectRatio: ratio, borderRadius: 12, marginVertical: 4, backgroundColor: '#0b0d12' }}
    />
  )
}

// Stable, so a streamed word never draws a finished block again.
const RENDERERS = { image: (b: MarkdownImageBlock) => <MdImage url={b.url} alt={b.altText} /> }
/** A picture inside a line, a list or a table is drawn natively: the bridge's own need its address and the Access token, and a file on the box is never asked for. */
const imageSource = (i: MarkdownImageOccurrence) => (i.url.startsWith('/api/') ? { uri: bridgeUrl(i.url), headers: withAccess() } : LOCAL_FILE.test(i.url) ? { uri: '' } : undefined)
const LINK_MENU: Record<string, LinkContextMenuItem[]> = {
  '^': [
    { text: 'Open', icon: 'arrow.up.right', onPress: ({ url }) => openLink(url) },
    { text: 'Copy link', icon: 'doc.on.doc', onPress: ({ url }) => { Clipboard.setStringAsync(url).catch(() => {}) } },
    { text: 'Share', icon: 'square.and.arrow.up', onPress: ({ url }) => { Share.share({ message: url }).catch(() => {}) } },
  ],
}
const onLinkPress = ({ url }: { url: string }) => openLink(url)
const FLAGS = { hardSoftBreaks: true, admonitions: true, preserveWindowsPaths: true, latexMath: false }
const STREAMING = { animation: 'none' as const }

/** T3 Code's `enrichedStyle` (apps/mobile/src/native/EnrichedMarkdownText.tsx) in Totem's colours. */
function styleFor(size: number, muted: boolean, fontScale: number): MarkdownStyle {
  const color = muted ? colors.muted : textAlpha(94)
  const strong = muted ? colors.muted : colors.text
  const body = { color, fontFamily: fonts[400], fontSize: size, lineHeight: Math.round(size * 1.5), marginTop: 0, marginBottom: 8 }
  const block = { marginTop: 4, marginBottom: 12, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: LINE }
  const heading = (scale: number) => {
    const fontSize = Math.round(size * scale)
    return { ...body, color: strong, fontFamily: fonts[600], fontSize, lineHeight: Math.round(fontSize * 1.35), marginTop: 8 }
  }
  return {
    paragraph: body,
    h1: heading(1.4), h2: heading(1.25), h3: heading(1.12), h4: heading(1), h5: heading(1), h6: heading(1),
    // Inter's semibold is its own face; iOS's synthetic bold on top of it looks smeared.
    strong: { color: strong, fontFamily: fonts[600], fontWeight: 'normal' },
    // No family: iOS then takes Inter's italic face nearest the weight around it (app/_layout.tsx loads two), so bold italic stays bold.
    em: { fontStyle: 'italic' },
    link: { color: LINK, underline: true },
    linkVariants: { [FILE_LINK]: { color: LINK, underline: false, ...(FILE_ICON ? { inlineIcon: { iconUri: FILE_ICON, iconTintColor: LINK } } : {}) } },
    code: { fontFamily: fonts.mono, color: '#e9ecf3', backgroundColor: '#262a36', borderColor: 'transparent', fontSize: size * 0.86 },
    codeBlock: {
      ...body, ...block, color: '#cfd4de', backgroundColor: '#0b0d12', fontFamily: fonts.mono, fontSize: 13, lineHeight: 20, padding: 12,
      // The web's highlight.js colours (styles.css, .hljs-*).
      syntaxColors: {
        keyword: '#ff7b72', string: '#a5d6ff', number: '#79c0ff', constant: '#79c0ff', comment: '#8b949e', function: '#d2a8ff',
        type: '#ffa657', property: '#79c0ff', tag: '#7ee787', attribute: '#79c0ff',
      },
    },
    blockquote: { ...body, color: colors.muted, backgroundColor: 'transparent', borderColor: LINE, borderWidth: 2, gapWidth: 12 },
    // The bullet is centred on the gap's edge and scales with the system text size; the gap must too.
    list: { ...body, bulletColor: textAlpha(40), markerColor: textAlpha(62), gapWidth: 12 * fontScale, itemSpacing: 2, markerMinWidth: 10, marginLeft: 24 },
    thematicBreak: { color: LINE, height: 1, marginTop: 8, marginBottom: 8 },
    table: {
      ...body, ...block, fontSize: Math.round(size * 0.93), lineHeight: Math.round(size * 0.93 * 1.45),
      headerFontFamily: fonts[600], headerTextColor: strong, headerBackgroundColor: surfaces.tableHead,
      rowEvenBackgroundColor: 'transparent', rowOddBackgroundColor: 'transparent', cellPaddingHorizontal: 10, cellPaddingVertical: 7,
    },
    taskList: { checkedColor: LINK, checkedTextColor: color, borderColor: colors.muted, checkedStrikethrough: false },
  }
}

export default React.memo(function Markdown({ text, size = 15, muted = false, streaming = false, onSelectAll }: {
  text: string
  size?: number
  muted?: boolean
  /** More is coming: half-written syntax at the end is held back, and code is coloured once its fence closes. */
  streaming?: boolean
  /** Adds "Select all of it" to the selection menu: a selection stops at a table or a code block. */
  onSelectAll?: () => void
}) {
  const { fontScale } = useWindowDimensions()
  const style = useMemo(() => styleFor(size, muted, fontScale), [size, muted, fontScale])
  const md = useMemo(() => nativeMarkdown(text), [text])
  const menu = useMemo(() => (onSelectAll ? [{ text: 'Select whole reply', icon: 'character.cursor.ibeam', onPress: onSelectAll }] : undefined), [onSelectAll])
  if (!md) return null
  return (
    <EnrichedMarkdownText
      markdown={md}
      markdownStyle={style}
      flavor="github"
      selectable
      selectionColor={alpha(colors.accent, 0.55)}
      md4cFlags={FLAGS}
      streaming={streaming}
      streamingConfig={STREAMING}
      renderers={RENDERERS}
      resolveImageSource={imageSource}
      onLinkPress={onLinkPress}
      linkContextMenuItems={LINK_MENU}
      contextMenuItems={menu}
      enableTaskListItemToggle={false}
      enableCodeBlockWrapToggle
      spoilerOverlay="solid"
      containerStyle={{ flexShrink: 1, minWidth: 0 }}
    />
  )
})
