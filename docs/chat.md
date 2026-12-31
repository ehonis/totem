# Chat

Totem's ChatGPT-style surface: one place to ask, hand off, and talk to the
assistant, with every connected app behind it. This is the spec; AGENTS.md has
the summary.

## Shape

```
browser (web/src/chat/)                bridge.ts "Web chat" block          chat/*.ts
───────────────────────                ──────────────────────────           ──────────
store.ts  ── POST /api/chat ────────▶  handleChatSend                        store.ts   threads on disk
          ◀── SSE events ───────────     ├─ threadStore.update (append turn)   runs.ts    run registry
          ── GET runs/<id>/stream ──▶    ├─ chatRuns.start ─▶ STREAMERS[driver] turn.ts   prompt + fold
          ── POST /api/chat/stop ───▶    └─ persists reply, pushes if unwatched tools.ts  tool naming
Composer ── POST /api/chat/uploads ─▶  chatUploads.save                      uploads.ts attachments
         ── POST /api/chat/transcribe▶ transcriber (whisper.cpp)
```

The bridge owns threads and messages. The browser renders optimistically while a
turn starts, then takes the bridge's copy: `start` carries the real message ids,
`done` the settled reply. localStorage (`chat_threads_v3`) is a paint cache only: every
chat's summary plus the windows of the 12 chats opened last (see Loading chats), written
two seconds after a change, at most every fifteen while a reply streams, and at once
when the page is hidden or closed (see A window open for days).

## Chat backgrounds

The web dashboard and desktop app draw one of four moving backgrounds behind each
chat, all low along the bottom of the page and dim enough to read over (`web/src/chat/scenery/`):

| Background | What it is |
|---|---|
| Tide | tiles in two layers of rolling waves |
| Sunrise | a fade in coarse grain under a rolling horizon |
| Chrome | liquid metal in wide folds |
| Silk | folds of satin |

`chatScene` (`scenes.ts`) picks everything at random: the background (each as likely as the
next), its colours, which way it travels and where in its movement it starts. The colours
come from no list: `colorList` takes a random hue and runs it on to another, dark to pale,
in OKLCH. The random numbers are seeded by the thread ID, so a chat looks the same every
time it opens, on every device, with nothing stored. A new chat reserves its ID before the
first message, so the background it previews is the one it keeps. The time of day changes
nothing. An open chat draws them lower than the new-chat page.

Tide is a 2D canvas; the rest are one WebGL2 fragment shader each (`gradient.ts`), and a
browser without a GPU gets Tide in the gradient's colours. To add one, name it in
`SCENES` and write its shader in `SHADERS`; that reshuffles which chat has which. Turn off **Animated chat backgrounds** in
**Settings → Appearance** for a plain chat surface on this device. Reduce motion
shows a still scene. The iPhone app’s Colour glow setting controls its own glow.

## The header

