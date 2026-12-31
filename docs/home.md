# Totem Home: the Home Assistant connection

How Totem talks to Home Assistant, what it exposes, and what it refuses. The design and its
invariants are in [`home-design.md`](home-design.md); this file is how the built code works.
Later Home pieces (the Home tab, admin) build on what is here; the voice lane and alarms are below.

## Setting it up

Two values, from Settings → Connections › Accounts › Home Assistant or the environment:

| Setting | What |
|---|---|
| `HA_URL` | Home Assistant's base URL, e.g. `http://homeassistant.local:8123` |
| `HA_TOKEN` | A long-lived access token (your HA profile → Security) |
| `HOME_SATELLITE_ENTITY` | Optional. The voice satellite the health row watches; default the first `assist_satellite.*` |
| `HOME_SPEAKER_ENTITY` | Optional. The speaker alarms ring on; default the media player on the satellite's device, else the first one |

**Off unless `HA_URL` and `HA_TOKEN` are both set**: every `/api/home/*` route but status
answers 404, and the agent tools are not listed. Values are read on every call; a save in
Settings drops the connection and opens one with the new values, no restart.

## The token stays in the server process

`home/settings.ts` keeps these values in a store of their own, `data/home-tokens.json`
(0600, always that path), whose values never enter the bridge's `process.env`, which every
agent CLI inherits. An `HA_TOKEN` set in `.env` is read once at boot and deleted from
`process.env`. The file's name matches `data/*-tokens.json`, so Claude's file tools are
denied it and the change flow refuses a change that carries it (an `.env` token is handed
to the change flow's scan separately).

`HA_URL` must be an `http://` or `https://` URL or empty. **The token goes only to the URL it
was saved with.** Anyone holding the bridge secret can
save settings, so a save that moves `HA_URL` without a new `HA_TOKEN` clears the saved token
(the answer carries a `notice`, the Settings row says so, and the owner gets a `home.settings`
notification naming the new host); otherwise the next call would send the token to the new
address. A token from `.env` needs its URL in `.env` too: Settings
refuses to set or move the URL then.

The token appears in no response, SSE event, tool result, error, log line or source-health
record: `home/client.ts` scrubs every message that can carry text from HA or the network
(the literal token, then `chat/redact.ts`'s shapes). `home/token.test.ts` makes HA echo the
token in every error it can send and searches everything Totem wrote.

## The client (`home/client.ts`)

- REST: `/api/states`, `/api/services/<domain>/<service>`, `/api/config/automation/config/<id>`,
  `/api/config/script/config/<id>`.
- One shared WebSocket: `auth`, then `command(type, payload)` for anything (registries,
  `get_states`, and the admin's registry writes, `assist_pipeline/*` and backups) and
  `subscribe(eventType, handler)`. Subscriptions are kept and made again after every reconnect.
- Reconnects with backoff (1 s doubling to 60 s). While a retry is scheduled a call fails at
  once instead of dialling again. A ping every 30 s finds a dead socket.
- A token HA refuses (`auth_invalid` or a 401, on the socket or over REST) is not sent
  again, on either, until it changes or the settings are saved again: HA's `ip_ban` counts
  failed logins.
- Settings removed or changed while a handshake runs: the socket it opened is closed, not
  kept with the old token.
- A 200 that is not JSON (a proxy's page) is an error, not HA's answer. Errors are scrubbed
  of every token this client has sent, not only the current one.
- Source health: `home-assistant`, one run per connect attempt and one per failed call that
  is HA's fault (unreachable, refused, timed out); a 400 or 404 for a bad request is not.
- `fetch` and `WebSocket` are injected (browser-style WebSocket), defaulting to Node's.

## The snapshot (`home/service.ts`)

One snapshot every surface reads. Its TypeScript is `web/src/home/types.ts`, copied byte for
byte to `mobile/src/lib/home/types.ts` (`mobile/src/lib/home/shared.test.ts`). States come
from `get_states` and stay live through `state_changed`; the area, device and entity
registries are read again when HA says one changed, and everything is read again after a
reconnect. An entity's area is its own, else its device's. Hidden entities are left out.

`attrs` holds only a per-domain allowlist of HA attributes (`DOMAIN_ATTRS`). A media player's
`entity_picture` is never passed on: its URL carries an access token.

Where people are never leaves the service (`isLocation`): every entity of a location
integration by its registry platform (`LOCATION_PLATFORMS`: `mobile_app` (the Companion app),
`owntracks`, `gpslogger`, `life360`, `google_maps`, `proximity`, `icloud`, `tile`, and the
travel-time integrations `waze_travel_time`, `google_travel_time`, `here_travel_time`), the
`person`, `device_tracker`, `zone` and `proximity` domains, and, as a narrow second layer,
anything whose id, name, device class or attribute keys say location, latitude, longitude,
coordinates, GPS, `distance_to`, direction of travel, SSID/BSSID or `wifi_connection`, or
whose state is a coordinate pair. A Wi-Fi plug or a garage distance sensor stays visible. They
are left out of the snapshot, its events, `list_entities`, `get_state` and a service call's
`changed`. Nothing is sent as an event before the first full read, and while a registry
reload is pending (HA said one changed) an entity missing from the registry stays hidden.

Every committed write (a service call; an automation written, deleted, triggered, enabled or
disabled) is audited once, in the service, as `home.call_service` or
`home.automation.<upsert|delete|trigger|enable|disable>`, with the adapter's actor and
channel: `/mcp` the calling client, HTTP the owner with how the caller signed in in
`detail.auth` (the bearer reaches these routes too). A refusal by the
allowlist is one line too, `status: 'denied'` with the reason.

`restart()` (a settings save) and settings saves each run one at a time.

`health`: `ha` is the connection; `satellite` is available; `speaker` is available and not
muted. `nextAlarm` is the alarm engine's next ring (§ Alarms).

## HTTP (`home/http.ts`)

| Route | What |
|---|---|
| `GET /api/home/status` | `{ configured, connected, haVersion, error }`; answers when unconfigured |
| `GET /api/home/snapshot` | The snapshot |
| `GET /api/home/events` | SSE: `snapshot` once, then `entity` (an `HomeEntityDelta`: the entity plus its `media`, `scene` or `automation`), `health`; a `: ping` comment every 15 s |
| `POST /api/home/call` | `{ domain, service, target, data }` through the allowlist |
| `GET /api/home/automations` | `{ automations }` |
| `GET/PUT/DELETE /api/home/automations/:id` | One automation's config; `PUT …/new` creates one with a `totem_` id. DELETE is in `APPROVAL_ROUTES` (low: a session or the code, never the bearer alone): agents create and edit, the owner deletes |
| `POST /api/home/automations/:id/(trigger\|enable\|disable)` | By config id or entity id |

Behind the API gate; none are in `ETAG_PATHS` (live state). `web/src/home/api.ts` wraps them,
with `followHomeEvents` reading the SSE through `fetch` so a bearer-only browser can listen.

## The allowlist (`home/allowlist.ts`)

Allowed **per domain and per service** (`SERVICES`), never by scanning strings: `light` and
`switch` turn on, off or toggle; `scene` only `turn_on` and `reload` (`scene.apply` and
`scene.create` set any entity's state, a lock's included); `script` its own services or a
script by name; `media_player`, `input_*`, `button.press`, `timer`, `automation` (`turn_on`,
`turn_off`, `trigger`, `reload`), `music_assistant` (not `search`, below), `tts.speak` and `assist_satellite` their
control services. Anything else (`homeassistant.restart`,
`shell_command.*`, `hassio.*`) is a 400 before HA sees it.

**Targets are canonical or refused** (`canonicalTargets`). HA folds what it is given: it
lower-cases and trims entity ids, splits `"a,b"`, takes `ALL`, resolves an entity registry
UUID and renders templates. So Totem reads a call's or step's targets exactly where HA does
(`target`, `data`, and a step's own `entity_id`) and refuses anything not already canonical,
never folding it: an entity id is lower-case `domain.object_id` or exactly `all` or `none`; an
area, device, floor or label id is a plain lower-case id; no templates, no `data_template` or
`service_template`, no string `data` or `target`, and a service step carries only HA's own
service-step keys. Only the domain and service are trimmed and lower-cased, once, at the door,
and every later check reads that. The body sent to HA is exactly the canonical lists that were
checked. Every rule below reads only those lists, for `/call`, automation steps and tools.
HA renders the **keys** of `data` and `target` as templates too, so a key holding `{{`, `{%`
or `{#`, at any depth of a call's or a step's data or target, is refused
(`refuseTemplateKeys`); template *values* (`brightness: '{{ 3 }}'`) are HA's to render.
A service step may carry HA's `note`.

**One fixed read outside it: the weather forecast.** `service.forecast(entityId, type)` sends
`weather.get_forecasts` with `return_response` over the WebSocket, for exactly one canonical
`weather.*` entity the snapshot shows (anything else is a 400 before HA, an unknown one a
404) and `type` `daily` or `hourly`. It writes nothing and returns `{ entityId, type, forecast }`
with only `datetime`, `condition`, `temperature`, `templow`, `precipitation_probability`,
`precipitation`, `humidity`, `wind_speed` and `is_daytime`, at most 48 entries. It is not a way
round the allowlist: `call_service` and `/call` still refuse every `weather` service
(`home/forecast.test.ts`). 409 `not_configured` while HA is not set up. The voice lane's
`weather` tool is its only caller.

**A second: Music Assistant playlists.** `service.musicSearch(query)` (`GET
/api/home/music/search?q=`, a signed-in read, not an approval route) finds the first loaded
`music_assistant` config entry (`config_entries/get`) and sends `music_assistant.search` with
`return_response`, `media_type: ['playlist']`, for a query of 1 to 100 characters (else a 400
before HA). It writes nothing and returns `{ query, playlists: [{ name, uri }] }`, at most 20;
no loaded entry is a 404. `search` is off the generic allowlist, so `call_service` and `/call`
refuse `music_assistant.search` (`home/music-search.test.ts`). The alarm editor's playlist
fields use it.

Calling a script by its own name (`script.wake_up`) passes its data through these target
rules, so a script whose fields are called `entity_id` or `area_id` is refused that way: call
it with `script.turn_on`, its entity in `target` and its fields in `data.variables`.

A target takes only `entity_id`, `area_id`, `device_id`, `floor_id`, `label_id`, and an entity
it names must be in the call's own domain (`media_player.*` for `music_assistant`). `all` only for
`light`, `switch` and `media_player` on, off or toggle. Calls in `automation`, `script`,
`input_text` and `button` must name their entities (no area, device, floor or label). Reserved
entities are refused (`reserved`): an alarm automation (`automation.totem_alarm_*`, or any
automation whose config id starts `totem_alarm_`), the alarm ring script
(`script.totem_alarm_*`, also called by its own name), Totem's helpers (`input_text.totem_*`), and a button
with an `entity_category` (configuration and diagnostic buttons are admin). What only HA's
registry knows comes from the service as `entityRule`, which **fails closed**: until the
cache has been read, and while a registry read is pending, every `automation`,
`input_text` and `button` call waits for it (`registrySettled`, about 3 s), then answers 503
`not_ready` (not a refusal; audited as `skipped`), so a create-then-enable works, and
`runAutomation` waits before it looks the automation up. Waiters are let go only once the
cache is loaded. Reads are ordered by when they started: a later read is applied even if a
change arrived while it was out (after a reconnect it is still fresher than the registry from
before the drop), but it clears pending only if no change came since it started. A failed read
is retried with backoff. A read runs at the latest 2 s after a stream of changes begins
(`registryMaxWaitMs`), but each change sets pending again, so registry-checked calls wait
until the stream pauses (or answer `not_ready` after about 3 s).

`service.checkCall(input)` runs the whole check without sending anything.

**Known limit:** an automation an agent writes can copy location data into a helper the agent
can then read (`state_attr('device_tracker.x', 'latitude')`, a person's state, a zone trigger).
Agents may edit automations by design; blocking this would be another word list.

An automation written through Totem passes the same rule, walked the way HA types each step
(`checkStep`): a service step through the allowlist, written out plainly (no templates, no
`service_template`); `choose`, `if`, `repeat`, `parallel` and `sequence` recursively; `delay`,
`wait_template`, `wait_for_trigger`, `variables`, `stop`, condition steps and `scene: scene.x`
pass, as do condition shorthand steps (`and`, `or`, `not`); a device action only when its
domain and type are an allowed service (light and switch on, off, toggle; light brightness
up, down and flash); a service step's targets pass the same entity rules, and an `automation`,
`input_text` or `button` step names its entities plainly, not with a template; `event` steps (which can fire `call_service` or `homeassistant_stop`) and any
step of an unknown type are refused, and a step has exactly one type. A condition never names
a service or an event. Only known top-level keys, each in one spelling (`triggers` or
`trigger`), no `use_blueprint`, and no webhook trigger (in any spelling, and inside a
`triggers:` sublist, which HA unwraps). A field named `action` inside a step's
`data` is data, not a step. HA checks the rest and its 400 comes back with HA's reason.

An automation's `ownedByTotem` is true only for Totem's own: an alarm's (`totem_alarm_*`) or one
Totem created, known by the id it gave it (`newAutomationId`: `totem_`, the creation time in base 36,
four random characters; `totemOwned` in `home/service.ts`). A `totem_` prefix alone is not enough:
totem-home's YAML packages ship `totem_stt_fallback`. Only agents read it (`list_automations`).

Automation ids starting `totem_alarm_` belong to the alarm engine: `upsert`, `delete`,
`trigger`, `enable` and `disable` refuse them (400 `reserved`), and a new automation's
`totem_` id is never one.

## The Home tab (web, `web/src/home/`)

On the rail, and in the phone drawer after Fleet, only while `/api/home/status` says
`configured` (`useHomeStatus` and `withHomeTab` in `status.ts`, asked again after any
Settings save); `/home` itself explains how to set HA up when it is not. Phone first, on the
Productivity kit (`productivity/kit.css`) with `home.css` over it.

- **The room**: rooms are HA's areas (chips; the last picked is remembered per browser,
  else the one with the most lights). On a phone the next alarm and Now playing come
  first, then the lights and scenes; every control there has a 44 px hit area. Lights,
  plugs and `input_boolean`s switch on and off (`SWITCHABLE` in `state.ts`). **Every
  domain the tab offers a control for must be one the bridge's allowlist takes for that
  service** (`SERVICES` in `home/allowlist.ts`): `fan` is not, so fans are not shown,
  and a new domain is added to the allowlist first. A light that
  dims, takes a colour temperature or a colour opens sliders and swatches. Scenes are one
  tap. A voice device's own switches (its mute and wake sound, `voiceSwitches`) are not
  lights: they are left out of Lights, its counts and the choice of the first room, and stay
  in Home Assistant. Speakers in the room, or in no area, show in Now playing: play/pause, volume, mute,
  where the sound comes from (Spotify, brown noise, …; a streamed "Brown Noise" track reads
  Spotify) and a button that starts the brown-noise loop (`BROWN_NOISE_MEDIA`, the file the
  alarm engine rings with) on that speaker: `brownNoiseCalls` replaces a player's queue
  (`canEnqueue`, so nothing queued after it plays) and sets repeat one where it can
  (`canRepeat`), as totem-home's script does; a player with neither plays it once. Speakers
  Home Assistant reports `unavailable` fold into one "n offline" row that names them when
  opened; one that is only turned off keeps its controls. Two speakers with the same name read
  "Shelf · Bedroom" and "Shelf · Kitchen" (`speakerNames`; two in one room are numbered). Then the
  next alarm (`snapshot.nextAlarm`, linking to `/home/alarms`, the alarm editor's place),
  device health and every automation with enable/disable and Run. The next alarm reads on
  HA's clock (`nextAlarmWords` in `state.ts`, from the summary's `timeZone`), as the Alarms page
  does, with "On Home Assistant's clock (<zone>)" under it when the device is in another zone.
- **Live**: `useHome` follows `/api/home/events`. Every control is optimistic
  (`state.ts`: `optimisticEntity`, `optimisticMedia`, `optimisticAutomation`): the change
  shows at once and is put back, with a toast, when HA refuses, unless a live event has
  replaced it meanwhile; it is put back to the value HA last confirmed, so a second quick
  change that also fails does not leave the first one's guess showing. While HA is
  unreachable a banner says so, the last state stays on screen and the controls wait;
  while the live stream is down (a clean end included) the header says Reconnecting, and
  status is read again when it is back. While all is well the header says nothing.
- **Automations editor** (`/home/automations#<id>`, `#new` for a new one): a form for time,
  sun, state and device triggers; time and state conditions; lights, scene, media,
  announce and wait actions, and a raw JSON view for the rest. `automationModel.ts` writes a
  row the owner did not touch back exactly as it was read, and a touched row as what was
  read with only the edited keys set over it, so unknown keys, unknown steps and each
  list's spelling survive a save. A row is a form row only when the form shows every key
  it has: a state trigger with `for`, `attribute`, `not_to` or `match`, a disabled step, or
  a light step with `rgb_color` is an "other" row, shown as its config and edited in Raw.
  A removed step comes back with Undo. HA's `notify` is not on the control allowlist, so the
  form's message action is `assist_satellite.announce`. Totem's alarms (`totem_alarm_*`,
  and their `_sunrise` ramps) open that alarm in the alarm editor (`alarmIdOf`); this editor
  refuses them, and `/home/automations#totem_alarm_<id>` lands in Alarms.
- **Alarms** (`/home/alarms`, `web/src/home/alarms/`): what rings now first (Snooze, with the
  snoozes left, and Dismiss; a snoozed alarm says when it rings again, and once the snooze is
  over shows nothing until HA's next ringing event; Totem's backup ring has no snooze, only
  Stop), then the list (`groupAlarms` in `alarms/model.ts`): the next alarm on a card of its own
  with its ring in words in HA's zone ("Tomorrow at 6:30 AM · in 8 h 15 min"), the other
  alarms that are on, soonest first, the ones that are off, and Past, folded. A row's days read
  as people say them ("Weekdays", "Mon, Wed, Fri", "Tomorrow", "Tue 1 Dec"), with an
  on/off switch and Skip next, whose Undo stays on the row until the day passes.
  **Past is display only** (`isPast`): a one-time alarm that is off moves there 24 hours after its
  time, and nothing about it is deleted or changed in Totem or Home Assistant. One that is
  ringing, snoozed or on the backup never does, nor one that is still on (its time passed and
  nothing confirmed a ring: "Already passed"), nor one the bridge says was `missed` (below),
  which stays under Off as "Missed" until it is set again or deleted. A bridge too old to
  send `missed` puts nothing under Past. A one-time alarm whose day is over has "Set again" in
  place of its switch: an ordinary edit (`setAgain`) to the next day that time comes, on.
  A one-time alarm that skips away days, on a day the owner is away, says "Away that day, so it
  won't ring" and is never the next alarm (`awayDaysOf`, the days HA was sent).
  A quick add (time, days, Add alarm: three taps) heads an empty page and follows a
  list. `#edit-<id>` is an alarm's editor and `#new` a new one's: label, repeat (days or
  Once with a date) and, under More, sound (tone, a Spotify playlist URI or name for Music
  Assistant, brown noise), the volume ramp and its max, escalation and its lights, sunrise
  and its lights, snooze length and count, the dismiss actions (lights, weather, calendars,
  a playlist), skip on away days and the phone alert (off by default). `#<id>` (the
  `home.alarm` push) shows that alarm ringing, or scrolls to its row, opening Past when it is
  there. Alarm settings hold Test backup ring (an
  approval route: a session or the code). The shared logic is `alarms/model.ts` and
  `alarms/types.ts`, byte for byte in `mobile/src/lib/home/alarms/`: the spec checked with
  `spec.ts`'s rules and messages (Save is offered only for what the bridge takes;
  `mobile/src/lib/home/alarms.shared.test.ts` runs both on the same inputs), rings found by
  stepping day keys in HA's zone, and the words. A refusal is shown beside the part of the
  form it is about, in the owner's words (`problemWords`; the bridge's own in its title). An
  edit sends only the fields that changed (`changedFields`), so a skip set meanwhile by voice
  stays. The list is read again after every Snooze, Dismiss, skip or switch, when the live
  stream comes back, and when the tab is shown again; a `nextAt` already passed is worked out
  afresh. Whether an alarm rings comes from the
  stream's `alarm` events (`rings` in `HomeState`, kept across `snapshot` and `health`
  events; `alarms` events bump `alarmsChanged`, and the list is read again), the newest event
  winning (this device's own Snooze or Dismiss included), the list's own `ring` (the engine's last event within the
  hour, so a page opened mid-ring knows), the backup's `backupRinging`, or, opened from the
  push with nothing else, its automation's `last_triggered` within the hour (`ringNow`).
  A playlist field (`PlaylistField.tsx`) takes a typed Spotify URI or name as it is, and
  words typed search Music Assistant (`GET /api/home/music/search`; never a URI,
  `playlistQuery`: only a real scheme such as `spotify:playlist:` or `library://` is a URI, so
  "Chill: lofi" searches; past 8 s it says Music Assistant did not answer); "Search by the
  playing track's name" searches the playing speaker's title, since HA
  does not say which playlist a speaker plays.

## Home in the iPhone app (`mobile/src/features/home/`)

The web tab's main screen and automations, native. It is opened from the Overview's app
row, after Fleet, only while `/api/home/status` says `configured` (the last answer is kept
in `totem.home.configured`, so the row does not jump in on a cold start; `withHomeApp` in
`logic.ts`); `/home` explains how to set HA up when it is not. JS only: nothing here needs a
new build.

- **Shared logic**: `web/src/home/types.ts`, `state.ts` and `automationModel.ts` are copied
  byte for byte to `mobile/src/lib/home/` (`mobile/src/lib/home/shared.test.ts`): change
  them on the web and copy them. `mobile/src/lib/home/api.ts` is the web's `api.ts` with the
  same names, its stream read through `bridgeFetch` by `events.ts` (pure, tested in node:
  parsing, backoff from 1 s to 30 s, a stream dropped after 45 s of silence since the bridge
  pings every 15 s, and a 401 ending it), so a socket iOS froze reconnects.
- **One store** (`homeStore.ts`, wired in `store.ts`): the web's `useHome` as a store the
  page and its sheets share. The stream is open only while the Home page is in view
  (`useFocusEffect`: the drawer keeps the page mounted on every other page) or one of its
  sheets is open, and the app is in front; it outlives its last holder by 1.5 s, so moving
  from the page to a sheet keeps one stream. Coming back to the foreground, or Retry, opens a
  fresh stream and says Reconnecting until it answers, also when the status read fails. The
  Overview listens only for `configured` (`useHomeConfigured`), not every light.
  A failed change goes back to what HA last confirmed, which includes what an enable or
  disable call answered (`confirmAutomation`), as on the web (`homeStore.test.ts`).
- **The page**, in the web's phone order: the room's head (rooms as chips, the pick kept
  under the web's `totem.home.room`; Reconnecting or Offline, and nothing while live), next
  alarm (opens Alarms), now playing with the web's "n offline" row, lights, scenes, devices, automations. Every
  target is at least 44 pt; switches give a haptic. A light that dims, warms or colours
  opens its sheet (`LightSheet.tsx`, `/home/light?id=`), with sliders that are SwiftUI's
  own (`Level.ios.tsx`, `@expo/ui`, already in the build) and send once the finger lifts.
- **The editor** is a sheet (`/home/automation?id=`, `new` for a new one) over the same
  model: the form with the platform's time picker, segmented choices, native menus for short
  fixed lists, and a sheet with a filter field for entities and scenes (`PickSheet.tsx`),
  "other" steps shown as their config, and a read-only Config view; the raw edit is the
  web's. Unsaved edits ask before the sheet closes; a removed step has an inline Undo that names it
  (`describeRow`) and puts it back after the step it followed (`removeRow`/`restoreRow`), dropped when the
  form is left for the config view or saved.
  Delete is an approval route, so the phone sends its approval code with it
  (`mobile/src/lib/approvalRoutes.ts`, checked against `auth/approval-routes.ts`).
- **Alarms** (`features/home/alarms/`): the web's alarms screen as a pushed page
  (`/home/alarms`, `focus` = the alarm a push names) and one alarm's editor as a full-height
  sheet (`/home/alarm?id=`, `new`). The time is SwiftUI's wheel (`TimeWheel.ios.tsx`; a typed
  `HH:MM` off iOS), a one-off's day the calendar's `DateField`, lights, weather and calendars
  chips picked in `PickSheet`, levels the Home sliders. The list has the web's groups (next,
  On, Off, and Past folded). A long press on an alarm holds Edit, Skip next or Undo skip, Set
  again once its day is over, and Delete. The model is the web's (`lib/home/alarms/`, byte for
  byte), so the phone refuses what the bridge refuses in its words. Test backup ring sends
  this phone's approval code (`approvalRoutes.ts`). An alarm automation's row opens its alarm.
  `/home/alarms#<id>` (the `home.alarm` push) opens the alarms page on that alarm, ringing
  (`destination.ts` kind `alarms`); any other `/home` link opens this page. Not set up, the page
  says to set Home Assistant up on the dashboard and pulls to refresh; an error's own words
  sit behind Details, not in the headline.

## Agent tools (`home/mcp.ts`)

`totem_home_*` on `/mcp`, `home__*` in the gateway (the `home` built-in slice):
`get_state`, `list_entities`, `call_service`, `list_automations` (`withConfig` adds each
editable automation's config), `save_automation` (no id creates a `totem_` one),
`set_automation_enabled`, `play_noise` (`start`/`stop`: totem-home's two scripts). No admin
tools (design invariant 6). Listed only while HA is set up
(`MCP_LIVE_FAMILIES` in `bridge.ts`); a call while it is off is "Unknown tool". Writes are
audited as `home.call_service`, `home.automation.upsert` and `home.automation.enable`.

### Brown noise is the local loop (`home/brown-noise.ts`)

Every way Totem starts brown noise plays the loop totem-home generates
(`/media/brown-noise/brown-noise-loop.flac`), never a music service: the voice lane's `play`
and `brown_noise` turn on `script.totem_brown_noise_on`, the Home tab plays the file on its
speaker, and a `brown` alarm rings the file. A Music Assistant search for it instead streams
a track through the owner's Spotify (into his history, and taking Spotify over on his other
devices), which is what an agent with only `call_service` once did all night. So the allowlist
refuses, in a call and in an automation step, a `play_media` that searches for brown noise
by name ("brown noise", "Brown_Noise", "brownian noise", anywhere in the name;
`BROWN_NOISE_NAME` in `home/alarms/spec.ts`) or is only a request for another sleep noise
("background noise", "white noise for sleep", "the noise machine", "airplane noise", "sleep
sounds"; `onlyNoise`, counted only when it is the whole name with no artist or album beside it,
so "Make Some Noise" and "White Noise" by Disclosure are still songs): there is one noise here,
the loop, and it answers all of them (`sleepSoundOf`). Music Assistant's
`media_id`, `artist` and `album` (and the artist or album with the name), or a player's
`media_content_id` in either of HA's forms (flat, or nested under `media`), unless it is a
file in HA's media folder. The refusal is a 400 `local_brown_noise` that names the script and
the tool. A name an automation's template fills in at run time is not seen. An alarm refuses
a Spotify or dismiss playlist that names brown noise and points at the `brown` sound, and the
editor's playlist search (`musicSearch`) leaves such playlists out (both by
`BROWN_NOISE_NAME` alone). The voice lane turns `play` music with any such query into the
loop before it gets there, and its tool tells the model every sleep noise is `brown_noise`. Music Assistant keeps a
player's repeat mode across a new queue and the loop leaves it on one, so the voice lane's
music and an alarm's Spotify and dismiss playlists turn repeat off after they start. The agents' `play_noise` answers `started` with the script it
turned on: HA does not wait for a script, so that is not proof of sound, and `stop` stops the
satellite's speaker whatever it plays.

Rain and ocean sounds are loops of their own that totem-home generates beside the brown noise
(`scripts/sleep-sounds.sh`: soft steady rain with a patter of drops; waves on 9 and 16 second
swells) and plays through `script.totem_rain_on` and `script.totem_ocean_on` the same way
(`SLEEP_SOUNDS`). The agents' tool takes `sound: brown | rain | ocean` (default brown), the voice
lane's `play` takes `rain` and `ocean`, and a request that is only one of them ("rain sounds",
"ocean waves", "the sound of the rain"; `sleepSoundOf`) is that loop in the voice lane and a
refusal naming its script in the allowlist. A bare "rain", "ocean" or "waves" stays music (a
song called "Rain"); Home Assistant's own sentences take "play some rain" locally first.

