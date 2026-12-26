import React, { useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Rail } from '../components/Shell'
import AnalyticsView from './AnalyticsView'
import { answer, type Mode } from './testing'

// Not part of the app: scripts/web-layout.test.ts bundles this page to check every section
// with the real CSS, between the real rail and a chats panel of its usual width.
// `show(section, mode)` picks what is drawn, which it is once that returns; the answers are testing.ts's made-up ones.

const noop = () => {}
const Icon = (p: React.SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" {...p} />
const tab = (id: string, label: string) => ({ id, label, icon: Icon })

let mode: Mode | 'failed' | 'loading' = 'full'
window.fetch = async (url) => mode === 'loading' ? new Promise<Response>(() => {}) : mode === 'failed' || !String(url).startsWith('/api/analytics/') ? new Response('{}', { status: 500 }) : Response.json(answer(String(url), mode))

function Harness() {
  const [sub, setSub] = useState('')
  Object.assign(window, { show: (next: string, as: typeof mode) => { mode = as; flushSync(() => setSub(`${next} ${as}`)) } })
  return <div className="app shell panel-open" style={{ height: '100vh' }}>
    <Rail tabs={[tab('chat', 'Chat'), tab('analytics', 'Analytics')]} bottom={tab('settings', 'Settings')} active="analytics" onSelect={noop} panelOpen onTogglePanel={noop} badges={{}} />
    <aside className="sh-panel"><div className="sh-panel-head">Chats</div></aside>
    <main className="main">{sub && <AnalyticsView key={sub} sub={sub.split(' ')[0]} proxy onAuthError={noop} onNavigate={noop} />}</main>
  </div>
}

const el = document.getElementById('root')
if (el) createRoot(el).render(<Harness />)
