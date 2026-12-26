// The web preview's player: react-native-webview has no web build, so the embed
// is a plain iframe, as the dashboard draws it, and says where it is by the
// player's own messages. iOS never loads this file.
import React, { createElement, useEffect, useRef } from 'react'
import { View } from 'react-native'
import { readReport } from '../videoPlace'

export default function VideoPlayer({ uri, title, onAt }: { uri: string; title: string; onAt: (at: number, duration: number) => void }) {
  const frame = useRef<any>(null)
  const report = useRef(onAt)
  report.current = onAt
  useEffect(() => {
    const onMessage = (e: any) => {
      const r = e.source && e.source === frame.current?.contentWindow ? readReport(e.data) : null
      if (r) report.current(r.at, r.duration)
    }
    const page = globalThis as any
    page.addEventListener('message', onMessage)
    const timer = setInterval(() => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 'feed' }), '*'), 2000)
    return () => { page.removeEventListener('message', onMessage); clearInterval(timer) }
  }, [])
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
      {createElement('iframe', {
        ref: frame,
        src: `${uri}&enablejsapi=1&origin=${encodeURIComponent((globalThis as any).location.origin)}`,
        title,
        allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
        allowFullScreen: true,
        referrerPolicy: 'strict-origin-when-cross-origin',
        style: { border: 0, width: '100%', height: '100%' },
      })}
    </View>
  )
}