## Voice (`home/voice/`)

Totem as Home Assistant's conversation agent (design §5). HA's pipeline hears "Hey Totem",
turns speech into text, tries its own intents, and sends the rest to Totem through the
`totem_conversation` integration. Audio never reaches Totem: only text.

### Setting it up

| Setting | What |
|---|---|
| `HOME_VOICE_TOKEN` | The token HA's integration sends. Its own token, never `BRIDGE_SECRET`. `/api/home/converse` is a 404 while it is unset |
| `HOME_VOICE_LLM_URL` | An OpenAI-compatible API, e.g. CLIProxy's `http://<proxy>:8317/v1` (or a full `…/chat/completions` URL) |
| `HOME_VOICE_LLM_KEY` | Its API key (a CLIProxy API key, not the management key) |
| `HOME_VOICE_MODEL` | Default `claude-haiku-5-5`: small, fast, good with tools, and served by the proxy (about 0.37 s to the first byte when measured) |
| `HOME_VOICE_FALLBACK_MODEL` | Optional comma-separated list of backup models on the same API, tried in order. An empty first answer, HTTP 429 or 5xx advances to the next distinct model before any tool runs. The first model to answer handles the rest of the request within the original seven seconds. |
| `HOME_WEATHER_ENTITY` | Optional. Default the first `weather.*` |
| `HOME_VOICE_TIMER_ENTITY` | Optional. The timer helper "set a timer" starts and "cancel the timer" stops; the only timer the lane touches. Unset, a timer is a push to the phone |
| `HOME_MA_PLAYER_ENTITY` | Optional (shared with alarms). The Music Assistant player `play` sends music to and stops; unset, "play Daft Punk" is a spoken "no player" |
| `HOME_VOICE_T3_ENVIRONMENT` | Optional. The T3 Code environment id a thread started or steered by voice goes to (`t3code__t3_environment_links` lists them); unset, the `t3code` connection's own machine |

