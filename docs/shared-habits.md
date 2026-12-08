# Shared habits

A habit can be shared with a friend, so two people keeping each other honest on
the same habit no longer text "done" every night. The friend gets one link. On it
they tick their own day, leave a note on it, and see the owner's, with no Totem account. The owner is
told when they finish. The friend can turn on a push for when the owner finishes.

## Sharing a habit

Open the habit's edit dialog (web) or sheet (iPhone app). Under **Shared with**,
type the friend's name and press Share. The link is copied (web) or opened in the
share sheet (app), ready to text.

- One person per name (names match without case), and **one link per person** for
  every habit shared with them. Sharing a second habit with the same name adds it
  to the same page.
- Each row in Shared with shows when the link was last opened and whether the
  friend has notifications on.
- **×** stops sharing that habit with that person. Their link keeps working for any
  other habit, and sharing again later brings the same link back.
- **↻** gives the person a new link. The old one stops working at once, and the
  devices subscribed through it are dropped.
- **Trash** ends the person's link for every habit, with their marks and devices.
  Both ask twice (web) or confirm (app): neither can be undone.
- A group (a habit with sub-habits) cannot be shared: it has no check of its own.
  Share its sub-habits.

Each habit card shows its friends beside the streak: the name, lit with a check
once they are done for the day being answered. A friend's note for that day shows
under the habit's name ("Alex: Climbed instead"), web and app.

Opening a shared habit's card (its history) shows each friend's progress under the
owner's own, so the owner never needs the friend's link: when they last opened it,
their streak and best streak (daily habits; the best is over the 10 weeks shown),
how many of the last 30 days they finished ("17/30"), a grid of their last 10 weeks (Monday–Sunday columns, as the owner's grid;
a dot marks a day with a note), and their five latest notes. Tapping a square says
that day: done, part of the target or not marked, with its note. Read only: the
owner never marks a friend's day. Ten weeks fit inside the 70 days of marks the
bridge sends the owner (`SHARE_DAYS`); `friendProgress` in `shares.ts` builds it.

## The friend's page

`/share/<name>-<16 random characters>`, for example
`https://totem.example.com/share/alex-k3j9x2ab7q4mz8tp`.

- A day bar at the top, as on the dashboard's Habits page: the day's name and date,
  ‹ › to step through the last 7 days, and Today to jump back. Tapping any square in
  a card's strips picks that day too (the picked one is ringed). The page opens on
  today, or on last night when every shared habit is a night habit, it is before
  noon, and last night is not ticked yet.
- One card per shared habit: a big button that marks the picked day, the last 7 days
  for the friend and for the owner with each one's streak (a weekly or monthly habit
  shows its count for the period), and the picked day's notes.
- **Notes.** The friend writes their own note for the picked day (saved a moment
  after typing stops, on leaving the box, and as the page is hidden; an empty note
  clears it) and reads the owner's note on that habit for that day: the note the
  owner writes on that day in Totem (the note button, web or app). A note is not a
  tick: "Climbed instead" can sit on a day left unticked. A square with a note has a
  dot. Notes are plain text, at most 500 characters; no push is sent for one.
- Days are the owner's: "today" and the 7-day window follow the bridge's time zone
  (`MORNING_BRIEFING_TZ`), which suits a friend in the same zone. Only the
  morning-or-night choice of the big button uses the friend's own clock.
- The friend can tick or untick their own last 7 days. They can never change the
  owner's.
- They see check marks, and the owner's notes on the shared habit for the last 7
  days only: never his older notes, numbers, description or any other habit. Writing
  a note on a shared habit is writing it to the friend too (the share section says
  so).
