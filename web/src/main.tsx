// First, so pre-rename localStorage keys are moved before any module reads them.
import './legacyStorage'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
// Display face, used only by the wordmark in the sidebar.
import '@fontsource-variable/unbounded'
import App from './App'
import WindowControls from './components/WindowControls'
import { installWindowChrome } from './desktop'
import { registerServiceWorker, reportNotificationOpen } from './push'
import { watchForNewBuild } from './newBuild'
import { preloadLanding } from './pages'
import './tailwind.css'
import './styles.css'
import './shell.css'
import './glow.css'

// Registered on every load, not only when push is switched on: iOS keeps the
// service worker alive with the installed web app, and a registration that only
// happens behind a settings toggle is one that is missing after a reinstall.
if ('serviceWorker' in navigator) {
  void registerServiceWorker().catch(() => {
    // A failed registration must not take the dashboard down with it.
  })
}

// A notification tap lands on /whatever?n=<entryId>. Reporting that back is the
// strongest feedback signal there is and costs the user nothing.
reportNotificationOpen()

watchForNewBuild()

// The page this load opens on is fetched now, beside the sign-in check (pages.ts).
preloadLanding()

// The desktop app's frameless window (desktop.ts); nothing in a browser.
installWindowChrome()

createRoot(document.getElementById('root')!).render(<><App /><WindowControls /></>)
