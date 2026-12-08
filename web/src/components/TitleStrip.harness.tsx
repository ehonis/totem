import React from 'react'
import { createRoot } from 'react-dom/client'
import { Rail } from './Shell'
import TitleStripUsage from './TitleStrip'
import ChatHeader from '../chat/ChatHeader'

// Not part of the app: scripts/web-layout.test.ts bundles this page to check the
// Mac app's title strip with the real CSS: the real Rail (asking for its pills, as
// on any page but the chat), a chat's real header, and the strip's pills.
// `?desktop=macos|windows` marks <html> as installWindowChrome does.

const desktop = new URLSearchParams(location.search).get('desktop')
if (desktop) document.documentElement.dataset.desktop = desktop

const Icon = (p: React.SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" {...p} />
const tab = (id: string, label: string) => ({ id, label, icon: Icon })
const noop = () => {}

function Harness() {
  return (
    <div className="app shell" style={{ height: '100vh' }}>
      <Rail tabs={[tab('overview', 'Overview'), tab('chat', 'Chat')]} bottom={tab('settings', 'Settings')} active="overview" onSelect={noop} panelOpen={false} onTogglePanel={noop} badges={{}} usage />
      <main className="main">
        <div className="vc-split"><div className="vc"><ChatHeader onNewChat={noop} onOpenProject={noop} onTotems={noop} panels={[]} title="Fictional chat" onManageUsage={noop} /></div></div>
      </main>
      <TitleStripUsage onManage={noop} />
    </div>
  )
}

const el = document.getElementById('root')
if (el) createRoot(el).render(<Harness />)
