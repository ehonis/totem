import React from 'react'
import { createRoot } from 'react-dom/client'
import ChatView from '../components/ChatView'
import MessagesView from '../messages/MessagesView'
import RunningChats from './RunningChats'
import { initChat, setActive } from './store'

// Not part of the app: scripts/web-layout.test.ts bundles this page to check, with the
// real CSS, that the running chats never cover a composer's buttons. It draws the shell
// with an open conversation in Messages (`?page=messages&chat=7`) or an open chat, and the
// real RunningChats over it; the test serves the fictional chats. `panel=1` leaves the
// chats panel its room, empty, so its rows do not take the unread chats out of the pill.

const q = new URLSearchParams(location.search)
const panel = q.get('panel') === '1'
const messages = q.get('page') === 'messages'
if (!messages) setActive('fixture')
initChat(() => {})

createRoot(document.getElementById('root')!).render(
  <div className={`app shell${panel ? ' panel-open' : ''}`}>
    <nav className="sh-rail" />
    {panel && <aside className="sh-panel" />}
    <main className="main">
      {messages
        ? <MessagesView status={{ enabled: true, state: 'ready' } as any} onRefreshStatus={() => {}} onAuthError={() => {}} narrow={false} />
        : <ChatView onAuthError={() => {}} />}
    </main>
    <RunningChats onOpenChat={() => {}} onShowPanel={() => {}} narrow={false} />
  </div>,
)
