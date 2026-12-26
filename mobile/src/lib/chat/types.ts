// The chat's shapes, mirroring chat/store.mjs on the bridge. The bridge owns
// messages; the browser renders them and holds a cache.

export interface Attachment {
  id: string
  name: string
  mime: string
  size: number
  kind: 'image' | 'file' | 'text'
  url?: string
  preview?: string
}

export interface TextPart { type: 'text'; text: string }
/** What the chat's browser is showing (bridge `browser` events). `image` is a JPEG data URL. */
export interface BrowserFrame { tabId: string; url: string; title: string; image: string; at: number }
/** The agent handing the browser to the owner (preview_handoff): what it needs done. */
export interface BrowserHandoff { id: string; reason: string; at: number }

export interface ImagePart { type: 'image'; uploadId: string; alt?: string; url?: string }
export interface ToolPart {
  type: 'tool'
  id: string
  kind: string
  title: string
  detail?: string
  status: 'running' | 'done' | 'error'
  server?: string
  tool?: string
  /** A connector's own name and https logo, as its CLI reported them (Microsoft 365, Notion…). */
  app?: string
  logo?: string
  input?: string
  output?: string
  startedAt?: number
  endedAt?: number
  /** Another agent this call started, and what it is doing (chat/subagents.mjs). */
  agent?: AgentInfo
  /** Pictures the call returned (a screenshot, an image it read): the agent's looking, shown only when the card is opened. */
  images?: { uploadId: string; url?: string }[]
}
/** One thing a sub-agent did: thought, said, or called a tool. */
export interface AgentStep {
  id: string
  kind: 'thinking' | 'text' | 'tool'
  text?: string
  title?: string
  detail?: string
  /** The tool's kind, for its icon. */
  tool?: string
  server?: string
  input?: string
  output?: string
  status?: 'running' | 'done' | 'error'
  at?: number
  endedAt?: number
}
export interface AgentInfo {
  /** The CLI doing the work: claude, codex, antigravity, cursor, opencode, gemini. */
  provider: string
  /** `subagent`: the agent's own (Claude's Agent tool, Codex collab, Antigravity invoke_subagent); `cli`: another CLI run from a shell. */
  via?: 'subagent' | 'cli'
  /** Claude's subagent_type (general-purpose, Explore…). */
  name?: string
  title?: string
  prompt?: string
  model?: string
  status: 'running' | 'done' | 'error' | 'stopped'
  /** The latest one-line progress the parent reported. */
  progress?: string
  /** What it handed back. */
  summary?: string
  tokens?: number
  toolUses?: number
  /** `live`: its own log is being read; `none`: only its final output is known. */
  log?: 'live' | 'none' | 'off'
  startedAt?: number
  endedAt?: number
  /** Earlier steps not kept (the list is capped). */
  dropped?: number
  /**
   * Its log. Absent on a `brief` agent: the app reads chats and runs with
   * `agents=brief` (chat/subagents.mjs), so a row has only the facts below, and
   * the agent's page reads the log on its own (getAgentLog).
   */
  steps?: AgentStep[]
  /** Sent without its steps. */
  brief?: boolean
  /** How many steps its log has (dropped ones counted). */
  stepCount?: number
  /** What it is doing now, in a line. */
  now?: string
  /** When its latest step happened. */
  lastAt?: number
}
export interface FilePart { type: 'file'; uploadId: string; name: string; mime: string; size?: number; path?: string; url?: string }
/** A change to a totem the agent proposed; applied only when the owner accepts. */
export interface TotemProposalPart {
  type: 'totem-proposal'
  id: string
  totemId: string
  totemName?: string
  summary: string
  memoryNote?: string
  instructions?: string
  status: 'pending' | 'accepted' | 'dismissed'
}
/** A pull request the change-totem flow opened (dev/change.mjs → prCard). The owner merges it on GitHub. */
export interface ChangePart {
  type: 'change-pr'
  id: string
  url: string
  number: number
  title: string
  branch: string
  head: string
  files: number
  checks: { state: 'none' | 'pending' | 'success' | 'failure'; passed: number; failed: number; pending: number }
  warnings: string[]
  createdAt: number
}
/** Something the owner sent while the reply was still running. `live`: taken into the running turn; `restart`: the agent was interrupted and resumed with it. */
export interface SteerPart { type: 'steer'; id: string; text: string; via: 'live' | 'restart'; createdAt: number; attachments?: Attachment[] }