- **Notifications.** "Turn on notifications" subscribes the device to Web Push. On an
  iPhone this only works from the Home Screen (Safari's rule): the page says to tap
  Share → Add to Home Screen and open it from there. The page has its own manifest,
  so the Home Screen icon opens straight to the friend's page.

## Notifications

- **To the owner** when a friend finishes a shared habit: "Alex did No hangs" with
  "Done tonight. Your turn." or "You did it too." Category `habit.shared` (Settings →
  Notifications). Once per friend, habit and day, however often they tick and untick.
  Sent as it happens, through quiet hours (a night habit is ticked late).
- **To the friend** when the owner finishes it (a daily habit reaching its target;
  any mark on a weekly or monthly one) on a day the friend can still mark (the last
  7), on every device they turned on, once per habit and day. These go to the friend's own devices only, kept in the shares file,
  so they do not pass `notifier.deliver` (whose gate and bell are the owner's). A
  device the push service reports gone is dropped.

Both need the bridge's VAPID keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
`VAPID_SUBJECT`). Without them the friend's page says notifications are not set up.

## Behind Cloudflare Access

The link has to reach the bridge with no sign-in of any kind. If the host is behind
Cloudflare Access, add a second self-hosted Access application whose destination is
the host plus the path `share` (`totem.example.com/share`), with a single **Bypass**
policy for **Everyone** and the app launcher off. Access matches the most specific
path, so `/share` and everything under it skips sign-in while every other path stays
gated. Check it signed out:

```sh
curl -sI https://totem.example.com/share/_/app.css   # 200 from the bridge
curl -sI https://totem.example.com/api/habits        # 302 to the Access sign-in
curl -sI https://totem.example.com/sharex            # 302: only the path segment is open
```

Access matches paths without case and some encoded spellings
(`/share/..%2fapi/…`) pass it, so it is not the boundary: the bridge is. It serves
only the friend's page and its API under `/share/` (404 for anything else there,
encoded or not), and every `/api/` route keeps its own sign-in
(`habits/shares-bridge.test.ts` tries those spellings).

## Storage and security

- `data/habit-shares.json` (`HABIT_SHARES_FILE`), written 0600 by the bridge only:
  each person's name, link token, shared habit ids, marks and notes (a year is
  kept), push devices and which pushes were already sent. Agents read it for "did my friend do
  it?" (HABIT_RULES) and never edit it. A file that does not parse is refused, not
  replaced, so a bad edit cannot silently end every link.
- The token is the friend's whole credential: 80 random bits after a readable name.
  Wrong tokens are a 404 with nothing in it; past 60 in a minute (across everyone,
  since behind a tunnel every caller shares one address) they become 429s, while
  valid links keep working.
- A push device must be an https endpoint at a known push service (Apple, FCM,
  Mozilla autopush, Windows WNS; `isPushHost`), checked when it is added and again
  at send time, and the send never follows a redirect: the bridge POSTs to it with
  the owner's VAPID signature, so it is never a host the friend picks.
- A wrong token costs a `stat` of the shares file (the parsed state is kept in
  memory until the file changes), not a read and parse.
- The friend's routes take JSON only (a cross-site form cannot post them) and answer
  `no-store`, `noindex` and `no-referrer`. The page loads only its own script, style
  and icons under a strict CSP, and sets every server string as text, never HTML.
- Deleting a habit removes it from every share and every friend's marks and notes.
  Removing a person removes their notes too.

## Code

| Piece | Where |
|---|---|
| Store: people, tokens, marks, devices, sent pushes | `habits/shares.ts` |
| Routes: the friend's page and API, the owner's API, pushes both ways | `habits/share-http.ts`, wired in `bridge.ts` (`habitShareRoutes`) |
| The friend's page | `habits/share-page/` (`index.html`, `app.css`, and `app.ts` and `sw.ts`, classic scripts served as `/share/_/app.js` and `/share/sw.js` with their types stripped: no build step; their own `tsconfig.json` and `tsconfig.sw.json`, run by `pnpm run typecheck`) |
| Owner UI, web | `ShareSection`, the card's friend marks and `FriendHistory` in `web/src/components/HabitsView.tsx` |
| Owner UI, iPhone | `mobile/src/features/habits/ShareSection.tsx`, `HabitRow.tsx` (`FriendHistory`) |
| Shared client logic | `web/src/habits/shares.ts`, byte for byte at `mobile/src/lib/habits/shares.ts` |
| Tests | `habits/shares.test.ts`, `habits/shares-bridge.test.ts`, `mobile/src/lib/habits/shares.test.ts` |

Owner routes (signed in): `GET /api/habits/shares`, `POST /api/habits/shares`
`{ habitId, name }`, `DELETE /api/habits/shares` `{ habitId, personId }`,
`POST /api/habits/shares/person` `{ personId, action: 'rotate' | 'remove' }`. Each
answers with the whole list. Not ETag-cached: it carries the links.

Friend routes (the token is the credential): `GET /share/<token>`,
`GET /share/<token>/state`, `POST /share/<token>/log` `{ habitId, date, count }`,
`POST /share/<token>/note` `{ habitId, date, note }` (the last 7 days; `''` clears),
`POST /share/<token>/push` `{ subscription }`, `POST /share/<token>/push/off`
`{ endpoint }`, `GET /share/<token>/manifest.webmanifest`, plus `/share/sw.js` and
`/share/_/<asset>`.
