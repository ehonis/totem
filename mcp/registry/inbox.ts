// The confirm-only queue: reading it, staging work in it, and the approval session that lets a
// client resolve it. On /mcp only (docs/logs.md → approvals).
import { ANN, S_BOOL, S_LIST, S_NUM, S_STR, S_TELL_OWNER, out, type ToolFamily } from './tool.ts'

export const inbox: ToolFamily = {
  id: 'inbox',
  instructions: [
    'HEAVY WORK — DELEGATE, DO NOT ATTEMPT. Anything that means writing or refactoring code, working',
    'through a repo, or a long multi-step investigation is not for this connection. The owner runs coding',
    'agents on that box; escalate to one instead:',
    '  1. Call totem_pick_provider. It returns the owner\'s priority order with live login state, how much',
    '     subscription quota each has left, a recommendation, AND each provider\'s current models with',
    '     the reasoning levels they support. Never skip this and never assume a provider is available',
    '     — "chatgpt" is the provider id `codex` here, because the Codex CLI runs on a ChatGPT plan.',
    '  2. Call totem_queue_prompt with the recommended provider and a full, self-contained brief.',
    '     The agent that runs it cannot see this conversation, so spell out the repo, the goal, the',
    '     constraints and what done looks like.',
    '',
    'MODEL AND REASONING LEVEL. Pass `model` and `reasoning` from the catalog step 1 handed you, and',
    'never from memory: Totem only accepts models that are current on his box today, and a model id',
    'you recall from training has almost certainly been retired. A stale id is refused at queue time',
    'with the live list attached — pick from that list and retry. Match the reasoning level to the',
    'job (low/medium for mechanical edits, high/xhigh/max for design work and multi-step debugging)',
    'rather than always reaching for the top: the level is a cost as well as a capability. Both are',
    'written onto the inbox line, so tell the owner which model and level you picked when you explain the',
    'proposal — that is part of what he is approving.',
    'That STAGES the work in Totem\'s confirm-only inbox — it does not run it. Accepting it opens a new',
    'T3 Code thread with the brief, where he picks the project and starts it; only he can accept it.',
    'So tell him you have queued it; do not tell him the work is underway.',
    '',
    'SHELL COMMANDS. totem_propose_command stages a single shell command the same way. It does not',
    'run it either. Commands that escalate privilege, destroy a filesystem, force-push, or pipe the',
    'internet into a shell are refused outright and cannot be staged at all — if one of those is',
    'genuinely what he needs, say so and let him run it himself.',
    '',
    'EVERY PROPOSAL MUST BE EXPLAINED. totem_queue_prompt and totem_propose_command both require',
    'an `explanation` (what this actually does) and a `why` (why it needs doing). These are not',
    'metadata — they are the text the owner reads next to the approve button, so write them for a human.',
    'Short is fine for something simple: "Lists the files git sees as changed" is a complete',
    'explanation for `git status`. Vague is not: never write "runs a command" or "does the task".',
    '',
    'APPROVAL — YOU CANNOT GRANT IT. Inbox actions require a conversation approval session. Ask once,',
    'then reuse that session for every staged command or agent run in this conversation:',
    '  1. Explain the work this conversation needs to do and why.',
    '  2. Call totem_request_approval. Save the returned `approvalSessionId`; the transport-level',
    '     Mcp-Session-Id is NOT the approval. The one-time code goes only to the owner.',
    '  3. Wait. Poll totem_check_approval with `approvalSessionId`, or let him read you the code.',
    '  4. Pass the same `approvalSessionId` to every totem_resolve_inbox call. Pass `code` only on',
    '     the first use if the owner read it to you.',
    'Each authorized action resets a one-hour inactivity timer. The session can resolve as many inbox',
    'items as needed until it expires or the owner revokes it. If denied, revoked, or expired, stop and',
    'request a new session only if the owner asks to continue. Never move an approvalSessionId to another',
    'conversation or client.',
    'Denying also needs his approval: quietly clearing his queue loses work just as much as accepting',
    'the wrong thing does.',
  ].join('\n'),
  tools: [
    {
      name: 'totem_get_inbox',
      title: 'Read the proposal queue',
      description:
        'Read Totem\'s confirm-only proposal queue: action items mined from the owner\'s '
        + 'meetings or drafted by an agent, staged as numbered P-ids awaiting his yes/no. Returns only '
        + 'proposals still open. Nothing here has happened yet — never claim a proposal was actioned, '
        + 'and never invent a P-id.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: out({
        items: S_LIST('Open proposals: id (P-number), kind (todo|calendar|github|prompt|command), title, destination, meta.what, meta.why, preview.'),
        count: S_NUM,
        state: { ...S_STR, description: 'Always "open" — resolved proposals are not returned.' },
      }, { required: ['fetchedAt', 'items', 'count'] }),
      annotations: ANN.readLocal,
      voice: { speaker: true, live: true },
    },
    {
      name: 'totem_queue_prompt',
      title: 'Queue an agent run (needs approval)',
      description:
        'Escalate work too heavy to do over this connection — writing code, refactoring a repo, multi-step '
        + 'research — by staging a prompt for a coding agent on the owner\'s box. This does NOT run it: it lands '
        + 'in Totem\'s confirm-only inbox; accepting opens it as a new T3 Code thread, where the owner starts it. Call '
        + 'totem_pick_provider first and pass the provider it recommends, along with a model and reasoning '
        + 'level from the catalog it returns — never a model id you remember, since Totem only accepts ids '
        + 'that are current on this box today. Write the prompt as a full, self-contained brief — the agent '
        + 'that runs it cannot see this conversation. Relay the returned tellOwner sentence.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'One line the owner will see in the inbox. Required.' },
          prompt: { type: 'string', description: 'The full brief for the agent. Self-contained: repo, goal, constraints, what done looks like. Required.' },
          provider: { type: 'string', description: 'Provider to run on: codex (= ChatGPT), claude, cursor, or opencode. Required.' },
          model: { type: 'string', description: 'Model id within that provider, copied from totem_pick_provider or totem_list_models. Stale ids are rejected. Omit to use that provider\'s current default.' },
          reasoning: { type: 'string', description: 'Thinking level for the run: low | medium | high | xhigh | max (codex also has ultra). Only codex and claude take one. Omit to use the model\'s default. Raise it for hard multi-step work, lower it for mechanical edits.' },
          explanation: { type: 'string', description: 'What this agent run will actually do, in plain English. Required — the owner reads this before approving.' },
          why: { type: 'string', description: 'Why this needs a coding agent rather than being done here. Required.' },
        },
        required: ['title', 'prompt', 'provider', 'explanation', 'why'],
        additionalProperties: false,
      },
      outputSchema: out({
        ok: { ...S_BOOL, description: 'False when the chosen provider was refused; read `error` and re-queue on `recommended`.' },
        id: { ...S_STR, description: 'The inbox P-id.' },
        staged: { ...S_BOOL, description: 'True when it is queued. Always paired with started:false.' },
        started: { ...S_BOOL, description: 'Always false. Staging never runs anything.' },
        provider: S_STR, model: { type: ['string', 'null'] },
        promptFile: S_STR, explanation: S_STR, why: S_STR,
        error: S_STR, recommended: S_STR, candidates: S_LIST('Only on refusal.'),
        tellOwner: S_TELL_OWNER, nextStep: { ...S_STR, description: 'What you must do next: explain it, then request approval.' },
      }),
      annotations: ANN.stageLocal,
    },
    {
      name: 'totem_propose_command',
      title: 'Propose a shell command (needs approval)',
      description:
        'Propose a shell command for the owner to run on his box. This does NOT run it — it lands in the '
        + 'inbox as a `command` proposal and needs his approval. Both explanation and why are required '
        + 'and are what he reads before deciding, so write them for a human: what the command does, and '
        + 'why it is needed. One command, no newlines; stage a script as a prompt proposal instead. '
        + 'Some commands are refused outright (privilege escalation, filesystem destruction, piping the '
        + 'internet into a shell) and cannot be staged at all.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'One line the owner sees in the inbox. Required.' },
          command: { type: 'string', description: 'The exact single-line shell command. Required.' },
          explanation: { type: 'string', description: 'What this command does, in plain English. Required — keep it short for a simple command.' },
          why: { type: 'string', description: 'Why it needs running now. Required.' },
          cwd: { type: 'string', description: 'Working directory. Must be inside the owner\'s home. Defaults to the Totem repo.' },
          timeout: { type: 'number', description: 'Seconds before it is killed. Default 60, max 600.' },
        },
        required: ['title', 'command', 'explanation', 'why'],
        additionalProperties: false,
      },
      outputSchema: out({
        id: { ...S_STR, description: 'The inbox P-id. Also the output id once it runs.' },
        command: S_STR, cwd: { type: ['string', 'null'] },
        explanation: S_STR, why: S_STR,
        staged: S_BOOL,
        executed: { ...S_BOOL, description: 'Always false. Staging never runs anything.' },
        nextStep: S_STR,
      }, { required: ['fetchedAt', 'id', 'staged', 'executed'] }),
      annotations: ANN.stageLocal,
    },
    {
      name: 'totem_request_approval',
      // Identical retries from one client reuse the same pending lease.
      title: 'Request a conversation approval session',
      description:
        'Ask the owner to activate one reusable approval session for this conversation. Explain the scope '
        + 'of work first. The returned approvalSessionId is inert until the owner approves it in Totem or '
        + 'reads you the one-time code. Save that id and pass it to every totem_resolve_inbox call. '
        + 'Each authorized action resets its one-hour inactivity timer. You cannot approve it yourself. '
        + 'Relay the returned tellOwner sentence to the owner.',
      inputSchema: {
        type: 'object',
        properties: {
          explanation: { type: 'string', description: 'What this conversation may run while approved, in plain English. Required.' },
          why: { type: 'string', description: 'Why this working session needs approval. Required.' },
        },
        required: ['explanation', 'why'],
        additionalProperties: false,
      },
      outputSchema: out({
        approvalSessionId: { ...S_STR, description: 'Save this random id and pass it to check and every inbox resolution in this conversation.' },
        status: { ...S_STR, enum: ['pending', 'approved', 'denied', 'expired', 'revoked'], description: 'Always pending on a new request; only the owner can activate it.' },
        explanation: S_STR, why: S_STR,
        requestedBy: S_STR,
        requestedAt: S_STR,
        expiresAt: { ...S_STR, description: 'ISO inactivity deadline. Approval and every authorized use move it one hour forward.' },
        useCount: S_NUM,
        reused: { ...S_BOOL, description: 'True when this client repeated an identical pending request.' },
        tellOwner: S_TELL_OWNER,
      }, { required: ['fetchedAt', 'approvalSessionId', 'status', 'expiresAt'] }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'totem_check_approval',
      title: 'Check an approval session',
      description:
        'Check a conversation approval session. Returns pending, approved, denied, revoked, expired, '
        + 'or none. If denied or revoked, stop. If expired, request a new session only if work remains.',
      inputSchema: {
        type: 'object',
        properties: { approvalSessionId: { type: 'string', description: 'The id returned by totem_request_approval. Required.' } },
        required: ['approvalSessionId'],
        additionalProperties: false,
      },
      outputSchema: out({
        approvalSessionId: S_STR,
        status: { ...S_STR, enum: ['none', 'pending', 'approved', 'denied', 'expired', 'revoked'], description: 'Denied or revoked means stop; expired means a new session is required.' },
        explanation: S_STR, why: S_STR, requestedBy: S_STR,
        expiresAt: S_STR, decidedAt: S_STR, denyReason: S_STR,
        lastUsedAt: S_STR, useCount: S_NUM, revokeReason: S_STR,
        hint: S_STR,
      }, { required: ['fetchedAt', 'status'] }),
      annotations: ANN.readLocal,
    },
    {
      name: 'totem_resolve_inbox',
      // Accepting is where the real world changes. The inbox item remains
      // non-idempotent even though its conversation lease is reusable.
      title: 'Accept or deny a proposal',
      description:
        'Accept or deny an inbox proposal using this conversation\'s active approvalSessionId. Reuse the '
        + 'same id for later proposals; each authorized action extends it for one hour of inactivity. '
        + 'Pass code only on the first use if the owner read it to you. Accepting actually files the issue, '
        + 'runs the command, or starts the agent. The result\'s tellOwner says what happened, for the owner.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Inbox proposal id. Required.' },
          action: { type: 'string', enum: ['accept', 'deny'], description: 'Required. Both need approval — silently clearing his queue is a loss too.' },
          approvalSessionId: { type: 'string', description: 'Reusable id returned by totem_request_approval. Required.' },
          code: { type: 'string', description: 'The 6-digit code, only if the owner read it to you. Accepted only on a Totem with no approval code set; otherwise he approves the session in Totem → Logs.' },
        },
        required: ['id', 'action', 'approvalSessionId'],
        additionalProperties: false,
      },
      outputSchema: out({
        ok: S_BOOL,
        blocked: { ...S_BOOL, description: 'True when the conversation has no active approval session. Read error before retrying.' },
        error: S_STR,
        id: S_STR,
        action: { ...S_STR, enum: ['accept', 'deny'] },
        note: { ...S_STR, description: 'What actually happened, e.g. "running, output P77" or "started on codex".' },
        approvedBy: S_STR, approvalSessionId: S_STR, approvalUseCount: S_NUM,
        tellOwner: S_TELL_OWNER,
      }, { required: ['fetchedAt'] }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
  ],
}
