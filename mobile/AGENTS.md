# AGENTS.md — Totem for iPhone

The native client for the Totem bridge. It recreates the web dashboard's **phone** layout
(`../web`, served by `../bridge.ts`) one to one, and uses native mechanics where a phone
has them: the push drawer follows your finger, detail views are page sheets, "…" menus are system menus,
lists swipe, and toggles and completions give haptic feedback.

## Expo has changed — do not trust memory

This is Expo SDK 57 (React Native 0.86, expo-router). Before touching an Expo API, read the versioned docs:
append `.md` to any docs.expo.dev URL, starting from https://docs.expo.dev/llms.txt.
Use `npx expo install <pkg>` for dependencies so versions match the SDK.

## How it fits together

- `src/lib/` holds the web's logic, ported nearly verbatim at the **same relative paths** as
  `web/src/`: `api.ts` (every bridge call, same names), `chat/store.ts` (threads, SSE streaming, outbox,
  resume, steer), `todos/`, `settings.ts`, `toast.ts`. When the web changes one of
  these, port the change the same way. Only fix what React Native needs (no `window`, `document`,
  `navigator`; no `Blob` object URLs).
- `localStorage` is real: `src/lib/boot.ts` installs expo-sqlite's synchronous localStorage before
  anything else loads, so the ported code's caches and outbox persist unchanged.
- `src/lib/connection.ts` holds the bridge base URL and the secret. The secret lives in the keychain
  (expo-secure-store), never in localStorage. Every request goes through `bridgeFetch`/`bridgeUrl`.
- Chat private input (`src/features/chat/SecretCard.tsx`) uses `secureTextEntry` by default. Keep
  `src/lib/chat/useSecret.ts` identical to the web hook. Only the pending form holds typed values.
  Submit once through `POST /api/chat/secrets` with the approval code, never through chat drafts,
  the outbox, ordinary questions or a follow-up message.
- Every GET in `api.ts` goes through the on-disk cache (`src/lib/httpCache.ts`, its own SQLite file via
  `httpCacheStorage.ts`, memory only in the web preview). An answer is kept only when the bridge tagged it
  with an ETag (`http/etag.ts`'s allow list), keyed by bridge URL, a hash of the secret, and path; 200
  entries at most, the least recently used evicted first. Each GET sends `If-None-Match`. A 304 answers the
  stored body (its new savedAt reaches the disk at most every ten minutes). So does anything that is not the
  bridge's answer: a network failure, no answer within 8 s, a 502/503/504, a Cloudflare Access response, or a
  200 that is not JSON (a captive Wi-Fi page). React Native's `fetch` resolves only once the whole body is
  in, so the 8 s covers the download too. A caller that holds something newer than the disk passes
  `{ stored: false }`: the stored body still answers a 304, the 8 s deadline is off (its own `deadlineMs`,
  45 s for the list, fails instead), and a failure throws as if nothing were stored. The chat list (`getThreadSummaries`) does: its stored copy is older than the
  store's own, and answering it once dropped every chat begun since it was saved, from the drawer and its
  folders, until a list came through. The projects list (`listProjects`) does too, for the same reason, but its
  stored copy is what the store starts from (`lib/chat/projectList.ts`, `seed()` in `initChat`), so the drawer's
  projects and folders, and the chats filed in them, are there on a cold start before a weak connection answers.
  A list asked for before the phone's own change to a project (made, renamed, deleted: `takeChange`) is dropped,
  and one that is not a list (a captive page) keeps what the store has. A chat's latest window
  (`getThreadPage` without `before`) does too, 45 s: a window with sub-agents ran to hundreds of KB (it is read
  `agents=brief` now, below), missed
  the 8 s on a phone connection every time, and each read answered the copy stored when the chat was opened
  mid-reply, so a finished reply showed its sub-agents "running" for hours. The store paints the stored
  window itself (`peekThreadPage`) only when it holds none, and `mergeSummary` keeps an opened chat stale
  (it keeps its own `updatedAt` and count, and a reply it holds `streaming` that the summary shows finished counts too) until a window is actually taken.
  Every caller gets its own parsed copy. Screens draw the stored
  body first through the `peek*` twins beside the getters (`peekTodos`, `peekHabits`, …; Overview and the
  todos, habits and lists stores), then revalidate. While any screen shows a stored answer, the top bar
  (`Screen.tsx`) says "Offline · updated 5m ago"; the web has no such line. It goes once a call that began
  after the failure gets the bridge's own answer (a fresh GET of that path, or any write answered with JSON;
  not a captive or Access page). A 304 that lands after a newer answer leaves the newer one in place. Signing out or switching
  bridge or secret empties the cache (`subscribeConnection` in `api.ts`): disk writes run in one queue, so the
  clear lands after any write already under way, and a GET still out then rejects with `AccountChangedError`
  (named `AbortError`) rather than answering for the old account; screens and stores drop it silently
  (`isAccountChanged` in `api.ts`). Its tests run under the bridge's `npm test`
  (`src/lib/httpCache.test.ts`): keep `httpCache.ts` free of React Native imports.
- The chat list is pulled one at a time (`syncThreads` is `oneAtATime(pullThreads)`): a call while one is out
  waits, then one more pull runs for every caller in between, so slow downloads queue rather than throw each
  other's answers away. A chat this device followed a run in stays when a list asked for before that run
  ended leaves it out (`runLeft`); a later list is the word.
- Chats load as the web's do (docs/chat.md → Loading chats): the drawer from summaries, a chat's
  latest window on opening (`loadThread` in `lib/chat/store.ts`, drawn first from the stored answer via
  `peekThreadPage`), earlier pages read as he scrolls up near the first message held (`onNearStart`, 1.5 screens; the header
  is a spinner, or Try again after a failure), and every chat opening at its end
  (`ChatFrame`; a Search hit lands on its message instead). The list stays hidden until it has landed
  there (ready, and within 2 pt of the end; 700 ms at most), so rows are never seen moving into place, and a row is
  hidden until measured (`experimental_hideItemsUntilMeasured`), or a tall one is drawn over its neighbour for a frame. `lib/chat/history.ts` is the
  web's file byte for byte (`features/chat/history.shared.test.ts`): change it on the web and copy it.
  A chat stream silent past 50 s is dropped and re-attached (`lib/chat/api.ts`). A new chat's page shows
  Recent chats under its greeting (no starter prompts) (`features/chat/RecentChats.tsx`, `lib/chat/recents.ts`; the Overview no
  longer has it or the ask box): chats with a composer
  draft first, then the ones opened (`totem.chat.opened.v1`) or answered last. A chat with a draft
  stays out while settled, by the drawer's manual and automatic rules. Undo brings the draft back.