/** A message waiting for the running reply to finish (chat/queue.mjs on the bridge). */
export interface QueuedMessage {
  id: string
  text: string
  attachments?: Attachment[]
  createdAt: number
  provider?: string
  modelSettings?: Partial<ModelSettings>
}
export interface SecretPart {
  type: 'secret'
  id: string
  label: string
  reason: string
  url?: string
  delivery: 'file' | 'secretRef'
  fields: { name: string; label: string; placeholder: string; secret: boolean; optional: boolean }[]
  status: 'pending' | 'provided' | 'declined' | 'expired'
}

/** One question the agent asked (chat/questions.mjs on the bridge). */
export interface Question {
  id: string
  header: string
  question: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}
/**
 * Questions the agent asked the owner. `pending` until answered or dismissed;
 * `answers` maps question id to the chosen labels or the owner's own words.
 */
export interface QuestionsPart {
  type: 'questions'
  id: string
  questions: Question[]
  status: 'pending' | 'answered' | 'dismissed'
  answers?: Record<string, string[]>
  askedAt?: number
  answeredAt?: number
}
/**
 * A tool call Claude Code's permission mode asked about (chat/approvals.mjs on
 * the bridge). `pending` until the owner decides; `expired` when the run that
 * asked ended first.
 */
export type ApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'
export interface ApprovalPart {
  type: 'approval'
  id: string
  tool: string
  title: string
  detail: string
  app?: string
  logo?: string
  reason?: string
  path?: string
  input?: string
  toolUseId?: string
  subagent?: boolean
  /** Claude asked that no standing grant be made: no "Always allow". */
  once?: boolean
  /** "Always allow" could not be saved: the tool it named could not be checked. This reply has it, the next asks again. */
  unsaved?: boolean
  status: 'pending' | 'approved' | 'declined' | 'cancelled' | 'expired'
  decision?: ApprovalDecision
  feedback?: string
  askedAt?: number
  decidedAt?: number
}
/**
 * An inbox proposal this reply staged (chat/inbox-outcome.mjs on the bridge): the
 * approval card. It outlives the run; the owner decides it here or in the Inbox,
 * and the outcome comes back to the chat as his message (`ChatMessage.inbox`).
 */
export type InboxCardStatus = 'pending' | 'accepted' | 'denied' | 'draft' | 'uncertain'
export interface InboxPart {
  type: 'inbox'
  id: string
  kind: string
  title: string
  status: InboxCardStatus
  note?: string
  result?: string
  stagedAt?: number
  decidedAt?: number
}
/**
 * A page the agent rendered inline with `html_render` (chat/visuals.mjs on the
 * bridge): a chart or visual saved as an upload. `url` is the signed address the
 * bridge adds on the way out; it serves the page sandboxed.
 */
export interface VisualPart { type: 'visual'; id: string; uploadId: string; title: string; height: number; url?: string }
/**
 * The context was compacted here (chat/context.mjs on the bridge): the CLI's own
 * compaction mid-reply (`auto`), a `/compact` the owner sent (`manual`), or one
 * Totem ran for an idle chat (`onReturn`, `beforeCacheExpires`). A divider.
 */
export interface CompactionPart {
  type: 'compaction'
  id: string
  status: 'running' | 'done' | 'failed' | 'stopped'
  trigger: 'auto' | 'manual' | 'onReturn' | 'beforeCacheExpires'
  before?: number
  after?: number
  reason?: string
  startedAt?: number
  endedAt?: number
}
export type Part = TextPart | ImagePart | ToolPart | FilePart | TotemProposalPart | ChangePart | SteerPart | QuestionsPart | SecretPart | ApprovalPart | InboxPart | VisualPart | CompactionPart

