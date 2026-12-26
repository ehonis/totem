import React from 'react'
import { createRoot } from 'react-dom/client'
import FleetView from '../fleet/FleetView'
import ListsView from './ListsView'
import TotemsView from './TotemsView'

// Not part of the app: scripts/web-layout.test.ts bundles this page to measure Lists,
// Totems and Fleet with the real CSS. `?page=lists|totems|fleet` picks the page.

const noop = () => {}
const PAGES: Record<string, React.ReactNode> = {
  lists: <ListsView onAuthError={noop} />,
  totems: <TotemsView onAuthError={noop} onOpenChat={noop} />,
  fleet: <FleetView onAuthError={noop} deviceId={null} onOpen={noop} />,
}
const el = document.getElementById('root')
if (el) createRoot(el).render(PAGES[new URLSearchParams(location.search).get('page') || 'lists'])
