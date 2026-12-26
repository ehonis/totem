# Search

One keyword search over everything Totem holds, with no model involved. "Where did I
mention the watches?" is a lookup, so it should cost milliseconds, not tokens.

## What it covers

| Kind | Source | One result is |
|---|---|---|
| `note` (shown as Memory) | the notes repo (`MEMORY_ROOT`), minus `inbox.md` and `inbox-prompts/` | one heading section, with the line it starts on |
| `chat` | chat threads, totem chats included | one message |
| `task` | the task database, deleted tasks excluded | a task with its notes, tags, area and due date |
| `list` | lists | a list with its items |
| `project` | chat projects | the project's instructions, or its memory |
| `totem` | totems | a totem's instructions, or its `memory.md` |

Agents, the web and the iPhone app search all of them.

## How it works

`search/index.ts` is SQLite FTS5 in an in-memory database: BM25 ranking, porter stemming
("watch" finds "watches"), prefix matching on every word, and title hits weighted five times
body hits. Every word must match; if no result has them all, any word does and the response
says `loose: true`. User input is quoted term by term, so FTS syntax in a query is searched
for rather than interpreted.

The index is rebuilt from `search/sources.ts` when a search arrives more than 30 seconds
after the last build. A full rebuild over a real install (about 600 documents) takes around
60 ms, so there is no incremental bookkeeping. A source that throws is skipped for that build
and reported in `/api/search/status`; it never takes search down.

## Surfaces

- **Search tab** (`/search?q=…`, shortcut `g f`): filters by kind with counts, highlighted
  snippets, full text inline, Open (goes to the chat, project, totem or note; other kinds open
  their area, landing on the item: see below), and **Add to chat**. Before anything is typed it
  offers recent searches and recently opened items (next section).
- **Add to chat**: `POST /api/search/context {id}` saves the result as Markdown in a text
  upload (`chat/uploads.ts`), the same thing a long paste becomes. The browser queues it
  (`web/src/chat/pendingContext.ts`) and the chat composer shows it as an attachment chip in a
  new chat or the chosen one. Nothing is sent until the owner sends it.
- **HTTP**: `GET /api/search?q=&kinds=note,chat&limit=`, `GET /api/search/doc?id=`,
  `GET /api/search/status`.
- **MCP**: `totem_search_find` and `totem_search_read` on `/mcp`, and as
  `search__find` / `search__read` through the gateway (`mcp-gateway.ts` slices them
  from the bridge, so the gateway needs `BRIDGE_SECRET`, as with Strava). Snippets mark
  matches with `[brackets]`. The older `totem_search_brain` is unchanged. To browse or read
  whole chats rather than single messages, agents use `chats__list`/`chats__read`
  (`docs/chat.md` → Other chats), which use this index for their `query`.

## Recent searches and recently opened

With an empty box, Search (web and iPhone) shows the last eight searches and the last eight
results opened from them, each with a remove button and each list with Clear. The logic is
`web/src/search/recents.ts`, copied byte for byte to `mobile/src/lib/search/recents.ts`
(`mobile/src/features/search/shared.test.ts`).

- They are the owner's own words, so they are kept on the device alone: `localStorage` under
  `totem.search.recents`, on each device separately, never in the browser's history or a log.
  Recent searches are not sent anywhere until he runs one again. An opened item is looked up on
  Totem itself, by its id or its note's path (below).
- A search counts once a result is opened or read in full, or Enter is pressed: never per
  keystroke. Add to chat counts as neither.
- Each time the empty page shows, every opened item is looked up (`lookUp`:
  `GET /api/search/doc`, or the note itself for a note). A deleted one leaves the list without a
  word, a renamed one takes its new title, and a note's section that moved opens where it is now.
  A section whose heading was reworded or taken out becomes the top of its note; only a deleted
  note leaves. When the bridge cannot be reached the item stays, and opening it does whatever
  that page does.
- A click waits up to 1.5 s for that look-up (`pickRecent`), and opens nothing if by then he has
  left Search or done something else in it.

## Landing on the match

Opening a result scrolls the page it opens to the thing that matched and flashes it for about a
second: an accent wash that fades, or, with less motion (the system's setting or Settings →
Appearance), a still outline that clears after the same second. On the web this is
`web/src/landing.ts`; in the iPhone app the same store and mapping are in
`mobile/src/lib/landing.ts` and the hook and flash in `mobile/src/ui/landing.tsx`.

- The opener calls `requestLanding(kind, id, extra)` (from `hitLanding(hit.target)`) and
  navigates. The request lives in memory, never in the URL, so a reload or Back flashes nothing.
- The destination calls `useLandOn(kind, …)`: once it is ready, `prepare` puts the item on screen
  (a tab, a fold, a period), then it waits for the item (web: an element marked
  `data-land="<kind>:<id>"`; app: `locate` scrolls a list to it), scrolls it into view and
  flashes it. Nothing is found within six seconds of the request: it gives up without a word.
- A target more than about two screens away is jumped to, a near one scrolled to smoothly
  (`isFar` on the web, `farIndex` in the app): a long pan used up the flash before the item
  arrived. The flash starts once the item has stopped moving.

| Hit | Lands on |
|---|---|
| `chat` | the message (`target.message`); the flash is on your bubble or the reply's text (with a margin), not the whole row. While it lands the chat does not follow its bottom (`web/src/chat/follow.ts`; the app's `ChatFrame` `followEnd`), so an image or code block growing the log cannot pull it back down; it goes back down if the message never shows. |
| `task` | its row, with the scope, search and Completed fold opened as needed. Archived tasks are not on the board: no landing. |
| `list` | the list, then the item the query matched (`target.item`); a title match lands on the list's header. The app opens the list's own screen. |
| `note` | the heading its section starts at (`target.line`; text before the first heading lands on the note's start). The app shows a note as a sheet of that section, so nothing to scroll. |
| `project` | the Instructions or Memory row of the project's card (`target.section`), opened and flashed. The app has no such card; it flashes the instructions on the project page. |
| `totem` | the totem's Settings tab at its instructions, or its Memory tab (`target.section`). |

`target.item` is chosen at search time: a source may give a doc `parts` (`[{ id, text }]`, a
list's items). They are stored with the doc and never returned; `matchPart()` in
`search/index.ts` names the first part with every query word as a word prefix (else any word).
Settings search uses the same flash (web `flashElement`, app `LandFlash`).

## Adding a source

Add a loader to `search/sources.ts` returning `{ id, title, body, date?, target?, parts? }`
docs, add its kind to `KINDS`, register it in the `searchIndex` block in `bridge.ts`, and give
it a label and icon in `web/src/components/SearchView.tsx` (and the app's
`mobile/src/features/search/shared.tsx`). `target` is what Open navigates to; to land on the
item, map it in `hitLanding()` (both copies) and call `useLandOn` in the view it opens.
