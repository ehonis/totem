import { defineConfig } from 'vitest/config'

// Test files without JSX that still need a page (window, document, localStorage).
const NEEDS_DOM = [
  'apiCoalesce',
  'approvalCode',
  'backgrounds',
  'chat/about/start',
  'chat/draftsWeb',
  'chat/handoffList',
  'chat/openFile',
  'chat/prefsRace',
  'chat/storeCache',
  'chat/storeOverBudget',
  'chat/storePerf',
  'chat/storeQueueOrder',
  'chat/storeRaces',
  'chat/storeReplay',
  'chat/storeSend',
  'chat/storeWake',
  'chat/storeWakeRetries',
  'chat/threadChoice',
  'chat/threadFind',
  'chat/threadPages',
  'chat/useChatDrafts',
  'desktop',
  'downloads',
  'feed/stageInput',
  'home/admin/api',
  'links',
  'newBuild',
  'shortcuts',
  'todos/byFolder',
  'totems/status',
  'work/extraTasks',
]

export default defineConfig({
  test: {
    environment: 'jsdom',
    // Making a jsdom page costs each file about half a second of CPU, and most .test.ts files
    // are plain logic that never looks at it: they run in Node. Add a file that tests anything
    // behind a page to NEEDS_DOM: most fail without one ("window is not defined"), but code
    // guarded by `typeof window` just takes its other branch. The first match wins.
    environmentMatchGlobs: [
      ...NEEDS_DOM.map((name): [string, 'jsdom'] => [`src/${name}.test.ts`, 'jsdom']),
      ['src/**/*.test.ts', 'node'],
    ],
    setupFiles: ['src/todos/test-setup.ts'],
    include: ['src/{components/settings,todos,calendar,chat,messages,totems,sources,lists,connections,cliproxy,dev,work,tasksnav,habits,productivity,home,snooze,feed,finance,analytics,fleet}/**/*.test.{ts,tsx}', 'src/*.test.{ts,tsx}'],
    // A test that hangs still fails; one on a busy runner gets time to finish. At the
    // default 5 s the tests that load a whole page failed when the runner was shared.
    testTimeout: 20_000,
    // Heroicons' index is 650 files, which every test file that draws an icon opened one
    // by one. Bundled once here, it is one file.
    deps: { optimizer: { web: { enabled: true, include: ['@heroicons/react/24/outline', '@heroicons/react/24/solid'] } } },
  },
})
