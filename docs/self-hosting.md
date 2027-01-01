# Self-hosting

How a Totem install is put together once it is past the quick start in the README: sign-in,
where settings live, the ways to run it, and what to back up.

## Sign-in

Totem has exactly one account, the owner. Three things can get a request in, checked in this
order (`auth/owner.ts`):

1. **The bearer secret.** `Authorization: Bearer <BRIDGE_SECRET>`. Used by machine callers:
   the iOS Shortcut, the MCP gateway, sibling apps. Empty `BRIDGE_SECRET` disables it.
2. **A session cookie.** Set by the setup page or the sign-in page. Signed with a key kept in
   `data/auth.json`, httpOnly, `SameSite=Lax`, `Secure` when the request arrived over https
   (directly or with `X-Forwarded-Proto: https`), valid for 30 days. Changing the password
   signs out every other session.
3. **Proxy mode.** With `TOTEM_AUTH=proxy`, every request is trusted, because an auth proxy in
   front (Cloudflare Access, oauth2-proxy, Tailscale Serve with identity) has already decided.
   There is no setup page and no password. Only use it when nothing can reach `BRIDGE_PORT`
   without passing through that proxy; anything that can reach the port directly is the owner.

The inbound MCP server (`POST /mcp`) does not use cookies or proxy mode. It accepts the bearer
secret or a Cloudflare Access JWT (`ACCESS_TEAM_DOMAIN`, `ACCESS_MCP_AUD`,
`ACCESS_ALLOWED_EMAIL`); see [totem-mcp-server.md](totem-mcp-server.md).

### First run

With no owner and `TOTEM_AUTH` not set to `proxy`, the server prints a setup link containing a
random token. The token lives only in memory: it works once, and a restart prints a new one.
`/setup` without it shows instructions instead of a form. The password is stored as a scrypt
hash in `data/auth.json` (mode 0600). `AUTH_FILE` moves that file.

To reset a forgotten password, stop the server, delete `data/auth.json`, and start it again; a
new setup link is printed. Sessions signed with the old key stop working.

Only a missing `data/auth.json` means there is no owner. One that is there but cannot be read
(wrong permissions, a failing disk, damaged JSON) prints no setup link: password sign-in answers
503, nothing is written over the file, and the log says why. Fix the permissions or restore the
file, and the next request reads it again.

### Existing installs that used only BRIDGE_SECRET

A browser that saved the bridge secret before sign-in existed keeps working: the dashboard
still sends it as a bearer header. The sign-in page also has a "Use the bridge secret instead"
link. The setup link is printed on start until an owner exists, and is harmless to ignore.
Approving is the exception: the bearer secret alone approves nothing (next section).

## The approval code

Every agent CLI runs as the same user as Totem, so it can read `.env` and with it
`BRIDGE_SECRET`. The approval code is a second credential that a caller holding only the
bearer secret does not have. It stops an agent following an injected instruction from
approving its own proposal with one `curl`. **It does not stop an agent that can write
`data/` or the checkout**: see "What remains open" below.

- **What it guards.** The routes in `auth/approval-routes.ts`:
  - accepting, denying or saving as a draft an Inbox proposal (`POST /api/inbox/resolve`);
  - activating an MCP approval session (`/api/approvals/approve`);
  - sending from the Messages tab (`/api/apple/send`, `/api/apple/send-file`) and reacting to a
    message there (`/api/apple/chats/<id>/react`), sending a read receipt
    (`/api/apple/chats/<id>/read-receipt`), and setting reactions up
    (`/api/apple/reactions/setup`, low risk: a signed-in session is enough);
  - accepting a totem change proposed in chat (`/api/totems/proposal`);
  - showing a held proposal after all (`/api/inbox/release`);
  - approving or declining a tool call a Claude chat run is waiting on
    (`/api/chat/approvals`), so the run cannot answer its own request with the bearer;
  - providing or declining [private input](chat.md#private-input) for a live chat
    (`/api/chat/secrets`). A signed-in session or the approval code can answer locally.
    Chats on another computer also use the higher-risk check.
  - accepting or declining a Weekly Wrapped suggestion
    (`/api/feed/wrapped/suggestions/<id>/apply`, `/decline`, and the older app's
    `/api/recs/<id>/decision`), so an agent cannot accept its own;
  - adding, changing or removing an away span (`POST /api/away`, `PATCH`/`DELETE
    /api/away/<id>`): an away day holds back nudges, and agents only propose spans.

  A path is normalised first: repeated slashes, a trailing slash and `.`/`..` segments all
  reach the same gate.
- **What each needs.** The bearer secret alone is refused on all of them, always.
  - **High risk** needs the code once one is set: sending an email or message, running a
    command, opening a prompt, filing a GitHub issue,
    activating an MCP session, and any kind the table does not know.
  - **Low risk** needs only a signed-in session (or proxy mode): a local task, a calendar
    event, a totem's own instructions, a chat's tool approval, a Weekly Wrapped suggestion,
    the owner's own away-span edits, any denial. Accepting an agent's `away`
    proposal is high risk: it is an inference, and it holds back nudges. An agent can make the same
    changes directly through its tools, so a code there would protect nothing.
  - A request carrying the code passes with either the session or the bearer, which is how
    the iPhone app approves.
  - In proxy mode, anything that reaches the port counts as signed in, local agents
    included. There the code is the only thing between an agent and a high-risk approval, so
    set one.
- **Setting it.**
  - In Settings → Security → Approval code, after re-entering the password.
  - Or with `npm run approval-code` in a terminal on the server. The CLI refuses to run
    without a terminal on both ends, and asks for the owner password whenever an owner
    exists. It finds its files from the checkout's `.env` (`AUTH_FILE`,
    `APPROVAL_CODE_FILE`, the way `npm start` does) or the defaults, never from the caller's
    environment, so neither `TOTEM_AUTH` nor an `AUTH_FILE` pointed elsewhere changes whether
    it asks. It skips the password only on an install with no owner that the bridge itself
    recorded as running behind an auth proxy. A bridge whose paths are set only in a
    systemd unit or docker compose needs them in `.env` too for the CLI to find them.
  - A code set by the CLI is loaded at Totem's next start. Until then the running bridge sees
    a file it did not write and treats it as tampering (below), so restart it.

  The code is 20 random characters (`XXXXX-XXXXX-XXXXX-XXXXX`), shown once. Each device keeps
  its own copy: localStorage in a browser, the keychain on the iPhone (bound to the server it
  was entered for). Signing out of a device forgets it there, and setting a new code retires
  the old one everywhere.