- Saved drafts are the web's (docs/chat.md → Drafts → On the iPhone): `lib/chat/drafts.ts`, `draftSync.ts`, `draftsShared.ts` and
  `refs.ts` are the web's files byte for byte (`features/chat/drafts.shared.test.ts`): change the logic on the web
  and copy it. `appDrafts.ts` stops the old bridge's exchange on a connection change and refreshes on foreground.
  The version and clocks for `/api/chat/drafts` travel with the local record. `lib/chat/draftsApp.ts` is the app's storage (a record per bridge, saved as the app leaves the
  foreground; tested by `draftsApp.test.ts`), one store in `features/chat/appDrafts.ts`, the chat screen's draft in
  `features/chat/useChatDrafts.ts`, the drawer's rows in `features/chat/ChatsNavDrafts.tsx`. A new way to write a
  draft goes through that store, never localStorage. `lib/chat/storeDrafts.test.ts` runs the real chat store in
  node behind loader hooks that stand in for React Native and the bridge calls.
- The approval code (`src/lib/approvalCode.ts`, ported from `web/src/approvalCode.ts`) is kept in the
  keychain beside the secret and sent by `api()` as `x-totem-approval-code`, on the approval routes
  only. The app signs in with the bridge secret, and the bridge refuses that alone on every approval
  route, so **approving anything from the phone needs the code**, even on an install that still
  approves from the web's signed-in session. Settings → Security sets one (with the password) or takes
  one set elsewhere; the Inbox shows a banner when this phone cannot approve. It is stored with the base
  URL it was entered for and dropped when the app connects to another server; signing out forgets it.
  An accept sends back the inbox item's `digest`, so a proposal that changed since it was listed is refused.
  The Inbox stays mounted behind other pages, so it reads its list again each time it is shown, when the
  app comes back to the front and when a notification names a proposal (`screen.test.ts` runs the screen).
  The approval card in a chat (`features/chat/InboxCardRow.tsx`, the web's twin; `docs/chat.md` → Approval
  cards) accepts the same way, through the same `resolveInboxItem`, with the owner's optional note.
- `src/theme.ts` holds the web's CSS variables (`--bg` → `colors.bg`). `src/ui/` holds the building blocks:
  `T` (text), and `kit.tsx` with Btn, IconBtn, Card, Chip, Segmented, Input, Toggle and Empty. `menu.ts` has native
  menus/confirms, `haptics.ts` has haptics, `Markdown.tsx` draws Markdown with T3 Code's native text renderer (Gotchas), `BridgeWebView.tsx` shows a bridge page
  in a locked-down WebView (Gotchas), and `ToastHost` reads the same toast store
  but draws errors only (a deliberate difference from the web: success and info toasts, Undo included, are dropped as
  they arrive, a success keeping its haptic; anything that needs the owner to act, like Access asking to sign in
  again, is pushed as an error). The inline Undo line (`features/todos/detail/bits.tsx` `UndoLine`) closes
  after 8 s, except while a screen reader runs: then VoiceOver is moved onto it, it stays two minutes unless
  replaced or dismissed with the escape gesture, and the magic tap runs its Undo.
- The keyboard goes down as the drawer starts to open, by swipe or Menu, in one place: `DrawerContent` in
  `(app)/_layout.tsx` watches the drawer's progress (`useDrawerProgress`) and calls `KeyboardController.dismiss()`
  on the step `shell/drawerKeyboard.ts` names. The composer rides the keyboard over the drawer, so a keyboard left up
  covered half of it. KeyboardController resigns whatever holds the keyboard, not only the input React Native's focus
  tracker knows, which is all `Keyboard.dismiss()` blurs. A new way to open the drawer needs nothing more.
