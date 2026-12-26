# Totem Home: design

The source of truth for the Totem Home build (smart room plus a voice assistant, replacing a
commercial smart speaker). Every Home issue reads this first. If your change would contradict
it, say so on the issue before building. Deployment details (hosts, addresses, tokens) stay in
`.env` and `AGENTS.local.md`, never here: this file is published.

**v1 is done when** the owner unplugs the old smart speaker for two weeks and doesn't miss it.
Scope: one room, one user. Built so it can move to another home and add a second user later,
so nothing may assume one room or one person in its data shapes. Areas and users are lists,
even when they hold one entry.

## 1. The pieces

```mermaid
flowchart LR
  subgraph room[Bedroom]
    PE[Voice PE<br/>wake word 'Hey Totem'] -- 3.5mm --> SPK[Powered speaker]
    HUE[Hue bulbs] ---|Zigbee| DONGLE
    PLUGS[Zigbee plugs] ---|Zigbee| DONGLE
    GOVEE[Govee Wi-Fi bulbs]
  end
  subgraph hab[HA host: Docker]
    HA[Home Assistant Container<br/>ZHA, automations, alarms]
    MA[Music Assistant]
    S2P[Speech-to-Phrase]
    PIPER[Piper TTS]
    DONGLE[(Zigbee dongle)]
  end
  subgraph totem[Totem host]
    BR[bridge.ts<br/>home/ module]
    WHISPER[Wyoming whisper]
  end
  PE <-->|ESPHome API| HA
  HA <-->|Wyoming| WHISPER
  HA <-->|Wyoming| S2P
  HA <-->|Wyoming| PIPER
  HA <--> MA
  HA <-->|LAN| GOVEE
  HA -->|conversation agent<br/>POST /api/home/converse| BR
  BR <-->|REST + WebSocket, long-lived token| HA
  BR -.->|backup ring only<br/>ESPHome native API| PE
  APP[Totem web + iPhone app<br/>Home tab] <--> BR
```

- **Home Assistant** (HA Container, no add-ons) owns devices, automations, alarms and the
  voice pipeline. Anything that must work when Totem is down lives in HA: lights, alarms,
  timers, fixed voice commands.
- **Totem** is the only interface the owner uses. It talks to HA over HA's REST and WebSocket
  APIs with a long-lived token and draws its own UI, the way the CLIProxy tab draws CLIProxy.
  No iframe and no embedded HA frontend. HA's own UI is an emergency route only.
- **Voice**: Voice PE detects "Hey Totem" on the device (microWakeWord). Speech-to-text is
  whisper on the Totem host over Wyoming, with Speech-to-Phrase on the HA host as the fallback
  for fixed commands. Piper speaks. HA handles known intents locally ("prefer local intents");
  everything else goes to Totem's voice lane (§5).

## 2. Invariants (no PR may break these)

1. **Alarms and lights never depend on Totem or the Totem host.** An alarm is an HA
   automation that rings from HA alone. Totem only edits it, mirrors it, and backs it up (§4).
2. **The HA token and the voice token never leave the server.** Never in an API response,
   a log line, an error, a tool result, a source-health error or a client bundle. Errors are
   scrubbed (`chat/redact.ts`).
3. **Audio is never stored** by Totem or written to disk by the Wyoming whisper service.
   Voice transcripts live only in the Voice chat, which drops messages older than 30 days.