- **What is stored, in two places.** Only a salted HMAC-SHA256 of the code is kept (a
  32-byte random salt per code), in `data/approval-code.json` (0600, `APPROVAL_CODE_FILE`).
  The code is 100 random bits, so a deliberately slow hash such as scrypt, which a
  password needs, would protect nothing more and only make a flood of wrong codes
  costly to check. A record from a build before this (scrypt) is accepted on its first
  correct code and rewritten. That file also holds the install
  decision and the date it was armed. `data/auth.json` (`approvalCode`) keeps a second copy
  of both, plus the hash record's id.
- **Missing.** Once a code has been set, a missing or emptied hash file refuses every
  high-risk approval until a new code is set. Deleting the file never turns the check off.
- **Unreadable.** When either file is there but cannot be read, high-risk approvals are refused
  and neither file is written. Totem tries again on the next check, so fixing the file is enough.
  A `data/approval-code.json` that reads but is damaged counts as missing: it holds nothing but
  the code's hash, so set a new code, or restore the file and restart.
- **Tampered.** The record Totem set is held in memory and compared with the file on every
  check, and the two copies are compared at every start. On any difference (the hash
  replaced with someone else's code while Totem runs, a hash file Totem did not write, or
  one copy saying `existing` while the other says `fresh`), every high-risk approval is
  refused, the owner is notified, and an `approval.code.tampered` line goes in the action
  log. This lasts until the owner sets a new code. An edit to the copy in `auth.json` alone
  changes nothing the running bridge uses, so it is put back and reported. The record id is
  an unkeyed hash, not a signature: **a consistent rewrite of both files followed by a
  restart is not detected** (see "What remains open").
- **Wrong codes.**
  - A wrong code is refused (403) and counted, per client and per credential: a signed-in
    session and the bearer secret have separate counts.
  - Past 5 in 15 minutes from one client, or 20 in total, a wrong code gets 429 instead.
  - **A correct code is always checked and always accepted**, from any client: the phone
    behind a local tunnel shares an agent's address and credential, so nothing an agent
    does to "its" count may refuse the owner's code. Checking a code takes microseconds and
    nothing waits in line, so a flood of wrong codes, however large, cannot delay or refuse
    a correct one.
  - The client is the socket address. `X-Forwarded-For`/`CF-Connecting-IP` count only with
    `TOTEM_TRUST_PROXY=true`, because an agent on this machine also reaches the port from
    loopback and could otherwise invent a new client per request.
- **Install states.** Decided once at first boot and recorded in both places:
  - **`fresh`** (state `unset` until a code is set): high-risk approvals wait for a code, and
    the Inbox shows a banner saying so.
  - **`existing`** (state `legacy`): any install with data from before the approval code. A
    signed-in session keeps approving until a code is set, and the owner is notified once
    that this is the weak state. The iPhone app needs the code even then, because it signs in
    with the bearer secret.

  Once a code is set it is enforced, and the state is `armed`.
- **MCP approval sessions.** Their 6-digit one-time code travels in a notification, and the
  notification ledger is a file under `data/` that agents can read. So outside `legacy` the
  6-digit code is neither shown, sent nor accepted. The owner approves the session in
  Settings → Activity, which needs the approval code.

### What remains open

The code closes Totem's own approval routes to a caller holding only `BRIDGE_SECRET`. An
agent running as the same user can still do all of these:

- **Tamper with `data/`.** It can replace the hash, edit the latch or delete both copies.
  Replacing or editing one copy is detected and refuses approvals, as described above. Two
  things are **not** detected: deleting both files and forging the rest, and rewriting
  `data/approval-code.json` with a hash of its own code plus a matching `recordId` in
  `data/auth.json`, then restarting Totem. After that restart the agent's code is armed and
  the owner's is not, with no notice. Both copies, and the id that ties them, are files the
  agents' user can write, so nothing kept there can tell them apart from the owner's own.
- **Forge a session cookie** from the signing key in `data/auth.json`. That is enough for
  low-risk approvals, and on a `legacy` install for all of them.
- **Edit the code that checks**: `bridge.ts`, `auth/`, or the built dashboard in
  `web/dist`.
- **Create or edit a job or totem** with an arbitrary prompt (`POST`/`PATCH /api/jobs`), and
  run it.
- **Use the web terminal** (`TERMINAL_ENABLED=true`), whose WebSocket checks the bearer and
  an `Origin` header the caller chooses.
- **Use the stored tokens directly**: Gmail and Drive in `data/*-tokens.json`, and
  Messages through `osascript`. The same goes for the Totem Tapback helper (`apple/tapback-helper/`): node is allowed to
  drive it, so an agent's shell can send a tapback without the approval code, as it can already
  send a message through Messages. The helper only reacts to a chat's newest message.
- **Read the code from a browser profile** on a machine the agents share: localStorage is a
  file in that profile.

The only hard boundary is running Totem's data under a different OS user than the agents.

### Proposals the Inbox refuses, holds or marks uncertain

- **One reading.** A proposal's staged file is read once, through the same reader its accept
  uses. That one reading is previewed, screened, fingerprinted and, on accept, sent or run.
  Scripts anywhere under the notes repo count, not just `inbox-prompts/`. The dashboard sends
  back a digest of the proposal it displayed, and if the file changed since, the accept is
  refused ("this proposal changed since you saw it").
- **Hidden characters.** A proposal is refused if any field it shows or sends (title,
  subject, body, recipient names, the quoted message, prompt, command, labels) holds any of:
  - a direction control: overrides and isolates (U+202A–U+202E, U+2066–U+2069), and marks
    (U+061C, U+200E/F) outside right-to-left text;
  - a tag character (U+E0000–U+E007F);
  - a zero-width character (U+200B–U+200D, U+2060–U+2064, U+FEFF);
  - a soft hyphen (U+00AD);
  - a variation selector (U+FE00–U+FE0F, U+E0100–U+E01EF);
  - any other invisible formatting character (all of `\p{Cf}`), interlinear annotation
    marks (U+FFF9–U+FFFB), musical formatting (U+1D173–U+1D17A), the Mongolian vowel
    separator (U+180E);
  - a character that draws as nothing: Hangul fillers (U+115F, U+1160, U+3164, U+FFA0),
    the combining grapheme joiner (U+034F), line and paragraph separators (U+2028/2029).

  Allowed where they are ordinary writing: direction marks and the zero-width non-joiner in
  right-to-left text, joiners and presentation selectors inside an emoji (❤️, 👨‍👩‍👧), and
  the three recommended subdivision flags (England, Scotland, Wales: 🏴 + `gbeng`/`gbsct`/
  `gbwls` + the cancel tag). Any other run of tags after 🏴 is refused: it is invisible text a
  model reads. Staging such a proposal is refused. If one reaches the inbox another way, its
  card says why and an accept gets 422 with a logged refusal.
- **Unreadable.** A proposal whose staged file could not be read when it was listed (missing,
  malformed, an account removed) shows the reason on its card, and Accept is disabled.
  Accepting it anyway is refused (409); the bridge never reads the file a second time to
  send or run what the owner did not see. Denying it still works.
- **Old clients.** An accept that carries no digest (an app or page from before this check)
  is refused with "update the app"; an accept of a proposal that is no longer open is a 409.
- **Held.** A proposal identical to one the owner denied from the dashboard in the last 7 days
  is held. "Identical" means the same kind, destination and payload, with case and whitespace
  folded. A held proposal:
  - sits under "Held" with a note naming the earlier denial, and is left out of the badge;
  - is reported to the agent that staged it;
  - refuses every accept, including through an MCP session, until the owner chooses "Show
    anyway" (`/api/inbox/release`, which needs a signed-in session or the code).

  Denials made through an MCP session do not hold anything. They are kept in
  `data/approval-denials.json`.
- **Uncertain.** Each accepted action is recorded in `data/approval-inflight.json` before it
  starts. It ends as `uncertain` ("check before retrying"), never failed and never left open,
  in two cases:
  - **A restart cut it off.** This is settled at the next start, before the port opens, and
    each entry is cleared only after its inbox line is stamped. A new accept of a proposal
    still being settled is refused.
  - **The send failed after the request may already have gone out** (Gmail, Messages,
    Calendar, a GitHub issue).

  Either way the action log gets an `uncertain` entry, and after a restart the owner is
  notified.

