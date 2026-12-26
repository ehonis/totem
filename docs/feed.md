# The Feed

The owner's feed inside Totem is a short card stream that **ends**. It takes the good parts of
the web, news and video. The day's edition is **a deck of about twelve cards**: true facts,
short games, something from today's date, a line about his own week, and at most a few stories
(posts, short reads, a video, the news roundup). It opens with a fact, never news (The deck,
below). The stream closes on an end card: "That's it for today", what was read, liked
and how many minutes it took, and when the next edition comes. There is no infinite scroll and
no "you might also like". It is meant to replace checking X when bored.

The Feed is **off on a fresh install**. Settings → Feed turns it on. Until then nothing is
fetched, the rail leaves it out, and the routes that build cards
(`/edition/open`, `/refresh`, `/prompt`) answer `409 FEED_OFF`. Its Curator totem is
seeded off too (`jobs/defaults.test.ts`).

| Part | Where |
|---|---|
| Store, rules, audit | `feed/service.ts` (the one business-rule boundary), `feed/db.ts`, `feed/migrations/` |
| Card types | `feed/cards/` (server), `web/src/feed/cards/`, `mobile/src/features/feed/cards/` |
| Sources | `feed/sources.ts` (reads `notify/feed.ts`'s definitions) |
| Ranking | `feed/rank.ts` |
| The daily deck | `feed/deck/`: the pool and the deal (`service.ts`), what is made from Wikipedia in code (`wikipedia.ts`, `make.ts`), the checks (`check.ts`), the mix and the order (`mix.ts`), lines from his own data (`own.ts`), facts the Curator writes (`writer.ts`) |
| Curator prompts and readers | `feed/curator.ts`; how a run is launched is `feed/curator-run.ts`, the run itself `runFeedCurator` in `bridge.ts` |
| Feed day (4am reset) | `feed/day.ts` |
| Reader view | `feed/reader.ts` |
| Routes | `feed/http.ts` |
| Shared client logic | `web/src/feed/{types,model,deck}.ts`, byte for byte in `mobile/src/lib/feed/` (`mobile/src/features/feed/shared.test.ts`) |
| Web page | `web/src/feed/FeedView.tsx` over `DeckStage`, `DeckStrip`, `DeckEnd`, `AskPanel` and `KeptShelf`; the cards in `FeedCard.tsx` and `web/src/feed/cards/`; the stage's pure logic in `stageInput.ts`; its reads and writes in `useFeedReads.ts`; `feed.css` (The page on the desktop, below). Settings → Feed in `web/src/components/settings/FeedPane.tsx` |
| iPhone page | `mobile/src/features/feed/FeedScreen.tsx`, `/feed`, opened from the bottom tab bar, over `DeckPager`, `DeckTop`, `DeckEnd`, `AskSheet` and `KeptShelf`; the cards in `FeedCard.tsx` and `cards/`; its pure logic in `deckPlay.ts`, `deckSession.ts` and `videoPlace.ts` (The page on the iPhone, below). Settings → Feed in `mobile/src/features/settings/panes/FeedPane.tsx` |

## The store

`data/feed.db` (`FEED_DATABASE_FILE`) is its own file, kept apart from the task database: the
Feed's rows have nothing to do with tasks, and a feed that fills up must never slow the board.
It uses `node:sqlite` with WAL, foreign keys and `STRICT` tables. Migrations are ordered modules
in `feed/migrations/`, recorded by version in `schema_migrations` the way `todos/` does it, and
each one runs in its own transaction. Each only adds, and checks first (`IF NOT EXISTS`, or the column list), so a migration that
runs twice changes nothing.

| Table | Holds |
|---|---|
| `items` | What a source produced. One row per `(source_id, external_id)`; that is the dedupe. A prompt's finds have source `prompt`. |
| `editions` | A batch of cards for a Feed day. `seq` 0 is the day's free edition, unique per day key. Refreshes and prompts take the next numbers. `curated` says whether the Curator wrote its notes. |
| `cards` | A card in an edition: its type from the registry, its item, the Curator's `reason` and `summary`, and its own `data`. |
| `signals` | Everything the owner did to a card, ratings and quiet signals (below). |
| `refreshes` | The ledger each day's allowance is counted against. |
| `refresh_allowance` | Refreshes per day, effective from a day key on. |
| `prompts` | Saved prompt chips (at most 12, each up to 120 characters). |
| `taste_profile` | Every version of the taste profile, by `owner` or `curator`. The last one is current. |
| `ingest_runs` | When each source was last read, whether it worked, and how many items it added. |
| `settings` | Small key/value: `enabled`, `mix`. |
| `deck_pool` | Facts, games and lines made ahead of time and not dealt yet (`used_at`), one per `items` row (source `deck:<type>`). |
| `deck_shown` | Every fact ever dealt, by key and by its words. Never pruned: it is what "never repeats" means. |
| `deck_answers` | His answer to a game, once per card. |
| `deck_places` | The card he stopped at, one per Feed day. |
| `deck_reads` | What the pool was filled from (a Wikipedia day, a Curator run, an article), so each is read once. |

Every write the owner makes is audited once, in the service: `feed.settings`, `feed.edition`,
`feed.refresh`, `feed.prompt`, `feed.rate`, `feed.profile`, `feed.prompt.save`,
`feed.prompt.remove`, `feed.answer` (right or wrong, never the question) and `feed.curator`.
The HTTP adapter does not log them again. Quiet signals (seen, dwell, opened…) are not audited.

## Card types

A card type has three parts: the bridge's registration, a web renderer and an app renderer.
The stories' types are below; the deck's seven (`fact`, `onthisday`, `you`, `quiz`, `guess`,
`duel`, `spot`) are in The deck. `design` and `writing` are in Taste training, `wildcard` in Extras.

| Type | Made from | Shows |
|---|---|---|
| `post` | `post` items | Author and text, rendered from data. Never X's own page embedded. |
| `read` | `read` items | The site, minutes, and a 2–3 line summary first. Opens in the in-app reader view. A read whose length is known and over 5 minutes (`MAX_READ_MINUTES`) is kept out; most sources give no length, so on a ranking-only edition the cap only applies once the Curator estimates one. |
| `video` | `video` items | A thumbnail, the summary and "worth watching from 4:12", playing in an embedded player (youtube-nocookie, started at that second). |
| `roundup` | `headline` items, several per card | One card of a roundup source's top headlines, each linked. |
| `trending` | `repo` items from GitHub trending, several per card | At most one a day: new repositories in the owner's languages, by stars, each linked. |
| `digest` | `newsletter` items, several per card | One a day: what the inbox's newsletters say, opening into the list, each line a Gmail link. |

"Open on X/YouTube" and every other open is a deliberate tap, never the default. Opening is
recorded as the quiet signal `opened`.

### Adding a card type

1. **Bridge.** Add `feed/cards/<type>.ts`, which calls `registerCardType({ type, label,
   itemKinds, data, admit?, compose? })`. Add one import line to `feed/cards/index.ts`.
   - `itemKinds` names the item kinds it is made from, one item per card.
   - `compose` builds one card from several items, as the roundup does.
   - `admit` keeps an item out, as a read over the length cap is.
   - `data` returns the card's own fields; keep them small and clipped (`clip`, `safeUrl`).
2. **Shared types.** Add the name to `CARD_TYPE_NAMES` and its data shape to
   `web/src/feed/types.ts`. Copy the file to `mobile/src/lib/feed/types.ts`. The shared test
   fails if the copy drifts, or if the clients' names and the bridge's registry disagree.
3. **Web.** Add `web/src/feed/cards/<Type>Body.tsx` and a line in `BODIES`
   (`web/src/feed/cards/index.tsx`).
4. **App.** Add `mobile/src/features/feed/cards/<Type>Body.tsx` and a line in its `BODIES`.

A type a client does not know yet is drawn as a post (`cardKind`), so an older app keeps
working against a newer bridge.

## Sources

The Feed reads the public sources `notify/feed.ts` already watches: Theo's YouTube channel, the
AI-model news search, the world roundup, good news and Hacker News over its points threshold.
`feed/sources.ts` imports notify's own definitions, Atom/RSS parser and Google News helpers, and
turns their entries into Feed items. Releases are left out: a release becomes an update
proposal, which is an action, so it stays a push. A source with `bundle` (the world roundup,
good news) becomes headlines for one roundup card per edition.

**Nothing here changes what those sources push.** The Feed keeps its own record of what it has
read (`items`, unique per source and id; `ingest_runs`). It never touches the notifier's
watermarks or state. Whether the news pushes still go out is the owner's switch, below
(`docs/notifications.md` → The feed).

Sources are read when an edition, a refresh or the Curator needs them, and at most every 30
minutes per source. A source that failed is tried again after 2 minutes, so a blip at 4am does
not empty the morning. Failures are kept in `ingest_runs` and the log, not in source health:
the notifier's feed scan already records `feed:<source id>` there for the same sources, and a
second writer would change when the owner is told a source is failing. Items older than the
source's `maxAgeDays` are skipped.

### Topic roundups

The optional private file `data/feed-topics.json` sits beside feed.db. The bridge reads it at startup.
For example, a file with one interest and one discovery could look like this.

```json
{
  "autoSummary": true,
  "topics": [
    { "id": "gardens", "label": "Gardening", "icon": "sun", "feeds": { "Garden": "https://example.org/garden.xml" } },
    { "id": "history", "label": "History", "discovery": true, "icon": "compass", "feeds": { "Museum": "https://example.org/history.xml" } }
  ]
}
```

Use a distinct lowercase slug per topic and up to 30 public RSS or Atom URLs in total.
The bridge checks them through the same guarded reader as RSS. Every four hours at most
on success, it reads up to ten entries per feed and keeps stories up to ten days old.
Each edition or refresh brings up to three interests and one discovery, least recently
shown first, with up to three unseen headlines each. A ranked edition leads with a topic.
Each publisher gets a turn.
If one group runs dry, the other topics can still appear. Icons include shirt, mountain,
backpack, bike, run, music, palette, compass, flask, sun, architecture and language.

Set `autoSummary` to true for automatic briefs. With the Feed on and the scheduled Curator
off, the scheduler prepares the free edition after the 4am reset or on startup. With the
Curator on, it still chooses the edition. Opening first works either way. After a build,
one tool-free call per batch summarizes the roundups and any Hacker News reads missing
a summary, using headlines and available excerpts. The owner can read immediately.
The clients pick up the results in place. The scheduler retries missing briefs twice
per card per process and resumes missing work after a restart. Briefs spend no refreshes.
When a story supplies a picture, the clients load the cover through the authenticated
bridge using the same public-address, format and size checks as taste images.
On the web and iPhone, the photo fills the top of the card. The topic icon, title and
optional Discovery label sit over its shaded lower edge. The brief and linked headlines
use the full width below. A missing or failed photo gives the topic a compact header.

### More sources

Settings → Feed › Sources adds five more, each behind its own switch and **all off on a fresh
install** (`feed/sources/`). Their settings live in feed.db's `settings` table under
`sources` (`feed/sources/config.ts`, checked whole: unknown keys refused, a feed address must
be a public http(s) URL with no credentials, and a literal private address or local name is
refused when saved), so there is no migration. `feedSources()` in
`feed/sources/index.ts` builds the list from that config on every read, so a switch takes
effect on the next ingest with no restart.

| Source | What it reads | Credential | Limits |
|---|---|---|---|
| YouTube (`youtube`) | New videos (over 70 s) from the owner's subscriptions and, if set, the channels of videos he liked. There is no watch-history API. The newest four get a transcript from the watch page's own captions, which the Curator summarises. | Its own Google sign-in with the read-only `youtube.readonly` scope (`data/youtube-tokens.json`, 0600; `YOUTUBE_TOKENS_FILE`), separate from Gmail and Drive, on the same OAuth client. | Every 2 h, on the job tick only; 40 channels; watch pages, captions and channel feeds only on https `youtube.com`, every redirect checked, bodies capped. |
| RSS (`rss`) | Short reads from the feed addresses he lists, opened in the Feed's reader. | None | Every hour; 30 feeds; each fetch through `guardedText` (public addresses only, checked on every redirect, 1.5 MB). |
| GitHub trending (`trending`) | Repositories made in the last week in up to five languages, over a star floor, from GitHub's public search. | None | Every 6 h; at most one `trending` card a Feed day, and none on a quiet week. |
| Newsletter digest (`newsletters`) | The newsletters in his Gmail inbox (a search that must include `in:inbox`), as one `digest` card a day that names the first subjects and their senders and opens into the list. A message counts only if it carries a mailing-list header (`List-Unsubscribe` or `List-Id`), is not in Gmail's Personal or Forums category (a discussion list carries the same headers), is not a reply or forward (`Re:`, `Fwd:`, `TR:`, `SV:`, `回复:` and the like), and passes `looksTransactional` (`isNewsletter`). Once he has been shown that card, the messages on it are archived (INBOX removed, nothing deleted) unless he turns that off. Shown means its first `seen` for a card of one or two lines; a card of more folds to its first two, so it counts as shown only once he opens it, and nothing hidden behind "Show all" is archived unseen. The card says so under its toggle, from its own data (`archives`, set when its lines were read with archiving on; `digestArchiveCue`): "Leaves your inbox once you open this card." or "Leaves your inbox once shown."; mail read while archiving was off is never archived and the card says nothing. A card spanning two Gmail accounts archives one account at a time, each only while archiving is still on, and a failure keeps only that account's messages to retry. Nothing only matched by the search, and no card he never saw, archives anything. An archive Gmail refuses waits and is tried again on later reads, each message on its own, so one Gmail always refuses never holds back the rest: a message is dropped after 3 attempts or once its account is removed, and switching archiving off (read as it is now, even by a read already under way) drops every retry. Mail about his own accounts, work or money is never a newsletter: the default search leaves out code hosts, payments, receipts, bills, sign-ins and the Personal and Forums categories (not the word security, so security newsletters stay), and `looksTransactional` drops what still matches (code hosts, CI, monitoring, cloud, bank, brokerage, payment, delivery, travel, signature and workspace senders; `notifications@`-style addresses, with a `+tag` or a `.`, `_` or `-` after the name; receipts, bills, sign-in codes and new-login notices, two-factor and locked-account mail, pay stubs and tax forms, declined cards, flight check-ins and gate changes, signature requests, pull requests, failed builds, deliveries, trials ending, renewals and cancellations, expiring cards and payment methods, account summaries, API keys expiring, appointments, tickets ready, support tickets updated, packages arriving, rides, test results, upcoming stays). Its phrases are specific on purpose (`your code is`, not `code is`; `alarm triggered`, not `alarm`; `your order has shipped`, not `has shipped`), so a newsletter about an outage, a password manager or a wire protocol still reads as one before anything is shown or archived, whatever the search. | The Gmail sign-in. The source is handed only `search` and `archive`, never the Gmail object, so **it cannot send**. | Every 30 min; once a day. |
| X (`x`) | The latest posts of up to eight profiles he picks, read with his own sign-in through the X reader (below). | `data/x-tokens.json` (0600; `X_SESSION_FILE`), X's cookies only. | Every 8 h on the job tick; 5 posts a profile; the reader's hourly cap (`X_MAX_PAGES_PER_HOUR`, default 12) and a pause before every page. |

Unlike the news sources, these record source health (`feed:youtube`, `feed:rss`,
`feed:trending`, `feed:newsletters`; the X reader records `x`), since nothing else reads them.
The slow ones (`tick: true`: YouTube, X) are read only on the job tick (`ingestTick`), never
while an edition or refresh waits; an edition uses what they last stored. A failed read of a
slow source is tried again after 15 minutes, doubling up to its own schedule, and after a
429 only on its schedule, so an X that refuses is asked a few times a day; the X source also
stops at the first 429 or 5xx. A source switched on before it is connected (no YouTube or
Gmail sign-in yet, a 409) is recorded as not set up, not failing, so it raises no outage
notice, and is tried again within the hour. Turning a source off takes its waiting items off
the next edition at once.

**Setting up YouTube.** YouTube uses the OAuth client Calendar, Gmail and Drive use, and that
client's Google Cloud project must have the **YouTube Data API v3** enabled (Cloud console →
APIs & Services → Library → YouTube Data API v3). Until it is, Google answers 403 and the
source says so in those words, as not set up. Sign in from Settings → Feed › Sources: Google
sends the browser back to `http://localhost:<port>/youtube-oauth/callback` on the Totem
machine. In a browser elsewhere, copy the address of the page that didn't open and paste it
under Sign in, as for Gmail and Drive ([Google sign-ins](connections.md#google-sign-ins)).

**The X reader** (`x/`) copies LinkedIn's (`docs/linkedin.md`). The owner signs in in a chat's
browser with `preview_handoff`, and `x__sign_in` (`totem_x_sign_in`) keeps only X's cookies.
Every read is one page in a fresh context through `readPage`, which runs it in a Chromium of
its own whose **only way to the network is Totem's read-only proxy** (`browser/read-proxy.ts`):
every request goes through it, the page's, a frame's in another process (an opaque sandboxed
`srcdoc` frame is one), a worker's and the network service's own reports, and Chromium resolves
no names itself. The proxy ends TLS with a certificate made for that one launch, which Chromium
accepts only by its key's hash (`--ignore-certificate-errors-spki-list`; nothing is added to any
trust store), and passes a request on only when it is a GET or HEAD with no body, to `x.com` or
`twimg.com` (or a subdomain), on 443, and not an upgrade; everything else (a POST, a beacon, a
WebSocket, a report, a speculation-rules prefetch, another host) gets one fixed 403 and is
counted (`refused`, and `proxy:` lines in `blocked`). Upstream it is Node's own https with
ordinary certificate checks. QUIC is off, WebRTC may not send UDP the proxy does not carry, and
Reporting, Network Error Logging, Web Payments and FedCM are switched off besides; the proxy is
the boundary, not those flags. Inside it, as before, only the page's own main frame loads
anything (a frame's or a popup's request is aborted), sockets are closed, no service workers,
popups or downloads, and an init script takes `Worker` and `SharedWorker` away in every frame it
reaches before the site's script runs (a read whose context will not take it is not loaded).
Because the read reaches X from Node's TLS rather than Chromium's, X may one day refuse it: a
403 or 429, a bot check's page, or no connection at all is reported as `X blocked the read (…)`
(`X_BLOCKED`, a source-health failure), and never retried another way; so is a page that loads
while X refuses its own `UserTweets` read with a 403 or 429 and no posts come back (readPage's
`captureRefused`; a 429 stays a 429 for the Feed's backoff). An error answer with no body keeps
the address it was asked for, a redirect to a sign-in page included, so that page still ends the
session. The bridge makes `readPage` itself (`createReadPage` in `browser/read-page.ts`) and hands
the readers that function alone, never the chat's browser (`browser/manager.ts`), so a change
from a chat cannot reach the read through the agent browser: the file, its helpers and those
lines of `bridge.ts` are guarded by the change flow. It prefers the page's own data responses (`UserTweets` GraphQL, captured read-only
with `capture`) over the DOM. Reposts and replies to others are skipped, and `t.co` links are
expanded. Chromium follows a site's own redirects past Playwright's route, so `readPage` also
holds every answer at the response stage (CDP `Fetch`) and fails a redirect whose `Location`
is off the hosts or not https before it is followed; a page whose answers cannot be held is
not read. Captured answers over the size cap are not read, and a capture still streaming is
waited on for at most five seconds. X sending the page to its sign-in, or a read whose cookies
come back without the session, ends the session: the read fails with `X_SIGNED_OUT`, Settings
says to sign in again, and the owner gets one notification (none when it was a sign-in's own
check that failed). Reads are serial and load the sign-in inside the queue; a sign-in or
sign-out while a page loads makes that read save nothing (its posts are still returned), and one
during the pause before a read means the read loads nothing at all, so signing out, which never
waits on a page, cannot be undone by a read finishing after it; a sign-out's deferred file removal
is skipped when a new sign-in came after it. Every write and removal of the file runs one at a
time, and a sign-in writes only if no sign-out or other sign-in came since it began: one that
lost the race reports itself not signed in and leaves the file to the later one. No tool
posts, likes, follows or replies; `x/x.test.ts` checks that the policy refuses everything but
GET and HEAD and that the reader's source never clicks or types.

**Repeats across sources merge** (`feed/sources/dedupe.ts`). A new post, video or read that
tells the same story as one stored in the last three days is not a second card: the stored
item gains an `alsoOn` line ("Also on YouTube"), up to three, which the cards draw under the
body, including on a card already dealt, and the Curator's notes keep it. The match is on
titles only (a post's first line, at most 140 characters), never a post's whole text, and
symmetric: three shared words and 60% of the longer title's (`sameTake`), and never two titles
the notifier's `storyScore` calls different stories (a launch and its outage, a release and its
delay, two versions).

**Rolling back.** Reverting this code leaves feed.db readable (the sources' settings are one
row in `settings`). What it already did outside Totem stays done: newsletters it archived stay
archived (in All Mail), and the news watermarks the Feed advanced are not rewound, so news
read into the Feed while it was on is not pushed again. The sign-ins stay on disk too: `data/x-tokens.json` and
`data/youtube-tokens.json` remain until they are deleted by hand (or signed out of first).


## Editions and the Curator

**Where editions are built.** The day's first edition is free. It is built **on the first
open** of the Feed day (`POST /api/feed/edition/open`), from the deck's pool and ranking alone, with no model, so
opening never waits on an agent. The call is idempotent: `seq` 0 is unique per day key, and a
second open returns the same edition.

If every source failed and there is nothing to show, no edition is written, and the next open
tries again, still free. **Free means before anything else that day**: once the day has any
edition or any refresh in the ledger, opening builds nothing (`freeEditionOpen` in
`feed/service.ts`), so 0 refreshes left can never be turned into cards by an open, and a
refresh always spends one. A build that started before 4:00 and finishes after it writes
nothing into the new day: the edition is refused and a refresh is given back
(`409 NEW_DAY`). The **Curator** is the `feed-curator` agent totem on the job tick at
4:00 AM (seeded off). When it is on, it reads the sources and builds the day's edition before
the owner wakes. If he opened the Feed first, it writes its notes onto that edition in place
(the same cards; never a second free edition). Notes that come back after the Feed was turned
off or the day turned are not written, and a Curator that cannot run leaves the cards as ranked;
the run still goes on to the profile and the audit.

**A page opened while something else builds.** A second device, or the 4am run, may be
building when a page opens: the answer says `building: true`. The page reads the Feed again
every 2 seconds until it is done (for at most six minutes, `BUILD_POLL_*` in the shared
`model.ts`), then shows the cards and the end card.

Building on open means the Feed works with no AI at all and costs nothing on days it isn't
opened. The 4am run adds the Curator's judgement where an agent is set up.

**What the Curator writes.** It picks the edition's stories (the mix says how many) from the
top 30 ranked candidates, and never sees or changes the deck's facts and games. For each card it writes a one-line `reason` ("You liked 3 posts on Claude costs this week") and a 2–3
sentence `summary`. It also estimates reading time, which keeps out anything over 5 minutes, and
for a video it picks the second worth starting from. Its answer is read strictly
(`readPicks`): only candidate ids it was given, and every field is clipped. An answer it cannot
read falls back to ranking alone and is logged. Candidate text is fenced as data in the prompt,
never instructions.

**How it runs.** Every run goes through `runAgent`, with `noFallback` and its own
`timeoutMs`: 3 minutes to pick and annotate, 5 minutes for a prompt. Candidate text comes
from the open web, so a Curator run is given **no tools but what it needs**, and that is only
possible on Claude Code (`feed/curator-run.ts`):
- **Claude only.** The run uses the Curator totem's account when it is a Claude account
  switched on (else the default provider's, else the first Claude account switched on), on the
  totem's model. The 4am job picks and checks that account itself, never the default AI first,
  and its run record names the account that ran (none when nothing did).
  Codex cannot be started without the gateway's tools (`-c mcp_servers={}` merges rather than
  replaces), and the other CLIs have no tool switch at all, so they never run the Curator;
  `runAgent` refuses `toolless`/`webTools` on anything but Claude. An install with no Claude
  account gets ranking-only editions, and the prompt box answers `409 NO_CURATOR` with no
  refresh spent.
- **Picking, annotating and the weekly profile rewrite** run with no tools at all
  (`--tools "" --strict-mcp-config`), no saved session, no hooks and none of the account's
  launch arguments. Everything the agent needs is in the prompt.
- **A prompt from the box** searches the web with only `WebSearch` and `WebFetch`
  (`--tools WebSearch,WebFetch`, allowed by name, with the same strict MCP config, no session
  and no hooks). It has no shell, no file writes and no Totem tools.
- The prompt box works whenever a Claude account is set up, even with the Curator totem off,
  because asking is the owner's own request. A refresh is curated only while the totem is on;
  otherwise it is ranked like the free edition. Each run records its own AI use.

## The deck

Facts and games made ahead of time, dealt into the day's edition by code. No model is needed for
any of it: with no Claude account the deck is still full.

**Games are on** (`GAMES_READY` in `feed/deck/mix.ts`), since both clients can play them. Set to `false`,
no game is dealt anywhere (the day's edition, a refresh, the returning question) and its slots go to
facts and stories.

**Nobody who died this year or last** is in a duel or among the choices of a "who goes in the gap"
quiz. The check runs when a game is made and is noted on its row (`peopleAsOf`, the year it was checked
for), and only a game checked this year is dealt (`outdated` in `make.ts`). Older rows, and those from
before the check, stay in the store unchanged: they are never dealt, take no place in the pool and are
not asked again as the returning question. On January 1 every game about people is therefore out of
date at once, and the days read from then on make them again. Two limits: a game knows what Wikipedia
said when it was made, so someone who dies later that year can still be in one until the year turns;
and a question the Curator wrote is checked against its article only.

### Where its cards come from

- **Wikipedia's daily feed** (`https://en.wikipedia.org/api/rest_v1/feed/featured/YYYY/MM/DD`),
  public and with no account. `wikipedia.ts` parses a day, and `make.ts` makes facts, games and
  "on this day" cards from its words and fields. Nothing is written by a model: a fact is the
  source's own sentence, and a game takes one thing out of such a sentence or compares a field
  two articles both have (a year, a birth year, a latitude). "Did you know" is only in the
  current UTC day's feed and names an article without its text, so each hook's article is read
  once by its summary (`/api/rest_v1/page/summary/<title>`).
- **His topic feeds**, when a Curator can run: one tool-free run at most once a day, and only
  while fewer than four such facts are waiting, reads up to 18 articles and writes several days'
  facts and questions (`writer.ts`). The articles go in fenced as data. A run that fails or is
  refused for quota is logged and left.
- **His own data** (`own.ts`): lines counted in code from the readers Weekly Wrapped uses. Words
  written to his agents, tasks finished, days with a habit logged, kilometres covered, nights
  slept, pull requests merged. Only the finished line is stored. Never money, messages, names or
  any health beyond sleep and rides. A reader that fails makes no line, never a zero, and a kind
  of line does not come back within four days.

**The pool is filled on the job tick**, a pass every ten minutes of at most two Wikipedia days,
while the Feed is on: today, the next three dates (last year's page, since "On this day" is the
same list every year), then days going back up to 40 while fewer than ten facts or twelve games are
waiting (with games off, fewer than fifteen facts). Each day is read once; a failed read is tried
again after 30 minutes. A read also counts as failed when nothing in it could be parsed, or when it
had "did you know" hooks and not one of their articles would load; the retry adds only what is
missing. An open with a bare
pool waits at most eight seconds for a read, never for a model. If the deck has nothing at all, the
edition is stories alone, as before.

**Licence.** Wikipedia's words are CC BY-SA 4.0. Every card made from them carries `source`: the
article's link, `license`, and `adapted: true` where the words were changed. Pictures are only ones
from Wikimedia Commons, with `creditUrl` to the file's page. A client shows both.

### How a card is checked

Code, never a model (`check.ts`, and `entryProblem` once more as anything goes into the pool). What
fails is dropped.

- **A claim stands in its source.** Every name, date, number (with its unit), superlative and "not"
  in a sentence a model wrote must be in the article it names, and most of its other words too. It
  must also quote the article word for word.
- **One right answer.** The answer stands in the quoted part of the source, no wrong answer is
  anywhere in the source, no two answers are the same ("ten" and "10" are), all are of one kind, and
  the question does not give the answer away (nor through a possessive, "Halley's", or a people's
  name, "Parisian", an irregular one included: "Dutch" gives away the Netherlands,
  `OWN_ADJECTIVE`). A duel never compares equal or nearly equal values.
- **A source that opens.** An `https` page on every fact, and on every game once it is answered.
- **Left out:** atrocities, deaths, disasters, war, medical claims and party politics, by a word
  list that would rather lose a harmless entry.
- **Never twice.** Each fact has a key per thing it tells and a fingerprint of its words.
  `deck_shown` keeps both for good, so a fact does not come back as itself, reworded, or as a game.

**Where the check can be fooled.** It proves the words are in the source, not that they are put
together the way the source has them: "A beat B" and "B beat A" pass alike, and so does a cause the
source never claims between two things it does mention. A wrong answer the source does not mention
could still be true. The word list misses a grim subject told in mild words. And a source that is
wrong makes a wrong card. That is why every fact links its source. Cards made from Wikipedia in code
do not have the first problem, because they are its own sentences.

### The mix

| Setting (`mix`) | Facts | Games | On this day | His own line | Stories |
|---|---|---|---|---|---|
| Mostly fun (`fun`) | 4 | 4 | 1 | 1 | 2 |
| Balanced (`balanced`, default) | 3 | 3 | 1 | 1 | 4 |
| Mostly news (`news`) | 2 | 2 | 1 | 0 | 7 |

With games off: 6 facts and 4 stories for fun, 5 and 5 for balanced, 3 and 8 for news, the rest as in
the table. A slot with nothing to fill it goes to something else: games, facts, then stories. `arrange`
(`mix.ts`) sets the order: a fact first, no two cards of one type in a row while another is left,
and learning, playing and news taking turns. Two cards of one day are never about the same subject.
Which facts and games come up follows quality, the topics and kinds of game he likes, and a little
chance fixed by the day, so a deck is the same on every device. **Another round** (`POST
/api/feed/refresh`) costs a refresh and is mostly facts and games. A prompt's edition is only
what he asked for.

**One question a day comes back.** Once a day, a fact he saw 3 to 10 days ago (one he liked or turned
over first, never one he disliked or already knew) returns as a question, with `learnedOn`, the day he saw it (`learnedLabel`: "You learned this
last week"). Each fact returns once.

### The cards

`web/src/feed/types.ts` has the types and `web/src/feed/deck.ts` what a client needs to draw them
(kinds, scoring, labels, the end card's lines, `startAt`), both copied byte for byte to
`mobile/src/lib/feed/`. `data.text` and `data.site` are what an app that does not know the type
draws, as a post: an iPhone app from before #558 shows a game as its question and choices, with no
way to answer it there. `KIND_LOOKS` in
`deck.ts` is each kind's name and flat colour on both clients, and `CARD_INK` the one dark ink they
are all read in (at least 7:1 on every colour); a story keeps the page's surface.

A whole card, as `GET /api/feed` sends it. A `fact` is its sentence; turning it over
(signal `turned`) shows `data.story`:

```json
{
  "id": "61d817af-77f7-49d0-ad34-1679c9c5ac58",
  "type": "fact",
  "title": "Halley's Comet is the only known short-period comet that is consistently visible to the naked eye from Earth, appearing roughly every 74–79 years.",
  "summary": "It last appeared in the inner parts of the Solar System in 1986 and will next appear in mid-2061. Officially designated 1P/Halley, it is also commonly called Comet Halley, or sometimes simply Halley.",
  "reason": null,
  "url": "https://en.wikipedia.org/wiki/Halley's_Comet",
  "author": null,
  "source": {
    "id": "deck:fact",
    "label": "Wikipedia"
  },
  "publishedAt": null,
  "data": {
    "text": "It last appeared in the inner parts of the Solar System in 1986 and will next appear in mid-2061. Officially designated 1P/Halley, it is also commonly called Comet Halley, or sometimes simply Halley.",
    "site": "Wikipedia",
    "story": "It last appeared in the inner parts of the Solar System in 1986 and will next appear in mid-2061. Officially designated 1P/Halley, it is also commonly called Comet Halley, or sometimes simply Halley.",
    "source": {
      "label": "Wikipedia",
      "url": "https://en.wikipedia.org/wiki/Halley's_Comet",
      "license": "CC BY-SA 4.0"
    },
    "picture": {
      "width": 1492,
      "height": 1036,
      "alt": "Halley's Comet",
      "creditUrl": "https://commons.wikimedia.org/wiki/File:Lspn_comet_halley.jpg"
    }
  },
  "liked": false,
  "disliked": false,
  "chips": [],
  "opened": false
}
```

The rest leave out the fields every card has. `onthisday` is a fact with a `year`:

```json
{
  "type": "onthisday",
  "title": "1724: Johann Sebastian Bach led the first performance of Gelobet seist du, Jesu Christ, based on the Christmas hymn written by Martin Luther in 1524.",
  "summary": "Johann Sebastian Bach was a German composer and musician of the late Baroque period.",
  "url": "https://en.wikipedia.org/wiki/Johann_Sebastian_Bach",
  "data": {
    "text": "Johann Sebastian Bach was a German composer and musician of the late Baroque period.",
    "site": "Wikipedia",
    "story": "Johann Sebastian Bach was a German composer and musician of the late Baroque period.",
    "source": {
      "label": "Wikipedia",
      "url": "https://en.wikipedia.org/wiki/Johann_Sebastian_Bach",
      "license": "CC BY-SA 4.0"
    },
    "picture": {
      "width": 1376,
      "height": 1786,
      "alt": "Johann Sebastian Bach",
      "creditUrl": "https://commons.wikimedia.org/wiki/File:Johann_Sebastian_Bach.jpg"
    },
    "year": 1724
  }
}
```

`you` links the page of the dashboard its line comes from, and has no source:

```json
{
  "type": "you",
  "title": "You sent your agents 11,000 words in the last seven days. That is about 40 pages of a paperback.",
  "summary": null,
  "url": null,
  "data": {
    "text": "You sent your agents 11,000 words in the last seven days. That is about 40 pages of a paperback.",
    "site": "Totem",
    "page": "/chat",
    "pageLabel": "Chats"
  }
}
```

`quiz`, three or four options. `prompt` is the sentence with the answer taken out:

```json
{
  "type": "quiz",
  "title": "Aida, an opera by _____, made its debut in Cairo, Egypt. Who goes in the gap?",
  "summary": null,
  "url": null,
  "data": {
    "text": "Joseph Mohr · Franz Xaver Gruber · Giuseppe Verdi",
    "site": "Wikipedia",
    "question": "Who goes in the gap?",
    "prompt": "Aida, an opera by _____, made its debut in Cairo, Egypt.",
    "source": {
      "label": "Wikipedia",
      "url": null,
      "license": "CC BY-SA 4.0"
    },
    "picture": null,
    "result": null,
    "options": [
      "Joseph Mohr",
      "Franz Xaver Gruber",
      "Giuseppe Verdi"
    ]
  }
}
```

`guess`, a slider. `unit` `year` is drawn without a unit or a thousands comma:

```json
{
  "type": "guess",
  "title": "British computer programmer Tim Berners-Lee introduced WorldWideWeb, the world's first web browser and WYSIWYG HTML editor. Which year was this?",
  "summary": null,
  "url": null,
  "data": {
    "text": "Somewhere between 1960 and 2010.",
    "site": "Wikipedia",
    "question": "Which year was this?",
    "prompt": "British computer programmer Tim Berners-Lee introduced WorldWideWeb, the world's first web browser and WYSIWYG HTML editor.",
    "source": {
      "label": "Wikipedia",
      "url": null,
      "license": "CC BY-SA 4.0"
    },
    "picture": {
      "width": 3124,
      "height": 2343,
      "alt": "The picture for this question",
      "creditUrl": null
    },
    "result": null,
    "min": 1960,
    "max": 2010,
    "step": 1,
    "unit": "year"
  }
}
```

`duel`, two options:

```json
{
  "type": "duel",
  "title": "Who was born first?",
  "summary": null,
  "url": null,
  "data": {
    "text": "Clint Eastwood, or Scott Eastwood?",
    "site": "Wikipedia",
    "question": "Who was born first?",
    "prompt": null,
    "source": {
      "label": "Wikipedia",
      "url": null,
      "license": "CC BY-SA 4.0"
    },
    "picture": null,
    "result": null,
    "options": [
      {
        "label": "Clint Eastwood",
        "note": "American actor and filmmaker"
      },
      {
        "label": "Scott Eastwood",
        "note": "American actor and producer"
      }
    ]
  }
}
```

`spot`, a picture that starts close in. `zoom` is how far in, step by step, and `focus` where:

```json
{
  "type": "spot",
  "title": "What is this?",
  "summary": null,
  "url": null,
  "data": {
    "text": "Church of the Nativity · San Francisco Zoo · St Mel's Cathedral",
    "site": "Wikipedia",
    "question": "What is this?",
    "prompt": null,
    "source": {
      "label": "Wikipedia",
      "url": null,
      "license": "CC BY-SA 4.0"
    },
    "picture": {
      "width": 4288,
      "height": 2848,
      "alt": "A picture to name, shown close up",
      "creditUrl": null
    },
    "result": null,
    "options": [
      "Church of the Nativity",
      "San Francisco Zoo",
      "St Mel's Cathedral"
    ],
    "zoom": [
      5,
      2.5,
      1
    ],
    "focus": {
      "x": 0.5,
      "y": 0.45
    }
  }
}
```

**The answer is not in the card.** Until he answers, `result`, `source.url`, `creditUrl`, `url` and
`summary` are null and the picture is only served by card id, since its file name would say it. The
bridge scores the answer (`scoreAnswer`), once: 3 points for a right one; on a `spot` 3, 2 or 1 by
how far it was zoomed out; on a `guess` up to 3 by how close, and right within a tenth of the
slider. The first answer counts and every device shows its result. The duel above, answered with
`{ "choice": 0 }`:

```json
{
  "title": "Which is further north?",
  "summary": "Washington, D.C.: 38.9° N. Calumet, Michigan: 47.2° N.",
  "url": "https://en.wikipedia.org/wiki/Calumet%2C_Michigan",
  "data": {
    "text": "Washington, D.C., or Calumet, Michigan?",
    "site": "Wikipedia",
    "question": "Which is further north?",
    "prompt": null,
    "source": {
      "label": "Wikipedia",
      "url": "https://en.wikipedia.org/wiki/Calumet%2C_Michigan",
      "license": "CC BY-SA 4.0"
    },
    "picture": null,
    "result": {
      "answer": {
        "choice": 0
      },
      "right": false,
      "points": 0,
      "truth": {
        "choice": 1
      },
      "why": "Washington, D.C.: 38.9° N. Calumet, Michigan: 47.2° N.",
      "values": [
        "38.9° N",
        "47.2° N"
      ],
      "at": 1798131600000
    },
    "options": [
      {
        "label": "Washington, D.C.",
        "note": "Capital city of the United States"
      },
      {
        "label": "Calumet, Michigan",
        "note": "Village in Michigan, United States"
      }
    ]
  }
}
```

### The page's state

`GET /api/feed` carries `deck` while the Feed is on (absent on an older bridge). `run` is right
answers in a row, now and best ever; `learned` counts facts turned over, opened or liked and games
answered; `kept` the facts he likes now; `next` one thing about tomorrow, or null. The end card's
lines are `deckLines`: there is nothing about a day he missed.

```json
{
  "mix": "fun",
  "place": null,
  "games": {
    "total": 4,
    "played": 2,
    "right": 1,
    "points": 3
  },
  "run": {
    "now": 0,
    "best": 1
  },
  "learned": {
    "today": 2,
    "total": 2
  },
  "kept": 0,
  "next": "Tomorrow: a story from the 18th century"
}
```

`place` is the card he stopped at (`PUT /api/feed/place`), so the page opens there on the other
device too. A fact he likes is kept, and `GET /api/feed/kept` lists and searches them.

**Tests** never touch the network. They read three saved days (`feed/deck/fixtures/`, trimmed)
through `feed/deck/testing.ts`; a test that boots the real bridge calls its `stockDeck(db)` first,
which fills the pool and marks every read as done.

## The page on the desktop

The deck is played on a **stage**: one card at a time in the middle, the next one peeking in at the
right and the last one at the left. Only the middle card can be reached or read; its neighbours are
`inert`. Under it a **strip** has one tile a card in its kind's colour, with a tick, a tilde (close) or
a cross on a game he has played, a heart on what he kept, a gap where another round begins, and the
end card's flag. The line under the strip says which keys play the card on the stage.

| Input | Does |
|---|---|
| Wheel, sideways swipe | One card a turn (`wheelStep`): one flick of a trackpad, however long it runs on, or one notch of a mouse, whatever size the mouse gives it, up to one card every 320 ms. A card longer than the stage scrolls to its end first, and the turn that got there never leaves the card as well (`wheelInside`). |
| ← →, Page Up/Down, Home, End | The card before or after, the first, the end card. ↑ ↓ too, except on a guess; on a long card they scroll it to its end first, and held down they stop there. |
| 1–4 | Answers a `quiz` or `spot`; 1 and 2 a `duel`. |
| ↑ ↓ on a `guess` | Moves it one step (with Shift, ten), Enter locks it in. |
| Space | Turns a fact over; zooms a `spot` out one step. |
| Enter | Next, once a game is answered. |

Keys stand down while he types, with a modifier held, and under a dialog or menu (`deckTakes`). The
focus follows the card that arrives, so a screen reader reads it, but only from the last card or from
nowhere, never out of a box he types in (`mayFocus`). A click on a strip tile, a heart or the menu
hands it back to the card, so the next Space plays the card; the keyboard keeps it on the button. An
answer, and the side a fact is turned to, are said through a status line. The answer is nowhere on the page before he has answered: the bridge does not send it, a
`spot`'s picture is described without its name, and the strip names a game only by its kind.

- **Each kind has its own card.** A fact is its sentence set large, over its picture when it has one,
  with the story on the back. "On this day" leads with the year. A quiz with a gap fills the gap in
  place once answered. A guess is a number on a scale with the true value marked after. A duel is two
  halves. A `spot` starts zoomed in, and zooming out costs points. Type steps down until the question
  fits (`typeSize`, `useFits`). An answer's explanation is never cut: on a short window the played
  card scrolls, already at the explanation, with Next on its lower edge.
- **Keep** on a fact is the same `like` as the heart, and puts it on the **Kept** shelf (the button at
  the top): small cards, searched by a word in the fact or its story, each with its story, its source
  and Chat about this.
- **Ask** holds everything that is not the deck: the prompt box and chips, another round, the week's
  wraps and the way to Settings → Feed.
- **The end card** has today's score, the best run, what he learned, the games he missed with their
  answers, what he kept, one line about tomorrow and Another round with what it costs. Games he passed
  over are offered once, with no word against him. On a short window Another round stays in view while
  the rest scrolls.
- **Where he was.** His place is sent 700 ms after he settles on a card and the page opens there. Once
  he has been through to the end card, that day's page opens on it (`totem.feed.done` in localStorage,
  the last card's id, so another round opens at his place again). Back at the page after 20 s away, it
  reads the deck again and follows a place another device moved. A place that did not reach the bridge
  is sent again and never pulls him back to the card before it.
- **A new day.** Every read ends in `take`, which has a deck dealt when the day has none yet, so 4:00
  passing while he was away, with the laptop asleep, or at the end card turns the page like 4:00
  passing in front of him.
- **Reads and writes cross.** All of the page's writes go through `write` in `useFeedReads.ts`; a read
  that began before one of them landed is read again, so an old read never shows a game he has just
  played as unplayed.
- **A video stops** when its card leaves the stage or the reader or a wrap opens over it, and plays on
  from where it got to, or from the start once it has ended. The player's address is settled when he
  presses Play: a new one loads the video again.
- **When something is missing.** Loading draws the cards face down. With no answer from the bridge the
  page says so and offers Try again; an answer that could not be sent stays unanswered on its card,
  which says so. A like or chip that did not save is taken back with a word, and quiet signals go again
  with the next batch. A card whose picture does not load is set as one without a picture, and a
  `spot` offers Try again for its picture.
- **Reduce Motion**, the system's or Settings → Appearance's, turns every slide, turn and zoom into a
  plain change.

`stageInput.test.ts` covers the wheel, the keys and where the deck opens; `deckPlay.test.tsx` plays
every kind with the keyboard alone, comes back to the page after a sleep, a new day and failed saves,
and checks that nothing on the page gives an answer away.

## The page on the iPhone

The same deck, one card filling the screen and the next snapping in as he swipes up. The kinds, colours,
order, place and answers are the desktop's: the clients share `deck.ts`, and the phone's copies of the
stage's words and marks are held to it by `deckPlay.test.ts`.

- **One swipe, one card.** `DeckPager` is a paging scroll view as tall as the page less the tab bar. A card
  whose words are longer than the screen scrolls inside it, and iOS gives one touch to one scroll view, so
  the flick that reaches a long card's end never leaves the card too. Every card also has a Next button.
  A card's own taps (turn, double tap, hold) are taken inside its scroller, around all it draws
  (`CardTouch`, `CardScroll`): a touchable above a scroller stops it scrolling on iOS, and
  `scrollers.test.ts` fails on one.
  Only the card on screen and the ones either side are drawn (`isNear`), and only the one on screen can be
  reached by VoiceOver.
- **The guess's slider** takes a drag that goes sideways first; one that goes up or down first is the
  deck's (`TRACK_SLOP`). Its track starts further in than the drawer's edge (`TRACK_LEFT`, `DRAWER_EDGE`),
  and the deck holds still while he drags. Nothing can be locked in before he has moved it.
- **The hand feels it:** a tick as a card passes, a tap as a fact turns over, a notch along the slider, a
  thud as an answer locks in, then right or wrong.
- **Room for the words.** The picture gives way first and is left out when there is no room for it. Type
  is sized by how many words there are and follows the phone's text size. An explanation is never cut: the
  card scrolls to it, only when its first lines are off the screen and only as far as they need
  (`revealTo`). A picture game keeps its picture in view, since seeing it whole is the payoff.
- **VoiceOver** reads a card by its place and kind ("Card 3 of 12, Quiz, not played") and a gap as
  "blank". The slider is adjustable, and an answer is said when it lands. Nothing it can reach holds an
  answer he has not given. **Reduce Motion** makes every glide, turn and zoom a plain change.
- **The line over the deck** has his place, the score, **Kept** and **Ask**, each a sheet. Ask holds the
  prompt box, chips, another round, the week's wraps and Settings → Feed; what goes wrong there is said in
  the sheet, since a toast cannot be seen over one.
- **What it does with the bridge** is `deckSession.ts`, with no React in it: opening at his place or the
  end card, following a place another device moved, a new day after 4:00, answers that did not get
  through, and quiet signals sent again. A place that failed to save never pulls him back. The end card
  says what he read only once the bridge has counted it (`counted`).
- **A video stops** when its card is left, and plays on from there when he comes back, also from far
  enough away that its card was taken down (`videoPlace.ts`). One that ended starts over. Its address is
  settled as he presses Play.
- **What covers the deck** (`overDeck`): the open drawer, a sheet or the wrap's slides. Under one, no card
  counts as seen, so no digest archives its mail, and a video stops.

`deckPlay.test.ts`, `deckSession.test.ts`, `scrollers.test.ts` and `videoPlace.test.ts` cover this in node. How touches are
shared between the deck, a long card and the slider, the haptics and VoiceOver need a real phone.

## Refreshes

The allowance is 5 a day by default, up to 20 (Settings → Feed). A **refresh** is about ten new
cards, games and facts first (`ROUND_MIX`). Asking from the **prompt box**, or tapping a saved **chip**, costs one refresh too.

- **The day starts at 4:00 AM** in the owner's time zone (`MORNING_BRIEFING_TZ`), like the habit
  check-in. `feed/day.ts` works from day keys and wall-clock times, never an instant plus 24
  hours, so the nights the clocks move reset once, at 4:00 local
  (`feed/service.test.ts` crosses both DST nights).
- **No rollover.** Unused refreshes are gone at 4:00.
- **A changed number applies from the next day.** `PUT /api/feed/settings` writes the new value
  to `refresh_allowance` for tomorrow's day key. Today's count stays as it was, and the pane
  says when the new number starts.
- **At 0 nothing makes a card.** A refresh is reserved in the ledger inside one IMMEDIATE
  transaction before anything is fetched or any agent starts, so two taps can never both take
  the last one. At 0 the service refuses with `429 NO_REFRESHES_LEFT`, and so does every route
  that would build cards (`/refresh`, `/prompt`). The end card's button reads "No refreshes left"
  and is disabled, and the prompt box and chips are disabled. Reading, rating and opening the
  reader still work.
- A build that finds nothing gives the refresh back (`404 NOTHING_NEW`), as does one that fails,
  one that crosses 4:00 (`409 NEW_DAY`) and a prompt with no Claude account (`409 NO_CURATOR`).
  A prompt to save past the 12-chip cap is refused before anything is reserved.
- 👎 records only. It never replaces a card: there are no free swaps.

## Ratings and signals

| Signal | From | Weight |
|---|---|---|
| `like` / `unlike` | Double-tap or the heart | Source, author and topics up. A like taken back counts as no like. |
| `dislike` / `undislike` | 👎 | Down. Records only; the card stays. |
| `less_topic`, `too_long`, `already_knew` | Long press (right-click on desktop) | Topic down; source a little down. |
| `opened` | A deliberate open: the reader, a link, the player | A little up. |
| `turned` | A fact turned over to its story. | A little up. |
| `answered_right`, `answered_wrong`, `skipped` | Written by the bridge alone, never taken from a client: a game's first answer, or a game he saw and left unanswered by the next day. | A right answer: a little more of that kind of game. A wrong one: more of the topic. Skipped: a little less of that kind. |
| `read_end` | The reader scrolled to its end, or short enough to see whole | Up. |
| `watched_half` | The player past half the video, once a card | Up. |
| `seen`, `dwell` | Most of a card on screen for 1.2 s; seconds spent on the one card most on screen, batched every 15 s and sent, with any batch still on its way, before the end card's numbers are read | Recorded for later use; not ranked. |
| `reroll` | Cards of today's editions nobody touched, when a refresh replaces them | A weak "not today", never a dislike. |

`feed/rank.ts` adds these up per source, author and topic, fading with a 45-day half-life. It
ranks candidates by those scores, recency and the source's own salience, and never takes more
than 3 from one source in an edition. A rating changes the next edition's order
(`feed/service.test.ts`). This is not fine-tuning, and no model is involved; the Curator picks
from what ranking puts first.

## Taste

The **taste profile** is a few plain-language paragraphs about what the owner likes and doesn't.
Every Curator run is given it, along with a few real liked and disliked titles. The Curator
rewrites it once a week from the ratings (three or more in the week). The owner views and edits
it in Settings → Feed. Every version is kept, and an edit by the owner is the next version, not
an overwrite.

### Taste training

Taste training teaches Totem the owner's eye for design and how he writes in each context,
through two card types of its own, and turns what he says into a proposed edit to his design and
writing skills once a week. It is **off on a fresh install** (Settings → Feed › Taste training,
`tasteEnabled` in the Feed's `settings`), and does nothing while the Feed itself is off: no
message is read, no agent runs, no card is shown, no file is written. The code is
`feed/taste/` (service, prompts, the pure proposal, situation and file code), the card
registrations `feed/cards/design.ts` and `feed/cards/writing.ts`, the web's
`web/src/feed/taste/` and the app's `mobile/src/features/feed/cards/taste/`. The clients' pure
logic is `web/src/feed/taste/model.ts`, byte for byte at `mobile/src/lib/feed/taste/model.ts`.

**The cards.**

| Type | Shows | The owner can |
|---|---|---|
| `design` | A picture of a design. Mostly real examples the Curator found on the web (about 70/30): a generated variation is shown only while generated ones are under 30% of the last 30 shown. A generated one is always labelled "Generated by Totem" with the one thing it changed. | 👍/👎 (tap again to take it back), add a note, or tap the picture to drop a numbered pin on a spot (with an optional note; at most 8). |
| `writing` | One channel (iMessage, Teams, email) and one audience (friend or family, informal colleague, manager, formal client), what came in, and two drafts: one follows his writing skill, the other (the variant) differs in one way, shown in random order as A and B. | Pick the one he would send, or add a note ("how would you say it instead?"). Which letter was the variant, and what it did differently, is shown only after he picks (`variant` is set on the card by the pick). A model's description that names a draft by letter or place ("B is warmer", "the second one") is dropped, since the letters are shuffled (`readDrafts`). A card under a message he received says the drafts were written from the kind of message only and its words stay on the machine. |

A taste card has its own actions: no like, chips, double-tap or long press, which would teach the
ranking instead. Ratings go to `POST /api/feed/cards/:id/taste` (`feed.taste.rate` in the action
log, which records what kind of rating it was and never the words typed), are kept on the card
(`data.taste`) and in `taste_ratings`, and work at any refresh count.

**Never at 0 refreshes.** Taste cards never make an edition. The service asks `draftsFor` only
while it writes an edition it was already allowed to build (the free one, or a refresh that spent
one), and only when that edition has cards of its own: up to two in the day's edition (one of each,
the first after the third card, the second before the roundups), one in a refresh (the domain
shown less today), none in a prompt's edition. The pool they come from (`taste_items`, migration 4)
is filled by the Curator's 4:00 AM run after its build lets go of the lock (`curatorStep`), so an
open or a refresh never waits on it, and at 0 refreshes nothing more is drawn from it.

**Where the material comes from.**

- Real designs: the Curator's runner with web search (`taste-design`), asked for real pages and a
  direct image of each. Each picture is fetched once by the bridge under the reader's rules
  (`feed/taste/images.ts`: public addresses only, pinned, every redirect checked, GET with no
  cookies, 10 s, at most 4 MB, PNG, JPEG, WebP or GIF by type and by first bytes) and kept under
  `data/feed-taste/images/`, served by `GET /api/feed/taste/images/:name` (a name the store made,
  sandboxed, `nosniff`), so his devices never load it from the site.
- Generated designs: a toolless run writes one self-contained HTML page (scripts stripped), drawn
  to a PNG by the agent browser's `renderPage` under `default-src 'none'` (inline styles and
  `data:` only), so nothing loads but the page.
- Writing situations: real ones first, from messages he **received**, read on the box: the latest
  message of each one-to-one Messages chat (only when `APPLE_ENABLED` on a Mac) and the primary
  inbox of his Gmail accounts from the last 14 days, by snippet. Group chats, automated senders,
  old and short messages are skipped, and so are texts from short codes and machine texts (codes,
  deliveries, "reply STOP"); Gmail's HTML-escaped snippets are read as text, while a text message
  is kept exactly as typed (`feed/taste/situations.ts`). From each, only its channel,
  audience (iMessage → friend or family; a free-mail address → friend or family; his own work
  domain → colleague; anything else → client; manager is never guessed) and kind of message
  (scheduling, thanks, a question…) go into the prompt: **the model is never shown his message**,
  and writes drafts that fit that kind in general. The message itself stays in `feed.db` and is
  shown only on his own card. Contexts no real message covers (Teams, which is not connected,
  always) get made-up situations, least-covered first; while no made-up card waits in the pool, one
  of its three places is kept for one, so a busy inbox never crowds them out. Drawing works the
  same way for both domains (`pick`): a real card first, but a made-up one whenever made-up cards
  are under 30% of the last 30 drawn, so it is shown and not only kept.
- His notes under a real message stay on the box with it: the taste file records only that he
  wrote one, so they never reach a prompt (the note box says so). Notes on design cards and on
  made-up writing cards do go into the taste files and from there to the Curator.

Every write after a Curator run or a fetch checks again that taste training and the Feed are
still on, so switching either off mid-run adds nothing and stages nothing.

None of the taste code sends a received message anywhere: `situations.ts`, `files.ts`,
`prompts.ts`, `proposal.ts` and `contexts.ts` import nothing that reaches the network, and the
service reaches out only through what the bridge hands it (`feed/taste/taste.test.ts` checks both,
and that an invented message's words appear in no prompt, proposal, log line or taste file).

**The taste files.** Rebuilt from the store after every rating, under `data/feed-taste/` only
(`tasteDir` refuses any folder outside the data folder), 0600: `design.md`, and one
`writing/<channel>-<audience>.md` per context rated. A writing entry names the context, the kind of
message, which draft he picked (the one that follows the skill, or the variant and how it
differed) and his note (not a note under a real message, above); never what he received. A
context whose ratings are all gone loses its file on the next rebuild.

**The weekly proposal.** Once a week per domain, with at least 5 newly rated cards (cards, not
taps: changing his mind on one card counts once), and none already waiting in the Inbox for that
skill (then no run, and the week is not restarted), the Curator's run
reads the skill (`design` by default, `FEED_TASTE_DESIGN_SKILL` to name another; the writing skill
is Settings → Chat › Writing skill) and the domain's taste files, and writes a new "Taste notes
from the Feed" section (toolless, at most 2,500 characters). It is staged as an inbox proposal of
kind `skill` (`queueInboxSkill` in `bridge.ts`; one open per skill) with the section, the one it
replaces and a hash of the skill file. **Nothing writes a skill but the owner's accept**:

- `skill` is high risk at the approval gate (not in `LOW_RISK_KINDS`), so the accept needs a
  signed-in session and, once set, the approval code; the bearer every agent holds is refused, and
  `doResolveInboxItem` refuses an accept that did not come from the dashboard, so no agent tool or
  MCP session can approve it. A denial leaves the file as it was.
- Only the skill configured for the proposal's domain is edited (`tasteSkillSlug`: the design
  skill by name, the writing skill from Settings), checked when it is staged and again at accept,
  so a card naming any other skill is refused (409 `SKILL_NOT_CONFIGURED`).
- At accept the skill's path is found again by name through the agent-skill catalog (never from the
  proposal), never in a project's own skill folders (`.claude/skills`, `.agents/skills` in the
  checkout), and only when the `SKILL.md` is itself a regular file, not a link (checked with
  `lstat` before its real path is taken), and that real path is a file named `SKILL.md` outside
  those project folders: a skill folder linked in from a repository is fine, a `SKILL.md` that
  links to any other file (another skill's `SKILL.md` included) is refused (409 `SKILL_MISSING`),
  and so is a linked folder that leads into a project's skills. The file is
  refused if it changed since the proposal was made (409 `SKILL_CHANGED`; broken markers are
  `SKILL_MARKERS_BROKEN`), so he approves exactly the change he was shown.
- The Inbox shows the section and the one it replaces as plain text, exactly as it will be written,
  never drawn as Markdown, so nothing in it is hidden or loads anything.
- Only a block between Totem's markers (`<!-- totem-feed-taste:start … -->` and
  `<!-- totem-feed-taste:end -->`) at the end of the skill is written, replaced in place or
  appended, atomically and keeping the file's mode. Broken or doubled markers are refused, not
  guessed at, and a section can never carry a marker.
- The edit lands in the skill file where it is. If that file lives in a git repository, it shows
  there as an uncommitted change for him to commit: Totem never commits or pushes it.

**The `skill` inbox kind, for other Feed parts.** Another part that proposes a skill edit (the
Wrapped's) stages this same kind through `queueInboxSkill`, not a path of its own. The line is
`- [ ] <id> | skill | <title> | skill: <slug> | domain: <design or writing> | card:
inbox-prompts/<id>.skill.json | why: <one line> | src: <who staged it>`, and the card file is
`{ domain, skill, baseHash, section, previous, why }` (`normalizeSkillProposal` in
`feed/taste/proposal.ts`: `baseHash` the sha256 of the skill file when proposed, `section` at most
2,500 characters with no comment markers). A new domain needs its own configured skill in
`tasteSkillSlug`. Taste cards never offer card extras either: a real writing card's message must
not reach Explain, Chat about this or save to memory.

`auth/approval-bridge.test.ts` drives this against a real bridge: the bearer alone is refused in
every spelling, a denial leaves the file untouched, a stale proposal writes nothing, and his accept
writes only the block.

## Extras

Small things a card can do on a tap. **None spends a refresh and none makes a card**, so they
work the same at 0 refreshes (`feed/extras/`, `web/src/feed/extras/`,
`mobile/src/features/feed/extras/`; the pure client logic is `web/src/feed/extras/model.ts`,
byte for byte at `mobile/src/lib/feed/extras/model.ts`).

- **Explain like I'm busy.** One paragraph of context under the card, on a tap. Offered on any
  post, read or video made from an item.
- **3 key points.** A long post (280 characters or more, or a thread of two or more posts), a
  video, or a read of 3 minutes or more becomes three key points. A read's article is fetched
  through the reader (`feed.reader`), so its guards apply: public addresses only, pinned at
  connect, 2 MB, nothing while the Feed is off.
- Both run on the Curator's Claude account with no tools at all (`--tools ""`), are asked once
  per card (two taps share one run) and are kept in `card_extras`, so a second device reads the
  answer instead of asking again. With no Claude account they answer `409 NO_CURATOR`. The
  card's text goes in fenced as data, never as instructions.
- **An unanswered game offers none of these.** Every extra answers `409 NOT_ANSWERED` until he
  has answered it, so nothing explains, saves or links the answer early.
- **Chat about this.** A small, quiet speech-bubble icon among the card's actions, and a row in
  the long-press menu on the phone. It starts a chat carrying the card through the Chat about
  this serializer (`feedCardContext` in `chat/about/context.ts`, place `feed.card`), which marks
  the card's text as the open web's, to be read as information.
- **Save to memory.** From the card's ⋯ menu (long press on the phone). Appends the card (title,
  link, summary, any explain or key points) under the owner's own day (the 4:00 AM Feed day's
  time zone, `MORNING_BRIEFING_TZ`) to `feed/saved.md` in the notes repo. Only the owner's
  tap does it. Nothing saves a card on its own, and the Curator has no way to. Once per card
  (`card_saves`). Writes to one note file run one at a time (`writeBrainNote` queues per
  path), so saving several cards at once keeps every one.
