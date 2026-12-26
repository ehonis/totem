# Totem MCP Server — spec

**Status:** built and live; this document is the maintained design and operations reference.
**Goal:** let ChatGPT (priority), Claude.ai, and Claude Code talk to Totem as a first-class
system — read its real state, write through scoped tools, and escalate open-ended work into
the existing confirm-only inbox.

---

## 0. Naming — do not confuse these two

The repo already has an MCP component pointing the **other** way. Keep them straight:

| File | Direction | Role |
|---|---|---|
| `mcp-gateway.ts` (exists) | Totem → apps | MCP **client** hub. Serves in-process local tools, bridge `/mcp` slices (over one shared HTTP client per session), per-run `/agent-mcp` tools, and manifest MCP servers over **stdio** to the agent CLIs. |
| `/mcp` in `bridge.ts` (this spec) | Clients → Totem | MCP **server**. Exposes Totem itself over **Streamable HTTP** to ChatGPT / Claude. |

They share nothing but the protocol. This one is the *front door*; that one is the *back door*.

---

## 1. Why this exists

Today Totem has two front doors — the iOS Shortcut (`/ask-text`) and the web dashboard — and
both require *being in Totem*. The stated use pattern is "I tell it to do things; I don't want
to build a chat interface." An MCP server inverts that: the chat interface becomes ChatGPT,
which you already have open, and Totem becomes the hands and the memory behind it.

Design consequence: **this is not a chat proxy.** A single `ask_totem` passthrough tool would
re-create the thing you don't want — slow, lossy, and the model can't reason about what came
back. Instead the server mirrors the `/api/*` direct-read surface as typed tools, so the cloud
model reads real structured state at ~200 ms and reasons over it itself.

This preserves the architecture's core rule: **direct reads, agent writes.**

---

## 2. Topology

```
ChatGPT / Claude.ai  (cloud, public internet)
   │  Streamable HTTP + OAuth 2.1 (DCR + PKCE)
   ▼
Cloudflare Access  ── managed OAuth, authorization server
   │  injects Cf-Access-Jwt-Assertion
   ▼
Cloudflare Tunnel  (cloudflared.service, already running)
   │  <your-host> → localhost:8787
   ▼
bridge.ts  POST /mcp        ← new; validates the Access JWT
   ├── read tools   → existing direct readers (fetchTodos, readHabits, …)
   ├── write tools  → existing writers (createTodo, logHabit, …)
   └── escalate     → runAgent(…, channel:'mcp') → staged into data/brain/inbox.md
```

Nothing new is deployed. The tunnel, the hostname, and the Access app all already exist.

---

## 3. Transport

**`POST /mcp`** on the bridge — MCP Streamable HTTP, protocol version `2025-06-18`.

- Accept `application/json`; respond `application/json` for unary calls.
- SSE (`text/event-stream`) responses are **not** required for v1 — every tool here is a short
  request/response. Advertise no `logging` or `sampling` capability and the clients won't ask.
- `GET /mcp` returns `405`. No server-initiated streams in v1.
- Session: honour `Mcp-Session-Id` if a client sends one, but keep the server **stateless** —
  each call re-reads from disk/API. Simpler, and survives a bridge restart mid-conversation.
- `DELETE /mcp` → `204`, no-op.

Reuse the JSON-RPC framing already written in `mcp-gateway.ts` (`serve()`, lines 392–439). It's
the same dispatch — `initialize` / `ping` / `tools/list` / `tools/call` — just over HTTP instead
of stdin. Factor that dispatch into a shared helper rather than copy-pasting it.

### Methods

| Method | Behavior |
|---|---|
| `initialize` | Returns `serverInfo` `{name: "totem", version}`, `capabilities: {tools:{}, resources:{}}`, and the `instructions` block from §5. Logs `mcp: <client> connected` once per session (`Mcp-Session-Id`). |
| `ping` | `{}` |
| `tools/list` | Full enabled tool table (§6) in one response (no pagination; per-tool availability checks are isolated so one failing set does not drop the others). |
| `tools/call` | Dispatch. Tool failures return `{isError: true, content:[…]}`, **not** JSON-RPC errors, so the model sees the message and can recover. |
| `resources/list` / `resources/read` | The self-description documents (§5). |

---

## 4. Authentication

This is the part that actually gates the project, and the answer is **already sitting in your
infrastructure**.

### 4.1 The constraint

ChatGPT custom connectors require a public HTTPS endpoint speaking Streamable HTTP, authenticated
with **OAuth 2.1 including Dynamic Client Registration**, or not at all. **Static bearer tokens are
not accepted** — so `BRIDGE_SECRET` cannot be the auth story for the cloud clients.

With Cloudflare Access in front of `<your-host>`, Access answers non-browser
requests with a `302` to `<team>.cloudflareaccess.com`. Verified:

```
$ curl -sI https://<your-host>/health
HTTP/2 302
location: https://<team>.cloudflareaccess.com/cdn-cgi/access/login/…
www-authenticate: Cloudflare-Access resource_metadata="…/.well-known/cloudflare-access-protected-resource/health"
```

and that metadata document currently advertises exactly one auth method — `cloudflared`, the
interactive CLI flow. No cloud MCP client can complete that. **As of right now, ChatGPT cannot
connect to Totem.**

### 4.2 The fix — Access Managed OAuth

Cloudflare Access supports **Managed OAuth**: flip it on and Access stops sending `302` to
non-browser clients and instead returns `401` with a `WWW-Authenticate` header pointing at
RFC 8414 / RFC 9728 discovery endpoints. The client opens a browser, you log in with your normal
Access identity, and the client receives a real OAuth access token. Access enforces the same
policies as the browser login — it's a new transport for auth, not a bypass.

This means **zero OAuth code in `bridge.ts`**. Cloudflare is the authorization server.

It is opt-in per application, so it must be turned on deliberately.

**Recommended: a separate Access application scoped to the `/mcp` path**, rather than enabling
Managed OAuth on the whole `<your-host>` app. Two reasons: the dashboard's browser
session behavior stays exactly as it is today, and the MCP surface gets its own policy, its own
session duration, and its own audit trail that you can revoke without logging yourself out of
Totem.

Configuration (API form; the dashboard equivalent is Zero Trust → Access controls →
Applications → Advanced settings → Managed OAuth):

```jsonc
{
  "oauth_configuration": {
    "enabled": true,
    "dynamic_client_registration": {
      "enabled": true,             // ChatGPT requires DCR
      "allowed_uris": [
        // ChatGPT's connector redirect URI — read the exact value off the
        // ChatGPT connector setup screen; do not guess it.
        "https://chatgpt.com/*",
        "https://claude.ai/*"
      ]
    },
    "grant": {
      "access_token_lifetime": "5m",
      "session_duration": "24h"
    }
  }
}
```