## Settings: dashboard or environment

Most configuration can be entered in the dashboard. Each value is stored in a file under
`data/` with mode 0600, and a value set in the real environment (`.env`, the systemd unit,
docker compose) always wins and is shown as read-only.

| Setting | Where in the UI | Stored in |
|---|---|---|
| Owner password | setup page, Settings -> Security | `data/auth.json` |
| Approval code | Settings -> Security, or `npm run approval-code` | hash in `data/approval-code.json` |
| Default AI provider and model, accounts | Settings -> Providers | `data/provider-config.json` |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CURSOR_API_KEY` | Settings -> Providers › API keys | `data/ai-settings.json` |
| `PUBLIC_URL`, `GOOGLE_PUBLIC_REDIRECT`; task sheet ID/tab/assignees/title/account/folder; CLIProxy | Settings -> General; Settings -> Tasks; Settings -> Providers | `data/integrations.json` |
| `HA_URL`, `HA_TOKEN`, `HOME_SATELLITE_ENTITY`, `HOME_SPEAKER_ENTITY` | Settings -> Connections › Home Assistant | `data/home-tokens.json` (never put into the bridge's environment; docs/home.md) |
| Task folders | A task's pane or card; a sheet row's pane or card | `data/todos.db` (`folder_id`); `data/task-folders.json` for sheet rows |
| MCP servers | Settings -> Connections | `data/mcp-manifest.json` |
| Connection icons | Settings -> Connections, a row's Icon | `data/connection-icons.json` (`CONNECTION_ICONS_FILE`); pictures are chat uploads |
| Which folder each task is filed under | Chats panel -> Tasks | `data/task-folders.json` (`TASK_FOLDERS_FILE`) |
| Scheduled jobs | Totems | `data/jobs.json` |
| Prompt skills | Settings -> Skills | `data/skills/` |

Two exceptions to "env wins": `AGENT_BACKEND` and `AGENT_MODEL` are first-run defaults for the
provider config, and the `*_ENABLED` / `*_TIME` job variables seed `data/jobs.json` once. After
that the saved values rule, so a deploy never overrides a choice made in the UI.

API keys entered in Settings -> Providers are placed in the bridge's environment, which every agent CLI
it spawns inherits. They are never sent back to the browser, and the web terminal does not see
them.

### Optional pieces, all off by default

- Scheduled jobs: every job is created disabled except the two local task-board housekeeping
  jobs, which only apply archive and retention preferences you set.
- The web terminal: `TERMINAL_ENABLED=true`, and `node-pty` must have built (it needs a C++
  toolchain; `pnpm install` continues without it).
- Dictation in chat: run `scripts/install-whisper.sh`.
- Web push: generate VAPID keys with `node notify/cli.ts keys`.

`OWNER_NAME` sets how prompts and greetings refer to you; without it they say "the owner".

### Spanish practice minutes

To accept completed sessions from Habla, set `SPANISH_PRACTICE_TOKEN` to a fresh random
secret on the bridge and give it only to the practice server. Restart the bridge. An
empty token or one equal to `BRIDGE_SECRET` disables this route. Set `SPANISH_HABIT_ID`
if your Spanish habit's id differs from `spanish`. Choose an active, hand-logged habit
without active sub-habits and with a metric in `min`, `mins`, `minute` or `minutes`.
Use the same owner timezone on both servers (`MORNING_BRIEFING_TZ` on Totem).
Give the practice server a private bridge URL it can reach. If you use an auth
proxy, check that the request reaches this route with its bearer header intact.
The local agent CLI needs `BRIDGE_SECRET`. The practice endpoint works with just
its dedicated credential. Keep the bridge secret on the Totem side.

Send `POST /api/habits/spanish/practice` with `Authorization: Bearer <token>` and
`Content-Type: application/json`. A finalized session sends exactly three fields.

```json
{"sessionId":"practice-01","date":"2026-03-08","minutes":5}
```

Use a unique, case-sensitive session ID of 1–128 characters. Start with an ASCII
letter or digit. The rest can also include dots, colons, underscores and hyphens.
Send the local date the session started and 1–15 whole active minutes. Skip
zero-minute sessions and those already logged by hand. Totem adds to the day's
metric value and preserves the count, note and other readings. A new entry starts
with count zero. The ordinary habit editor still sets an absolute value.
The web and iPhone day editors send changed readings and count deltas. Update the
bridge first, then load the updated clients and reopen older sheets before
enabling sync. An older editor can still submit a stale total when saving a note.

Each browser tab or running app sends its habit writes one at a time: a sheet's
save, a quick check from a row, a habit edit, a reorder or a delete waits for the
write before it to be answered. So a later write never commits before an earlier
one, and every reply carries all the writes sent before it. A read that overlaps
one of the client's own writes, or that a newer read has already answered, is
shown but never becomes the baseline for the next sheet. Habit reads are never
shared between callers, so each keeps its own place in that order. The iPhone app forgets its stored copies of the habit windows when a
write is sent and again when it is answered. A read already out at that moment
neither stores its answer nor falls back to the older copy, and an answer to an
older request never replaces a newer one in its stored copies (so a later 304
answers the copy it confirmed).

If Save day loses its reply, retry in the same browser tab or running app.
Reopening the day from Habits or Overview restores the submitted draft. Both
screens share the original baseline and `editId` (1–128 ASCII letters, digits
or hyphens). The retry resends the lost request byte for byte under that ID,
then sends anything typed since (a changed note, another step) as a new edit
with a new ID. A lost save left closed is resent the same way before the next
write from that client, so a quick check from a row never overtakes it. Saving
a sheet that changes nothing sends nothing. A matching count alone cannot tell
you which edit went through. If you quit the app, reload the page, sign out or
switch devices, check the day on the bridge before repeating a step. Do the
same for any client that omits the edit ID.

A client resends a lost save only to a bridge that keeps receipts: the habits
payload says so with `dayEdits: 1`, and every screen reads it before a sheet
opens. A sheet saved before any answer from the bridge (the iPhone app at launch,
on its stored copy) reads it first. What counts is the newest answer from the bridge: a write's reply, or a
read that none of the client's own writes overlapped and no newer read had
already answered. A copy the iPhone app answered from its storage never counts.
When that answer does not say so (an older bridge, mid-upgrade or after a
rollback), a lost save is not resent, whether by a retry or before the next
write; the next save of that day reads the day first, as after a lost quick
check. A client cannot know that a bridge was rolled back until it hears from
the rolled-back bridge, so a lost save can still be resent once to a bridge
that changed in between (see downgrading below).

A reply that never comes is given up after 60 seconds and treated as lost, so
the writes queued behind it go on. The request may still reach the bridge
later. Until it settles, for at most five more minutes, every sheet reads its
day before sending. A refresh in that time shows the bridge's day and says
whether it keeps receipts, but it does not become the next sheet's baseline. A
sheet may therefore still open on the day before the timeout; its save reads the
day, says "This day changed" if it moved, and reopening shows it. Once the request
settles, the next save reads its day again, and a day read that was already out
when it settled is read once more. A step that lands after such a read has
finished, or more than five minutes after its timeout (a connection that stalls
for minutes), can still be counted under a correction made meanwhile, so after a
timed-out quick check, look at the day before adding the step again.
A lost connection, a timeout, HTTP 401, 403, 408, 425, 429 and any 5xx may have
landed: the save is kept and resent first. If the bridge answers that resend
with a 5xx every time, every later habit write from that tab or app waits behind
it and fails too, until the page is reloaded or the app relaunched (which drops
the save: check the day afterwards). A 401 usually signs the tab or app out,
because most screens clear the saved secret on one, and that drops kept saves
like any sign-out. Any other 4xx is a refusal for good (400 bad input, 404 a
habit that no longer exists, 409 an ID already used with another body or a
habit made again): the save is dropped, the sheet opens on the bridge's day, and
later writes go on. After a 409, or when the client itself finds the habit made
again, the screen reads the habits again so a reopened sheet opens on the
replacement; the refused save is never retried.
Signing out or switching account mid-save sends nothing more from the old
account, and the new one starts from its own habits.

A quick check whose reply is lost carries no edit ID. After one, and for a sheet
that opened while a write was still out or that another write overtook, the
sheet reads the bridge before it sends. If the day no longer reads as it did
when the sheet opened, nothing is sent and the sheet says "This day changed.
Reopen it to see the latest." Reopening shows the bridge's day and keeps the
note and readings you typed, but not the count step, which is never added on
top of the new count. Deleting a habit drops its unconfirmed edit once the
delete is answered (a delete that fails keeps it). Any read that shows the
habit gone or recreated under the same id, a 40-day Overview window included,
drops it too. A sheet that is open while another device deletes the habit, or
deletes it and makes one with the same name, saves nothing once this client has
read that change, and asks you to reopen; a resend checks the habit the same
way. Before this client reads the change, the bridge checks instead: a sheet's
save names the creation time of the habit it opened on (`habitCreatedAt` on
`POST /api/habits/log`), and a bridge holding a different habit under that id
refuses it with a 409, binding no edit ID. A matching retry of an edit that was
already saved still answers as before. A bridge from before this check ignores
the field, so after a downgrade only the client's own reads protect the sheet.
Callers that name no creation time (Krakatoa, Bushido, agents, a quick check)
write as they always did. A habit saved
before creation times were recorded, or with a blank one, reads as created at
the epoch, the same on every read, and a blank creation time named on a day edit
is read the same way. A screen still showing the habit from before it was made
again cannot open over an unsent edit for the replacement: its sheet saves
nothing, the edit is kept, and the screen reads the habits again.

A sheet opened on a stored copy (the iPhone app shows its last copy at launch,
before the bridge answers) reads the bridge once before its first save, only to
learn whether it keeps receipts, so a save whose reply is then lost is resent
under its ID. If that read fails, nothing is sent and the draft waits for the next
save. It does not compare the day: a step is added to whatever the bridge holds,
as a sheet opened on the bridge's answer does, so nothing is lost, but if another
device changed the day meanwhile the sheet showed an older count than the one it
ends on. Steps from other writers between opening and saving are kept on purpose.

`POST /api/habits/log` stores the ID and request digest in `dayEditReceipts`
alongside the change, even with practice off. An identical retry returns the
latest habits. A failed write leaves the ID available. HTTP 409 means the ID
was used with a different body. The current editors never send one; a client
from before this release could, and then the day must be refreshed and reviewed.
A day log for a habit that does not exist is a 404 and for an invalid day a
400, never a 500, and neither leaves a receipt.

While the bridge restarts (a deploy), avoid editing days. A write sent into the
restart may fail without an answer; afterwards, refresh the page or app and
check the day before saving again. Unconfirmed edits live in the open tab or
app only and do not survive a reload or relaunch.
Keep the receipts with the file. They are in the habits file on the bridge's
machine (`HABITS_FILE`, default `data/habits.json`), under `dayEditReceipts`,
and in no HTTP answer. Each saved edit adds
one ID and digest (about 90 bytes) that is never pruned, because even a late
retry needs that record.

Upgrading to this release: a dashboard tab or app that loads the new client
before the bridge restarts can talk to the old bridge. It never resends to a
bridge that has not said `dayEdits: 1`, so nothing is counted twice, but a save
lost in that window is checked rather than resent. From the merge until the
deploy finishes, do not edit days on the web. Then reload every dashboard tab.
The iPhone app downloads an update on one launch and runs it on the next cold
launch, so quit it from the app switcher and open it twice. Neither client
shows an edit ID, so check by count: on the bridge's machine, note the number
of keys under `dayEditReceipts` in the habits file
(`node -e 'const d=require("./data/habits.json");console.log(Object.keys(d.dayEditReceipts||{}).length)'`
in the checkout, with your `HABITS_FILE` path if you set one), save one day edit, and confirm the number went up by one and
that `/api/habits?days=1` answers `"dayEdits":1`.

The first delivery returns HTTP 200 with the session facts and a fixed source.

```json
{"status":"recorded","receipt":{"source":"habla","sessionId":"practice-01","date":"2026-03-08","minutes":5}}
```

- After a timeout or a lost reply, retry exactly the same session. HTTP 200 with
  `status` set to `already_recorded` and the same receipt confirms the original
  write, even after a restart or a later manual correction.
- HTTP 409 with `{"error":"conflict"}` means the session ID was used with a different
  date or duration. Reconcile the original session before attempting a manual entry.
- HTTP 400 rejects invalid input and future dates, 401 a missing or wrong bearer,
  404 a disabled route, 413 a body over 4096 bytes and 422 an incompatible or missing
  habit or unreadable metric. Retry a server error with the same ID and payload.

Logs records one `habit.practice` action at the original write, with the habit,
source, day and minutes. An uncertain result means the file was replaced but
directory sync failed. Retry the same session to confirm durability. Replays
leave the original log entry in place.

Use one bridge writer for `habits.json`. With sync enabled, agents use
`totem_log_habit` when available or send JSON to `node habits/cli.ts <action>` on
the bridge machine. The command uses the ordinary habit API and needs loopback
access. It reads each of
`BRIDGE_SECRET` and `BRIDGE_PORT` from the environment, falling back to the
checkout's `.env` for each missing setting. Direct writes can undo a concurrent edit.

When practice is enabled, a local Codex phone run in the default
network-restricted workspace can return edits to the bridge. This works with
the gateway enabled or MCP off. The bridge
validates the batch and confirms it after saving. Phone requests can log, create, update, archive or reorder habits. Only
final count increases trigger activity and sharing. Use the dashboard to erase history.

Even with sync off, the bridge rejects malformed JSON, flushes its replacement
file (mode 0600) and syncs the directory on Unix. The bridge needs read, write
and traversal permissions on that directory. If the file is damaged, stop
writes and restore a valid backup. A directory sync warning after replacement
means a manual edit committed. Practice retries use the same session ID.

Before downgrading, pause practice sync and finish pending day saves on every
client while the current bridge still recognizes edit IDs. Resolve any missing
replies or conflicts, refresh from the bridge and verify the saved counts,
notes and readings. Close all day editors, back up the complete file, then
downgrade and reload the dashboard and app. This applies even with sync off.
An older bridge can apply a pending count step twice and drop
`practiceReceipts` and `dayEditReceipts` on any save. Before resuming sync,
reconcile receipts, daily totals and pending deliveries against the backup.
A deploy that fails its health check rolls back on its own, without these
steps. After any rollback, manual or automatic, reload every dashboard tab and
relaunch the app before editing a day, and check the days of any saves made
around the deploy: a save whose reply was lost then may have been resent to the
older bridge and counted twice.

### Settings the dashboard cannot change

Anything that decides what program runs, or which file the server reads secrets from, is
set on the box: agent binary paths, config directories, launch arguments and per-account
environment (`data/provider-config.json`) and usage-tracker profile paths (`data/ai-usage.json`).
Set `TOTEM_ALLOW_UI_EXEC_CONFIG=true` to edit them from the dashboard anyway.

### Cross-site requests and the login throttle

Requests signed in by cookie (or proxy mode) that change something must come from
Totem's own origin and send JSON; another site cannot drive the browser into them. Bearer
callers are not affected. Failed sign-ins are throttled per client address and in total.
The address comes from the socket, or from `X-Forwarded-For`/`CF-Connecting-IP` only with
`TOTEM_TRUST_PROXY=true`. An agent on the same machine connects from loopback too, so a local
proxy is no longer trusted by default. Behind cloudflared or a local nginx, set it, or every
visitor shares the proxy's address.

## Running it

### Foreground

`pnpm start` builds `web/dist` if it is missing, then runs `node --env-file=.env bridge.ts`
(without `--env-file` when there is no `.env`). After pulling changes to `web/`, rebuild with
`pnpm run build`.

### systemd (user service)

```sh
mkdir -p ~/.config/systemd/user
cp assistant-bridge.service ~/.config/systemd/user/
$EDITOR ~/.config/systemd/user/assistant-bridge.service   # WorkingDirectory, PATH
loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now assistant-bridge
journalctl --user -u assistant-bridge -f                  # the setup link is printed here
```

The agent CLIs have to be on the unit's `PATH`; if node or a CLI comes from nvm, add that exact
version's `bin` directory. So does pnpm (or Corepack, which comes with node 22 and 24) if the
"Deploy Totem" self-update job is on: it checks before pulling and refuses without it. `pnpm run service:restart`, `service:logs` and friends wrap these
commands.

A unit or plist written before #419 starts `bridge.mjs`, a link to `bridge.ts` that #420
deleted. Deploy Totem moves such a unit to `bridge.ts` before it pulls (one argument changed,
the original copied to `~/.local/state/totem/service-backups/`, then `daemon-reload`), refuses
any unit it does not recognise, and refuses to pull while a launchd plist still names it.

A Deploy Totem from before #419 does none of that, so the build it runs after pulling
(`pnpm run build`, which starts with `scripts/service-entry-check.ts`) does it: a systemd unit
is moved and reloaded before the restart; a launchd plist cannot be reloaded from inside its
own job, so the build fails with this message, nothing restarts, and the running bridge keeps
serving. Until the plist is fixed, a reboot or crash restarts into the missing file. When the
service's definition cannot be read, the check judges by the command line the running bridge
was started with, and fails the build if that cannot be read either. The failed build also
skipped the dashboard, so the fix is edit, build, then reload. To fix one by hand, in the
checkout:

```sh
# systemd: in ~/.config/systemd/user/assistant-bridge.service, ExecStart ... bridge.mjs -> bridge.ts
pnpm run build
systemctl --user daemon-reload && systemctl --user restart assistant-bridge
# launchd: in ~/Library/LaunchAgents/<label>.plist, <string>bridge.mjs</string> -> bridge.ts
pnpm run build
launchctl bootout gui/$(id -u)/<label>; launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist
```

A provider's MCP config that still runs `mcp-gateway.mjs` is moved to `mcp-gateway.ts` the next
time the bridge starts.

The camera sync has its own root-run units, installed by `camera/install.sh`; see
[camera-sync.md](camera-sync.md). Nothing else needs a unit.

### Docker

`docker compose up -d --build` builds an image with the bridge, the built dashboard, and the
Claude Code and Codex CLIs (override with `--build-arg AGENT_CLIS=...`). Three named volumes
hold `data/`, `secrets/` and the container user's home, where the CLIs keep their logins.
`.env` is read if present. `docker compose logs totem` shows the setup link.

Keep comments in `.env` on their own lines. After an empty value (`NAME=   # note`) Compose passes
the comment as the value; Totem treats a setting that is only a comment (`#`, a space, then text) as empty and logs its name
at startup. If yours names `BRIDGE_SECRET`, set a real one (`openssl rand -hex 32`) for the callers
that need it.

