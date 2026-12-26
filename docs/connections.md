# Settings → Connections

Everything Totem reads from or acts on, on one page: data sources, MCP servers, accounts,
built-in data, Claude's own connectors, and the catalog of apps to add. The same page is in
the iPhone app under Settings → Connections.

## Finding something

The search at the top looks through every section and the catalog at once, by name, id and
host (`web/src/connections/search.ts`). Every word has to match. A pasted address is looked
up by its host, with or without its `https://`, a Claude connector is also found by its
tools, and a catalog app by what it is for.

- `/` puts the cursor in it. Escape empties it, and a second Escape closes Settings.
- An app you have not added shows up under Add a connection, ready to connect.
- A jump to a section (a hit in the Settings search, a link) empties it, since the section
  could be one it hides.
- When nothing matches, "Add it as a custom server" opens that form with what you typed
  filled in. While a section is still loading, the page says so instead.

## What a row says

A row is a logo, a name and one line. It names a state only when the app needs you or is
switched off: Sign in, Not working, Off. A working app says how many tools it has. The
"Needs you" line under the search collects everything that needs attention and jumps to it.

Names are written as names (`names.ts`): the one it was given, else the catalog's, else its
id with capitals. Logos come from, in order: the icon you picked, a bundled full-colour logo,
a brand mark (`marks.gen.ts`), and the first letter on a colour that stays the same for that
app. After adding a catalog app or upgrading simple-icons, run
`node scripts/build-connection-marks.ts`; `marks.test.ts` fails if a catalog app has no
logo of its own.

## Loading tools on demand

An open server's row has a **Load tools on demand** switch. On, agents see two tools for it, a
search for its tools and one that runs what it found, in place of the full list. Chats start
lighter, and a task that uses the app takes one more step. Resend, Neon and Stripe start on;
every other server starts off.

- It holds from the next message on. No agent's config is written.
- Only Claude Code does it, in chats on Full access. Every other agent and access gets the full list.
- An app also keeps its full list when one of your own Claude rules names it, or a hook of yours may
  watch it. Totem's log says which file did it.
- What a tool may do does not change: one switched off under Claude tools stays off.
- The switch is left out while the server is off, and for a server that only routes to others.

`docs/totem-mcp-server.md` → On demand says how a call is checked.

## Signing in

Sign in opens the app's own approval page in a new tab and a dialog that waits for it:

| Step | What the dialog shows |
|---|---|
| Starting | "Sign in to Vercel", while Totem asks the app for its page |
| Waiting | Open sign-in page, Copy link, and a box for the last page's address when that page can't open |
| Needs your own app | The redirect address to register, and fields for the client ID and secret |
| Connected | "Vercel is connected" and how many tools are ready, or why they can't be counted: not answering, the check failed, removed or switched off meanwhile |
| Failed | Why (turned down, the last step didn't go through, open too long, not answering) and Try again |

The approval happens in the other tab, so the dialog asks the bridge how it went every two
seconds: `GET /api/mcp/gateway/oauth/status?id=<id>`. One question is out at a time, none
while the page is hidden, and one goes at once when you come back to it (`pollSignIn` in
`signin.ts`, on the iPhone too).

It answers `{ state, reason? }` and nothing else: `none`, `waiting`, `done`, or `failed`
with `denied` (the service sent `access_denied`), `refused` (any other error, a callback
without a code, a code exchange that failed, broke off or took over 20 seconds, a token that
could not be saved) or `expired`. It never carries the sign-in's `state`, code or token.
Only a callback with a `state` Totem gave out moves it, and an older tab does not decide a
newer attempt. A sign-in is good for 15 minutes and is kept in memory, so a restart ends it;
the dialog stops waiting then even if it can't reach the bridge. Starting one gives the
service 20 seconds.

### Where the browser comes back

With an https Public URL (Settings → General, `PUBLIC_URL`; `totem.example.com` alone means
https), Totem registers and sends `<PUBLIC_URL>/mcp-oauth/callback/<server id>`. Any browser
can open that page, so the sign-in finishes by itself wherever it is approved: another
computer, the desktop app's system browser, a phone. Each server has a path of its own, so an
answer meant for one can't be handed in as another's.

Without one, or with one that can't be used (http, `localhost:8787`, a login in it), it is
`http://localhost:<port>/mcp-oauth/callback`, which only opens in a browser on the machine
Totem runs on; General says so under the address. Anywhere else, copy the address of the
page that didn't open and paste it into the dialog or the iPhone's card. Totem reads the code
and `state` from it (`POST /api/sign-in/finish`, signed in, with the server the box belongs to).

- **A service that refuses the public address** when Totem registers with it (or registers
  without it) is asked again with localhost, and Totem remembers which address it refused. One
  that refuses it only on its own page can't tell Totem so: open "The last page didn't open?"
  and choose Sign in without it.
- **Sign-ins from before keep working.** A saved client keeps the redirect it was registered
  with, and Totem registers a new one only when you sign in again. An app of your own keeps
  the address you gave it.
- **A saved client is only used with the token endpoint it came from.** A server pointed at
  another service registers afresh instead of sending it the old secret.
- **Behind an auth proxy** the browser may have to sign in to the proxy before the last page
  opens. To skip that, let exactly `/mcp-oauth/callback*` through (in Cloudflare Access, an
  application on that path with a Bypass policy).

### What guards the callback

It is served without a sign-in, because the browser that approves may be another one. The
guard is the `state` in its address (`connections/oauth.ts`): 192 random bits, good for 15
minutes, bound to one server, and used up before the code is exchanged, so a second callback
gets nothing even at the same moment. An `iss` naming another service is refused (RFC 9207).
Removing a server, signing it out or changing its address ends its sign-ins, also one whose
code is being exchanged: nothing is saved for it. Whoever holds the sign-in link can finish it
with their own account, which the server then uses here, so share it with nobody.

The page has a fixed title, repeats nothing it was sent but a plain error code, is never
cached and sends no referrer. The log gets the path and the kind of error only.

### Google sign-ins

Calendar, Gmail, Drive and YouTube use localhost and the same paste box. Google only sends a
browser to addresses typed into its console, so the public address is behind a switch:
Settings → General › Google sign-ins finish by themselves (`GOOGLE_PUBLIC_REDIRECT=true`). It
lists the four addresses to add under the client's Authorized redirect URIs. It takes a
**Web application** client; a Desktop one only accepts localhost, and Totem keeps to that. A
sign-in belongs to the client it was made with, so after changing the client file sign each
account in again. Keep the localhost addresses on a Web client too if you use them.

Closing the dialog cancels the attempt on this side. Focus goes back to the row.

## Files

| Part | Where |
|---|---|
| Page | `web/src/components/McpSettingsView.tsx`, `web/src/sources/SourceHealthPanel.tsx`, `web/src/components/{DataConnectionsPanel,ClaudeToolsPanel}.tsx` |
| Dialog, paste box and logo | `web/src/connections/{ConnectionSignIn,PasteBack,ConnectionIcon}.tsx` |
| Shared logic | `web/src/connections/{state,search,signin,names,ink,marks.gen}.ts`, byte for byte in `mobile/src/lib/connections/` |
| iPhone | `mobile/src/features/settings/panes/ConnectionsPane.tsx`, `mobile/src/features/settings/connections/`, `mobile/src/lib/connections/callback.ts` |
| Addresses, state, last page | `connections/oauth.ts`, for every kind of sign-in |
| Bridge | `startGatewayOAuth`, `completeGatewayOAuth`, `gatewaySignInStatus`, `setMcpConnectionOnDemand` in `bridge.ts` |
| On demand | `mcp/registry/on-demand.ts` (the two tools), `providers/on-demand.ts` (which runs) |
| Tests | `web/src/connections/*.test.*`, `connections/oauth.test.ts`, `providers/mcp-signin{,-public}.test.ts`, the logo's place in `scripts/web-layout.test.ts` |

The gateway behind these servers is described in `AGENTS.md`; the health of each data source
in `docs/source-health.md`.
