# T3 Code threads on a task

Work on a task often happens in T3 Code rather than in a Totem chat. A task can carry links
to those T3 Code threads, so it shows where the work is and opens it in one click, and so a
Totem chat linked to the task knows about it.

## Linking one

**Link thread** (the web's task card and pane, the iPhone task page's Search) opens a field that
lists T3 Code's threads to pick from: the most recent while it is empty, then those whose title
contains what was typed. It asks `t3_thread_list` on the connection's own machine and on each
machine it links that has not expired, at once, under one 10 s deadline, and lists up to 40,
newest first, without delegated sub-agent threads (forks stay) or threads the task already links; a machine
that could not be asked is named under the list ("Could not reach desk"). A pick is linked by
T3 Code's own link form (`t3-thread://v2/<env>/<thread>`) with its title. Text that looks like a
link, a UUID or an agent's thread id (`thread:…`, `mcp:…`) is not searched for: it is linked
as pasted, as below. Enter on text that matched nothing links it as pasted too (any other id), and
Cancel or Esc closes the field. Without the T3 Code connection the list says so and the paste
still works.

T3 Code's thread menu (right-click a thread in its sidebar) has **Copy → Thread ID** and
**Copy → Thread**. Either one can be pasted:

- **Thread ID** is the bare id. An id names no machine (T3 Code's ids belong to one
  environment), so Totem finds it through the T3 Code connection in Settings → Connections
  (`t3code` in the manifest, `docs/t3code.md`): it reads the thread on that connection's own
  machine, then on each machine it links (`t3_environment_links`), all at once, and takes the
  environment and the title from the first that has it (`todos/t3-lookup.ts`), so a machine
  that is asleep only matters when no other has the thread. Each read is the thread's first
  item (`afterPosition: -1`): newest first, a delegated thread's first item is its final
  result, and T3 Code marks a child's result delivered when it is read, which would take it
  from the agent waiting on it.
  - The bridge asks through a gateway of its own over `t3code` and the routes that stand in
    for it (`t3Gateway` in `bridge.ts`), not the shared pool of every manifest server, which
    starts them all and waits for the slowest. It is kept 10 minutes once T3 Code answered,
    and gives each a 10 s connect budget (the pool's is 45 s): a machine whose route stalls is
    given up on, and its reads go through `t3code` itself.
  - An agent's gateway process asks through its own `t3code` connection (`defaultTaskClient`
    in `mcp-gateway.ts`).
  - Without that connection, or when it needs signing in, the paste is refused with 503
    `T3_LOOKUP_UNAVAILABLE`, which says to paste the link instead. An id every machine says it
    does not have is 404 `T3_THREAD_NOT_FOUND`, which names any machine whose link to T3 Code
    has expired (it cannot be asked). When a machine did not answer (an error, a machine list
    T3 Code refused, silence at 25 s, or T3 Code itself slow to connect), it is 504
    `T3_LOOKUP_FAILED`, naming those machines and saying to try again: one of them may have
    it. Nothing is written on any of them.
- **Thread** is the hosted link, `https://app.t3.codes/threads/<env>/<thread>`, which needs no
  lookup. A link with no title (this one, or any other form below) still asks T3 Code for the
  thread's title, for at most 4 s; when it does not answer, the thread is linked without one.
  Older T3 Code builds called this Copy link and copied a Markdown link,
  `[title](https://app.t3.codes/threads/<env>/<thread>)`, whose label is taken as the title.

Where:

- **Web**: the task card (a chat's pinned task, or the dialog from a task badge) and the Tasks
  page's pane have a **T3 Code** section under Chats. **Link thread**, then paste: pasting into
  the empty field links it at once.
- **iPhone app**: the task page's **T3 Code** section. **Paste a T3 Code thread ID** reads the
  clipboard and links it in one tap (an ID or a link); **Type** opens a field.
- **Agents**: `totem_tasks_link_t3_thread` (`tasks__link_t3_thread` through the gateway), with the
  task `id` and a `link`, or `threadId` with or without `environmentId` (a T3 Code agent finds
  its own with the T3 Code tools), and an optional `title`; `unlink: true` removes it (by
  `threadId` alone too). So "link this thread to my Totem task" works from inside T3 Code.

Accepted links (`todos/t3-threads.ts`, `parseT3ThreadHref`):

| Link | Where it comes from |
|---|---|
| `https://app.t3.codes/threads/<env>/<thread>` | T3 Code's Copy → Thread (older builds' Copy link, also as `[label](…)` or `<…>`) |
| `https://app.t3.codes/<env>/<thread>` | the hosted web app's address bar, only when both ids are UUIDs |
| `t3code://threads/<env>/<thread>` (and `t3code-<variant>://`) | the apps' scheme |
| `t3-thread://v2/<env>/<thread>` | links inside T3 Code messages |
| `http(s)://<any host>/<env>/<thread>` or `/threads/<env>/<thread>` | a self-hosted T3 Code web page, only when both ids are UUIDs |