The image leaves out `node-pty`, so the web terminal is unavailable, and has no whisper.cpp, so
dictation in chat is unavailable.

### Behind a reverse proxy

Set `PUBLIC_URL` to the external origin so the setup link uses it and same-origin checks accept it, and
have the proxy send `X-Forwarded-Proto: https` so session cookies are marked `Secure`. If the
proxy authenticates users itself and the port is not reachable any other way, `TOTEM_AUTH=proxy`
removes the second sign-in.

With an https `PUBLIC_URL`, sign-ins to MCP servers come back to
`<PUBLIC_URL>/mcp-oauth/callback/<server id>` and finish by themselves in any browser
([connections.md](connections.md#where-the-browser-comes-back)).

## Data and backups

Everything a running install creates is under `data/` and `secrets/`:

- `data/todos.db`: tasks and lists (SQLite; backups before purges in `data/todo-backups/`), plus
  any goals and recommendations from before those features were removed
- `data/journal/`: old voice journal entries, if any ([where the old data is](retired-data.md))
- `data/t3-usage.json` lists trusted computers for [T3 Code usage](analytics.md#t3-code-usage).
  Optional. Adding a remote computer lets the bridge run its read-only usage script there over SSH.
- `data/analytics-history.db`: quota readings, page opens, alarm rings and daily run totals kept
  for Analytics, up to about 50 MB a year with a busy CLIProxy ([docs/analytics.md](analytics.md)).
  It cannot be rebuilt: the logs it reads have forgotten most of it. Copy its `-wal` file with it,
  or stop Totem first
- `data/analytics-rollup.db`: a row of figures per chat reply, for Analytics, with no text. It is
  built again from the chats, except the rows of chats since deleted, which exist nowhere else. Copy
  its `-wal` file with it, or stop Totem first
- `data/brain/`: the Markdown notes repo, its own local git repository
- `data/*.json`, `data/*.jsonl`: settings, jobs, threads, habits, logs, notification state
- `secrets/`: the Google OAuth client file (WHOOP and Strava tokens are Bushido's)

The agent CLIs keep their own logins and MCP OAuth tokens in your home directory (`~/.codex`,
`~/.claude`, `~/.config/...`); those are not part of a Totem backup.

Back up both directories. Restoring them onto a fresh checkout restores the install, including
the owner account.

## Deploying every merge (optional)

`.github/workflows/deploy.yml` deploys `main` after CI passes on it. It runs on a
[self-hosted GitHub Actions runner](https://docs.github.com/actions/hosting-your-own-runners)
on the machine that serves the app, so nothing has to reach that machine from outside.
Each deploy:

1. stops if the live checkout has uncommitted changes to tracked files or is not on `main`;
2. fast-forwards it to `origin/main` (nothing new, nothing done), runs `pnpm install --frozen-lockfile` only if a
   `package.json`, `pnpm-lock.yaml` or `pnpm-workspace.yaml` changed (or the checkout has no
   pnpm install yet), and builds;
3. restarts the service once no chat or job is running in it (no agent CLI under the
   bridge, checked every 15 seconds, for up to 30 minutes) (`launchctl kickstart -k` on macOS,
   `systemctl --user restart` on Linux), then waits up to a minute for the health URL;
4. if the build, the restart or the health check fails, resets to the commit it started
   from, reinstalls and builds that (with `npm ci` if that commit predates pnpm), and restarts again.

When the iPhone app changed (`mobile/`), a second job ships it. It publishes an over-the-air
update to the `production` channel; installed builds take it only when their native code
matches (the runtime version is a fingerprint). When no App Store build has that
fingerprint yet, it also makes one, waits for it and submits it to TestFlight. Until that
build is installed, no phone takes the new updates, so a submit that fails fails the job
and names the build to submit by hand.

It does nothing until the repository is told where the install is:

```bash
# On the serving machine, as the user the service runs as: a runner for this repository
# with the label the workflow asks for (Settings → Actions → Runners → New self-hosted
# runner gives the download and the token).
./config.sh --url https://github.com/<you>/<repo> --token <token> --labels totem-deploy --no-default-labels
./svc.sh install && ./svc.sh start
# Give it the PATH node and pnpm need, in .env beside config.sh, e.g.:
#   PATH=/opt/homebrew/opt/node/bin:/opt/homebrew/bin:/usr/bin:/bin

# Repository variables (Settings → Secrets and variables → Actions):
gh variable set DEPLOY_DIR -b /path/to/the/live/checkout
gh variable set DEPLOY_SERVICE -b totem            # the launchd label or systemd unit
gh variable set DEPLOY_HEALTH_URL -b http://127.0.0.1:8787/health   # the default

# Optional, for the iPhone app:
gh variable set EAS_PROJECT_ID -b <project id>       # what mobile/app.local.json holds
gh variable set IOS_BUNDLE_ID -b <bundle id>
gh secret set EXPO_TOKEN                             # an Expo access token
# For TestFlight: the app's id in App Store Connect (App Information → Apple ID) and an
# App Store Connect API key (Users and Access → Integrations, App Manager or above).
gh variable set IOS_ASC_APP_ID -b <apple id>
gh variable set ASC_API_KEY_ID -b <key id>
gh variable set ASC_API_KEY_ISSUER_ID -b <issuer id>
gh secret set ASC_API_KEY < AuthKey_<key id>.p8
```

Run one by hand from the Actions tab (Deploy → Run workflow) or with
`gh workflow run deploy.yml`. Only people who can push to the repository can trigger it, so
use it on a private repository you control: a self-hosted runner runs whatever a workflow
on that repository asks of it.
