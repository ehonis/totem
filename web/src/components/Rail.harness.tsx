import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Rail } from './Shell'
import TitleStripUsage from './TitleStrip'
import type { MenuItem } from '../todos/Menu'

// Not part of the app: scripts/web-layout.test.ts bundles this page to check, with the
// real CSS, that the rail never cuts a page off. It draws the real Rail with every page
// a full set-up has on it, more than the app puts there (App's UNDER_MORE), so it folds sooner. `?desktop=macos|windows` marks <html> as installWindowChrome does,
// `full=1` is full screen, `chats=1` the chats panel open, `active` the page showing.

const q = new URLSearchParams(location.search)
const desktop = q.get('desktop')
if (desktop) document.documentElement.dataset.desktop = desktop
if (q.get('full')) document.documentElement.classList.add('wc-fullscreen')

const Icon = (p: React.SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" {...p} />
const tab = (label: string) => ({ id: label.toLowerCase(), label, icon: Icon })
const tool = (label: string): MenuItem => ({ key: label, label, onSelect: () => {} })
const TABS = ['Overview', 'Chat', 'Productivity', 'Feed', 'Search', 'Dev', 'Fleet', 'Home', 'Analytics', 'Money', 'Messages'].map(tab)
const TOOLS = ['Notifications', 'AI usage limits', 'Totem usage', 'Repositories', 'Terminal'].map(tool)

function Harness() {
  const [active, setActive] = useState(q.get('active') || 'overview')
  return (
    <div className="app shell" style={{ height: '100vh' }}>
      <Rail
        tabs={TABS} more={[tab('Brain')]} tools={TOOLS} foot={[tab('Inbox')]} bottom={tab('Settings')} badges={{}}
        active={active} onSelect={setActive} panelOpen={q.get('chats') === '1'} onTogglePanel={() => {}} usage
      />
      <main className="main" />
      <TitleStripUsage onManage={() => {}} />
    </div>
  )
}

const el = document.getElementById('root')
if (el) createRoot(el).render(<Harness />)