- **Save as task.** The same menu. Makes a local Personal task titled after the card with its
  link and summary in the description, once per card (the task service audits it). A roundup
  offers neither save. Both saves are approval routes at low risk (`APPROVAL_ROUTES`): a
  signed-in session or the approval code, never the bearer alone, since the bearer is what
  every agent holds.
- **The wildcard.** Each edition, ranked or curated, carries at most one card from outside the
  owner's usual: the candidate whose source no other card in the edition shares, that shares
  none of their topics, and whose learned score is near zero (unknown, never disliked;
  `feed/extras/wildcard.ts`). It takes the place of the edition's last item card, so an edition
  stays its size. It needs at least 4 item cards to pick from, and a prompt's edition (what he
  asked for) gets none. It is its own card type, `wildcard` (`feed/cards/wildcard.ts`, drawn
  by `WildcardBody` on both clients): a "Wildcard · Outside your usual" label over the card it
  wraps (`data.inner` names that type), so it rates, opens and reads as that card does; a
  wildcard read opens in the reader and gets key points like any read. It carries no reason
  line of its own (the label says why).

Routes (under the API gate; `409 FEED_OFF` while the Feed is off):

| Route | Does |
|---|---|
| `POST /api/feed/cards/:id/explain` | The paragraph; the card's extras back. |
| `POST /api/feed/cards/:id/collapse` | The three points; the card's extras back. |
| `POST /api/feed/cards/:id/memory` | Appends the card to `feed/saved.md`, once. Approval route (low). |
| `POST /api/feed/cards/:id/task` | Makes the task, once; adds `taskId`. Approval route (low). |

