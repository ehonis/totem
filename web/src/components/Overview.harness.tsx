import React from 'react'
import { createRoot } from 'react-dom/client'
import OverviewView from './OverviewView'

// Not part of the app: scripts/web-layout.test.ts bundles this page to check, with the
// real CSS, that the top of the Overview and its away bands fit every width a page can get.
createRoot(document.getElementById('root')!).render(
  <div style={{ height: '100vh' }}><OverviewView onNavigate={() => {}} onAuthError={() => {}} /></div>,
)
