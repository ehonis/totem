# Notifications — getting Totem onto your lock screen

Everything Totem interrupts you for: a reminder you set, a task due, the daily
digest, a story in the news, a job that broke. One queue, one ledger, one
place that says why something did or did not arrive.

## The one constraint everything else follows from

**iOS only delivers push to a web app that has been added to the Home Screen.**
Not to a Safari tab, on any iOS version. The APIs exist in a tab and subscribing
appears to work; nothing ever arrives.

So the first-time setup is, in order:

1. `node notify/cli.ts keys` on the box, paste the three lines into `.env`,
   restart the bridge (`npm run service:restart`).
2. On the phone, open `https://<your-host>` **in Safari**, tap Share →
   **Add to Home Screen**.
3. Open Totem **from the new icon**, go to Settings → Notifications, tap
   **Turn on**, and allow the permission prompt.
4. Tap **Send test** — from the phone or from your computer; it goes to every
   registered device either way.

Step 3 has one shot. iOS asks for notification permission once, and a refusal
sticks until the web app is removed from the Home Screen and re-added. The panel
says so rather than leaving you with a toggle that does nothing.

## The native iPhone app

The native app (Totem for iPhone, a separate Expo project) cannot use Web Push:
iOS delivers to an installed app only through Apple's push service, APNs. So the
notifier has a second transport, and nothing else changes. Every category, quiet
hour, plan and the bell are upstream of it, and the app gets exactly what the Home
Screen web app gets.

1. On developer.apple.com → Keys, create a key with **Apple Push Notifications
   service (APNs)** ticked (Sandbox & Production) and download the `.p8`.
2. Set `APNS_KEY_FILE` (or `APNS_KEY`), `APNS_KEY_ID`, `APNS_TEAM_ID` and
   `APNS_TOPIC` (the app's bundle id) in `.env`, and restart the bridge.
3. Open the app and allow notifications. It registers its device token with
   `POST /api/push/native`; it shows up in Settings → Notifications under its
   model ("iPhone 17 Pro").

`notify/apns.ts` signs an ES256 provider token with `node:crypto` and sends over
`node:http2`, no dependencies. A device stores its environment: TestFlight and App
Store builds use the production host, debug builds the sandbox, and a token sent to
the wrong one comes back `BadDeviceToken`. `410 Unregistered` (the app was deleted)
expires the device, the same as a removed Home Screen app.

### What a device is called, and when it has dropped

`notify/device-name.ts` names a device from what it sent when it registered: the app's model and
version, or the browser's user agent ("Mac", "Windows PC", with "Chrome" or "Home Screen" beside
it). A device from before the app sent its model keeps the name it registered with. Two that would
read the same are told apart by browser, then the day and time they were added
(`web/src/components/settings/pushDevices.ts`, byte for byte in the app). Nothing new is sent to
Apple, Google or Mozilla for this.

**Dropped** means the push service itself said the registration is gone: a 404 or 410, which for
APNs is `Unregistered`. Never merely quiet, and never one refused for another reason. Settings folds
the dropped ones into one row. Its Remove all asks first, says how many, and calls
`POST /api/push/devices/remove-dropped` with the ids it showed; the store removes only those of them
that are still dropped, so a phone that re-registered meanwhile stays. A friend's devices on a shared
habit are kept elsewhere (`data/habit-shares.json`) and never show here.

### Taking a chat's notification back

A chat notification (`chat.finished`, `chat.question`) is tagged `chat:<thread id>`.
Once that chat is read anywhere (a device reports it is looking at it through
`/api/chat/presence`, it is marked read, or it is deleted), the bridge calls
`notifier.dismiss(tag)`. APNs cannot delete a delivered notification, so that sends a
silent push (`apns-push-type: background`, priority 5, `{ aps: { content-available: 1 },
dismiss: [tag] }`) and the app's background task (`mobile/src/shell/pushDismiss.ts`)
takes the notification down. The notifier remembers in memory which tags reached a
phone, so the 20-second presence heartbeat sends nothing once one is cleared.

iOS throttles silent pushes and never wakes an app the owner swiped away, so the app
also sweeps whenever it comes to the front: a chat notification goes if its chat is
gone, or read with nothing running and no questions pending. That sweep also covers
what the bridge forgot across a restart. Web Push has no silent push (Safari revokes a
subscription that gets one), so Home Screen web app notifications are not taken back.