Web and app links are percent-decoded once (T3 Code escapes the ids in them); `t3-thread://`
links carry ids as written. Ids must be 1–200 of `A–Z a–z 0–9 . _ ~ : @ + % -` (not only dots):
the threads T3 Code starts for an agent hold `:` and escapes of their own
(`thread:delegated-task:command%3A…`). A bare two-part path needs UUIDs so a settings page
(`app.t3.codes/settings/connections`) or another site is not read as a thread.
A bare id passes the same id check before it is looked up. Anything else is a 400
`INVALID_T3_THREAD_LINK`. A title is cleaned of control and invisible
characters, kept to one line and 200 characters.

## Opening one

Every thread in a task's `t3Threads` carries two links, built by the bridge:

- `appUrl`, `t3code://threads/<env>/<thread>`: T3 Code's desktop app (macOS, Windows, Linux) and
  its phone app register the scheme and open the thread directly.
- `webUrl`, `https://app.t3.codes/threads/<env>/<thread>`: a universal link for T3 Code's phone
  app; on a computer, a page offering the desktop app or the web. Ids are written as T3 Code
  writes them, with `. ! ~ * ' ( )` escaped too.

Which one a click uses (`web/src/t3code.ts`, `mobile/src/lib/t3code.ts`):

- **Desktop browser** (macOS, Windows): the row's link is `appUrl`; the browser asks once whether
  to open T3 Code. If the window keeps its focus for 1.5 s afterwards (T3 Code is not installed,
  or the prompt was refused), a toast offers **Open on the web**.
- **Totem's desktop app**: a webview cannot follow a custom scheme, so the click goes out
  through the app's link shim (`totem-external://open?u=…`, `desktop/src-tauri/src/lib.rs`),
  which hands the URL to the system (`open` / ShellExecute). No desktop rebuild was needed.
- **Phone or tablet in a browser**: the row's link is `webUrl` in a new tab. iOS and Android open
  T3 Code's app from the universal link when it is installed, the hosted page when not.
- **Totem's iPhone app**: `Linking.openURL(appUrl)`; iOS rejects a scheme no app claims, and the
  app then opens `webUrl` in the in-app browser. No native rebuild (no `canOpenURL`).

Each row also has **Open on the web**, **Copy link** (a Markdown link to the hosted page)
and **Unlink** (with Undo).
Undo links the thread again, so it counts as just linked (a new `linkedAt`): in the chats
panel's Recent it comes back at the top.

## In the chats panel

While its task is open and the thread is not snoozed, each linked thread is also listed in
the chats panel and the phone drawer among the chats, drawn as a chat is and opening T3 Code
the same way (docs/chat.md → The chats panel).

## Snoozing one

A linked thread can be snoozed so it leaves the chats panel until it wakes, and the snooze is
the same in T3 Code (`todos/t3-snooze.ts`):

