// The embedded player: YouTube's privacy-enhanced embed in a WebView that loads
// only that page. Any top-level navigation away from it (a tap on the YouTube
// logo, an end-screen link) is refused here: opening YouTube is the card's own
// deliberate "Open on YouTube". originWhitelist stays '*', since with the default
// a URL outside the list goes straight to Linking.openURL without reaching the guard.
// The page says where its video is every second (VIDEO_REPORT), and nothing else.
import React, { useMemo } from 'react'
import { StyleSheet } from 'react-native'
import { WebView } from 'react-native-webview'
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes'
import { VIDEO_REPORT, readReport } from '../videoPlace'

const EMBED = /^https:\/\/www\.youtube-nocookie\.com\/embed\//

export default function VideoPlayer({ uri, title, onAt }: { uri: string; title: string; onAt: (at: number, duration: number) => void }) {
  const source = useMemo(() => ({ uri }), [uri])
  const onShouldStart = (req: ShouldStartLoadRequest) => {
    if (req.isTopFrame === false) return true
    return EMBED.test(req.url) || req.url === 'about:blank'
  }
  return (
    <WebView
      source={source}
      style={StyleSheet.absoluteFill}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={onShouldStart}
      injectedJavaScript={VIDEO_REPORT}
      onMessage={(e) => {
        const r = EMBED.test(e.nativeEvent.url) ? readReport(e.nativeEvent.data) : null
        if (r) onAt(r.at, r.duration)
      }}
      setSupportMultipleWindows={false}
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      allowsFullscreenVideo
      incognito
      accessibilityLabel={title}
    />
  )
}