## What your ratings change

A thumb on a notification in the bell, and whether you open or ignore one, are appended to the
feedback log. `notify/weights.ts` turns the log into one weight per kind of fact, which
multiplies that kind's salience when the day is planned: it decides what makes the daily cap, not
what a notification says. A weight stays between 0.25× and 2×, so a kind can become rare but never
silent; it is exactly 1× until enough evidence has come in; and evidence fades with a 90-day
half-life. Pinned categories ignore weights altogether.

## Where things live

| Thing | Location |
|---|---|
| Slots, quiet hours, spacing, expiry (pure, tested) | `notify/schedule.ts` |
| The routing table — one row per category | `notify/categories.ts` |
| Ranking a day's facts into a plan | `notify/plan.ts` |
| The facts themselves | `notify/signals.ts` |
| Quota facts from the usage poller | `notify/usage.ts` |
| Turning a release into an inbox item you can fire off | `notify/updates.ts` |
| Is it still true, seconds before sending? | `notify/revalidate.ts` |
| Queue, devices, ledger, feedback log | `notify/store.ts` |
| RFC 8291 encryption + RFC 8292 VAPID, no dependencies | `notify/push.ts` |
| APNs for the native app (ES256 token, HTTP/2), no dependencies | `notify/apns.ts` |
| The single place a push goes out | `notify/notifier.ts` |
| The dedupe gate every push passes: same key, same story | `notify/dedupe.ts` |
| The receipt + answer summary for a phone request | `notify/shortcut.ts` |
| `/api/push*` routes | `notify/http.ts` (the bell's badge polls `GET /api/push/unread`, the ledger's count alone, every minute while the page shows: `web/src/useUnreadNotifications.ts`) |
| Service worker | `web/src/sw.ts`, built by `web/sw-build.ts` to `/sw.js` (tested in `web/src/sw.test.ts`) |
| Manifest + icons | `web/public/manifest.webmanifest`, `web/public/icons/` |
| Client subscription | `web/src/push.ts` |
| Settings panel | `web/src/components/NotificationsSettings.tsx` |
| Preview / key generation | `node notify/cli.ts preview` \| `facts` \| `keys` |
| Queue state | `data/notification-queue.json` (gitignored) |
| Devices | `data/push-subscriptions.json` (gitignored — **secret**) |
| The bell's record | `data/notification-ledger.json` (gitignored) |
| Feedback | `data/notification-feedback.jsonl` (gitignored, append-only) |
| What went out (for dedupe) and what was held back | `data/notification-dedupe.json` (gitignored) |
| Dedupe settings | `data/notification-dedupe-settings.json` (gitignored; Settings → Notifications › Duplicates) |

## One push per state, one per story — the dedupe gate

`notify/dedupe.ts`. `notifier.deliver` asks it first, so every path passes it:
the queue drain (digests, feed scan, quota nudges, Timex), a direct push (chat,
Shortcut, jobs, alerts, Fleet) and APNs and Web Push alike. The jobs
store's off-box webhook is skipped for anything it held back, and
`jobStore.notify` returns what the notifier did (`delivery`), which is how
`dev/alerts.ts` knows whether an alert was really delivered.

Two checks:

- **Same key.** A notification that names what it is about carries a
  `dedupeKey`; once sent, the key is remembered until `dedupeUntil` (a quota
  fact: the window's reset), or for `keyWindowHours` (a week) when it names no
  window. A notification with no key is keyed by its words only in a category
  that opts in with `textDedupe` (today only `job.failed`, inside its
  `dedupeWindowMinutes`): elsewhere the same words can be new news — a machine
  "stopped reporting" again after it was "back".
- **Same story**, in `storyCategories` (`news.model`, `news.big`, `news.creator`,
  `news.timex`, most urgent first; not releases, which share a releases page and
  differ only by version). Only a notification that names its story
  (`story: { title, url }`, set by the feed and the Timex watch) takes part. It is
  compared with the stories sent in `storyWindowHours` (48):
  - the same canonical link (tracking parameters, `www.`, `/amp`, fragments and
    trailing slashes stripped; a front page or releases page is no link) is the
    same story;
  - otherwise the headlines are taken apart (`readHeadline`): the lead model name
    and version (`GPT-6.1`, `Claude Opus 5.5`, `Gemini 4 Carbon`), the kind of
    event (launch, outage, delay, withdrawn, security including jailbreaks, legal)
    and the remaining stemmed words. Two stories when: the lead names or versions
    differ; the later headline adds a kind of event the earlier lacks (other than
    a launch: "GPT-6.1 release delayed" follows "GPT-6.1 released" but is news of
    its own) or the kinds differ outright; one sentence has a detail swapped ("in
    Europe" / "in Japan"); or they share only the name, maker and event while each
    adds details of its own ("to Plus users" / "to Enterprise customers"). Only the
    later story is ever held back, which is why the event check is one-sided.
    Otherwise a shared lead name scores 0.4 plus 0.6 × the share of the shorter
    headline's other words found in the longer; without one, the Jaccard overlap
    of the words. One story at `sameStoryScore` (0.6) with at least
    `minWordOverlap` (0.3) of the words shared; a name alone reaches only the
    borderline band (from `borderlineScore`, 0.4) and is sent;
  - a headline match only lets a story stand in for one in its own category or a
    less urgent one (the AI feed's copy covers the front page's, not the reverse).

  **Ask a model about close calls** (off by default) sends a borderline pair to
  the default account, but only on Claude or Codex (the backends that honour
  `readOnly`), never falling back to another, with the headlines fenced as data.
  It runs in the background: the queued entry is held a minute at a time and
  decides on a later drain, so the job tick never waits; a direct push does not
  ask. At most two checks wait at once. An error, a timeout (two minutes) or any
  answer but SAME or DIFFERENT sends.

What goes out is **reserved** when it is admitted and **committed** once the
notifier knows it reached the bell or a phone. A push that reached no device is
released, so a retry, or tomorrow's plan, is not called a repeat of something
that never arrived; a reservation a crash left unconfirmed lapses after five
minutes. The log keeps at most 2,000 sent records, oldest dropped first. A
queued entry retried after a failed send keeps one row in the bell.

A repeat is not pushed and not added to the bell: it is counted on the
notification it repeated (`similar`, the bell's "N similar held back"; a repeat
that arrives while the first is still going out is counted once it lands) and
logged with its reason and score. A queued one finishes as `suppressed`. Settings
→ Notifications › Duplicates shows the count for the last week and the latest
ones; `GET /api/push/dedupe` returns them with the settings, `POST` changes the
settings. Pinned categories (reminders, approvals, chat answers, birthdays) are
never held back. With the gate off, `sentKeys` is empty and the digest plans
everything.

`gate.addHold(fn)` is for keeping a *queued* notification waiting (away days):
`fn(entry, at)` returns nothing, `true` (try again in 15 minutes) or `{ until, tag? }`,
and the entry goes back to pending at `until` without spending an attempt; a `tag` is kept on
the entry as `heldBy`, and a tagged entry is never marked missed for being late. The first
time an entry is held, the drain asks `admit(item, { reserve: false })` (check only: no
reservation, no model check), so a repeat is suppressed before it waits rather than after
the earlier copy's window has run out. `claimDue` claims entries that were never held before
held ones, so a backlog coming due together never delays anything else. Pinned
categories are never held. Direct pushes do not consult holds.

Where the duplicates came from, before the gate:

- **Cursor (now Grok Build) usage, three times a day for eleven days.** The digest keyed a fact by
  "this subject, today", so a monthly window spent on the 23rd was new every
  morning, and each of the account's three meters was its own fact. A quota fact
  now names its window (`usage:<account>:spent:<window>`: the reset rounded to
  the nearest quarter hour, so a reset reported a few seconds either side of a
  whole hour or midnight is still one window),
  all of one account's meters spent until the same reset are one fact, and the
  gate keeps the key until the reset. "Running low" is said once per ten points
  (80%, then 90%); "going fast" and "going unused" once per window.
- **One Hacker News story, twice.** The AI source (150 points) and the front-page
  source (800) both watermark per source and key by the HN id, and the queue only
  collapsed a *pending* copy. A story that crossed the second floor hours or days
  later went out again. The gate remembers the key for a week.
- **One launch under two headlines.** A model release posted twice to HN (the
  announcement, then a benchmark post) has two ids and two links. The same-story
  check folds it.

## The test button is the real path

`POST /api/push/test` calls the same `notifier.deliver` the scheduled drain
calls. There is no demo path. A test that reaches the phone proves the digest
will too, which is the entire reason it was built that way.

## The phone's two pushes around a Shortcut request

`notify/shortcut.ts`, wired into `handleAskText` in `bridge.ts`. A request from
the iOS Shortcut is the one front door with no screen: the popup appears when the
answer does — thirty seconds to two minutes of nothing on a real request — and
it's gone the moment it's dismissed. So the phone gets two:

| | When | What it says | AI |
|---|---|---|---|
| `shortcut.received` | Before the agent starts | "Totem got it" + what you asked, flattened to one line | **None** |
| `shortcut.answered` | After the reply | A one- or two-sentence summary, linked to the transcript thread | Haiku |

**The receipt carries no AI, deliberately.** Its whole job is to land in the
second the request does — "it's running, put the phone away" — and a model can
only add latency to that plus the chance of it saying something other than what
was asked. It is sent, not awaited: a receipt that delays the work it announces
is worse than no receipt.

**The summary is the opposite case.** A full `http` answer is paragraphs of plain
text, and a lock screen truncates it mid-sentence — so something has to choose
the sentence. That's the whole reason this exists, and it's the one place a model
is involved. The prompt is the editable `shortcut-summary` skill; the wording
rules (title is a label, body is the content) are the same ones in
`notify/text.ts`.

The summariser is **not** `runAgent`, and that is not an oversight:

- `runAgent` resolves the configured default provider and model, and an id
  outside the catalog is quietly replaced by Opus, and a summary should never
  depend on what the owner's default happens to be.
- It renders Totem's persona and the memory/inbox rules in front of the prompt
  and hands the model the whole toolbox. The last thing a summariser should be
  able to do is *act* on what it's summarising.

So it spawns `claude -p --model claude-haiku-5-5 --effort low` directly, with `--strict-mcp-config`,
`--no-session-persistence`, `--setting-sources user` and the write tools denied,
from `$HOME` rather than the repo — everything else is cold-start latency it
doesn't need. Same bargain as the digest's wording call: if it fails, times out,
or comes back unparseable, **the answer's own opening ships instead** and the
notification still goes out. A title over 32 characters is dropped for the
generic label rather than truncated, because the phone cuts the end and the end
is the point.

Neither push replaces the Shortcut's own reply. The popup still returns the full
text, and the transcript still lands in a temporary web chat — which is what the
answer notification deep-links to.

`SHORTCUT_NOTIFY=false` turns both off; Settings → Notifications can too, per
category. Both categories override quiet hours and are pinned: he is standing
there holding the phone, so a receipt that waits until 07:00 is not a receipt.

## The feed — news, releases, people

`notify/feed.ts`. Everything else here reads the owner's own data, where a fact is
true or it is not. A feed is an unbounded stream of things that are all true and
mostly uninteresting, so the design is mostly restraint:

- **A watermark per source.** Something is news the first time it is seen and
  never again. **The first scan of a source says nothing** — it records a
  baseline. Announcing the version he has been running for a week, the first time
  the feature runs, is how it loses credibility on day one.
- **A points floor**, not a relevance guess. Hacker News with no floor is a
  firehose; with one it is a front page.
- **A cap per scan.** Forty new items produce one notification about forty
  things, not forty notifications.
- **No AI in the loop.** A model asked "is this big?" says yes, because that
  sounds more helpful. Points, version numbers and keyword matches do not
  flatter anyone.

Shipped sources, all public and unauthenticated — an API key is a thing that
expires silently, and silence is this feature's failure mode:

| Source | What it watches |
|---|---|
| `t3-code` | npm `t3` stable tag. The nightly moves most days and is noise by design. |
| `claude-code` | npm `@anthropic-ai/claude-code` stable tag |
| `theo` | Theo's YouTube Atom feed |
| `ai-models` | Hacker News ≥150 points, filtered on model/lab keywords |
| `hn-big` | Hacker News ≥800 points, unfiltered |
| `world` | AP, Reuters and BBC World — three headlines at 07:15 and 18:00 |
| `good` | Good News Network, Positive News, Reasons to be Cheerful — two at 12:30 |

Feed items go **straight to the queue**, not into the day's plan: a model release
at 2pm is stale by the evening digest. Quiet hours still apply through the
category, so nothing here arrives at 3am. The last two are the exception — see
below.

### With the Feed on, news becomes cards

When the Feed is on (`docs/feed.md`), the news here stops queueing and arrives as cards in the
next edition instead: the world and good-news roundups, Theo, the AI-model news and the big
Hacker News stories (`NEWS_TO_FEED_CATEGORIES` in `notify/feed.ts`). `routeFeedFacts` splits a
scan's facts after it is read, so the watermarks still advance and turning the Feed off later
never pushes a backlog. What the owner acts on stays a push: release proposals (anything with
`release`), CI, quota and every other category. With the Feed off, every push goes out exactly
as before.

It is one switch, Settings → Feed › Sources › News pushes become cards (`newsToFeed` in
feed.db's settings, `feed/sources/config.ts`). The default is recorded once, the first time this
code boots (`ensureNewsDecision`): on, so turning the Feed on moves the news; but an install
whose Feed was **already on** at that boot keeps its pushes until the owner flips the switch,
since it never chose the move. The owner's choice replaces that record.

The Feed's only push is optional and off by default: **Edition ready** (`feed.edition`, passive,
held while away, deferred through quiet hours), one when the 4:00 AM edition is built, sent
through `notifier.deliver` like everything else, keyed per day (`feed:edition:<day>`). The
queue's drain sends whatever is due and does not judge quiet hours, so the push is dated to
their end when it is queued (`notify/feed-edition.ts`): built at 4:00, it arrives at 7:00.

### The two roundups — world news and good news

The rules above are sized for something that happens a few times a week. World
news happens continuously, and a story-by-story stream of it is the one thing
this was asked never to be: *"nothing too complicated as I don't want it to ruin
my day, but I want to know what is happening in the world."* So a source can set
`bundle: n` and `deliverSlots`, and then it behaves completely differently — it
collects quietly all day and lands as **one notification at a fixed hour**, n
headlines in the body:

| | Hour | What lands |
|---|---|---|
| `news.world` | 07:15 and 18:00 | Three headlines, one per desk, each credited |
| `news.good` | 12:30 | Two stories, uncredited |

Three pushes a day, each bounded and predictable, each independently switchable
off. The rest of the design follows from that:

- **Wire services, because "unbiased" is not something a source can be.** AP and
  Reuters sell the same copy to outlets across the whole political spectrum,
  which is a commercial reason to report what happened rather than what to think
  about it. Neither publishes a public RSS feed any more — AP's 403s and Reuters
  retired its own in 2020 — and both still syndicate through Google News, so
  those two are search queries rather than URLs. BBC World is the third because
  it is a real feed, it is not American, and a story all three carry is a story.
- **One story per desk, in turn.** The first live roundup was three Reuters
  headlines: Google News stamps a wire firehose fresher than the BBC's feed, so a
  straight newest-first sort hands the whole bundle to whoever publishes fastest,
  which quietly undoes the reason three of them are being read.
- **The same event from three desks is one headline.** Word overlap, not a model
  — "is this the same story?" is exactly the question an AI answers agreeably,
  and a wrong yes silently deletes a real headline. `sameStory` is strict for
  that reason: three shared significant words *and* half the shorter headline.
- **A later scan rewrites the waiting roundup rather than stacking a second.**
  The bundle is keyed on the hour it is for, so the 09:00 scan replaces the
  07:00 scan's entry — which is why an undelivered bundle's stories stay
  **un-watermarked**. Watermarking them at scan time is the bug this design is
  shaped around: the replacement would silently drop every headline the earlier
  scan had found. Once the hour passes, they become history and can never come
  back.
- **No "…and 26 more."** The burst rule for an unbundled source exists to say
  "you are missing things", which is right about a release. Said about the world
  it is a number he cannot act on attached to the exact feeling this feature was
  asked not to give him. Three headlines and a tap through to the wire is the
  whole promise.
- **A failed scan delays a roundup, it does not lose one.** The 07:00 scan is
  the only one that can build the 07:15 bundle, so a network blip costs the
  morning roundup — but the stories it would have carried are still unseen and
  still inside the source's own age window, so they turn up in the 18:00 one.
- **A bigger watermark.** Eight scans a day across three fast feeds evicts a
  story from the standard 200-id history while it is still sitting on the wire,
  and it comes back as news. `world` keeps 800.
- **Good news is its own push, deliberately.** Stapled to the bottom of a world
  bundle it is a story nobody reads, and one that could not be turned off
  separately would be advertising. The three sources are solutions-and-progress
  desks rather than the viral-animal genre — they report things that actually
  happened, which is the only reason they sit beside the wire services.

### A release you can actually act on

`notify/updates.ts`. "Claude Code 2.1.275 is out" names a version and leaves the
work to later, which usually means never. So for the two tools this box runs, a
release it is **behind** stages a confirm-only `command` proposal in the inbox —
the update command, screened and explained — and the push deep-links straight to
it at `/inbox#P12`. The card opens with its details already showing, because the
point of the link is to read what will run before saying yes.

| Source | What the box is asked | What accepting runs |
|---|---|---|
| `claude-code` | `claude --version` | `claude update` |
| `t3-code` | `activeVersion` in `~/.t3/runtime/service-state.json` | `npx -y t3@latest service update` |

Three rules keep this honest:

- **The box is asked what it is running.** npm's `latest` tag is not what is
  installed. Claude Code here is the **native installer** under
  `~/.local/share/claude`, not a global npm package — `npm i -g` would leave two
  copies and a symlink pointing at the old one. The old feed line "you were on
  2.1.273" actually meant *the version npm published before this one*, which is a
  different fact that read exactly like this one.
- **The channel is respected.** `t3 service update` writes the same
  `t3code.service` unit whichever channel it runs from, so pointing the stable tag
  at a nightly install is a silent channel swap, not an update. A prerelease build
  raises no proposal at all (and closes one staged before the switch).
- **The proposal closes itself when it stops being worth having.** Every scan
  reconciles, not just the ones that find a release: update Claude Code from a
  terminal and the open proposal is resolved on the next pass. A newer release
  supersedes a proposal targeting an older one rather than stacking a second.

If the installed version cannot be read, nothing is staged and the notification
is the plain release line — "I could not check" is never treated as "you are up
to date".

## Quota — what the subscriptions are doing

`notify/usage.ts`, fed by the ai-usage poller's last snapshot (no network call:
the collection runs on every drain tick to revalidate). Four facts, three
categories:

| Fact | When | Category |
|---|---|---|
| `usage.low` | a window past `NOTIFY_USAGE_LOW_PCT` (default 80%) | `usage.limit` |
| `usage.spent` | a window at 99%+ — work on that provider is blocked | `usage.blocked` |
| `usage.burning` | spending ≥1.6× an even pace, with time left to act on it | `usage.limit` |
| `usage.idle` | a long window about to roll over mostly unspent | `usage.idle` |

**Only windows measured in days may say anything but "spent."** A five-hour
window at 82%, planned at 12:30 and delivered at 15:30, is a sentence about a
window that has already reset — see the revalidation rules above. A five-hour
window that is *spent* stays spent until it refills, so that one is allowed, and
it expires at `resetsAt` rather than at midnight.

`usage.burning` ignores the first tenth of any window: one busy hour on a Monday
is a 10× ratio and means nothing. `usage.idle` is `suppress` in quiet hours and
unpinned — "you are not using what you pay for" is the most reasonable thing here
to get tired of hearing.

### About X

There is no X source for pushes, and that is not an oversight. X has no free API and no
reliable public feed; the usual workarounds (Nitter instances, RSS bridges) get blocked and
then fail silently, which is the one failure mode this feature cannot afford. Theo's YouTube
feed is the honest proxy here. The Feed has an X source of its own, read slowly with the
owner's sign-in through the read-only X reader (`docs/feed.md` → More sources); it makes
cards, never pushes.

## Gotchas

- **Rotating `VAPID_PRIVATE_KEY` silently kills every subscription.** Every
  device must re-subscribe. Nothing errors; notifications just stop.
- **`aud` is the endpoint's origin, not the endpoint.** The most common VAPID
  rejection, and the push services' error text never says so. `audienceFor()`
  handles it; don't hand-build the JWT.
- **A push that shows no notification can cost you the subscription.** iOS
  revokes subscriptions that receive pushes silently, which is why `sw.js` calls
  `showNotification` on every path including a malformed payload.
- **404/410 from the push service means the web app was removed from the Home
  Screen.** The device is marked `expired` and stays in Settings, folded under
  "dropped devices", rather than being deleted, so "why did I stop getting these" has an
  answer until the owner removes it.
- **Cloudflare Access gates the origin, not the push.** Delivery goes from the
  bridge to Apple and never touches the tunnel. Access only matters when a
  notification is *tapped* and the app opens — an expired Access session shows a
  login instead of the deep link.
- **`/api/push/rotate` is mounted before the auth gate**, because a service
  worker has no bearer token. It authorises itself by naming an endpoint the
  server already knows. Don't move it behind `authorized()` — subscription
  rotation will start failing silently, which looks exactly like nothing.
- **The `Topic` header must be ≤32 URL-safe-base64 characters** (RFC 8030 §5.4).
  Apple answers `400 BadWebPushTopic` and drops the push entirely. Totem's dedupe
  keys are neither short nor legal, so `normalizeTopic()` hashes them. This bit in
  production: the test button sends no topic, so it worked while every *scheduled*
  push failed.
- **Only 429 and 5xx are retried.** Any other 4xx is this server's bug and will
  fail identically next time; "no devices" and "no VAPID keys" are not transient
  either. All of them fail the entry on the first attempt so the error reaches the
  logs instead of being retried three times.
- **The service worker caches nothing, deliberately.** Totem is a live dashboard
  behind an authenticated API; an offline copy would be a stale, confusing
  version of a personal assistant.
- **Algolia has no boolean `OR`.** `query=Claude OR Anthropic OR OpenAI` matches
  none of them and returns whatever it thinks is close — in testing, an OCR post
  and a YC launch. Fetch wide on the points floor and filter on keywords in
  `readSource`, which is what `match` does.
- **A queue entry must carry its `subject`.** A resolver looks the
  thing up by it at delivery. The goals resolver (goals are gone since #555) once
  looked up `undefined`, found no goal, and reported it *finished* — a
  congratulation for something sitting at 73%.
- **A fact key with a number in it and no identity beside it goes silent, not
  stale-proof.** That is the old behaviour: any change dropped the notification.
  If you add a collector, give every fact both keys.
- **The service worker is served at `/sw.js`, unhashed, always.** `web/sw-build.ts`
  strips `web/src/sw.ts`'s types and writes it there on its own, never through the
  app's bundle: a bundled or hashed worker cannot claim the scope it needs, and a
  renamed one leaves every registered worker on the old file.
- **A fact that stays true for days needs its own `dedupeKey`.** The derived key
  ends in the plan date, so without one the same fact is new every morning. Give
  it the window it is about and a `dedupeUntil`, as `notify/usage.ts` does.
- **Never send a push around `notifier.deliver`.** It is where the dedupe gate
  runs; a second path is a second place repeats get through.

## Scheduled notifications

Two seed jobs, editable and deletable in Totems like any other:

| Job | Default | What it does |
|---|---|---|
| `daily-digest` | 07:15 | Collects the day's facts, words them, and schedules them across the day |
| `evening-digest` | 20:30 | Re-plans what is left of tonight, superseding the morning's undelivered entries |

Both off until `DIGEST_ENABLED=true`. Neither sends anything: they build a plan,
and the queue drain — on the job engine's existing 30-second tick, so there is no
second scheduler — sends each entry at its own time.

**Every run re-plans the whole day.** A digest collects the facts afresh, ranks
them, and replaces every *undelivered* planned entry for that day, whichever run
planned it. So the evening run is not an addition to the morning's plan, it is a
correction of it: a fact that stopped being true simply does not come back, and a
new one slots in. Three rules keep that from turning into repetition:

- **Already delivered today is never re-planned.** The evening run sees the same
  birthday the morning run sent and skips it.
- **The cap is a budget for the day, not per run.** Four sent this morning means
  the evening run plans nothing.
- **Ad-hoc reminders are never touched.** They carry no plan date, so re-planning
  cannot cancel the thing you asked to be reminded about.

### Nothing goes out of date

**Every entry is re-checked seconds before it goes out** (`notify/revalidate.ts`),
because a plan built at 07:15 fires all day and the ride may have happened at
13:00. Four verdicts:

| Verdict | What it means | What is sent |
|---|---|---|
| `fresh` | still true, numbers and all | what was planned, in Totem's voice |
| `changed` | same fact, different numbers | the collector's **current** sentence |
| `resolved` | it stopped being true because he did it | the other copy — "3 tasks due" becomes "Everything due today is done." |
| `stale` | it stopped being true, and there is nothing nice to say | nothing |

`changed` is the one that earns the file. A real goal notification (since removed) read *"50 Miles
Biked — at 73%, 3 days left"*, planned at 07:15 for 18:00, after a ride that had
already taken it past 73%. So a fact now carries **two** revalidation keys:

- **`identity`** — which notification this is (`metric:<habitId>:<date>`). No numbers.
- **`factKey`** — what was true when it was planned (the same with its reading on the end).

Identity matches and the fact key doesn't → the fact moved, so it is re-rendered
from the fresh collector output and sent with the number it has *now*. Identity
gone entirely → the resolver decides between `resolved` and `stale`.

Two consequences worth knowing:

- **A re-rendered entry loses its AI wording.** The rewrite was written at plan
  time against the old figure and cannot be trusted to describe the new one, and
  the model is deliberately not on the delivery path. Flat and correct beats
  fluent and wrong.
- **The queue row is updated to what was actually sent**, not what was planned.
  A queue that still says 73% after sending 91% is the thing that made this look
  broken in the first place.

The same rule shapes what is allowed to be *raised* at all: **only raise a nudge
whose truth outlives the gap between planning it and delivering it.** That is why
`notify/usage.ts` will not schedule "your 5-hour window is at 82%" — by the time
it lands, that window has reset.

**Habits get no completion nudges.** There is no "streak ends tonight", "one more
to finish" or "short this week": a habit can be logged for any past day, so a
deadline on it is invented urgency. `habitFacts` is gone, the revalidator has no
`habits` resolver (so nothing turns into "Streak intact" or "Done for the week"),
and the drain finishes any such entry still queued as `stale` before sending
(`isRetiredNudge` in `notify/notifier.ts`), whether it was filed under
`habit.slipping` or `goal.nearcomplete`. The same check drops anything Goals, the
voice journal or recommendations had queued before #555 removed them. Metric trends on a habit ("Under goal",
`metricFacts`, category `goal.slipping`, whose id dates from Goals) still go out; they report a run of days, not a deadline.

**Nudges wait out an away day.** Each category's `away` column says whether a queued
one is sent (`'send'`) or held (`'hold'`) on a day inside one of the owner's away spans
(`docs/away.md`); an entry queued with `quietHours: 'override'` is always sent. The away
hold is one `gate.addHold` (`createAwayHold` in `away/hold.ts`): a held entry goes back to
pending until the next local morning, tagged `heldBy: 'away'`, and is asked again then, so it
goes out the first morning the owner is back. A tagged entry skips the missed-delivery cutoff
(an outage at 07:00 must not lose the backlog); nudges about their own day still lapse on
their `expiresAt`. On the way back the drain drops only older copies of the same
notification among tagged entries (`releasedAfterAway`): older digests of a slot and exact
`dedupeKey` repeats, so a week away is one evening digest and every distinct nudge. Reminders, calendar alerts, approvals, chat
answers, birthdays, job failures, outside alerts and a machine going offline are `'send'`.
Direct pushes (a chat finishing, a Shortcut answer, a job failure) never pass through the
queue and are not held.

Anything that cannot be verified is still treated as stale, including a collector
that throws: a notification that could not be checked is exactly the one not
worth the trust it spends.

The AI has one job — wording — and it runs at *plan* time, hours before anything
is due, on a 90-second budget (`DIGEST_AI_BUDGET_MS`). If it fails, times out, or
drops a fact, the collectors' own wording ships instead. Facts are never invented
and never lost: `keepsFacts()` requires every number and name in the template to
survive the rewrite, per line.