`GET` the existing app config first and `PUT` it back whole — a partial `PUT` overwrites the rest
of the application.

### 4.3 What the bridge must still do

Access being in front is not sufficient. `bridge.ts` listens on `localhost:8787` and is reachable
over Tailscale, so `/mcp` is bypassable from inside the tailnet. The bridge validates independently:

1. If `Cf-Access-Jwt-Assertion` is present → verify it properly:
   - signature against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` (JWKS,
     cached with a TTL, refetched on unknown `kid`),
   - `aud` equals the MCP application's AUD tag,
   - `iss`, `exp`, `nbf`,
   - `email` equals the single allowed identity.
   Node's built-in `crypto` verifies RS256 — this stays zero-dependency.
2. Else if `Authorization: Bearer <BRIDGE_SECRET>` matches → allow. This is the local/Tailscale
   path and how **Claude Code** connects (it can inject static headers; ChatGPT cannot).
3. Else → `401` with a `WWW-Authenticate` header. Do **not** fall through to the dashboard's
   `authorized()` behavior.

New env: `ACCESS_TEAM_DOMAIN`, `ACCESS_MCP_AUD`, `ACCESS_ALLOWED_EMAIL`. Add to `.env.example`.

Fail closed: if `ACCESS_MCP_AUD` is unset, refuse JWT auth entirely rather than accepting any JWT.

---

## 5. Self-description — "know everything about it, what it truly is"

An MCP client that only sees tool names doesn't understand Totem; it guesses. Three layers fix
that, and this is the highest-leverage part of the spec.

**Layer 1 — `instructions` at `initialize`.** Every client injects this into its system prompt.
Roughly 400 words, generated at startup, covering: what Totem is and where it runs; that reads
are direct and cheap so it should read freely; that writes are scoped and real; that anything
open-ended goes to a confirm-only queue and **will not happen until the owner approves it in the
dashboard**; the current local date + timezone; and the hard rule that it must never invent a
`P`-id or claim a proposal was actioned.

**Layer 2 — resources.** Read-only documents the client can pull on demand:

| URI | Source | Why |
|---|---|---|
| `totem://manual` | `AGENTS.md` | The full operating manual — the canonical "how it works". |
| `totem://overview` | `TOTEM-OVERVIEW.md` | The architecture and design-rationale doc. |
| `totem://state` | generated | Live snapshot: enabled providers, default provider/model, MCP connections + health, enabled schedulers, feature flags. |
| `totem://brain/{path}` | `data/brain/**` | Individual notes, via the existing `readBrainNote` path guard. |

`AGENTS.md` is 52 KB — serve it whole (clients chunk it themselves) but keep it out of
`instructions`.

**Layer 3 — the date table.** `buildPrompt()` already injects a 14-day weekday→ISO table because
that was the single biggest source of early mistakes. Cloud models have exactly the same problem
and no access to that prompt. Put the same table in `instructions`, and have every tool that
accepts a date echo back the resolved absolute date in its response so drift is visible.

---

## 6. Tool surface

Namespace with a `totem_` prefix — ChatGPT shows tools from all connectors in one list.

Every tool response is `content: [{type:"text", text: <compact JSON>}]`. Prefer compact JSON over
prose: the cloud model is the one doing the reasoning, so give it data, not sentences.

### 6.0 The registry — one entry per tool

Every tool Totem has is one entry in `mcp/registry/<family>.ts`. All of these are generated
from it, so none can disagree with another:

| Surface | What it takes from the registry |
|---|---|
| `/mcp` (`totem_*`) | the list, titles, schemas, hints, the action-log verb and the server instructions |
| the gateway (`<family>__<tool>`) | the apps it lists, each tool's short name and its instructions |
| a chat run's `/agent-mcp` | `mcp/registry/run.ts`: which tools a run's grant offers |
| voice | what a chat started by voice, the speaker's quick reads and the live voice may use |

An entry is data. How a tool runs is a handler beside its subsystem, bound to the entry by
name when the bridge starts. `mcp/registry/snapshots/` records what each surface offers
(`surfaces.test.ts`), so a change to any of them shows in the diff.

**Adding a tool**

1. Add the entry to its family's file (or a new file, listed in `index.ts`): name (§6.0b), title,
   description, input and output schema, one of the `ANN` hint presets.
2. Add `audit: '<verb>'` only when the tool's whole effect is one write that no service
   logs itself.
3. Decide `voice`. Leave it out and every voice lane refuses the tool. `chat` lets a chat
   started by voice use it, `live` the dashboard's live voice, and `speaker` the speaker's
   own quick reads (read-only tools only: anyone in the room can ask).
4. Add its handler: to the family's array in `bridge.ts`, or to the object the family's
   `*/mcp.ts` returns. A family of the gateway names its `gateway` and `about`.
5. Say in the family's `instructions` (for `/mcp`) or `gatewayInstructions` what an agent
   must know before it calls anything. A tool named there must exist.
6. `UPDATE_MCP_SNAPSHOTS=1 node --test mcp/registry/surfaces.test.ts`, and read the diff.

A result or an error is served by both `/mcp` and the gateway, which list a tool under
different names, so it says "the current usage" rather than naming either.

### 6.0b Names

A tool of a gateway family is listed as `<app>__<verb>[_<object>]` in the gateway and
`totem_<app>_<verb>[_<object>]` on `/mcp`: `tasks__list`, `chats__read`, `drive__read_sheet`.
The app says what it is about, so the verb does not repeat it. Tools only `/mcp` has
(calendar, habits, notes, the inbox, connections) and a chat run's own `browser__*` tools
keep the names they always had.

A connected server keeps its id and its tools keep the server's names, less a repeat of that
id at the front: `helpdesk__helpdesk_search_tickets` is listed as `helpdesk__search_tickets`.
When two of its tools would then share a name, both keep their own. A name too long for a CLI
(`mcp__totem-gateway__<name>` must stay under 64 characters) is cut and ends in a hash of the
whole name. The server is always called by its own name for the tool.

**Old names.** `mcp/registry/names.ts` lists every name one of Totem's tools had before. An
old name is accepted and never listed. It is an exact string: another case, a part of a name
or a value that is not a string is an unknown tool. A listed name is looked up first and an
old one only when nothing lists it, on the same server, so an old name never reaches another
server's tool.

**One name, once.** Whatever takes a name from outside turns it into the current one before
anything judges it: `currentName` for `/mcp` and the live voice, `Gateway.canonicalName` for the
gateway, `totem_call_connection` and `wait_for`. Voice rules, permissions, waits, the action log and
the usage log only ever see that name. For a connected server's tool, the voice limits and
the read-only rule judge the server's own name for it, since a cut or shortened one may hide a verb.