- The bottom tab bar is iOS's own (`src/app/(app)/(tabs)/_layout.tsx`: expo-router's `NativeTabs`, a
  `UITabBarController` through react-native-screens, already in the build, so it ships over the air): a deliberate
  difference from the web's phone layout, after ChatGPT's. iOS draws its liquid glass, the selection, the haptics and
  the motion; never rebuild it in JavaScript (a custom capsule felt a beat late and never like real glass). Icons only,
  SF Symbols matching the rail's Lucide glyphs (messages-square, list-todo, newspaper, layout-dashboard), the one
  place a page's glyph is not from `navIcons.tsx`, because a system tab bar takes system symbols. Tabs, each with its
  `accessibilityLabel` (a hidden label leaves VoiceOver nothing to read): Chat, Productivity, Feed, Overview, and
  nothing else, so iOS centres the bar (no `search`-role tab: its separate circle pushed the bar off centre). Every
  tab is always shown: changing a trigger's `hidden` remounts the native bar. Chat tapped on the chat starts a new chat,
  Overview tapped on a page under it goes back to the Overview. Productivity (`(tabs)/productivity/`) and Overview
  (`(tabs)/(overview)/`, holding Totems, Fleet, Home, Money, Analytics, CLIProxy, Inbox and Brain, which its app row and the drawer's More open, and the
  drawer's Search and Settings, so the bar stays there and leads back) are each a
  JavaScript `Tabs` with no bar, so their pages stay mounted and switch at once; Productivity first opens on Habits
  and after that comes back to the tool last open (iOS keeps a tab's page), and its
  tools switch from `features/productivity/ToolSwitcher.tsx` at the top of the page (Habits, Tasks, Calendar, and All
  tools for the hub, whose tiles reach the rest). Feed shows its "Turn it on" page while the Feed is off. The Overview
  tab wears the inbox's proposal count, or a dot for a totem's waiting report. The Overview's app row (`features/overview/apps.ts`)
  repeats neither the bar nor the drawer's own buttons, and its limits line is the web's (`lib/components/overview/limits.ts`, a byte copy). Pages scroll under the bar (iOS's automatic insets are off,
  `disableAutomaticContentInsets`) and pad their foot by `FAB_CLEARANCE`; `Screen` darkens the foot behind the bar
  with `BAR_SCRIM`, as the chat's dock does under its composer, so the glass never sits over a page's text. Inside a tab the safe-area bottom inset
  includes the bar (each tab has its own `SafeAreaProvider`), so `useTabBarSpace()` in `Screen.tsx` is the bar's
  reach: Feed's cards end above it, the chat's dock keeps its gap under the composer (`dockBottom`),
  the dock, the list (`keyboardOffset`) and the greeting rise by the keyboard less that gap, `Screen` lifts the toasts
  by it (`bar` in `ui/toastFloor.ts`), and Tasks' "+" floats just above it and lifts them past itself (`raise`). A
  `Modal` opened inside a tab covers the bar and wants the window's inset: `ui/windowInsets.ts`.
- `src/shell/` is the frame: `AppDrawer` (the sidebar, the whole screen wide, with a close button in its head: Search, which opens the Search
  page, and More, a system menu of the pages the tab bar has no room for (`more.ts`, whose test fails on a page with no
  way in), by the wordmark; then the chats in one scroll; a foot floating
  over the scroll's end with the list's Snoozed and Settled buttons, which open `features/chat/ShelfSheet.tsx`, and New
  chat and Settings on the right; no page rows: the tab bar has the main pages and More the rest;
  totems' chats are not in the list), `Screen` (top bar with the AI usage pill on the right, where the web phone bar has new chat, which is
  the Chat tab tapped on the chat, or the drawer's New chat; voice mode starts from the home-screen quick action), `nav.ts` (`navigateTo` takes the
  web's tab/app ids, `openChat`, `newChat`, `startVoice`), `routes.ts` (where each id lands, pure and
  tested by `routes.test.ts`), `ToolIcon` (each tool's mark), `quickActions.ts` (home-screen long-press).
- `src/app/` holds routes only. `(app)/` is the drawer around `(tabs)`, the tab bar and every page in it. Route groups leave the URLs alone, so `/fleet` is still `/fleet`. Pushed screens and sheets
  are files directly under `src/app/` and set their own presentation with `<Stack.Screen options>`.
- `src/features/<area>/` holds the screens. **Each Productivity tool is its own page** at the web's
  path (`(app)/(tabs)/productivity/todos.tsx` is `/productivity/todos`, and so on for calendar, habits
  and lists): `ToolPage` in `features/productivity/ProductivityScreen.tsx` gives it a `Screen`
  titled with the tool's name (`TOOL_LABELS`: Tasks, not Todos; the ids stay the web's) and its own glow,
  and mounts the tool's `features/productivity/<Tool>View.tsx` with `active` = the page is focused
  (`useIsFocused`, so it is false under a pushed sheet too, and a tool that reloads on becoming active
  revalidates when its sheet closes; the old pager kept it true). They are pages of a bar-less tab navigator,
  not a stack over the hub, because it keeps a visited page mounted: switching back is instant and keeps scroll, drafts
  and a recording in progress, and the left-edge swipe always opens the drawer. A mounted page's glow
  holds still while it is out of view. `/productivity` itself is the hub, one tile per tool, two by two (`hubRows`), with a number
  (`glance.ts`, Overview's rules) read from the tool's own store once its page has loaded, else from the
  GET cache, and never from a bridge call of its own; a cached answer from an earlier day or week shows no
  number. It forwards the old pager's `/productivity?app=<id>` to that page. Goals, Recs and Journal are gone: a link to one (a notification
  already on the phone, a saved landing tab, a deep link, which `src/app/+native-intent.ts` rewrites) opens the hub
  (`isRetiredApp` in `routes.ts`). The Productivity tab
  opens Habits; the hub is the switcher's All tools, its tiles being the way to every tool now the drawer has no
  tool grid; Tasks' "…" menu (All tools) and a link to `/productivity` reach it too.
  `navigateTo('todos')`, `{ tab: 'productivity', app }`, notification links (`destination.ts`) and the
  landing-tab preference all go through `routes.ts`. The landing page defaults to Chat (`DEFAULTS.landingTab` in
  `lib/settings.ts`); a phone set up before keeps Overview: one that ever changed a setting stored it, and `load()`
  writes it once for a connected phone with no settings saved.

- **Liquid glass** (`src/ui/glass.tsx`, `expo-glass-effect`, already in the build): the drawer's foot, the composer
  and the shelf sheet (the tab bar's glass is iOS's own). `GlassButton` is a pressable glass shape with a solid `fallback`
  for iOS before 26, and `GlassGroup` (a `GlassContainer`) melts shapes within `spacing` into one, so neighbouring
  buttons read as one piece; keep a row of floating buttons in one group. A sheet is glass when its route uses
  `glassSheet` in `src/app/_layout.tsx` (a formSheet over a clear screen, which iOS 26 draws in glass) and its content
  is clear too; rows on it pass `glass` to `ThreadItem`, which is clear at rest and takes its solid fill the
  frame it starts to move (its swipe progress copied on the UI thread), so the actions never show through its text.
- **Over-the-air updates arrive without a cold start** (`shell/otaUpdates.tsx`, rules in `shell/otaPolicy.ts`):
  expo-updates on its own checks only at launch and applies at the next launch, and iOS keeps the app suspended for
  days, so a merge once seemed not to reach the phone. Coming back to the foreground checks (at most every 10 minutes)
  and fetches an update or a rollback; a fetched one is applied on a return after 30 minutes away, only on the
  Overview or an open chat (`safePage`: the pages whose every input saves as it changes or holds the reload; any other
  page, sheet or editor may keep edits only in memory), with no input focused (a chat excepted: its drafts are flushed
  just before, `onBeforeReload`), and only if nothing lands in the 1.5 s after (a
  tapped notification, a quick action calling `noteArrival`, a link that moves the page or chat). Before reloading it
  notes the page and chat, and the next launch goes back there (`resumedFromUpdate`) and skips the quick action the
  app was first cold-launched from, which the native module never clears. Anything else a reload would lose takes
  `holdReload()` while it lasts (voice mode, dictation, a queued
  message or sent message being edited, an inbox card's note, unsent answers to an agent's questions, an edited
  LinkedIn draft); a chat not started yet is never reloaded under. An input added to the Overview or the chat screen
  that keeps unsent words only in React state takes a hold too; widening `safePage` needs the same audit of that page. A build from
  before this code needs two cold starts once to pick it up.
- **The drawer's chats** (`features/chat/ChatsNav.tsx`, docs/chat.md → The chats panel): the web chats panel, T3 Code's
  flat list. Every chat in every project and folder on one list (unsent drafts, Pinned, the chats still in play latest
  first, then Working), each a card with its place, its status in words and its linked task (`features/work/TaskBadge.tsx`,
  a tap opens the task's page); Snoozed and Settled are the foot's buttons, which open `ShelfSheet.tsx` on one shelf for
  the whole scope. The shelves and scope are `lib/chat/sidebar.ts`, the web's file byte for byte
  (`features/chat/history.shared.test.ts`, with `settle.ts`). The scope button (All chats, Home, a project or folder;
  a native menu, so folders are indented rows, never a submenu) is kept per device in `features/chat/chatsScope.ts`
  under the web's key, and New chat (`shell/nav.ts` `newChat`) starts in the scoped project, else at Home. A chat whose
  linked task is done settles once read, as T3 settles a merged PR (`settle.ts` `taskDoneSince`, from the bridge's
  `taskDoneAt`); every task status call in `lib/api.ts` goes through `toldTasks`, which makes the chat store read the
  list again (`onTaskStatus` in `initChat`), so a new call that finishes or reopens a task goes through it too.
  Settling the chat the chat screen shows (a row's swipe or menu, the title menu, the running chats) opens the next
  chat in the drawer's order, else the scope's new chat: every Settle goes through `settleThread` in
  `features/chat/threadOps.ts` (never the store's directly), which reads the order the drawer publishes
  (`publishDrawn`, from `drawnOrder` in `sidebar.ts`; `features/chat/settleOpen.test.ts`). Its Undo is the app's Undo
  line (`features/work/undoDock.tsx`, handed in as the store's `showUndo`, since the app drops info toasts): in the drawer's
  foot when the drawer is open, else on the chat screen (`<DockedUndo where="chat" />` in `ChatScreen.tsx`), because a
  closed drawer stays mounted off screen and a line there runs out unseen. The line's state is `features/work/undoDockState.ts`
  (pure, node-tested): the drawer says whether it is open (`setDrawerOpen`), and `dockOf` draws a chat line in the drawer's
  foot while it is open, so the one line follows what he can see. The stores share `createShelfSync`
  in `settle.ts` to keep Settle and Undo saves in order and prevent overlapping reads from undoing them.
  A reply waits for those saves before leaving the device. Stop cancels it while it waits, leaving Retry available.
  Follow-ups stay in the composer until the bridge confirms that the first message started.
  Recent / By task at the top (`features/chat/chatsOrder.ts`, By task by default) is the app's alone; the web
  dropped the switch, its Working shelf and its chat cards, and always draws tasks with their chats.
  `lib/tasksnav/lists.ts` is the web's `tasksnav/lists.ts` byte for byte (`features/work/shared.test.ts`), and
  `features/chat/TaskRows.tsx` draws a task's group and the next tasks (ring = Done, tap = new chat for it, swipe
  right = Done, swipe left = Open (and Snooze on a sheet row; a task is not snoozed), long-press = all of those;
  `snoozeTask` in `features/work/state.ts`).
- **`$` in a new chat** (docs/chat.md → On the iPhone): the composer's `$` menu is the web's,
  over `lib/chat/destinations.ts` and `destinationRows.ts`, the web's files byte for byte
  (`lib/chat/destinations.shared.test.ts`); they read no store (the snooze options are handed in),
  so node loads them. Places, tasks, ghost, models, `$pin`/`$snooze` (chips over the box, sent with
  the first message) and "New folder …", which asks inline in place of the menu (Cancel, Create or
  Start there) before `createProject` runs with `{ open: false }`; `pickDestination` in
  `features/chat/useChatDrafts.ts` moves the draft (and tells the screen its new key, `onMoved`, so
  `$pin`/`$snooze` go along). `$` skills follow the places; a started chat gets none of it, and its
  composer reads no task board (`useWorkTasksWhile` in `features/work/state.ts`, on only while the
  `$` menu is open). Not yet: `$task`'s task line.
- **Tasks and chats** (`src/features/work/`): the task store the Tasks page uses (`features/work/state.ts` derives the
  WorkTasks, it keeps no copy; `lib/work/groups.ts` is the web's `work/groups.ts` byte for byte,
  `features/work/shared.test.ts`). A task opens its page (`todo/[id]`), whose Chats section is the web card's;
  a chat's task strip and Link to task… sheet (`chat/task`) link chats to tasks through `linkTask`/`startTaskDraft`
  in `lib/chat/store.ts`. The drawer's Undo line is docked in its foot (`undoDock.tsx`).
- **Habit day edits** use `lib/habits/dayEdit.ts`, a byte copy of the web helper.
  Both Habits and Overview compare with the entry at sheet opening. Send count
  steps as deltas and only changed notes and readings. A blank that clears an
  existing reading sends null. An untouched reading may have changed on the bridge.
  Both sheets use `dayEditors` in `lib/api.ts`, and every habit write in `lib/api.ts`
  (log, create, update, reorder, delete) goes through it one at a time. It keeps an
  uncertain submission and its `editId` through dismissal and reopen in either tab,
  resends it byte for byte before any later write, and sends later changes under a
  new ID. A read that overlaps a write never becomes the baseline. The two cached
  habit windows are forgotten when a write is sent and answered, and a GET already
  out then neither stores nor falls back (`forget` in `httpCache.ts` bumps a per-path
  generation). Each sheet passes the habit's `createdAt`, so a recreated habit drops
  the old edit. Switching bridge or signing out clears pending edits.
- **Sub-habits**: `lib/habits/groups.ts` is the web's file byte for byte
  (`lib/habits/groups.test.ts`). A habit with sub-habits is a group: every view reads the payload through
  `foldGroups` (a group becomes a daily habit counting its sub-habits done) and lists rows with `habitTree`, so a group
  is one row in every count (the Habits page's Today bar, `rowsProgress`; the Overview; the hub tile, `glance.ts`). Its
  card holds its sub-habits' rows (`features/habits/HabitRow.tsx` `group`/`nested`), its check (`GroupCheck`) logs
  `complete` and its undo line sends `groupToggle(...).undo`; its streaks count whole days (`wholeDays`), and a day
  picked in its grid steps the page to that day. The form's "Part of" files a habit under one; `/habit/new?parentId=`
  starts one there. The morning check-in asks a group's sub-habits, never the group.
- **Feed** (`src/features/feed/`, docs/feed.md): Feed is the tab bar's third tab. `lib/feed/types.ts` and `model.ts` are
  the web's files byte for byte (`features/feed/shared.test.ts`). The page is the daily deck: a paging
  scroll view (`DeckPager.tsx`), one card a swipe, only the near ones drawn, and an end card. What it does with the
  bridge is `deckSession.ts` and what a scroll or drag means is `deckPlay.ts`, both pure and tested in node; Kept and Ask
  are page sheets, which say their own errors because a toast is hidden behind them. A picture's `source` object must be
  kept between renders (`useMemo`), or expo-image fetches it again on every one. Roundups put the topic icon, title and optional Discovery label over a full-width
  authenticated cover, with the brief and story links below. A missing or failed cover uses the compact header. While summaries
  are in progress the app re-reads the edition without hiding its cards. Videos play in a WebView kept to the youtube-nocookie embed (`VideoPlayer.tsx`, an iframe twin
  for the web export), reads open in a native sheet (`Reader.tsx`).
- **Home** (`src/features/home/`, docs/home.md → Home in the iPhone app): the web's Home tab, opened from the Overview's
  app row (after Fleet) only while Home Assistant is set up. `lib/home/types.ts`, `state.ts` and `automationModel.ts` are
  the web's files byte for byte (`lib/home/shared.test.ts`). One store (`homeStore.ts`, tested in node) holds the live
  stream while the Home page is in view (`useHomeFocused`) or a Home sheet is open, and the app is in front. Sliders are SwiftUI's (`Level.ios.tsx`, `@expo/ui`);
  `Level.tsx` is the web preview's stand-in. Alarms (`features/home/alarms/`) are the web's
  alarm editor: a pushed page and an editor sheet over `lib/home/alarms/{types,model}.ts`, the
  web's byte for byte (`lib/home/alarms.shared.test.ts`, which also runs the model against the
  bridge's `home/alarms/spec.ts`); the push's `/home/alarms#<id>` lands there ringing.
  Admin (`features/home/admin/`, the wrench on Home's head): the `home/admin` sheet and `home/integration` for
  adding an integration, over `lib/home/admin/flowModel.ts` and `types.ts` (the web's byte for byte,
  `lib/home/adminShared.test.ts`); every write, and reading a flow, carries the approval code
  (`lib/approvalRoutes.ts`).
- **Money** (`src/features/finance/`, `docs/finance.md`) opens at `/money` from Overview once configured.
  Settings → Connections › Accounts takes the Plaid keys and opens Hosted Link in the system browser.
  The phone checks for completion on return. Setup, linking, relinking, archive/restore and manual scores carry the
  approval code. The Advisor buttons resolve inbox proposals for the owner to carry out by hand.
  Pull to refresh reads Totem's latest data, Sync requests new data. The app remembers only the
  hide-balances preference on disk for this page (`privacy.ts`, which Analytics' Spending follows too). `lib/finance/{types,cashflow,useCashFlow}.ts` are the web's
  files byte for byte (`features/finance/shared.test.ts`), including the net-worth trend and daily, weekly, monthly and yearly cash flow chart. The current calendar year is labeled YTD. Tap a period to see its totals and transactions. When `totals.estimate` is present, show its net worth and matching subtotals, label the estimate and show the oldest balance age. Reserve Stale for readings over 24 hours old or undated. Surface connection errors immediately, including in Settings. The trend stays confirmed only.
- **Analytics** (`src/features/analytics/`, `/analytics` under Overview; docs/analytics.md → The page on the iPhone): the
  dashboard's reports in its groups (Overview, Work, AI, Health, Money, Machines) under one set of dates, stepped with
  the arrows or a pull sideways. The section and the dates are the route's params (`section`, `range`, `on`, `from`, `to`,
  `compare`; `DATE_PARAMS` in `shell/routes.ts`), so `/analytics/<section>?…` links open here on their dates.
  `lib/analytics/` is the web's pure files byte for byte (`analytics.test.ts`): change them on the web and copy them.
  AI → T3 Code uses the web’s `t3.ts` for daily cost and tokens, provider and model totals, cache savings and speed.
  Tap a day in Breakdown to open it. The app only asks the bridge, never a T3 server directly.
  Everything reads through `useReport` (`page.ts`) and is drawn in a `Part`, which has every state and keeps its room.
  Answers stay out of the disk cache. Pages are offered by what the bridge lists (`catalog.ts`), so an older one hides
  what it lacks. A chart is one adjustable element for VoiceOver, with its figures as a list behind the table button.
- **CLIProxy** (`src/features/cliproxy/`, docs/cliproxy.md → On the iPhone): the web's `/cliproxy` page as a page under the Overview tab, reached
  from Overview, Analytics → AI › CLIProxy or the usage sheet’s "Forecast and logins", only once the bridge has a proxy set up
  (`useCliproxyConfigured`). The graphs open on Weekly and also offer Combined, including sideways. “Used recently” includes successful health checks. Below the graphs are each login's windows. The page is **read only**: every change to a login is an
  approval route the app does not send, so the foot opens the dashboard. The pool model, the chart's layout and the cards'
  figures are the web's files byte for byte (`lib/cliproxy/pool/`, `lib/usagePools.ts`; `features/cliproxy/shared.test.ts`):
  change them on the web and copy them. `PoolChart.tsx` draws that layout with react-native-svg. In the page a press-and-hold
  then drag walks the crosshair (so a swipe still scrolls; the page stops scrolling while a finger works a chart), a tap reads
  a moment, two fingers pinch and slide (`chartGestures.ts`), a double tap shows the whole range. Each card's corner button
  opens `LandscapeGraphs.tsx`: the chart a quarter turn round, full screen, where a drag walks the crosshair at once. The app is
  portrait-only, so nothing native rotates: the view is drawn turned and the owner turns the phone (which way is a button,
  kept per phone), so it ships over the air and no other screen can end up sideways. History is read on focus and every five
  minutes in view (the web: two), gzipped by the bridge.
- **Settings** (`src/features/settings/`) is the web's sections in its groups and order (`lib/components/settings/sections.ts`
  and `searchIndex.ts` are byte-for-byte copies of the web's), drawn as iOS grouped lists from `features/settings/ui.tsx`
  (`Section`, `Row`, `Switch`, `Picker`, `Field`, `Notice`): a row keeps the web's id, so a search hit or a
  `/settings/<pane>#<row>` link (`paneRoutes.ts`, which also sends retired panes where they went: AI → Providers,
  Integrations → General, Jobs → Totems) scrolls to it. Keyboard is left out (leader keys need a physical keyboard), and
  so are Voice's Reading aloud (the app has no read-aloud) and Appearance's Compact density (no screen has a denser
  layout); `search.ts` lists them. The rules behind Activity's folding, skill rows, push devices and login rows are the web's files
  byte for byte (`activityLog`, `useActivityLog`, `skillRows`, `pushDevices`, `loginRows` in `lib/components/settings/`).
  Notification history follows Notifications. Detail screens are routed from
  `app/settings/*` and live under `features/settings/` (an account, a skill, a connection, Edit tracking, the log sheet).
  A screen with unsaved edits asks before Back or the edge swipe drops them (`useDiscardGuard`). Chat › Snooze options
  and Tasks › Snooze options are the web's editor (`features/settings/SnoozePresetsRow.tsx`, times typed as 13:00 like
  Retention's); every snooze menu reads its list through `features/snooze/options.ts` (chat store prefs, the task
  board's preferences), and a native menu action carries its preset and shown wake (`snooze:<id>@<ms>`) so a press is
  worked out again then (`snoozeWake`, which toasts "1:00 PM has passed. Choose another time." for a time gone since),
  as the web's `pickSnoozePreset` does; the sheet row page uses it too (tasks themselves are not snoozed). Appearance › Background is
  read once at launch by `theme.ts` (StyleSheets are built at import), so a new palette restarts the app (the native splash keeps Original's colour until a new build); the app starts on
  Original where the web starts on True black, so an update repaints no phone. `paneRoutes.test.ts` checks that every
  search id the app keeps is drawn by its pane, and that the ported files still match the web's.

## Rules

- **The web is the spec.** Same sections, copy, order, colours and states as the web's phone layout
  (`@media (max-width: 720px)`). A difference must be deliberate and native (a sheet, a swipe, a system
  menu), not drift.
- **Except Productivity, where the phone leads its own UX** (epic #176). The tools there (Tasks, Calendar,
  Habits, Lists) are designed for the phone first: own pages, layouts and gestures
  that need not match the web. What stays shared is the logic ported into `src/lib/**` (`todos/board.ts`, `todos/format.ts` and `todos/parse.ts`,
  byte-for-byte copies of the web's, which `features/todos/` re-exports; `todos/state.ts`,
  `todos/types.ts`, the habit check-in…): new helpers may sit beside it, but an existing
  helper keeps returning what the web's does. The bridge contract does not move either: the same `api.ts`
  calls with the same payloads, and nothing that deletes, completes or snoozes loses its undo or its way
  back (recycle bin, snoozed, archive).
- **Never hand-draw an icon.** Heroicons via `src/lib/icons.tsx` (the web's names), Tabler via deep
  per-icon imports (`@tabler/icons-react-native/dist/esm/icons/IconX.mjs`, default export). A page's own glyph
  (the drawer's Search and Settings, the Overview's app row; the tab bar takes SF Symbols) comes from `src/lib/navIcons.tsx`,
  the web rail's Lucide table (`web/src/navIcons.tsx`); change both together. Brand art is
  rendered to PNG from the web's SVGs by `scripts/build-logo-assets.ts` (the app icon, splash and
  `assets/images/`); never edit those PNGs by hand.
- **Keep the bridge contract aligned with `bridge.ts`.** The app has no API of its own.
- Scrolling screens pad their foot by `FAB_CLEARANCE` so iOS's tab bar never covers the last row.

## Running, building, shipping

```sh
cd mobile && npm install                      # its own install; app.local.json first (README)
npx tsc --noEmit                                   # typecheck the app (strict, no Node types; tests, scripts/ and app.config.ts left out)
npx tsc --noEmit -p tsconfig.node.json             # app.config.ts and scripts/, with Node's types
node --test src/shell/*.test.ts src/features/*/*.test.ts src/features/*/*/*.test.ts  # pure logic outside src/lib (also in the root npm test)
npx expo export --platform ios --output-dir /tmp/x # proves the JS bundles
npm run start:tailscale                            # Metro on the Tailscale IP, for the dev client
```

- **Dev client:** `npx eas-cli build -p ios --profile development`, install it on the phone, then
  `npm run start:tailscale`. Rebuild it whenever a native module is added or `app.json` plugins change.
- **TestFlight:** `npx eas-cli build -p ios --profile production --auto-submit` (build number auto-increments).
- **Over-the-air:** `npx eas-cli update --channel production -m "…"` ships JS-only changes to installed
  TestFlight builds. `runtimeVersion` uses the fingerprint policy, so an update only reaches binaries
  whose native code matches. If native code changed, build again instead.
- **Which update is running:** the drawer shows the version and merge date beside the lowercase
  Space Grotesk Bold wordmark, as the web rail does (`<major>.<minor>.<commits on main>`, `web/build-version.ts`). The refresh button checks
  immediately for a compatible update and offers Restart once downloaded. Manual restarts skip the
  time away and keep the same page, draft, recording and navigation guards. The deploy stamps
  `src/lib/buildVersion.ts` with `node scripts/stamp-version.ts` (full history needed) right before
  `eas update`; the committed copy is unstamped and shows "dev". A hand-run `eas update` should stamp
  first too, and not commit the stamped file.
- **Tests and scripts are TypeScript that Node runs as it is** (type stripping, Node 22.18 or later), like
  the server: `*.test.ts` from the root test script, `scripts/stamp-version.ts` in the deploy.
  `app.config.ts` is transpiled by Expo itself (`@expo/require-utils`, to CommonJS, so `__dirname`
  works). Its file name is not part of the runtime fingerprint, only the config it resolves to.
  Those two are checked by `tsconfig.node.json`, never by the app's program, so a Node global (`Buffer`,
  `__dirname`) in `src/` still fails the app's typecheck.
  `mobile/.gitignore` *is* a fingerprint source: a change there, even a comment, forces an App Store build.
- The EAS project's slug is `vesper-mobile` (from before the rename). Keep it; the project id is bound to it.
- Web preview (layouts only): `npx expo export --platform web`, served beside a proxy to the bridge
  (it sends no CORS headers). Native-only modules need a Platform guard or a `.web.tsx` fallback.

## Gotchas

- `npx expo lint` installs ESLint and writes a config on the first run. For a read-only check, use the typechecks and tests above.

- **A platform file never imports its own base name.** Metro resolves `./Level` from `Level.ios.tsx` to
  `Level.ios.tsx` itself, so what it re-exports from there recurses on the first render (Home's sliders did, #338);
  typecheck, node tests and the web export all miss it. Put what both share in a third file (`LevelHead.tsx`);
  `import type` is erased and fine. `shell/platformImports.test.ts` resolves every platform file's imports as Metro does.
- iOS ATS allows plain http (`NSAllowsArbitraryLoads`) because the bridge is usually reached over
  Tailscale at `http://<100.x>:8787`.
- A 401 from the chat store's sync loop signs out (forgets the secret, keeps the address).
- The entry is `index.ts`, not `expo-router/entry`: a silent push launches the bundle headless,
  so the notification background task (`src/shell/pushDismiss.ts`) must be defined before the
  router loads. Keep that import first.
- A locked phone is not a signed-out app. A silent push can start the app in the background
  while the phone is locked, when the keychain refuses every read. A refused read taken as
  "no secret" once showed Connect, and the app stayed there until it was swiped away.
  `loadConnection` reads through `readWhenUnlocked` (`src/lib/readWhenUnlocked.ts`), which waits
  for the app to be opened and reads again. Only after reads keep failing with the app open
  (three tries) does it log, count the refused items as absent and show Connect; never sooner.
- `react-native-enriched-markdown`, `react-native-pager-view`, `@react-native-menu/menu` and `react-native-webview`
  are native-only. They need a dev build; Expo Go cannot run this app.
- **`ui/BridgeWebView.tsx` is the one WebView for bridge pages** (rules in `lib/bridgePage.ts`, tested by
  `lib/bridgePage.test.ts`; `docs/chat.md` → Charts in replies). Charts in replies use it; so should any screen that
  shows a page the bridge serves. Its one credential, the Access token, is the source's
  header, built once per mount for a bridge target only, so it goes with the first request and nowhere else: never
  attach a header, rebuild the source or reload the view. Keep `incognito`, `originWhitelist={['*']}` (otherwise the
  library hands other schemes to `Linking.openURL` before any guard runs) and every navigation through
  `bridgeNavigation` (the source URL loads once); inject no script, and read no message but the height, which only
  `onHeight` asks for. Never send the bridge secret: pages may be agent-written, and load from a signed URL.
- Building and submitting non-interactively needs the App Store Connect API key in the environment
  (`EXPO_ASC_API_KEY_PATH`, `EXPO_ASC_KEY_ID`, `EXPO_ASC_ISSUER_ID`, `EXPO_APPLE_TEAM_ID`,
  `EXPO_APPLE_TEAM_TYPE`); the owner keeps them outside the repo. Set `EXPO_NO_CAPABILITY_SYNC=1`:
  EAS's capability sync fails on an Apple API error, and Push Notifications is already enabled on the
  bundle id.
- **The install's identity is not in the repo.** The bundle id and the EAS project id live in the gitignored
  `app.local.json`, which `app.config.ts` merges into `app.json`. The repo-root `.easignore` uploads only
  `mobile/` to EAS, including that file. Never put an account, bundle id or project id back in a tracked
  file: this directory is published with the rest of Totem.
- `eas.json` is part of the runtime fingerprint. Editing it (even the `submit` block) after a build
  gives later `eas update`s a runtime the installed build doesn't have, and they never arrive. Check
  `npx expo-updates runtimeversion:resolve --platform ios` against the build's runtime before
  publishing; change `eas.json` only alongside a new build. `eas update` needs `--environment production`.
- `mobile/.gitignore` is in the fingerprint too (`bareGitIgnore`), byte for byte, comments included.
  Changing `node_modules/` to `node_modules` there moved the runtime off the installed build's and
  would have stranded every update after it, so ignore rules for the whole repo go in the root
  `.gitignore`, whose patterns already reach `mobile/`.
- The bridge's data changes shape with the web (e.g. a totem watch became `sources: []` in
  totem-private #60; the app still read `source` and crashed). When porting, read the current
  `web/src` on totem-private `main`, not an old checkout, and normalise old shapes the way the web
  does. Every screen sits under an error boundary (`src/shell/ScreenError.tsx`), so a mismatch shows
  an error on that screen instead of closing the app.
- **A link or file in a chat never opens a bridge URL in the in-app browser.** SFSafariViewController
  (expo-web-browser) can't send the bearer or the Cloudflare Access token, so behind Access it showed
  Access's login page unless Safari happened to hold a cookie. Every tapped link goes through
  `lib/links.ts` `classifyLink` (the web's `web/src/links.ts`) and `features/chat/openLink.ts`: a path
  on the box is signed by `/api/chat/files/link` and opened like a file, an `/api/` path is HEADed and
  opened, a dashboard path goes to its app screen (one the app has no screen for, like Dev or Messages,
  still opens in the in-app browser, as a notification's link does), mailto:/tel:/sms: go to
  `Linking.openURL`, and other sites reach the browser. `FileSheet` shows text, HTML and SVG source, OpenDocument text (from content.xml), tables, ZIP and tar listings, and a hex
  preview for unknown binary formats (`lib/chat/filePreview.ts`, copied from the web). `FileViewer`
  shows pictures through expo-image and opens PDFs, supported Office files and media in
  `ui/BridgeWebView.tsx` after checking the served type. Save or share downloads the original. Never load an HTML or SVG file in the web view by URL
  (`webViewSource`): the bridge serves those as downloads without a sandbox, and WebKit would run one as a
  page on the bridge's origin. `Markdown`'s
  links only report the tap (`onLinkPress`); the native text never opens one itself. The bearer and the Access token go to the
  bridge's own origin only (`headersFor`; `bridgeFetch` refuses any other), decided by one strict
  `originOf` (links.ts, also used by `destination.ts`): an authority with `\`, `@`, `%`, whitespace or a
  control character is never the bridge, because iOS's RFC 3986 parser and WHATWG URL read those
  differently. `FileViewer` and `FileSheet` take only a `/`-relative bridge path as their `url` param (a
  deep link can reach them). Tested in `lib/links.test.ts`.
- **A reply is native text, and nothing with a long press may wrap it.** `ui/Markdown.tsx` is
  `react-native-enriched-markdown`, T3 Code's build of it (MIT, Software Mansion; the tarball, its source commit
  and how to replace it are in `deps/README.md`), with T3's spacing and Totem's colours. A long press on the words
  selects them, a table and a code block scroll sideways and have their own menus, and a link has Open, Copy link
  and Share. A `Pressable` or a `MenuView` around a reply takes those touches first, so the reply's old long-press
  menu is gone: Copy, Regenerate and the details are in the row under it, and **Select whole reply** is in the
  selection menu, because a selection stops at a table or a code block. The parser (md4c) is not the web's (marked);
  `lib/chat/nativeMarkdown.ts` evens out what they read differently. A streaming reply and a finished one are the
  same component (`ReplyText`), so the text is not rebuilt when the reply ends, and every prop but the text must be
  stable, or each streamed word draws every finished block again.
- **A scroller inside a touchable doesn't scroll.** On iOS a ScrollView, up and down or sideways, refuses to
  start a drag while a view above it is the JS responder (`_shouldDisableScrollInteraction` in RN's
  `RCTScrollViewComponentView`). The web export can't show it. Put the taps inside the scroller, around all
  its content, padding included, with `flexGrow: 1` so a short page fills it (the Feed's `CardTouch` and
  `CardScroll`; `features/feed/scrollers.test.ts` fails on a touchable above a scroller there). Where the
  touchable has to stay outside, the scroller's content claims the touch itself.
- **A run's events change the store at once and tell the screen once a frame** (`holdNotifications` in
  `lib/chat/store.ts`, as the web's store does; another chat's at most every 250 ms). Told per word, the whole
  screen and the drawer redrew for each, the waiting words were then handled back to back, no animation frame
  ran, and the reply's text (`useSmoothText`, by frame) stayed empty until the run ended. A new event that ends a
  reply or asks the owner something goes in `URGENT_EVENTS`; a run's `seq` is changed in place.
- **Measure text that may be cut from a ScrollView's content, not from a View with `maxHeight`.** iOS clamps the
  text's measured height to that limit, so `onLayout` never reports it as too tall: an approval card once hid the
  end of a long command that way, with no "Show all" (`features/chat/ApprovalRow.tsx`).
- **Never animate the layout of what a chat row holds.** The step list once moved its rows with
  Reanimated's `LinearTransition`; a row in the conversation list is measured while that runs, so an
  approval arriving mid-reply left the steps drawn on top of each other. `WorkLog` is plain views.
- **A sheet you read in keeps its header out of the scroller.** In a formSheet, a drag on a scroll view
  only moves the sheet once the scroll view is at its top, so a header inside the scroller (sticky or
  not) left nothing to grab halfway down a document. `FileSheet` and `SearchResultSheet` put the title,
  buttons and Close above a `flex: 1` ScrollView, as `SheetFrame` does.
- **A clear sheet's root view needs `collapsable={false}`.** react-native-screens resizes a formSheet's scroll
  view itself when it is the screen's first child, or its second after one header (`RNSScreenContentWrapper`'s
  `coerceChildScrollViewComponentSizeToSize`); anywhere else among the screen's children it is stretched over
  the whole sheet from the top. A glass sheet (`glassSheet`) and its root are transparent, so React Native
  flattens the root away and its children become the screen's own: the shelf sheet's list was drawn under its
  heading, switch and note on iOS 26 only, since the solid fallback's root is kept. `ShelfSheet` keeps its root,
  so flexbox alone lays the list out; do the same for any new clear sheet with a header above a list.
- **The owner's own message is selected in a sheet, not in place.** A press on his bubble opens its menu
  (`MessageMenu`), and RN's `<Text selectable>` on iOS offers only Copy for the whole block, so the menu has
  **Select text**: `features/chat/selectText.ts` hands the text to `SelectTextSheet.tsx` (`/chat/select`), a
  non-editable multiline `TextInput` (a UITextView: iOS's own selection handles, Copy, Look Up). A reply's
  **Select whole reply** opens the same sheet, through `lib/chat/plainText.ts` first, so it reads as its words,
  not its Markdown. Its tests are `lib/chat/plainText.test.ts` (the root `npm test` runs
  `mobile/src/lib/*/*.test.ts` too).
- **A remote push's `content.data` is only its `body` key.** expo-notifications (iOS) builds
  `notification.request.content.data` from the APNs payload's `body` dictionary and ignores every
  other top-level key, so `notify/apns.ts` puts `url`, `entryId`, `category` and `tag` under `body`.
  With them only at the top level every tap opened the app wherever it was. Read them through
  `pushData()` (`src/shell/pushDismiss.ts`), which falls back to the raw `trigger.payload`.
  A tap's `url` is mapped by the pure `src/features/notifications/destination.ts`.