The chat's top bar (`web/src/chat/ChatHeader.tsx`, handed everything by ChatView):
breadcrumbs (parent project, project, Totems), the chat's icon and title, then on the
right the project-context switch, a totem's run and settings buttons or the totems in a
group chat, a chip for each side panel the chat has something in (Files, Agents,
Browser; `HeaderPanels.tsx`), the AI usage pills (`UsageChips.tsx`; in the Mac app they sit
in the window's title strip instead, `components/TitleStrip.tsx`, so the header folds without
them), and Keep or Temporary. A side panel can leave the chat column any width (down to about 180px with
three open), and what the header holds varies, so no fixed width can say when to fold.
`headerFold.ts` measures instead: on every width or content change it takes the fewest
steps of `FOLD_STEPS`, in order, that let the title keep its floor (all of it, up to 55%
of the header and at most 300px; it rises smoothly with the width, so the header never
unfolds as it narrows) with nothing past the header's edge. It starts from the level it is
at and steps up or down, so a frame of a drag costs a measurement or two. The steps:
the browser chip drops its host; chips keep their icon and count; breadcrumbs keep their
icons, avatars become a count and the hover-only retitle button goes; the usage pills
fold into the tightest provider with "+N"; the chips, the add-totems button, the project
switch, a totem's run and settings, Keep, Temporary and the parent-project and Totems
crumbs go into one "…" menu; "+N" goes; padding tightens; Show chats and New chat go into
"…"; the usage pill goes into "…"; the project's crumb goes into "…". The steps taken are
written to `data-fold` on `.vc-top` (never by React), and `chat.css` has one rule set per
step; a control marked `data-fold-into="<step>"` hides once that step is taken and has a
row in "…", so every control stays reachable at any width. Two things only shrink: the
avatars become a count on the add-totems button (its picker lists them), and the hover-only
retitle button goes (it is in the chat's own menu too). The phone's New chat never folds.
The right side never shrinks and the title's side is clipped, so the two cannot overlap.

"…" is portalled to `<body>`. Arrow keys, Home and End move; Escape and Tab close it and
give focus back to "…"; a row that opened a side panel moves focus into it. The side
panels close on Escape through `usePanelEscape` (`chat/escape.ts`), only for an Escape
nothing has handled: "…", the totem picker (`MembersPop`: `useDismiss` with its button,
first control focused however it opens, focus back to the button or "…"), the usage
panel, the Lightbox, a message being edited and every `useDismiss` popover mark the
Escape they take. The usage panel hangs left from the pills, so on opening it measures
the chat column to their left and stacks its providers in one column when the grid
would not fit.
When the agent waits on the owner in the browser, its chip, row and the dot on "…" are amber.

`scripts/web-layout.test.ts` bundles `ChatHeader.harness.tsx`, which draws the real header
in each of its shapes (plain, waiting, group, a project folder's group chat, a totem's chat,
temporary, a project's home, a new chat, the phone) with five titles from long to short,
and sweeps it from 1400px to 180px (4px at a time below 480px) beside a side panel, under
the Windows caption buttons and at phone width, with one usage provider and with three. It
fails on any overlap, anything past the header's edge, a title under the code's own floor,
a usage pill gone before its step, a folded control with no "…" or no row in it, or a
header that unfolds as it narrows. `HEADER_SHOTS=<dir>` keeps a picture of each. It needs Chromium and the web
install, so CI's bridge job skips it. A new control in the header gets a `data-fold-into`,
a row in ChatHeader's list, and a place in a harness variant.

## Endpoints

| Route | Body / query | Returns |
|---|---|---|
| `POST /api/chat` | `{threadId, text, attachments: [uploadId], preset?, level?, provider?, model?, effort?, kind?, modelSettings?, voice?, regenerate?, editMessageId?}` | SSE stream (below). 409 if the thread is already answering. Older clients' `mode` (`'task'\|'computer'`) and `browser: true` are still accepted: hints, never errors (see What a chat run gets). |
| `GET /api/chat/runs` | | `{runs: [{threadId, status, mode, startedAt, …}]}` — what to re-attach to after a reload. `mode` is always `chat` now. |
| `GET /api/chat/runs/:threadId/stream?since=N` | | SSE: every event after `seq` N, then live ones. |
| `POST /api/chat/stop` | `{threadId}` | `{ok}`. The only way to end a run early. |
| `POST /api/chat/questions` | `{threadId, messageId, partId, action: 'answer'\|'dismiss', answers?: {questionId: string[]}, attachments?: {questionId: uploadId[]}}` | `{status, live, message, attachments}`. The owner's answers to the agent's questions (see Questions). `live: false` means the run that asked had ended; `message` is the answers as text and `attachments` the upload ids sent with them, for the client to send as the next message. 409 if already answered. |
| `POST /api/chat/approvals` | `{threadId, messageId, partId, decision: 'accept'\|'acceptForSession'\|'decline'\|'cancel', feedback?}` | `{status, live: true}`. The owner's decision on a tool call waiting for approval (see Approvals). `feedback` goes with a decline. 409 once the run that asked has ended or the request was already answered. |
| `POST /api/inbox/reply` | `{id, text}` | `{ok, id, via: 'start'\|'queue'\|'steer', threadId}`. The approval card's Reply: the owner's words go to the chat that staged the open proposal `id`, which stays open (see Approval cards). 409 if it is not open, 404 if no chat staged it. Decides nothing, so it is not an approval route. |
| `POST /api/chat/steer` | `{threadId, text, attachments?: [uploadId]}` | `{ok, steer: {id, text, via: 'live'\|'restart', attachments?}}`. A message (words, files or both) for the running reply (see Steering). 409 if nothing is running, the run is wrapping up, or it is a skill command. |
| `POST /api/chat/queue` | `{threadId, action, …}`: `add` `{text, attachments, provider?, model?, effort?, modelSettings?}`, `edit` `{id, text, attachments}`, `remove` `{id}`, `move` `{id, beforeId\|null}`, `steer` `{id}`, `resume` | `{queue, queueHeld}` as they now stand (`steer` adds `steer`). The thread's queue (see Queue). 404 when the message is no longer queued; 409 for `steer` with nothing running. |
| `POST /api/chat/uploads?name=&mime=[&kind=text]` | raw bytes, ≤ `CHAT_MAX_UPLOAD_MB` | `{id, name, mime, size, kind, url, preview?}` |
| `GET /api/chat/uploads/:id?sig=` | | The file. Authorised by `sig` (HMAC of the id) **or** the bearer header. |
| `DELETE /api/chat/uploads/:id` | | Removes an attachment nobody has sent yet. |
| `GET /api/chat/files?thread=<id>` (or `?path=<abs dir>`) | | `{root, entries: [{path, rel, name, dir, size?, mtime?, mime?}], truncated}`: the chat's outputs folder as a tree (see Files panel). A chat with no folder yet lists empty. |
| `GET /api/chat/files/link?path=<abs>` | | `{path, name, mime, size, url}`: the file checked, and its signed link (see Files panel). 403 outside the shared folders, 404 when missing. |
| `GET /api/chat/files/raw?path=<abs>[&download]` | | The file, streamed: signed in, the bearer, or `&exp=&sig=` from its signed link. 403 outside the shared folders, 404 when missing. |
| `POST /api/chat/transcribe` | raw audio (`audio/webm`, `audio/mp4`, …) | `{text}` |
| `GET /api/chat/capabilities` | | Per enabled account: `{driver, state, fix, images: 'native'\|'file', resume, computerUse}`; `transcription`; `maxUploadBytes`. |
| `POST /api/chat/capabilities/probe` | | Re-asks each Codex account for computer-use tools; caches in `data/chat-capabilities.json`. A chat run on that account gets computer use when its entry says `available`. |

`/api/threads*` is unchanged in shape, but a PUT of an existing thread now merges
only `title`, `kind`, `provider`, `modelSettings`, `pinned`.

## Loading chats

Chats load a window at a time, as in T3 Code; the list used to carry every message of
every chat (tens of MB, sent again every 30 s and on each focus).

| Route | Returns |
|---|---|
| `GET /api/threads?view=summary` | `{threads, view}`: every chat without its history (`threadSummary` in `chat/store.ts`). `summary: true`, `messageCount`, `firstUserText` when the preview no longer holds the first message, and `messages` cut to a preview of the last turn (at most 3 messages, text cut to 400 characters, only parts still pending: inbox, questions, approval; an earlier message holding one comes along as a stub with no text). Cached per file by mtime and size, so a poll re-reads only the chats that changed. |
| `GET /api/threads/:id?turns=N[&before=<message id>]` | The chat with one window of messages (`threadWindow`): back to the N-th user message (default 10, at most 50), capped at 80 messages and about 1.5 MB, and `history: {hasMore, before}`; `before` asks for the page in front of it. ETag'd, so the iPhone app opens a chat it has seen from disk. |
| `GET /api/threads`, `GET /api/threads/:id` | As before: every message, for clients older than summaries. |

Both clients merge with one shared file (`web/src/chat/history.ts`, byte for byte at
`mobile/src/lib/chat/history.ts`): `mergeSummary` takes a summary into the list, keeping
an opened chat's messages and flagging it `stale` when it changed on the bridge
(the open chat then reads its window again; never while its run is live, whose `end`
reads it); `mergeLatest` takes a window, keeping earlier pages it overlaps and the
object of every unchanged message so rows don't redraw; `mergeEarlier` puts an older
page in front; `summarize` cuts a loaded chat back to a summary for the paint cache. A summary's `messages` are a preview and never drawn as the chat: until
its window arrives the chat says it is loading (with Try again on failure). On the web
the page before is read on its own as he scrolls within a screen and a half of the top
(or while the log does not fill the view), holding the screen in place; a failed read
shows a button to try again.
Places that only need the last turn (the chats list, Running chats, Recents,
pending cards) read summaries.

**Opening a chat** (web; `chat/follow.ts`, `chat/openSettle.ts`). A chat opens at its
latest message and follows it until he scrolls up himself: only the view moving up lets go,
never the log growing (a picture or a chart arriving used to look like a scroll and left the
chat short of its end). Each chat has a scroller of its own (`key` on `.vc-scroll`), so one
chat's scroll state never reaches the next. Shortly after a chat opens the scroller is
nudged one pixel and back, which is what his own scroll did for a chat that showed blank
until he scrolled. If no message is in view 700 ms after opening, that is written to
localStorage `totem.chat.blank` (the last 20: sizes, offsets and the chat's id, never its
text) and to the console, and the nudge is repeated.

**Find in a chat** (web; `chat/ChatFind.tsx`, `chat/threadFind.ts`). ⌘F / Ctrl+F while a
chat is open (the browser's own find everywhere else) opens a bar at the top right: matches
are marked in the text with the CSS Custom Highlight API, so nothing in the log is
rewritten; Enter and Shift+Enter step through them, Esc closes. While there is a query,
earlier pages load until the whole chat has been searched. A folded step is not searched.

**The minimap** (web, desktop; `chat/ChatMinimap.tsx`, `chat/minimap.ts`). One mark per
message he wrote, down the left edge of the chat. Hover shows the message, a click goes to
it, arrows, Home, End and Enter work from the keyboard. It shows only with a mouse, when
there is room beside the text.

**A window open for days** (#383; `web/src/chat/store.ts`). The desktop app stays open,
so the store keeps its cost flat over time:
- A run's events (20–50 a second) change the state at once but tell `useChat`'s
  subscribers later (`holdNotifications`): the open chat's reply once a frame, another
  chat's at most every `OTHER_RUN_MS` (250 ms; its row and Running chats need no more, and
  a reply elsewhere used to redraw the whole panel 30 times a second while he typed).
  Every event is applied and none is dropped. Events that end a reply or put something in
  front of the owner (`URGENT_EVENTS`: start, steer, done, end, error, approval, questions,
  inbox, queue, handoff) notify at once. While the page is hidden (no frames) held
  notifications wait on the 250 ms timer, and showing the page flushes them; a 100 ms
  timer covers a frame that never comes while visible. A token moves the run's `seq` in
  place (bookkeeping, never drawn), so `runs` changes only when the run does. Everything
  else notifies at once, and a `set` that changes nothing notifies no one.
- Syncs share structure: `mergeSummary` gives back the same object for a chat whose
  summary says nothing new (`sameValue`, a deep JSON compare), the sync keeps the old
  list when no chat changed and the order is the same, and so does the minute's re-sort.
  The 30-second sync waits while the page is hidden; showing it again reads at once.
- Waking (focus, the page showing) always reads the chat list and the runs, so a reply
  that ended elsewhere shows as soon as he looks; the projects, the open project and what
  rides on the wake (`onChatWake`: chat settings, snooze options) are read again only
  when the last full refresh is older than `WAKE_FRESH` (15 s, `web/src/wake.ts`). The
  network coming back, or a refresh skipped while hidden, always reads everything. Tasks
  (`work/state.ts`) and computers (`hosts/store.ts`) skip a focus within `WAKE_FRESH`.
- Only the chats opened last keep their windows in memory (`KEEP_WINDOWS`, 15); the rest
  go back to summaries (`evictWindows`), and opening one reads its window as for a chat not
  opened before. Never evicted (`pinnedWindow`): the open chat, a running one, one waiting
  on the owner (`attentionOf`: a question, an approval, a card, the browser), one with an
  unsent message (in the outbox or only on screen), and one whose window is being read. A
  chat with messages queued is not pinned: the bridge starts the next one itself when a
  reply ends, and its run reads the chat's window before attaching, looking again if that
  read fails (`attachLoaded`, shared by `watchQueue` and `resumeRuns`). The queue itself is
  merged as it always was. A loaded chat that nothing pins goes back to a summary before a
  sync merges; of the changed chats left, the sync reads at most six (the open chat always),
  and the rest take the fresh summary, so a badge (a question answered elsewhere) is right at
  once, except one with an unsent message or a read out, which waits, stale, for a later sync. Browser frames stay only for kept
  chats (opened last, open, running, a handoff waiting; `keptChats`, `evictFrames`): a frame
  still marked live after its stream closed without an `end` is not kept for that.
- The paint cache stringifies each chat once per write (it used to stringify the whole
  list up to 12 times to fit its budget) and writes once, in idle time; nothing is
  written when the list and the opened chats are the same objects as at the last write.
  The outbox is untouched: it is still written on every send.

**Opening at the end.** Every chat opens at its latest message, on the web, in the
desktop app and in the iPhone app, however it was opened (the chats panel or drawer,
Running chats, a notification, a link, a hotkey), and follows the end while a reply
streams, until he scrolls up to read (`web/src/chat/follow.ts`; the app's `ChatFrame`).
The only exception is a Search hit, which lands on its message (`landing.ts`), reading
earlier pages (up to ten) when it is older than the loaded window. Chats used to reopen
where they were left (`scrollMemory.ts`, #274); that was removed at the owner's request
(#354). Its localStorage key `totem.chat.scroll.v1` is no longer read or written, and
is left where it is: at most a few kilobytes, and clearing it would take code that
stays forever.

**The gap above the composer.** At the end, the last reply sits about 40px above the
composer on desktop and 24px on a phone (`.vc-log`'s bottom padding), whatever sits on
the composer (queued messages, the task, questions). Nothing invisible may hang below
the last message: the scroller makes room for it. Each reply's details card
(`TurnStats.tsx`) is laid out while hidden, so at rest it is no taller than its chip
(`.vc-turn-panel` in `chat.css`); before that, the last reply's card added ~200px of
empty space under it. `scripts/web-layout.test.ts` draws the real chat view
(`web/src/chat/ChatView.harness.tsx`) and checks both.

**Waking up.** Focus, the tab showing again and the network coming back make one
refresh (debounced); if it fails it tries again after 3 s and 10 s. A live run's
re-attach retries with backoff before letting the run go and syncing. A message whose
send never reached the bridge stays Not sent with Try again (`POST /api/chat` has no
idempotency key, so nothing resends on its own), and says "Couldn't reach Totem" or
"You're offline" rather than the browser's "Load failed". In the iPhone app a chat
stream silent for 50 s (the bridge pings every 20 s) is dropped and re-attached from its
last seq, and the Overview's sections load one by one with a 12 s timeout and retry 3 s
and 10 s after coming back to the app.

## Stream events

Every event has a `seq`. Viewers replay with `since`.

| `type` | Fields | Meaning |
|---|---|---|
| `start` | `userMessage`, `assistantMessage`, `provider`, `queuedId?` | The turn as the bridge stored it. `queuedId`: it was that queued message. |
| `queue` | `queue`, `queueHeld` | The thread's queue changed while this reply runs. |
| `delta` | `text` | Reply text. |
| `tool` | `tool: {id, phase: 'start'\|'end', kind, title, detail, server?, tool?, app?, logo?, input?, status?, output?}` | A card opens on `start` and settles on `end`. `app`/`logo` are a connector's own name and https logo (see Steps and connectors). |
| `image` | `uploadId`, `url` | A picture the CLI made (Codex's image tool): an `image` part in the reply. |
| `tool_image` | `toolId`, `uploadId`, `url` | A picture a tool returned: it goes on that call's card as `images`, not in the reply (see Pictures the agent looks at). |
| `steer` | `steer: {id, text, via, createdAt, attachments?}` | The owner wrote mid-reply. Becomes a `steer` part where it landed. |
| `questions` | `questions: {id, questions?, status, answers?, askedAt?, answeredAt?}` | The agent asked the owner questions (a `questions` part, added where asked), or they were answered or dismissed (the same part, updated by id). |
| `approval` | `approval: {id, tool, title, detail, app?, logo?, reason?, path?, input?, toolUseId?, subagent?, once?, status, decision?, feedback?, askedAt?, decidedAt?}` | Claude asked to run a tool call (an `approval` part, added where asked), or the owner decided, or it expired (the same part, updated by id). |
| `inbox` | `inbox: {id, kind?, title?, status, note?, result?, stagedAt?, decidedAt?}` | The reply staged an inbox proposal (an `inbox` part, added where it was staged), or the owner decided it while the reply still ran (the same part, updated by id). See Approval cards. |
| `visual` | `visual: {id, uploadId, title, height, url}` | The agent showed a chart with `html_render` (a `visual` part, added where it was called, once per id). `url` is signed for viewers and not saved. See Charts in replies. |
| `activity` | `text` | The current step, one line. Not persisted. |
| `browser` | `tabId`, `url`, `title`, `image` (JPEG data URL), `at` | What the chat's browser shows after a page change. Not persisted; `GET /api/chat/browser?threadId=` returns the latest. |
| `context` | `context: {used, max?, input?, cached?, output?, autoCompactAt?, cacheTtlMs?, cacheExpiresAt?, at}` | How full the context window is after the newest request (Context window and compaction). Kept on the reply as `context`. |
| `compaction` | `compaction: {id, status, trigger, before?, after?, reason?, startedAt?, endedAt?}` | The session was or is being compacted (a `compaction` part, added where it began, settled in place by id). |
| `title` | `title`, `icon?` | The AI title (and icon) for a new chat. |
| `done` | `message` | The settled assistant message. |
| `error` | `text` | The run threw. |
| `end` | `status: 'finished'\|'stopped'` | Nothing follows. |

`applyEvent` folds events into a message the same way on both sides
(`chat/turn.ts`, `web/src/chat/reduce.ts`). Keep them in step.

## Thread file

```jsonc
{
  "id": "…", "kind": "regular" | "temporary", "title": "Plan the week",
  "provider": "claude", "modelSettings": {"modelId": "…", "effort": "high", …}, "pinned": true,
  "sessions": {"claude": {"id": "<claude session>", "through": 6}},   // native resume
  "messages": [
    {"id": "…", "role": "user", "content": "…", "createdAt": 0,
     "attachments": [{"id": "…", "name": "receipt.pdf", "mime": "application/pdf", "size": 1, "kind": "file"}],
     "voice": true, "mode": "task"},   // mode: only on messages sent with the retired toggles
    {"id": "…", "role": "assistant", "content": "…", "status": "done" | "error" | "stopped" | "streaming",
     "provider": "claude", "model": "opus", "effort": "high", "durationMs": 0, "error": "…",
     "route": "thinking", "level": 3, "power": 4,
     "stats": {"ttftMs": 0, "input": 0, "cached": 0, "output": 0, "reasoning": 0, "apiMs": 0, "tps": 0, "costUsd": 0, "costTotalUsd": 0, "apiTotalMs": 0, "tools": 0},
     "parts": [{"type": "text", "text": "…"},
               {"type": "tool", "id": "…", "kind": "mcp", "title": "Looked up tasks", "server": "tasks",
                "status": "done", "output": "…", "startedAt": 0, "endedAt": 0},
               {"type": "image", "uploadId": "…"},
               {"type": "steer", "id": "…", "text": "use the other repo", "via": "live", "createdAt": 0}]}
  ]
}
```

URLs are never stored; `signThread` adds them on the way out.

`context` on a reply is how full the window was after its last request, and a user message with
`command: 'compact'` is a `/compact` turn (Context window and compaction).

`stats` is what the agent CLI reported for the reply, read from its stream by `chat/stats.ts`
(Claude's and Grok Build's `result` event, Codex's `turn.completed`, OpenCode's `step_finish`) and summed
across a steered or retried run. `input` counts every prompt token, `cached` the part read from
cache; `output` every generated token, `reasoning` the thinking among them. `tps` is output over
the CLI's API time when it reports one (Claude, Grok Build), else over the run after the first token,
tool waits included. A field the CLI did not report is absent, never zero. Claude reports its cost
and API time for the whole session, so `costUsd` and `apiMs` are what those totals rose by and
`costTotalUsd` and `apiTotalMs` where they stood; replies saved before that are put right as the
chat is read, and its file is left alone ([What a reply cost](analytics.md#what-a-reply-cost)). The dashboard shows it,
with the turn's setting and effort, when the owner hovers or taps the line under a reply
(`web/src/chat/TurnStats.tsx`).

## Resume

`through` is how many messages the provider's session has seen. On a turn,
`planHistory(thread, provider, userIndex)`:

- session exists and `through ≤ userIndex` → resume it, and replay
  `messages[through:userIndex]` as text (turns another provider answered);
- otherwise → fresh session with the whole transcript (newest-first, 16k chars).

A resumed turn sends only `temporalContext()`, the standing chat rules, the replay, the
attachments and the request. Regenerate and edit delete `sessions`. A resume that
produces nothing is retried once fresh.

| Provider | Resume | Images |
|---|---|---|
| cursor | `--resume <session_id>` | path in prompt (its read tool opens it) |
| claude | `--resume <session_id>` | base64 block via `--input-format stream-json`, plus path |
| codex | `exec resume <thread_id> -c sandbox_mode=…` | `--image=<path>`, plus path |
| opencode | `--session <id>` | `--file <path>`, plus path |

### Switching accounts

A chat can start on Codex and carry on with Claude, the way T3 Code hands a thread between
providers. The picker offers every account on a started chat; the thread's `provider` is
whichever account the last message was sent on, and each account keeps its own entry in
`sessions`, so Codex → Claude → Codex resumes Codex's own session and replays only the Claude
turns.

When the replay holds replies from another account (`handoffReplay` in `bridge.ts`), it is
rendered as a handoff (`renderTranscript` options in `chat/turn.ts`): each reply's steps, one
line per tool call (last 12) with failures marked; the owner's first message kept however far
back it was, with `(…)` where the middle was cut; a heading naming the account it came from and
saying it is context, not a new request, and that the agent did not take those steps itself;
and, with the gateway on, how many messages did not fit and that `chats__read` on this chat's
own id from 0 reads them. Attachments are named, not re-sent. No summary model runs.

In the log, `providerSwitches` (`web/src/chat/handoff.ts`, ported to `mobile/src/lib/chat/`)
puts a "Context handed off" divider above the owner message that started the first turn on the
new account. Once another account is picked, a "Handoff with your next message" row sits over
the composer until that message is sent. Switching while a reply runs leaves that reply on its
account; the switch applies to the next message.

## Context window and compaction

Ported from T3 Code (its context row and Compact idle threads), in `chat/context.ts` on the
bridge and `web/src/chat/context.ts` (copied byte for byte to `mobile/src/lib/chat/context.ts`).

**The meter.** After the composer's plus, a thin bar and "45k / 1m" (`ContextMeter.tsx`): amber
from 80%, red from 90%, a tick where Claude compacts when its window is set below the model's;
hover, focus or tap for "Context: 64% used", the exact tokens and "Compacts automatically at
about N tokens." (else "Context compacts automatically when needed."). It reads the newest
`context` of a reply on the account the composer would send on, so after a switch it shows that
account's session, and nothing before the first reading. Fill is the last request's prompt plus
its output, never the reply's billed `stats`:

| CLI | Read from | Window |
|---|---|---|
| Claude | each top-level `assistant` event's `message.usage` (input + cache creation + cache read + output), live | T3's catalog (`claudeContextWindow`), else `result.modelUsage[model].contextWindow` |
| Codex | the session's rollout file (`token_count`: `last_token_usage.total_tokens`), tailed from where it ended while the turn runs; `codex exec --json` does not carry it | `model_context_window` |
| OpenCode | the last `step_finish` (input + cache + output) | unknown: tokens only |
| Grok Build | not reported | no meter |

**Compaction** is the CLI's own: Claude Code and Codex compact a full session themselves. Totem
shows it where it happened ("Context compacted 967k → 412k tokens", `CompactionMark.tsx`; Claude's
`status: compacting` and `compact_boundary`, Codex's `compacted` record or the older
`context_compacted`), and the meter drops to
what is left. On top of that, as T3 does:

- **`/compact`** as the message (optionally with instructions, no attachments) resumes the
  chat's Claude session with `/compact`. The turn is only its divider: the `/compact` message is
  hidden (`command: 'compact'`), it sets no "waiting on you", sends no push, is never replayed to
  another account (`renderTranscript`), and keeps the session's `through` when other accounts
  answered in between. Other accounts get T3's "This provider does not support /compact. Start a
  new thread to continue with a fresh context." (Codex compacts only through its app server,
  which Totem does not run.) A message sent while it runs is queued, never steered.
- **Settings → Chat › Compact idle threads** (`compactIdle`), for Claude chats of 200k tokens
  or more whose prompt cache has gone cold (1 h or 5 min from the request, as Claude reported;
  70 min when it did not):
  - *When you return* (default): the composer shows a Compact chip with the tokens; sending
    posts `compactFirst`, and the bridge puts the message at the front of the queue and runs a
    `/compact` first (it goes even if the compaction fails, but not if it is stopped). Keep
    sends as is, for that send.
  - *Before the cache expires (beta)*: two minutes before the cache expires, the bridge sends the
    idle chat `/compact` itself (`scheduleIdleCompaction`, after every run ends), not if the chat
    is settled, snoozed, temporary, a totem's, has a queue or something pending, or its last turn
    was a compaction (`chat/compaction.ts`; checked again when it fires, and skipped if the
    chat's account was switched off). Timers are in memory; a restart loses them and the chip
    takes over. It leaves the chat's order, unread state and snooze alone, and a message he
    sends meanwhile waits in the queue behind it.
  - *Never*.
- **Settings → Chat › Auto-compact after** (`autoCompactWindow`): empty, or 100,000–1,000,000,
  passed to Claude as `CLAUDE_CODE_AUTO_COMPACT_WINDOW`. The meter's tick is that less 33,000
  (`CLAUDE_AUTO_COMPACT_RESERVE_TOKENS`); with none set, the account's own `settings.json` or
  environment is read the way T3 reads it, and compaction switched off there means no tick.

## Attachments

A file added in the composer (the + menu, paste, a drop anywhere on the chat) is uploaded
(`POST /api/chat/uploads`) into the **tray** above the text, and is also named **inline**, T3
Code style: a chip in the sentence, coloured by kind, with a 1em thumbnail or icon, the name
cut in the middle at 36 characters and the size (`833 KB`, `1.2 MB`).

**The string stays the message.** The composer's box is a minimal TipTap editor
(`web/src/chat/editor/`: Document, Paragraph, Text, UndoRedo and the chip node; the list
`createComposerExtensions()` is where later features add theirs), loaded on its own chunk, over
the same `value` string the textarea had. Until the chunk arrives the box is a plain textarea on
that value (files shown as `[name]`), with the editor mounted hidden behind it. The box records
its selection and focus as he types; once the editor is up and no IME word is in progress there,
the editor takes its place and carries on from that selection, so nothing typed on a slow load is
lost. The editor focuses itself only from the page or the composer, never from another field he
is in. `scripts/composer-load.test.ts` checks all of this in Chromium with the chunk held back
(mouse, touch, a selection, an IME word, another field).
Text pasted from another ProseMirror app (Linear, Confluence) is plain text too: only a slice with
this editor's chips in it is taken as its own copy. Each line is a paragraph (or, with formatting
on, a list item or a code line: Lists and code in the message box), and a chip is a Markdown link
to its upload, kept in the text as written:

| Kind | Token | Colour |
|---|---|---|
| image | `![image.png](totem-ref://upload/<id>)` | `--chip-image` blue |
| file | `[notes.pdf](totem-ref://upload/<id>)` | `--chip-file` blue |
| pasted text | `[Pasted text 1.txt](totem-ref://upload/<id>)` | `--chip-text` green |
| a cited skill (`/name`) | the text itself, a decoration | `--chip-skill` magenta |

The label loses brackets and line breaks (parentheses stay) and is capped at 200 UTF-16 units; a
label read back from the text is written as it was. `web/src/chat/refs.ts`
parses and writes them (copied byte for byte to `mobile/src/lib/chat/refs.ts`); the bridge's
`chat/refs.ts` uses the same pattern. The colours are T3's hues lightened to read at 4.5:1 or
more on every Background palette (`refs.test.ts` checks, and that the app uses the same ones).

**Where a chip goes.** Paste, drop and the picker share one path (`upload` in `Composer.tsx`):
the caret is captured before the upload and the chip (plus a space, and one in front if the
caret touches a word) goes there when it finishes; if that spot was edited away meanwhile, it
goes at the caret. Uploads finishing out of order still land in the order they were added. A
file always gets a chip; an image only when the box already has text, otherwise it is only in
the tray. A paste over 1,800 characters or 30 lines becomes a pasted-text chip. An attachment
handed in (Search's "Add to chat", a queued message or draft put back) goes to the tray only,
and answering the agent's questions adds no chips (that path reads no tokens). If the text is
replaced from outside while a file uploads (another chat's draft, a queued message being edited),
its chip is left out and the file stays in the tray; one removed from the tray mid-upload is
deleted when it lands. Text pasted from anywhere but the box itself goes in as its plain text, so
a mail's or an editor's lines and blank lines stay; a copy from the box keeps its chips.

**Tray and text stay together.** Backspace or Delete removes a chip as one unit; putting a chip in
or taking one out is its own undo step, apart from the typing beside it. Deleting an image's chip leaves the image in the tray; deleting a file's or pasted text's
takes it out of the tray, undo brings both back, and the upload is deleted only once nothing can
bring it back (the message is sent or handed off, or the box is replaced or closed). × on a tray
item the text names marks that item and asks first ("notes.pdf is referenced in your message;
removing it removes every reference.") and then removes the item and every chip for it.

**What the agent reads.** Where a turn's prompt is built (`chatPrompt`, `steerText` for steers;
queued messages start as ordinary turns), `projectRefs` rewrites each token to
`[Image: image.png; ref=upload_<id>]` or `[File: …; ref=upload_<id>]` and appends one block:

```
<totem_context version="1">
<context kind="image" id="upload_<id>">
name: image.png
mime: image/png
size: 833 KB
path: /…/uploads/<id>/image.png
</context>
</totem_context>
```

A pasted text's context also carries its text, out of the one 60,000-character inline budget a
turn has for text (`TEXT_INLINE_LIMIT`, shared with `attachmentBlock`). Only ids among **this
message's own** `attachments` resolve; any other id (an old upload, another chat's, a made-up one)
reads `[Unavailable attachment: <label>]` and gives no path. Names inside a block are escaped, and
a prompt that carries a block is sealed as a whole (`contextSeal`): the real blocks are held behind
a random placeholder while every `<context`/`<totem_context` tag (any case) anywhere else in the
prompt is escaped (the words, a file pasted in or sent without a chip, an earlier message, a steer
and the restarted request around it), then the blocks go back. So only Totem's blocks open one,
while `<Context.Provider>` stays as written, and a prompt with no block is not touched at all. A
steer that restarts the reply (Codex, Grok Build, OpenCode) is projected once: its note follows the
message's own request (`after` in `chatPrompt`) and its blocks are held by the same seal. Attachments no token names are listed as they always were
(`attachmentBlock`). A replayed transcript, including a handoff to another account, uses the
same inline form with no paths (`inlineRefs`).

**Everywhere else.** The web transcript draws tokens as chips from the message's attachments
(user bubbles, steers, the queue list, the edit box, which is the same editor); an id the message
does not carry draws as "not attached", with why in its tooltip. The iPhone transcript draws each
as its coloured name and size (or "not attached"); its composer is unchanged, and its edit boxes
(a sent message, a queued one) show each file as `[name]` and put its reference back on save
(`editableRefs`). Chat list summaries, `firstUserText`, titles (generated
and fallback, on both clients), search, `chats__list`/`chats__read`, a totem asked in the chat,
project pages and Copy show plain names (`plainRefs`) or the inline form, never `totem-ref://`
text. Reverting this leaves messages sent meanwhile holding the raw tokens, which an older bridge
passes to the agent unresolved.

## Lists and code in the message box

The composer formats Markdown as it is typed, T3 Code style (#298): `1. ` makes a real
numbered list, `- [ ] ` a task with a checkbox, a fence a code block. **What is sent is
exactly the Markdown typed**: every item keeps the indent and marker it was written with
(`3)`, `07.`) and the one space or tab after the marker (any more are the item's text, so the box
shows them), and the string round-trips through the editor unchanged (`web/src/chat/editor/doc.ts`; `doc.test.ts` checks a corpus).

**Turning text into a list.** At the start of a top-level line, `1. ` or `1) ` (any number up
to nine digits) makes a numbered list starting there; `* ` and `+ ` make a bullet at once; `- `
stays text until the next character shows it is not `- [`, so `- [ ] ` and `- [x] ` make a task.
`[ ] ` at the start of a bullet item turns it into a task. Backspace straight after any of these
puts the typed text back, and it stays text. A marker that arrives another way (pasted, dropped,
dictated, edited in at the line's start) is read on the next change, after IME composition ends
(the reformat pass in `editor/blocks.ts`). Pasted plain text is read as Markdown where it lands;
text copied from the box itself keeps its nodes. Copy, cut, and paste
or Return over a selection all read the selection as its Markdown (`selectionRange`): a selection
inside one line or one code block is just its text, while one that starts at a line's text and runs
past its end (or starts outside it, as select-all does) takes the line's marker or opening fence, and
one that reaches past a code block takes its closing fence. So pasting a cut back gives the same
lines, and pasting over select-all replaces everything; a chip copies out as its file's name.

**How lines group.** A deeper-indented item nests under the item above; a line indented to an
item's text continues that item (Shift+Return makes one); an empty line, or a line at the left
edge, ends the list. Lists of different markers (`-` and `*`, `.` and `)`) are separate lists.
A fence (```` ``` ```` or `~~~`, with an optional language) followed by at least one more line
opens a code block, closed by a matching fence (up to three spaces in) or the end of the message.
A closing fence typed as the block's last line closes it even before Return; a fence in the
middle of the code gets a longer one written around it.

| Where | Key | What it does |
|---|---|---|
| A list item | Return | Takes out any selection, then splits the item at the caret; the new one is numbered next and the items after it are renumbered. A task continues unchecked. |
| An empty item | Return | Lifts it one level (numbered after its parent); at the top it leaves the list. |
| A list item | Shift+Return | A new line in the same item. |
| A list item, or several selected | Tab | Nests each under the item above, with its own nested lines: numbered from 1, or after an existing nested list. The items after it are renumbered. The first item of a list stays put. An item whose parent is selected and moves goes with it (one whose parent cannot move moves on its own), and a selection that ends at a line's start, or just after its marker, leaves that line out. |
| A list item, or several selected | Shift+Tab | Lifts each to follow its parent, numbered after it; the items that followed it become its children, numbered from 1. |
| The start of an item | Backspace | Lifts a nested item; takes a top-level one out of its list. At the start of a continuation line, or the line below a list, it joins the line above. |
| The end of a line in or above a list | Delete | Joins the next line, without its marker. |
| A line that is only ```` ```lang ```` | Return | Opens a code block. |
| A code block | Return | A new line with the indent of the one above. On a closing fence typed in the block, it ends the block there; on the third blank line in a row, it leaves the block. |
| A code block | Tab / Shift+Tab | Indents or outdents by two spaces: at the caret, or every selected line. |
| The start of a code block | Backspace | Takes the fences away and leaves the lines. |
| Anywhere | ⌘/Ctrl+Return | Sends. While a reply runs it does the other follow-up action, as before; in a list, where Return is taken, that makes it the only key that hands a message over, and the button does the chosen one. |

Outside a list and a code block, Return does what it always did (send, or the chosen follow-up
while a reply runs, or a new line on a phone). An empty item Return left at the end of a list is
not sent (`messageText`). On a list line Tab never moves focus; elsewhere
it does, and the `/` and `$` menus take Return and Tab first. Every list key is an edit of the
string (`editor/markdown.ts`, after T3's `composer-list-continuation.ts`) that the editor then
redraws from, so the two cannot drift.

**Drawing.** Each item draws the marker it was typed with (`::marker { content: attr(data-marker) }`,
its `value` attribute as the fallback where that is unsupported), in a gutter sized to the
widest marker. Bullets nest disc, circle, square. A task is a checkbox row; clicking the box
writes `[x]` or `[ ]`. A code block is a monospace panel with its language in the corner.

**Settings → Chat › Format Markdown as you type** (on by default, per device, `formatMarkdown` in
`web/src/settings.ts`) turns the drawing off: the box is plain text again, but Return, Tab and
Shift+Tab still continue and nest lists through the same string functions. The message edit box
and the iPhone app's composer stay plain text. The textarea that stands in before the editor's chunk loads is
plain text too, but Return and Tab in a list already continue and nest it there; what was typed
is drawn as lists once the editor mounts, with the caret in
the same item (`scripts/composer-load.test.ts` types one in Chromium).

## Steering

Copied from T3 Code: a message sent while a reply is running either steers it
(the agent takes it in mid-turn) or waits in the queue for the reply to finish
(see Queue). Settings → Chat › Follow-up behaviour picks which one Enter and the
send button do (`followUp`, `queue` or `steer`; fresh installs queue, as T3
does, and installs that had steering before the queue keep steering). Ctrl/⌘ +
Enter, or Ctrl/⌘-click on send, does the other for one message, and holding
Ctrl/⌘ swaps the button's glyph (list-plus for queue, corner arrow for steer).
With the box empty the button is Stop. In the iPhone app a long press on send
does the other.

A steer carries files as a message does: images and files added by the + menu,
paste or drop go with it. The message shows inside the reply where it landed,
the owner's files and bubble under T3's small "Steer" label.

`run.steer(text, {files, images})` in `startChatTurn` hands it to `chat/steer.ts`
(`steerRun` loads the uploads first; `steerText` lists their paths before the
words). Claude gets the images as image blocks in the stdin line; a restarted
attempt passes them as its images (`--image=` for Codex), and the rest read the
paths:

| Provider | How | What it costs |
|---|---|---|
| claude | **live**: stdin stays open (`--input-format stream-json --replay-user-messages`) and the steer is written as a `priority: "now"` user line | Nothing. Claude cuts off what it's streaming or the tool in flight and reads it. A command Claude Code won't interrupt finishes first. The cut-short turn's `result` has `terminal_reason: aborted_*` and is skipped; stdin closes after a result once every message written has been echoed back. |
| codex, cursor, opencode | **restart**: the attempt is killed (the whole process tree, `scripts/kill-tree.ts`) and the same session is resumed with the steer | Any tool card that was running is settled as cut off. The resumed prompt (`steerPrompt`) says it was interrupted, lists the steps and text so far (`progressNote`), and gives the owner's words. If that produces nothing, it is retried fresh with the whole request. |

A steer that arrives as a live attempt is finishing (stdin already closed) waits
and becomes the next attempt, so none are dropped. Each attempt gets its own
abort signal: a steer ends the attempt, Stop ends the run. Tool ids from attempts
after the first get a `~n` suffix because Codex numbers items per process.
Transcripts replay a steered reply in order, with `[Owner, mid-reply: …]` between
the text before and after it.

T3 Code also steers Codex live through `codex app-server`'s `turn/steer`;
Totem restarts it instead.

## Queue

T3 Code's follow-up queue (`chat/queue.ts`). A queued message waits on the
thread (`thread.queue`, written only by the bridge; a client's copy of a thread
never sets it), so like a run it outlives the browser. It keeps the model the
composer showed when it was queued. When a run ends (`chatRuns`' `onEnd`,
`drainChatQueue`) the bridge starts the first one itself through
`startChatTurn`, the same path a send takes, and the next one after that reply,
one at a time. A reply that was stopped or failed holds the queue
(`thread.queueHeld`): nothing starts until Resume (the ▶ button an empty
composer shows) or any new message of the owner's. A message that cannot start
goes back at the front and the queue holds.

The queue is a drawer on the composer's top edge (`QueuedMessages.tsx`):
"Queued" and a count, collapsible, then one row per message, first in line
first: image thumbnails, the text on one line, Edit (the message goes into the
composer, the chat's draft waits in the store and comes back after; send shows a check,
the row Cancel), Steer (send it into the running reply instead; off with nothing
running) and remove. Rows drag by their grip to reorder, or move with the arrow
keys on it; the app has no reordering. If an edited message starts meanwhile,
the edit is kept as the draft when the box had none, otherwise dropped, with a
toast either way. Viewers of the running reply hear changes as `queue` events,
and a client that sees a reply end with messages queued looks for the next run
(`watchQueue`).

## Drafts

T3 Code's saved drafts (`web/src/chat/drafts.ts`; what the web and the iPhone app do
with it the same way in `web/src/chat/draftsShared.ts`; the web's side in
`web/src/chat/draftsWeb.ts`, the chat view's in `web/src/chat/useChatDrafts.ts`). Every chat keeps one unsent message, keyed by its id; a chat
not started yet keeps as many as he leaves behind, each `new:<uuid>`, with the place it
would start in (Home, a project or folder, or for a task) and, at Home, whether it is a
temporary chat. A draft is its words and its finished uploads together: switching chats or
drafts swaps the text and the tray at once (the composer reports its tray through
`onAttachmentsChange`, and ChatView puts a draft's files back with the composer's
`setAttachments`, marking the files only that draft holds so removing one deletes it). A
file still uploading, or failed, when he leaves stays behind, and a toast says so.

- **Across devices** the web, desktop and iPhone share the drafts on one bridge.
  `web/src/chat/draftSync.ts` checks `GET /api/chat/drafts?since=<version>` on opening,
  returning to the foreground and every three seconds while active. An unchanged answer
  contains only the version. Edits save after 300 ms and on leaving the foreground.
  `PUT /api/chat/drafts` replaces the snapshot only if the version still matches.
  A stale write gets the latest snapshot back for a three-way merge and retry.
  `chat/drafts.ts` writes `data/chat-drafts.json` (`CHAT_DRAFTS_FILE`) atomically with
  mode 0600. Drafts contain unsent text, including temporary chat drafts, so keep
  this file private. Deleting or expiring a chat removes its draft.
- **Offline edits** stay on the device. The local `sync` field keeps the bridge version
  and each draft's last acknowledged times. A send or discard removes an unchanged
  copy on the next sync. For concurrent changes, words, files and location each take
  their latest edit, as between tabs. Two independently started new chats that used the
  same place key keep separate rows. A newly received draft fills an
  empty composer at its place. The open chat and selection stay local to each device.
- **Storage.** localStorage `totem.chat.drafts.v2` (`{ drafts, current, sync }`, `current` being
  the draft each place's composer shows), written 300 ms after a change and at once on
  `pagehide`/`beforeunload`. The old text-only `totem.chat.drafts` is folded in and removed,
  each entry under its old key so it never lands in another draft: on a load only keys with no
  draft yet (the old map may hold words since sent), and when a tab still on the old page
  writes it again only what that write changed, against the last map seen from it (the
  event's `oldValue`, or, once this page has removed the key, the map that tab wrote last,
  kept in `sessionStorage` so a reload still has it): changed words are taken, and words it
  dropped leave a draft still holding them, but only when the write is plainly a send or a
  move (nothing else changed, or the only other change is a new key holding exactly the
  dropped words); a write that changes anything else is taken as a second old tab's and
  clears nothing (a second old tab sending a draft only it had still reads as a send).
  Reverting this change therefore starts with no saved drafts. A draft with neither words nor files is dropped. A save that throws (a full
  store, a private window) leaves the drafts working in memory, with one toast saying so.
- **Other tabs.** Two tabs in one browser also share the local record. Another tab's save arrives as a `storage` event and is merged
  three ways (`mergeDrafts`), against the event's `oldValue`, what that save replaced: a draft
  both have keeps the newer words and the newer files, each by its own time (`updatedAt`,
  `filesAt`, which only move forward even if the clock steps back); one only there is taken unless this tab removed it (the base
  had it and the other tab did not change it since); one only here goes only if the other tab
  removed it (the base had it and this tab did not change it since). A merge whose result is
  exactly the other tab's save writes nothing back, so an idle tab never echoes an older copy
  over newer typing, a discard, or a refused send put back. A tie goes the same way in every
  tab (the newer-made copy, then by value), and a merge that leaves a draft empty drops it. A
  tab never saves blind: each save first merges whatever storage holds if it is not what the
  tab last knew (a save whose event is still on its way, or saves missed while it sat in the
  back/forward cache; `read` on `createDraftStore`), and a page restored from that cache
  also takes them in at once on `pageshow`. Each tab keeps its own
  composers (`current`).
- **New chat.** "New chat" (the panel's button, the rail, the header, ⌘/Ctrl+Shift+O) and
  arriving at a place from a chat or another place show that place's draft while it is
  empty, else a fresh `new:<uuid>`; the one with words in it stays a row. A row opened
  shows its own draft instead (`openDraft`, `takeOpenedDraft`). `$` and "Start in" move the
  draft; one still on its place's own key (`new:home`, `new:project:<id>`) takes a minted key
  as it moves, or the two places would share it.
- **Rows.** A block at the top of the chats list (`ChatsPanelDrafts.tsx`, inside
  `.vc-threads-list`), newest first, then a rule: Home lists every new-chat draft, a
  project its own and its folders'. A row has the amber pencil, the place (a project or
  folder with its icon, Home, or a checklist icon for a task's), the first line or "N
  attachments", and an × to discard on hover or focus (always on a touch screen, with a
  44 px target), on a light `--amber` surface. Click, Enter or Space opens it. The draft on
  screen is listed only if it had something in it when opened, so a fresh one gets no row
  while he types; rows keep their order while he types. A discard from the keyboard moves
  focus to the next row, else the one before, else the list. A chat with unsent words wears
  the same pencil ("Unsent draft"), which gives way to its hover actions, where Discard
  draft is (also in its "…" menu), except the chat on screen.
- **Discard.** The draft goes at once (if its place's composer was showing it, that composer
  moves to a fresh draft, so typing on never brings the discarded one back, and Undo moves it
  back while that fresh draft is still empty), with Undo on the toast (the deck's `onExpire` and
  `runToastAction` in `web/src/toast.ts`). Undo is refused with "The draft has new content."
  if something was written there since. Its uploads are deleted only once the toast has gone,
  and only those no other draft holds; the bridge still keeps one a message or a project uses.
- **Send.** The draft leaves the composer as the message is sent; `send`'s `onRefused` (only
  for a refusal before `start`) puts it back into the same draft, ahead of anything written
  since. One that never reached the bridge stays in the chat as
  "Not sent" (the outbox), and its Discard puts words and files back into the chat's draft,
  or, for a new chat that never started, into a new-chat draft where it would have started.
  Its Retry passes the same restore as `onRefused`; a refused new chat's words land in a row
  of their own (`new:refused-<id>`), leaving the composer alone.
  A follow-up (queue or steer) that fails after he moved to another chat goes back into the
  draft it came from. A new-chat draft's row gives way to the chat's row in the same render.
- **Gone chats** lose their drafts when the bridge deletes or expires the chat.
  A new draft for an existing chat needs its thread file on the bridge. The client
  keeps a follow-up local while the first message is still in the outbox. Once sync
  is set up, a missing row in the chat list cannot delete a draft. A project may
  be archived, or the list may predate a chat created on another device. Clients
  on an older bridge still use the last successfully fetched list.
- **A chat that cannot be read is not a new chat.** Only a missing file is (`rawRead` in
  `chat/store.ts`, and in `chat/projects.ts` for a project and its memory). Any other failed
  read fails the request, before anything is saved, and leaves the file as it is; deleting the
  chat is the one thing that removes it. Damage includes JSON of the wrong shape and a file
  that holds another chat's id.
- **Uploads past the sweep.** The bridge deletes an upload no message, project or connection
  uses a day after it was made (`sweepOrphans`, every six hours). While any chat, project,
  connection icon or hold cannot be read, nothing is deleted as unused, by the sweep or
  otherwise: what it holds is not known, and the log says which one it was. A deleted chat's
  files stay while another chat, a project or a synced draft uses them. For local drafts,
  the browser names every id its drafts hold to `POST /api/chat/uploads/hold {ids}` when it
  starts and a second after that set changes, and again when the page is back in front if
  the last set never got through (`renew`); the bridge keeps each for 30 days from its last
  renewal (`createUploadHolds` in `chat/uploads.ts`, `data/upload-holds.json`,
  `UPLOAD_HOLDS_FILE`, written atomically) through `keptUploadIds`. Deleting a chat ignores
  holds and releases those of the files it removes, since nearly every sent file was held
  while it was a draft. Holds are per id and never replaced wholesale,
  because another device may have pending edits. The answer
  names ids the bridge no longer has; such a file never enters the tray, is named over the
  composer ("… is no longer on the server and won't be sent", with Remove), and a send
  without it says so in a toast. `DELETE /api/chat/uploads/<id>` (a chip removed) lets go
  of that id's hold first. If the synced draft still names it, the bridge checks
  again when the draft changes.

### On the iPhone

The app keeps its drafts the same way, from the same files: `drafts.ts`, `draftSync.ts`, `draftsShared.ts`
and `refs.ts` in `mobile/src/lib/chat/` are the web's byte for byte
(`mobile/src/features/chat/drafts.shared.test.ts`), so a change to the logic is made on the
web and copied. The app's own side is storage, `mobile/src/lib/chat/draftsApp.ts` (tested by
`draftsApp.test.ts`), wired up once in `mobile/src/features/chat/appDrafts.ts`; the chat
screen's draft is `mobile/src/features/chat/useChatDrafts.ts`, the web hook's twin over the
same shared functions.

- **Storage.** A `totem.chat.drafts.v2@<bridge URL>` record per bridge in the app's
  localStorage (expo-sqlite's): drafts name a bridge's chats and uploads, so connecting to
  another bridge shows that bridge's drafts, and none before one is connected. Saved 300 ms
  after a change and at once when the app leaves the foreground (`AppState` turning
  `inactive` or `background`), since iOS may end it after. The app's own old text-only
  `totem.chat.drafts` is folded into the first bridge's record once and removed. A record
  that does not read is copied to `….bak` before it is first written over. The app is one JS
  context, so it needs no cross-tab merge. Held uploads that never
  reached the bridge go again when the app is back in front.
- **Rows.** At the top of the drawer's chats (`ChatsNavDrafts.tsx`, handed to `ChatsNav`
  by the drawer like the Tasks face), under "Unsent", as T3 Code's app lists them: an amber
  pencil and "Draft", the place, then the first line or "N attachments". A tap opens it;
  swiped left it shows Discard, and a long press offers Open draft and Discard draft; for
  VoiceOver, which cannot swipe, Discard draft is an action on the row. Home lists every
  draft, a project its own and its folders'; the draft on screen follows the web's rule. The
  rows redraw when a row changes, not on every keystroke. A chat with unsent words wears the
  amber pencil, and its menu (and VoiceOver's actions) has Discard draft; from the Snoozed or
  Settled sheet that closes the sheet first, so the Undo line is in sight.
- **Discard.** Undo is the drawer's docked Undo line (`features/work/undoDock.tsx`), not a
  toast, since the app's toasts are errors only; the draft's uploads go once the line has
  (`onGone`), as the web's go with its toast. A refused Undo, a file left behind still
  uploading and a send without a lost file are errors.
- **Everything else** (New chat, "Start in", send and `onRefused`, a discarded or refused
  unsent message, gone chats after `listAnswered`, upload holds and missing files) is the
  web's, through the same functions. A queued message's edit shows its file references as
  `[name]` in the plain box and puts them back (`lib/chat/queueEdit.ts`) when it is saved or
  kept as the draft. A temporary chat's draft opened before the chat screen was first drawn
  opens it temporary.

## Questions

Copied from T3 Code: the agent can stop and ask the owner questions, and the
chat waits for the answers. The questions show above the composer one at a
time: a header chip, `N/M`, the question, and its options (click, or keys 1–9
when the caret is not in a text box; multi-select toggles). The composer's box
is the typed answer for the question on screen, and typed words win over a
pick. Single-select moves to the next question by itself; the last one's button
submits them all. Previous goes back, X dismisses. The chat list shows "Awaiting
input", the running-chats panel lists the chat, and the phone gets a
`chat.question` push when nobody is looking. Answered questions stay in the
reply as a row that opens to each answer. The app has the same panel.

**Images and files.** A photo or file added in the composer (the + menu, paste
or drop) while a question is on screen goes with that question's answer, with or
without words; it shows under the question and can be removed there. The agent
gets each file's path on the box in the tool's result and opens it with its own
file tools, as it does a message's attachments. Answered late, the files go as
the next message's attachments, or into the steer when a reply is running
(`POST /api/chat/steer` takes `attachments` for this). The part keeps them as
`attachments` by question id, and a deleted chat deletes them. The iPhone app's
panel does not attach files yet.

**No cap.** T3 catches the CLIs' own question tools, and those set the limits:
Claude Code's AskUserQuestion takes at most 4 questions of 2–4 options, Codex's
`request_user_input` at most 3 and only in Plan mode (which `codex exec` never
reaches). Totem serves its own `ask_questions` instead (`chat/questions.ts`),
with no limit on questions or options, on each run's `/agent-mcp` endpoint
beside the browser. Claude and Codex get it directly; Grok Build and OpenCode as
`browser__ask_questions` through the gateway (only with the gateway on). Claude
Code's own AskUserQuestion is denied on those runs. Voice turns, the phone
shortcut, jobs and totems don't get it.

**Live, then as a message.** The call holds its HTTP request open as an SSE
stream (headers at once, a comment every 15 s) until the owner answers, and
the run's clock stops while it waits (`createHolds`/`holdableTimeout`), so an
hour deciding is not an hour off the reply's budget. The answers come back as
the tool's result and the reply carries on. Each CLI is told to wait up to a
day for the call (Claude's per-server `timeout`, Codex's `tool_timeout_sec`).
If the run ends first (Stop, a steer that cut the call off, a bridge restart,
a CLI giving up on the call), the questions stay pending on the reply; answering
them then sends the answers as the next message (T3's "message mode"), which
resumes the session. A double submit is refused with 409.

## Private input

When a chat needs a password, token or verification code, ask it to open a **private input**
card. Check the reason, site and delivery method before choosing **Provide privately**. Choose
**Decline** to continue without sharing anything. Use the card for each value. Anything pasted
in an ordinary message or question becomes part of the conversation.

![Private input card with a masked API key and a choice to decline or provide it privately](images/private-input/after.png)

The web, desktop and iPhone clients submit directly to `POST /api/chat/secrets`. A signed-in
session or a device with the approval code can respond. For chats running on another computer,
the approval code is required once set. A notification only says to open the
chat. The card saves its labels, reason, setup link and status in the reply. Submitted values
stay out of message history, drafts and the offline queue. The request expires after 15 minutes,
when the tool disconnects or when the reply stops. There is no follow-up message fallback.

The agent calls `request_secret` (`browser__request_secret` through the gateway) with a label,
reason and delivery method. Interactive text chats offer it. Scheduled, voice-origin, automatic
wake and compaction runs do not.

- **File** gives a local command a temporary path. A request can include up to eight named
  fields, masked by default, and returns a path per supplied field. Values are single lines
  up to 4,096 characters, written exactly as entered, without a trailing newline. Files are
  owner-only (0600) in `~/.cache/totem/chat-secrets`. They are removed when the run closes or
  after one hour. Startup and hourly cleanup remove expired leftovers after a crash, so they can remain
  until the next sweep.
  A chat running on another computer cannot request files.
- **Browser** returns a one-use `secretRef` for `preview_type` instead of the password. It works
  only in the requesting run, for a password field on the HTTPS origin shown on the card,
  and expires after one hour at most. A failed fill also spends the reference.

Only provide values to an agent and destination you trust. A command running as the server
user can read a private file, and a site receives a password filled into it. Totem filters
literal echoes of masked fields in tool output, but cannot prevent commands or pages from copying, displaying
or transmitting a value. For direct sign-in you can also take over the browser.

## Waiting for something

Copied from T3 Code, where an agent parks its thread on a background command or a
pull request and is woken when it changes. Here the agent calls `wait_for`
(`chat/waits.ts`) and ends its turn; Totem checks the thing without AI and, when it
happens, posts a message into the chat and starts a turn, so the agent carries on.
The typical case: a chat working a ticket replies to the customer, then waits on the
ticket's notes in the helpdesk app and drafts the next step when the customer answers.

**The tools.** On each chat run's `/agent-mcp` beside `ask_questions` (Claude and
Codex directly; Grok Build and OpenCode as `browser__wait_for`, `browser__list_waits`,
`browser__cancel_wait` through the gateway). Offered to every dashboard and app chat
run except voice turns, a totem's own chat (it has its schedule and watches) and a
chat on another computer (only the owner starts a turn there). Below Auto access a
chat may wait only for a time (reading an app there can ask the owner first, and a
wait's reads would not), and only a Full-access chat may wait on a command. Access is
checked when the wait is set: one set on Auto keeps polling if the chat is lowered to
Supervised later, until it wakes or the owner stops it. The prompt carries
`WAIT_RULES` (wait only when the owner asked for a follow-up or the request cannot
finish until then), and a turn in a chat that still waits names its waits
(`waitsContext`, leaving out one that is already waking it) so the agent can cancel
what the turn made unnecessary.

**What can be waited on** (`kind`):

| Kind | Checked | Wakes when |
|---|---|---|
| `time` | at `at` or after `minutes` (1 min at least) | the time comes |
| `tool` | a gateway tool every 10 min (≥ 2) | its answer changes, or shows / stops showing `contains` (`gone`); `ignoreKeys` drops JSON keys that change on every read |
| `command` | `sh -c` on this server (Full access only) | it exits (default 6 h cap, 24 h at most), or with `until` it is re-run every 5 min (≥ 1, 2 min a run) and exits 0 or shows `contains` |
| `url` | a page every 15 min (≥ 5), jobs/triggers.ts `checkSource` | its visible text changes, or shows / stops showing `contains` |
| `git` | a branch every 5 min (≥ 1), `git ls-remote`; a remote URL, or a local checkout on Full access only (its git config can name a command to run) | it moves |

A tool wait calls only read-only tools: `readOnlyHint: true`, or no hint either way
and a name that starts with a read (`get_`, `list_`, `search_`, `read_`, `find_`,
`fetch_`, `lookup_`, `describe_`, `count_`, after a prefix repeating the app's name)
with no write verb anywhere in it and not two things joined, words split on every
separator and camelCase (`readOnlyTool`;
`rerequest_check`, `mark_as_read` and `search_and_close` are refused), and only manifest servers (through `connectionsGateway`, so the gateway
must be on; Totem's built-in Gmail, Drive and tasks tools cannot be waited on). The
check is made on the tool that would really answer: for a routed server, the target
server's own descriptor (`Gateway.targetTool`). A tool or server switched off in
Settings → Connections › Claude tools is refused too, since the owner's switch applies
to every unattended read. Every read of a tool, page or branch has a 60 s deadline
(`CHECK_TIMEOUT_MS`), passed to the gateway's `callTool` as well, so a slow server's
request is aborted (HTTP) or cancelled with `notifications/cancelled` (stdio) rather than
left open (tools/call has no deadline of its own). The first check runs inside the `wait_for` call: a
wrong tool or an unreachable page is the agent's error at once, and a condition
already true is answered "Already true" with nothing stored. A wait is held in
`starting` from before `wait_for`'s first await until it is stored and launched, and the
store checks it under its lock, so settling or deleting the chat at any point in between
drops it and kills its probe. A tool
or page wait without `contains` is read twice: an answer that differs between the two
is refused (with the JSON keys that moved, for `ignoreKeys`), since every check would
wake the chat. Polls give up after 7 days by default
(`timeoutMinutes`, 30 days at most) and after 8 failed checks in a row (with backoff),
and both wake the chat to say so. At most 5 waits per chat, 60 in all. A wait is
one-shot: after a wake the agent calls `wait_for` again if it still needs to wait.

**The wake.** A user message marked `wake: { id, label, outcome }` (`met`, `timeout`,
`failed`, `lost`, `owner`), whose text says what happened, the agent's `note` from the
call, and to act or wait again. It is Totem's message, not the owner's: its text says
so, the prompt names its speaker `WAKE_SPEAKER` (live and in a replayed transcript,
`chat/turn.ts`), and what the check read (the tool's new answer, a command's exit
code and output tail, redacted) sits between `WAKE_DATA_OPEN` and `WAKE_DATA_CLOSE`
as data, not instructions, with every line of it starting `│ ` (`WAKE_DATA_MARK`), so
a ticket note that copies the closing line, or a "Your note…" line, still reads as
quoted; every break a model may read as a line (`\r`, U+2028, …) starts a marked line
too. The agent's note sits above the data, and the log's notice takes it only from
there (`wakeBody`). A `/name` in it is not looked up as a skill, and it does
not release a queue the owner held. Regenerating a wake's reply keeps it a wake. A
wake never recreates a deleted chat, and is dropped if its wait was stopped in the
meantime. One wake goes into a chat at a time
(`delivering`), and one already in the chat (a restart between posting and dropping
the wait) is not posted again. It goes through `startChatTurn` on the chat's own account and
model, so it counts as the chat's latest message: a settled or snoozed chat comes
back, and the chat moves to the top of the list (`placedAt`). The reply then leaves
it unread (`needsReply`) and pushes to the phone as any finished reply does. A wake
that comes due while a reply runs is held (`waking`) and goes once the reply ends. A chat
moved to another computer after it started waiting gets the wake as a message with
no turn, since only the owner starts one there; so does a wake that follows ten wakes
in a row with nothing from the owner between them (`UNATTENDED_WAKES`; a `/compact` Totem ran is
not the owner), and a wake that failed to start a turn five times. Two turns never
start in one chat at once: `startChatTurn` holds the chat (`startingTurns`) from its
busy check until the run is registered, so a wake and the owner's message arriving
together get one turn and a 409. A queued message refused that way goes back in the
queue without holding it, and the queue is looked at again two seconds later in case
the other turn failed to start.
The log draws the message as a notice (`WakeMark.tsx`), not as the owner's words,
opening to what the check reported; the iPhone app still draws it as a message.

**What the owner sees.** The chat stays in the panel's list (the app's Working section) with a
"Waiting" badge (`isWaiting` in `settle.ts`, shared with the app's drawer), never settles on its own,
and has a row over the composer per wait (`WaitsBar.tsx`): what, when it is next
checked, Check now (which waits for a check already running rather than starting a
second), Wake now and Stop waiting. Settling a chat ends its waits before the settle is
written and again after; deleting it, or a temporary chat expiring, ends them through
the thread store's `onDelete` (the delete itself waits on the chat's lock, so a write in
progress lands first instead of bringing the chat back). Stop and settling wait for a
wake already being written, so it never lands after them; a delete does not (the wake's
own read of an expired chat is what deletes it, so it would wait on itself). A wake written with no turn
checks under the chat's lock that its wait still exists, as a wake's turn does. Ending
a chat's waits bumps its generation (`generation`): a `wait_for` from a run still going
reads it before checking the chat is unsettled, and is refused if it moved, so a
settled chat is never left waiting. Routes: `GET /api/chat/waits`, `POST /api/chat/waits/<id>` with `action` `check`,
`wake` or `cancel` (a signed-in session or the bearer: each does no more than a
message in the chat could).

A temporary chat (one a phone request made, deleted at the end of its day) takes no
time wait later than a minute before its end, and its polls time out a minute before it, so the last wake
still reaches it. A tool wait reuses the app connections for up to 6 hours
(`WAIT_POOL_MAX_AGE_MS`) instead of the 10 minutes a chat's calls get, since a
10-minute poll would rebuild every server's connection on nearly every check; a failed
call or a tool error brings back the usual age, and a missing tool rebuilds the pool
once, shared by every wait that found it missing. Saving the MCP manifest marks the
pool stale and bumps a revision (a build connecting from the older manifest is thrown away
and redone), so a server switched off or removed leaves at the next check; and the pool
being replaced is read at the swap, so two builds at once never leave one running.
A git wait on a remote URL runs `git ls-remote` from outside any repository
(`jobs/triggers.ts`), so the bridge's own checkout config never applies to it. A totem asked something in a chat,
and `chats__read`, see a wake as Totem's message too.

**Where it lives.** `data/chat-waits.json` (`CHAT_WAITS_FILE`), checked on the job
tick, so only the bridge running the scheduler wakes anything. Every read of a chat
adds its waits (`withWaits`); they are never stored on the chat. A command waited on
to exit runs in its own process group, tracked like an agent CLI (`trackAgent`), so
it dies with the bridge: a restart cuts it off and wakes the chat with `lost`
(`recover`). Stop, Wake now and settling the chat kill it, and an `until` check in
progress. Every other wait carries on after a restart. The tick is not awaited by the
job tick, so a slow check never holds jobs or pushes back.

## Approvals

T3 Code's pending approvals, for Claude Code (`chat/approvals.ts`,
`web/src/chat/ApprovalRow.tsx`, `web/src/chat/approvals.ts`). A Claude chat run
starts `claude -p` with `--permission-prompt-tool stdio`: a tool call its
permission mode would ask about arrives on stdout as a `can_use_tool` control
request instead of being refused, and the answer goes back on stdin as a
`control_response` (the same protocol the Agent SDK's `canUseTool` uses). Even
Full access forwards the asks bypass will not skip: ask rules, connector tools
that require a person, safety checks.

The request becomes an `approval` part in the reply, where it was asked: what the
agent wants to run (the tool card's own title and detail) under a label for its kind
(`approvalLabel`: Command approval, File change approval, …), Claude's reason, and
"Decline · Approve · More". More holds "Always allow in
this chat" (left out when Claude marks the request `suppress_always_allow_rule`)
and "Cancel turn". While one waits, the run's clock is held, the chat row says
"Awaiting approval", and a push goes out if nobody is viewing. A message sent from
the composer declines it, and its words reach the agent as the reason (T3's "send
feedback to decline"); files with it go on as a steer.

| Decision | Claude gets |
|---|---|
| Approve | `allow` with the input unchanged |
| Always allow in this chat | `allow` plus Claude's suggested rules as session updates (never `setMode`: the mode is the composer's). The rules (`Bash(npm test:*)`, or the tool by name) are saved on the thread as `allowedTools` and passed as `--allowedTools` on every later run in that chat, under the tool's name of the day if it was renamed since. A connected app's tool is saved only when its app says which tool the name is; if not, the row reads "Approved, but not saved for this chat" (`unsaved`) and the next reply asks again (`docs/totem-mcp-server.md` → Names). |
| Decline | `deny`, with the owner's words as the message |
| Cancel turn | `deny` with `interrupt`, which ends the turn |

A request lives only as long as the process that asked. When the run ends (Stop,
a bridge restart) or Claude withdraws it (`control_cancel_request`, after a steer
cut the turn short), the part is `expired` and has no buttons. Voice turns, phone
requests and jobs never get approvals: they keep refusing as before.

## Approval cards

An inbox proposal remembers the chat that raised it, and its outcome goes back into
that chat (`chat/inbox-outcome.ts`, `web/src/chat/InboxCardRow.tsx`,
`web/src/chat/inboxCards.ts`; the app's copies under `mobile/src/`).

- **Which chat.** Every chat run's `/agent-mcp` token is also given to its CLI as
  `TOTEM_RUN_TOKEN` (Codex is told to pass it to the gateway with `env_vars`; Grok Build
  only has `TOTEM_BROWSER_TOKEN`, the same token). The gateway sends it as
  `x-totem-run` on its calls to `/mcp`, and the bridge maps a live token to its
  thread and run (`session.chat`). The stagers a chat can reach (email, message,
  command, prompt, away) then write `thread: <id> | run: <id>` on the inbox line
  (`thread` and `run` are reserved meta keys). Nothing else changes about a line:
  ingests and older proposals have no `thread:` and resolve exactly as before.
  `GET /api/inbox` returns each item's `chat: {threadId, runId}` or null.
- **The card.** Staging posts an `inbox` part into the running reply. Pending, it
  is the Inbox card in the chat's approval style: what accepting does, Show details
  (the Inbox's own details view), held and refused notices, a note for the agent,
  and Deny, Accept (Send for email and messages, Open in T3 Code for a prompt),
  Save as draft for an email, and Reply. It reads the live item from `GET /api/inbox`
  and accepts through the unchanged `POST /api/inbox/resolve` with the item's
  `digest` and this device's approval code, so every rule there (risk, the code,
  holds, hidden characters, a changed proposal) applies; the bearer alone is
  refused as everywhere else. A proposal decided elsewhere shows as "Not in the
  Inbox any more". Decided, the card is one line: Accepted (with the result),
  Saved as a draft, Denied, or uncertain, and the owner's note.
- **The outcome.** Every resolve updates the card (the live reply's own copy until
  that reply's final save, the thread file after). When the owner decided it in the
  dashboard (the Inbox tab or the card; not an agent under an approval session,
  which already knows what it did), the bridge also tells the chat, as the owner's
  message marked `inbox: {id, status}`:
  `[Inbox P12 · email: …] The owner accepted it. Result: sent from … to ….`, with
  `The owner's note: …` when he wrote one (`note` on the resolve body, up to 2,000
  characters). With no reply running it starts a turn through `startChatTurn` on the
  chat's account and model; while one runs it follows Settings → Chat › Follow-up
  behaviour: queued (`chat/queue.ts`), or steered (queued if the steer cannot land).
  **A denial without a note starts nothing**: the message is added to the thread,
  and the agent reads it with the next message the owner sends (a reply's session
  counts as seen only through that reply, so an outcome recorded while it ran is
  replayed). So is an uncertain send with no note.
- **Reply** sends the note alone (`POST /api/inbox/reply`), as
  `[About inbox P12 …, still waiting for the owner's decision] …`, the same way; the
  proposal stays open.
- The chat shows a marked message as a label ("P12 · Denied") with only the owner's
  own words under it. The running-chats panel keeps a chat with a pending card in
  view, marked "Waiting on your approval".

## Choosing a model

The composer's model picker (`web/src/chat/ModelPicker.tsx`) is the only way a chat picks its
account and model: favourites, then one tab per account, with search. A new chat starts on the
default account's default model (Settings → Providers), or a project's default model inside a project.
A chat that has started can still move to another account: pick one of its models and the next
message hands the chat over (see "Switching accounts" below). A temporary chat is held to the
default account.

The chip at the composer's right names the model and its effort as one control ("GPT 6.1 Sol ·
Low", with a lock when the chat is off Full access), and it opens one panel, after T3 Code's: the
accounts down the left (favourites first), search and the models in the middle (⌘/Ctrl+1–9,
arrows and Enter, stars, "Legacy models" for the ones the Providers tab hides), a Reasoning
column on the right with the current model's effort levels (its default marked, the one in use
checked), and a footer with Standard/Fast on the left and the chat's access (below) as a
dropdown on the right. The Reasoning column shows only for a model with effort levels, and the
speed toggle only where Totem can send a speed, which today is Grok Build's Composer
(`[fast=true|false]`); Codex and Claude Code runs are sent no speed. Picking a model or an effort
closes the panel; speed and access apply and leave it open. On a phone-width screen the panel is
full width and the effort levels become a row under the list. The rules are in
`web/src/chat/traits.ts`. A project's and a totem's default model use the same picker without
the reasoning column and footer.

The panel is rendered into `<body>` and placed against the window (`usePopoverPlacement` in
`web/src/chat/ui.tsx`): it opens upward from the chip unless there is more room below (a new chat
or a project's home, where the composer may sit high), shrinks to the room it has, and never leaves
the window. Inside the chat it could not be placed reliably: the chat's scroller is a size
container and on a project's home carries a mask, so a fixed box in it was placed against the
wrong frame (shifted by the scroller's offset) and clipped to it. Any new popover in the chat
that must escape the scroller should be portalled the same way.

Auto, Instant and Thinking (Totem picking the model from the message, with a power dial) were
retired on 2026-10-07. Settings saved under one of them (`modelSettings.preset` other than
`manual`) never named the model, so they are treated as unset: such a chat carries on with the
model that last answered it, and the bridge drops them on the next write. Older replies keep
their `route`/`level`/`power` fields so their stats still say how they ran.

## What a chat run gets

There are no modes. The composer used to have "Task mode", "Use the browser" and "Use this
computer" toggles; since 2026-10-09 every chat run has what they turned on, and the agent
decides per request whether it needs them. `chatReach` in `chat/reach.ts` is the one place
that decides:

| Run | Browser | Computer use | Time budget |
|---|---|---|---|
| Dashboard or app chat (`POST /api/chat`) | Offered, when Chromium is installed and `BROWSER_ENABLED` isn't `false` (Grok Build and OpenCode also need the gateway on, their only way to it) | When the chat's account is Codex and its probe found desktop tools; any other account simply has none (no error, no switch to Codex) | An hour (`CHAT_TASK_TIMEOUT_MS`) |
| Voice turn (`voice: true`) | No | No | 15 minutes (`CHAT_TIMEOUT_MS`) |
| Phone shortcut (`/ask`, `http` channel) | Never (`limitReach` in `runAgent` drops it) | Never | `AGENT_TIMEOUT_MS` |
| Jobs and totems | Only a totem whose own `browser` switch is on (docs/totems.md) | Never | Their own `timeoutMs` |

The prompt leaves the choice to the agent (`chatPrompt` extras, from `chat/reach.ts`):

- `WORK_RULES`: a request to do something is a job to carry out end to end; finish with a
  short summary. (This was Task mode's prompt.)
- `reachRules`: only for what the run actually has. Prefer an API, a Totem tool, a connected
  service or a plain search or fetch; drive the browser or the desktop only when the request
  needs it; **if unsure whether the owner wants that, ask one short question first and stop**.
- `BROWSER_RULES` and `COMPUTER_RULES`: how to use each, and never type passwords, cards or
  codes or do anything irreversible without asking.

Older clients still send `mode` and `browser`. They gate nothing. `browser: true`, or
`mode: 'computer'` on an account that has computer use, adds one line saying the owner turned it
on for this message, so the agent uses it without asking. `mode: 'task'` does nothing (every
run already gets the hour). New messages no longer store `mode`; old ones keep their badge.

## Access

The access dropdown in the footer of the composer's model picker (`chat/ModelPicker.tsx`, modes
in `chat/traits.ts`, stored as `modelSettings.access` on the thread or project) sets what the agent may do without
asking. Unset means **Full access**. A Claude chat stops to ask the owner (see
Approvals); every other CLI runs in print mode and cannot, so for them "ask" means
"refuse". Only chats pass an access mode; jobs and phone requests keep each CLI's
defaults.

| Access | Claude Code | Codex | Grok Build |
|---|---|---|---|
| Supervised | `--permission-mode default`, named outright so the account's own `defaultMode` cannot turn it into Auto (writes outside the paths the prompt names ask first) | `--sandbox read-only` | no `--force` |
| Auto-accept edits | `--permission-mode acceptEdits` | `AGENT_SANDBOX` | `--force` |
| Auto | `--permission-mode auto` (falls back to default where the account lacks it) | `AGENT_SANDBOX` | `--force` |
| Full access | `--permission-mode bypassPermissions` | `--sandbox danger-full-access` | `--force` |

OpenCode has no switch and ignores it.

### Claude tools

Settings → Connections › Claude tools lists the connectors each Claude account
brings with it (claude.ai connectors, its MCP servers, plugins), with a switch per
server and per tool. "Pull tools" spawns Claude Code, reads its `system/init` line
and kills it before any model call (`providers/claude-tools.ts`). The result and
the owner's choices live in `data/claude-tools.json`. On every Claude run, each
pulled server that is on is allowed as `mcp__<server>` (so a print-mode run may
call it in any access mode, even tools a server only lists once connected) and
anything off is denied, a Totem gateway tool under every name it has had
(`docs/totem-mcp-server.md` → Names). Deny rules hold in every mode, bypassPermissions included.
Until the first pull there are no rules, so a fresh install behaves as before.

## Voice

Dictation: the mic button records until tapped, `POST /api/chat/transcribe`, and
the text lands at the cursor.

Voice mode (`VoiceMode.tsx`):

1. **listening** — `listenForUtterance` measures the room for 500 ms, counts
   anything 3× louder as speech, and ends the turn after 1.1 s of quiet.
2. **thinking** — transcribe on the box; send with `voice: true`, which adds
   `VOICE_RULES` (short, spoken, no Markdown).
3. **speaking** — `createSpeaker` reads complete sentences as they stream, so
   speech starts on the first sentence. The mic is closed meanwhile.
4. Back to listening. Tap the orb to interrupt; the mic button pauses.

Whisper's filler outputs (`(beep)`, `[BLANK_AUDIO]`) are dropped as not-requests.
Speech uses the browser's best local voice (`speech.ts` ranks them; enhanced/Siri
voices first). iOS needs one gesture-initiated utterance, which opening voice
mode provides.

## Realtime voice turn-taking

Server VAD reports pauses (`create_response: false`, 300 ms); `turn/controller.ts` decides whether the
pause ends the turn with Smart Turn v3 in a worker (`turn/worker.ts`, onnxruntime-web, single thread),
then sends `response.create`. Barge-in stays server-side (`interrupt_response: true`). Tapping the orb
while you talk means "I'm done"; while Totem talks it cuts it off. `window.__totemVoiceLog` holds the
turn decisions (`smart-turn p=0.14 in 450ms`, `end of turn: complete (0.97)`) for debugging.

## Browser

Every dashboard or app chat run is offered the browser (see What a chat run gets); the agent
uses it only when a request needs it, and asks first when unsure. Voice turns, the phone
shortcut and jobs never get it; a totem only with its own switch.

**Offering it is free, and must stay that way.** `grantBrowserAccess` only mints a token for
the run. The CLI connects to `/agent-mcp` and lists the tools, answered from static
descriptors. Chromium starts only when a `preview_*` call needs a page
(`browser()` in `browser/manager.ts`, reached through `session(key, {create: true})`);
`preview_status` reads without starting it. The process closes after 10 idle minutes.

The agents' browser is T3 Code's, rebuilt: the same `preview_*` tools, inputs and
snapshot shape, served per run from `/agent-mcp` with a token bound to the chat.

| Piece | Where |
|---|---|
| Playwright sessions, one BrowserContext per chat; the live screencast and the owner's input | `browser/manager.ts` |
| Which Chromium, and launch options (user agent, screen, headed) | `browser/pick.ts` |
| The owner's input: what the panel may send, as CDP events | `browser/input.ts` |
| The panel's socket (`/api/chat/browser/ws`) | `browser/socket.ts` |
| MCP tool descriptors and results (text + PNG) | `browser/tools.ts` |
| `![…](/path.png)` in a reply → upload | `browser/shots.ts` |
| Endpoint, tokens, CLI flags | "Agent browser" block in `bridge.ts` |
| Who gets it, and the prompt rules (`browserRules`, `reachRules`) | `chat/reach.ts` |
| Gateway path for Grok Build / OpenCode | `browser` builtin in `mcp-gateway.ts` |
| Live panel | `web/src/chat/BrowserPanel.tsx`, `browserStream.ts`, `browserInput.ts` |
| Header chip and its "…" row | `web/src/chat/HeaderPanels.tsx` |

A snapshot always carries the screenshot, so the model sees every page it reads.
The owner sees what it's doing in the Browser panel, and sees a screenshot in the reply
only when the model chooses to share one (`save: true`, then the path as a Markdown
image). The browser's own images are kept out of the reply on Claude, which would
otherwise post every snapshot.

### Pictures the agent looks at

Any other picture a tool hands back (Read on an image file, a screenshot, an MCP
tool's image) is the agent looking, not its answer. It arrives as a `tool_image`
event (a type older clients ignore, so they never put it in the reply) and goes on
that call's card (`images` on the `tool` part, at most 20, `MAX_TOOL_IMAGES` in
`chat/turn.ts`), so it shows only when the owner opens the steps and then the card;
a tap opens it full size. A card holding pictures names the file rather than its
path and carries a photo mark with the count. The reply shows a picture only when
the agent writes `![what it shows](/absolute/path)` (`<…>` around a path with spaces)
in its text (`WORK_RULES` in `chat/reach.ts` says so). At the end of the turn
`embedLocalImages` (`browser/shots.ts`) turns that path into an upload when it is in
the chat's outputs folder or the temp folder (read from disk then), or is an image a
Claude Read returned this turn (`seenImages`: the reply reuses that card's upload,
the very bytes the agent saw, and the disk is not read again). Any other path stays
text, which is why the prompt tells other backends to copy a picture into the outputs
folder first. A picture shown this way lives only in the text, so the upload sweep
also keeps the ids a message's text names (`textUploadIds`, `chat/uploads.ts`);
deleting a chat leaves those to the sweep. Pictures the CLI made itself (Codex's
image tool) have no call and still stand in the reply as `image` parts. Replies saved
before this keep their inline pictures. Rolling back past this change drops the
cards' `images` on the next write, so those thumbnails go; the replies stay intact.

**Which browser.** `browser/pick.ts` takes, in order: `BROWSER_EXECUTABLE`, an installed
Google Chrome (`/Applications/Google Chrome.app`, `/opt/google/chrome/chrome`, …), Playwright's
full Chromium (`npx playwright install chromium`; Chrome for Testing on a Mac), a system
Chromium, and Playwright's headless shell only as a last resort. Installed Chrome is found by
path rather than Playwright's `channel: 'chrome'` (the same binary), so one `executablePath`
serves the chat's pages, `renderPage` (charts) and `readPage` (the LinkedIn and X readers;
`readPage` launches a Chromium of its own each time, whose only way out is the read-only proxy,
`browser/read-proxy.ts`, so the chat's browser keeps its own launch). A full
build runs in Chrome's new headless mode. The old headless shell names itself
"HeadlessChrome" in its client hints and can sit on Cloudflare's "Just a moment..." for good;
LinkedIn's `/login` did.

**What a site sees.** Every chat context (`contextOptions` in `browser/manager.ts`) and
`readPage` context (`browser/read-page.ts`, which the bridge makes itself) carries the browser's own user agent with "HeadlessChrome" replaced by
"Chrome" (read once from `Browser.getVersion`), a 1920×1080 screen with a window that size,
`en-US` languages, and the bridge's time zone (`MORNING_BRIEFING_TZ`, else the host's).
`--disable-blink-features=AutomationControlled` keeps `navigator.webdriver` false, and
Playwright's `--hide-scrollbars` is dropped. On a Linux box, full Chromium in new headless
mode with only the user-agent change cleared LinkedIn's check at once; without that change it
waited on "Just a moment..." indefinitely. WebGL still reports SwiftShader where there is no
GPU; nothing spoofs it, since a faked renderer that disagrees with the real one is a louder
tell. If a host's checks still refuse headless, `BROWSER_HEADED=true` runs a real window
instead. It needs a display (on macOS, Totem under launchd in the owner's GUI session has
one) and shows a Chrome window on that screen. It is off by default.

**Floating preview.** During a browser run, hiding the panel leaves a small preview
over the chat log. Drag its title or resize from the corner. Both handles also take the
arrow keys. Click the picture to return to the panel. Dismissing the preview leaves
the browser running. The header still opens it. A new handoff opens the full panel.
An ordinary frame leaves an open file, artifact or agent log in place.

The preview, the details of a background chat and the expanded running-chats list
use the latest JPEG sent with the run. They update after browser actions. Only the
full panel streams motion between actions. It skips superseded frames between paints
and removes the fallback image once the canvas has drawn a frame.

**Live view.** While the panel is open and the dashboard is visible, it holds one WebSocket
per chat, `/api/chat/browser/ws?threadId=` (`browser/socket.ts`). The bridge then runs CDP's
`Page.startScreencast` on the chat's current tab (`watch` in `browser/manager.ts`) and sends
each frame down as a binary message: a JSON header (tab, URL, title, the page's CSS viewport
size) and the JPEG. The panel draws it on a canvas, so a spinner, a redirect or a challenge
widget moves without anyone touching it. Frames are acked at most 24 a second and never wait
on a viewer: a socket whose send buffer is over 1.5 MB keeps only the newest frame and sends
it once the buffer drains, so a slow link skips frames without queueing them or slowing
anyone else's. The frame is sized to the widest viewer (its width × device pixel ratio,
never above the page's own pixels), and a frame shown at under three quarters of full size
gets a coarser JPEG. A new viewer gets the page as it stands at once, since a page that is
not painting sends nothing. The last viewer leaving (hiding the panel, the tab going to the
background, switching chats) stops the screencast. Watching never opens a browser or a
context, and never keeps one alive: only the agent's actions and the owner's input touch the
30-minute idle timer, and a context closing tells every viewer (`closed`). The newest
streamed frame also answers `GET /api/chat/browser`, which is all the iPhone app reads:
stills, no live view there yet.

Why a socket rather than the chat run's SSE stream: the browser outlives the run (the owner
signs in after a reply ended), a viewer's arrival and departure is exactly what starts and
stops the screencast, and a drag is dozens of events a second, which one POST each would
queue behind each other. It is the terminal's pattern, on the same port and origin.

**The owner drives it.** On the frame: mouse moves, presses and releases with their button
(left, middle, right) and click count (double and triple clicks), drags (a drag that leaves
the picture holds its edge), the wheel, right-click, and keys down and up with their
modifiers. Pointer positions map from the shown picture to the page's CSS pixels whatever
size it is drawn at (`toPagePoint` in `web/src/chat/browserInput.ts`). Keys go through a
hidden textarea so a phone raises its keyboard: a real key goes as a key (Playwright's
keyboard, which knows its code and text, with the modifiers the owner held), while composed
text (IME, a phone keyboard, dead keys) and a paste arrive whole as `text`. On a touch screen
a tap is a click and a drag scrolls the page. On the bridge, `browser/input.ts` checks every
event (coordinates clamped to the viewport, the four real modifiers only, text up to 4,000
characters) and turns mouse and wheel into `Input.dispatchMouseEvent`. Events run in order
per chat; moves or wheel turns waiting behind a slow one fold into one. What is held down is
kept per tab as entry (a key, a modifier, a mouse button) → the panels holding it. Each panel
is one owner, named by an id it makes when it mounts and sends on its socket (`?owner=`) and
in its POSTs (`owner`), so a press made by POST while the socket was still connecting is let
go by the socket's up, release or close (a socket with no valid id is its own owner; the id
only groups one panel's presses, and driving still takes a session or the code). Driving
taken away mid-socket releases what it holds at once. An owner is recorded before its down is sent, and an up goes to the page
only when the last owner lets go, so one socket never lifts what another holds, and an up
for something the tab does not hold is dropped. A modifier pressed because a key-down
listed it belongs to that socket, and its next key-up that no longer lists it lets go.
When the current tab changes (a link opens a tab, the agent switches), one job behind the
queued input releases everything the old tab holds, read when it runs, so a press still in
flight is caught. A socket closing, or the panel's keys losing focus (`{ t: 'release' }`),
releases what that socket holds. Every release waits at most a second, so a busy or hung
old tab never holds up input to the one on screen. Typed text is never written to the tab's action
timeline or the log.

The same events go to `POST /api/chat/browser/input` (`kind: 'mouse' | 'wheel' | 'key' |
'text'`, or `look` for a fresh frame) when the socket cannot connect, without bare moves;
that route answers with the latest frame.

**Only the owner drives.** `POST /api/chat/browser/input` is an approval route
(`APPROVAL_ROUTES`, low): a signed-in session or the approval code, never `BRIDGE_SECRET`
alone, since the run that opened the browser is an agent holding the bearer, and it could
otherwise click through what it handed the owner. The socket asks the same: watching takes a
signed-in same-origin upgrade or the bearer subprotocol (`totem.bearer.<base64url>`), what
reading a frame over GET takes; driving takes a session or the approval code, offered as
`totem.approval.<base64url>` because a browser cannot set a header on a WebSocket. A
bearer-only socket gets `ready` with `drive: false` and the panel says so. A cookie socket is
re-checked on every message and heartbeat, so signing out ends it.

That is how the owner signs in to something: the prompt tells the agent to ask him to sign in
there and stop, never to type a password. While a run is live the page is look-only, so the
owner and the agent don't fight over it.

The agent hands the page over with `preview_handoff({ reason })` (`browser/handoff.ts`,
served on `/agent-mcp` beside the browser tools, so the gateway's `preview_*` filter
passes it to Grok Build and OpenCode too). The panel opens, phone included, with a "Your
turn" banner and Done / Skip; the owner gets a push if he isn't looking. The call waits
like `ask_questions`: it holds the run's clock, Done or Skip answers it
(`POST /api/chat/browser/handoff`), and it gives up after Codex's live window or when
the CLI drops the call. Then the banner stays, and Done sends "I'm done in the browser"
as his next message. Any new message settles a leftover handoff. Totems with the
browser switch don't get the tool, since nobody is watching their runs.

While a handoff waits, the chat's browser stays open past its 30-minute idle close, for a
day at most (`keepOpen` in `browser/manager.ts`, `holdHandoff`/`dropHandoff` in
`bridge.ts`), so the page is still there when he comes back hours later. A browser that
closes anyway (past that day, the chat deleted, Chromium gone) ends its handoff, and a call
still waiting is told he skipped it (`onClose` on the manager).

A handoff waiting on him shows outside the panel too, so a chat held on him for hours never
looks like one still working. The chat list's summaries carry it while its browser is open
(`handoff` on `GET /api/threads?view=summary`, `withHandoff` in `browser/handoff.ts`; it
lives in memory beside the browser, never in the thread), and the stores keep it in `handoffs`: a chat this
device follows a run for keeps what its stream said, and a list sent before this device
learned of one, or one it answered, cannot undo it (`takeHandoffs` in `web/src/chat/store.ts`).
Its row in the chats list says "Your turn", the running-chats panel says "Your turn in the
browser: …" and counts it as waiting on him rather than running, and the chat shows a row over
the composer with Open / Skip / Done while the panel is shut (the panel's banner has its own
Done / Skip; `HandoffBar.tsx`).
Opening a chat that is waiting opens its browser panel. One helper decides what a chat waits
on him for and the words for it, questions first, then a tool approval, then the browser,
then an inbox proposal (`web/src/chat/attention.ts`, copied to `mobile/src/lib/chat/`). The
iPhone app has no browser to drive: it shows the same badge and row, and Done or Skip from
there answers it.

The sessions live in memory: a bridge restart closes every chat's browser, and the
next `preview_open` starts a fresh one.

## Steps and connectors

A reply's working steps fold into one line above its answer, as T3 Code does
(`web/src/chat/workFold.ts`, `WorkLog.tsx`; the app's `features/chat/` mirrors them). The fold
takes every tool call and the commentary the agent said before its last call ("Let me check your
inbox…"); the text after the last call is the answer. Only commentary folds (`isCommentary`: under
280 characters, one paragraph, no heading, list, table or code): agents often answer first and then
save a note or file a task, so a longer or answer-shaped text before the last call stays in the
reply and the fold splits around it, keeping the order. A proposal, a file, a picture, a
sub-agent's card, a question or a steer stays outside it, in place. Only a settled reply folds:
while it runs, what the agent says between calls stays in the reply and each run of calls is its
own line showing the running call, so the owner can follow along; when the answer is in, they
close into one line, "Used Microsoft 365, Tasks and 1 more · 7 steps", led by those sources'
marks stacked (three, then +N). A stopped or failed reply has no answer and stays unfolded. Open,
the fold reads in order: what the agent said, and each call as a card.

A connector's mark is its own logo when the CLI sent one: Claude Code's assistant events carry
`tool_use_meta` (`display_name`, `server_display_name`, `icon_url`) for connector tools, and a
Codex `mcp_tool_call` may carry `app_context`. `connectorLook` (`chat/tools.ts`) turns that into
the card's `title`, `app` and `logo`; Totem's own gateway and browser keep their names and glyphs.
Only an https logo is kept, it loads without a referrer, and a broken one falls back to a glyph
(`APPS` in `web/src/chat/ui.tsx`). A claude.ai connector's server is `claude_ai_<Name>`, read as
`<name>`.

## Tables, code and files in replies

Replies are laid out as T3 Code lays them out (text size, line height, headings, lists,
quotes, tables with row lines only, code blocks, the work log) in Totem's own colours, font
and backdrop. `decorate()` in `web/src/components/Markdown.tsx` adds the controls to the
sanitised HTML (`components/mdChrome.ts`), for a finished and a streaming reply alike:

- **Code blocks** have a bar with the language, Wrap and Copy. The bar stays at the top of
  the chat while a long block scrolls under it.
- **Tables** scroll sideways when they are too wide, and have a Copy menu: Markdown, CSV,
  HTML, chat apps, or a picture (`components/tableCopy.ts`).
- **A link to a file** is a chip with the file's icon; a click opens it in the canvas, as
  before. One named by its path shows the file's name, with the whole path on hover.

## Pictures in replies

`IMAGE_RULES` asks for a real picture of each thing worth seeing, linked to its page. `layoutImages`
(`web/src/components/Markdown.tsx`) lays them out by where they sit in the Markdown:

| Markdown | Shows as |
|---|---|
| Several images (or `[![alt](img)](page)`) in one paragraph, one per line | A row of captioned cards; wraps, two across on a phone |
| One image per paragraph | Full width, so several stack as a column |
| An image in a table cell | A fixed-size card, so the table keeps its shape |

Images load without a referrer; a broken one removes itself.

## Charts in replies

T3 Code's `html_preview` / `html_render`, on each chat run's `/agent-mcp` beside the browser
and `ask_questions` (`browser__html_preview` / `browser__html_render` through the gateway).
`chat/visuals.ts` holds the tools, the prompt rule and the page policy. When the answer is
data with a trend or a comparison, or the owner asks for a chart, graph or diagram, the
agent writes one self-contained HTML page and:

1. `html_preview` loads it in the box's Chromium (`renderPage` in `browser/manager.ts`: a
   fresh context, no chat's cookies or tabs, at most two at once, 20 s from launch to picture) under the same
   policy the chat serves it with, and returns a PNG on the chat's background, the page's
   `contentHeight` and its console (blocked requests show there). The agent fixes what looks
   wrong and previews again. It starts Chromium only when called.
2. `html_render` (title, and the previewed height) stores the page as a chat upload marked
   `visual`, with Totem's theme variables, base sheet and a small bootstrap put first in
   `<head>`, and adds a `visual` part to the reply where it was called. The agent is told
   not to describe it. Pages that size from the viewport (`vh` units) are refused, because
   the frame fits the page and would grow without end; so are `vb`, `vmax` (and their
   small/large/dynamic forms) and the container units `cqh`/`cqb`/`cqmax`. Every scan
   over the page reads a tag's attributes to a bound, because it runs on the bridge's one
   thread (the timing test feeds it 512k of unclosed tags).

Who gets them: a dashboard or app chat run that is offered the agent browser (Chromium
installed, `BROWSER_ENABLED` not `false`) and can reach `/agent-mcp` (Claude and Codex
directly; Grok Build and OpenCode with the gateway on). Never one without the browser (next
section says why), voice turns, the phone shortcut, jobs or totems. `filesRule` tells the
agent a chart to look at is not a file.

**The page never runs as Totem.** The uploads route serves a `visual` upload (only those;
an HTML file the owner uploads is still a download) inline with `VISUAL_CSP`:
`sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox` (no `allow-same-origin`,
so an opaque origin even when opened on its own), scripts, styles and fonts only from
cdnjs.cloudflare.com, cdn.jsdelivr.net and unpkg.com (and Google Fonts for CSS), images only
as `data:`/`blob:`, and `connect-src 'none'`, `frame-src 'none'`, `form-action 'none'`. So a
page cannot read Totem's storage or call its API as the owner, and fetch, WebSockets,
remote images and forms go nowhere. The dashboard's frame is sandboxed too, without popups
(`allow-scripts` only).

What CSP cannot stop: a page navigating itself (`location = 'https://…?data'`) or opening
a WebRTC connection, either of which can carry data out in a request. The preview answers
every navigation itself (a 204, so it never leaves the box) and logs it to the page's
console for the agent, without waiting out a load that will now never come; the dashboard
closes a frame that loads a second time ("reloaded or tried to open another page"), but
only after the request has gone. So the tools are offered only beside the agent browser:
that run already reaches any URL through `preview_navigate`, and a chart is no new way out.
A run with no network of its own and no browser (a Codex sandbox on a box with the browser
off) would gain one, so it gets no charts (`grantChatAccess`).

Every other inline upload (images, plain text) is served under `content-security-policy:
sandbox` as well, so an SVG with script opened on its own never runs as Totem. PDFs are
not, because a sandbox blocks the browser's PDF viewer. `servedHeaders` in
`chat/uploads.ts` makes the call; `chat/visuals.test.ts` checks each case.

**Dashboard** (`web/src/chat/VisualFrame.tsx`): the page loads from its signed URL into a
transparent frame on the chat's own background, its 8px gutter pulled out so it lines up
with the text. It starts at the agent's height, then fits the height the page reports
(`totem-visual:size`, up to 8,000 px). The frame's sandbox is `allow-scripts` only: a link
(an `<a href>` click, or `window.open` from a chart's click handler, which the bootstrap
replaces) asks the host to open it (`totem-visual:open`), and the corner button opens the
page on its own. The `html_render`
tool card is hidden (the chart stands for it); `html_preview` folds into the steps as
"Checked the chart". The theme is Totem's dark palette under T3's variable names
(`--foreground`, `--muted-foreground`, `--card`, `--border`, `--accent`, `--chart-1`…`6`,
`--radius`, `--font-sans`), so a page written for one reads right in the other.

At phone width the frame is the reply's width (about 360 px) and fits the page's height the
same way; nothing in it depends on the viewport.

**iPhone app** (`mobile/src/features/chat/VisualCard.tsx`): drawn inline in
`BridgeWebView` (`mobile/src/ui/BridgeWebView.tsx`, a `react-native-webview` WebView; rules in
`mobile/src/lib/bridgePage.ts`), on the chat's background, fitted to the page's height (8,000
px at most), with a corner button that opens it full screen (its own page load, scrolling
inside). It used to be a card that opened the page in the in-app browser
(SFSafariViewController), which cannot send the app's Cloudflare Access token
(`cf-access-token`): behind Access the chart URL answered with Access's sign-in page, so the
chart never showed (#260).

`BridgeWebView` is the app's one way to show a page the bridge serves, so another screen can
reuse it. It keeps the web frame's contract:

- **What it loads.** A bridge path or a URL under the bridge's base (`bridgePageUrl`), read
  once per mount; anything else renders nothing and fails. A chart narrows that to
  `/api/chat/uploads/<id>?sig=…` (`visualPagePath` in `features/chat/visualPage.ts`), so
  anything else gets the plain card and is never loaded.
- **Credentials on the first request only.** `bridgeSource` builds the source once per mount:
  the URL plus the Access token as a header. Never the bridge secret: the page may be
  agent-written, and a page the bridge serves to a WebView is signed.
  react-native-webview sends a source's headers with that load and never with a navigation,
  a subresource or a page's request. A target off the bridge gets no source, so no header is
  ever built for another origin, and the navigation rule below refuses every later top-level
  load, the bridge URL included, so nothing re-sends them. A page's script cannot read
  request headers. The bridge's `VISUAL_CSP` `sandbox` still gives a chart an opaque origin.
- **No shared state.** `incognito` (a non-persistent data store: whatever cookie Access sets
  lasts as long as the view and never reaches the app's jar), `sharedCookiesEnabled` and
  third-party cookies off, no cache, no link previews, no data detectors, no file access.
- **No script unless asked; one message.** With `onHeight` (charts), the view injects
  `PAGE_HEIGHT_SCRIPT`, because a page opened at the top level never posts its height (its
  bootstrap only does that framed). The script measures the page the way the bootstrap does
  and posts `totem-visual:size`, which is the only message read (`pageHeightFrom`); a page's
  own `totem-visual:open` is dropped. Without `onHeight` no script is injected and no message
  is read (react-native-webview still registers its own history shim). A link opens through `window.open`, which WebKit allows only on a tap
  (`javaScriptCanOpenWindowsAutomatically` off), in the in-app browser, and only to another
  site (`linkOpensOutside`).
- **Navigation.** Every request reaches `bridgeNavigation` (`originWhitelist={['*']}`;
  with the library's default, a `tel:` or app link would go to `Linking.openURL` without
  asking it). The source URL loads once. While it is loading, another URL is a redirect
  (Access's sign-in), a failure: for a chart, a card with "Couldn't load the chart · tap to
  retry". The source URL again, while loading (an inline `location.reload()` running as the
  page parses) or after, closes the view, and so does any other page once it has loaded; a
  chart shows the web's "reloaded or tried to open another page" line. Only a `#hash` jump
  within the page is let through.

The app's web preview (`BridgeWebView.web.tsx`) uses the dashboard's sandboxed frame, which
sends no headers. The WebView is a native module, so the change shipped with an App Store
build; a binary without it never gets the JS that needs it (the fingerprint runtime keeps OTA
updates apart).

## Files and memory

Two standing rules ride every chat turn (`extras` in `chatPrompt`, so resumed sessions
get them too):

- **Files are opt-in** (`filesRule`). The agent answers in the chat; plans, summaries
  and write-ups are replies, not `.md` files. It saves a file to the chat's outputs
  folder (shown as a card) only when the owner asks for one, or when the deliverable only
  works as a file: something visual or interactive, a downloadable table, a long document
  meant to be kept.
- **Memory is eager** (`CHAT_MEMORY_RULES`). Without being asked, the agent records
  durable things the turn reveals (preferences, facts, decisions, finished work,
  corrections) as short dated notes in the memory repo, or in the project memory when
  only that project needs them. It ends the reply with one "Noted in memory: …" line so
  a wrong guess is easy to correct. Writes to memory and project memory are never
  snapshotted as file cards (`collectArtifacts`).

### Files panel

T3 Code's files viewer, for a chat (`chat/files.ts`, `web/src/chat/FilesPanel.tsx`). The
owner reads chats from other devices, so a path on the box means nothing to him until the
bridge lists and serves it. The panel shows the chat's outputs folder
(`data/chat-outputs/<thread>/`) as a tree; a file opens in the canvas, and every row
has a Download action. A plain click on a chat upload link, attachment, question answer
file or project file opens the viewer too. Messages opens the same viewer in a dialog,
with Markdown and HTML shown as source.

- **Documents.** Word pages and PowerPoint slides scroll vertically. Excel has sheet tabs.
  The web and desktop apps load the matching `@silurus/ooxml` viewer and its worker from
  Totem on demand. The legacy Office and OpenDocument readers support a subset of those
  formats. Document and archive previews accept files up to 32 MB.
- **Text and data.** Markdown, HTML and delimited tables have Preview and Source views.
  Larger files show the first 1 MB as source, with complete rows available as a table. ZIP and tar previews list up to 1,000 paths
  and sizes without extracting files. An unfamiliar file opens as UTF-8 or as a hex
  dump of up to 4 KB.
- **Media.** Images and videos open at **Fit** and resize with the panel. Use **+** and
  **−** to zoom up to 4× the fitted size, scroll to see details, or choose **Fit** to
  see the whole frame again. Small images open at their original size.
  PDFs open in place. Audio and video use the browser's player
  and codecs. Both uploads and signed file links support single byte ranges for seeking.

- **What it may serve.** Anything under `CHAT_OUTPUTS_DIR` plus each folder in
  `FILES_ROOTS` (colon-separated, off by default), compared by real path so a symlink
  cannot lead out. Never Totem's `data/`, `secrets/`, `.env` or `.git`, whatever the roots
  say; only a root inside `data/` (the outputs folder) is let through.
- **One way to open a file: its signed link.** A reply's path link, a row in the tree and a
  `?file=` redirect all call `openFile(path)` (`web/src/chat/store.ts`), which asks
  `GET /api/chat/files/link?path=` (signed in or the bearer) and opens what comes back: the
  file's real path, an expiry 12 hours out and an HMAC of both
  (`/api/chat/files/raw?path=…&exp=…&sig=…`). The canvas's fetch, its PDF frame and image,
  and the desktop app's native download read that URL without the bearer, so a dashboard
  unlocked with `BRIDGE_SECRET` (no session cookie) opens files like a signed-in one. Before
  this the canvas read the bare raw URL with a plain `fetch()`, which answered such a window
  401, and showed `{"error":"unauthorized"}` as the page. A row's Download signs its file
  on the click too (`downloadFile` in `web/src/links.ts`), so a list left open past a
  restart or the expiry still downloads; the listing itself carries no links.
- **What a signature allows.** That one path, until it expires, on exactly the spelling
  `/api/chat/files/raw?…` (any other spelling goes through the sign-in gate); the roots and
  deny list are checked again on every read, and a signed read refuses a path that is no
  longer its own real path. The key is random per bridge process, never `BRIDGE_SECRET`
  (which may be empty), so a restart retires every link. HTML is still always a download
  from Totem's origin; the canvas fetches it and shows it in an opaque-origin `srcdoc`
  frame. An inline file shown on its own (text, an image) carries `CSP: sandbox`, a PDF not.
- **The canvas never shows an error body as the file.** A refusal is said in words (sign in
  again, not shared, gone) in place of the file.
- **Path links.** A link to an absolute path (`/Users/…`, `/home/…`, `file://…`, Totem's
  raw-file URL) opens in the canvas: `web/src/links.ts` routes the click (`totem:open-file`,
  handled by ChatView; outside a chat it downloads through the signed link). Opened as a URL,
  a path under the outputs folder is redirected to `/chat?thread=<id>&file=<path>`
  (`chatFileRedirect`), decided from its shape alone so the redirect says nothing about which
  files exist; the store reads `?file=` at load.
- **In the desktop app nothing on the server leaves the window.** The app's link shim
  (`desktop/src-tauri/src/lib.rs`) sends any link that opens a new tab to the system browser,
  and every reply link opens a new tab, so a file link went out too. `installLinkRouting`
  listens in the window's capture phase, ahead of the shim, and takes over: files and
  anything else Totem serves (uploads, a chart's "open on its own", attachments) open in the
  canvas (`totem:open-resource`, `openResource`: a HEAD says what it is, and a chart page
  served under `VISUAL_CSP` is framed by its URL so that sandbox still holds), or download in
  the app outside a chat; any other path on the server (a dashboard page; the bridge answers
  an unknown one with the dashboard) navigates in the window. Only other sites go to the
  system browser, as in T3 Code. `window.open` follows the same rule only during the owner's
  own click (`navigator.userActivation`); otherwise it goes to the shim, so a chart that posts
  `totem-visual:open` on load cannot drive the app, and VisualFrame passes on only other
  sites' URLs anyway (`visualOpensOutside`). A browser keeps
  its own behaviour for everything but a plain click on a file link. No desktop rebuild is
  needed: the shim already skips a click whose default was prevented.
- **Not in the iPhone app yet.**

### Side panel widths

The canvas, Files, Browser and Agents panels open in one slot beside the chat. Each one
resizes from its left edge with the handle that every docked panel shares, the chats panel
and the terminal included. The handle is `web/src/components/ResizeHandle.tsx`, with its
arithmetic in `panelResize.ts`.

**One model.** Two cases, and only these two:
- **When the window changes size,** the stylesheet alone lays the panels out from their saved
  widths, squeezing them toward their minimums. Nothing is saved, so the saved widths come back
  when the window widens again.
- **A drag or a key press is one gesture with one rule** (VS Code's sashes):
  - Every open panel (chats panel, terminal, side panel) is pinned where it is drawn.
  - Widening takes room first from the page, which is the chat when a side panel is open, down
    to its minimum. Then it takes from the other panels in a fixed order, each down to its own
    (`TAKES_FROM`, `shareWidth`):
    - the side panel takes from the terminal, then the chats panel;
    - the chats panel takes from the side panel, then the terminal;
    - the terminal takes from the side panel, then the chats panel.
  - Narrowing gives the room to the page, never to another panel.
  - On release only what moved is saved. The dragged panel is saved at its new width. A panel
    that gave room is saved at its saved width (or its default) less what it gave, not at the
    width it was drawn at, which the window may have squeezed. A panel that gave nothing keeps
    its saved width.
  - Escape puts every panel's inline width and saved width back exactly.

**Holds.** A drag holds the other panels where they are until the window or the set of open
panels changes; only the panels that moved are remembered. Without the hold, a panel the
stylesheet had squeezed would take back the room the drag just made. The holds (`dropHolds`)
drop when the window's width changes (not its height: docked devtools or an infobar change
nothing), on a reload (inline widths are never saved), and whenever a docked panel opens or
closes: the chats panel, the terminal, or the side panel opening, closing, or going full width.

**After a hold drops,** the stylesheet lays the panels out from their saved widths, and the
side panel's saved width is part of the page's minimum. The handle publishes it on the shell
as `--side-saved`, so a narrower window squeezes the chats panel and the terminal before the
side panel. A side panel widened at a laptop size keeps its width after a resize or a reload.
The chats panel and the terminal share whatever squeeze is left the way the grid shares free
space: equally, each up to its saved width. That has one known edge. When the window squeezes
both of them, a drag of one taking room from the other holds until the window's width or the
open panels change, but after a resize or a reload the grid shares the squeeze equally again.
For example, at 1366px with the defaults, the chats panel widened 247 → 273 by the terminal
(saved 494, its 520 less the 26 it gave) comes back at 247 / 354. No saved width can keep an
uneven split between two squeezed tracks. Saving the terminal at the 328 it was drawn at would,
but then it would stay at 328 on a wide screen too. The saved widths come back as soon as the
window is wide enough for them.

- **Controls.**
  - Double-click or Enter restores the default width (the chat at `min(46%, 640px)`, as before).
  - The arrow keys move the edge 16 px, or 64 px with Shift.
  - Home and End go to the limits.
  - A drag gives the handle focus, so the keys work straight after one. The focus line shows
    only for the keyboard (`data-pointer` marks a pointer focus until a key is used).
  - At a limit the cursor points the only way the edge can go (`e-resize`/`w-resize`). With
    nowhere to go, it is `not-allowed` and there is no line (`data-limit`).
- **Saved widths.** Each panel keeps its own width on the device, under
  `totem.panel.<chats|canvas|files|browser|agents>.width`. The terminal keeps its older key,
  `totem.terminal.width`.
- **The limits live in CSS.** The chats panel (`--sh-panel-w`) and the terminal (`--term-w`)
  are grid tracks in `shell.css`. Each grows from its own minimum (220px, and
  `min(340px, 24vw)`) up to its saved width, after the page column has its minimum.
  - That minimum is what the page needs: 420px, or the chat's minimum plus the side panel's
    saved width (`--chat-min` + `max(--side-min, --side-saved)`) while a side panel is open. It is cut down only to what the open panels' minimums leave of
    the window.
  - The side panel's width is `--vc-side-w`, set on the panel itself. `chat.css` reads it as a
    flex basis, with the chat at least `min(--chat-min, 55%)` and the panel at least
    `min(--side-min, 45%)`.
  - The handle measures the limits rather than restating them (`measure`): every panel at its
    minimum, then this one as wide as the stylesheet allows. It measures again when the panel
    or the page beside it changes size.
  - `scripts/web-layout.test.ts` checks the layout from 721 to 1920 px, with the default
    widths and with widths saved on a big monitor, plus the 1366 hold.
- **Dragging over an iframe.** A drag captures the pointer and sets `panel-resizing` on the
  body. That turns pointer events off for the app and every iframe, so the canvas or a chart
  never takes the moves. Widths go straight to the CSS variables once a frame, and React does
  not re-render during a drag.
- **Keeping a drag cheap.**
  - Each variable is set where it is read: on the side panel itself, and on `.app.shell` for
    the chats panel and terminal. All three are registered with `@property` as non-inherited,
    so a drag restyles that one element rather than everything under it.
  - The terminal publishes its real width (`--term-width`, for the quick panels and the running chats) only once a drag
    ends, and the other handles measure their limits again only then (`PANEL_RESIZE_END`).
    Either would otherwise force layouts on every frame of someone else's drag.
  - The `var()` fallbacks repeat the initial values for engines without `@property` (Safari
    before 16.4, Firefox before 128).
- **The grab strip.** It is 12px wide and lies on the panel's side of the edge, reaching only
  2px over it, so the neighbouring page's or chat's scrollbar still scrolls.
- **The canvas header** fits its panel down to the 320px minimum. It is a container query on
  the canvas (`vc-canvas`).
  - The file name gives way to an ellipsis inside its pill first. The pill is never narrower
    than its icon, and nothing spills out of it.
  - Then the buttons get smaller.
  - Below the minimum, Show in Files goes, then Copy.
  - On the Windows desktop app, whose header also leaves room for the window buttons, those two
    go at 420px and 380px.
- **Phones.** Every panel is a full-screen sheet and has no handle.

## Mac mini

Computer use only exists where Codex has a signed-in desktop to drive. Once
Totem runs on the Mac mini:

1. Install the Codex app and its Computer Use plugin, and grant Screen Recording
   and Accessibility to it.
2. Run the probe: `curl -X POST …/api/chat/capabilities/probe`. `GET
   /api/chat/capabilities` shows the reason while it is unavailable.
3. Every chat on that Codex account then has computer use (`--enable computer_use`), and
   uses it when a request needs the desktop.

The probe asks Codex for its desktop tool names and treats "NONE" as unavailable;
it never guesses from the platform.

## The chats panel

Since 1.1 the chats panel (the desktop's left panel and the phone drawer, `web/src/chat/ChatsNav.tsx`)
is T3 Code's sidebar: one list of every chat, whatever project or folder it is filed in, so a
chat started three folders down is never out of sight. The rules are pure, in
`web/src/chat/sidebar.ts` (`sidebarLists`, tested in `sidebar.test.ts`). Top to bottom:

- **Search** with a **New chat** pencil beside it (desktop; the phone drawer keeps its New chat row).
- The **scope button** ("All chats"). It narrows the list to Home or one
  project (with its folders) or folder, the way T3's project filter does, and is kept per
  device (`totem.chats.scope`). It never moves the page: when scoped to a project, ↗ opens
  that project's page and × goes back to every chat. A dot on it means a chat the scope hides
  is waiting on him. "New project “…”" in its search makes one and scopes to it. New chat
  starts in the scoped project, else at Home (`newChatInScope`).
- **Unsent drafts** (Drafts, below).
- **Pinned**, then a rule, then **everything still in play**, the one he last wrote in first:
  finished and unread, asking him something, or just not settled yet. No date headings.
  A chat's place is `placedAt` (`settle.ts`): when he last wrote in it, started it, took it
  off the shelf or it woke from a snooze. Never the agent's activity: `updatedAt` moves with
  every streamed event, and sorting by it made chats running side by side swap places on
  each one. A reply streaming, finishing or asking never moves a row up; only a change of
  shelf does. The store keeps its threads in the same order, so the running-chats panel and
  a task's chats hold still too.
  A chat with a reply running keeps its place among them.
- The **foot** (`PanelDock.tsx`), which stays put under the scrolling chats: the **Tasks
  card**, then **Snoozed** and **Settled** (all below). On a phone it is the end of the
  drawer's one scroll.

Hover over a chat or focus its row with the keyboard to see its full title, project,
computer, model and effort. Right Arrow moves into the details and Escape closes them.
The task opens its card, an agent opens its log, and the browser image opens that chat's
browser. The GitHub issue comes from the linked task. A PR link is a mention in the
latest available reply, with no claim about ownership or merge state. The panel uses
the loaded chat window or summary, so older agents and links can be absent. Right-click
the row for the same actions as its options button.

**Tasks and chats** are told apart by what leads the row and by its text. A **task** is led by
a square box (tick it: done; for a sheet row, done for him alone), its name in medium weight,
its folder and due day beside it. A **chat** is led by its model's logo (its own icon when the
model has none), its title in regular weight, bold while it waits on him. A click on a task
opens the task (its card), a click on a chat opens the chat. New chat on a task's row, on
hover or always on a touch screen, starts one for it in its folder (`tasksnav/pick.ts`): from
a new chat's page the words already typed go with it (`useChatDrafts.startForTask`); from an
open chat it starts a new one and leaves that chat's draft alone.

The chats in play that work on one open task are gathered under that task's row, down one
line from its box, the group placed where its latest chat would be (`playByTask` in
`tasksnav/lists.ts`). Its open **sub-tasks** come with it, with or without a chat, a step
further in, each with a smaller box and its own chats under it; finished ones are only counted
("1/4"), and a sub-task's chat brings its parent up too (`familiesOf` in
`web/src/work/subtasks.ts`, web only). A chat with no task, or whose task is done, is a row of
its own.

A chat's row (`ThreadItem`, `card`) is its logo, its title, and on the right what it is doing
(Awaiting input, Awaiting approval, Your turn, Working, Woke, Done for a finished reply he
hasn't read, else how long since it moved). Outside a group, a second line says where it is
(project icon and "Project › Folder", or Home), with its **linked task** when it has one that
heads no group (`web/src/work/TaskBadge.tsx`; a pinned chat's, or a finished task), the way T3
shows a thread's pull request: the task's glyph coloured by its state (overdue red, due today
amber, done green and struck through, a sheet row's table glyph), its title and due day. A
click on the badge opens the task's card (pinned on the chat when that chat is open, a dialog
otherwise) without opening the chat. The agent's Settle chip (Settled and snoozed) takes the
place of the time and stays put on hover. Hovering a row shows Snooze, Settle and "…" over its
status. On a touch screen the task badge reaches 44 px without growing the row. Chats do not drag onto folders;
"Move to…" in a chat's menu moves one.

The **Tasks card** (`TasksCard` in `web/src/tasksnav/parts.tsx`) holds the owner's other open
tasks in the scope (a task's folder stands where a chat's project does), less those already
drawn among the chats (a chatless sub-task of a task up there too): Today, Overdue, Next 7
days, Later and No date (Today first, as on the Tasks page), then Snoozed sheet rows with Wake now on each (local tasks are not snoozed; give
one a due date). Each folds; all start folded, and the ones he opens are kept per device
(`totem.tasks.openDue`). "N due" on its header counts the card's tasks due today or overdue.
Opened, it scrolls inside itself, so the chats keep their room. The task picked for the chat
being written is highlighted, and stays in sight in a folded section. A row shows its box,
title, folder and due day, how many chats it has, a dot when one is answering or waiting on
him, and Snooze on a sheet row (Settings → Tasks › Snooze options, or a time). The tasks load
while the panel is up (`useWork` polls each minute).

**Snoozed** and **Settled** are two quiet lines under the card, one of each for the whole
panel, not one per project, left out while empty. One opens at a time and folds the Tasks card
to its header, which brings the card back; neither is remembered, and changing the scope folds
them. The open chat stays in sight in a folded one. Settled shows ten, then Show more. Their
chats show their place dim under the title.

A right-click on a task's row (a snoozed sheet row's too) opens one menu at the pointer
(`tasksnav/TaskContextMenu.tsx`): Open task (its card), Rename (in place), New chat, Due date,
Priority, Repeat and Move to (each a ▸ item whose choices fly out beside the menu, which stays
open: on hover after a short pause, a click, Enter or →; ← or Esc goes back, a pick closes
both; `point` and `submenu` on `todos/Menu.tsx`, which draws the flyout inside its own box so
a click in it is not outside), Mark done, Open in Tasks and Delete. Move to lists Personal and
every project with its folders; making a new folder is the task card's picker's job. On a
sheet row, whose fields are the sheet's, the edits are only Snooze, Move to and Done for me,
and Open in the sheet stands in for Open in Tasks. Every choice saves through
`work/state.ts`, as the task card's do.

**T3 Code threads** linked to a task (docs/task-t3-threads.md) are listed with the chats
(`t3InPlay` and `playByTask` in `tasksnav/lists.ts`; drawn by
`web/src/work/T3ThreadItem.tsx`, the app's `features/work/T3ThreadItem.tsx`). Totem sees nothing
of a thread but its link, so one is in play exactly while its task is open (not done
or archived) and inside the scope, and it stands where it was linked (`linkedAt`). It is a row
under its task after the task's chats, led by a terminal glyph where a chat has its model's
logo, and a task whose only work is in T3 Code heads a group of its own. A click opens the
thread in T3 Code, never a chat (Opening one in that doc says how, per
device); its "…" (on hover, and always there on a touch screen, as a chat's is) has Open on
the web, Copy link and Unlink (with Undo). The app puts them behind a long-press. It is not a chat: no snooze, settle, pin or unread, and settling the open
chat never moves onto one.

The scope button's ↗ opens the scoped project's page (and closes the phone drawer), and
Home's scope lists only Home's unsent drafts. Both New chat buttons (the panel's and the
page's) start the chat in the scoped project, else at Home (`newChatInScope`).

Totems' own chats are not listed: they live on the Totems page, which has its own rail item
(with a badge for reports waiting) since the panel lost its Chats · Totems · Tasks switch.
Group chats are ordinary chats and are listed. The iPhone app's drawer is the same list
(On the iPhone, below).


### Searching chats

The panel's **Search** row (desktop; ⌘K / Ctrl+K from any page, a hotkey in Settings →
Keyboard) is T3 Code's thread search: a dialog that finds any chat by its title or where it
lives ("Acme › Network refresh", Home), in every project and folder and on every shelf,
whatever the scope button shows. Before anything is typed it lists the 12 latest chats; typed
words must all appear in the title or the place, in any order, ignoring case and accents, and
an exact title ranks ahead of one that starts with the words, ahead of one containing them,
ahead of a place match, then the latest first (`web/src/chat/searchChats.ts`, tested in
`searchChats.test.ts`). Each row names its place, "Settled" or "Snoozed" when it is on a
shelf, and how long ago it was active. ↑/↓ and Enter open one (the scope widens to All chats
if it hid it); Esc or a click outside closes it. Totems' own chats and chats never written in
are left out, as in the list. It matches names only: the Search tab searches what chats say.
The dialog is `web/src/chat/ThreadSearch.tsx`, mounted once by `App.tsx`; the layout test
draws it over the real panel.
## Projects

A project groups chats that share four things, the way Claude and ChatGPT projects
do (`chat/projects.ts`, `web/src/chat/Project*.tsx`):

| Shared | Where | Who writes it |
|---|---|---|
| Default account and model | `project.json` → `provider`, `modelSettings` | The owner (the card's Model row). A new chat in the project starts on it; any one chat can still pick another. Optional: see Which model a new chat starts on. |
| Instructions | `project.json` → `instructions` | The owner. |
| Memory | `<CHAT_PROJECTS_DIR>/<id>/memory.md` | The agent, with its own file tools; the owner can edit it from the card's Memory row. |
| Files | `project.json` → `files` (upload ids) | Uploaded from the card's Files row, attached in any of the project's chats, or made by the agent in one (`source`: `upload`, `chat`, `agent`). |

A project's or folder's page (the chat pane with the place open and no chat) is its
composer over its folders and chats. On desktop the composer sits in the middle of the
pane, as Home's does, rising only as far as the list under it needs. Its `$`, `/` and `+`
menus open below the composer by default. When space below is tight and there's
more room above, they open above it. The list shows the
first five chats (`FIRST_CHATS` in `web/src/chat/ProjectHome.tsx`), the open ones under one
"Chats" heading and any snoozed or settled under theirs, with the place's chat count and
Show more, which adds twenty at a time and brings back the date headings; Show fewer folds
it again. The page is read from the top: opening it, from a chat or another place, scrolls
it to the top, and the chat's stay-at-the-bottom follow is off while no chat is open. What those chats share is its **card**
(`web/src/chat/ProjectCard.tsx`), T3 Code's thread card for the place: its icon and name
(a folder says which project it is in), then one row each for Files, Instructions,
Memory, Model and Settings (name, icon or picture, delete), each with a one-line summary
that opens its editor under the row, one at a time. On desktop it is pinned at the pane's
top right; when a new chat is started from a task, the task's card (Linked tasks → The
task card) is stacked under it in the same column (`.vc-pins` in `ChatView`), each
folding to its title row on its own (`web/src/chat/pins.ts`; the folder's choice is
`totem.projectPin.folded`). While either is unfolded the page moves left to clear the
column (340px with the folder's card in it, 300px for the task alone). A section once
opened stays mounted while another row is open or the card is folded, so a half-typed
edit survives the card folding itself when the column narrows (the canvas opening, say).
On a phone the card sits in the page under the composer, folded to one row. A search hit on a
project's instructions or memory opens that row (`openProjectSection`) and flashes it.

### Which model a new chat starts on

Most specific first, the same in the dashboard, the app and the bridge
(`threadChoice` and `projectDefault` in `web/src/chat/store.ts`, the app's copy,
`projectModelDefault` in `chat/projects.ts`):

1. The chat's own choice: what is stored on the thread (`provider`, `modelSettings`),
   or for an older chat the model that last answered it.
2. For a chat not yet sent, a model picked in its composer. The pick belongs to the
   place it was made in (Home, that project or that folder) and is dropped once the
   chat is sent, so it never becomes the next chat's model.
3. The folder's own default.
4. Its project's default (a folder with none of its own follows its project).
5. Settings → Providers.

A project's or folder's `modelSettings` only apply on its own account. A new project
or folder has no default of its own, so it follows its project or Settings → Providers until
the owner picks one; "Use …" under the card's Model row clears a picked one back to that.
(One made from the dashboard before 2026-11 holds a copy of the global default taken
when it was made, which reads as its own pick until cleared.) An account that is no longer enabled is passed
over. An existing chat never takes a model picked in another chat. A chat an agent
makes with `chats__create` is stored with the resolved account and model before
anything runs, the model always named (`newChatChoice` in `chat/route.ts`: a default
that names none gets the one a run on that account would use), so the composer shows
it, a `start` run uses it, and a later change in Settings → Providers does not move it.

Home's new chat shows a "Start in" row under the composer: the six most recently
updated top-level projects, each with its icon. Picking one opens that project's
home for a new chat and carries over anything already typed.

Every turn of a project chat, resumed or not, carries `projectBlock` (`chat/turn.ts`):
the instructions, the memory file's path with a one-line summary (size, entries, last
updated to the minute, section headings; `memoryFileStats` in `chat/memory-ref.ts`) and
the rule for keeping it, and
every file's path. Chats never read each other's transcripts; the memory is how one
chat's conclusions reach the next.

- **Memory is read on demand, never pasted.** The memory used to be pasted into every
  turn (up to 12,000 characters, the parent's too), and a resumed session keeps every
  earlier turn, so a long chat carried one more copy per turn. Now the prompt names the
  file and tells the agent to read it when the request may depend on earlier decisions,
  facts or preferences, to read it before changing it, and to read it again when the
  summary has changed since it last did (another chat or a totem run wrote it; the
  resumed session's copy is stale). Codex's sandbox limits writes, not reads, and Grok Build
  reads anywhere. Claude gets `Read(…)` allow rules for every path it may write and for
  the parent's memory, so a Supervised chat does not stop to ask. OpenCode asks before
  touching a path outside its working folder (`external_directory`) and `opencode run`
  cannot ask, so when the memory is outside `AGENT_CWD` an OpenCode turn gets the file's
  first 4,000 characters instead (`memoryStatsFor` in `bridge.ts`). Paths are made
  absolute, so a relative `CHAT_PROJECTS_DIR`/`TOTEMS_DIR` names the bridge's file, not
  one under the agent's folder. Owner-written instructions stay inline. Totem runs and
  asks are the exception (`docs/totems.md` → A run).

- **The panel lists every project's chats** (The chats panel); a project's page lists only its
  own. The URL carries `?project=<id>` alongside `?thread=`.
- **A project chat is never temporary.** `projectId` is fixed when the chat is created
  (`POST /api/chat` with `projectId`); afterwards only `PUT /api/threads/:id {projectId}`
  moves it, and a chat moved in brings its attachments and documents into the files.
- **Claude needs explicit write paths.** A `claude -p` run cannot ask for permission, so
  the chat passes `--allowedTools Read(…)/Edit(…)/Write(…)` for exactly the chat's outputs
  folder, the owner's memory repo (`MEMORY_ROOT`) and the project's `memory.md`
  (`allowWrite` in `spawnClaudeStream`), and `Read(…)` plus an Edit/Write deny for a
  folder chat's parent memory (`readOnlyPaths`). Without it the
  memory write is refused and Haiku still tells the owner it saved the note.
- **The memory is never cut.** The card, a save and a move up to the parent all use the
  whole file, however long. One that is there but cannot be read is never written over, and
  the agent is told so rather than that it is empty.
- **Removing a file** drops it from the project; the bytes go only when no chat message
  still shows it. Thread deletion and the orphan sweep leave project files alone, an
  archived project's included.
- **Archiving, never deleting.** Nothing deletes a project or folder. The card's Settings →
  Archive (`POST /api/chat/projects/<id>/archive`) sets `archivedAt` and puts it away whole:
  its files, instructions, memory and chats stay as they are, and a project's folders go with
  it. The store's `list()` leaves archived ones out (`listAll()` has them; `active(id)` is the
  check every route that files or opens something into a project uses), so the chats panel,
  pickers, `$`, agents' tools and task folders pass over it, and `GET /api/threads` leaves out
  the chats inside it (each still opens by its id, from search). Its tasks stay filed there
  and read as Personal until it is back. Settings → Archive (`GET /api/chat/projects/archived`,
  `web/src/components/settings/ArchivePane.tsx`, the app's `panes/ArchivePane.tsx`) lists each
  archived project with its folders, and each folder archived on its own under its project's
  name; Restore (`/restore`) puts it back where it was. A folder archived on its own inside an
  archived project stays archived when the project is restored, and cannot be restored before
  it (409).
- **A picture instead of an icon.** The card's Settings → Icon also takes an uploaded image or a
  website's own icon (`image`, an upload id; the bridge adds a signed `imageUrl`). "Use
  site icon" has the bridge read the page's `<link rel=icon>`/apple-touch-icon tags, then
  `/apple-touch-icon.png` and `/favicon.ico`, and keep the first that is really a PNG,
  JPEG, GIF, WebP or ICO (`chat/favicon.ts`; SVG is refused because uploads are served
  inline from the bridge's origin). Picking an icon, or replacing the picture, drops the
  old upload; the orphan sweep leaves a project's picture alone.
- **Project context can be off for one chat.** `projectContextOff` on the thread (the
  folder button in the top bar, or the chat's menu) leaves out `projectBlock`, keeps the
  chat's attachments and documents out of the project's files, and drops the memory from
  `allowWrite`. It still starts on the project's default model. It can be switched either
  way at any turn.

### Folders

A folder is a project with a `parentId`: one level only, inside a top-level project
(the API refuses a folder in a folder). It has its own instructions, memory and files.
Its chats get the parent's instructions, files and the path of its memory as read-only
context (`projectBlock(..., { parent })`; the parent memory is named only when it has
entries, and Claude is denied writing it) and keep only the folder's memory, so a side topic
never leaks into the project. The owner moves what should be shared up by hand:

- **Memory:** the folder card's Memory row → "Move to <project>" lists entries (top-level
  bullets with their indented lines, or paragraphs, under their heading:
  `memoryEntries` in `chat/projects.ts`, twinned in `web/src/chat/memoryEntries.ts`).
  Picked entries land under the same heading in the parent and leave the folder.
- **Files:** pick files under the folder card's Files row → "Move up" (to the project).
- **Archiving a folder** puts it away with its chats until Settings → Archive restores it.

A chat moves between Home, projects and folders with its menu's "Move to…" (T3 Code's
project selector); each card names where it lives.

### Waiting on you

A finished or failed run sets `needsReply` on the thread (not a stopped one, and never
a totem's chat). Its card in the panel says Done (or what it is asking) with a bold title, and
the scope button shows a dot when the chat is outside the scope. Sending in the chat (a reply, a
regenerate, an edit) clears it, so does "Mark as read" in the chat's menu
(`PUT /api/threads/:id {needsReply:false}`), and so does opening the chat while the tab is
visible (a reply that finishes while the chat is open is read on arrival).

"Mark as unread" in the menu puts the mark back with `keepUnread`, for a chat to come back
to. Opening it then leaves it unread; only replying, Mark as read or Settle clear it. The
bridge drops `keepUnread` whenever `needsReply` is cleared.

### Settled and snoozed

T3 Code's way of parking threads; the rules are in `web/src/chat/settle.ts`. The chats
panel ends with one folding **Snoozed** and one **Settled** shelf for every chat in its
scope (The chats panel), and a project's page keeps its own. The shelves start folded
(which are open is remembered per scope in localStorage). Settled shows 10 chats, then "Show N more" in
pages of 25. The open chat always shows, even on a folded shelf. The chat lists have no
search box of their own: the Search tab finds any chat, parked or not.

The iPhone app draws no Snoozed or Settled shelf in its drawer, which has one scroll: they
are a button each with a count (a dot when the open chat is on it) in the drawer's foot
beside Settings, for whatever the list is scoped to (liquid glass on iOS 26, melted into one
shape), and a button opens a three-quarter glass sheet of those chats with a switch between the two (`mobile/src/features/chat/ShelfSheet.tsx`). The app shows no toasts but errors,
so settling a chat other than the open one has no Undo; Un-settle in the sheet puts it back.
Settling the open chat offers Undo on the app's Undo line (next bullet).

- **Settle** (✓ on hover, the chat menu, or the leader shortcut `c s`) shelves a chat
  until the owner writes in it. Settling unpins it, ends its snooze, and clears
  "waiting on you". A running chat can't be settled.
  On desktop and web, click **Undo** or press **⌘Z** (**Ctrl+Z** on Windows) while
  the notification is in front. The shortcut works for any notification offering Undo.
  Text fields keep their own undo history. A chat composer with no edits to undo or redo
  lets the shortcut through. If a read chat would immediately settle again because its work is done, Undo
  keeps it active until the next message.
- **Settling the open chat moves on to the next one.** Settled by hand while it is open in
  the main view (a row's Settle chip, hover ✓ or "…" menu, the running-chats panel, the leader's
  `c s`; in the app a drawer row's swipe or menu, or the chat's title menu), the view opens the
  next chat he can see in the chats panel as it is drawn at that moment, in its scope (in the
  app, in Recent or By task order): the row below it, else the row above, else (nothing left in the
  scope) the scope's new chat, Home's or the scoped project's page. Rows are Pinned, then the
  list (each task's chats where the task sits, its sub-tasks' after them; in the app's Recent,
  the chats then Working); unsent drafts and the Snoozed and Settled shelves are never moved to.
  The pick is `drawnOrder` and
  `nextAfterSettle` in `sidebar.ts` (byte for byte in the app); the web settles through
  `settleByOwner` (`web/src/chat/settleOpen.ts`), which knows the chat is on screen from
  `onScreen.ts` and reads the order from `familyRows` (`work/subtasks.ts`), the app through `settleThread`
  in `mobile/src/features/chat/threadOps.ts` over the order the drawer publishes. Undo (the
  web's toast; the app's Undo line, `features/work/undoDock.tsx`, in the drawer's foot when
  settled from the open drawer, else docked on the chat screen he landed on, above the composer,
  since a closed drawer is still mounted off screen and its line would run out unseen; one line
  at a time across both, drawn where he can see it, so a chat-screen line moves into the drawer
  while he has it open and back when he closes it, its time starting again at each move;
  `features/work/undoDockState.ts`) always un-settles the chat, and opens it again only while the view is
  still where the settle put him (that chat on screen, or the scope's new chat with the chat
  page showing); once he has moved on, it stays where he is. Settling any other chat, or the open one while another page is showing, moves nothing,
  and nor do the chats that settle on their own (done from the agent or its task,
  auto-settle): those are worked out on read and never come through a Settle.
- **A ghost chat never sits on the Settled shelf** (a `temporary` chat: Home only, gone at
  midnight). Settled any way (by hand, or done from the agent or its task and read), it is
  listed nowhere (`ghostGone` in `settle.ts`, used by `shelve` and `sidebarLists`, so the app's
  drawer and sheet too). Settled by hand on the web, it leaves the screen if it was open and
  is deleted once its "Ghost chat … is gone" toast has passed without Undo (`settleGhost` in
  `chat/store.ts`); a tab closed before then, or a settle in the app, leaves it hidden until
  the bridge drops it at midnight, as every ghost chat is (`expiresAt`, `chat/store.ts`).
- **Auto-settle**: a chat with no activity for `autoSettleDays` (Settings → Chat, default
  3, 0 = never) is shown as settled at its last activity. This is worked out on read and
  never written, so changing the setting re-sorts every list. Pinned chats, running
  chats, and chats the owner un-settled by hand (`settledOverride: 'active'`, which lasts
  until his next message) are left alone.
- **Done, from the agent**: a one-off request ("add a task for X") ends with the agent
  calling `mark_chat_done` (`chat/done.ts`, on each chat run's `/agent-mcp` beside
  `ask_questions`; `browser__mark_chat_done` through the gateway; never in a totem's
  chat). It only sets `doneAt` on the thread. While the reply is unread the row shows a
  green **Settle** chip in plain sight (web and app; `offersSettle`, in place of the reply
  dot), and once it is read the chat settles by itself at its last activity (`settledAt`),
  except while it is the chat on screen (`open`, `shelve`'s `openId`), so it never jumps
  away under him; one he opened from the Settled shelf stays there (`openedSettled`,
  recorded by `setActive`, and `keptOpenId`). The same rules as auto-settle otherwise: not pinned, running, snoozed,
  un-settled by hand, or with auto-settle set to never. A reply that fails or is stopped
  drops the mark (the run's final save), and so do his words: a steer mid-reply or his next
  message (`startChatTurn` and both stores' `startRun`). Clients cannot set it, not even on
  a new thread's PUT.
- **Done, from the task**: a chat whose linked task (Linked tasks) was finished settles
  the same way, as T3 Code settles a thread when its pull request merges. The bridge adds
  `taskDoneAt` to every chat it reads out (the list, a window, a PUT's answer, the
  `chats__*` tools; `chat/task-done.ts`): a local task's `completedAt` while its status is
  done (not deleted), or the time the owner marked a sheet row done in Totem (a snoozed row
  doesn't count). A chat whose stored row ref has moved is matched among the sheet's current
  rows on its tab and title hash, as `resolveRef` does, only when exactly one row matches; the
  feed is read for that only when a mark of that kind exists, and for at most 1.5 s, so Drive
  never holds up a chat read. It is worked out on every read and never stored, so a task
  finished by any way in (the Tasks page, a task card, the app, an agent's `tasks__*` tool
  writing the database from the gateway's process) counts, and reopening the task brings
  the chat back by itself.
  `settle.ts` (`taskDoneSince`) counts it only when the task was finished at or after the
  owner last wrote in the chat (`ownerAt`: his latest message, never a `/compact` the bridge
  ran, the chat's start, or coming off the shelf), so a chat he came back to after the task
  was done, or one started for a task already finished, stays in play. A summary or window
  can be cut short of his latest message, so both carry `lastOwnerAt`, worked out from the
  whole chat (`lastOwnerAt` in `chat/store.ts`). From there it is `doneAt`'s rule: the
  Settle chip while unread, settled once read and he has moved off it, and not when pinned,
  running, snoozed, un-settled by hand or with auto-settle set to never. Re-linking a chat
  to another task drops the old task's time at once (`linkTask`, both stores). A summary's
  `taskDoneAt` is taken as given, present or not, even for a chat already open
  (`mergeSummary` in `history.ts`), and the web reads the list again as soon as a task
  changes on it (`onTasksChanged` in `chat/store.ts`); the app does the same after its own
  task changes. One gap: when the sheet itself later closes a row the owner marked done, the
  row leaves the feed and its mark is dropped, so the chat counts as not done again until it
  settles on age.
- **Waiting on him stays in play.** A chat that waits on the owner (a question, an
  approval, the browser, a proposal: `attention.ts`) is never put on the Settled shelf by
  age, its agent's "done" or a finished task; only his own Settle shelves it. One rule
  (`settledAt`'s `waiting`) that every caller passes: the panel (`sidebarLists`), a project's
  page, the open chat's "This chat is settled" line and the iPhone title menu, and both
  stores' `openedSettled`. "Moved off it"
  means the chat page is not showing it: with another page on screen (the Tasks page, say)
  the chat last opened settles like any other (`chatShowing` on the web's `ChatsNav`, the
  app's drawer from its route, which it hands the shelf sheet as `showing`).
- **Snooze** (the clock on hover, or the menu) offers the chat snooze options (below) and
  Custom… (a date and time, or a duration). Snoozed rows show
  the time left. Waking is also worked out on read: a chat whose time has passed is back
  in its list with a **Woke** mark until it is opened. A reply that finishes while the
  chat is snoozed wakes it early (the bridge sets `snoozedUntil` to that moment).
- **Snooze options** are T3 Code's, editable in Settings → Chat › Snooze options (the
  web and the app; tasks have their own list, `docs/tasks.md` → Snooze options). Each is
  *in* a while (1 minute to 30 days), *at* a time on a day (today, tomorrow or a weekday,
  which means the next one after today, so Monday on a Monday is next week), or Totem's own
  *in N days at* a time (2 to 30). The defaults are In 1 hour, In 3 hours, This afternoon
  (13:00), This evening (17:30), Tomorrow (9:00) and Next week (Monday 9:00). A menu lists
  them soonest first, one row per wake minute (the first in the list wins a tie, so at 10:00
  In 3 hours stands for 1 PM), leaves out a time today that has passed or is under a minute
  away, and names the wake day where the label does not. Days are stepped on the calendar
  and the clock set to the time, so a DST night never moves 9:00; a wake a week or more away
  names its date. A menu is worked out when it opens, on the clock (never a page's minute
  tick); a duration counts from the pick; a set time keeps the wake the menu showed while that
  is still ahead (`pickSnoozePreset`), and one that has passed while the menu was open is
  refused with T3's "1:00 PM has passed. Choose another time." A `$snooze` time that passed
  before the message went is dropped: the message is still sent, the chat is not snoozed, and
  a toast says "1:00 PM had passed, so the chat wasn’t snoozed." Up to eight; Reset puts the defaults back. The editor saves a time when the
  field is left or Enter is pressed, not per typed segment, and a value it put back or kept in
  bounds says why under its row ("Use 24-hour time, like 13:00", "Up to 30 days"). The lists
  are read again whenever the page wakes (focus, the tab shown, the network back; the app when
  it comes to the foreground), so a list edited on another device reaches an open window. The list is stored on
  the bridge in the chat settings (`snoozePresets`, `data/chat-settings.json`): null, on
  every install that never edited it, is the defaults, and a list is checked whole
  (`chat/snooze-presets.ts`) and refused whole (400) when any option is wrong. The logic is
  `web/src/snooze/presets.ts`, byte for byte in the app (`mobile/src/lib/snooze/`).
- Writing in a settled or snoozed chat brings it back to the top of its list, drops the
  snooze's timer and the agent's "done", however the words arrive: a new message, a
  follow-up queued behind the running reply, a steer into it, a voice turn, an answer to
  the agent's questions, or a reason typed while declining a tool call. The bridge does
  it (`wakeOnOwnerMessage` in `chat/store.ts`, saved before the request is answered) and
  the web and the app show it at once (`ownerMessageChange` in `settle.ts`, through the
  stores' `wakeOnOwnerMessage`); `chat/settle-bridge.test.ts` checks each way in but the
  questions and approvals against a real bridge. Pinning brings it back too.

The thread fields are `settledOverride` (`'settled'` | `'active'`), `settledAt`,
`unsettledAt` (coming off the shelf counts as activity), `snoozedUntil` and `snoozedAt`,
plus `doneAt`, which only the bridge writes, and `taskDoneAt`, which the bridge works out
on each read and never stores (a client sending it back changes nothing).
The browser sends every field a change touches (`null` clears one), and `PUT
/api/threads/:id` stores them as given, with no side effects, so Undo can put back
exactly what was there.

| Route | Body | Returns |
|---|---|---|
| `GET /api/chat/projects` | | `{projects}` with `fileCount`, `chatCount` (no files or memory) |
| `POST /api/chat/projects` | `{name, icon?, image?, instructions?, provider?, modelSettings?, parentId?}` (`image`: an image upload id) | `{project}` (with `parentId`, a folder) |
| `GET /api/chat/projects/:id` | | `{project}` with signed `files` and `memory` |
| `PATCH /api/chat/projects/:id` | any of the create fields (`null` clears) | `{project}` |
| `DELETE /api/chat/projects/:id` | | `{ok, movedChats, removedFolders}` |
| `POST /api/chat/projects/:id/memory/move` | `{entries}` (entry texts; folder only) | `{moved, project}` |
| `POST /api/chat/projects/:id/files/move` | `{ids}` (folder only) | `{moved, project}` |
| `POST /api/chat/projects/:id/favicon` | `{site}` (a domain or URL) | `{project}` wearing the site's icon |
| `PUT /api/chat/projects/:id/memory` | `{memory}` | `{memory}` |
| `POST /api/chat/projects/:id/files` | `{uploadIds}` (uploaded via `/api/chat/uploads` first) | `{added, project}` |
| `DELETE /api/chat/projects/:id/files[/:uploadId]` | `{ids}` without a path id | `{removed, project}` |

### Agents panel

When a chat's agent hands work to another agent, the reply shows the call outside the step
list, in a group T3 Code style (`AgentGroup`): agents started back to back share one group
headed "N subagents · N working" with their avatars and the time since the first started,
folding open (open by default) to one row per agent with its status and what it is doing
now. The chat header gets an Agents chip. A row or the chip opens the Agents panel (`web/src/chat/AgentsPanel.tsx`)
in the canvas slot beside the chat, full screen on a phone. It lists every agent the chat
started, in order, with its status, model, elapsed time, tokens and step count, and what it
is doing right now. A row opens into that agent's own log: the prompt it was given, its
visible thinking, what it said, each tool call with input and output, and what it handed
back. The log is live while the agent runs and is saved with the reply.

`chat/subagents.ts` does the work, in two cases:

- **The agent's own sub-agents.** Claude Code's Agent/Task tool: every stream event the
  sub-agent produces carries `parent_tool_use_id`, so `spawnClaudeStream` routes it to the
  card that started it instead of the reply. A background launch (`async_launched`) keeps the
  card open until Claude's `task_notification`. `task_progress` gives the progress line and
  token count. While a background sub-agent is out, Claude's input stays open even after its
  turn ends: the agent's report wakes the reply for another turn (the answer it promised),
  and only then is the input closed. With its input closed, `claude -p` waits ten minutes
  after its last turn, then stops every background task and exits, which once ended a reply
  on "I'll put it in a table once they report back" with its three agents cut off.
  `chat/subagents-bridge.test.ts` holds this against a fake CLI that behaves that way. If no
  turn starts within a minute of the last report, the input is closed anyway. A reply whose run
  times out with agents still out is an error, its agents marked stopped, never a finished
  reply with agents "completed". Codex's collab tools (`spawn_agent`, …) name the child thread,
  and its rollout file is tailed by thread id. Antigravity's `invoke_subagent` (`step_type: "subagent"`)
  opens a tool card on launch, tails each child's `transcript.jsonl` (from its `log_uri` or
  `conversation_id`), updates progress on child direct messages, and settles on the parent
  transcript's system idle/failure notice or when the parent turn closes.
- **Another CLI run from a shell.** For example, Claude running `codex exec "make an icon"` to
  use Codex's image generation, or `agy -p "…"` for Gemini 4 Neon. Every command card is checked with `detectAgentClis` (`codex
  exec`, `claude -p`, `agy -p`, `cursor-agent`, `opencode run`, `gemini -p`, including inside
  `zsh -lc '…'`). For Codex, Claude and Antigravity, `watchSessionLog` finds the child's own session log
  (a `~/.codex/sessions/<date>/rollout-*.jsonl`, `~/.claude/projects/<cwd>/*.jsonl` or
  `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl` created
  after the command started whose first prompt matches the command's) and tails it. A prompt
  the shell fills in (`codex exec "$(cat brief.txt)"`, `"$PROMPT"`, a prompt on stdin) is
  matched only on the text before the expansion; with none, the first log begun after the
  command started is taken, never one another watcher already reads, and the real prompt is
  read from the log for the card's title. The model comes from `-m`/`--model`/`-c model=` at
  once and from the log when found. It reads
  `CODEX_HOME`/`CLAUDE_CONFIG_DIR` from the parent account's environment, the same one the
  child inherits. Grok Build, OpenCode and Gemini keep no log Totem reads, so their card shows only
  what they printed.

  One command can start several CLIs (`detectAgentClis`), also inside `( … )`, `{ …; }`,
  `$( … )`, `if`/`then`/`do` bodies and `sh -c '…'`; a CLI after `||` (or in a group after it)
  counts only when none before it in its list did, and a heredoc's body is the prompt of the CLI that reads it; a
  heredoc, a `# comment` and `$(( … ))` are never commands.
  The first goes on the command's own card; each other one gets a card of its own,
  `<command id>.2`, `.3`, … (`kind: 'agent'`, `emitTool`), ended when the command ends.
  `chat/cli-agents.ts` (`createCliAgentWatch`) follows them. A CLI the shell runs in the
  background (a lone `&` after it, its and-or list, pipeline or group; not `2>&1`, and not when a
  later `wait` in the same shell holds it) or that Claude ran with `run_in_background` outlives its command,
  so its agent stays running and its log is tailed until the log's last answer (Codex's
  `task_complete`, Claude Code's `end_turn`, Antigravity's last `PLANNER_RESPONSE` with no tool
  calls, once every `invoke_subagent` child has gone idle or messaged it; after a background Agent call a Claude
  child's `end_turn` no longer counts), whose text becomes the card's summary. Without one it is
  settled a minute after the command if no log appeared (`done`, or `error` when the command
  failed, `stopped` when a steer cut it off), `stopped` after 20 minutes with no new record, or
  `stopped` at the reply's end ("Still running when the reply ended."), since Totem then stops
  watching it. A steer that cuts the command off stops the CLIs it waited
  on; a background one may go on, depending on whether the parent CLI's shell put it in the
  process group the steer kills.

Each part is a tool part with an `agent` field (steps capped at 400). `agent` stream events
fold into it through `foldAgent`, which has a browser twin in `web/src/chat/reduce.ts`. Each
delegation writes one `agent.delegate` line to the action log when it ends.

**Brief agents (the iPhone app).** An agent's log is most of a chat that used a few (555 KB of
a 667 KB window with four), and every step is its own event on the run's stream. T3 Code keeps
a child's work in the child's own thread, and its parent's feed holds one row per agent. A
client that asks for `agents=brief` gets that: on a window (`GET /api/threads/<id>?turns=…&agents=brief`),
on a run's stream (`?agents=brief`, or `agents: 'brief'` in the `POST /api/chat` body) and in
the `done` message, each agent comes without its steps (`briefAgent`), with `brief: true`,
`stepCount`, `now` (its latest step in a line) and `lastAt`, and its prompt cut to 300
characters. On the stream a step becomes those facts as the running reply holds them when
the event is sent (`briefEvent`), and a re-attach skips every step a later event of the same
agent makes old (`supersededSteps`), so it costs a few events per agent, not one per step. The
log is read on its own:
`GET /api/threads/<id>/agents/<tool id>` answers the whole agent, from the running reply
mid-run or the saved chat, gzipped. The saved chat always keeps the whole log, and the web
reads chats as before. The app draws agents T3 Code's way: in the reply one row per agent
(status dot and label, title, time, model, one line of what it is doing or handed back),
several started together folded under "N subagents · 2 working · 1 done" (folded at first, as
T3 has it); a row, or one in the header chip's Agents sheet, pushes that agent's page
(`mobile/src/features/chat/AgentScreen.tsx`), which reads the log and reads it again every
3 s while the agent works; what a finished agent handed back is at the top of its page.

### Running chats panel

A panel in the bottom-right corner (`web/src/chat/RunningChats.tsx`, mounted once in
`App.tsx`) lists the chats that are answering, and the finished ones not yet read
(`needsReply`), where the owner can't see them, grouped by where they live (Home, a project,
"Project › Folder"). A chat counts as seen when it is open in the chat view, or when at least half of its row is on screen in the
chats panel or on a project page (`web/src/chat/onScreen.ts`, one IntersectionObserver over
every row). So with a folder unfolded in the panel, its running chats stay out of the
corner; open another project and they appear there. A chat joins after 500 ms, so a row
still mounting doesn't flash in. The panel starts as a pill showing the counts, on every
load, and stays folded until the owner opens it; Minimise folds it again.

Each row shows the elapsed time and the run's activity, and offers Stop, Snooze and Settle
(Settle once the reply finishes). Clicking a row opens the chat, shows the chats panel and
switches it to the chat's project and folder, which takes the row out of the corner. An
unread chat shows as a "Done" or "Failed" row whenever it is out of sight, until the owner
replies, marks it read (the row's Mark as read button), settles or snoozes it. A chat whose
agent staged an inbox proposal still waiting on him stays, read or not, as "Waiting on your
approval: <title>" (see Approval cards), and the pill counts it as "waiting on you". Totem chats
are left out.

On a phone, a project or folder page (a new chat in that place) lists the place's own
recent chats, and the panel would cover them. While one is showing (`useProjectPage` in
`onScreen.ts`), the panel leaves out unread chats from elsewhere and folds to its pill;
running chats still count in the pill.

A finished or failed reply also raises a toast with an Open button, unless that chat is
open in front of the owner. A stopped run does not. Every timed toast has a bar along its
top edge counting down its time on screen, and hovering it holds both the bar and the
timer (`pauseToast`/`resumeToast` in `web/src/toast.ts`).

## Linked tasks

A chat can name the task it works on, and the chats panel shows it on the chat's card
(The chats panel), the way T3 Code shows a thread's pull request. Action items get worked
on in chats; this is where the two meet (`web/src/work/`). Until 1.1 the panel had a Tasks
face listing every open task with its chats; now it gathers chats under their task and keeps
the other open tasks in the Tasks card at its foot (The chats panel), and the Tasks page is where tasks
are added, edited and sorted.

- **Folders.** A task is filed under a chat project or folder, or nowhere ("Personal"): the
  same folders the Tasks page shows (`docs/tasks.md` → Folders). A local task carries its
  folder (`folderId`, set with `PATCH /api/todos/:id`); a sheet row's filing lives on the chat
  side, `data/task-folders.json` (`chat/task-folders.ts`, `TASK_FOLDERS_FILE`;
  `PUT /api/chat/task-folders/<row id>` with `{ projectId }`, where `null` stores `none`,
  Personal on purpose), and every row arrives from `GET /api/todos/sheet` already filed: its
  own filing, else the sheet's default folder (`docs/task-sheet.md`). Tasks and rows filed in
  an archived folder keep their filing and read as Personal until it is restored.
- **The task card** (`web/src/work/TaskCard.tsx`, `card.ts`), T3 Code's thread card for a
  task: the check circle and title, then one row per setting with a dropdown (Folder, Due,
  Priority, Repeat, Snooze), the description, the chats working on it with New chat, Open
  in Tasks (the Tasks page, scrolled to the task with its pane open) and Delete. Every
  change saves at once and is drawn put back if refused. A sheet row's card is read-only
  but for its folder, with Open in the sheet. It is drawn two ways:
  - **Pinned.** The open chat's own task (a linked chat's `taskId`, or the task a new
    chat is being started from) sits at the chat's top right under the header for as
    long as the chat is open (`PinnedTask`, mounted by `ChatView`), under the folder's
    own card on a folder's page (Projects), the two stacked in one column (`.vc-pins`). Nothing outside
    closes it; its chevron folds it to its title row, kept per device
    (`totem.taskPin.folded`), and with no choice made it starts folded while the chat
    column is under 1000px; under 720px (`PIN_CRAMPED` in `chat/pins.ts`) it folds whatever
    was chosen, and unfolding it there only shows it for now. While any card in the column
    is unfolded, the messages and composer move left just enough to clear it (a `:has()`
    rule in `work.css`, percentages of `.vc`, no JS), and never less: no text runs under a
    card. With a side panel open they fill the chat, so they clear the card's whole width
    (`scripts/web-layout.test.ts` checks both). Opening that task anywhere (the strip, its row in the chats panel)
    unfolds and flashes it rather than opening a dialog (`pinTask` in `card.ts`), but only
    while the chat is the page on screen. Not on a phone.
  - **A dialog.** Any other task, opened from a chat card's task in the chats panel, or
    the chat's own task on a phone, opens in a modal over a backdrop (`TaskCardHost`, mounted once
    in `App.tsx`). Esc, × or the backdrop close it; focus goes back where it was. On a
    phone it is a sheet from the bottom.

- **Live with the Tasks page.** The task store and the page keep their own copies of the list,
  so each tells the other when it changes something (`web/src/todos/bus.ts`:
  `announcing` wraps every call that writes; `onTasksChanged` reads again, once per burst,
  unless the change was its own). A chat reply's end counts as a change too, since the
  agent may have made, filed or finished a task.
- **Links.** A chat names at most one task, `thread.taskId` (a local task id, or a sheet
  row's `sheet:<gid>:<row>:<hash>`); many chats may name one task. Link from a chat's "…"
  (Link to task…), from the composer's `$` menu, or by starting a chat from the task (New
  chat on its card): that opens a new chat in the task's folder (else the
  project of its latest chat) and the first send carries `taskId` (`startTaskDraft`,
  `draftTaskId` in `web/src/chat/store.ts`; `startChatTurn` stores it on a new chat only).
- **The strip over the composer** (`web/src/work/TaskBar.tsx`) names a linked chat's task
  with its folder and due day, Done (local tasks), and the link button to change or unlink
  it; on a new chat from a task it says so, with × for a plain chat instead. The task's
  title unfolds and flashes the pinned card (the sheet on a phone).
- **Tasks an agent makes.** `totem_tasks_create` from a chat run (the gateway names the run,
  `x-totem-run`; it asks `GET /api/chat/run-context`) files the task in the chat's project
  or folder unless the agent names one, and links the chat to it if the chat names no
  task yet (`POST /api/chat/run-context/task`). The result says so (`filedFromChat`,
  `linkedToChat`).
- **What the agent is told.** Every turn of a linked chat (not voice) carries a short
  `LINKED TASK.` block (`chat/task-link.ts`, read fresh each turn by
  `linkedTaskContext`): title, id, open or done, due day, priority, a clipped description,
  and to offer task updates but ask before marking it done. A sheet row says the sheet is
  read-only to Totem. A task deleted since is left out.
- **The picker.** Filing a task, moving a chat (Move to…) and linking a chat to a task all
  use one popover modelled on T3 Code's project selector (`web/src/work/ComboPicker.tsx`):
  a search line, the rows (folders indented under their project; while searching, a
  folder names its project on the right), arrow keys and Enter, and, once what was typed
  matches no row, "New folder “…” in <project>" / "New project “…”" or "New task “…”".
  It is portalled to `<body>` like every popover that can open inside the panel.

### Placing a new chat with `$`

A chat not started yet can be put where it belongs from the composer: `$` lists
**Start it in** (Home, when the chat is not there already, then every project with its
folders, most recently used first) and **Start it for a task** (open local tasks, soonest
due first, then the sheet's action items), ahead of any `$` skills. Typing filters both:
`$harb` finds the harbor folder and "Harbor site map fix", `$acme` the Work -
Acme project and its folders (names are matched as lower-case words joined by
hyphens; `web/src/chat/destinations.ts`, with what each row says and the new-folder question
in `web/src/chat/destinationRows.ts`; both are pure and read no store, so the iPhone app has
them byte for byte, On the iPhone below). A bare `$` lists four places, so the tasks
under them are in view; a price (`$40`, `$4.99`, `$1,000`) lists none, so "it costs $40"
and Enter sends. Picking one takes the `$…` out of the words and:

- a project or folder opens the chat there (`openProject`), keeping a task it was being
  started for;
- a task starts it for that task (`startTaskDraft`) in the task's folder (`taskHome`: its
  filing, else the project of its latest chat), else where the chat already was. The first
  send links it, as "New chat for this task" does, and the task strip says so.

The draft moves to the new place, words and files, and opens there (the "Start in"
chips do the same, `moveDraft` in `web/src/chat/drafts.ts`); one already waiting there stays
a row of its own (Drafts, below). While a
file is still uploading or has failed, the places say so and a pick waits. The menu is only
offered before the first send (an open chat moves with Move to…), never in a ghost chat,
and reads tasks only while it is open. The composer's + menu has "Put it in a folder or
task", which types the `$`. ⌘/Ctrl+Shift+O (Settings → Keyboard › Hotkeys) starts a blank
chat at Home from any page, ready for this (`docs/shortcuts.md` → Hotkeys).

#### Making a task with `$task`

`$task` (or `$new`, from `$ta`/`$ne` on) leads the menu with **New task**, under
**Make a task**; a bare `$` lists it between the places and the tasks, and the + menu has
"New task, then chat about it". Picking it takes the `$…` out and turns the box into the
task's line: a **New task** strip above the words, a check where Send was, and whatever was
already typed as the start of the title. The words are read as the Tasks page's quick-add
line reads them (`web/src/todos/parse.ts`: "fri", "tomorrow", "p2", "#folder"), each shown
as a chip whose × keeps the word as text, plus a chip naming the folder it will be filed in:
the one the chat is being started in, unless a `#folder` says otherwise
(`web/src/chat/newTask.ts`, `NewTaskBar.tsx`). A due chip is always on the strip: "Add date"
while nothing is typed, else the typed date; it opens the Tasks page's due menu (`DueMenu`:
quick picks, Morning/Midday/Night, a calendar). A picked date wins over a typed one, and its ×
drops the pick and goes back to the typed date; "Remove due date" there also sets the typed
date aside as words. Return adds it (on a phone too: it is one
line), Escape or Backspace in an empty box makes the box a message again, and the menus for
`/` and `$` stay shut meanwhile.

Adding it creates the task (`createTask` in `web/src/work/state.ts`, so the Tasks page and
the chats panel see it at once) and starts a new chat for it in its folder, the way picking
a task with `$` does (`newTask` in `useChatDrafts.ts`): the draft's files go along, its
words became the task, so the chat's box starts empty with the task strip above it. A task
the bridge refuses leaves the words in the box. Leaving for another draft or chat while it
is being added still adds it, says so, and stays where he went. Files still uploading hold
it, as they hold a pick. It is offered wherever the `$` places are (a chat not started yet,
not a ghost chat); the iPhone app has the rest of the `$` menu but no New task row yet.

#### Follow-ups with `$sub`

In a chat linked to a local task, started or new, `$sub` (also `$subtask`, `$follow`, `$followup`,
`$next`, from three letters) offers **Follow-up task** (first, above a new chat's places), and the
task strip over the composer has a **Follow-up** button and the + menu "Follow-up task, then
chat about it" (`subtask` on `Composer`, wired in `ChatView.tsx`). Either turns the box into
the follow-up's line, read as `$task`'s is (due day, priority; it is filed in the task's
folder, so no folder chip), with two more chips: **under** the task it goes under (the
task's parent when it has one, the task itself when it already has sub-tasks; otherwise a
name to type for the new parent, left empty for the AI to name it), and **Done: <the chat's
task>**, a toggle that starts off, so adding a follow-up never finishes the task unless he
ticks it (not shown when the chat's task is the parent, which stays open). The strip's button opens the line through
the composer's handle (`startFollowUp` on `ComposerHandle`), and the box is emptied after
Return only if it still holds the words sent. It works while a reply runs: the check where Send was
adds the follow-up, ahead of queueing.

Return calls the follow-up route (`followUpTask` in `web/src/work/state.ts`; docs/tasks.md
→ Sub-tasks), empties this chat's box and starts a new chat for the follow-up in its folder,
whose task strip names the parent and whose agent is told of the earlier chat (`LINKED
TASK.`). A refusal keeps the line; leaving the chat meanwhile still adds it and says so.

In a new chat for a task (one started from the task, not sent yet), Return adds the follow-up
the same way and this chat starts on it instead (`followUpDraft` in `useChatDrafts.ts`, as
`$task` does): its draft moves to the follow-up, files and all, so uploads hold it as they hold
a `$` move, a file added while it is being added is refused with a word (as on a `$task`
line, whose move is the same), and the box empties if it still holds the words sent. If he
moved on meanwhile (another chat, or this draft to another task), it is added and nothing moves. That is how a task whose work
happened elsewhere (a T3 Code thread, a call) gets its next step before any chat here. The new
chat's agent is told the family, with each part's chats and T3 Code threads (`familyLines` in
`chat/task-link.ts`), so it can read what was done. A
wrapped parent is renamed by the AI within seconds; the web reads the tasks again at 5, 15
and 40 s to show the name.

#### More `$` actions: `$ghost`, a new folder, `$opus`, `$pin` and `$snooze`

The `$` menu's **Quick actions** are New task, **Ghost chat** and **Pin it**; a bare `$`
lists the first two between the places and the tasks.

- **`$ghost`** (from `$gh`; also `$temp…` and `$inco…` from four letters) makes the chat a
  ghost chat: not kept, gone at midnight, and gone at once when settled (Settled and
  snoozed). The words and files move to the ghost chat's draft at Home, out of any project
  or task it was being started in (ghost chats live outside projects), as the header's ghost
  switch does for a chat at Home (`placeDraft(…, ghost)` in `useChatDrafts.ts`). A ghost
  chat's composer offers no `/` skills and no places, but its `$` menu has one row, the way
  out: **`$regular`** (also `$back`, `$keep`, `$normal`, `$exit`, `$unghost`, `$leave`,
  `$off` and `$ghost` again, from two letters; a bare `$` shows it too;
  `ghostDestinations` in `destinations.ts`). Before the first send it is **Regular chat**,
  which moves the words and files to Home's ordinary draft, as the header's switch does; once
  the chat has started it is **Keep this chat**, the header's Keep (`keepThread`), and the
  words stay in the box. A price (`$40`) or any other word offers nothing, so Enter sends it.
- **A name nothing has yet** (`$tax-returns`, three letters on) ends the menu with
  **New project “Tax returns”**, and, in a project or one of its folders, first **New
  folder “Tax returns”** in that project (one level of folders). The name is the term as
  typed with hyphens as spaces and a capital if none was typed (`nameFromTerm`). It is
  offered only when no place matches and no project's name starts with the term
  (`$harb` is on its way to harbor), never for a price or a word `$` keeps (task, ghost,
  home, folder, project, …), and after any task the term matches, so Enter still picks the
  task; a `$` skill named exactly as typed (`$morning`) comes before it too (`menuRows` in
  `destinationRows.ts`). Picking it makes nothing yet: the menu turns into one question naming what will be
  made and where ("Create folder “Taxx” in Acme?", "Create project “Taxx”?"), with the name
  in a field, focused and selected, so a typo is fixed there (`NewFolderConfirm.tsx`; the
  words, `folderQuestion`, and what Create hands on, `folderPick`, are in `destinationRows.ts`).
  **Create** (Enter, the default) makes the folder (`createProject`, not opened), then moves
  the draft there as picking a place does, keeping a task it was being started for. While
  it is made the question says "Creating “Taxx”…" and holds still (the name read-only, Cancel
  off); the `$…` leaves the words only once the folder exists, taken out of them as they
  stand then (`stripTyped`), so words typed meanwhile stay, and a refusal says so and leaves
  the question and the words as they were, to try again or Cancel. Leaving for another draft meanwhile
  still makes it and says so. **Cancel** (Escape, or a click outside) makes nothing and gives the box
  back with the `$…` as typed, so the menu offers it again; typing on in the box drops the
  question too. A name corrected to one a place there already has offers **Start there**
  instead of a second folder by that name. Only this row asks: places, tasks, models, pin,
  snooze and `$task` still go in one step.
- **`$opus`, `$sonnet`, `$codex`, `$gpt-5`…** (two letters on) lists, under **Start on a
  model**, up to five models whose name or id the term starts or starts a word of, on every
  account (each account's catalogue is loaded as the model picker loads it, `ensureModels`),
  and an account whose name or driver it names, as "<account> default". The account's own
  row leads, then favourites; hidden models never show (`rankModels`). Picking one sets the
  new chat's model as the picker would (`settingsForPick`, the draft's pick in `ChatView`),
  takes the `$…` out and leaves the words where they are; the model chip shows it. A
  matched model also counts as a name taken, so no "New project “Opus”".
- **`$pin`** (from `$pi`) pins the chat from its first message; **`$snooze`** (from `$sn`;
  also `$later`, `$remind` from three letters) lists the chat snooze options (Settings →
  Chat › Snooze options, `resolveSnoozePresets`) under **Send it, back later**,
  and `$snooze-tom` narrows to one. Either shows as a chip above the box (× takes it back),
  stays with the draft when a place is picked after it (the draft's key changes as it
  moves, `onMoved` from `useChatDrafts`), and goes with the first message (`pinned`,
  `snoozeUntil` on `POST /api/chat`, read only for a chat the bridge hasn't seen, a snooze
  at most a year off). A snoozed one is sent and answered out of sight: the composer moves
  on to a fresh new chat, and once the bridge has started it (`onStarted` on `send`) a
  "Sent … Back …" toast says so (Open now wakes it; on the iPhone, the Undo line over the
  composer). One that never reaches the bridge is not snoozed: it shows Not sent in the
  list with its Retry, an error says so, and a retry sends a plain message. One the bridge
  refuses (a 400 or 409, the approval gate, another computer) is not snoozed either, and
  its error is said as a toast too, not only on the reply (`refusedSnooze` in both stores). A set time that
  passed while the chip waited is dropped at send with a word (`snoozeDroppedMessage`), and
  the message goes unsnoozed. The chat waits in Snoozed at once (the store sets the snooze
  again after the send's own wake), and its replies don't wake it
  early or push (`snoozeHeld`, set by the bridge only; `startChatTurn` and the run's final
  save in `bridge.ts`, both stores' `done`). It comes back at its time marked Woke, as any
  snooze does. A snooze or wake set afterwards is an ordinary one again (`applyMetadata`
  drops `snoozeHeld`), and his next message clears it. None of these move the draft, so a
  file still uploading doesn't hold them.

Nothing loads tasks until a chat card with a task, a task strip or the `$` menu is on screen; while one is, the
store (`web/src/work/state.ts`) reads the board, the sheet feed (its own two-minute cache)
and the filings every minute and on focus. Changes are drawn at once and put back if the
bridge refuses.

### On the iPhone

Since 1.1 the app's drawer is the web's chats panel (`mobile/src/features/chat/ChatsNav.tsx`, over
`mobile/src/lib/chat/sidebar.ts`, a byte-for-byte copy of the web's checked by
`features/chat/history.shared.test.ts`): one list of every chat, each a card with its place, its
status and its linked task (`features/work/TaskBadge.tsx`, coloured as the web's), whose tap opens the
task's page. The scope is a native menu (All chats, Home, each project with its folders indented),
kept under the web's key (`totem.chats.scope`, `features/chat/chatsScope.ts`), with ↗ to a scoped
project's page, × to clear it and the dot for a chat waiting outside it; New chat starts in the scoped
project. Working is a section of cards at the end of the list; Snoozed and Settled are the foot's
buttons (Settled and snoozed, above). Overview, Feed and Productivity are the bottom tab bar's, beside
Chat, not drawer rows; the Overview tab wears a dot for a totem's report waiting, and the Totems page
opens from the Overview's app row. The drawer's Tasks face is gone, as on the web. It is built for a thumb:

- **Recent / By task** sits at the top, in the app only: the web dropped the switch and always
  draws tasks with their chats (`features/chat/chatsOrder.ts`, `totem.chats.order`; By task by
  default; the rules are `mobile/src/lib/tasksnav/lists.ts`, the web's
  `tasksnav/lists.ts` byte for byte, checked by `features/work/shared.test.ts`). By task folds
  Working into the list, puts a task's chats in play under its row as slim rows, and lists the
  next tasks below (`features/chat/TaskRows.tsx`), with Later, No date and Snoozed sheet rows folded.
  A task's row: its ring finishes it, a tap starts a new chat for it in its folder
  (`newTaskChat`; the words in a new chat's composer are not carried over, as they are on the
  web), swiped right it is done, swiped left it shows Open (its page), plus Snooze on a sheet row
  (Settings → Tasks › Snooze options), and a long-press has them all. Done and Snooze leave the drawer's Undo line.
  A task's T3 Code threads are listed with its chats (in Recent, as cards among the chats): a tap opens
  T3 Code's app, a long-press offers the web, Copy link and Unlink.

- **No second list.** The tasks are the app's own task store (`features/todos/store.ts`), so the
  Tasks page, a task's page and the drawer never disagree; the drawer reads them each time it
  opens, never on a timer. Every call that finishes or reopens a
  task (`lib/api.ts`, `toldTasks`) makes the chat store read the list again, so its chats settle
  or come back at once.
- **A task opens its page**, the sheet the Tasks page opens (`todo/[id]`, a sheet row's too), in place
  of the web's card. That page has a **Chats** section (`features/work/TaskChats.tsx`): the chats on
  the task, each one tap away, and New chat for it.
- **A chat's task.** The strip over the composer (`features/work/TaskStrip.tsx`) names the task (a
  tap opens its page), its due day, Done, and the link to change or unlink it; on a new chat for a
  task it says so, with × for a plain chat. A chat's "…" has Link to task… (Change task… once linked),
  which opens a searchable sheet of open tasks with Unlink and "New task …"
  (`features/work/LinkTaskSheet.tsx`, route `chat/task`). Starting a chat for a task is
  `startTaskDraft` in `mobile/src/lib/chat/store.ts`, as on the web; the first send carries `taskId`.
- **`$` in a new chat** (#378) is the web's menu, above the box where the skills menu is: places,
  tasks, Ghost chat (and the way out of one), models, Pin it, the snooze times and "New folder …",
  from `mobile/src/lib/chat/destinations.ts` and `destinationRows.ts`, the web's files byte for
  byte (`lib/chat/destinations.shared.test.ts`). `$` skills come after the places, as on the
  web, and `/` is unchanged; a chat that has started gets no places. "New folder …" asks in place
  of the menu, as the web does: the question, the name in a field (selected, so a typo is fixed
  there), Cancel and Create, which becomes **Start there** for a name a place beside it already
  has; Return creates, and Cancel, a tap back in the box or typing on makes nothing and leaves
  `$taxx` as typed. It is drawn inline rather than as an alert so the name can be edited with
  the question following it, and so the keyboard stays up. A pick waits for files still
  uploading. `$pin` and `$snooze` show as chips over the box; a snoozed chat's "Back …" is the
  Undo line over the composer, with Open now. The + menu has "Put it in a folder or task".
  Not yet: `$task`'s task line (no New task row).
- Not on the phone: a pinned card.

## Other chats

An agent can look at the owner's other chats, for the turn where he says "another thread
is working on this" or "we sorted that out in the other chat". It is deliberately not a
habit: with the gateway on, every chat turn gets one line (`threadsRule` in
`chat/thread-tools.ts`) giving the chat its own id and project and telling it to use
these tools only when the owner points at another chat, or when the turn cannot be done
well without context that clearly lives in one. The tool descriptions say the same.

| Tool (gateway name) | Does |
|---|---|
| `totem_chats_list` (`chats__list`) | Other chats with title, `project` ("Work / Hiring"), `running`, `waitingOnOwner`, `shelf` (active/snoozed/settled, auto-settle included), last request and reply. Filters: `project` (an id, its folders included, or `home`), `status` (`running`, `waiting`, `active`), `query` (titles plus the search index's chat messages, best first, with `matches` snippets), `exclude` (the calling chat), `limit`. |
| `totem_chats_read` (`chats__read`) | One chat's last `last` messages (default 12) or a page from `from`, each clipped to `maxChars`, with one line per tool call so a running chat shows what it is doing. |

| `totem_chats_list_projects` (`chats__list_projects`) | Every chat project with its folders: id, name, chat count, the project's instructions clipped. |
| `totem_chats_create` (`chats__create`) | Makes a chat. `project` is a project or folder by id or name (`home` or nothing for none); `folder` is a folder inside it, made when none there has that name (folders stay one level deep). `message` is the Markdown the chat opens with, as an assistant message, and marks it waiting on the owner (`needsReply`). The chat is stored with the folder's default account and model, else its project's, else Settings → Providers (see Projects → Which model a new chat starts on), so the composer shows it from the first message. `start` also sends a first request and starts a run in the new chat through `startChatTurn`, on that model. There is no model argument: the owner sets the model per folder. `key` (a ticket number, an email id) is stored as `sourceKey`, and a second call with the same key returns the chat already made (`created: false`). Logged as `chat.create`. |

List, read and projects are read-only and local (`ANN.readLocal`), so ChatGPT and Claude on `/mcp` get them too. Create is a local write; it exists so a totem that finds new work (a ticket, an email) can open a chat for it where the owner will look.

## Chat about this

Any card can start a chat that already knows what the card shows. On the dashboard and
the desktop app there is no button on the card: right-click opens a menu (Chat about
this, Copy card as text). Text selected on the card goes with the chat, quoted above the
card's facts, and the menu then reads Chat about the selection and adds Copy, so taking
over right-click on a selection loses nothing. The selection is read when the right
button goes down, because macOS selects the word under the pointer before it sends
`contextmenu`; that word is not a selection and is cleared again. Shift+right-click, a link
or a field keep the browser's own menu. On a phone a long press opens the same menu when the finger
lifts; the lift's touchend is cancelled so it is not also a tap on the card, and only the
click that follows within 400 ms is swallowed. In the iPhone app a long press opens an
action sheet (Overview cards, habit and Fleet cards, a machine's header); tasks
have the item in their own menu instead.

The context is a short Markdown attachment, not a message: the card's facts as text,
then where it lives (page, route, the dashboard, app and bridge files that draw it). It
goes up as a text upload, waits in `chat/pendingContext.ts` as Search's "Add to chat"
does, and lands in a new chat's composer as a chip on Home. Nothing is sent until the
owner sends it.

- `web/src/chat/about/context.ts`: one serializer per card (`scheduleContext`,
  `tasksContext`, `todoContext`, `habitContext`, `systemContext`,
  `fleetDeviceContext`, `devRepoContext`, …). `contextMarkdown` clips every line to 300
  characters and the route to 200, and stops at 40 lines or 3,000 characters.
- Known token formats are redacted from everything a card shows, before it is cut, so a
  token at the edge of a clipped field leaves no prefix behind: GitHub, OpenAI/Anthropic,
  AWS key ids, Google (`AIza…`, `ya29.…`) and Slack tokens, JWTs, private-key PEM blocks
  (to the END line, or to the end of a cut), `Authorization:` headers of any scheme,
  bearer and base64-looking basic credentials, URL `user:password@`, query and signed-URL
  values whose parameter name is a secret word (`?token=`, `api_key=`, `X-Amz-Signature=`,
  `?code=`; matched as whole `_`/`-` words, so `monkey=` stays), `"accessToken": "…"`-style
  quoted pairs, `UPPER_SNAKE_KEY=value` pairs, and any other run of 40+ base64 characters
  with at least two capitals, two small letters and two digits (a commit SHA, a UUID or a
  date does not qualify). A route is redacted, decoded run by run, then redacted again,
  so `%26` cannot split a secret and `%3D` cannot hide one.
- The patterns live in `chat/redact.ts`, which the bridge's own `redact()` uses too;
  `web/src/chat/about/redact.ts` and the app's copy are byte-for-byte the same
  (`places.test.ts`). Every pattern is linear (a name starts only at the start of its run,
  with a bounded length), because command output passes through it; text past 200,000
  characters is cut, not passed on unchecked. `chat/redact.corpus.ts` holds the shapes
  and the ordinary text both test suites run. A token in a shape none of them knows still
  gets through.
- `web/src/chat/about/places.ts`: each place's route and files. `places.test.ts` fails
  when a listed file is gone, when a route does not survive `parseLocation`/`buildPath`,
  and when the app's copies of `places.ts` and `context.ts` (`mobile/src/lib/chat/about/`)
  differ from the web's.
- `web/src/chat/about/ChatAbout.tsx`: dropped inside a card, it adopts the card (its
  parent, or `host`) and adds the button and both menus; a nested card answers first.
  `of` receives the card's element. App installs the router and the sign-out
  (`installChatAbout`); without them `startChatAbout` throws before uploading anything.
- A card gets it with one line: `<ChatAbout of={() => habitContext(habit)} />`.
  A new card adds a serializer, a place, and that line.

**Settings.** Offered on General, Appearance, Chat, Voice, Notifications, Keyboard,
Providers, Tasks and Security (`SETTINGS_ABOUT`). Activity, Connections, Skills and Usage
are left out: they show tool output, server addresses, sign-in links and prompts. A pane is read
by allowlist (`settingsOutline.ts`): headings, each `.setting-row` label, and the state of
a switch, checkbox or select. Text fields, textareas, `<pre>` and `<code>` are never read.
The iPhone app's Settings panes have no entry point on purpose: they have no DOM to read
by allowlist, and each would need its own serializer.

No screenshot is attached: the dashboard has no DOM-to-image library, and the text is
what the agent can act on.

## Testing

```bash
node --test chat/chat.test.ts chat/projects.test.ts
node --test chat/visuals.test.ts   # renders a real page in Chromium when the box has one
# A throwaway bridge that won't run jobs or touch real threads. Data dirs outside
# the checkout are outside the agent's working directory, so Claude can't read
# uploads or write project memory there; test those with the checkout's own data/
# in a worktree instead.
BRIDGE_PORT=8797 BRIDGE_NO_SCHEDULER=1 THREADS_DIR=/tmp/t CHAT_UPLOADS_DIR=/tmp/u CHAT_PROJECTS_DIR=/tmp/p \
  WEB_DIR=/tmp/dist node --env-file=.env bridge.ts
```

Voice mode can be driven headless with Chrome's
`--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<wav>`; pad
the WAV with silence so the pause detector fires.