**What was saved before a rename** is read under both names and never rewritten:

| Saved | Read as |
|---|---|
| A tool switched off (`data/claude-tools.json`) | Off under every name the tool has had. Switched on again, all of them go |
| "Always allow in this chat" | A rule for the same tool under its name now, or left out while nothing can say which tool it was. New rules for a connected server's tool keep the server's own name for it, and one that cannot be told for certain is not saved: the approval's row says "Approved, but not saved for this chat" |
| Skills, totem prompts | The text a run gets names tools as they are listed now, because Claude Code and Codex refuse an unlisted name before Totem sees it. The file keeps its words |
| Rows of the usage log | Counted and shown as one tool, under its name now. Action log rows from before keep the name they were written with |

**How old a server's list may be.** What `desk__close` means can change with the server's list, so
an "Always allow", a saved prompt and a Claude run's switches on two near names are read by a
list at most ten minutes old (`mcp/registry/live-names.ts`). An older or missing one is asked for
app by app: a turn waits up to 3 s for an app once, an app that did not answer is asked again no
sooner than a minute later, and one that was slow the last time is not waited for again. Until it
answers, its rules allow nothing (he is asked again) and its switches deny every spelling. "Always
allow" is saved by a list made after the agent asked, and not for a name seen to change its tool
since the reply began. Nor for `desk__close` when the app's first list, made during that reply,
has `desk_close` too: the reply may have had that one under the name. `wait_for` and the speaker
check a switch by the list of the connection they call through, which may be up to six hours old.

One change is not seen: Totem had no list of that app from just before the reply (it has
restarted, say, or its last one was already out of date), and while the approval waits the
server drops `close`, or swaps it for `desk_close` or back. The new list then looks as if it had
always been so, and the rule is saved for the tool that has the name now, not the one he was
asked about.

**During a deploy** the files change before the bridge restarts. A gateway started in between
takes the bridge's tools under either name and calls each as the bridge listed it, so nothing is
missing before or after the restart.

**Renaming a tool:** change `name` in its entry, add its old `/mcp` and gateway names to
`OLD_NAMES`, change the prompts, seeds and docs that say it, then update the snapshots
(their diff should be the name and nothing else). Never take a row out, and never give a new
tool a name that is in the table.

### 6.0c On demand

A connected server can have well over a hundred tools, and most agent CLIs put at least every name
in the prompt of every chat. **On demand**, the gateway lists two tools for such an app instead:

| Tool | What it does |
|---|---|
| `<app>__find_tools` | Searches the app's tools by what they do or by name. Matches come with their arguments; with no query it lists every name |
| `<app>__call_tool` | Runs one of them: `{ tool, arguments }` |

`resend`, `neon` and `stripe` start on demand and every other server in full. The owner changes that
per server in Settings → Connections (`onDemand` in the manifest, `POST /api/mcp/on-demand`). It
holds from the next run on.

**`call_tool` is a spelling, not a tool.** Whatever takes a call asks `realCall`
(`mcp/registry/on-demand.ts`) first, turns the name inside into the current one, and judges, runs
and counts that. So these are the direct call's checks, made in the same place:

| Check | Through `call_tool` |
|---|---|
| A voice run's limits | On the real tool, by the server's own name for it |
| A tool switched off for Claude | Refused under every name it has had, and not found by `find_tools` |
| `wait_for` | Stores and judges the real tool: read-only, switched off, unknown |
| Usage log | The real tool's name, never `call_tool` |
| Waiting for a server to connect, a route, a deadline | The real tool's |

It only reaches tools of its own app, and never another wrapper. A made-up name is an unknown tool.

Arguments left beside `tool` instead of inside `arguments` are refused with those words, never dropped.

**Which runs get it: Claude Code on Full access, and nothing else yet.** A CLI checks its own rules
by the name in its list, so a rule on `resend__send-email` would not see that name behind
`resend__call_tool`. An app is therefore on demand only where nothing by name can be missed
(`providers/on-demand.ts`). All of these must hold, and whatever is missing, unreadable or not
understood brings the full list back:

- Totem started the run, on this machine, with Full access, where no permission is asked, and it is
  not read-only. The bridge says so in the run's environment (`TOTEM_MCP_ON_DEMAND`: the apps, the
  tools switched off). The gateway takes it only from Claude Code, and Totem never passes on one from
  its own environment. A CLI the owner starts himself, a phone request and a run on another computer
  get the full list.
- The account's launch arguments are only `--model`, `--fallback-model`, `--effort`, `--verbose`,
  `--chrome` or `--no-chrome`. Any other keeps every app in full.
- No hook may watch an MCP tool. A hook on a tool event counts as one that may, unless each of its
  matchers is a plain list of built-in tools, like `Edit|Write`. `mcp.*`, `email.*`, an empty matcher
  and an event not known here all mean the full list, for every app.
- No permission rule, setting, or tool list of an agent, skill or command names the app, or has a
  wildcard that could tell its tools apart.

