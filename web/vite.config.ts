import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { buildVersion } from './build-version.ts'
import { precompress } from './precompress.ts'
import { pageCss } from './page-css.ts'
import { serviceWorker } from './sw-build.ts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

// Built to web/dist and served by bridge.ts on :8787. The dev-server proxy below
// is only used if you run `npm run dev`; in the shipped setup the bridge serves
// both the static app and the /api endpoints from the same origin.
export default defineConfig({
  // pageCss: lazy pages' styles stay in the first sheet, in order (page-css.ts); only
  // the Home admin's and the voice test's own lazy parts may have sheets of their own.
  // serviceWorker: src/sw.ts, its types stripped, at /sw.js with no hash (sw-build.ts).
  // precompress: a .br and .gz beside each text file, which the bridge serves (http/static.ts).
  plugins: [pageCss({ splitSheets: ['AdminView', 'VoiceTest'] }), react(), tailwindcss(), serviceWorker(), precompress(repoRoot)],
  // Shown in the rail: goes up by one with every merge to main (build-version.ts).
  define: { __TOTEM_VERSION__: JSON.stringify(buildVersion(repoRoot)) },
  server: {
    proxy: {
      // `ws: true` so the terminal panel's WebSocket (/api/terminal/ws) proxies
      // too — without it the socket 404s under `npm run dev` while every other
      // /api call works, which is a confusing way to lose an afternoon.
      '/api': { target: 'http://localhost:8787', ws: true },
      '/health': 'http://localhost:8787',
    },
  },
  // noVNC (the Screen view) uses top-level await, which Vite's default target
  // (Safari 14 era) cannot emit. These are the first versions that run it.
  build: {
    outDir: 'dist',
    // Not emptied: a deploy builds minutes before the bridge restarts, and a window
    // still on the last build fetches its lazy pages by their old names. The build's
    // last step removes hashed files no build has written for a week (precompress.ts).
    emptyOutDir: false,
    target: ['es2022', 'chrome89', 'edge89', 'firefox89', 'safari15'],
  },
  // Keep the Office workers and WASM next to their modules in development.
  optimizeDeps: { exclude: ['@silurus/ooxml', '@silurus/ooxml-legacy-office', '@silurus/ooxml-opendocument'], esbuildOptions: { target: 'es2022' } },
})