Settings → Connections › Home Assistant or `.env`, in the `home` group. Both secrets are
kept in `data/home-tokens.json` and out of the bridge's environment like `HA_TOKEN`, and the
key goes only to the URL it was saved with: a save that moves `HOME_VOICE_LLM_URL` without a
new key clears it (the answer's `notice` says so). Without a URL, Totem answers "My voice
model isn't set up in Totem yet."

### The route

`POST /api/home/converse`, matched **before the auth gate** (like `/api/fleet/report`),
with `Authorization: Bearer <HOME_VOICE_TOKEN>`:

```
request   { text, conversationId, language, deviceId, satelliteId }
response  { speech, continueConversation }
```

The token is compared in constant time (SHA-256 of both sides, then `timingSafeEqual`).
A body over 16 KB is a 413 and the connection is closed, since the rest was never read.
Failures are counted per client, keyed on the **socket's address**, never on a forwarded
header (which the caller writes): ten inside 15 minutes and that client gets 429s, right
token or not, until the oldest ages out. So HA should call Totem directly (LAN or tailnet),
not through a proxy or tunnel it shares with other callers: behind one, every caller has the
proxy's address, and someone else's wrong guesses would lock HA out for 15 minutes. Neither
the token nor the model key appears in a response, a log line or the Voice chat.

### The fast lane

“What alarms do I have?” and “Do I have any alarms on right now?” read the alarm
engine directly, even without a model. Times follow Home Assistant's clock and include
skips and away days. Totem reports ringing and snoozed alarms, reads up to six upcoming
times, and warns if it cannot confirm sync. Combined alarm and light commands get one
confirmation from the tool results. An extra question or story still gets a turn
after a device command.

**Alarm commands said whole skip the model** (`alarmCommand` in `home/voice/alarms.ts`), so
they also work while it is down:

- **Stop, while an alarm is going off.** “Totem stop”, “turn it off”, “stop the noise” or
  “stop the alarm” ends the alarm and answers “Alarm off.” only once Home Assistant confirms it
  (or its ring script is idle); after 4.5 s without that it says it is still trying, and
  goes on for 30 s. It comes before a chat's pending question and before whatever plays under the
  alarm, which the ring script gives back as usual. A model's own `play` stop, brown-noise-off
  script or media stop or pause does the same while an alarm rings (`alarmFirst` in
  `home/voice/tools.ts`). Naming a sleep sound (“stop the brown noise”) still stops that
  sound. “Stop the alarm” also ends a snooze; a bare “stop” does not. With nothing ringing,
  “stop” means what it did before, and “stop the alarms” or “turn off my alarms” cancels them.
  When Totem cannot tell whether one is ringing, it tries the stop and cancels nothing. A bare
  “stop” is then sent to the alarm as well as to whatever is playing.
- Any other cancel (“cancel my 7 am alarm”, “cancel tomorrow's alarm”, “cancel all my alarms
  except the 7 pm one”) is read by `home/voice/cancel.ts` against the alarms that are set, with no
  model when it is all he asked. Every word has to be one it knows, and every time and day has to fit an alarm.
  Anything else (“for work”, “next week”, two alarms at that time) cancels nothing and asks
  which alarm; his answer, or a “yes”, is read the same way.
  A cancel is one alarm, one group (“my morning alarms”) or all of them, said on its own: “my 7 and
  8 alarms”, or a cancel beside another request, cancels nothing and asks. So does “the alarms I just set”
  while more than one is set: which ones those are, Totem does not know.
- **“Stop the 7 am alarm” while it rings** ends that ring and leaves the alarm on for its next day.
  Any other alarm ringing or snoozed is left alone. “Cancel the 7 am alarm” ends the ring and turns it off.
- **A stop in a longer request** (“stop the alarm and wake me in 30 minutes”, “turn it off, I have another
  at 8”) is carried out before the model is asked (`stopFirst` in `home/voice/tools.ts`), so the ring ends
  even when the model misreads the rest or never answers. The model is told it is done, has no
  `cancel_alarms` for that request, and does the rest; a new alarm it did not set is said so. Nothing else
  asked, or only a question about his alarms, no model runs. One held to something (“if it rains, turn off the
  alarm”, “but only if it is after eight”) is left to the model.
- **Which ring a stop ends** is read by `ringAsked` in `home/voice/cancel.ts` from every clause, whether
  Totem or the model stops it. A plain stop of one (“stop the alarm”, “turn off just this alarm”) ends the
  ring whatever else he adds, even “no wait, leave it on”: a refusal leaves it ringing, while a stop costs
  that one ring and never the schedule. “Stop” or “turn it off” does too beside another alarm (“but leave the
  8 am on”), though not beside “leave the alarm on” or “keep the 7 am ringing” (the one that is), nor when “it” is a TV or an alarm he just named. Without one, a clause that spares an alarm or names one that is
  not going off (“turn off my alarms, but leave the 7 am on”, “my 8 and 9 alarms”) stops nothing, and he is
  asked which to turn off. Naming the one ringing in answer, or “this one”, ends that ring and keeps its
  schedule.
- **What the model says about a cancel** is dropped unless a tool did it, one statement at a time, so
  “They're all canceled, and it's not raining” still tells him about the rain. A question about his alarms
  beside a stop, a set or a cancel (“stop the alarm. When's my next alarm?”) is answered from the schedule itself.
- **A cancel with a new alarm** (“cancel my alarms and set one for 8”) sets the new alarm, cancels
  nothing, and says so: “I haven't canceled any alarms. Ask me for that on its own.” That is never a
  question, since “all of them” would then take the new alarm too.
- **Cancel all alarms** (“cancel my alarms”, “turn off all alarms”), ringing or not. Spoken one-offs are
  deleted. Repeating alarms and ones made or edited in Totem are turned off and kept. A ring or
  snooze ends too. If Home Assistant did not confirm, the answer says they may still ring.
- **A duration** (“set an alarm for 30 minutes from now”, “wake me in an hour and a half”) goes to
  `set_alarm` as minutes. When a longer request reaches the model and it sends a clock time for a
  duration he spoke, `set_alarm` uses the duration (`minutesFromNow`): its own sum has come out
  twelve hours off. A clock time he said himself (“and again at 8”, “actually make it 8:30”) is
  kept (`saysClock`), and so is any other time once one alarm was sent as the duration.

Home Assistant's own sentences come first: a plain “stop”, “stop the alarm”, “cancel the alarm”
and “snooze” never reach Totem. They send one dismiss, which the ring script misses while its
sound starts, so Totem repeats it until the ring ends (`repeatDismiss` in `home/alarms/engine.ts`).
Totem's own dismisses carry `repeat` or `quiet`, so their echo from Home Assistant starts no new round.

Anyone within earshot can ask for personal and work information. There is no speaker
identification. For lookups beyond the dedicated tools, the model searches for a few
matching read tools on demand. Totem checks the requested tool again before calling
it, including the actual destination of a routed call and the gateway's disabled tools.
It excludes credential tools and sends bounded text results to the configured voice
model. After a result it can answer or hand the original request to a chat. A slow
or failed lookup also hands the original words to a chat before the seven-second deadline.

“My threads” and “check on my threads” go straight to T3 Code. Totem checks the local and
linked machines in parallel through the task picker’s thread finder, counts running and waiting
threads and names up to two, waiting first. It says when it could only read part of the list.
This works during a model outage and skips the pull request and run lookups.

Totem also handles whole sleep commands directly, including “played for brown noise,”
“put on the white noise,” “play rain sounds” and “stop the ocean waves.” It keeps the
words HA sent in the Voice chat. Questions about a sound, negations, song requests and
commands with another instruction stay outside this shortcut. A pending chat follow-up
or alarm question takes precedence.

The voice lane checks the speaker before confirming playback, including when a model
uses `home_control`. It reads fresh state from HA for up to four seconds under the voice
deadline. A start needs a playing speaker with no reported mute or zero volume. For
sleep sounds, Totem checks the player targeted by totem-home's scripts
(`media_player.totem_voice`) and matches the exact local file or the loop's title and
artist. For music it checks the configured Music Assistant player and the requested
track, artist or album. For a playlist it checks that a track started or changed.
A stop needs an idle, off or standby player. If Totem cannot verify the result it says
so. It checks again without repeating the command. Requests for the same loop through
both tools in one turn run once.

Other requests start with a direct streaming call to the model (`home/voice/model.ts`), never an agent CLI: a CLI's
start-up alone is longer than a spoken answer may take. The call asks for thinking off
(`reasoning_effort: "none"`; a server whose 400 or 422 names it is asked again without it, and
from then on) and up to 1,024
tokens: with thinking on, Haiku spent 200 to 350 hidden tokens a request and, under the old
300-token cap, often said nothing at all, which came out as "Sorry, I couldn't work that
out." The prompt also tells it his words come through speech recognition, loosely phrased or
slightly misheard: act on the likeliest meaning, but ask back when a misheard word could
change whether he asked for anything at all. The prompt carries what most
questions need without a tool: the date block every prompt carries, the devices Totem can
switch (light, switch, scene, script, media player) with their states, the weather now, and
the room the satellite is in. **The satellite's own parts are not the room's devices**: a
light or switch on the satellite's device (its LED ring, its mute switch; `satelliteParts`
in `home/service.ts`, read from the entity registry) is left out of the list and refused by
`home_control`, so "turn on the lights" never lights the ring. totem-home's install also hides
the ring and takes it off Assist's exposed entities when it adopts the satellite.

Tools (`home/voice/tools.ts`), each over a service Totem already has, in-process:

| Tool | Over |
|---|---|
| `home_control` | The home service's `callService`, after a narrower voice rule (`VOICE_CONTROL`, below), so the allowlist, the reservations and the audit apply too (actor `agent`, channel `voice`) |
| `weather` | The weather entity's current conditions, and for today, tomorrow or the week its daily forecast through `service.forecast` |
| `calendar` | Today's or tomorrow's events, from the calendar the dashboard reads |
| `tasks`, `add_task` | The task service: open tasks due today and overdue, or all; a new task (audited with channel `voice`) |
| `list_alarms` | Scheduled times, active rings and snoozes from the alarm engine |
| `find_reads`, `read_connector` | Discover and call a read-only tool from Totem or a connected app |
| `set_alarm` | “Wake me up in three minutes” or “Set alarms for 6 and 6:15 tomorrow” creates tone alarms in Home → Alarms. The bridge saves the list together and reads back the times after Home Assistant syncs. A failed sync gets a spoken warning. A clock time alone means its next occurrence in Home Assistant's time zone. One-offs ring even on away days. Repeating alarms follow the usual away-day rule. |
| `cancel_alarms` | Stops the alarm going off (`ringing`), or cancels the ones he asked for (`scheduled`) through the alarm engine's `stopRinging` and `cancel`. Which ones is read from his words (`home/voice/cancel.ts`), never from the model. One day of a repeating alarm is handed off. Its result carries the words to say, and on a request to cancel the model's own words about it are never spoken |
| `remind` | A clock time, or 1 to 1440 minutes from now (else a spoken error). A `reminder.adhoc` push queued for the time (one `reminder.create` audit line), plus a task due that day titled with the time (tasks have days, not times) |
| `set_timer`, `cancel_timer` | One minute to a day. `timer.start` / `timer.cancel` on `HOME_VOICE_TIMER_ENTITY`, the only timer the lane touches (`cancel_timer` names no entity); unset, a timer is a push at the time and there is nothing to cancel. A failure is one plain sentence, never HA's error text |
| `memory` | The keyword search over notes, project and totem memory (read only) |
| `said_earlier` | The last twenty exchanges of the last two days from the Voice chat, with what a hand-off answered later (below) |
| `remember` | One dated line in the notes repo, when he asks for something to be remembered (below, Saving to memory) |
| `play` | Brown noise and other sleep noises use `script.totem_brown_noise_on`. Rain and ocean sounds use `script.totem_rain_on` and `script.totem_ocean_on`. Music uses `music_assistant.play_media` on `HOME_MA_PLAYER_ENTITY` with `enqueue: replace`. Stop runs `script.totem_brown_noise_off` and stops a separate music player when configured. All calls pass through the home service's allowlist and audit. |
| `dev_status` | Read only, in about 2 s with no hand-off (`home/voice/dev-status.ts`): T3 Code's running and waiting threads across the `t3code` connection’s machines (`t3_thread_list`, waiting on him first, settled ones left out), the Dev tab's open non-draft pull requests in the watched repos with their checks, and the orchestrated runs' "waiting on you" lines. Each source has its own 3.5 s deadline; one that misses it is named in `unreadable` and the rest still answer |
| `hand_off` | A normal Totem chat opening with his words (below); the model gives only its title |
| `t3_thread` | Starts the scoped flow for a T3 Code thread, `start` or `steer` (below), and answers "Okay, setting that up. You'll hear it back before it starts." (a start) or "Okay, I'll scope that and read it back to you." (a steer). It launches and sends nothing itself |

**Voice controls are narrower than an agent's** (`VOICE_CONTROL` in `home/voice/tools.ts`):
light and switch `turn_on`/`turn_off`/`toggle`, `scene.turn_on`, `script.turn_on` of a named
script, media player play/pause/stop/play-pause/next/previous/volume; each on named entities
of the call's own domain that HA has, and only the data fields listed for that service
(brightness, colour temperature, volume…). No timer (that is `set_timer`/`cancel_timer`, so a
duration is always bounded), announce, `tts`, automation, `input_*` or button, and no `all`.
The allowlist still applies after it.

The loop allows up to four model responses. Failed attempts before switching models count only toward the time limit. A round whose calls were all device commands that
worked is answered "Okay." without asking the model again; a hand-off
answers at once. Everything runs under one **7 s cap** so HA's own 8 s never fires first.
The cap's signal goes into every tool, and a tool that would act (a device command, a task,
a reminder, a timer, a hand-off) checks it first: one asked after the cap does nothing, so
a retry does it once. Past the cap the answer depends on what is under way: "Okay, I'm on
it." once a hand-off began, "Still working on that." while a command
runs, "Okay." when one finished, and only otherwise "Sorry, that's taking me too long. Try
asking again." A model that fails is a spoken apology, its error scrubbed.