/**
 * How full the context window was after a reply's last request (chat/context.mjs):
 * the request's prompt plus its output, never the reply's billed total.
 * `max` is absent when the window is unknown; `autoCompactAt` only when Claude's
 * compaction point is set below the window; `cacheExpiresAt` when Claude said
 * how long its prompt cache lasts.
 */
export interface ContextUsage {
  used: number
  max?: number
  input?: number
  cached?: number
  output?: number
  autoCompactAt?: number
  cacheTtlMs?: number
  cacheExpiresAt?: number
  /** When the reading arrived. */
  at: number
}

export type ChatMode = 'chat' | 'task' | 'computer'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  attachments?: Attachment[]
  parts?: Part[]
  status?: 'streaming' | 'done' | 'error' | 'stopped'
  error?: string
  provider?: string
  model?: string
  durationMs?: number
  mode?: ChatMode
  voice?: boolean
  /** A voice hand-off's first message: his words as Home Assistant heard them (home/voice/). */
  handoff?: 'voice'
  /** On a Voice chat answer: the chat its hand-off started. */
  handoffThreadId?: string
  /** Older replies: the lane the retired Auto/Instant/Thinking presets chose. */
  route?: 'instant' | 'thinking'
  level?: number
  /** Older replies: the retired Auto power it ran at, 1..5. */
  power?: number
  /** The reasoning effort it ran at (Grok Build's is inside `model`). */
  effort?: string
  /** What the CLI reported for this reply (chat/stats.mjs); absent = not reported. */
  stats?: TurnStatsData
  /** How full the context window is after this reply (chat/context.mjs). */
  context?: ContextUsage
  /** A user message that is `/compact`: the turn is drawn as its divider, never as a message. */
  command?: 'compact'
  /** A totem's scheduled run, posted to its chat. */
  run?: { trigger: string; status: string; notified: boolean }
  /** The owner's decision on, or reply about, an inbox proposal (the bridge wrote this message). */
  inbox?: { id: string; status: InboxCardStatus }
  /** The message a finished wait posted to wake the chat (chat/waits.mjs): drawn as a notice, not as his words. */
  wake?: { id: string; label: string; outcome: 'met' | 'timeout' | 'failed' | 'lost' | 'owner' }
  /** A message the bridge never received (offline, dropped connection). Kept locally with Retry. */
  unsent?: boolean
  sendError?: string
}

export interface TurnStatsData {
  ttftMs?: number
  input?: number
  cached?: number
  output?: number
  reasoning?: number
  apiMs?: number
  costUsd?: number
  tps?: number
  tools?: number
}

export interface ModelSettings {
  modelId: string
  speed: string
  effort: string
  context: string
  /** Set only on settings saved under the retired Auto/Instant/Thinking presets (see `fromPreset`). */
  preset?: string
  /** What the agent may do without asking (chat/AccessControl.tsx). Unset = Full access. */
  access?: Access
}

export type Access = 'supervised' | 'edits' | 'auto' | 'full'

/**
 * Something the chat's agent is waiting for (chat/waits.mjs on the bridge): Totem checks it
 * without AI and wakes the chat with a message when it happens. Added to the chat on every read.
 */
export interface ChatWait {
  id: string
  threadId: string
  kind: 'time' | 'tool' | 'command' | 'url' | 'git'
  /** What it waits for, in the agent's words for the owner. */
  label: string
  /** What is checked and how often, in a few words. */
  describe: string
  createdAt: number
  /** When it gives up and wakes the chat anyway. */
  deadline?: number
  nextCheckAt?: number
  lastCheckedAt?: number
  checks: number
  failures?: number
  lastError?: string
  /** A command it runs is still running. */
  running?: boolean
  /** It is over, and wakes the chat once its reply ends. */
  waking?: boolean
}

