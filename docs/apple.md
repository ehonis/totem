# Apple: Messages, Contacts and Photos

When Totem runs on a Mac, it can read the owner's Messages (iMessage and SMS), Contacts and
Photos library, show the conversations in a Messages tab, and send messages through the Messages
app. Agents get the same data as tools and can draft a message, but only the owner sends one.

Off unless `APPLE_ENABLED=true`, and only on macOS. Code: `apple/`, the "Apple" block and
`appleApi` in `bridge.ts`, the `totem_apple_*` tools, and the Messages tab in `web/src/messages/` (shown only when enabled; `/messages?chat=<id>` opens a conversation).

## How it works

Nothing is synced or copied. Each read opens the app's own SQLite database read-only and closes it:

| Source | File | Notes |
|---|---|---|
| Messages | `~/Library/Messages/chat.db` | Dates are nanoseconds since 2001-01-01. Most rows keep their text only in `attributedBody` (an archived NSAttributedString); `apple/typedstream.ts` pulls the string out. Tapbacks are separate rows pointing at their target's guid and are folded onto it. Search decodes every body once into memory and then only reads new rows. |
| Contacts | `~/Library/Application Support/AddressBook/**/AddressBook-v22.abcddb` | One store per account plus a merged one; people are merged across them. Used to name message threads (matched on the last ten digits of a number, or the email). |
| Photos | `~/Pictures/Photos Library.photoslibrary/database/Photos.sqlite` and `search/leo.sqlite` | `Photos.sqlite` has dates, places, people, albums and favourites. The search index `leo.sqlite` (`psi.sqlite` on older macOS) maps each photo to the words Photos search knows for it: scene labels ("Dog", "Beach"), places, people, holidays, text in the image. That is how "dog at the beach" is answered without a model. Album join tables carry Core Data entity numbers that change between macOS releases, so they are looked up in `Z_PRIMARYKEY`. |

## The Messages tab

