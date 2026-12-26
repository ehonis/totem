# Running a chat's AI on another computer

A chat normally runs its agent CLI (Claude Code or Codex) on Totem's server. A chat can
instead run it on one of the owner's other computers, his laptop say. The agent then
works with that computer's files, shell and CLI sign-in, while Totem's server keeps
the chat, its history, approvals, questions, memory and tools.

## Using it

- **Pair the computer.** In the Totem desktop app on that computer, open Settings →
  Providers → Computers and switch on **Run AI on this computer**. The app pairs
  itself. Without the desktop app, use **Add a computer** to get a one-time code
  (10 minutes, single use), download `totem-runner.mjs` from the same panel, and run
  `node totem-runner.mjs pair <server address> <code>` on that computer, then
  `node totem-runner.mjs install` to start it at login. Node 22 or later is needed (the file is plain JavaScript).
- **Pick where a chat runs.** Once a computer is paired, a chip beside the model chip
  in the composer says where the chat runs: Totem server, or a computer. Picking
  another one moves the chat with its next message. The new place gets what it
  missed, like switching accounts. A new chat starts where this device last started
  one.
- **What the agent can do there.** Its own shell and file tools act on that computer.
  Totem's files (memory, project memory and files, earlier attachments, the chat's
  earlier files) stay on the server, and the agent reaches them through `server_read`,
  `server_list`, `server_edit`, `server_write` and `server_fetch`. Files he attaches
  are copied over first. Whatever the agent saves in the outputs folder there is
  copied into the chat when the reply ends, and the reply's links to it are rewritten
  to the copy. Totem's other tools (tasks, lists, threads, the browser, questions,
  charts) work as they do on the server.

## How it fits together

```
Totem server (bridge.ts)                          The other computer
  startChatTurn ─► spawnClaudeStream/…               runner/totem-runner.ts
     remote: createHostRun (hosts/run.ts)             (desktop app, or a service)
       spawn() ─► RemoteChild (hosts/remote-child.ts)   │
                     │  hosts/hub.ts                    │
                     └──── WebSocket, out to /api/hosts/connect ──┘
                           frames: spawn, stdin, out, exit, kill,
                           put_file, list_files, read_file,
                           pipe_* (gateway), http_* (/agent-mcp)
```

- **The runner** (`runner/totem-runner.ts`) is one file using only Node's built-in
  modules. It connects out to the server, so the other computer opens no port to the
  network. It says what it has (`hello`: platform, which CLIs, their versions and
  sign-in state, the most access it allows, its folders) and waits for work. It
  reconnects with backoff, and stops for good on 4401 (removed) or 4409 (another
  runner with the same pairing took over; retrying would knock that one off in turn).
- **The hub** (`hosts/hub.ts`) holds one socket per computer, answered before the
  sign-in gate on the runner's own token. A newer socket replaces an older one. It
  pings every 15 seconds and drops a socket that is silent for 45.
- **RemoteChild** is shaped like a ChildProcess (stdout, stderr, stdin, `exitCode`,
  `kill`, 'error', 'exit', 'close'), so the streamers parse its output with the code
  they already use. 'close' waits for both streams to end, as Node's does. A dropped
  socket ends every run on that computer with "Lost the connection to …" on stderr.
