# Analytics

The Analytics pages (`/analytics`, `web/src/analytics/`, the iPhone app's Analytics) draw
from logs and stores other parts of Totem write: chats, tool calls, tasks, habits, the Dev
tab's pull requests, quota readings, Money and Fleet. This page covers the one API every
section answers through, the reply rollup behind the chat figures, and what is kept past the
point where the source forgets.

The web page and the iPhone app read only the dated API below. App builds from before that read
the older routes (`/api/analytics/tools?days=`, `/api/assistant-usage`, `/api/productivity`,
`/api/dev/shipped?days=`), which answer as they always did.

## The page on the web

Six groups under one set of dates. A group with several pages lists them under its name, and opens
on the first.

| Group | Pages |
| --- | --- |
| **Overview** | what changed, and a line per section |
| **Work** | **Summary** (`/analytics/work`): when you work with agents, what shipped, task pace; **Activity**; **Development** |
| **AI** | **Summary** (`/analytics/agents`): chat cost at API prices, how long agents worked, which model gets which work, time lost to limits; **AI usage**; **T3 Code**; **MCP tools**; **CLIProxy**, once it is set up |
| **Health** | **Sleep** (`/analytics/sleep`); **Habits** |
| **Money** | spending by category and month (`/analytics/spending`) |
| **Machines** | the fleet's power and cost, connectors that failed (`/analytics/machines`) |

**Dates.** One control for every section: a day, a week, a month, 30 days, 90 days or any two
dates (400 days at most); back and forward by that length, never past today; Today to come
back; Compare on or off. A week is the last seven days, a month a calendar month. The address is the
only place they are kept: they hold from section to section and through a reload, and each entry of
the browser's history keeps its own, which Back and Forward read and never rewrite:

| Address | Shows |
| --- | --- |
| `/analytics/habits` | the last 30 days, compared with the 30 before |
| `?range=week&on=2026-06-03` | the week ending that day; without `on`, ending today |
| `?range=month&on=2026-04-30` | April |
| `?range=custom&from=2026-04-05&to=2026-04-20` | those days |
| `&compare=off` | nothing compared |

Anything else in the address reads as the last 30 days. A period that ends today is kept without a
date, so a saved link still ends today tomorrow. "Today" is the owner's, from the zone the bridge
last answered in.

**Overview** leads with what changed: the five largest moves against the days before, two from a
section at most and a total or one of its parts but not both, small counts and small moves left out,
each opening its section. Under it is a line per section. The list's height is kept free from the
start, so nothing moves when it fills. Only when every answer is in and none could be compared does
the list shrink to its one sentence, and it stays so while the next dates load; answers that can be
compared bring the height back. If no section loads, it stays as it was. GitHub allows 30 searches a minute and the Dev page needs
some of them, so what changed never includes or waits for Development, whose own line asks for the
chosen days alone and for 31 at most; past that it links to the section, which compares its own.

**CLIProxy** opens on History, the dated readings and limits. Live and forecast
(`/analytics/cliproxy#live`, where the old `/cliproxy` address leads) is the page described in
[CLIProxy](cliproxy.md), which has its own range, so the date control is not shown there. **AI usage**
is what Totem's chats used; what is left of each limit now is only in Settings → Usage, which it links to.

**Reports** (`reports/`). Each answers one question: its figures, one chart or table, then what they
cover and what they were compared with. A sentence of insight is printed only when the API sent one,
which carries its sample size. Several reports share a page through `Part`, which gives each the same
height whatever it holds and one of its own for a single day, set for each width at which its parts
stack (`--room` in `analytics.css`), so none moves while another loads or the dates are stepped
through. What is missing is said under the figures.

- **When you work with agents** averages each weekday and hour over the days of that kind recorded,
  and names the busiest hour with how many days it rests on. A single day is a plain count by hour.
- **What shipped** asks GitHub, so it is asked only on its own page and for 31 days at most without a
  press: longer needs **Read them**, or days already in hand. When GitHub does not answer, the tasks
  are still shown.
- **Chat cost** says how many replies had a price beside the total, and is at API prices, never money paid.
- **Which model gets which work** shades each project's own replies, so a small project reads as
  clearly as a large one.
- **Spending** is not asked for or drawn while balances are hidden, with Money's own switch
  (`web/src/finance/privacy.ts`): shares and changes give amounts away too. A month that a
  connection began or stopped in, or had already stopped by, says which one, and is never read as a cheap month.
- **Connectors that failed** keeps the calls agents made apart from Totem's own checks, each as failed
  out of made.

**States.** Every section goes through one component (`Panel` in `parts.tsx`), so each can be
loading, failed (with Try again), never recorded, not recorded in these days (with a button to days
that are), recorded with nothing in it, or partly recorded, which names the missing days. Days a source refused (the API's note says it "did not answer") say so with Try again, and such
an answer is asked for again the next time it is needed. When only the days before were refused, it says
that there is no comparison, or nothing when Compare is off. A change is shown only for a line the API
compared, and none while Compare is off, whatever answer is in hand. New dates that fail to load never leave the old
dates' figures under them; figures that could not be refreshed stay, and say so.

**Charts** hatch days that were not recorded and leave a day with nothing on it empty; today, still
running, is paler. Pointing at a chart or moving through it with the arrow keys reads out a day,
Escape clears it, and the button beside its title shows the same figures as a table.

**Speed.** The bridge answers one question at a time, so `limits`, the one that can take seconds, is asked
last and holds up nothing else. Answers are kept while the page is open: a minute for a range that
includes today, ten for one that is over.

Where things are, in `web/src/analytics/`:

- `range.ts`: presets, steps, labels, the address. `report.ts`: how a figure moved, what is missing,
  amounts in words, hues, axes. `summary.ts`: what the Overview says of each section and which changes
  lead it. `plot.ts`: which axis labels fit, the hours, runs of unrecorded days. `insights.ts`: the tool
  ranking. No DOM and nothing but each other, since the iPhone app takes them as they are.
- `useReport.ts`: asking, keeping and retrying. `Charts.tsx`, `parts.tsx`, `DateControl.tsx`: what is drawn.
- `reports/`: the reports above, a file per page, with `Part.tsx` and the arithmetic of the grids in
  `grids.ts` (pure).
- `sections/`: one file each. To add one, write it with `useReport` and `Panel`, list it in
  `sections/index.ts` under its group, add its id to `SUB_TABS` in `web/src/router.ts`, and give `testing.ts` an
  answer for its API section so the state and layout tests cover it. Then add it to the app (below).

## T3 Code usage

Open **Analytics → AI → T3 Code** (`/analytics/t3-code?range=90d`). Switch the chart between
cost and tokens. Under Breakdown, select Day and choose a date to see its models and totals.
The arrows step through earlier or later days. The API estimate is what the work would cost at API
rates. Subscription bills are separate. T3 can count CLI work started outside its app, including
Totem chats, so adding this figure to Chat cost would count some work twice.

To enable it, create `data/t3-usage.json` beside the bridge’s other data. For example,
`{"hosts":["local","workstation"]}` reads the bridge computer and one SSH alias. List only the
computers you trust, up to twelve. Remove the file to turn off reads. Totem reads the file on
each request. No other T3 connection or ongoing sync is required.

Each listed computer needs Node 22.18+ and a running T3 Code server on loopback with
`~/.local/bin/t3` installed. Remote hosts need a POSIX shell, Node on PATH (Homebrew and nvm
are also checked), and an SSH alias that the bridge service can use without prompts, with a
known host key. The bridge runs `analytics/t3-read.ts` on that computer over standard input.
The reader asks T3 for a one-minute `diagnostics:read` session, calls `server.getUsageSummary`
in the owner’s time zone, then revokes the session. Its credential stays on that computer.
The dashboard receives aggregate figures only. An unreachable host is flagged and the
bridge log names it. The CLI’s `t3 usage cost` uses UTC, so its daily boundary can differ.

History follows T3’s retention on each computer (92 days by default). The oldest partially
retained day is left out. Longer ranges show the available days, flagging unequal coverage.
The comparison needs the full period on every computer and leaves out today. An unpriced
record still contributes tokens. Cache savings can be partial. Distinct session counts come
from the selected period, never from adding days together. Shared sources are counted once
using T3’s directory and physical source identities. The bridge understands usage contracts 4–6.

## The page on the iPhone

Overview → Analytics (`mobile/src/features/analytics/`) has the same pages in the same groups, over the
same figures: the pure files above and `reports/grids.ts` are byte-for-byte copies in
`mobile/src/lib/analytics/`, and `analytics.test.ts` fails when one differs. What is drawn is native.

- **Dates.** ‹ and › step by the length chosen, a pull sideways on the page does the same (right for
  the days before), and the length's name opens the menu of lengths. Today and Compare sit beside them.
  The page's section and dates are its route's params, by the names the web address uses, so a dashboard
  link, a notification or `totem://analytics/sleep?range=week` opens the page on its dates.
  `/analytics/cliproxy#live` opens the app's CLIProxy page, and the same address without `#live` the history.
- **Detail** opens over the page: a tool, category, habit or repository in a sheet, and any chart's
  figures as a list. A chart says the day it is on above it; tap or press and drag to read another.
- **VoiceOver** reads a chart as one adjustable thing, swiped up and down through its days, each with
  every part by name. A row reads as one sentence: its name, figure, unit, change and details.
- **Large text.** Figures go one to a line and names wrap instead of being cut; at the accessibility
  sizes the dates scroll with the page. Nothing moves by itself, so Reduce Motion has nothing to turn off.
- **What the bridge has.** The app asks `GET /api/analytics/sections` when the page opens and offers only
  pages with a section to draw. A 404 there means a bridge from before the list: one dated question then
  tells whether it has the first 17 sections or none of them, and with none the page says that Totem is to be
  updated, with Try again. Only a 404, or the tools report as it was before the dates (`saysNone` in
  `catalog.ts`), says that something is not there. A bridge out of reach, or a lapsed Cloudflare Access
  sign-in (a 200 with its own page, read as `{}`), is a failed request: it hides nothing and is not kept. A
  report that answers 404 has failed too, and the app asks for the list again; only the list takes a page
  away. A link to a page the bridge lacks opens the first page and says so.
- **Room.** A report keeps the most height it has needed, so the ones under it stay put. On a single day it
  also starts with what a finished day takes (`day` on `Part`, `roomOf` in `shapes.ts`), since today is
  shorter and the page would move on the first step back.
- **Coming back** to the app asks again for the figures that are out of date: over a minute old with today
  in them, ten minutes otherwise.
- **Spending** is neither asked for nor drawn while Money's Hide balances is on, one setting for both
  (`mobile/src/features/finance/privacy.ts`).

Where things are: `catalog.ts` (the pages and what each needs), `dates.ts`, `reports.ts` (the answers in
hand), `words.ts` and `shapes.ts` are pure and tested; `page.ts` asks, `parts.tsx`, `Chart.tsx` and
`HourGrid.tsx` draw, and `pages/` holds the pages. A new section is added to `catalog.ts` and `pages/`; it stays
out of `FIRST_SECTIONS`, which is what bridges without the list have.

## The dated API

```
GET /api/analytics/<section>?from=YYYY-MM-DD&to=YYYY-MM-DD&compare=previous
GET /api/analytics/sections        → { "sections": ["tools", "activity", "…"] }
```

The second lists what this bridge can be asked for; an app newer than its bridge reads it to leave out the rest.

Behind the dashboard's sign-in, read-only. Every section answers in one shape:

```jsonc
{
  "range": { "from": "2026-06-04", "to": "2026-06-10", "days": 7, "tz": "America/New_York", "partial": true },
  "previous": { "from": "2026-05-28", "to": "2026-06-03", "basis": "same-time" },   // null: nothing fair to compare with
  "coverage": { "since": "2026-03-01", "until": null, "gaps": [{ "from": "2026-06-05", "to": "2026-06-05" }], "note": "…" },
  "dates": ["2026-06-04", "…"],
  "series": [{ "id": "replies", "label": "Replies", "unit": "replies", "values": [3, null, 0], "total": 3, "previousTotal": 9 }],
  "breakdowns": { "accounts": [{ "id": "…", "label": "…", "unit": "…", "total": 2, "previousTotal": 4 }] },
  "insights": [{ "id": "…", "text": "…", "n": 42 }]
}
```

- **Days** are day keys in the owner's time zone (`dates/day-keys.ts`), so a week the clocks
  change in has seven. The server knows only `from` and `to`; "last 30 days" is the client's.
- **Refused with a 400 and a reason:** a day that is not one, `from` after `to`, anything after
  today, more than 400 days, a `compare` other than `previous`. An unknown section is a 404.
- **`null` is not recorded, `0` is none.** A day before a line began, after its source was last
  heard from, or inside a gap is `null`, and a total with no recorded day is `null` too.
  `coverage` is the section's; a line that began later carries its own `since`.
- **`previous`** is the same number of days ending the day before `from`. It is left out when
  that reaches back before the data does, and a line's `previousTotal` is `null` when a day on
  either side was not recorded, since sums over different numbers of days say nothing.
- **Today is not over**, so a range ending today (`partial`) is never set against whole days.
  `basis: "same-time"` cuts the earlier period's last day at this time of day.
  `basis: "complete-days"`, for figures that belong to a day and not a moment (habits, spending,
  job totals, blocked time), leaves the last day out of both; the part of `total`
  that was compared is then `compared`. `basis: "full"` is a range that is over. A line compared
  another way than its section carries its own `basis`: habits in `activity` are `complete-days`,
  so today alone has nothing to be compared with.
- A tool or app that was renamed counts as one, under its name today; the logs keep the name of the day.
- An average is over what happened, not over daily averages. A median is a median.

### Sections

| Section | What it gives | Read from |
| --- | --- | --- |
| `tools` (`&scope=interactive`, `automation` or `all`) | Calls, failures, average time; per tool its hours and sources | the assistant log and `data/tool-usage.jsonl` |
| `activity` | Requests by who asked, background jobs as their own group, tasks, habits, events, terminal; hours | the assistant and activity logs, the task database, habits |
| `habits` | Habits done, daily habits kept, each habit with weekday against weekend, metrics | `data/habits.json` |
| `t3-code` | Tokens, sessions and API estimates by provider, day and model | T3 Code usage summaries |
| `ai-usage` | Replies and tokens per account and model | the reply rollup |
| `proxy` | Each login's highest quota reading per day | the kept history |
| `limits` | Limits reached, and hours with no login of a provider left | the kept history |
| `development`, `shipped` | Merged pull requests per repo; with tasks finished, time from opened to merged, and the list | GitHub, the task database |
| `work-pattern` | The owner's messages per day and place, chats written in, a weekday by hour grid | the reply rollup |
| `cost` | Cost at API prices per project, model and account; replies with no price counted apart | the reply rollup |
| `sleep` | Time asleep, bedtime, wake time, score, recovery; by weekday | the sleep habit |
| `tasks` | Added, finished, decided against, on time and late, days to finish, by folder; open now | the task database |
| `agent-time` | Minutes agents worked: chats, voice, background jobs | the reply rollup, the kept history |
| `models` | Replies, output speed and time to first word per model; which project uses which | the reply rollup |
| `connectors` | Calls and failures per app, and Totem's own checks of each source | the reply rollup, the kept history |
| `fleet-power` | Energy and its cost per machine | `data/fleet-history.json` |
| `spending` | Spending and money in, by category; months, net worth | Money |

What to know before showing one:

- **Cost** is what the replies would cost at API prices, never money spent: say so wherever it
  is shown. Only Claude and OpenCode report a price.
- **Shipped and development** ask GitHub in fixed fortnights, each remembered for a day once it
  is over (ten minutes while it runs), so a period and the one before it share answers. Days
  it refused to answer for are gaps in `development`. In `shipped`, which has tasks as well, they
  are `null` on the pull request lines only: tasks still count, and `coverage` is of both. GitHub
  allows 30 searches a minute, so a first request for more than about 90 to 180 days, with the
  period before it, can come back with days missing; a later one fills them in. Days are recorded
  from when the oldest merged pull request was opened, since search cannot sort by merge date.
  Between then and the first merge the zeros are real: nothing was merged yet.
- **Habits**: the share of daily habits kept is `null` for today until it is over. The hours of
  `work-pattern`'s weekday grid are averages, so they leave today out as well.
- **Fleet power**: the total is compared only when every machine read in either period was there from
  the start of the first and is still read; the other machines are compared on their own. An hour a
  machine was up with no power reading is not recorded. That includes the uptime Fleet credits it,
  up to 30 days back, from before it was first watched.
- **Tasks** come from the task database, since nothing writes tasks to the activity log any
  more. Deleted ones are not counted, and a repeating task's next round is not one added.
- **Limits**: blocked from the first reading at the cap until that window resets, over every
  login of a provider at once. A login that has gone silent counts as neither blocked nor free,
  and its own days after that are not recorded.
- **Spending** is compared only when every connection has data for both periods. `breakdowns.months`
  says which months are whole and which connections leave one short (`missing`, by id): those whose
  records begin after its first day in the range, or whose last read (`until`) comes before its
  last finished one. That holds for the month still running too, with nothing asked of Money's
  `stale`: a connection that works is read every six hours, so it always reaches yesterday, and one
  not read yet today leaves nothing short. A login is one of these connections only when some of its
  transactions are counted, so one with nothing but investments, transfers between accounts, pending
  rows or another currency leaves no month short. Its records begin with its first transaction of any
  kind but an investment, which comes from a feed of its own. An account that goes missing from a
  login still being read is not noticed. `breakdowns.netWorth` marks a day that leaned on an old
  balance.
- **Agent time** of a day can pass 24 hours: work side by side is added up. Totem runs posted
  in a chat are counted as the job they were.

### Insights

An insight is shown only with its sample size and only past a minimum: 30 days, and a tendency
stronger than chance (rank correlation, `insights.ts`). It says "tend to", never why. There is
one: weekdays with more chat messages and tasks finished. Training load against the next
morning's recovery waits for a daily strain read from Bushido, which does not exist yet.

### Adding a section

A function in `analytics/sections/`, listed in `sections/index.ts`. It gets the range and its
sources and adds what happened, day by day, to the lines of a report (`report.ts`), which works
out nulls, totals and the comparison. Anything only the bridge holds (names, a store with a lock
of its own) is handed over by `inputs` in `bridge.ts`.

### Where it runs

On one worker thread (`analytics/worker.ts`), started by the first thing to do. The bridge's side
(`index.ts`) hands over a question and sends the answer, so no request reads a log or a chat on
the bridge's own thread. The one worker takes questions in turn: 30 days of any section is about
a second at most, and `limits` over a year of readings and the year before, two million rows,
takes about eight.

## The reply rollup

Chats are one JSON file each, tens of megabytes together, too much to read for a chart.
`data/analytics-rollup.db` (`ANALYTICS_ROLLUP_DB` moves it; mode 0600, gitignored) holds a row per
reply: when, which account, model and computer, its figures, how long it took, and how many
calls it made to which app. For the owner's own messages it holds the time. No text, title,
path or tool input is kept.

- **Kept up as chats are saved.** A chat being written every few seconds while its reply streams
  is read at most every five. Every ten minutes, and before any section that needs it, files
  that changed since they were last read are caught up on, one at a time, so a crash or a restart
  misses nothing. Deleting the file is safe while the chats are still there: it is built again.
- **It never shrinks.** Ghost chats go at midnight and the Voice chat keeps 30 days; a day's
  totals must not change when they do. Rows are only ever added or updated, so a deleted chat's
  replies still count, under the project it was in. That part cannot be rebuilt.
- **Figures are kept as recorded** and put right as they are read (next section), so a better
  rule reaches old rows without a rebuild.
- A file SQLite cannot open is moved aside to `analytics-rollup.db.corrupt-<time>` and a new one
  built from the chats.

### What a reply cost

Claude Code reports `total_cost_usd` and `duration_api_ms` for the whole session, resumed runs
included. Totem used to save those as the reply's own, so a long chat's last reply seemed to cost
as much as everything before it, and tokens per second were divided by the whole session's time.
Now a reply is what the totals rose by, and a total lower than the one before starts again from
nothing (`chat/stats.ts`). Both are saved: `costUsd` and `apiMs` are the reply's, `costTotalUsd`
and `apiTotalMs` where the session stood.

Replies saved before that are put right whenever they are read, in the chat and here, per account
and computer; the chat's file is never rewritten for it. An old reply that was steered midway, or
woken by a sub-agent, saved several totals added up, so its figure can be too high:

- **The replies after it stand lower.** It is held to where the session stood next, and that
  reply, old or new, is measured from there. Together they come to what the session cost. How much
  of it belongs to which is not known: the later one gets nothing up to that point. A total lower
  even than the last figure before it that can be relied on is a session begun again, and counts
  whole.
- **The next one stands higher.** Nothing shows that the figure was too high, so the reply after it
  comes out too cheap and the old one too dear by as much. The sum is still right.
- **Nothing after it to hold it to**, because the chat ended there or its session began again: it
  stays as it was saved, too high.

A session replaced by another cannot always be told from one that went on. One that had already
cost more reads as the same session, so that reply comes out too cheap.

## The kept history

`analytics/history/` keeps the parts nothing else does in one SQLite file,
`data/analytics-history.db` (`ANALYTICS_HISTORY_DB` moves it; mode 0600, gitignored). It
stays on the machine: nothing pushes or sends it, no agent tool returns it, and the only
route that touches it adds a page open.

| Kept | From | Why it would be lost | Growth |
| --- | --- | --- | --- |
| Every CLIProxy quota reading: login, window, time, percent used, reset | the proxy's `/quota/history`, hourly | the proxy keeps 21 days | about 50 MB a year for five busy logins; never trimmed |
| Pages opened: time, page id, `web`, `desktop` or `app` | the dashboard and the iPhone app | recorded nowhere | the newest 200,000, under 10 MB |
| Each time an alarm rang, was snoozed or dismissed, rang on the backup, or was missed | the alarm engine's events | `data/home-alarms.json` holds each alarm's latest ring only | under 1 MB a year |
| Job runs per local day, job and outcome: count and total time | `data/job-runs.jsonl` | trimmed to its last 2,000 lines | under 1 MB a year |
| Source runs per local day and source: worked, failed, total time, rows | `data/source-runs.db` | kept 30 days | under 1 MB a year |

Net worth is kept by Money, in `data/finance.json`: see
[Money](finance.md#net-worth-history).

What each part means:

- **Quota.** One row per login, window and moment, as the proxy recorded it. The proxy is
  asked for the hours since the last answer plus one, so an outage of up to 21 days leaves
  no gap, and an empty history starts with all the proxy still has. A proxy that does not
  answer is asked again after ten minutes and named once in the log, not every time. An
  answer with no list of readings, or no login they could belong to, does not count as one:
  the next still asks for the hours since the last that did. Without
  CLIProxy, or with one that keeps no history, there is nothing to ask and nothing is logged.
- **Page opens.** A page counts when he lands on it or goes to it. Staying on it, a sheet
  over it, closing Settings back to it, a reload, an update putting the app back where it
  was, and a window nobody has looked at yet do not. Only the page's id is sent
  (`web/src/analytics/pages.ts`, copied byte for byte into the app): never a chat, a title,
  a search or an address. `POST /api/analytics/page-opens` refuses any other id.
- **Alarms.** Listening only: nothing here is asked whether, when or how an alarm rings. A
  snooze or dismiss announced twice (Totem sending it and Home Assistant confirming it, in
  either order) is kept once.
- **Daily totals** count a run on the owner's local day it started, so a night the clocks
  change has the runs of 23 or 25 hours. The first days are only what the logs still held.
- **Nothing recorded is not zero.** `coverage()` gives each part's first and last entry; a
  chart says "not recorded" outside them.

## How it is written

All of it happens on a worker thread (`worker.ts`), started by the first thing to keep. The
bridge's side (`index.ts`) hands work over and returns: no request waits for a write, and no
file is read or parsed on the bridge's thread, the proxy's megabytes of JSON included. The
job tick calls it every 30 seconds; it does something every five minutes (daily totals) and
every hour (quota). With `BRIDGE_NO_SCHEDULER=1` neither runs.

Every write is one transaction, and repeating one changes nothing: a reading is keyed by
its login, window and time (two that disagree keep the higher), and the place reached in a
log is saved with the totals it produced. So a bridge killed half way through loses that
write and does it again at the next start.

Damage found when the file is opened moves it aside, unchanged, to
`analytics-history.db.corrupt-<time>` (with its `-wal` and `-shm`, which can hold the last
writes), and a new one is started. Damage deeper in the file is not looked for: the writes
that meet it fail, each kind logged once as `analytics history: … not saved: …`, and the file
stays where it is. To start a new one, stop Totem and move all three files away yourself.

A chart over quota readings is worked out on the sections' worker (`sections/machines.ts`) and
sent as its totals: 400 days of them are about two million rows, far too much to copy to the
bridge's thread.

## Importing a saved history

The proxy's readings from before this history existed can be added from a saved answer of
`GET /api/cliproxy/history` (`{ "supported": true, "samples": [...] }`). On the machine
Totem runs on, from its checkout:

```sh
node analytics/history/cli.ts import /path/to/cliproxy-history.json          # dry run: counts only
node analytics/history/cli.ts import /path/to/cliproxy-history.json --apply  # saves them
node analytics/history/cli.ts status                                         # what is kept
```

It prints how many readings the file has, how many are new, and how many were already kept,
and never a login's name. Importing the same file again adds nothing. Totem can stay running.
It uses `data/analytics-history.db` in the checkout; if `.env` sets `ANALYTICS_HISTORY_DB`,
pass that path with `--db`. The dump holds account names: delete it once it is imported.

## Tests

`cd web && npx vitest run --config vitest.config.ts src/analytics` covers the dates (steps, month
ends, clock changes, the address), the wording of changes and gaps, and every section of the page in every state. `node --test
--test-name-pattern="Analytics section" scripts/web-layout.test.ts` draws each of them at 1180×820
with the chats panel open and fails on text that overlaps or is cut off, and on a report that needs
more than its room.

`node --test mobile/src/features/analytics/*.test.ts` covers the iPhone app below its screens: the
copies, which pages a bridge can fill (new, older, oldest, out of reach), dates in the route, the swipe,
answers kept and asked again, and what a figure or a chart's column says. Links are in
`shell/routes.test.ts` and `notifications/destination.test.ts` there.

`node --test analytics/*.test.ts` covers refused ranges, the weeks the clocks change, comparing
today fairly, null against 0, every section from small stores, an empty install, a store that
cannot be read, a cold build of the rollup with the bridge's thread left free, and the routes
against a real bridge. `chat/stats.test.ts` covers the corrected costs.

`node --test analytics/history/*.test.ts` covers a kill mid-write, a second import, a proxy
that is down, the nights the clocks change, trimmed and replaced logs, the bridge's thread
staying free, and the route against a real bridge. `web/src/pageOpens.test.tsx` covers what
counts as opening a page.