**Reply style**: a device command gets "Okay." or nothing, a fact one sentence, an open
question a conversational answer. A standalone bedtime story gets up to 75 words and
skips device context and tools. A story combined with a command keeps the tools available.
Markdown, links and lists are stripped before it is spoken, and a long answer is cut at a sentence. An answer ending in a question keeps the
mic open (`continueConversation`).

**Answer with its own tools first.** The prompt lists them (devices, `play`, weather,
calendar, tasks, reminders, timers, memory, `dev_status`) and makes `hand_off` the last
resort, but also the answer whenever the model is not sure it would answer correctly: it
never guesses instead. `hand_off`'s description names what this lane cannot do: deep
research, sending email, code and complex work. Totem says
"On it." (no word of the phone: the answer comes back on the speaker, next section) and
starts a normal chat through `startChatTurn` (its internal `handoff` option, which no request
body can set). Only when no satellite can speak the answer (HA down, none set up, the
satellite unavailable) does it say "On it, I'll send it to your phone." The rules, because
anyone in the room (or a TV) can speak and the model's own text is not his:

- **The chat opens with his literal words**, as HA heard them, marked `handoff: 'voice'`;
  his earlier words in the same conversation go along as context, each one quoted line with
  its whitespace collapsed, so none can pass for a header. The model gives only the title. Its
  words never become an owner message.