export interface ChatThread {
  id: string
  /** `voice` is the one Voice chat (spoken transcripts, written only by the bridge). */
  kind: 'regular' | 'temporary' | 'voice'
  /** A chat a voice hand-off started: Full access for every turn (docs/home.md → Voice). */
  origin?: 'voice'
  title?: string
  /** A chat/thread-icons.mjs name the title model picked. */
  icon?: string
  provider?: string
  modelSettings?: Partial<ModelSettings>
  pinned?: boolean
  /** The project this chat belongs to; none = Home. */
  projectId?: string
  /** This is a totem's own chat (its job id). Kept out of Recents. */
  totemId?: string
  /** Totems brought into this chat (job ids): a group chat its agent hosts. */
  members?: string[]
  /** A project chat that reads none of the project's instructions, memory or files. */
  projectContextOff?: boolean
  /** The owner's task this chat works toward (drawer → Tasks): a local task id or a sheet row's. */
  taskId?: string
  /** Finished, and not yet answered or marked read. */
  needsReply?: boolean
  /** He marked it unread to come back to: opening it no longer reads it. Only set with needsReply. */
  keepUnread?: boolean
  /** The owner settled it ('settled') or took it back off the shelf ('active', which also keeps auto-settle off it). See settle.ts. */
  settledOverride?: 'settled' | 'active'
  settledAt?: number
  /** When it last came back off the Settled shelf; counts as activity. */
  unsettledAt?: number
  /** Hidden in Snoozed until then. A past time that's still set means it woke and hasn't been opened since. */
  snoozedUntil?: number
  snoozedAt?: number
  /** Snoozed as he started it (`$snooze`): its replies don't wake it early. Set by the bridge only. */
  snoozeHeld?: boolean
  /** The agent marked the request finished (mark_chat_done): Settle is offered, and it settles once read. Cleared by his next message. */
  doneAt?: number
  /**
   * When the chat's linked task was finished (a local task done, a sheet row marked done), added by
   * the bridge on every read and never stored: reopening the task takes it away. See settle.ts taskDoneSince.
   */
  taskDoneAt?: number
  /** What its agent is waiting for, then wakes it (chat/waits.mjs); added by the bridge on every read, never stored. */
  waits?: ChatWait[]
  /** When he last wrote in it (the bridge's reading of the whole chat, which a summary or window may cut short of). */
  lastOwnerAt?: number
  messages: ChatMessage[]
  /**
   * The bridge sent a summary (GET /api/threads?view=summary): `messages` is only a
   * preview of the last turn, cut, and must never be drawn as the chat. Opening the
   * chat reads its latest window (history.ts) and clears it.
   */
  summary?: boolean
  /** How many messages the chat has on the bridge, loaded or not. */
  messageCount?: number
  /** The first message's text, when a summary's preview no longer holds it (threadTitle's fallback). */
  firstUserText?: string
  /** Older messages not loaded yet: `before` is the id to ask the next page with. */
  history?: { hasMore: boolean; before: string | null }
  /** Messages waiting for the running reply, first in line first. The bridge owns it. */
  queue?: QueuedMessage[]
  /** The reply before them was stopped or failed: the queue waits for Resume or a new message. */
  queueHeld?: boolean
  createdAt: number
  updatedAt: number
  expiresAt?: number
}

/** A file a project shares with every chat in it (an upload id). */
export interface ProjectFile {
  id: string
  name: string
  mime: string
  size: number
  kind: 'image' | 'file' | 'text'
  /** Uploaded on the Files tab, attached in one of its chats, or made by the agent. */
  source: 'upload' | 'chat' | 'agent'
  addedAt: number
  threadId?: string
  url?: string
}