- **A run there** (`hosts/run.ts`) supplies what differs from a local run:
  - the computer's own CLI login (no server environment or config is sent);
  - its working folder;
  - Totem's tools through the runner: the run's `/agent-mcp` through an HTTP relay
    on 127.0.0.1, and the MCP gateway (run on the server, one per pipe, with the
    run's token) through a stdio pipe the CLI starts as `node totem-runner.mjs
    mcp-pipe`. Claude's copy is named `totem-gateway`, so the owner's per-tool
    switches apply; Codex's is named `totem`;
  - attachments copied over, with their paths there in the prompt (`localPath` keeps
    the server copy, which Claude's native image read uses);
  - at the end of the reply, the outputs folder there copied back and its paths
    rewritten.
- **Sessions are kept per computer.** The thread's `sessions` key is `<account>@<host>`
  for a run elsewhere (`sessionKey` in bridge.ts), since the same login on two
  machines has two session stores. Handing over between them replays what the other
  missed (`handoffReplay` compares `messageSessionKey`).
- **What is stored:** `thread.host` (set only by a turn, never by a client PUT), and on
  each reply `host` and `hostName` (the name then, so a removed computer still reads
  right). The computers themselves are in `data/agent-hosts.json` (0600, `AGENT_HOSTS_FILE`).
  Only each token's SHA-256 is stored there: the token is 256 random bits, so a fast
  hash is enough.

## Who may run what there

Running an agent on the owner's laptop is code running on his machine. These are
the rules:

- **Pairing takes the approval gate at high risk** (`POST /api/hosts/pairings` is in
  `APPROVAL_ROUTES`): a signed-in session plus the approval code once one is set,
  never the bearer alone. The claim (`POST /api/hosts/claim`) takes only an open
  code, single use, with wrong codes limited per caller.
- **Everything that touches a chat there takes the same gate** (`approveHostTurn` and
  `hostGate` in bridge.ts): a send, a steer, every queue change, an answer to its
  agent's questions and a decision on its tool approvals, on a chat that runs elsewhere
  or a request that names a computer, whatever else the request says. Moving such a
  chat back to the server takes it too. The bearer alone, which every agent on the
  server holds, is refused. Those requests carry the code from the web and the app
  (`approvalCode.ts`, `approvalRoutes.ts`); the bridge ignores it when the chat runs on
  the server.
- **Only owner-approved messages run there.** A queued message is marked `approved`
  when the request that queued it passed the gate, and the queue's drain runs only
  those (`startChatTurn(…, { hostApproved })`). Editing a message re-marks it from
  the editing request. Resume through the gate approves what waits. Anything else
  holds the queue. An inbox outcome or reply to a chat there is recorded as a
  message and starts nothing (`holds` in chat/inbox-outcome.ts). Idle compaction
  never touches such a chat (`idleCompactionWindow`). A voice hand-off never runs
  there.
- **The runner holds the server to what it asks for in the open.** It starts only
  `claude` or `codex` from its own PATH. It sets only `TOTEM_RUN_TOKEN`,
  `TOTEM_BROWSER_TOKEN`, `TOTEM_BROWSER_URL` and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` in
  the agent's environment. It keeps every argument within Linux's limits. It
  refuses a run whose access flags (`--permission-mode`, `--sandbox`, their `=` and
  `--config` forms) ask for more than the computer's **most access** (`max-access`,
  set on that computer), or that leaves access to the CLI's own settings when the
  computer allows less than Full. It reads back only its own folder and Codex's
  generated images. Its loopback relay and pipe take only a live run's token. The
  server checks the same limit before anything is written, and the composer greys
  out what the computer does not allow.
- **What the runner's limits do not stop.** They describe what an honest server asks
  for; they are not a sandbox against a compromised one. An MCP server entry in the
  CLI's arguments can start any program, and the server answers Claude's permission
  asks itself. A server that is not the owner's can do anything on that computer the
  user who runs the runner can.
- **What this does not stop.** A compromised server, or anyone who can sign in as the
  owner with the code, can run anything there within its access limit: that is the
  feature. Remove the computer (Settings → Computers → Remove, or switch it off on
  that computer) to take that away at once; its runner hears 4401 and stops.

## The desktop app

`desktop/src-tauri/src/runner.rs` bundles the runner at build time (so the desktop build
also runs when `runner/totem-runner.ts` changes), writes it beside its own config, and
runs it with the Node it finds. That is the login shell's PATH (a Mac app starts with
almost none), then the usual install folders; it needs Node 22 or later. The runner's
stdin is the app: when the app quits or dies, the pipe closes and the runner stops,
taking its agents with it. The page asks through cancelled `totem-desktop://runner/…`
navigations (`pair`, `on`, `off`, `forget`, `access`) and hears back through
`window.__TOTEM_DESKTOP__.runner` and a `totem-desktop-runner` event, the same way the
updater works. The app hears navigations from frames inside the page as well and cannot
tell them apart, so it gives the server's top page a random key at each launch
(`window.__TOTEM_DESKTOP__.key`) and acts only on a request that carries it (`k=`,
`asked_by_page`). A dashboard older than the app sends none, so its buttons do nothing
until it is updated. This needs a new desktop build.

## Limits today

- Claude Code and Codex only. Grok Build and OpenCode take their MCP servers from config
  files, which Totem does not write on another computer.
- Codex there has no context meter and no live log for its sub-agents (both read files
  on the server's disk).
- Jobs, totems and the phone shortcut run on the server.
- On a Mac, Claude Code keeps its sign-in in the login Keychain, which an ssh session
  cannot open: run the runner from the desktop app or as a LaunchAgent
  (`totem-runner install`), not from ssh.
- The runner must reach the server directly (Tailscale, say). Set `HOSTS_CONNECT_URL`
  to that address and the pairing panel and the desktop switch use it instead of the
  page's own address. An address behind a
  sign-in page such as Cloudflare Access will not work, unless the access proxy lets
  `/api/hosts/connect` and `/api/hosts/claim` through, or the runner is given the
  proxy's service-token headers (`headers` in its config: `CF-Access-Client-Id` and
  `CF-Access-Client-Secret` only).

## Tests

- `runner/totem-runner.test.ts`: the access parse, the spawn checks, safe paths,
  sign-in parsing, the config file.
- `hosts/hosts.test.ts`: pairing; a real runner with a fake CLI (stdio, exit, kill,
  refusals, files, the relay and the pipe, removal, a reconnect replacing a socket);
  server-file roots.
- `hosts/hosts-bridge.test.ts`: a real bridge with a runner, covering the gate on
  pairing and turns, a turn there, its files coming back, per-computer sessions,
  moving back, and an offline or removed computer.
- `desktop/src-tauri/src/runner.rs` has unit tests for its parsing.