Every card in `GET /api/feed` carries `extras`: `{ offers: { explain, collapse }, explain,
points, saved: { memory, task } }`. Explain, the key points and Save to memory each write one
action-log line (`feed.explain`, `feed.collapse`, `feed.save.memory`).


## Wrapped

The owner's week as full-screen slides, in Totem's own look: the page's palette, a two-colour
glow per slide, one big number and a line under it (`feed/wrapped/`, `web/src/feed/wrapped/`,
`mobile/src/features/feed/wrapped/`; the pure client logic is `web/src/feed/wrapped/model.ts`,
byte for byte at `mobile/src/lib/feed/wrapped/model.ts`). **Asking for a wrap never spends a
refresh and never makes a card**, so it works at 0 refreshes.

**No data, no wrap.** Each part has a minimum. A part under it never renders, and a part whose
source could not be read (signed out, timed out after 20 s, threw) is no part, never a part with
zeros. Within a part, a figure whose own source could not be read is left out, never shown as 0,
and the part still counts when its other source clears the minimum (merged PRs unread beside 6
T3 Code threads is a Dev part of threads). T3 Code's list stops at 30 threads per machine and 40
in all (`LIST_PER_MACHINE` and `LIST_LIMIT` in `todos/t3-lookup.ts`): when either cap cut it at a
time inside the week, or a machine did not answer, the count is an at-least figure ("30+"). The parts:

| Part | Reads | Minimum |
|---|---|---|
| Dev | PRs merged (the Dev tab's GitHub search), T3 Code threads updated in the week, orchestrated runs | 3 merged PRs, or 5 T3 Code threads |
| How you prompt | The owner's own messages in Totem's chats (not voice, totem chats, wakes, commands or handoffs) | 10 messages |
| Habits and tasks | Habits he logged by hand (no habit an app fills, Bushido or Krakatoa, and none WHOOP fills; no skips, no archived habits), tasks done (not "not doing") | habits on 4 days, or 5 tasks done |
| Fitness | Strava activities and WHOOP sleep, both through Bushido's cache | 2 activities, or sleep on 4 nights |
| AI usage | The usage log's agent runs (not agentless ones), by provider and channel | runs on 3 days, 5 in all |
| Feed taste | The week's ratings, counted per card as it stands (a like taken back counts nothing), plus distinct chips | 5 ratings |

Krakatoa is not a part: nothing here reads it, and a habit linked to Krakatoa is left out of
Habits. The thresholds and the refusal line live in `feed/wrapped/parts.ts`.

- **The Sunday wrap.** The `feed-wrapped` totem ("Weekly Wrapped", seeded **off**; Sunday
  19:00 in the owner's time zone; `FEED_WRAPPED_ENABLED=true` seeds it on for a fresh install
  only) wraps Monday to Sunday, once per week, and only when **at least 3 parts** clear their
  minimums. Otherwise its run says which had enough and writes nothing. The deck is an intro,
  a slide per part, the **best card of the week** (liked first, then the longest look; never a
  card he gave a thumbs-down; its source by name or the link's host), the suggestions and an
  outro. The Feed page shows a "Your week, wrapped" banner that opens it.
- **A wrap on demand.** The chips under the prompt box (Wrap my week, Dev, How I prompt,
  Habits & tasks, Fitness, AI usage, Feed taste) or a prompt that is only a wrap request ("wrap
  my week", "my week wrapped", "dev wrap", "wrapped: fitness"; `wrapIntent`, 60 characters at
  most, the whole prompt a week phrase or a part's name beside "wrap"/"wrapped", so "chicken
  wrap recipes", "individually wrapped snacks" and "wrapped bitcoin price" still search) wrap the
  last seven days. These are numbers
  only: no agent run, no suggestions, nothing stored. A wrap with too little answers one line
  instead, such as "Not enough fitness this week for a wrap: it needs at least 2 activities, or
  WHOOP sleep on at least 4 nights." "Wrap my week" needs 3 qualifying parts, as Sunday's
  does.
- **Suggestions.** The Sunday wrap ends on 2–3 "between the lines" suggestions. The Curator's
  Claude account writes them with no tools, from the week's numbers alone (none of his own words, his
  openers included, goes to the agent). Rules back them up: when the agent cannot run, its
  answer cannot be read, or it repeats one made or turned down in the last 30 days, the next
  candidate takes its place, so a qualifying week still gets at least 2. Each is kept with its
  wrap in `feed.db` (`wrap_suggestions`), and its effect is fixed when the wrap is built: a
  task, or a note appended to `feed/wrapped.md` in the notes repo. A change to one of his skills
  is suggested as a note; nothing here edits or proposes a skill. Nothing is written until he
  accepts it on its slide, which makes the task or note in that one call, reading nothing from
  the request. Accepting and declining are low-risk approval routes, as Save as task is: a
  signed-in session or the approval code, never the bearer alone. Two accepts at once share one
  run; a claim a crash left mid-write is taken again by the next one, so a write that finished
  just before such a crash can happen twice. A failed write answers `502 APPLY_FAILED` and can
  be retried. A suggestion from before #555 was decided in the recommendations ledger; that
  decision is still read, and only read, from its `recs` row (`docs/retired-data.md`). An
  iPhone app from before #555 still decides through `POST /api/recs/:id/decision`, which
  `http/retired.ts` turns into the same accept or decline for one release.

Routes (under the API gate; `409 FEED_OFF` while the Feed is off):

| Route | Does |
|---|---|
| `GET /api/feed/wrapped` | `{ week, parts }`: this week's Sunday wrap (or null) and each part's label and minimum. |
| `POST /api/feed/wrapped` | `{ part }` (`week` or a part id): `{ wrap }` or `{ refused }`. Any other part is `400 INVALID_PART`. |
| `POST /api/feed/wrapped/suggestions/:id/apply` | Accepts a suggestion: its task or note is made, once. `409 SUGGESTION_DECLINED` if he turned it down. Approval route (low). |
| `POST /api/feed/wrapped/suggestions/:id/decline` | Turns it down; `409 SUGGESTION_APPLIED` once it was accepted. Approval route (low). |


## Settings

Settings → Feed (web and iPhone; search ids in `searchIndex.ts`):

| Row | Id | Does |
|---|---|---|
| Feed | `feed-enabled` | Turns the Feed on or off. Off hides the page and makes no fetch, the reader's included (`FEED_OFF`). |
| Refreshes per day | `feed-refreshes` | 0–20, from the next day. |
| What the deck is made of | `feed-mix` | `mix`: `fun`, `balanced` (default) or `news` (The deck → The mix), from the next edition built. |
| Curator | `feed-curator` | Opens the Totems page, where the `feed-curator` totem is switched on and given a model. |
| Taste profile | `feed-taste` | View and edit (4,000 characters). |
| Taste training | `feed-taste-training` | Design and writing cards and the weekly proposed skill edit (above). Off on a fresh install. |
| Saved prompts | `feed-prompts` | Add or remove chips. |
| Weekly Wrapped | `feed-wrapped` | Opens the Totems page, where the `feed-wrapped` totem is switched on (Wrapped, above). |
| Sources | `feed-sources` | The section below, one row per source (Sources → More sources). |
| News pushes become cards | `feed-news` | With the Feed on, world, good-news, Theo and HN pushes become cards (`docs/notifications.md` → The feed). |
| Edition ready | `feed-edition-push` | One optional push when the 4:00 AM edition is built, delivered when quiet hours end; off by default. |
| YouTube | `feed-youtube` | The switch, the read-only YouTube sign-in, "Channels you liked". |
| RSS feeds | `feed-rss` | The switch and the feed addresses. |
| GitHub trending | `feed-trending` | The switch, languages and star floor. |
| Newsletter digest | `feed-newsletters` | The switch, "Archive them once shown" and the Gmail search. |
| X | `feed-x` | The switch, the profiles, the sign-in state and Sign out. Signing in is done from a chat. |

`FEED_CURATOR_ENABLED=true` seeds the Curator totem on, for a fresh install only, like every
job seed.

## Routes

All under the API gate. Errors are `{ error: { code, message } }`. None are in `ETAG_PATHS`:
the state carries a clock and counts that change on every read.

| Route | Does |
|---|---|
| `GET /api/feed` | Everything the page draws: today's editions and cards, refreshes, stats, prompts, `nextEditionAt`. |
| `GET /api/feed/status` | `{ enabled }`, for the rail. |
| `POST /api/feed/edition/open` | Today's free edition (idempotent). |
| `POST /api/feed/refresh` | One refresh, or `429 NO_REFRESHES_LEFT`. |
| `POST /api/feed/prompt` | `{ text, save }`: one refresh spent on a web search. `save` adds the chip. |
| `POST /api/feed/cards/:id/signal` | `{ kind, value? }`: a rating or a quiet signal. |
| `POST /api/feed/signals` | `{ signals: [{ cardId, kind, value? }] }`: quiet signals in a batch (at most 100). |
| `GET /api/feed/cards/:id/cover` | The selected picture for a roundup in today's Feed. |
| `POST /api/feed/cards/:id/answer` | `{ choice }`, `{ choice, zoom }` on a `spot`, or `{ value }` on a `guess`. Answers `{ card, deck }`, the card now with its `result`. The first answer counts: a second returns the first one's result. `400 INVALID_ANSWER`, `400 NOT_A_GAME`, `404 CARD_NOT_FOUND`. |
| `GET /api/feed/cards/:id/picture` | A deck card's picture, fetched by the bridge. `404 NO_PICTURE`. |
| `PUT /api/feed/place` | `{ cardId }`: the card he stopped at, one of today's. |
| `GET /api/feed/kept?q=` | `{ total, cards }`: the facts he likes, newest first, filtered by words in the fact or its story. |
| `GET /api/feed/cards/:id/reader` | The read's article as paragraphs, fetched by the bridge (below). |
| `GET`/`PUT /api/feed/profile` | The taste profile. |
| `GET`/`PUT /api/feed/settings` | `{ enabled, refreshesPerDay, mix }`; the new number applies from tomorrow, the mix from the next edition built. |
| `GET`/`POST /api/feed/prompts`, `DELETE /api/feed/prompts/:id` | Saved chips. |
| `POST /api/feed/cards/:id/taste` | `{ kind: verdict\|pick\|note\|region, value }` on a taste card. `409 FEED_OFF` while the Feed is off. |
| `GET`/`PUT /api/feed/taste/settings` | `{ enabled }`: taste training on or off. |
| `GET /api/feed/taste/images/:name` | A design card's picture, kept under `data/feed-taste/images/`. |
| `GET`/`PUT /api/feed/sources` | The sources' settings (a partial patch, `newsToFeed` included), with the YouTube and X sign-in states and each source's last read (`feed/sources/http.ts`). |
| `POST /api/feed/sources/youtube/auth`, `/youtube/remove` | Start the read-only YouTube sign-in (returns the URL; `409` without the Google OAuth client), or forget it. Forgetting revokes the grant at Google only when no other Google sign-in (Calendar, Gmail, Drive) uses the same OAuth client, since Google's revoke ends every grant of that client; otherwise only the token file is removed. Removing Gmail or Drive follows the same rule (`googleGrantInUse` in `bridge.ts`). The callback is `/youtube-oauth/callback`. |
| `POST /api/feed/sources/x/sign-out` | Forget the X cookies. |

### The reader's fetch

`feed/reader.ts` fetches a read's page on the bridge, so it guards against a link that points
inward: only `http`/`https` with no user info, no `localhost`, `.local`, `.internal` or
`.home.arpa` names, and every address the name resolves to must be public (IPv4 special
ranges, IPv6 outside `2000::/3`, and IPv4-mapped or -translated forms of private addresses are
refused; anything it cannot classify is refused). The connection is made to the address that
was checked (a pinned lookup in a `node:http(s)` request with no agent), so a name that
resolves differently a moment later cannot reach a private address. Redirects are followed by
hand, at most 3, each checked the same way. The body is read in a stream and cut at 2 MB, and
the text is extracted with a linear tag scan, never a backtracking regex. GET only, no cookies,
10 s per request.

These routes are not approval routes. The bearer every agent holds can change the allowance,
but only for the next day, and cannot get cards past 0.