The tab reads like Messages on the Mac: conversations with contact photos (a group's own photo, else
two members' pictures), pinned chats as large faces at the top, an unread dot, and a thread drawn in
iMessage's colours (blue, SMS green, grey) with tails, tapback badges on the corner of the bubble or
photo they react to (classic, any emoji, stickers; click one for who gave it), inline reply quotes
that jump to the original, link cards, voice notes, photo grids and a lightbox, "Edited", unsent and
group-event lines, and Delivered / Read / Not Delivered under the newest message you sent.

What `apple/messages.ts` reads for it, all from chat.db: tapbacks 2000–2007 with
`associated_message_emoji` and the `p:<part>/` index (latest per person per part wins; 3xxx removes),
`thread_originator_guid`, `date_edited`, `date_retracted` and `message_summary_info`,
`item_type`/`group_action_type` events, `date_delivered`, `was_downgraded`, and URL balloons, whose
`payload_data` is an NSKeyedArchiver plist read by `apple/bplist.ts` (no dependency; anyone who
can text the owner writes these bytes, so every declared length is checked against the blob before
it is walked, blobs over 2 MB are refused, and tests cover crafted lengths and random junk).
Other iMessage-app balloons (polls, Apple Cash, Check In, games) show as a named placeholder. The card's picture is the message's `.pluginPayloadAttachment` file; Totem never
fetches the page. Newer columns are read only when they exist, so older chat.db files still work.
Profile pictures come from the person's card in Contacts: `ZTHUMBNAILIMAGEDATA`, else `ZIMAGEDATA`, read on
demand. Either holds the picture itself, or names a file under `.AddressBook-v22_SUPPORT/_EXTERNAL_DATA`.
Someone with no picture on their card shows the one they share through iMessage (`apple/shared-photos.ts`,
from `~/Library/Messages/NickNameCache`). A number not in Contacts shows a shared one only after you answered
Messages' question about it, and a shared photo is matched on the whole number (`exactKey`), never the last ten
digits, so a stranger can't pick a face here. These files are drawn from a small PNG in the
cache, since a shared photo can be 11 MB.

Live updates: while a tab is open, `apple/live.ts` asks SQLite four times a second whether another
process has written (`PRAGMA data_version`, one counter in memory), and once a burst pauses asks which
chats have new rows or moved read/delivered/edited/unsent dates among the newest 5,000 rows (a few ms on
a 300k-message chat.db). Don't go back to watching the files: macOS reports a change when a file is closed,
and Messages keeps the WAL open for hours, so `fs.watch` missed every message and the page waited for its
poll. `GET /api/apple/events` streams only those chat ids; the page refetches. A phone stops a page it puts
away, stream included, so coming back reads the list and the open chat at once and reconnects
(`web/src/messages/live.ts`). The polls stay as a slower fallback.

Reading a chat in Totem never marks it read on the Mac (that would send a read receipt), so it keeps its own marks in `data/messages-state.json`
(`apple/state.ts`, 0600): seen-through per chat (opening a chat clears its badge here), "Mark as
Unread", and up to nine pins. Read on the phone, chat.db's own `is_read` agrees.

Sending is optimistic: the message shows at once as "Sending…" and settles when chat.db has it
(by the row id the send returned, else the first newer row of his with its words or file name;
`settlePending` in `format.ts`). Photos and files go first, then the words, one at a time per
chat (Try again included), so nothing overtakes. The bubbles live per chat outside the thread view
(`web/src/messages/pendingStore.ts`), so leaving a chat mid-send and coming back still shows them
and their failures. A refusal before it reached Messages (no approval code, no permission) puts
the words back in the box showing that chat, joined to anything typed since, or in its draft.
Drafts are kept per chat in the browser. On a desktop the chats panel starts hidden on this page
(shown there is remembered separately). Keyboard: ⌥↑/⌥↓ between chats (outside a text box), ⌘F
search, ⌘N new message (the desktop app only; a browser keeps ⌘N for a new window).
Search opens a hit in place (`?around=`) and flashes it.

Each message has a menu (right-click, a long press, or the "…" on hover): Copy, Copy link, Save
image, and Make a task (a Totem task with the message and a link back). "N Replies" opens the reply
thread. The ⓘ in the header opens Details: the people (numbers to copy), the photos and videos the
conversation has shared, and its links. ⌘K jumps to any conversation by name, number or person.

Photos and files: the paperclip, paste, or drop onto the thread. They are sent to the open
conversation (`POST /api/apple/send-file?chat=&name=`, the file as the body, 100 MB at most, an
approval route like sending text), staged under `~/Library/Messages/Attachments/Totem/` where the
sandboxed Messages app can read them, and sent with `send POSIX file`.

Draft with Totem (✦ in the composer): the configured agent writes the owner's next message from the
last 40 messages (`POST /api/apple/chats/<id>/draft`, the `revise` channel, no fallback). It runs
only on a Claude account (the default if it is one, else the first): Claude can be started with
no tools at all (`--tools ""`) and no MCP servers (`toolless`), so the conversation, partly
other people's words, reaches a model that can only write text. Codex's read-only sandbox still
lets a shell read files, so Draft does not use it. With no Claude account, Draft answers 409.
Open Draft to tell Totem what to write and give it background, for example “Write a good night
text. I loved our walk after dinner.” Press Enter there to generate or Shift+Enter for a new line.
Leave it blank to draft from the words in the message box or, if both are empty, to reply to the
latest messages. Each field takes up to 4,000 characters. The model provider receives both fields
and the conversation, which the prompt marks as data.

The result lands in the message box with Undo. Review it before sending. Reopen Draft to adjust
the request. Escape or tapping Draft again closes the field and keeps the request in memory.
Sending, choosing Cancel or leaving the conversation clears it. Only the message box is saved
as a browser draft.

### Reactions (tapbacks)

With SIP on, nothing but the Messages window can send a tapback, so Totem presses its buttons. Emoji
tapbacks, threaded replies, edit and unsend are not offered: Apple's private IMCore framework does
them, but it needs SIP off, and Totem does not go there.

Totem reacts through **Totem Tapback**, a small stay-open AppleScript app
(`apple/tapback-helper/`), so the macOS Accessibility grant belongs to it alone, not to the node
process every agent Totem runs shares. Besides read receipts (below), it does one thing: press one of the six classic Tapback
buttons on one message, which it reaches in one of two ways:
- **By its id** (`reactTo`), for every message but a reply: opens
  `imessage:open?message-guid=<guid>&overlay=1`, which shows that message by itself in the reply
  view, and uses that bubble's own Tapback action (as beeper/platform-imessage does, MIT). It never
  falls back to ⌘T: if the view does not open, nothing is sent (`not_opened`). The view and the
  action are found by ChatKit's English names, so a Mac in another language gets that error.
- **A reply that is the chat's newest message** (`react`): a reply opens under the message it
  answers, so this opens the chat, scrolls to its end and presses ⌘T, which acts on the newest
  message only (the steps follow openclaw/imsg's macOS 27 recipe, MIT). An older reply is refused
  (`older_reply`) and the page does not offer it.

Only a message's first part is reached, so a reaction of his on another part (the caption under a
photo) is refused (`other_part`) rather than doubled.

`rehearse(<guid>, <chat url>)` in the helper walks the first way without the last press and names the
buttons it saw. Use it after a macOS update, on a chat with yourself, from a launchd-run node (which already has
the Automation grant).

`apple/react.ts` offers reactions only when the helper is installed and answers that it may script the
window (`reactions` in `GET /api/apple/status`), picks the way right before acting, runs one at a
time, and confirms the row in chat.db (a reaction that landed on another message is reported, never
shown as sent). The same tapback again takes it off, as in
Messages. `POST /api/apple/chats/<id>/react {message, kind}` is a high-risk approval route.

To set it up, press the smiley beside a message, or **Set up reactions…** in a
message's menu (the Mac needs a logged-in, unlocked desktop session):
1. **Install** builds `~/Applications/Totem Tapback.app` (`POST /api/apple/reactions/setup`, a
   low-risk approval route that runs `apple/tapback-helper/install.ts`), opens the Accessibility
   list on the Mac and has the helper ask for its place on it. A current helper is never rebuilt.
2. On the Mac, under System Settings → Privacy & Security → Accessibility (Device Control and Data
   Access on macOS 27), turn on Totem Tapback
   (+ and the app, if it is not listed). Allow the prompts asking whether Totem may control Totem
   Tapback, and whether Totem Tapback may control System Events. The sheet says when it is ready.

`reactions.step` in the status is what the sheet shows: `install`, `update`, `allow` (only the
Accessibility switch is left) or `waiting` (anything else, such as a dialog nobody has answered or a
refused Automation prompt, shown with its `reason`). Each setup is an `apple.reactions.setup` action.
Rebuilding the helper changes its signature, so the Accessibility grant has to be given again;
the installer clears the old entry (`tccutil reset`, this app only) so its switch reads off.
Totem asks for a reinstall when the script's version changes. A reinstall ends the running helper
by path first (no Apple Event, so no prompt). `--remove` uninstalls it and unregisters it from
Launch Services; `--no-launch` installs without starting it.
A reaction brings Messages to the front on the Mac for a moment, then hides it again and gives the
front back to whatever had it. Opening the chat there marks it read on the Mac (and so on the
iPhone), as reacting on the phone would.

### Read receipts

Nothing you read in Totem tells the other person. When you want them to know, press **Send read
receipt** under the conversation, or right-click it in the list. It shows on a one-to-one iMessage
or RCS conversation that Messages still has as unread (`receiptDue`), once the helper above is
allowed; groups and SMS have no receipts.

The helper opens the conversation in front (`markRead`), which is what sends the receipt, and
presses Mark as Read in the menu bar only if it is still unread. Totem says "sent" once chat.db has
those messages as read. With Send Read Receipts off on the Mac (Messages → Settings → iMessage, or
the conversation's own switch, which wins) it refuses or is not offered, since nobody would be told. `POST /api/apple/chats/<id>/read-receipt` is a high-risk
approval route, logged as `apple.message.read-receipt`.

Two things send one without the button, because Messages itself does: reacting from Totem, and
opening the conversation on your iPhone while receipts are on there.

Files: `apple/media.ts` serves attachments and photos. Only image, audio, video and PDF types the
browser draws are inline; anything else (SVG, HTML) is a download; every answer but a PDF carries a
`sandbox` CSP. Streams with Range. HEIC/TIFF become JPEG (`sips`) and CAF/AMR voice notes AAC
(`afconvert`), cached by path, size and mtime under `data/apple-cache/converted`, written through a
temp file, at most two at a time.

macOS removes older originals once iCloud has them, but keeps the picture Messages draws, in
`~/Library/Messages/Caches/Previews/Attachments/<same folders>/<name>-preview.ktx`. A photo whose
original is gone is shown from it (`preview: true`), and a video as its first frame, marked "Video in
iCloud". With neither, it shows as "Photo in iCloud", as an animated GIF always does (its preview is
a frame sequence `sips` cannot read). A preview is served `no-cache`: the original takes over the same
address once it is back.

Signed links: an `<img>`, `<video>`, download or new tab cannot send the bearer, so a dashboard
unlocked with `BRIDGE_SECRET` instead of a session once got a 401 for every picture. Each JSON answer
that names pictures or files carries `mediaLinks: { exp, sigs }`, and `attachments/<id>`, `avatar` and
`chats/<id>/photo` answer a GET or HEAD with that `exp` and `sig` before the sign-in gate
(`apple/media-links.ts`). A signature opens the one thing it names for 12 to 24 hours and nothing
else. The page keeps every signature it was given and, when an answer comes back with a later `exp`,
renews the rest in one `POST /api/apple/links { names }`, so a window left open for days still opens an
old photo. It adds them in `attachmentUrl`, `avatarUrl` and `groupPhotoUrl` (`web/src/messages/api.ts`);
never build one of those paths by hand. A picture that fails says so and offers Try again.

Images come from the library's JPEG derivatives (`resources/derivatives`), because with
"Optimize Mac Storage" most originals are not on disk. HEIC originals and HEIC message attachments
are converted with `sips` into `data/apple-cache/`.

Sending runs `osascript` against the Messages app (`apple/send.ts`). The recipient and text are
passed as arguments, never pasted into the script. A message to a person with an existing
one-to-one conversation goes to that conversation. Otherwise it starts a new one with the handle.
After the send, Totem watches `chat.db` for up to eight seconds for the outgoing row, and reports
`recorded: false` if Messages has not written it yet.

Messages answers one caller at a time, so a send waits for the Tapback helper to let go of its window
(30 s at most). When Messages does not answer within 20 s (60 s for a file), `chat.db` decides: the row is
there and it was sent, or the send fails as a 504 that says it may still go out. The failed command line is
never repeated in an error, since the message is on it.

## Setup on the Mac

1. **Messages history.** A new Mac only has messages from after it signed in. Open Messages →
   Settings → iMessage and turn on **Enable Messages in iCloud**, then wait for it to download.
   SMS (green bubbles) needs Text Message Forwarding to this Mac on the iPhone:
   Settings → Apps → Messages → Text Message Forwarding.
2. **Full Disk Access for node.** The databases above are protected by macOS privacy controls,
   and the grant belongs to the binary running Totem, not to Totem. With `APPLE_ENABLED=true`,
   the Messages tab (and `GET /api/apple/status`) names the exact path (for Homebrew, something
   like `/opt/homebrew/Cellar/node@24/<version>/bin/node`). In System Settings → Privacy & Security
   → Full Disk Access, click +, press ⌘⇧G, paste the path, enable it, and restart Totem.
3. **Automation for sending.** The first send asks, on the Mac's screen, whether node may control
   Messages. Click Allow. Until then sends fail with "macOS has not allowed Totem to control
   Messages". The setting lives under Privacy & Security → Automation. On a headless Mac, do the
   first send while connected with Screen Sharing.
4. Set `APPLE_ENABLED=true` in `.env` and restart.

Both grants are tied to the binary's real path. A `brew upgrade node` that installs a new Cellar
version silently drops them. The status reports `no-access` and names the new path to add.

## Sending, and who can

- **The owner**, from the Messages tab (`POST /api/apple/send`), sends directly. The action log
  records the recipient, not the words.
- **Agents** (chat, phone requests, totems, MCP clients) cannot send.
  `totem_apple_propose_message` stages an `imessage` proposal in the inbox, with the text in
  `inbox-prompts/P<n>.message.txt`. The recipient is resolved when the draft is staged, so a bad
  number fails then rather than after the owner says yes. Accepting it in the dashboard sends it.
  `totem_resolve_inbox` refuses to accept one, even with an active approval session: words sent to
  another person in the owner's name need the owner's own click.

## Agent tools

Registered on `/mcp` only when enabled, and re-served by the gateway as `apple__*`.

| Tool | Preset | Does |
|---|---|---|
| `totem_apple_get_status` | `readLocal` | per source: ready / no-access (with the fix) / missing, and counts |
| `totem_apple_get_chats` | `readLocal` | conversations, newest first, with names, unread count, last message |
| `totem_apple_get_messages` | `readLocal` | one conversation oldest-first, with tapbacks and attachments; `before` pages back |
| `totem_apple_search_messages` | `readLocal` | messages containing all the words; chat, date and from-me filters |
| `totem_apple_find_contacts` | `readLocal` | people by name, nickname, company, number or email |
| `totem_apple_search_photos` | `readLocal` | Photos search words plus person, album, place, dates, favourite, kind; `understoodAs` says what each word matched |
| `totem_apple_get_photo` | `readLocal` | one item with albums and labels, and `imagePath`, a JPEG the agent can open and look at |
| `totem_apple_get_photo_collections` | `readLocal` | named people and pets, and albums, with counts |
| `totem_apple_propose_message` | `stageLocal` | draft a message into the inbox; never sends |

## HTTP

`GET /api/apple/status`, `GET /api/apple/chats?q=`, `GET /api/apple/chats/<id>?before=&limit=&around=`,
`GET /api/apple/events` (SSE: changed chat ids), `POST /api/apple/chats/<id>/seen {through}`,
`POST /api/apple/chats/<id>/unread {on}`, `POST /api/apple/chats/<id>/pin {on}`,
`GET /api/apple/avatar?handle=`, `GET /api/apple/chats/<id>/photo`, `GET /api/apple/chats/<id>/shared`,
`GET /api/apple/chats/<id>?thread=<guid>`, `POST /api/apple/chats/<id>/react {message, kind}`,
`POST /api/apple/chats/<id>/read-receipt`, `POST /api/apple/reactions/setup`,
`POST /api/apple/chats/<id>/draft {hint, context?}`, `POST /api/apple/send-file?chat=&name=`,
`GET /api/apple/search?q=&chat=`, `POST /api/apple/send {chat | to, service?, text}`,
`GET /api/apple/attachments/<id>`, `GET /api/apple/contacts?q=`,
`GET /api/apple/photos?q=&person=&album=&place=&from=&to=&favorite=&kind=`,
`GET /api/apple/photos/<uuid>`, `GET /api/apple/photos/<uuid>/image`.
Every route answers 404 when Apple data is off. A missing permission is a 403 with
`code: "no_access"`, and the error text contains the fix.

## Privacy

Everything stays on the Mac until an agent reads it. A tool result goes to whichever model
provider that agent uses, like any other Totem data. The agent rule asks agents to quote only what
a request needs. Totem never writes to the Messages, Contacts or Photos databases.

## Settings

| Variable | Default | |
|---|---|---|
| `APPLE_ENABLED` | `false` | Turn the whole thing on (macOS only) |
| `APPLE_MESSAGES_DB` | `~/Library/Messages/chat.db` | Override for tests or another user |
| `APPLE_CONTACTS_DIR` | `~/Library/Application Support/AddressBook` | |
| `APPLE_PHOTOS_LIBRARY` | `~/Pictures/Photos Library.photoslibrary` | A library elsewhere (an external drive) |
