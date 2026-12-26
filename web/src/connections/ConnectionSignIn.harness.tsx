// The real sign-in dialog on a page of its own, for the measured layout check in
// scripts/web-layout.test.ts, which serves it and answers the bridge's calls.
import React from 'react'
import { createRoot } from 'react-dom/client'
import ConnectionSignIn from './ConnectionSignIn'

const query = new URLSearchParams(window.location.search)
window.open = () => null
const nothing = () => {}

createRoot(document.getElementById('root')!).render(
  <ConnectionSignIn id={query.get('id') || ''} name={query.get('name') || ''} gateway={{ ok: true, servers: [{ id: query.get('id') || '', ok: true, toolCount: 24 }] }} onSignedIn={nothing} onClose={nothing} onAuthError={nothing} />,
)