/** A chat project (chat/projects.mjs): shared default model, instructions, memory and files. */
export interface Project {
  id: string
  name: string
  icon?: string
  /** An uploaded picture (an upload id), worn instead of the icon. */
  image?: string
  /** The picture's signed URL, set by the bridge when there is one. */
  imageUrl?: string
  instructions: string
  provider?: string
  modelSettings?: Partial<ModelSettings>
  /** A folder: the top-level project it sits in. */
  parentId?: string
  /** Put away (Settings → Archive); the lists never carry one. */
  archivedAt?: number
  fileCount: number
  chatCount: number
  createdAt: number
  updatedAt: number
  /** Only on a project fetched on its own. */
  files?: ProjectFile[]
  memory?: string
}

/** Settings → Archive: an archived project with its folders, or an archived folder on its own. */
export interface ArchivedProject extends Project {
  archivedAt: number
  /** A folder's project, by name. */
  parentName?: string | null
  folders: { id: string; name: string; icon?: string; archivedAt?: number; chatCount: number }[]
}

export interface ProviderRow {
  id: string
  driver: string
  name: string
  accentColor?: string
  supportsModelPicker?: boolean
  supportsStreaming?: boolean
  default?: boolean
}

export interface ModelRow {
  id: string
  name: string
  recommended?: boolean
  hidden?: boolean
  favorite?: boolean
  efforts?: string[]
  defaultEffort?: string | null
  /** One line on what the model is for and what it costs (Claude seeds). */
  note?: string
}

export interface ProviderCaps {
  driver: string
  state?: string
  fix?: string | null
  images: 'native' | 'file'
  resume: boolean
  computerUse: { available: boolean; reason?: string | null; platform?: string; checkedAt?: string | null; tools?: string[] }
}

export interface ChatCapabilities {
  providers: Record<string, ProviderCaps>
  transcription: { ready: boolean; model: string | null }
  maxUploadBytes: number
  platform: string
}

/** A file in the composer, before and after it reaches the bridge. */
export interface DraftAttachment {
  key: string
  name: string
  mime: string
  size: number
  kind: 'image' | 'file' | 'text'
  previewUrl?: string
  textPreview?: string
  status: 'uploading' | 'ready' | 'error'
  error?: string
  uploaded?: Attachment
}

export type StreamEvent =
  | { type: 'start'; threadId: string; userMessage: ChatMessage; assistantMessage: ChatMessage; provider: string; mode: ChatMode; queuedId?: string; seq: number }
  | { type: 'queue'; queue: QueuedMessage[]; queueHeld: boolean; seq: number }
  | { type: 'delta'; text: string; seq: number }
  | { type: 'tool'; tool: any; seq: number }
  | { type: 'agent'; toolId: string; agent?: Partial<AgentInfo>; step?: AgentStep; seq: number }
  | { type: 'image'; uploadId: string; alt?: string; url?: string; seq: number }
  | { type: 'tool_image'; toolId: string; uploadId: string; url?: string; seq: number }
  | ({ type: 'browser'; seq: number } & BrowserFrame)
  | { type: 'handoff'; handoff: BrowserHandoff | null; seq: number }
  | { type: 'file'; file: FilePart; seq: number }
  | { type: 'steer'; steer: Omit<SteerPart, 'type'>; seq: number }
  | { type: 'questions'; questions: Partial<QuestionsPart> & { id: string }; seq: number }
  | { type: 'secret'; secret: Omit<SecretPart, 'type'>; seq: number }
  | { type: 'approval'; approval: Partial<ApprovalPart> & { id: string }; seq: number }
  | { type: 'inbox'; inbox: Partial<InboxPart> & { id: string }; seq: number }
  | { type: 'visual'; visual: { id: string; uploadId: string; title: string; height: number; url?: string }; seq: number }
  | { type: 'context'; context: ContextUsage; seq: number }
  | { type: 'compaction'; compaction: Partial<CompactionPart> & { id: string }; seq: number }
  | { type: 'activity'; text: string; seq: number }
  | { type: 'title'; title: string; icon?: string; seq: number }
  | { type: 'done'; message: ChatMessage; seq: number }
  | { type: 'error'; text: string; seq: number }
  | { type: 'end'; status: string; seq: number }
