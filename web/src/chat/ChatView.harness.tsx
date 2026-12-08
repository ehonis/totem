import React from 'react'
import { createRoot } from 'react-dom/client'
import ChatView from '../components/ChatView'
import { initChat, setActive } from './store'
import { requestLanding } from '../landing'

// Not part of the app: scripts/web-layout.test.ts bundles this page and draws the
// real chat view, with the real CSS, over a fictional long chat the test serves
// from /api/threads. `?saved=<message id>` leaves an old remembered position for
// the chat in localStorage (the retired scroll memory's key) before it opens;
// `?land=<message id>` opens it the way a Search hit does.

const q = new URLSearchParams(location.search)
const saved = q.get('saved')
if (saved) {
  localStorage.setItem('totem.chat.scroll.v1', JSON.stringify({ fixture: { atEnd: false, anchorId: saved, offset: 0, at: Date.now() } }))
}
const land = q.get('land')
if (land) requestLanding('msg', land)
setActive('fixture')
initChat(() => {})

createRoot(document.getElementById('root')!).render(
  <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
    <ChatView onAuthError={() => {}} />
  </div>,
)