4. **Totem speaks unprompted only for alarms, timers and reminders the owner set**, and
   never during quiet hours except for an alarm. The answer to a request he spoke (a
   hand-off's reply, said on the satellite that heard him) is not unprompted; a run over
   3 minutes that ends in quiet hours goes to the phone instead (`docs/home.md` → Spoken back).
5. **Nothing personal is committed** (names, addresses, hostnames, IPs, tokens). The repo is
   published.
6. **Agents get no admin power.** Pairing, adding or removing integrations, and changing HA
   config through the admin API happen only from the dashboard (a session or the approval
   code, never the bearer alone). Agents may control devices and edit automations and alarms.

## 3. Totem's HA connection (`home/`)

- Settings: `HA_URL` and `HA_TOKEN`, from the environment or Settings → Connections ›
  Home Assistant (`createEnvBackedSettings`, group `home`), read on every call. **Off unless
  both are set**: the Home rail item, the gateway tools and the jobs are absent.
- `home/client.ts`: REST (`/api/states`, `/api/services/<domain>/<service>`,
  `/api/config/automation/config/<id>`, `/api/config/script/config/<id>`) and one shared
  WebSocket (`auth`, `subscribe_events`, the registries `config/area_registry/*`,
  `config/entity_registry/*`, `config/device_registry/*`, `config_entries/flow/*`,
  `assist_pipeline/*`; ZHA's permit join is the `zha.permit` service). It reconnects with backoff, takes `fetch` and
  `WebSocket` by injection so tests use fakes, and is one `home-assistant` source in source
  health.
- `home/service.ts`: keeps a live entity cache from `state_changed` events and exposes one
  **snapshot** (below) that every surface reads.
- **Control allowlist**: Totem calls services only in `light`, `switch`, `scene`, `script`,
  `media_player`, `input_boolean`, `input_number`, `input_select`, `input_text`,
  `input_datetime`, `button`, `timer`, `automation` (turn_on/off, trigger, reload),
  `music_assistant`, `tts`, `assist_satellite`. Anything else is refused with a 400.
  The allowlist is **per domain and per service**, never a string scan
  (`home/allowlist.ts` `SERVICES`): a service that sets another domain's state is
  refused even in an allowed domain, so `scene` allows only `turn_on` and `reload`
  (`scene.apply` and `scene.create` can unlock a lock). An entity a call targets must be
  in the call's own domain.
- **Targets are canonical, then checked**: HA folds what it is given (lower-cases and
  trims ids, splits a comma string, takes `ALL`, resolves a registry UUID, renders a
  template), so every target of a call or a step is read where HA reads it (`target`,
  the step's `entity_id`, `data`) and anything not already canonical is **refused, never
  folded**: an entity id is lower-case `domain.object_id`, or exactly `all` or `none`; an
  area, device, floor or label id is a plain lower-case id; no templates, no
  `data_template`/`service_template`, no string `data` or `target`. Only the domain and
  service are trimmed and lower-cased, once, at the door. Every rule (allowlist, `all`,
  reservations, buttons, named-only domains) reads only the canonical lists
  (`canonicalTargets`), for `/call`, automation steps and tools alike. HA also renders
  the **keys** of `data` and `target` as templates, so any key with `{{`, `{%` or `{#`, at
  any depth, is refused too. Rules that read HA's registry fail closed until it is read
  (a call waits up to about 3 s for a pending read, then answers 503 `not_ready`).
- **Templates in targets stay refused in every domain**: an agent cannot target
  `{{ trigger.entity_id }}`; neither the Home tab nor alarms needs it.
- **Known limit, documented, not fixed**: an agent-written automation can copy location
  data into a helper it can read (`state_attr('device_tracker.x', 'latitude')`, a person's
  state, a zone trigger). Agents may edit automations by design, and blocking this would be
  another word list.
- **Automations written through Totem** pass the same allowlist, walked by HA's action
  types: a service step through the allowlist; `choose`/`if`/`repeat`/`parallel`/
  `sequence` recursively; `delay`, `wait_*`, `variables`, `stop`, conditions and
  `scene: scene.x` pass; a device action only when its domain and type are an allowed
  service; `event` steps and any unknown type are refused. Only known top-level keys,
  one spelling each (`triggers` or `trigger`), no `use_blueprint`, and **no webhook
  triggers**.
- **Totem's alarm machinery is reserved on every generic path** (§4): no write, delete,
  `turn_on`/`turn_off`/`toggle`/`trigger` or `set_automation_enabled` on a `totem_alarm_*`
  automation (by config id or entity id), and no write to `input_text.totem_*` (the
  away-days helper), whether through `/call`, an automation or a tool. Calls in
  `automation`, `input_text` and `button` must name their entities (no area or device
  targets). The alarm engine (#325) gets its own tools.
- **One fixed read outside the allowlist: the weather forecast.** `service.forecast(entityId,
  'daily'|'hourly')` sends `weather.get_forecasts` with `return_response` for a single
  canonical `weather.*` entity the snapshot shows, writes nothing, and passes on only the
  forecast fields. It is not a generic path: `call_service`, `/call` and the agent tools
  still refuse every `weather` service. Off unless HA is set up. The voice lane reads it.
- **`button.press` only on buttons without an `entity_category`**: configuration and
  diagnostic buttons (restart, factory reset) are admin.
- **`entity_id: all`** only for `light`, `switch` and `media_player` `turn_on`/`turn_off`/`toggle`.
- **Deleting an automation is a dashboard action**: `DELETE /api/home/automations/:id`
  is in `APPROVAL_ROUTES` (low risk: a session or the code). Creating and editing stay
  open to agents.
- **Location never reaches agents or the snapshot**: filtered by the registry
  **platform** first (`mobile_app`, `owntracks`, `gpslogger`, `life360`, `google_maps`,
  `proximity`, `icloud`, `tile`, `waze_travel_time`, `google_travel_time`,
  `here_travel_time`: every entity they make), then the `person`, `device_tracker`, `zone`
  and `proximity` domains, then narrow words in ids, names and attribute keys (location,
  latitude, longitude, coordinates, `distance_to`, direction of travel, SSID/BSSID,
  `wifi_connection`) and states that are a coordinate pair. Left out of the snapshot, its
  events, `list_entities` and `get_state`; an entity missing from the registry stays hidden
  while a registry read is pending.
- **The token goes only to the URL it was saved with**: a Settings save that moves
  `HA_URL` without a new `HA_TOKEN` clears the saved token and queues an owner
  notification ("Home Assistant URL changed to <host>; token cleared", category
  `home.settings`), so the owner never pastes a token blind; a token from the
  environment needs its URL there too. The general approval gate for integration saves
  is #331.
- **Refusals are audited** as `denied` (one log line; nothing was written).

### HTTP API (all under the API gate; ETags: none, it is live state)

| Route | What |
|---|---|
| `GET /api/home/status` | `{ configured, connected, haVersion, error }` (error scrubbed) |
| `GET /api/home/snapshot` | The snapshot below |
| `GET /api/home/events` | SSE: `snapshot` once, then `entity` deltas, `health`, `alarm` events |
| `POST /api/home/call` | `{ domain, service, target, data }` through the allowlist |
| `GET/PUT/DELETE /api/home/automations[/:id]` | HA automations, Totem's own and others' (DELETE: `APPROVAL_ROUTES`, low) |
| `POST /api/home/automations/:id/(trigger|enable|disable)` | |
| `/api/home/alarms*` | §4 |
| `POST /api/home/converse` | §5, its own token, before the auth gate |
| `/api/home/admin/*` | §6, in `APPROVAL_ROUTES` |

Snapshot shape (TypeScript in `web/src/home/types.ts`, copied byte for byte to
`mobile/src/lib/home/types.ts`):

```ts
type HomeSnapshot = {
  areas: { id: string; name: string }[]
  entities: { id: string; domain: string; name: string; areaId: string | null;
              state: string; available: boolean; attrs: Record<string, unknown> }[] // attrs: a per-domain allowlist
  scenes: { id: string; name: string; areaId: string | null }[]
  media: { id: string; name: string; state: string; title?: string; artist?: string;
           volume?: number; muted?: boolean; source?: 'spotify' | 'local' | 'other' }[]
  health: { ha: Health; satellite: Health; speaker: Health } // Health = { ok: boolean; detail: string }
  automations: { id: string; name: string; enabled: boolean; lastTriggered: string | null; ownedByTotem: boolean }[]
  nextAlarm: AlarmSummary | null // filled by §4
  generatedAt: string
}
```

### Agent tools

Gateway built-in `home` (`home__*`) and `/mcp` (`totem_home_*`), described in `mcp/registry/home.ts`:
`get_state`, `list_entities`, `call_service` (the allowlist), `list_automations`,
`upsert_automation`, `set_automation_enabled`, and from §4 `list_alarms`, `set_alarm`,
`delete_alarm`, `dismiss_alarm`. No admin tools (invariant 6).

## 4. Alarms (`home/alarms/`)

- **An alarm is an HA automation** with id `totem_alarm_<id>`, calling one shared HA script
  `script.totem_alarm_ring` that Totem installs and keeps current (`/api/config/script`).
  The script owns the sound (tone, a Spotify playlist through Music Assistant, or the local
  brown-noise loop), the volume ramp (length and max), escalation (after N minutes switch to a
  harsher sound, ramp to max, lights to 100% until dismissed), the sunrise light ramp (minutes
  before, which lights), snooze (length, max count) and on-dismiss actions (lights, speak the
  weather and today's calendar, start a playlist). It fires HA events `totem_alarm_ringing`,
  `totem_alarm_snoozed`, `totem_alarm_dismissed` with the alarm id.
- **Options**: time, days or one-off date, sound, ramp, escalation, sunrise, snooze, dismiss
  actions, skip on Totem away days, phone alert (off by default; a time-sensitive push).
- **Away days**: Totem writes the next 14 away day keys to `input_text.totem_away_days` on
  every job tick when they change; the automation's condition checks today's key. A stale
  value fails toward ringing. Totem creates the helper if it is missing.
- **Totem's mirror** (`data/home-alarms.json`) holds each alarm's full spec; HA is
  re-synced from it on change and on boot. The mirror is what the editor shows.
- **Totem backup**: Totem watches the events. If no `totem_alarm_ringing` arrives 60 s after
  an armed alarm's time, Totem rings the alarm on the Voice PE directly over the ESPHome
  native API (`HOME_SATELLITE_HOST`, `HOME_SATELLITE_KEY`), bypassing HA, and logs and
  notifies that HA missed it.
- **Bedtime check**: at a configured time, when an alarm is armed for the next morning,
  Totem checks that HA, the Voice PE and the speaker are online and not muted, and warns out
  loud and with a push while the owner is awake.
- Snooze and dismiss: by voice (HA intents), from the Home tab, or from the push.
- **Decisions from review (#325)**:
  - *Trust HA's own record, not Totem's model of HA's schedule.* HA rang = a
    `totem_alarm_ringing` event; only across a gap in Totem's event stream, the ring
    automation's `last_triggered` within seconds of the ring (HA is never early). While the
    stream was up, a fired automation with no ringing event (a broken ring script) is a miss. The sunrise ramp is its own automation
    (`totem_alarm_<id>_sunrise`), so a ramp is never read as a ring.
  - *Ring times are HA's*, in HA's `time_zone` (`/api/config`); a different Totem zone is shown
    in `GET /api/home/alarms` and the bedtime check, never used for alarms.
  - *DST: HA alone rings exactly once on both nights.* The trigger is a template,
    `today_at('HH:MM') <= now()` for an hour compared as instants, which fires once a day
    (HA's plain time trigger skips or doubles); `today_at` resolves a skipped or repeated time
    as Totem's `instantOn` does.
  - *HA unreachable at the 60 s check:* Totem waits until 3 minutes after the ring time, reads
    `last_triggered` once HA is back, and rings the backup only if HA still has not rung.
  - *`script.totem_alarm_ring` is reserved* on the generic paths like the alarm automations.
  - *"Skip tomorrow's alarm" by voice* skips only a ring due before the end of the next local
    day (HA's zone); otherwise it does nothing and pushes "No alarm tomorrow to skip". An
    unknown `alarm_id` is refused, not redirected; a skipped one-off is disarmed; every voice
    skip pushes which ring it skipped.
  - *HA restarting mid-ring:* back within 60 minutes of a ring with no `totem_alarm_dismissed`
    heard and the ring script off, HA's logbook decides by order: HA's `stopped`/`started`
    before the script's `off` entry and the backup rings it (the same alarm, still owed); the
    `off` first and the ring is over; neither yet and it is asked again. The recorder keeps the
    script for this (totem-home); without it, a start since the ring rings it, and no start is
    believed only after `/api/config` says `RUNNING` on two ticks in a row.
  - *No stop handler in the client:* the infra stack's `stop_grace_period: 2m` is what gives HA
    a clean stop, which saves the restored state the alarms rely on.
  - *The engine ensures `input_text.totem_away_days`* (created with `max: 255` through HA's
    input_text API if missing), through its own narrow path: no owner step.

## 5. Voice lane (`home/voice/`)

- HA's pipeline: wake word → STT → HA local intents first → otherwise the **Totem
  conversation agent**, a small custom HA integration in the infra repo
  (`custom_components/totem_conversation`). It POSTs
  `{ text, conversationId, language, deviceId, satelliteId }` to `/api/home/converse` with
  `HOME_VOICE_TOKEN` (its own token, checked before the auth gate; never `BRIDGE_SECRET`) and
  speaks `{ speech, continueConversation }`. If Totem doesn't answer in 8 s the integration
  says "My brain's offline right now."
- Totem answers with a **fast lane**: one direct model call through CLIProxy's API
  (`HOME_VOICE_LLM_URL`, `HOME_VOICE_LLM_KEY`, `HOME_VOICE_MODEL`), not an agent CLI spawn,
  because a CLI's start-up alone is too slow to speak. Narrow tools: weather (HA's weather
  entity), calendar, tasks, reminders, memory read, HA control. Reply style: a device command
  gets "Okay" or nothing; a fact gets one sentence; an open question gets a short
  conversational answer. Real work gets "On it, I'll send it to your phone" and starts a normal
  Totem chat with the request, which notifies when done. *(Superseded: the answer is now said
  on the satellite that heard him, the phone only as the fallback; `docs/home.md` → Spoken back.)*
- Transcripts go to one **Voice** chat (`thread.kind: 'voice'`), whose messages older than
  30 days are dropped on a daily job. Durable facts may go to memory like any chat.
- **Decisions recorded at review (#326):**
  - A hand-off posts the owner's literal words (what HA heard, his earlier words in the
    conversation as context), never the model's text; the model gives only a title.
  - *(Superseded by the owner's decision: a hand-off chat runs at Full access for its whole
    life, never Supervised, on Opus, Sonnet once Opus is spent, else Codex; outward sends stay
    inbox proposals; `docs/home.md` → Voice.)* A hand-off chat has nothing pre-approved for its whole life (`origin: 'voice'`, set only
    by the bridge): every run of it, whoever starts it, is Supervised with no connector,
    browser, computer-use or path allow rule, so every such call goes through the approval
    card; "Always allow" rules the owner grants in it still apply. The hand-off turn expands
    no skill command. Providers without a permission mode (OpenCode) refuse it.
  - Voice controls are narrower than agents': light/switch on/off/toggle, `scene.turn_on`,
    `script.turn_on` of a named script, media player play/pause/stop/volume/next/previous.
    Timers only through `set_timer` (1–1440 minutes) and `cancel_timer`, on the configured
    timer. No announce, `tts`, automation, `input_*` or button.
  - Voice chat ids compare lower-cased (APFS is case-insensitive).
  - *(Superseded with the line above.)* Hand-offs run on a healthy Claude account (signed in, not out of usage), the chosen
    one first; else on Codex, isolated (every server Codex would load off, as
    `codex mcp list` confirms, and apps, plugins, computer use and web search off), failing
    closed when that cannot be confirmed; else an
    unwell Claude account. Grok Build and OpenCode never run one ("I can't hand that off right
    now"). The CLI accounts' own settings (Claude's `permissions.allow` or launch args,
    Codex's launch args) can still pre-approve; an owner step checks them before release.
  - No agent tool returns the Voice chat: it is left out of thread listing and search, and
    refused to thread reads and to totems. That limits the tools, not an agent holding the
    bridge secret (AGENTS.md → "Agents can read what the bridge's user can read").
  - The Voice chat is written only by the bridge: a client's turn, queue, steer and delete
    are refused. It stays listed but an exchange does not move it to the top (`updatedAt`
    is not bumped). Hand-off chats are ordinary chats, not pruned with it.
  - The converse throttle keys on the socket address, so HA calls Totem directly, not
    through a proxy shared with other callers.

## 6. Admin (`home/admin.ts`)

Zigbee pairing (the `zha.permit` service with a countdown; HA has no `zha/permit` command), adding an integration through HA's
config-flow API with **one generic renderer** for every flow's `data_schema` (voluptuous
serialized: string, int, float, bool, select, multi-select, password; errors and
`description_placeholders`; `form`, `external`, `progress`, `menu`, `create_entry`, `abort`
steps), areas (create, rename, assign devices and entities), entity renaming, the Piper voice
and the pipeline's settings, update and backup status. Every write is in `APPROVAL_ROUTES`
(low risk: session or the code), and so is reading a flow (HA's GET runs the step again).

**Decisions from review (#329):**
- *The `Totem` and `Local only` pipelines are protected.* Speech to text is never set to none on
  either, `Local only` keeps HA's local conversation agent, a TTS language the engine does not
  speak is refused, and any other engine change on those two asks for confirmation naming the
  fallback. Neither is ever renamed.
- *Helpers (Template, Group…) stay in HA's own UI for v1*; the admin adds integrations only.
- *Hidden service-device entities stay out of Areas* (intended); an area counts them anyway, so
  Delete is offered only when the bridge will allow it.

## 7. Clients

- **Web**: a Home rail item (Lucide icon through `navIcons.tsx`), shown only when configured.
  Phone-first. Main screen: the room's lights and scenes, next alarm (snooze, skip), now
  playing (Spotify or brown noise), device health, automations. Alarms and Admin are their
  own screens inside the tab.
- **iPhone app**: the same screens natively (`mobile/src/features/home/`), opened from the
  Overview's app row; shared types and pure logic byte for byte under `mobile/src/lib/home/`.
- Layout follows the Productivity tabs (`web/src/productivity/kit.css`) and is drawn in the app
  the same way.

## 8. Infra repo

Private repo `totem-home`: the HA host's compose stack (HA, Music Assistant,
Speech-to-Phrase, Piper) with memory limits, the Totem host's Wyoming whisper service, the
Voice PE ESPHome config and the "Hey Totem" wake-word model, the conversation integration,
and backup, restore and move-to-a-new-box runbooks.

## 9. Build order

1. Infra stack · wake word + Voice PE · HA client and tools (contract)
2. Home tab (web) · alarm engine · voice lane · conversation integration
3. Home in the app · alarm editor (web + app) · admin (web + app)
4. Setup checklist, smoke e2e, release PR

## 10. Testing

Tests never reach the network: HA, ESPHome and the model are fakes injected into the module.
A smoke run uses a throwaway HA container on the dev machine with demo entities, never the
real one.