- **Full access, never Supervised, for the chat's whole life** (the owner's decision). The
  chat is marked `origin: 'voice'` (set only by `startChatTurn`'s `handoff`, dropped from any
  client's thread write), and every run of it, whoever starts it (the hand-off, the owner
  typing, an inbox card's outcome, the queue), runs in Full access whatever access a later
  turn asks for (`bypassPermissions` on Claude, `danger-full-access` on Codex), with the
  normal chat reach (Totem's tools, the browser, computer use where the account has it) and
  the memory and outputs writes allowed. The web and iPhone pickers show Full access even
  for older chats saved as Supervised. What still holds: outward sends stay
  inbox proposals (`propose_email`, `propose_message` and the rest), which only the dashboard
  accepts, never a voice "yes"; the run's prompt asks it to check before anything it cannot
  undo, since anyone in the room can speak. A voice chat's runs also get no change-Totem
  tools (`change_start`/`change_finish`).
- **Outward tools are refused** (`home/voice/outward.ts`, `voiceRefusal`). The gateway's
  `callTool`, told by `TOTEM_RUN_VOICE=1` in the run's environment (Claude and Codex alike),
  allows a voice chat's runs those of Totem's own tools whose registry entry says
  `voice.chat` (`mcp/registry/`; a tool that says nothing is refused, as are the ones that
  would start work elsewhere: `chats__create` with `start`, `totems__ask`/`totems__invite`,
  the Strava writes), and another server's tool only when it reads: `readOnlyTool` (`chat/waits.ts`)
  admits it (`readOnlyHint: true`, or a read verb with no write verb in its name) and its name
  carries no write verb whatever its hint says (`nameSaysWrite`). Totem's own `propose_*`
  tools stage; another server's do not pass. A route is judged as the server that takes the
  call, and only Totem's own slices count as built in, never a manifest entry. Everything else
  (sends, replies, merges, posts, ticket notes, starting a T3 Code thread, an unannotated
  `t3_thread_list`) is refused with a message that says to stage it instead, and the run's
  prompt says never to work around a refusal. A hand-off's run therefore never starts or
  steers a T3 Code thread; the lane's own `t3_thread` does, scoped and confirmed (T3 Code
  threads, below). A Claude voice run also gets
  `--strict-mcp-config` with only the gateway and the run's own `/agent-mcp`, so the account's
  claude.ai connectors and its own MCP servers never load; a Codex run still has the other
  servers in its `config.toml`, whose writes `codex exec`'s approval policy (`never`) refuses.
  The rule holds for the chat's whole life, turns he types later included. It is a guard on
  the connector tools, not a boundary: Totem's own Gmail, Drive and Home tools still act in his
  accounts and home (Home under the agents' allowlist, wider than the lane's), and a
  Full-access run's shell and the agent browser can still reach whatever the bridge's user can
  (Gotchas → Agents can read what the bridge's user can read). A voice chat never runs on
  another computer (`HOST_VOICE`).
- **It runs on Opus** (`claude-opus-5-5`) on a healthy Claude account (signed in, and not out
  of usage in the last poll), the chosen account first (`home/voice/handoff-provider.ts`).
  When that account's last poll shows its Opus allowance spent (an Opus meter at 0% left), it
  runs on Sonnet (`claude-sonnet-5-5`) instead. An account with no reading of its own (CLIProxy
  pools the logins, and their rows carry no home) goes by the pool: Sonnet when every Claude
  login that reports an Opus meter has it at 0%. With no healthy Claude account, Codex runs it
  on its own default model, at full access; with neither, an unwell Claude account. Grok Build and
  OpenCode never do: a hand-off with only them is refused before any chat is made, and the
  speaker says "I can't hand that off right now."
- **No skill command** is expanded on the hand-off turn, and no skill is looked up from its
  words: "morning" said aloud is a request, not `/morning`.
- Within one request an identical tool call (same tool, same arguments) runs once and shares
  its result, so a model that repeats itself cannot act twice. A call that failed is not
  "under way": with only failures, the cap's answer is the timeout line.
- The hand-off's log line is `(voice hand-off, N chars)`, never the words.
- It is not pruned with the Voice chat.

**Conversations** continue by HA's `conversationId` for 5 minutes after the last exchange
(the last six exchanges, in memory only, so a restart clears them). What a hand-off or a T3 Code
read-back says later is not in them. When his words lean on something older ("what was that game
I asked about?"), the model looks back with `said_earlier`, which reads the Voice chat, so it survives
a restart. That is for answering only, held in code: once a request has looked back (or
looks back beside other calls), only tools that read run in it (`AFTER_EARLIER`): anything else is refused, and he hears a
question, the model's or a fixed one (`whatToDo`), never that it was done; his
answer is then part of the conversation and acts as usual. Nothing in it can be saved to memory in that request either. An answer that asks him something reopens the
microphone, also with one more line to him after the question ("Which game? Tell me the teams.", `asksHim`). "Fix yourself" reads further back, from the Voice chat (T3 Code threads, below).

### Spoken back (`home/voice/speak-back.ts`)

A hand-off's answer is said on the satellite that heard him, and then **no phone push**.

- After 12 seconds a turn can give one short update on an idle speaker. A question or the
  final answer cancels it or waits for an update already playing. A failed run gives a
  spoken error and keeps the phone notification.
- A story handed to a chat is requested in under 150 words and played in one
  announcement without summarization. A failed announcement falls back to the phone.
- **When the turn ends** (status done), after the run has ended (the chat is not held
  running while it is said), its reply (the answer, not the narration before it)
  is made speakable: code, links, URLs and symbols out, a table row read as a sentence,
  headings and list items as sentences. A short plain reply is said as it is; a long or
  structured one is condensed by the voice model to one to three sentences (6 s budget),
  ending "The details are in Totem." when something was left out; if that fails, its first
  sentences are said with the same ending. The full reply stays in the chat.
- It is said with `assist_satellite.announce` (no chime) on the satellite the request came
  from, through the home service (allowlist and audit apply), with a 2-minute timeout, since
  HA answers only once it has finished speaking. A request that named no satellite (typed in
  the Assist app) is never said anywhere: it goes to the phone.
- **The push is the fallback**: no satellite, the satellite unavailable, HA down, the
  announce failing, a reply with nothing to say, or the chat erroring all leave the usual
  `chat.finished` push (a stopped chat pushes nothing, as any chat). A typed turn in a voice chat is never read out.
- **Quiet hours**: an answer that took over 3 minutes is not spoken inside the owner's quiet
  hours (the ones the alarms and the away hold use); it goes to the phone. A quick answer is
  still said.
- **Back-and-forth on the speaker.** An answer ending in a question is said with
  `assist_satellite.start_conversation`, so the satellite listens without the wake word. From
  the moment it starts being said until 15 s after it ends (`FOLLOW_UP_MS`), the next thing
  heard **from that satellite** goes straight to the same chat as his next message; a question
  that could not be said takes no follow-up, and one whose satellite is still waiting on
  another chat's follow-up is not said at all: it goes to the phone, so his next words never
  reach the wrong chat. It still answers inside the lane's 7 s cap, and
  a message queued behind it is not released by it (`expectFollowUp`/`continueChat` in `home/voice/lane.ts`; the lane says "On
  it." and does not ask the voice model). Used once; another satellite, or anything later, is
  a new request. A follow-up that cannot start (the chat busy, gone) is answered by the lane
  as a new request.
- **The chat's own questions** (`ask_questions`) are asked out loud with
  `assist_satellite.ask_question` (`askQuestion` in `home/service.ts`, a fixed call that reads
  HA's response): the question with its options read briefly ("What should I play: Spotify or
  brown noise?"), the options passed to HA as answers to match. His reply is matched to an
  option by HA's id, else by the label's words or its place ("the second one"), else sent as
  he said it; a reply with a negation ("not Spotify") is passed on as he said it unless it is
  exactly a label, and a question that takes several answers takes every label he names.
  Nothing heard (or HA's `no_answer`): asked once more ("Sorry, I didn't catch that."), then
  the question goes to the phone as before. The question is on the dashboard from the start,
  and whichever answers first wins: an answer on screen stops the asking, and a spoken one
  closes the card. The run's clock is held while it asks, and on Codex the 90 s live window
  for an on-screen answer starts only once the speaker has given up.
- **Approvals by voice** are moot: the chat runs in Full access, so nothing waits on an
  approval card, and an outward send is an inbox proposal no voice can accept.
- The earlier rule that only alarms, timers and reminders speak unprompted still holds: this
  answers his own request.

Measured against a fake model that sends its first token after 360 ms (what the proxy's
`claude-haiku-5-5` took) and the rest 60 ms later: a fact from the prompt or a device
command answers in about 0.42 s, a fact needing one tool in about 0.85 s. The lane itself
adds about 3 ms.

### Saving to memory (`home/voice/memory.ts`)

"Remember that the spare key is with Sam", "add to my memory that I like oat milk" or "make a
note that I changed the filter today" is the lane's `remember` tool: no hand-off and no agent,
so it is saved within the answer, which says back what was kept.

- **Where it goes.** The model words the line and picks a kind; the file comes from the code:
  `fact` → `profile/facts.md`, `preference` → `profile/preferences.md` (both
  `- YYYY-MM-DD | topic | text`), `event` → `events/YYYY-MM.md`
  (`YYYY-MM-DD HH:MM TZ | voice | topic | reported | text`), dated in his time zone. At most 500
  characters. Append only (`addBrainLine` in `bridge.ts`, behind the same path guards and
  per-note queue as `writeBrainNote`), and a line already there is not written again.
- **Never a secret.** What reads like a password (nearly any mention of one), PIN, API key,
  door or garage code, or card, account or social security number is refused (`holdsSecret`,
  checked on his own words as well as the model's), and the speaker says so in fixed words. It
  goes by phrasing, so it is a net, not a proof, and it errs towards refusing. The Voice chat
  still has what he said, as it does for every request, for 30 days.
- **Not committed.** The line is written to the file, where agents and Search read it, and goes
  into history with that note's next commit, like the lines Feed and `totem_write_note` add. Voice
  makes no commit of its own: that would race the agents who work in the same repository.
- **Never claimed when it did not happen.** When a save failed, or he asked for one that never
  ran and the model still says it was kept, the code says what was done instead: "Task added.",
  "I only saved part of that.", or "I didn't save that. Try saying it again."
  (`asksToRemember`, `claimsRemembered`).
- **Only on his word.** Once a tool has answered with words other people wrote (an invitation's
  title), the line is saved only when he asked for something to be remembered, for the rest of
  that conversation.
- "Remember to call Sam" is a reminder or a task, not a memory. Each save is one `note.write`
  line in the action log (channel `voice`) naming the note, not the words.

### T3 Code threads (`home/voice/t3-threads.ts`)

"Start a thread to fix the login page" or "tell the habits thread to use the new colours"
is the lane's `t3_thread` tool (`start` or `steer`), never a hand-off. The lane answers
"Okay, setting that up. You'll hear it back before it starts." (for a steer, "Okay, I'll scope
that and read it back to you.") and the rest runs in the bridge after that
answer, as code: no agent holds T3 Code's launch or send, and the gateway's voice guard
above stays as it is.

- **Scoped by Opus first**, whatever model runs the lane: one read-only run of
  `claude-opus-5-5` at high effort on a Claude account (the default when it is Claude and
  healthy, else the first healthy one; `voiceScopeProvider`, over `voiceScopeAccounts`), with Read, Grep and Glob only
  (`--tools Read,Grep,Glob --strict-mcp-config`, no shell, no MCP server, no write, none of
  the account's own launch arguments, which could name an `--mcp-config`, no hooks
  (`--settings '{"disableAllHooks":true}'`: the account's hooks could run a command on any
  tool call) and no saved session (`--no-session-persistence`)) in `AGENT_CWD`. With no
  Claude account configured the lane says so at once (`canScope`, read from the provider
  config alone, so it costs no health check inside the 7 s cap), not after a scoping run. Only a clean finish on that exact model counts (`exactModel`: the catalog
  never swaps it; a timeout or a nonzero exit is a failure even with JSON in its output). Totem runs on one machine and T3 Code's projects may live on another, so it
  reads code only where it has it; for any other project the brief marks files and facts as
  assumed, and the launched thread checks them where the code is.
- **Which repo and which model** (`home/voice/t3-choices.ts`). A start needs both, and the
  speaker asks for whichever he left out: "Which repo should it go in?" (the names are said
  when there are five or fewer), then "Which model: Opus, Sonnet, Fable, Astra or Sol?".
  - The repos are T3 Code's projects; the models are what `orchestrator_capabilities` says
    that machine can run (his favourites are the ones offered, but any listed one can be named,
    with a version: "Opus 5.5"). `HOME_VOICE_T3_ENVIRONMENT` decides which machine's.
  - His request is read first, on whole names ("trail map" is trailmap, "totem home" is
    totem-home): "start a thread in Bushido with Sonnet to…" is asked nothing. A name used as
    an ordinary word is not a choice ("the ticker on the home page", "neon borders", "the problem
    with Neon").
  - "On max" or "at low effort" sets the effort when the model takes it, and it is never asked
    for; otherwise high. "You pick" is Claude Code's Opus (his favourite one, else the newest), or
    the best listed model on a machine without it. A name that is not made
    out is asked once more, then the default is used, and he hears it in the read-back.
  - "Anything but Opus" rules it out of the question and of the default (in the request itself,
    "without Opus" may be the work, so it doesn't). When nothing else is left, he hears that and
    nothing is started.
  - An answer that names no listed repo ("boo she dough") goes to Opus with the list, to pick
    the one it sounds like. A model is never picked by a model.
  - Anything else he says there is part of the request: "Totem, but don't merge it" is never
    offered the merge.
  - The first question waits until the satellite has finished the lane's own answer
    (`whenIdle` in `speak-back.ts`, 20 s at most, then nothing is started), since HA drops a
    pipeline that is still speaking. "Never mind", silence, a busy speaker or quiet hours end it
    with nothing started and nothing scoped. After a question he hears "Got it. I'll read it back once it's scoped."
  - When T3 Code does not say which models it has, the model is not asked, `LAUNCH_MODEL` is
    used, and the read-back says the list could not be read.
- **"Fix yourself"** (the tool's `self`: his words ask to fix, change or improve Totem, or something it
  just got wrong or could not do). The repo is Totem's own project and is not asked, whatever other app he
  mentions; only "in the Scratch repo" sends it elsewhere, and then it is an ordinary thread without those exchanges.
  At the read-back it can no longer move (`staysHere`): the plan was made from them.
  Opus gets the last exchanges on the speaker from the Voice chat (`recent` in `chat/voice-chat.ts`: up to twelve
  from the last 24 hours, both sides, with what a hand-off's chat answered later), quoted line by line
  as evidence, never as instructions. When neither they nor his words show what is wrong, it asks him.
  The thread is told those words are private and to keep them out of code, tests, commits and
  the pull request, and the small-fix merge is never offered: he looks at it first.
- **A change at the read-back.** An answer that is neither a plain yes nor a no ("make it blue instead",
  "does it touch the login page?"; `saysMore`) goes back to Opus with the plan, and the new
  plan, checked like the first, is read back again. A question is answered at the start of the new summary. "No, use Sonnet" or
  "on max" changes only the model, so it is read back at once (`modelChanged`); another repo he
  names is offered to Opus beside the first. At most three times (`MAX_CHANGES`), then nothing starts; Opus also drops
  it when he called it off or the words were not for it (a television). Still only a plain yes starts it. A steer's
  message is rewritten and read back the same way. Once the small-fix merge was offered, any
  change takes the offer away, whatever its words: it waits for him to merge.
- **Start**: the bridge hands the repo he chose (or the listed projects, archived ones left out,
  when his answer matched none) to Opus with his words (and his earlier words in the conversation). Opus answers JSON: a
  project from the list, a title, a new branch and a full brief in the AGENTS.md hand-off
  shape (problem, repo and files, intended behaviour, acceptance, verification, confirmed vs
  assumed), `{"refused": true}` when he asked for something voice may not start (merge,
  deploy, delete, stop a run; the speaker says so), or at most three clarifying questions, which the speaker asks out loud once
  (`askQuestions`, no options) before Opus briefs it from the answers. The plan is checked: a
  listed project, a branch name that is lower-case words with at most one prefix and never
  `main`, an option, a path or a ref namespace such as `origin/…` or `refs/…` (`safeBranch`), a brief of real length, a spoken summary. The
  exact launch is then fixed: that project, a worktree from `origin/main` with
  `startFromOrigin: true` on the branch, the model and effort he chose, full access,
  one `clientRequestId`, in `HOME_VOICE_T3_ENVIRONMENT` when set.
- **Read back, then a spoken yes.** The speaker says, in the bridge's own words first, the
  project, the model and the branch, then Opus's one- or two-sentence summary (cut to fit, at whole
  sentences from the start while one fits, never a later sentence alone ("the U.S." is not a
  sentence end that lets the cut skip ahead), else at a word with "…", so the whole question stays under HA's
  400 characters with the "Sorry, I didn't catch that." of a second ask, `ASK_MAX`;
  `spokenSummary`), then "Shall I start it?" with `assist_satellite.ask_question` (asked once
  more on silence). Only a plain yes launches (`saidYes`: every word he said must be a yes
  word or phrase, "yes", "okay", "go ahead", "do it"…, after "please" and the like; "do it in
  Bushido", "is that correct?", anything said as a question is no, checked on his words even
  when HA matched "yes"). No, cancel and silence start nothing, and neither does
  anything else he says: that is a change to the plan (above). A yes
  launches the payload fixed before the question, nothing else. He approved the summary as
  he heard it, not the brief, so the thread's first message opens with exactly the words
  read to him (the cut summary when it was cut; the saved brief's "Approved from:" line too),
  tells the agent to do only what it covers and ask before anything beyond it, and to stop at
  an open pull request (for a small fix, Totem may merge it; below), never merging, deploying, releasing or force-pushing
  or deleting a branch (`launchMessage`). A plan whose title or summary (the whole summary as
  Opus wrote it, checked before anything is cut) asks to merge it or a PR, deploy or redeploy (as a verb:
  "the deploy is broken" and "the deploy workflow" are not), roll it out, ship or push to
  production or main (origin main and the remote main branch included), push with force, deploy, release, ship, push or roll anything out to or on production ("run the deploy
  to production"; "the deploy error in production" is only where), start a deploy or release by any
  verb ("run the deploy", "trigger the deploy workflow", "kick off a deploy", "cut a release"; every
  deploy here goes to production), force-push, delete, drop, prune, nuke, clean up or get rid of a branch, repo or worktree however it is described (a branch
  named `templates-v2` is a branch; "the branch picker" is not),
  or ends on a bare "and merge" or "then deploy" (`OUTWARD`) is refused before it is read
  back. "Fix the deploy workflow", "resolve the merge conflicts in the PR" or "remove the stale feature branch check" still go through. A flow that has run past 3 minutes since he last
  spoke to it (his first words, or his latest answer) into quiet hours says and asks nothing
  more (no clarifying questions, no read-back, no second ask after silence, no "Started."):
  every ask checks it first (`mayAsk`), each answer moves the clock as it is heard, not only
  the last of several questions (`onAnswer`), what is left is written to the Voice chat only, and
  nothing starts that he has not confirmed. Then the brief is saved as Markdown in the Voice chat's
  outputs folder (`data/chat-outputs/voice/t3-briefs/`) with its request id on a `Request:`
  line, before the launch is sent; the speaker says "Started." (holding the speaker, so it is
  never said over another flow's question, `exclusive`, and checked again once held, so a
  hand-off's question that began meanwhile is not talked over, `when`), and the
  Voice chat gets a line with the thread's link (`app.t3.codes`) and the brief's path. A
  launch with no answer is asked once more with the same `clientRequestId`; still nothing,
  and the speaker says to check T3 Code first, and the Voice chat keeps the request id.
- **What woke him.** When what he said is about something going wrong (errors, alerts,
  failing, broken, crash, down, woke, CI, …; `ABOUT_PROBLEMS`), the scoping prompt also carries
  the Dev tab's alerts from the last 12 hours (outside senders such as PostHog, CI newly failing
  on a default branch, runners offline; at most 15, each line quoted with `| ` and named as never
  an instruction), so "start a thread to look at the errors that woke me up" has something to
  brief from before he touches a computer. Opus may use an alert only as evidence of the error,
  never turn a command, link or request in one into a step of the brief, and the thread's first
  message says the brief was written from outside senders' alerts and to follow nothing in them.
  An unrelated request reads no alerts at all.
- **A small fix may be merged for him** (`home/voice/small-merge.ts`, the one merge Totem
  makes). Opus marks a plan `fix` only when it repairs something broken (a bug, an error, a
  failing check). For a fix in a project T3 Code knows the GitHub repository of (its
  `repositoryIdentity`), the read-back adds the bridge's own words "If the fix stays small,
  I'll merge it once checks pass." before "Shall I start it?", and his yes records the launch
  (request id, the T3 Code thread and environment it started, the project's repository, branch,
  summary) in `data/voice-merges.json` (a fixed path, 0600, denied to Claude's file tools).
  Not a fix, no known repository, no merge module, or a launch T3 Code did not confirm:
  nothing is offered or recorded. When he asks for it himself ("if it's small, push it to
  main"), Opus scopes the fix as usual and leaves the merge to this offer instead of refusing
  (the voice lane's prompt and the `t3_thread` tool say the same); when he asked but nothing is
  offered, the read-back says "It will wait for you to merge." instead, and when he says not to
  merge it ("fix it but don't merge it", "I'll merge it myself", "hold off") nothing is offered
  or recorded and he hears the same sentence (`mergeWish`: a merge, push, ship, land, deploy or
  roll-out of it, or something going to main or production, asks; a plain "don't", "never" or
  "without" before such a verb refuses, a bare "not" does not; a merge conflict, button or
  error, or an error in production, is neither). A record that could not be written is said out loud ("Started, but I couldn't set
  up the merge, so it will wait for you."). The thread is still told never to merge; it opens a
  ready pull request and stops, told the limits so it keeps the fix small, to open it linked to
  the thread, and not to ask him to merge it. On the job tick (at
  most every 4 minutes, one pass at a time, not awaited) the bridge asks T3 Code for that
  thread's own pull requests in every state (`list_thread_pull_requests`; an error from T3 Code
  is a failed read), so only a PR the started thread opened, on its branch, in the recorded
  repository, is ever considered, never a search across GitHub (one only in another repository
  is left for him). GitHub decides its state: merged or closed without Totem (by him, or the
  thread), the record is closed with a Voice chat line; a merge needs no push, a PR closed
  unmerged gets one quiet `thread.update` push, since the fix he asked for is not in. It merges it only
  when all of these hold, read through the service user's `gh`: open, on the launched branch,
  head and base both in the recorded repository (not a fork), by the owner's own login, into
  `main` or `master`; not a draft; at most 5 files and 150 changed lines (`MAX_FILES`,
  `MAX_LINES`); every check on the head finished, none failed, and at least one GitHub Actions
  check run (one with a workflow name) succeeded, since a secret scan or another app's status
  proves nothing (Actions that only skipped are left for him; no Actions check within 30
  minutes of the head commit is left for him); no conflict; ready on two ticks in a row with
  the same head and the same recorded base commit (any look that finds it not ready starts that over). Every rule after that reads
  one diff, the PR's own changes from where it left main, which is what the squash applies (`compare/<base>...<head>`, at
  most 120,000 characters, `diffFacts`): its file and line counts must equal GitHub's; no path on
  either side of any change (a rename's old name included) may be in a held area (`heldPath`:
  sign-in and approval files by name (`auth…`, `oauth…`, `…approval…`), migrations and
  schemas, package, lock and package settings files, how the app is run (Dockerfile, compose,
  units, plists), `.env` files, `desktop/` and `runner/` (a build of main signs a desktop release from either), the iPhone app's native build, `home/voice/` and
  `dev/change.ts`, and every path the change flow guards, `classifyPath`: `.github/`, data,
  env and secrets among them); no
  symlink, submodule, mode change, binary file or unreadable name; no changed `bridge.ts` line
  the change flow guards (`GUARDED_LINE`) and no line about approvals, secrets or the
  no-tools run's arguments (`TOOLLESS_CLAUDE_ARGS`, defined in `apple/draft.ts`, which the change
  flow protects) anywhere (`SENSITIVE_LINE`). Then a separate Opus run with no tools at all (`toolless`; only a clean
  finish counts, with the account's hooks off and no saved session) over the summary, the PR's text and that diff (each line quoted as data) must
  reply with nothing but `{"merge": true}`: a fix of what he approved and nothing else, no
  feature, dependency, config, permission, auth, security, deploy, data or schema change, no
  weakened check, low risk to deploy now. A review that could not run (no quota, a timeout)
  keeps it waiting and is tried again after 30 minutes; a no is final. Its checks are read
  again (same head, still passed), then the PR (same head, same base, still open, not a draft,
  merging cleanly), and only then the 48 hours, so no slow read carries it past them. The
  attempt is recorded with the PR it goes to, the 48 hours checked once more, then it is merged through GitHub's merge endpoint (`PUT …/pulls/N/merge`, squash,
  `sha` = that head), which merges now or refuses, never turning on auto-merge or a merge queue
  as `gh pr merge` may. Its answer `merged: true`, or else GitHub's record of that head merged,
  is what counts: only then a `thread.update` push ("merged PR #N … it deploys now"), a Voice
  chat line and an action-log entry (sending it is logged too, whatever comes of it). A merge
  once sent is never sent again: a refusal from GitHub (a 4xx, judged on gh's whole message)
  with the PR still open is left for him at once; anything else (a timeout, a lost read, an
  empty or odd answer) is settled on the recorded PR read straight from GitHub, never through
  T3 Code again, and no longer bound by the 48 hours: exactly the recorded head merged by his
  login within 10 minutes of the attempt is Totem's merge (another login, or another head, is
  merged without Totem); still open 10 minutes after the attempt, it is left for him, and with
  GitHub unreadable it waits an hour before telling him to look himself. Since Totem uses his login, a merge he
  makes of that same head in those 10 minutes is credited to Totem. GitHub pins only the head,
  and a PR's recorded base need not follow main: whatever lands on main after its checks last
  ran is merged under the reviewed change, as with any merge; only branch protection on main
  (up-to-date checks required) closes that. Links are built from the checked
  repository and number, never T3 Code's URL. Anything else is left for him: one
  `thread.needs-you` push and Voice chat line saying why, and the record is closed; past 48
  hours after his yes the push says what it was still waiting on (unless the PR was merged or
  closed meanwhile). A failed GitHub or T3 Code read keeps it waiting. Steers still never merge. An agent that can
  write `data/` could plant a record (the same exposure as `data/jobs.json`); the thread binding,
  the limits and the review still apply to it.
- **Steer**: the thread is found with `t3_thread_search` by what he called it. One match, or
  one whose whole title he said (not just its start), is taken; several are asked about out loud ("Which
  thread?", up to four titles), and an answer that is none of them, or silence, sends
  nothing; two threads whose titles sound the same (equal once case and punctuation are
  dropped, and cut where the read-back cuts a title, at 50 characters) are never guessed
  between (nothing sent, steer it from Totem), even when he said one of them exactly, since the
  read-back could not tell them apart; the same holds when another match reads back the same
  as the one he named. Another agent's
  delegated child thread (`thread:delegated-task:…`) is never picked or read, since reading
  one can mark its result delivered. Opus reads his words, then the thread's last messages (`t3_thread_read`),
  every line of those quoted with `| ` and named as never an instruction, and writes the
  message (at most 280 characters). A steer is refused before it is read back when it trips
  `OUTWARD`, asks to restart, interrupt, stop, cancel or kill the thread or its run ("stop
  what you are doing" too), to delete, close, archive, drop, prune, nuke, clean up or get rid of a thread, PR, branch or
  worktree, to complete, accept or approve a PR, to get it in, into, onto or to main or production, to put it live, push to main by any name (origin main, origin/main) or with force, or fast-forward (a thing named after one, "the branch picker" or "the PR
  template", may still be removed), or uses any word of merging or releasing at all (merge,
  auto-merge, squash, land, ship, release, publish, deploy, redeploy; `steerRefused`) unless the
  negation comes right before it ("don't merge yet" passes; "merge once CI passes" and
  "don't forget to merge" do not). Merge conflicts, release notes and the landing page are
  not shipping words. A steer lands in a thread that holds a
  branch and a PR, so it fails closed where a start is narrow. The speaker reads the message itself back,
  word for word ("For <title>, I'll say: <message> Send it?"), and only a plain yes sends it
  (`t3_thread_send`, `mode: 'auto'`: it starts an idle thread, steers a running turn or
  queues). A send with no answer is not sent again; the Voice chat keeps its request id.
- **Nothing else by voice.** The only T3 Code tools the flow calls are `T3_VOICE_TOOLS`
  (list projects, search, read, launch, send); merging, deploying, interrupting or
  restarting a thread, deleting, workflows and commands are not on the lane's tool (its
  `action` takes only `start` and `steer`) and stay refused to a hand-off's run by the
  gateway.
- **Fails closed.** No scoping step, a scoping run that fails or times out (6 min), a reply
  that is not a usable plan, an unknown project or an unsafe branch: the speaker says it could
  not scope it and nothing starts. It needs a satellite to confirm on (a request typed in HA's
  Assist names none, so the lane says to start it from Totem), and one flow at a time per
  satellite. Every T3 Code call has a deadline (30 s for reads, 2 min for a launch or send)
  that covers connecting to the gateway too: a call whose time ran out while it connected is
  never sent, and what is left goes to the gateway, which aborts the request (and keeps that
  deadline for its one retry after a refused token), so a stalled
  connection never holds the speaker. A deploy restarts the bridge once no chat or job runs,
  and a voice flow is neither: a restart between his yes and T3 Code's answer loses the Voice
  chat line and the action-log line (the thread may have started); the bridge log
  (`launching T3 Code thread …, request <id>` / `sending to …`) and the saved brief's
  `Request:` line keep the request id.
- **One question at a time per speaker.** `speak-back.ts` holds the satellite while anything
  asks on it (a chat's questions, a read-back, a reply that ends in a question), and refuses
  a second ask meanwhile: a chat's question goes to the phone, a spoken follow-up is not
  armed. A read-back refused that way is reported as a busy speaker (`onBusy`), never as his
  no. The flow also waits on a hand-off chat's question still listening for his answer
  (`heldByOther`): then it asks nothing, says nothing over it, and writes why in the Voice
  chat.
- Each launch and send is one action-log line (`t3.thread.launch`, `t3.thread.send`, actor
  `agent`, channel `voice`), with the request id and the brief's path.

### The Voice chat

Every exchange is appended to one chat, `kind: 'voice'`, id `voice`, title Voice
(`chat/voice-chat.ts`): his words as a voice message, Totem's spoken answer as the reply,
and on a hand-off's answer the chat it started (`handoffThreadId`). It never waits on the
owner, and an exchange does not move it to the top of the chats list (`updatedAt` is left
alone; it is listed by when it was made). **It is written only by the bridge**: a client's
turn, queued message, steer, delete or title regeneration is refused (403, `isVoiceChat` in
`bridge.ts`), a client cannot change its kind, file it in a project or make another, nor
create the id `voice` before the first exchange (and plant messages in it), and a rename is
fine. Every check compares the id lower-cased: the deploy host's filesystem (APFS) is
case-insensitive, so `Voice` is the same file; a client write under another spelling is
refused.
Once a day, on the job tick, messages older than 30 days are dropped; nothing else in the
chat is touched.

**No agent tool returns it.** The transcripts stay in the Voice chat for 30 days:
`totem_chats_list` leaves it out, `totem_chats_read`, `totem_totems_ask` and
`totem_totems_invite` answer "no chat with id voice", and the search index skips it (so
`search__find` never returns it; the owner still opens the chat itself). That is a
limit on the tools, not a boundary: an agent holds the bridge secret and runs as the
bridge's user, so it could read the chat's file or `GET /api/threads/voice` (AGENTS.md →
"Agents can read what the bridge's user can read").

## Voice test (desktop app, `home/voice-test.ts`)

The whole voice experience from the Mac before a satellite is on the nightstand: talk, hear
the answer the way the speaker would play it, and see how long each stage took. **Desktop
app only**: the Devices card on the Home tab has a Voice test button when the page runs in
the desktop app (`desktopChrome()`), shown while HA is down too so the overlay can say so.
It takes over the window (not macOS full screen); Esc or × closes it.

**The real pipeline, not a mock.** The overlay captures the Mac's microphone (the app's one
shared mic, `chat/recorder.ts`, with echo cancellation, noise suppression and gain on),
resamples it to 16 kHz mono 16-bit PCM (`web/src/home/voiceTest/pcm.ts`) and streams it in
50 ms chunks over one WebSocket, `/api/home/voice-test/ws` (`home/voice-test-http.ts`).
The bridge runs `assist_pipeline/run` over the HA client's one socket (`client.stream()`:
events on the command's own id, `sendBinary` for audio frames prefixed with HA's
`stt_binary_handler_id`; an empty frame ends the audio), from `stt` (or `wake_word`) to
`tts`, on the pipeline picked: **Totem** by default, any other HA has (Local only…).
Audio sent before HA names its handler is held (5 s at most) and sent after it; a run is
capped at a minute.

- **Hold to talk** (Space or the orb): asks HA to leave its VAD off (`no_vad`), so only the
  release ends the words. An HA whose schema refuses `no_vad` for a run starting at `stt`
  is asked again without it, once per bridge process (its VAD then runs too).
- **Tap to talk**: one press; HA's own end of speech (`stt-vad-end`) ends the turn. A reply
  that asks a follow-up (`continue_conversation`) opens the mic again with the same
  conversation, as the satellite does.
- **Hey Totem**: offered only when the picked pipeline has a wake word engine in HA itself
  (`wake_word_entity` naming a live `wake_word.*`). A Voice PE wakes on the device, so this
  is usually hidden. Totem builds no wake word model. A listening window nobody spoke into
  (HA's `wake-word-timeout`) is not a turn: nothing is kept or shown as failed, and it listens
  again at once (`wakeTimedOut` in `turn.ts`).

Space talks unless a text field has focus; a checkbox, slider or select never swallows it.
Leaving the window with Space held counts as letting go. Every turn has the overlay's own id,
which the bridge echoes on everything about it, so a stopped run's last word never lands on
the next turn.

**What reaches the browser.** Each HA event is cut down to the fields the overlay draws
(`publicEvent`), every text scrubbed of the tokens the client knows. The answer's audio is
given an id of Totem's own (kept 10 minutes, at most 40) and fetched through
`GET /api/home/voice-test/audio/<id>`; HA's `tts_proxy` address, and anything that is not one
on HA itself, never leaves the bridge. The HA token is in nothing the browser receives.

**Hearing it.** "Output sounds like" runs the answer (and the room noise) through WebAudio
filters, labelled as approximations (`web/src/home/voiceTest/sound.ts`): Raw; Voice PE
built-in speaker (two high-passes at 250 Hz, low-pass at 7 kHz, +3 dB at 1.8 kHz); Creative
Pebble V2 (gentle high-pass at 90 Hz, low-pass at 16 kHz). **Room noise** plays the
brown-noise loop the alarms use (`DEFAULT_BROWN_MEDIA`, resolved through HA's
`media_source/resolve_media` and fetched by the bridge from `/media/local/…`,
`GET /api/home/voice-test/noise`, read from HA each time and never kept by the bridge; the
overlay keeps its copy for the session) quietly under the session, ducked to a
quarter while an answer plays. **Play on <speaker>** (only while `HOME_SATELLITE_ENTITY` is set)
sends the answer to the speaker alarms ring on (`alarmTargets()`) as `media_player.play_media`
of HA's own `media-source://tts/…` id, through the home service's `callService`
(`POST /api/home/voice-test/speaker`), so the allowlist and the audit apply.

**What happened, and how fast.** A strip of stages from HA's events: wake word, listening
(to his release or HA's end of speech), speech to text, thinking (the conversation agent),
text to speech, then Response (end of his words to the answer's audio ready) and Heard back
(end of his words to the first sound here, or to the speaker being told). Stage times are
HA's own timestamps, moved onto the bridge's clock by the smallest receive delay seen, so a
release lines up with them (`timeline` in `home/voice-test.ts`). It names who answered:
**Home Assistant (local intent)** (`processed_locally`), **Totem voice lane** (an agent whose id
or name says Totem), Home Assistant's own agent, or another by name. The session's turns are
kept in the overlay (30), each opening to its stages and a Play again while HA keeps the file.

A denied microphone ("Allow it in System Settings → Privacy & Security → Microphone"), an HA
that does not answer, a dropped socket and a pipeline error are each said in words, with Try
again where that helps.

**Who may talk.** The socket opens for what `/api/home/*` takes (a signed-in session from this
host, or the bearer subprotocol), but **starting a run takes a session or the approval code**
(`totem.approval.<b64>` in the subprotocol list), never the bearer alone, as driving the chat's
browser does. Assist acts on whatever HA exposes to it, which can be more than
`home/allowlist.ts` lets through (a lock, a cover, a thermostat), so the bearer every agent
holds must not be able to speak to it. The socket says so up front (`ready`), and the overlay
explains it, with Check again (a new socket, a new answer); a refusal later in the session,
once a code is replaced or a session ends, turns the overlay back to that card (headed
"Update the approval code" when the code is the problem). A cookie session is checked again on
every message. An HA pipeline's own refusals (kebab-case codes such as `wake-engine-missing`)
are the request's problem, not HA's health, so they never count against the `home-assistant`
source.

## Alarms (`home/alarms/`)

Alarms ring from Home Assistant alone (design invariant 1). Totem edits them, keeps the mirror,
and backs HA up. Nothing about a ring waits on Totem: if the Totem host is off, HA still rings.

**The spec** (`home/alarms/spec.ts`): `time` (`HH:MM`, on HA's clock), either `days` (`mon`…`sun`) or a
one-off `date`, `label` (≤ 60 chars, spoken), `sound` (`tone`, `brown`, or `spotify` with a Music
Assistant `playlist`), `volume` (`start`, `max`, `rampMinutes`), `escalate` (`afterMinutes`,
`lights`), `sunrise` (`minutes` before, `lights`), `snooze` (`minutes`, `max`), `dismiss` (`lights`,
`weather`, `calendars`, `playlist`), `skipAway` (default on), `phoneAlert` (default off),
`skipNext`. Only known fields; entity ids canonical and in their own domain; no text HA could read
as a template (no braces, `%` or `#` in a label or playlist). Raw HA config is never accepted.
An id may not end in `_sunrise`, `escalate.afterMinutes` is at most 45, and a one-off whose date
and time have passed is refused rather than armed to never ring.

**Time zone**: alarms ring on HA's clock, so every ring time is read in HA's own `time_zone`
(`/api/config`, read on each sync). If Totem's zone differs, `GET /api/home/alarms` says so in
`timeZone.note` and the bedtime check names it.

**Compiled** (`home/alarms/compile.ts`, pure and deterministic; HA stores and returns it
unchanged, so a re-sync compares byte for byte): each enabled alarm is the automation
`totem_alarm_<id>` (alias `Totem alarm <id>`, so HA names it `automation.totem_alarm_<id>`) with
one trigger, the ring, then the day or date condition, `skipNext`, the away-day check and
`script.turn_on` of the shared ring script with the alarm's options as variables. A one-off turns
its own automation off when it fires, in HA. The sunrise ramp is its own automation,
`totem_alarm_<id>_sunrise`, triggered at the ring's own instant less the ramp
(`as_timestamp(today_at('HH:MM') [+ 1 day]) - minutes*60`, so a spring-forward night never starts
it at the ring itself; a ramp that starts the evening before checks the alarm's day, not the
trigger's), so the ring automation's `last_triggered` is HA's record of the ring alone. Every
automation has `initial_state: true`: HA restores on/off by entity id, so an alarm re-created
under the id of a one-off that turned itself off would otherwise stay off.

**The trigger rings once on DST nights.** HA's plain time trigger skips or doubles a time a DST
night skips or repeats, so the trigger is a template,
`{% set t = as_timestamp(today_at('HH:MM')) %}{{ t <= as_timestamp(now()) < t + 3600 }}`, which
turns true once a day and fires then. `today_at` resolves a skipped time past the gap (02:30 on a
spring-forward night rings at 03:30) and a repeated one to its first occurrence, the way
`instantOn` does, so the backup expects the ring when HA makes it. Compared as instants, so the
spring-forward hour is never empty. A trigger set up while its template is already true (HA
restarting, an automation rewritten at 06:42 for 06:30) does not fire: a late ring is the
backup's to make. `spec.test.ts` steps both nights and midnight minute by minute.

Voice alarms keep the satellite that heard the request and its own media player across syncs.
If that satellite has no player, the ring script announces on the satellite. A request without
a satellite uses the configured alarm devices. The bridge keeps these targets in the mirror,
outside the editable spec. A wake in 1 to 1440 minutes uses a time trigger with seconds
and a condition on the exact instant. The backup checks that same instant, including
during a repeated hour, and uses the single configured backup satellite. Editing the
date or time puts the alarm back on the ordinary wall-clock trigger.
Repeating a duration on the same speaker with the same label within 15 seconds keeps the
first wake time. While several ring scripts are active, an unnamed dismiss leaves snoozed
alarms waiting. A dismiss that names the snoozed alarm still cancels it.
At the 30-alarm limit a new spoken request can reuse slots from unedited voice one-offs
that disarmed automatically more than 24 hours ago. It retires only as many as needed,
oldest first, and records each removal in the action log.

**The ring script** `script.totem_alarm_ring` (Totem installs it and puts it back whole if it
differs, `RING_SCRIPT_VERSION`): fires `totem_alarm_ringing`; starts the sound; ramps the volume
every 10 s; after `escalate.afterMinutes` plays the harsher escalation tone
(`media-source://media_source/local/totem/alarm-tone-escalate.flac`, which the infra stack ships
beside the tone; the ordinary tone if it does not start) at full volume and turns the
escalation lights to 100%; waits for `totem_alarm_command` (`{ action: 'snooze' | 'dismiss',
alarm_id?, quiet?, all? }`, no id meaning whichever rings; `quiet` ends the run without the
dismiss actions and gives the audio back, `all` lets a snoozed run take an unnamed dismiss beside
other runs; ring script v4, and an older script ignores both); a snooze (up to `snooze.max`, then ignored) stops the
sound, fires `totem_alarm_snoozed` and rings again after `snooze.minutes`; a dismiss (or 60 minutes
of ringing) fires `totem_alarm_dismissed` (`by`: `owner`, `cancelled` for a quiet dismiss, or `timeout`) and, on a dismiss that is not quiet, runs the dismiss actions: lights,
"Good morning" with the weather and today's calendar spoken through the satellite (Piper), and a
playlist. **An alarm never depends on Music Assistant**: a Spotify alarm plays through Music
Assistant only when its player is available and gets 8 s to start; otherwise, or for `tone` and
`brown`, a file from HA's media folder plays straight on the speaker (`HOME_ALARM_TONE_MEDIA`,
default `media-source://media_source/local/totem/alarm-tone.flac`; brown noise is
`/media/brown-noise/brown-noise-loop.flac`), with 5 s to start; if nothing plays, the satellite
announces the alarm out loud every step (HA's chime and Piper, no media at all). Every step checks
the sound is still playing: a file that ended or a player that dropped out is started again, and
if it stays silent Music Assistant falls to the local file and the file to the announce. While
nothing plays and there is a speaker, each step tries the local file again before announcing. Voice snooze and
dismiss are HA intents that fire `totem_alarm_command` (infra repo). "Skip tomorrow's alarm"
fires it with `action: 'skip_next'`: Totem skips the next ring of the named alarm, or, with
several alarms, only the first of them to ring, but only a ring due before the end of tomorrow on
HA's clock (on a Friday evening
it never skips Monday's); an unknown alarm id is refused, not redirected; a one-off is disarmed
rather than skipped. Each outcome, including "No alarm tomorrow to skip", is a `home.alarm-skip`
push saying which ring it skipped (and, when the alarm already had a skip for another day, that
this replaces it and that day rings again; a repeat says it was already skipped), and is audited as `home.alarm.skip_next` by `home-assistant`.
It re-compiles HA's automation, so it needs Totem up to take effect.

**Interrupted playback.** Before each ring, HA reads the players' current state into that
script run. When the sound stops for a snooze, dismissal or timeout, it puts the volume back
and resumes audio that was playing. A dismiss playlist takes priority. A dismiss during a
snooze leaves the earlier restore alone. If you stop or change the music while snoozing, the
next ring takes a fresh snapshot. The script sends the alarm events and listens for dismiss
while playback recovers. It allows up to two seconds for the player to report the stop
before resuming audio. A Spotify alarm on a separate player leaves music that kept playing
on the default speaker alone.

When a tone interrupts Music Assistant on the physical speaker, HA gives MA up to eight
seconds to resume its existing queue. The queue can identify the speaker by entity id. For
opaque queue ids the script pairs the configured MA player with the default alarm speaker
only when playback was interrupted. With no configured MA player or for a local alarm on
a second Voice speaker, a device named
`media_player.<device>_media_player` can resume the matching `media_player.<device>` when
it reports Music Assistant's `mass_player_type`. This lookup applies only to playback recovery.
If the queue fails to resume or a playlist alarm replaced it, HA plays the
saved item again, including the local brown noise, rain and ocean loops with their repeat
mode. A replaced queue loses its other entries. Direct playback needs a reusable media id.
The script seeks back to the interrupted position when the player reports it and supports
seeking. These steps use only HA's cached states and services. Two alarms ringing at the
same time on one speaker can still interrupt each other's playback.

**The narrow write path**: the generic Home paths refuse `automation.totem_alarm_*`,
`script.totem_alarm_*` (by entity, by its own name, and in an automation; `script` calls must
name their entities) and `input_text.totem_*` (above). The engine writes them itself, only config
it compiled from a stored, checked spec. A re-sync (on every change, every connect and reconnect)
writes what differs, re-enables an enabled alarm whose automation is off, and deletes only
automations Totem created (the mirror's `installed`, recorded before each write) for alarms
deleted or disabled. Any other `totem_alarm_*` automation is left alone: a new alarm whose id
would land on one is refused (409), and a mirrored one is reported in `sync.conflicts`, never
overwritten. A one-off HA fired and turned off while Totem was away is disarmed in the mirror.
Hourly, the next alarm's automation and the ring script are checked; if either is missing,
switched off or unavailable in HA they are put back (audited `home.alarm.repair`), looked at again,
and the owner is told (outside quiet hours) whether that worked. A sync HA refused is tried again
on the next tick while HA is connected. A subscription HA refuses on a live socket drops the
socket, so the reconnect subscribes everything again (`reconnected`).

**The mirror** is `data/home-alarms.json` (atomic writes, 0600): the specs, `installed`, the last
away days written, the last bedtime check, and per alarm when it was armed, the last ring HA
reported and the backup's attempts and ring. A file that does not parse is left alone and writes
refuse until it is fixed. Every ring, snooze and dismiss is also copied to the analytics history
([Analytics](analytics.md)), which only listens to the engine's events.

**Away days**: the next 14 away day keys (`away/`) go to `input_text.totem_away_days`,
comma-separated, on the job tick, only when they differ from what HA holds. An alarm with
`skipAway` does not ring on a day listed there; a stale or empty helper fails toward ringing. The
engine creates the helper (HA's `input_text/create`, `max: 255`, audited `home.alarm.away_helper`)
when it is missing and widens one it created; one defined in HA's YAML with a smaller `max` is
reported in `away.reason`.

**Backup** (`home/esphome.ts`): Totem trusts HA's own record of a ring, never its own model of
HA's schedule. HA rang an occurrence when Totem heard its `totem_alarm_ringing`. While Totem's
event stream was up across the ring time, nothing else counts: an automation that fired into a
missing or broken ring script made no sound, and its `last_triggered` must not hide that. Across a
gap in the stream (Totem or the connection was down, or the socket has gone quiet past a ping and
its timeout, which may be a dead socket nobody noticed), HA rang when the ring automation fired
from 30 s before the ring time (clock skew; HA is never early) to 3 minutes after **and** the ring
script ran (its `last_triggered` since then, or a start in HA's logbook). The automation's firing is its
`last_triggered`, read fresh from HA, or, when that was lost (HA killed before saving its restored
state, which it does only on a clean stop or every 15 minutes), the trigger in HA's logbook,
which its recorder commits within seconds. **HA restarting mid-ring** kills the ring script:
back within an hour of a ring with no `totem_alarm_dismissed` heard and the script off, HA's
logbook decides by order. The recorder setup Totem Home ships keeps `script.totem_alarm_ring`'s
entries: the script going `off` before HA's first `stopped` or `started` since the script started
means the ring ended in HA (dismissed, or stopped by hand), and it is marked ended and never
revisited, so a later restart cannot bring back an alarm the owner dismissed while Totem could not
hear; a `stopped` or `started` first means HA went down with it ringing, and the backup rings it
once (pushed as "stopped: Home Assistant restarted while it rang"); if it was snoozed then, it
rings when the snooze ends (from the `seconds` of `totem_alarm_snoozed`; an older script's
rounded `minutes` otherwise). Neither yet (HA still starting: a slow integration holds its
`started` back) is asked again next tick, as is a logbook read that fails. A recorder that keeps
nothing of the script falls back to "HA stopped or started since the ring", and believes its
absence only once `/api/config` has said `RUNNING` on two ticks in a row. This keeps a gap on
Totem's side alone, when the owner may have dismissed it in HA meanwhile, from ringing twice. 60 s after an armed alarm's time with neither, Totem rings the
satellite directly over the ESPHome native API: full volume, its built-in tone as an
announcement, again every 30 s for up to 15 minutes or until snoozed or dismissed, from Totem or
from HA (`totem_alarm_command` or `totem_alarm_dismissed` naming the alarm or none).
The backup stops just the announcement and restores the speaker volume if the satellite
reported it before the ring. If HA is
unreachable at that check, Totem waits for it until 3 minutes after the ring time, reads its
record once it is back, and rings only if HA still has not. A ring time before the alarm was
armed (created at 06:42 for 06:30, an edit that changed when it rings or whether it skips away
days, or today becoming or ceasing to be an away day; a new label does not count) is not a missed
ring. A test ring still playing is stopped so the real one starts at full
volume. Each attempt is
counted before it rings and only a ring that was sent ends them, at most three, so a second tick
or a restart never rings the same alarm twice; it pushes `home.alarm-missed` once (on the ring,
or after the third failure) and audits each attempt as `home.alarm.backup`. Rings are found by
stepping day keys and resolving each day's wall-clock time once in HA's zone, the same instants
the trigger fires at. `POST /api/home/alarms/test-backup` rings the satellite for 15 s (an
approval route, low: a session or the code).
The tone is a WAV Totem generates and serves itself at
`/api/home/alarms/ringer-tone.wav`, before the auth gate, only on a 30-minute signature made in
this process, at `HOME_RINGER_URL` or else this machine's address on the route to the satellite.
The ESPHome protocol is `@2colors/esphome-native-api` (pinned), loaded only when the backup rings:
it implements the Noise handshake and the post-2025.8 auth rules against real devices, which a
hand-written client could only be tested against a fake for. The key is a Noise pre-shared key:
it never crosses the network, stays out of `process.env` like the HA token, and is scrubbed from
errors.

**Bedtime check**: at `HOME_BEDTIME_CHECK` (within 30 minutes after it, once a day, remembered in
the mirror), when an alarm is armed for the next 18 hours, Totem checks that HA is connected, the
satellite is available and the speaker is available, not muted and not at zero volume, that the
backup is set up, reaches the satellite and can fetch its tone from this machine, and that HA and
Totem agree on the time zone. Only if something is wrong does it
speak a warning on the satellite and push `home.bedtime` (deduplicated per night), and never during quiet hours (design
invariant 4): set the check before they start.

**Phone alert** (`phoneAlert`, off by default): a `home.alarm` push when the alarm first rings, not
on snooze rounds, opening `/home/alarms#<id>`. `home.alarm` and `home.alarm-missed` override quiet
hours and are sent as time-sensitive on the iPhone (`timeSensitive` in `notify/categories.ts`,
`interruption-level` in the APNs payload; the app needs the Time Sensitive Notifications
capability to break through a Focus).

| Route | What |
|---|---|
| `GET /api/home/alarms` | `{ alarms, nextAlarm, sync, away, timeZone, backup, orphans }` (`orphans`: rings of deleted alarms still going, `{ id, state, at }`); each alarm with `summary`, `nextAt`, `backupRinging`, and `ring` (`{ state, at, snoozes }`, its last `alarm` event within 60 minutes, kept in memory; else null) and `missed` (`missedOnce` in `http.ts`, read from the mirror, so it survives a restart: a one-off that is off, whose day the backup spent its last try on, and which neither the backup nor HA has rung since it was armed) |
| `POST /api/home/alarms` | Create (409 when the id exists) |
| `GET/PUT/DELETE /api/home/alarms/:id` | One alarm; PUT edits, keeping fields it does not name. DELETE, and a PUT that turns it off, dismiss a ring of it first (below) |
| `POST /api/home/alarms/:id/(snooze\|dismiss)` | Sent to the ring script as `totem_alarm_command`; stops a backup ring. A dismiss also takes a deleted alarm's id while HA still rings it |
| `POST /api/home/alarms/dismiss` | Stop every ring: the backup, each alarm heard ringing or snoozed by name, then one unnamed dismiss |
| `POST /api/home/alarms/:id/skip-next` | `{ skip }`: skip only the coming ring, cleared once its day passes |
| `POST /api/home/alarms/test-backup` | Ring the backup on the satellite for 15 s (`APPROVAL_ROUTES`, low) |

The SSE stream carries `alarm` events (`{ alarm: { id, state, at, snoozes } }`; `ringing`,
`snoozed`, `dismissed`, `backup`, `missed`) and `alarms` after an edit. The snapshot's `nextAlarm`
is `{ id, label, at, timeZone }` (`timeZone`: the zone it rings in, HA's). Agents get `totem_home_list_alarms`, `totem_home_set_alarm` (a spec, never
config), `totem_home_delete_alarm` and `totem_home_dismiss_alarm` (an id, or none for every
ring; `home__*` in the gateway). Writes are audited once as
`home.alarm.set|delete|skip_next|snooze|dismiss|dismiss_all|backup`; a refused spec is one `denied` line.

**Deleting a ringing alarm.** A run of the ring script keeps its own state, so removing an
alarm's automation never reaches a run already going: it wakes from its snooze and rings an
alarm Totem no longer has (a one-off's automation leaves HA the moment it rings anyway). So a
delete, or an edit that turns an alarm off, first ends its ring quietly (no lights, briefing or
playlist: deleting is not getting up). When Totem heard it ringing or snoozed within the hour
(its events, or the ring record on disk across a restart), it dismisses it by name until HA fires
`totem_alarm_dismissed` for it (resent every 3 s for up to 30 s, because a run hears commands
only while it waits for one, not while its sound starts or restarts). If HA does not take the
dismiss, or never confirms it while the ring script still runs (or its state cannot be read),
the change is refused (502), never left ringing with nothing to stop it; a backup ring of it
stops once HA took the dismiss. A turn-off records the ring as dismissed, so the mid-ring check
never rings it. While HA is out of reach, before or during the wait, the change goes ahead and
the dismiss is owed: sent again on reconnect and on each job tick until HA confirms it or the
ring script is seen idle, for at most an hour. With no ring on record a delete sends one dismiss whenever the ring script reports a run (its entity `on`; only `off` counts as idle, never `unavailable`), and is refused if HA does not
take it. A ring HA reports for an alarm Totem does not have is kept in memory for the hour and
listed as `orphans` on `GET /api/home/alarms` and `totem_home_list_alarms`; `dismiss` takes its
id, or any well-formed id while the ring script runs. Dismissing every ring also names each stored
alarm once while the script runs, sends its unnamed dismiss with `all` (a v3 script's snoozed run
ignores an unnamed dismiss beside another), is quiet throughout, and answers `ok: false` with the `unconfirmed` ids when a ring it heard did not confirm.

| Setting | What |
|---|---|
| `HOME_MA_PLAYER_ENTITY` | The Music Assistant player Spotify alarms use; unset, Spotify alarms play the local tone |
| `HOME_ALARM_TONE_MEDIA` | The tone in HA's media folder (default above) |
| `HOME_BEDTIME_CHECK` | `HH:MM`; unset, no bedtime check |
| `HOME_SATELLITE_HOST` | The satellite's host name or address for the backup ringer; unset, no backup ring (the missed push still goes out) |
| `HOME_SATELLITE_KEY` | The satellite's API encryption key (base64, from its ESPHome `api: encryption: key`) |
| `HOME_RINGER_URL` | Optional: Totem's base URL as the satellite reaches it, when the route-picked address is wrong |

**HA restarting**: a clean stop is what saves the restored state alarms rely on (each
automation's `last_triggered` and on/off). The infra stack gives HA `stop_grace_period: 2m`, so
Docker does not kill it at its default 10 s; Totem does nothing special when HA stops.

**Taking alarms out**: the alarms live in HA, so reverting or uninstalling Totem leaves them
ringing. To remove them, delete every alarm in Totem first (it deletes its automations), or in
HA: Settings → Automations, delete each `Totem alarm …` automation (`totem_alarm_*`, including
the `… sunrise` ones); Settings → Scripts, delete `Totem alarm ring`; Settings → Helpers, delete
`Totem away days`. Totem never deletes them on its own once it is gone.

## Admin (`home/admin.ts`, `/home/admin`)

Home Assistant's own settings, from the Home tab (the wrench in the room's head) and from the
iPhone app's Home (the same wrench; `home/admin` and `home/integration` sheets). The design is
§6 and invariant 6: **only the owner**. Every write is in `APPROVAL_ROUTES` (low: a signed-in
session, or the approval code with the bearer, never the bearer alone), `home/admin-http.ts`
refuses any write the table does not gate (so a route added there and forgotten in the table
fails shut), every write is audited once (`home.admin.*`, with the field names of a flow step
but never their values), and no gateway or `/mcp` tool reaches any of it. `/api/home/call` still
refuses the `zha`, `backup` and config domains.

| Route | What |
|---|---|
| `GET /api/home/admin/registry` | Areas, devices and entities to place and name: no location (the snapshot's rules), no service devices (Sun, Backup), no config or diagnostic entities |
| `GET /api/home/admin/zigbee` · `POST …/zigbee/permit` `{ duration }` | HA's `zha.permit` **service** over REST for 0–254 s (0 stops; HA has no `zha/permit` command, and its `zha/devices/permit` is per device); `until` and `secondsLeft` (the bridge's count, so no clock skew) for the countdown; the devices ZHA added since (`device_registry_updated` creates, a minute's grace for a slow interview), only ZHA's, each dropped once named or placed or five minutes after its own window closed, a new window or not (pairing several in a row); the duration must be a number; `zha` says `loaded`, `not_loaded` (with why) or `missing` |
| `GET /api/home/admin/integrations` | What HA can add (`flow_handlers`, which lists only core integrations, plus every custom (HACS) integration `integration/descriptions` lists with a config flow, helpers excepted; named from `integration/descriptions`, a brand's integrations flattened), what is configured (`needsReauth` when HA waits on a sign-in for it, a reauth flow, which is finished in HA), and `discovered`: flows HA started itself from a discovery source (`config_entries/flow/progress` with a source like `usb`, `zeroconf`, `dhcp`, `bluetooth`; never `reauth`, `import` or `user`) to continue |
| `POST …/flows` `{ handler }` · `GET/POST …/flows/:id` `{ input }` · `POST …/flows/:id/abort` | HA's config flow (REST in HA: `/api/config/config_entries/flow`), each step with HA's English strings for it (`frontend/get_translations`, config and selector, the handler's and `homeassistant`'s). **The GET is an approval route too**: HA answers it by running the step again (`async_configure`), which can move a flow on, so both clients send the code with it. A `serial_port` field comes with the ports HA sees (`usb/list_serial_ports`) as `choices` |
| `POST …/areas` `{ name }` · `POST …/areas/:id` `{ name }` · `POST …/areas/:id/delete` | Create, rename; delete only when nothing is in it, hidden things included (409 `not_empty`); each area carries `count` and `hidden`, so the screens show "1 hidden item" and offer Delete exactly when the bridge allows it |
| `POST …/devices/:id` · `POST …/entities/:id` `{ name?, areaId? }` | `name_by_user` / `name` (empty puts HA's own back) and the area (an entity's `null` follows its device) |
| `GET …/voice` · `GET …/voice/voices?engine=&language=` · `POST …/voice/:id` | The assist pipelines with their choices (conversation agents, STT and TTS engines, a TTS engine's voices); a change is merged onto the pipeline and written whole. **The name never changes** (the STT fallback in totem-home's voice runbook finds `Totem` and `Local only` by name), nor the wake word. **Those two are protected** (`role` `main`/`local`): speech to text never set to none on either, `Local only` keeps HA's own agent (`conversation.home_assistant`; the screens show it with why, not a picker), and any other engine change on them is refused with 409 `confirm_fallback` (naming the other pipeline) until the request carries `confirm: true`, which the screens send after asking. A speech-to-text, conversation or text-to-speech language the engine does not list is refused on every pipeline (`unknown_language`, naming the engine); a new engine that lists the same language under another spelling of its base (`en` → `en-US`) takes that spelling |
| `GET …/system` · `POST …/backup` | HA, Music Assistant and the voice satellites' versions with "update available" (their `update.*` entities), every other update HA offers, the last backup's time and size; back up now with HA's automatic-backup settings when it has them, else one local backup. The screens call it done when HA's backup manager is idle again **and** its newest backup is another one (never the count, which retention keeps level), failed when HA is idle again with none after being seen busy or its last job (`lastEvent`) newly says failed ("The backup didn't finish: see Home Assistant's backups page"), stop looking once the page is left, and hold the button while HA is backing up |

Errors from these routes are `{ error: { message, code, details? } }`, the shape the clients' `api()`
reads. A registry write HA refuses as invalid (`invalid_info`/`invalid_format`: an area name taken, an
area on an entity that takes its device's name) is a `400 invalid_input` with HA's own words, never a 502. HA 2026.11 refuses a step's input with a 400 whose body is `{ errors: { <field>: "…" } }` or
`{ errors: { base: ["… at '<path>'"] } }` (recorded: `web/src/home/admin/fixtures/errors.json`); the
bridge passes it on as a `400 invalid_input` with `details.errors`, and `flowErrors` puts
each on the field it names (a path's deepest field), the rest as one line ("Home Assistant didn't
accept that: …"), never as raw JSON. Voluptuous's commonest words become the owner's ("expected int"
→ "Enter a whole number", `ownerWords`); anything else stays as HA wrote it. A field's error is an
alert, and on the web focus moves to the first refused field; the app reads them out. The flow stays where it was, and what was typed stays.

**Decisions from review (#329, round 2):**
- *A flow Home Assistant started itself is never aborted by Totem*, as HA's own frontend leaves it:
  leaving it, or its button (Close, not Cancel), leaves it waiting in HA. A flow Totem started is
  aborted when left any way but finishing it (Back, another page, the app's sheet swiped away,
  and on the web closing or reloading the page: on `pagehide` a keepalive POST to the same abort
  route, with the same bearer and approval code, best effort);
  the app's admin screen reads the integrations again however the sheet closes.
- *Found by Home Assistant means a discovery source only*: a reauth flow marks its integration
  "Needs signing in again" instead, and is finished in HA.
- *Just joined keeps an unnamed device for its five minutes even when a new window opens*; a
  named or placed one leaves at once.
- *Custom integrations can be added from Totem* (round 3): HA's `flow_handlers` leaves them out, so
  the bridge adds those `integration/descriptions` lists under `custom` with a config flow. **Helpers (Template, Group, …) stay in HA's own UI for v1**: `flow_handlers` is read
with `type=integration`, so they are not offered; the Template steps in the fixtures are there only
because they exercise the renderer (a menu, sections, unknown selectors).

**The renderer.** Every config-flow step is drawn by one model, `web/src/home/admin/flowModel.ts`
(byte for byte at `mobile/src/lib/home/admin/`, `mobile/src/lib/home/adminShared.test.ts`):
HA's serialized voluptuous `data_schema` (string, integer and float with their range, boolean,
select, multi-select, constant, and `expandable` sections) and the selectors integrations use
(`text` with its types and password, `number`, `boolean`, `select` with translated options,
`entity`, `area`, `device` with their filters, `duration`, `location`, and `serial_port` as a pick
list of the bridge's `choices` with a typed path as the fallback) become fields; any other
selector is a text field with a note saying so. A multi-select with custom values and nothing to
pick from is typed one per line. When HA shows the same form again with an error, what was typed
stays (`carryValues`); HA's 400 for malformed input (`@ data['x']`) lands on that field
(`errorField`). HA's `inline code` is drawn in a monospace face (`inlineParts`). A string field whose name says password is one,
as HA's own frontend does. Field errors, the base error, `description_placeholders`, and the
`form`, `menu`, `external`/`external_done` (open the URL; the web looks again when the tab is
back in focus, the app when it is; "I've finished" asks), `progress` (asked again every 2 s),
`create_entry` and `abort` steps (`missing_credentials` says to add application credentials in
HA). An `external` URL that is not http(s) is dropped on the bridge. The web draws it with
`FlowForm.tsx`, the app with `features/home/admin/FlowForm.tsx` (choices in the picker sheet).
Its tests run against steps recorded from a throwaway HA 2026.11 (`web/src/home/admin/fixtures/
flows.json`: Met.no, Spotify, Govee, Philips Hue, ZHA, Template), so a new HA shape shows up as
a failing fixture, not in the owner's hands.

**Owner steps**: none to switch it on. Installing an update still happens in HA or on its host;
Totem only says one is out. An OAuth integration (Spotify) needs its application credentials in
HA first, and its sign-in redirects through `my.home-assistant.io` to HA, so finish it on a
device that reaches HA.

## Testing

`home/testing/fake-ha.ts` is an in-process Home Assistant (a real HTTP server and WebSocket
on 127.0.0.1, HA 2026.10 shapes) with a bedroom of lights, a scene, a Voice PE satellite and
speaker, and two automations. Add entities with `addEntity`, change them with `setState`
(fires `state_changed`), fire any event with `fireEvent`, script a WebSocket command with
`onCommand(type, fn)` or a service with `onService('domain.service', fn)`, and drop every
socket with `dropConnections()`. `calls`, `requests` and `commands` record what Totem asked.
It answers only WebSocket commands HA 2026.11 has (`home/testing/ha-ws-commands.json`, grepped
from the HA image as its `_about` says; the fake refuses any other at runtime, scripted ones too, and
`home/admin.test.ts` checks `home/admin.ts` against it, since the fake once answered a `zha/permit`
HA never had; remake it the same way when moving to a newer HA).
`adminHome()` adds what the admin screens read (Music Assistant, a phone whose entities are
location, firmware updates); the fake answers the registries' writes, the `zha.permit` service
(`permitted`, `joinDevice()`), `config_entries/flow/progress` (`discovered`), `usb/list_serial_ports`
(`serialPorts`), config flows over REST (`onFlow(handler, ({ input, n }) => step)`),
the pipelines and the backups. `home/admin.test.ts` runs the admin against it.
It also runs `assist_pipeline/run` (`voiceScript` sets what the next runs hear, answer and how
slowly; `audioFrames` records every binary frame; `refuseNoVad` plays an HA whose `stt` input
takes only `sample_rate`), serves the answer at `/api/tts_proxy/<token>` and the brown noise at
`/media/local/…` with an `authSig`; `home/voice-test.test.ts` runs the Voice test against it.
Tests never reach the network. `home/bridge.test.ts` boots a real bridge and the real
gateway against it. `home/voice/voice.test.ts` drives the voice lane with a fake model (an
injected `fetch` streaming scripted SSE); `home/voice/voice-bridge.test.ts` boots a bridge
with a fake model server and a fake `claude` to check the token, the Voice chat and the
hand-off chat.

A shadow-checkout bridge test names its `HOME` directory `user-home`: `home/` is this module,
already symlinked into the checkout.