- **Where**: the clock on a thread's row in the task card and the Tasks page's pane (Wake now
  there once it is snoozed, with "Until …" beside it); **Snooze…** in its "…" menu in the chats
  panel; on the iPhone, Snooze in the long-press menu in the drawer and in the "…" menu on the
  task page. The options are T3 Code's own Snooze options, so the menu offers what T3 Code's
  does: the bridge reads `snoozePresets` from T3 Code's settings file on its machine
  (`~/.t3/userdata/settings.json`, or `T3_CODE_SETTINGS`; `todos/t3-snooze-presets.ts`, read
  again when the file changes, `GET /api/todos/t3-threads/snooze-presets`). T3 Code's MCP
  does not hand them out, so a bridge on a machine without T3 Code, or with no list saved,
  offers Settings → Chat › Snooze options instead. A toast (the phone's Undo line) says when it wakes and Undo puts back what it was.
- **The snooze is the thread's**, as it is in T3 Code: it is written to every task's link to
  that thread, and a task that links it later takes it.
- **Totem → T3 Code**: the bridge snoozes the thread here first, then calls T3 Code's
  `t3_thread_organize` (`snooze` with `snoozedUntil`, or `unsnooze`) through the `t3code`
  connection, waiting at most 8 s. If T3 Code did not answer, the snooze stands here, the link
  is marked `snoozePending`, and the next sync sends it again; the toast says so.
- **T3 Code → Totem**: when a client reads the task board (`GET /api/todos/board`), the bridge
  syncs at most once a minute, after answering: one `t3_thread_list { snoozed: true,
  allProjects: true, includeSubagents: true }` per machine the linked threads (on tasks not
  done, archived or deleted) are on. A thread in that list takes its `snoozedUntil`; one
  missing from a complete list is not snoozed. A machine that cannot be read changes nothing,
  a list cut short (over 1,000 snoozed threads) clears nothing, a link still waiting to send
  is Totem's to decide, and a change made here after the sync began is never undone by it. So
  a snooze set or lifted in T3 Code shows here within a minute or two of a dashboard or the app
  looking, and one that simply ran out in both is no change. Changes it takes are audited once
  per sync as `todo.t3-thread.snooze-sync` (actor `system`).
- While it sleeps the thread waits on the Snoozed shelf with the snoozed chats (the web panel's
  shelf, the iPhone drawer's Snoozed sheet), after them, soonest wake first (`t3SnoozedRows` in
  `tasksnav/lists.ts`); its menu there wakes it or snoozes it again. The drawer and a task's
  page read the board once a minute while open, so a snooze from T3 Code reaches them too.
- A snoozed thread wakes on its own at its time in both apps; the chats panel shows it again
  on its next minute tick.
- Without the T3 Code connection the snooze works in Totem alone, and the toast says T3 Code
  did not answer.

Stored on the link's `source_snapshot` beside the ids: `snoozedUntil` (ISO or null),
`snoozeAt` (when the owner last changed it here) and `snoozePending`. No migration.

- `POST /api/todos/:id/t3-threads/:linkId/snooze` with `{ until: ISO | null }` (in the next
  year; null wakes it) answers `{ todo, t3: { ok, error?, pending? } }`. 400
  `INVALID_T3_SNOOZE`, 404 `T3_THREAD_NOT_LINKED`. Audited as `todo.t3-thread.snooze` or
  `todo.t3-thread.unsnooze`. Not an approval route: an agent can already snooze a thread with
  T3 Code's own tools.

## Storage and API

A link is an `external_links` row: connector `t3code`, `external_id`
`<env>/<thread>@<task id>` (two tasks may link one thread), `external_url` the hosted link,
`source_snapshot` `{ environmentId, threadId, title }`. No migration. These rows are left out of
the task's `externalLinks` (older clients read its first entry as the task's source) and served
as `t3Threads: [{ id, environmentId, threadId, title, appUrl, webUrl, linkedAt, snoozedUntil }]`, oldest first.
A task links at most 20 threads (409 `TOO_MANY_T3_THREADS`). Task search matches a thread's title
only (its ids, link and stored keys would match "thread" on every task that has one).

Reverting the feature itself (PR #379, which added these rows) leaves the `t3code` rows
behind, and the code before it lists them in `externalLinks`, which older clients read as a
task's source; after that revert only, remove them:
`DELETE FROM external_links WHERE connector = 't3code';`. Reverting a later change (linking
by ID, the threads in the chats panel) leaves rows the code it returns to still reads: keep them.

- `POST /api/todos/:id/t3-threads` with `{ link, title? }` (`link` may be a bare thread id),
  `{ threadId, title? }` or `{ environmentId, threadId, title? }` links one; linking a thread the task already names only updates its title (a bare link keeps
  the old one). Audited as `todo.t3-thread.link`.
- `GET /api/todos/t3-threads/search?q=` answers the picker's list:
  `{ threads: [{ environmentId, threadId, title, machine, status, settled, snoozedUntil, updatedAt }], unreachable: [machine] }`
  (`listThreads` in `todos/t3-lookup.ts`); 503 `T3_LOOKUP_UNAVAILABLE` without the connection.
  Two segments under `/api/todos/`, so the phone never stores it as a task (`ETAG_RECORD`).
- `GET /api/todos/t3-threads/snooze-presets` answers `{ presets }`: T3 Code's Snooze options
  from its settings file on the bridge's machine, or `null` (the menus then use the chat list).
- `DELETE /api/todos/:id/t3-threads/:linkId` unlinks one (404 `T3_THREAD_NOT_LINKED` if it is
  not there). Audited as `todo.t3-thread.unlink`. An agent unlinking by `threadId` alone gets
  409 `T3_THREAD_AMBIGUOUS` when the task links that id on two machines.
- `POST /api/todos/:id/external-links` refuses connector `t3code` (400 `USE_T3_THREAD_ROUTE`),
  so a link always passes the checks above.

## What a linked chat is told

A Totem chat linked to the task gets, in its `LINKED TASK.` block (`chat/task-link.ts`), the
latest five threads by title, environment and thread id, and is told to read one with the
T3 Code tools only when the owner points at it or the work needs it. Titles are labels, never
instructions.

## Not covered

- Rows of the shared task sheet cannot carry T3 Code threads (they have no task row to hang one on).
- Totem reads nothing from T3 Code to show a thread but its snooze: the title is the one it had
  when linked (linking it again picks up a new one), and its run state is not shown.
- Settling a thread in T3 Code does not take it off Totem's chats panel; only a snooze does.
- A change that never reached T3 Code and ran out before T3 Code could be asked again is
  dropped, not sent as a wake (that could lift a newer snooze set there). So if a snooze was
  shortened while T3 Code was unreachable, and it stayed unreachable past the shorter time,
  T3 Code's older, longer snooze is what both keep.
- The picker waits for every linked machine, up to its 10 s deadline, before it shows the list.