The account's settings, the folder's (and every folder's above it) and an organization's are read
before each run, with their agents, skills, commands and plugins. An organization's are the managed
settings files and drop-ins on Linux and macOS and the ones Claude Code fetched; a macOS profile, or
settings that name a `policyHelper` program, mean the full list without being read further. So does a
working folder in a linked git worktree, since Claude Code then reads `settings.local.json` from the
main checkout. Each agent and command folder is read once, however links lead to it, and past 5,000
entries in all the folder counts as unreadable. An app kept in full for one of these is
logged once per reason, by the file's path or the flag's name, never its contents. **Two gaps:** Claude
Code loads skills from a `.claude/skills` in a folder *below* the working folder only once it works
there, and those are not read; nor is a Windows policy that Claude Code on WSL is told to inherit.

| CLI | What it gets | What its own check sees |
|---|---|---|
| Claude Code, Full access | On demand | `mcp__totem-gateway__<app>__call_tool`. Its deny rules for switched-off tools are still passed, and the gateway holds the same list |
| Claude Code, any other access | The full list | The real name |
| Codex | The full list | The real name. It keeps MCP tools out of the prompt itself, so there is nothing to save |
| OpenCode, Antigravity, Grok Build | The full list | The real name |

A permission ask for a wrapper can still come up (a safety check of Claude Code's own). The card names
the real tool and shows its arguments, and **"Always allow" on it is a yes to that one call**: a rule
for the wrapper would cover the whole app, so none is saved or handed to Claude Code (`onceOnly` in
`chat/approvals.ts`).

An agent with a shell on Full access can start another Claude Code, which inherits the variable. The
gateway still refuses what is switched off there. Such an agent already has the owner's access.

### 6.1 Reads — direct, no agent, no confirmation

Straight wrappers over functions that already exist in `bridge.ts`.

| Tool | Args | Backed by |
|---|---|---|
| `totem_tasks_list` | `folder?`, `status?`, `outcome?`, `source?`, `includeCompleted?`, `days?` | `fetchTodos` / `fetchCompletedTodos` |
| `totem_tasks_list_folders` | — | `fetchProjects` |
| `totem_get_calendar` | `from?`, `to?`, `account?` | `/api/calendar` reader |
| `totem_get_habits` | `days?` | `readHabits` |
| `totem_get_inbox` | `state?: open\|all` | `readInboxItems` |
| `totem_search_brain` | `query`, `limit?` | brain index |
| `totem_read_note` | `path` | `readBrainNote` (keeps the `inbox-prompts/` guard) |
| `totem_get_repos` | `limit?` | `/api/github/repos` cache |
| `totem_get_usage` | `kind?: ai\|assistant\|activity` | `/api/ai-usage`, `/api/assistant-usage` |
| `totem_get_status` | — | providers, MCP health, schedulers, flags |

Two deliberate choices. `totem_search_brain` is search-first rather than list-everything —
a graph of notes blows the context window if dumped. And every read returns a `fetchedAt`
timestamp so the model can tell fresh data from something it saw earlier in the conversation.

### 6.2 Scoped writes — real, immediate, narrow — **BUILT**

Bounded operations with no interpretation left in them. Each maps to one existing writer.

| Tool | Args | Maps to |
|---|---|---|
| `totem_tasks_create` | `content`, `dueString?`, `due?`, `priority?`, `labels?`, `folder?`, `description?` | `createTodo` |
| `totem_tasks_update` | `id`, `complete?`, fields | `updateTodo`, then `closeTodo` when `complete` |
| `totem_tasks_link_t3_thread` | `id`, `link?` or `environmentId?`+`threadId?`, `title?`, `unlink?` | `linkT3Thread` / `unlinkT3Thread` (`docs/task-t3-threads.md`) |
| `totem_create_event` | `title`, `when`, `description?`, `account?` | `createCalendarEvent` |
| `totem_update_event` | `id`, `title`, `start`, `end`, `allDay?`, `location?`, `description?` | `updateCalendarEvent` |
| `totem_log_habit` | `id`, `date?`, `count?`, `delta?`, `complete?`, `note?`, `value?` | `logHabitRecord` |
| `totem_write_note` | `path`, `markdown`, `mode: append\|create` | `writeBrainNote`. **No overwrite** |

Guardrails, as shipped:

- **`totem_write_note` cannot overwrite.** `append` (creates if absent) and `create` (refuses if
  the path exists) only. Not a flag that defaults off — the mode simply does not exist, so a remote
  model clobbering the second brain is impossible rather than merely discouraged. Editing a note in
  place stays a dashboard/local-agent job.
- **Path confinement** reuses `readBrainNote`'s guard: inside `MEMORY_ROOT`, `.md` only, and
  `inbox.md` / `inbox-prompts/` excluded. Verified against both `../` traversal and `inbox.md`.
- **No deletes.** Not tasks, not habits, not notes, not events.

Three deviations from the original spec, all deliberate:

1. **`totem_complete_task` folded into `totem_tasks_update`** as a `complete` flag, to keep the tool
   count down. Fields are applied *before* the close, so a combined edit-and-complete is unambiguous.
2. **Calendar writes are in.** The spec deferred them on multi-account alias routing. That blocker
   turned out to be already solved: `totem_get_calendar` returns composite `account:eventId` ids
   and `updateCalendarEvent` resolves the account from them, so an edit round-trips to the right
   calendar without any new mapping. Verified create → update → delete across the `personal`
   account. Deletion is not exposed as a tool but is reachable through §6.5 if needed.
3. **`totem_resolve_inbox` is NOT built**, closing open item §9.3. Letting the cloud model approve
   proposals — including the escalations it staged itself — would defeat the confirm-only design in
   §6.3 and let it spend agent quota unattended. Approval stays in the dashboard.

**Known gap: no idempotency keys.** The spec called for an `idempotencyKey` on every write with a
TTL'd `data/mcp-idempotency.json` map. Not built. A cloud client that retries on timeout will
therefore create a duplicate task or a duplicate note block. This is the one specced guardrail that
is missing, and it is the most likely source of day-to-day annoyance.

### 6.3 Escalation — a prompt in the inbox, confirm-only — **BUILT, REDESIGNED**

The original design had `totem_escalate` run an agent *immediately* to author finished
`todo`/`calendar`/`github` proposals, then stage those. That is superseded. What shipped stages **the
prompt itself** as a new inbox kind, and the agent runs only after the owner accepts it into T3 Code:

```jsonc
{
  "name": "totem_queue_prompt",
  "arguments": {
    "title":    "string, required — the line the owner sees in the inbox",
    "prompt":   "string, required — the full self-contained brief for the agent",
    "provider":  "codex | claude | cursor | opencode",   // required
    "model":     "string, optional — must be current; see the model gate below",
    "reasoning": "low | medium | high | xhigh | max | ultra — codex and claude only",
    "why":       "string, optional — why this needed a coding agent"
  }
}
```

Why this is better: nothing runs before the yes/no, so a bad escalation costs nothing, and the thing
the owner approves is the thing that will run rather than a summary of it. It also means `dryRun` is
unnecessary — staging *is* the dry run.

- **New inbox kind `prompt`**, destination "T3 Code". Same `P<N>` sequence, same `- [ ]`/`- [x]`
  semantics, same file. The brief goes to `inbox-prompts/P<N>.md`; the details drop-down previews it
  along with the suggested provider and model.
- **Accepting** opens the brief as a new T3 Code thread (`T3_CODE_URL/new?prompt=<brief>`, default
  `https://app.t3.codes`), where the owner picks the project and model and starts it. The dashboard
  opens the tab in the same click and the resolve only stamps `opened in T3 Code`; Totem runs
  nothing itself. Only the dashboard can accept one: `totem_resolve_inbox` refuses, since there is
  no browser on that side to open it in.
- **Staging is serialised** through the same queue as accept/deny, because both rewrite `inbox.md`
  and an append racing a resolve would drop one of the two edits.

#### The model gate

A cloud model asked to name a model id will name one from training, and those go stale faster than
anything else in this system. Codex does not reject a retired id in a way anyone notices either: it
returns a 400 for the turn, emits no assistant message, and **exits 0**. On 2026-09-08 that put P86
in the log as a successful 7-second agent run whose recorded output was the MCP auth warnings from
stderr, having built nothing.

So the id is never trusted:

- `listCodexModels()` reads `~/.codex/models_cache.json` — the catalog the CLI itself refreshes from
  the server — and keeps only `visibility: "list"` entries in the **newest generation** it
  advertises. That is Sol / Terra / Luna today and follows the CLI's own picker as models ship, with
  no code change. `CODEX_MODEL_ALLOWLIST` overrides it. Claude Code publishes no catalog, so its
  models are seeded in `MODEL_SEEDS` as full ids, each with a one-line `note` on what it is for
  and what it costs. To select Opus or Sonnet 5.6, use `claude-opus-5-6` or `claude-sonnet-5-6`.
  Saved `opus` and `sonnet` aliases still select 5.5. Retired ids map to a replacement in the
  same family through `CLAUDE_SUCCESSORS`.
- `resolveModelChoice(provider, model, effort)` is the single gate. **Strict** for anything being
  staged or proposed: an unknown id throws with `validModels` attached, so the caller can retry in
  one round trip instead of getting a bare refusal. **Lenient** at run time (`runAgent`, the web
  chat, `startInboxPromptRun`): it falls back to the live default and logs, so a hand-edited or
  pre-gate inbox line still runs — and the run is labelled and recorded with the model that
  *actually* ran, not the one the line asked for.
- A saved model preference for an id no longer in a closed catalog is dropped from
  `listChatModels()`, so neither the Providers picker nor `totem_list_models` can offer it.
- Reasoning level rides alongside as `effort`: `-c model_reasoning_effort=` for codex, `--effort` for
  claude. It is validated against that specific model's `supported_reasoning_levels` (Luna has no
  `ultra`, for instance), defaults to the model's own default, and is written onto the inbox line so
  the approval names it.
- A run that finishes with no assistant message now **throws** rather than returning stderr as the
  reply. That is what made a failure look like a success; nothing else would have caught it.

### 6.4 Provider selection — usage-aware — **BUILT**

`totem_pick_provider` exists because "pick a provider" is otherwise a guess. It returns the owner's
priority order with live login health and live subscription headroom, and names a recommendation.
It also carries each provider's live model catalog with per-model reasoning levels, so the caller
can choose a model in the same round trip — a second call to learn the catalog is a call it would
skip in favour of guessing.
`totem_queue_prompt` re-checks the choice at stage time and **refuses** with the better provider
named rather than staging something that will fail on accept.

Priority: **codex → claude → cursor → opencode** by default. The order is a preference about
which subscription background work should spend first, not a judgement about capability; adjust
it to your own plans. Opencode is last and unmetered — it is also `runAgent`'s existing throttle
fallback.

- **`chatgpt` is an alias for `codex`**, along with `openai`, `gpt`, `anthropic`, `claude-code` and
  others. A cloud model calls itself ChatGPT and has no reason to know the CLI id; making it guess
  produced exactly the errors this alias table removes.
- **Headroom is the *binding* meter** — the tightest one — because a provider with 90% of its weekly
  budget and 2% of its 5-hour budget cannot take work now. `minRemainingPct` defaults to 20.
- **Model-scoped meters** (Claude's "7-day Fable") gate one model, not the provider, so they are
  reported but never gate. Reported under `scopedMeters`.
- **An unreadable quota is not free quota.** The usage poller returning HTTP 429 is a poller
  failure, not an exhausted plan, so the provider stays eligible — stranding work on a poller hiccup
  would be worse — but the candidate is flagged `quotaUnknown` with a note saying so, rather than
  silently reading as healthy.
- Health is **force-checked**, never served from the 10-minute cache. A stale "ready" is the wrong
  thing to spend an agent run on.

### 6.5 The other wired connections — **BUILT**

Totem is already an MCP *client* to Google Calendar, Plaud, GitHub and Vercel via
`mcp-gateway.ts`. The same `Gateway` class now runs in-process inside the bridge, so an external
client reaches all of them through this one connection.

| Tool | Does |
|---|---|
| `totem_list_connections` | Servers + health + tool **names**. With `{server}`, that server's full input schemas. `{refresh:true}` reconnects. |
| `totem_call_connection` | `{server, tool, arguments}` → dispatched downstream. Accepts an already-namespaced `server__tool` too, and a tool's name from before a rename (§6.0b). |

**Progressive discovery, not aggregation.** Connected downstreams can expose hundreds of tools. Merging
them into `tools/list` would hand a cloud model hundreds of schemas on every connection — more context than
the entire rest of this server — so the listing returns names first and schemas only for the server
asked about. An unknown tool name comes back with that server's real tool list attached, so a wrong
guess self-corrects in one round trip.

**Gateway connection sharing.** When `mcp-gateway.ts` runs for an agent CLI, all built-in `/mcp` tool
slices (`strava`, `finance`, `apple`, `screen`, `gmail`, `drive`, `search`, `chats`, `away`, `usage`,
`home`, `linkedin`, `x`, `totems`) share one HTTP client to the bridge (`SharedHttpClient`): one
`initialize`, one `notifications/initialized`, one `tools/list`, one `Mcp-Session-Id`, and one
`mcp: totem-gateway connected` log line per gateway session. The per-run `browser` slice talks to
`/agent-mcp` with `TOTEM_BROWSER_TOKEN` over its own client, and in-process built-ins do not dial the
bridge. Each `/mcp` slice still appears as its own entry in `statusReport()` and health, and a failure
in one slice never closes the shared bridge client for the other slices. Canonical `/mcp` tool
descriptions use `totem_*` names; the gateway rewrites references to each slice's tools into the
`<slice>__*` names its callers actually see.

The pool is cached for 10 minutes and swapped-then-closed on refresh, so a concurrent call never
lands on a gateway whose child processes have just been killed. A downstream that does not finish
its handshake and tool listing in time (30 s for `initialize`, 15 s per `tools/list` page, 45 s per
server, at most 50 pages) is closed and listed as `timedOut` with the `phase` it stuck at, so one
hung server cannot hold the pool, or `node mcp-gateway.ts --status`, open. An agent CLI that runs
the gateway over stdio gets its `tools/list` answer after at most 20 s (`listMs`,
`MCP_GATEWAY_LIST_MS`) with the servers ready by then, because Claude Code shows no tools at all for a
list that takes over about 30 s; servers that connect later are announced with
`notifications/tools/list_changed`. Codex's managed config gives the gateway `startup_timeout_sec = 60`
and a 50 s list deadline, since Codex waits only 10 s by default. Tool calls have no
timeout: some (questions for the owner, totems) are meant to take a long time. Gated on `mcpMode === 'gateway'`;
with MCP off, both tools say so instead of failing obscurely.

### 6.6 Acting on the inbox, and the audit trail — **BUILT**

§6.2 shipped without `totem_resolve_inbox` on the grounds that letting the model
approve its own escalations defeats the confirm-only design. That is now built, but
with the approval moved out of the model's reach rather than trusted to it. Full
design in **`docs/logs.md`**; the short version:

| Tool | Does |
|---|---|
| `totem_propose_command` | Stages a shell command as a new `command` inbox kind. Does not run it |
| `totem_request_approval` | Requests a conversation lease. Returns a random `approvalSessionId`, `pending`, and **no code** |
| `totem_check_approval` | Polls that `approvalSessionId` for his decision |
| `totem_resolve_inbox` | Accept/deny with the reusable `approvalSessionId`; refuses unless its lease is active |
| `totem_read_logs` | The action log, filterable, `correlationId` to follow one chain |
| `totem_get_output` | stdout/stderr/exit code of a command that ran |

The reason this is not just an instruction: **a tool call is the action.** There is
no moment between "the model decided" and "it happened" in which prose can
intervene. So the lease is created pending and carries a one-time activation code
that goes only to the owner. After approval, the requesting client may reuse its random
`approvalSessionId` for any number of staged inbox actions. Every authorized use
atomically increments `useCount` and moves the inactivity deadline one hour ahead;
one quiet hour or manual revocation ends the lease permanently. `Mcp-Session-Id`
is transport metadata, not this trust boundary. `logs/approvals.test.ts` and
`logs/approval-controller.test.ts` specify the state machine and real resolution
path.

Both `totem_queue_prompt` and `totem_propose_command` now **require** an
`explanation` and a `why`, rejected below 8 characters. These are not metadata:
they are rendered as the body of the approval card, above the buttons. Denying
needs approval too, because quietly clearing the queue loses work as surely as
accepting the wrong thing.

Commands are screened by a refusal list (privilege escalation, filesystem
destruction, piping the internet into a shell, credential exfiltration, force-push,
history erasure) at **both** stage and accept time. Those cannot be staged at all.

The lease does not make inbox resolution idempotent. The inbox still owns that:
once a proposal is resolved it is no longer open, so a retry cannot run it again.
The additive writes in §6.2 are still unprotected; see §9.6.

### 6.8 Tool annotations and output schemas — **BUILT**

Every MCP client applies **pessimistic defaults** to any hint a server omits:
`readOnlyHint` defaults false, `destructiveHint` true, `openWorldHint` true. We
declared none, so ChatGPT rendered `totem_tasks_list_folders` — a two-line read — as
**PUBLIC WRITE · OPEN WORLD · DESTRUCTIVE · OUTPUT SCHEMA RECOMMENDED**. That was
not a client bug; it was the spec's fail-safe behaviour meeting a server that said
nothing about itself.

Every tool carries a `title`, all four annotation hints stated explicitly, and an
`outputSchema`, in its registry entry (§6.0). `mcp/registry/snapshots/mcp.json` has one
line per tool, so the whole safety matrix is reviewable as a unit.

| Preset | readOnly | destructive | idempotent | openWorld | Used by |
|---|---|---|---|---|---|
| `readLocal` | ✔ | ✘ | ✔ | ✘ | habits, brain, inbox, logs, outputs, status, usage, models, approvals |
| `readRemote` | ✔ | ✘ | ✔ | ✔ | tasks, calendar, projects, repos, connections |
| `addRemote` | ✘ | ✘ | ✘ | ✔ | `tasks_create`, `create_event` |
| `editRemote` | ✘ | ✔ | ✔ | ✔ | `tasks_update`, `update_event` |
| `appendLocal` | ✘ | ✘ | ✘ | ✘ | `write_note` |
| `editLocal` | ✘ | ✔ | ✘ | ✘ | `log_habit` |
| `stageLocal` | ✘ | ✘ | ✘ | ✘ | `queue_prompt`, `propose_command` |

Three tools are marked individually because no preset fits:

- **`request_approval`** — writes (a lease), but **idempotent** for an identical
  pending request from the same client, which returns the existing lease instead
  of asking the owner twice. That is real behaviour, not a hint.
- **`resolve_inbox`** — `destructive` and `openWorld`, because accepting is the
  moment the real world changes: it files the issue, runs the command, starts the
  agent. The reusable lease does not change the proposal's non-idempotent nature.
- **`call_connection`** — the downstream tool is unknowable from here and many of
  them write, so it is marked as the most dangerous thing it could be.

Two judgement calls worth recording:

- **`write_note` is non-destructive**, honestly, because overwrite is not a mode
  that exists (§6.2). The no-overwrite decision pays off twice: once in safety,
  once in the tool not having to warn about something it cannot do.
- **`openWorldHint` tracks "does this leave the box"**, not "is the entity set
  unbounded". Reading a configured third-party connection is `openWorld: true`,
  while local tasks, habits, and brain notes are false.

**Declaring an `outputSchema` obliges the server to conform to it** — the spec's
wording is MUST. `mcpResult` therefore returns `structuredContent` alongside the
existing serialised-JSON text block (kept for backwards compatibility, and built
from the same object so the two cannot drift). Schemas describe third-party object
shapes but leave them open rather than pinning fields we do not control; the only
universally required field is `fetchedAt`, which `mcpResult` always stamps.

Validating real results against the declared schemas caught two lies immediately,
which is the argument for doing it rather than eyeballing:

1. `list_models` returns `models` as an **array**; the schema said object.
2. `tasks_update` returns `todo: null` when only completing — the description even
   said so, while the type said `object`.

A **boot check** (`bindTools`, `mcp/registry/bind.ts`) enforces the contract: the bridge
refuses to start if a tool has no entry or no handler, is missing any of the four hints,
claims to be both read-only and destructive, is opened to the speaker without being
read-only, or declares an `outputSchema` that does not require `fetchedAt`. A
test would be weaker, because the failure mode here is silent — an unclassified
tool just quietly inherits the scary defaults.

### 6.11 Screen — **BUILT** (2026-10-07)

`totem_screen_get_status` and `totem_screen_screenshot`, both `readLocal`, registered only when
`SCREEN_ENABLED` is on. The screenshot is a PNG path on the machine, not inline image content,
the way `totem_apple_get_photo` hands back `imagePath`. They look and never act. Write-up:
`docs/screen.md`. `serverInfo.version` is **2.11.0**.

### 6.10 Apple Messages, Contacts and Photos — **BUILT** (2026-10-05)

Nine `totem_apple_*` tools, registered only when `APPLE_ENABLED` is on (on a Mac), so other installs
never advertise tools that can only fail. Eight read local files (`readLocal`). The ninth,
`totem_apple_propose_message`, is `stageLocal`: it writes an `imessage` inbox proposal and never
sends. `totem_resolve_inbox` refuses to accept that kind even with an approval session, so a
message to another person always needs the owner's click in the dashboard. Full write-up and
the tool table: `docs/apple.md`. `serverInfo.version` is **2.10.0**.

### 6.9 Strava — **BUILT** (2026-09-07)

Thirteen `totem_strava_*` tools expose the Strava connector (`strava/remote.ts`, which reads the owner's Strava from Bushido; full write-up
in `docs/strava.md`). They exist here rather than behind `totem_call_connection` because Strava is
not an MCP server of its own: the bridge holds the grant, so the bridge is the server.

| Tool | Preset | Does |
|---|---|---|
| `totem_strava_get_status` | `readLocal` | connected / as whom / scopes / rate-limit headroom / cache state |
| `totem_strava_get_athlete` | `readRemote` | profile + bikes/shoes with odometers + Strava's 4-week/YTD/all-time totals (+ zones on request) |
| `totem_strava_get_activities` | `readRemote` | the list, windowed and sport-filtered; `source: cache` reads the mirror |
| `totem_strava_get_activity` | `readRemote` | one activity in full; laps / zones / efforts / streams / comments / kudos opt-in |
| `totem_strava_get_gear` | `readRemote` | bikes and shoes — "miles on my bike" lives here |
| `totem_strava_get_mileage` | `readLocal` | roll-ups by day/week/month/year/sport/family/gear/all from the cache (refreshes if > 30 min) |
| `totem_strava_get_routes` / `_segments` / `_clubs` | `readRemote` | the rest of the API |
| `totem_strava_update_activity` | `editRemote` | rename / describe / re-gear / commute / trainer / hide |
| `totem_strava_create_activity` | `addRemote` | a manual activity |
| `totem_strava_update_athlete` | `editRemote` | weight |
| `totem_strava_sync` | custom: not read-only, not destructive, idempotent, open-world | refresh the local mirror; `full` is resumable |

Two decisions worth recording. **`get_mileage` is `readLocal`** even though it may trigger a sync:
the sync is best-effort and the answer comes from disk either way, and marking it open-world would
make the cheapest, most-called fitness tool look like the one that spends budget. **Every
quantity is in both unit systems** and the `instructions` FITNESS paragraph tells the model to
quote miles/mph/feet unless asked, because a cloud model doing its own metre→mile arithmetic is a
new place for it to be wrong. `totem://state` gained a `fitness` block naming the WHOOP and Strava
states and tool lists. `serverInfo.version` is **2.1.0**.

### 6.9b Goals and recommendations — **REMOVED**

`totem_get_goals`, `totem_recs_record` and the rest of both sets went in #555, with their rules in
`instructions` and the `goals` block of `totem://state`; `serverInfo.version` went to **3.0.0** and
the gateway's to **1.20.0**. A client holding the old list that calls one is told it is gone
(`retiredToolMessage` in `http/retired.ts`), not "unknown tool". The rows stay in `data/todos.db`
(`docs/retired-data.md`).

### 6.9c Lists — **BUILT**

Nine tools expose lightweight checklists end to end: `totem_lists_list`, list
create/update/delete, bulk item add, item update/delete, and todo link/unlink. Create accepts a
whole grocery or packing list in one call, while item update is the small frequent path for
checking something off. `list_todos` is relational only: an item and a task never complete one
another. All reads and writes stay in local SQLite (`openWorldHint: false`), and service-owned
action logging records each mutation once. The same tools are available to local agents under the
gateway's `lists__*` namespace.

### 6.9d Away spans — **BUILT**

Two tools: `totem_away_list` (read-only: today's trip or day off and the ones still to come) and
`totem_away_propose`, which stages an `away` inbox item and never creates the span itself; the
owner accepts it in the dashboard; `totem_resolve_inbox` refuses an `away` accept even under an
approval session. The same dates are proposed once (a repeat returns `alreadyProposed`). There is
no create, update or delete tool, because a trip found in an email is an inference (§5 of
AGENTS.md, confirm-only). Gateway: `away__list`, `away__propose`
(gateway 1.13.0). See `docs/away.md`.

### 6.9e AI subscription usage — **BUILT**

Three read-only tools for "where am I hitting limits, on which account, how often":
`totem_usage_get_current` (every account the usage poller tracks: provider, name, plan, each
window's used %, reset and status — spent, low, ok or no data — plus each provider's pool),
`totem_usage_get_history` (CLIProxy's recorded readings for its Claude and Codex logins, up to 21
days, bucketed to each window's peak so the answer stays small) and `totem_usage_get_limits`
(per account and window: cap hits, counted once per window period rather than per reading;
blocked hours from the first reading at the cap to the reset; peak and average peak; busiest days
and hours; per provider, how long every account was capped at once; coverage, gaps, accounts with
no history, and a `method` list saying how each figure was counted). They read the poller's last
snapshot and the same `/quota/history` the CLIProxy tab's graphs use: nothing refreshes a login or
spends a vendor's rate limit, and no output carries a token, key or credential path. Grok Build and
logins outside CLIProxy are live-only. Code: `ai-usage/mcp.ts`, `ai-usage/report.ts`. Gateway:
`usage__get_current`, `usage__get_history`, `usage__get_limits` (gateway 1.16.0);
`serverInfo.version` **2.14.0**.

Two more for scheduling AI work (`ai-usage/forecast.ts`, gateway 1.17.0, `serverInfo.version`
**2.15.0**):

- `totem_usage_forecast` (`usage__forecast`) projects every Claude and Codex login forward. Per
  login and window: % left, reset, pace (%/h over the last few hours, and the 7-day average),
  `runsOutAt` before the reset, and `unusedAtResetPct` (what the projection leaves when the window
  resets: capacity a scheduled job can take at no cost). Per provider: the pool's pace, when every
  login is capped at once (`blockedSpans`), and `spare` to use before resets. It follows the
  CLIProxy graphs' model (CLIProxy logins are one pool routed soonest weekly reset first; a login
  serves only while both its 5-hour and weekly windows have room; spending 5-hour points spends the
  week at the login's own measured ratio; a 5-hour window starts on first use), with one
  difference: the default `pace: "blend"` runs the recent pace for 5 h and then each login's 7-day
  average, since a busy afternoon repeated around the clock for a week is a wall of caps that never
  comes. `pace: "recent"` matches the graphs. Quiet hours and off days (owner's time zone) spend
  nothing. Logins outside CLIProxy have no history and are projected idle; Grok Build's monthly cycle is
  listed, not projected.
- `totem_usage_plan` (`usage__plan`) takes a job's size (`small` 5, `medium` 20, `large` 50, `full`
  100, or `fiveHourPct`: % of one 5-hour window on the provider's largest plan, with Claude and
  Codex plans weighted by price as in the graphs) and optional `provider`, `notBefore`/`afterHours`,
  `deadline`/`withinHours` and `reservePct` (kept for the owner, default 10). It steps the same
  projection and returns the first login and time where both windows hold the job: `best`
  (`startAt` local, `startAtIso` for a scheduler, `startsNow`), up to three alternatives, `tooBig`
  for logins where the job exceeds a whole window, and `afterDeadline` when nothing fits in time. At
  the same start time it prefers a login whose week would otherwise reset unused.

### 6.10 Versioning and protocol negotiation — **BUILT**

`serverInfo.version` is **4.1.0**: tasks, lists, chats and a few others are listed under the
names of §6.0b, and the names they had before still work. The sentence for the owner on `totem_request_approval`,
`totem_resolve_inbox` and `totem_queue_prompt` is **`tellOwner`**; 4.0.0 removed its old
alias `tellEthan`, and the retired task fields `area`, `ventureTag`, `projectId` and the
status `doing`, which are now refused with a message naming `folder`. The version tracks this server's surface,
not the app's `package.json` (still 1.0.0, and a separate concern): 11 read-only
tools became 27 covering writes, a proposal queue, shell commands behind an
approval gate, and the audit trail. A client holding 1.0.0's tool list is looking
at a materially different server, and this is the field that says so. `title` was
added alongside it for display.

**A version bump does not invalidate any client's cache.** `serverInfo` is
informational; no client keys its tool cache on it, and ChatGPT's is keyed on the
connector. Re-syncing the connector remains the only way to pick up new tools.

Negotiation was also wrong. The code read:

```js
protocolVersion: params?.protocolVersion || MCP_PROTOCOL_VERSION,
```

with a comment claiming it echoed the client's revision "when we can speak it" —
but nothing checked. A client negotiating `2026-07-28` was told we speak it. Now
`MCP_SUPPORTED_PROTOCOLS` holds the revisions actually implemented
(`2025-06-18`, `2025-03-26`, `2024-11-05`); anything else negotiates down to
`2025-06-18` and logs that it did. `2026-07-28` is deliberately absent — parts of
it are unverified here, and claiming an unimplemented revision is worse than
negotiating down to one that works.

### 6.11 Explicitly not built

| Not built | Why |
|---|---|
| `totem_shell` / `gh` passthrough | The blast-radius section of the overview exists for a reason. Escalation gets shell access *behind* a confirmation; the cloud model doesn't get it directly. |
| Chat proxy / thread tools | You don't want a chat interface, and this would rebuild one. |
| Provider/MCP config writes | Remote reconfiguration of the agent backend is a foothold, not a feature. Dashboard only. |
| ~~`totem_resolve_inbox`~~ | **Now built** behind an out-of-band approval gate. See §6.6. |
| Deletes of any kind | Route through the dashboard, or `totem_call_connection` where the downstream offers it. |
| Idempotency keys | Specced, not built for additive writes. See §6.2. Note `tasks_update`/`update_event` are marked `idempotentHint: true`, so a retry is safe there. |

---

## 7. Observability

- Add `mcp` to `USAGE_CHANNELS` so the Usage tab counts it alongside `http` / `web` / `morning` /
  `plaud-meetings`. This answers "am I actually using the connector" with data.
- Log every `tools/call` to `data/assistant-usage.jsonl`: tool name, client name from
  `initialize`'s `clientInfo`, duration, ok/error. Arguments are **not** logged verbatim — they
  contain personal content; log a length and a short redacted preview, reusing the existing
  redaction helper (`bridge.ts:391`).
- Surface connector health in the dashboard's Connections view: last call, tool call counts,
  whether Managed OAuth is currently answering.

---

## 8. Build order

Each phase is independently useful and independently testable.

**Phase 1 — protocol, locally.** `POST /mcp` with bearer auth only, `initialize` / `tools/list` /
`tools/call`, and three read tools. Test with Claude Code over Tailscale (it can send static
headers). No Cloudflare changes yet. This proves the framing before auth is in the way.

**Phase 2 — self-description.** `instructions`, the resources, the date table, `totem_get_status`,
`totem_list_models`. Test by asking Claude Code "what is Totem and what can you do with it" and
reading the answer critically — if it's wrong or vague, the `instructions` block is wrong.

**Phase 3 — remaining reads + Access JWT validation.** Full read surface. Add JWKS verification,
still reachable by bearer for local clients.

**Phase 4 — go public.** Create the `/mcp`-scoped Access application, enable Managed OAuth + DCR,
add the connector in ChatGPT developer mode. Verify a `401` + `WWW-Authenticate` (not a `302`) is
what an unauthenticated cloud client sees. **This is the phase most likely to need iteration** —
the DCR `allowed_uris` value must come off ChatGPT's actual connector screen.

**Phase 5 — scoped writes. DONE**, with the no-overwrite guard from day one. Idempotency keys were
dropped from the phase and are still outstanding; see §6.2.

**Phase 6 — escalation. DONE**, but redesigned: `totem_queue_prompt` stages the prompt itself as a
new inbox kind and runs it on accept, which makes `dryRun` unnecessary. Shipped alongside
`totem_pick_provider` (§6.4) and the connection pass-through (§6.5), neither of which was in the
original phasing.

Per the standing rule in `AGENTS.md`: every phase updates `AGENTS.md` in the same commit, and §9's
roadmap gets a line for this.

---

## 9. Open items

1. **`allowed_uris` for DCR** — must be read off ChatGPT's connector setup screen at build time.
   Guessing produces a redirect-URI mismatch that looks like a generic connection failure.
2. **Access AUD tag** — created with the new `/mcp` application; unknown until then.
3. ~~**`totem_resolve_inbox`**~~ — **decided: omitted.** Approval stays in the dashboard, so the
   model cannot approve its own escalations. §6.2.
6. **Idempotency keys** — still missing for the *additive* writes in §6.2, so a cloud client retrying
   on timeout will duplicate a task or a note block. Inbox proposals are removed when resolved, so a
   retried accept finds no open proposal even though its approval lease remains active. §6.6.
7. **Approval fatigue.** The gate is only as good as the reading. If approval cards start getting
   waved through, the honest fix is fewer proposals, not a weaker gate.
4. **ChatGPT connector review** — some connectors are rejected at add-time with
   "connector is not safe". If that fires, the fallback is Claude.ai first, which is less strict.
5. **Whether reads should also be gated.** This spec lets the cloud model read your entire second
   brain, calendar, and task list. That's the point, but it means the content lands in ChatGPT's
   conversation history and retention. Worth deciding deliberately rather than discovering later.
