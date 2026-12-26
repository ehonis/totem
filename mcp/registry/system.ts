// Totem itself: status, usage, providers, logs and repos. On /mcp only.
import { ACTORS } from '../../logs/store.ts'
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const system: ToolFamily = {
  id: 'system',
  instructions: [
    'FINDING OUT WHAT HAPPENED. Accepted commands and agent runs finish after your tool call returns,',
    'so the result is not in your reply — go and read it. totem_get_output gives you the stdout,',
    'stderr and exit code of a command (the output id is the proposal id: P77 → output P77), and',
    'totem_read_logs is the full audit trail of every action, with who asked and whether it worked.',
    'Pass correlationId to follow one item from proposal through approval to result. Check these',
    'before telling the owner you cannot see what a command did.',
    '',
    'The default order of preference is ChatGPT (Codex), then Claude, then Grok Build, then opencode.',
    'Follow totem_pick_provider\'s recommendation rather than reaching further down the list while',
    'something higher up has headroom.',
  ].join('\n'),
  tools: [
    {
      name: 'totem_get_repos',
      title: 'Read repositories',
      description: 'List the GitHub repositories the owner can reach, most recently pushed first.',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'number', description: 'Max repos to return. Default 30.' } },
        additionalProperties: false,
      },
      outputSchema: out({
        repos: S_LIST('Repositories, most recently pushed first: name, fullName, pushedAt, private, language.'),
        totalCount: { ...S_NUM, description: 'Total before the limit was applied.' },
      }),
      annotations: ANN.readRemote,
      voice: { speaker: true },
    },
    {
      name: 'totem_get_usage',
      title: 'Read usage',
      description:
        'Read Totem\'s own usage data. kind=ai is AI subscription quota per provider; '
        + 'kind=assistant is how much Totem itself is used, by channel; kind=productivity is objects '
        + 'created and completed through it (tasks, habits, events).',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['ai', 'assistant', 'productivity'], description: 'Which dataset. Default assistant.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        kind: { ...S_STR, enum: ['ai', 'assistant', 'productivity'] },
        accounts: S_LIST('kind=ai only: per-provider subscription meters with usedPct/remainingPct/resetsAt.'),
        providers: { ...S_OBJ, description: 'kind=ai only: backend id to display name.' },
      }, { required: ['fetchedAt', 'kind'] }),
      annotations: ANN.readLocal,
      voice: { speaker: true },
    },
    {
      name: 'totem_get_status',
      title: 'Read configuration',
      description:
        'Read Totem\'s own configuration: which agent backend and model it defaults to, which MCP '
        + 'servers it can reach, which scheduled workflows and data connections are enabled, and what '
        + 'this MCP connection currently exposes. Use this to answer questions about how Totem is set up.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: out({
        providers: { ...S_OBJ, description: 'Default and enabled agent backends.' },
        mcpServers: S_LIST('Connections declared in the manifest.'),
        mcpConnection: { ...S_OBJ, description: 'What THIS connection exposes: surface, tool names, write tools, protocol version.' },
        workflows: S_LIST('Scheduled jobs and whether they are enabled.'),
        dataConnections: S_LIST('Data sources and whether they are enabled.'),
      }),
      annotations: ANN.readLocal,
      voice: { speaker: true },
    },
    {
      name: 'totem_list_models',
      title: 'List models',
      description:
        'List the agent backends (Grok Build, Codex, Claude Code, OpenCode) Totem can run on, which are '
        + 'enabled, which expose a model picker, and their model catalogs. Call this before naming a '
        + 'provider or model rather than assuming one exists.',
      inputSchema: {
        type: 'object',
        properties: {
          provider: { type: 'string', description: 'Restrict the model catalog to one provider id. Defaults to the current default provider.' },
          all: { type: 'boolean', description: 'Return every model the owner has not hidden, instead of the curated shortlist. Rarely needed.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        backend: { ...S_STR, description: 'The provider these models belong to.' },
        provider: S_STR,
        defaultProvider: S_STR,
        defaultModel: { type: ['string', 'null'] },
        providers: S_LIST('Backends: id, name, supportsModelPicker, supportsStreaming, enabled.'),
        models: S_LIST('Models for `backend`: id, name, recommended, current, favorite, hidden, plus efforts (reasoning levels), defaultEffort and a one-line note (strengths, price) where the provider has them.'),
        visibleTotal: { ...S_NUM, description: 'Models available for this backend after hiding.' },
        catalogTotal: { ...S_NUM, description: 'Everything the provider advertises.' },
        omitted: { ...S_NUM, description: 'How many the shortlist left out. Never a silent cap — see `note`.' },
        note: { ...S_STR, description: 'Plain-English statement of what was withheld and how to ask for it.' },
      }),
      annotations: ANN.readLocal,
      voice: { speaker: true },
    },
    {
      name: 'totem_pick_provider',
      title: 'Choose a provider',
      description:
        'Decide which coding agent should run a piece of delegated work. Returns the owner\'s priority order '
        + '(ChatGPT/codex, then Claude, then Grok Build, then opencode), each provider\'s live login state, and '
        + 'how much of its subscription quota is left, with a recommendation. ALWAYS call this before '
        + 'totem_queue_prompt — never assume a provider is available or has headroom. Note "chatgpt" is the '
        + 'provider id `codex` here: the Codex CLI runs on the owner\'s ChatGPT plan.',
      inputSchema: {
        type: 'object',
        properties: {
          minRemainingPct: { type: 'number', description: 'Headroom floor: skip a provider with less than this % left on its tightest meter. Default 20. Raise it for a long job, lower it for a quick one.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        priority: { type: 'array', items: S_STR, description: 'The owner\'s order, best first.' },
        aliases: { ...S_OBJ, description: 'Product name to provider id, e.g. chatgpt -> codex.' },
        minRemainingPct: S_NUM,
        candidates: S_LIST('Per provider: state, remainingPct, bindingMeter, resetsAt, eligible, blockers[], and quotaUnknown when the quota could not be read.'),
        recommended: { type: ['string', 'null'], description: 'Provider id to pass to totem_queue_prompt, or null if none has headroom.' },
        modelNote: { ...S_STR, description: 'How to use each candidate\'s `models` list when queueing.' },
        recommendedBecause: S_STR,
        usageUpdatedAt: { type: ['string', 'null'] },
      }, { required: ['fetchedAt', 'candidates', 'priority'] }),
      annotations: ANN.readLocal,
      voice: { speaker: true },
    },
    {
      name: 'totem_read_logs',
      title: 'Read the action log',
      description:
        'Read Totem\'s action log: every mutation, with who asked, what it did, whether it worked, and '
        + 'why. This is how you find out what happened after a command or agent run you proposed — check '
        + 'here rather than telling the owner you cannot see the result. Filter action by prefix ("command", '
        + '"inbox", "task", "approval") and status ("error" to see only failures).',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'Action prefix, e.g. "command", "inbox.accept", "task".' },
          status: { type: 'string', enum: ['ok', 'error', 'denied', 'skipped'], description: 'Only entries in this state.' },
          actor: { type: 'string', description: `Who asked: ${ACTORS.filter((a) => a !== 'unknown').join(', ')}.` },
          correlationId: { type: 'string', description: 'Follow one chain end to end — pass an inbox id like P77 to see propose → approve → run.' },
          hours: { type: 'number', description: 'Look-back window in hours. Default 24.' },
          limit: { type: 'number', description: 'Max entries, newest first. Default 50, max 200.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        entries: S_LIST('Newest first: iso, action, actor, status (ok|error|denied|skipped), target, summary, why, error, ms, correlationId.'),
        total: { ...S_NUM, description: 'Matches in the window, which may exceed those returned.' },
        windowHours: S_NUM,
      }, { required: ['fetchedAt', 'entries'] }),
      annotations: ANN.readLocal,
    },
    {
      name: 'totem_get_output',
      title: 'Read run output',
      description:
        'See what a command or agent run is doing, or did. The id is the inbox proposal id (P77 → output '
        + 'P77). Works while it is still running — you get the partial transcript, and for an agent that '
        + 'includes its tool calls and the prose it is generating — and after it finishes, when you get '
        + 'the full stdout, stderr and exit code. Poll with since:<lastSeq> to get only new output. With '
        + 'no id, lists what is running now plus recent outputs. Accepted work finishes AFTER your tool '
        + 'call returns, so this is how you find out what happened.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Output id, normally the inbox proposal id. Omit to list what is running now plus recent outputs.' },
          since: { type: 'number', description: 'For a still-running job, return only output after this seq (from a previous call\'s lastSeq). Saves re-reading the whole transcript while polling.' },
          limit: { type: 'number', description: 'When listing, how many. Default 20.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        finished: { ...S_BOOL, description: 'False means still running: poll again with since=lastSeq.' },
        id: S_STR,
        kind: { ...S_STR, enum: ['command', 'agent'] },
        status: { ...S_STR, description: 'running | ok | error' },
        command: S_STR, title: S_STR, provider: S_STR, model: S_STR, cwd: S_STR,
        exitCode: { type: ['number', 'null'] },
        ok: S_BOOL, ms: S_NUM, timedOut: S_BOOL, stopped: S_BOOL,
        stdout: S_STR, stderr: S_STR,
        transcript: { ...S_STR, description: 'While running: the interleaved transcript, with [activity] and [tool] markers for an agent.' },
        chunks: S_LIST('While running: individual output chunks with seq and stream.'),
        lastSeq: { ...S_NUM, description: 'Pass back as `since` to fetch only newer output.' },
        running: S_LIST('When called with no id: what is running right now.'),
        outputs: S_LIST('When called with no id: recent finished runs.'),
        error: S_STR, hint: S_STR,
      }),
      annotations: ANN.readLocal,
    },
  ],
}
