// Retired: tasks are organised by folder (`folderId`) now. The bridge still sends
// both, for older clients; nothing here draws them.
export type TodoArea = 'Personal' | 'Ventures'
export type VentureTag = string
export interface VentureTagConfig { name: string; color: string | null }
// A task is open or done. The bridge still accepts 'doing' on input for old clients
// and stores it as 'todo'; nothing here names it (board.ts folds a cached one into open).
export type TodoStatus = 'todo' | 'done'
/** How a finished task ended: the work happened, or it never will. */
export type TodoOutcome = 'completed' | 'not_doing'
export type TodoSource = 'local' | 'github' | 'sheet'
/** The part of the due day a task is for: an order within the day, never a clock time. */
export type DueWhen = 'morning' | 'midday' | 'night'
export type TodoSort = 'manual' | 'priority' | 'due' | 'created' | 'updated'
export type TodoSortOrder = readonly TodoSort[]
export type TodoDueFilter = 'overdue' | 'today' | 'upcoming' | 'none'
export type SyncTarget = TodoSource

export interface TodoTag { id: string; name: string }
export interface TodoNote { id: string; body: string; createdAt: string }
export interface TodoRelation {
  id: string
  title: string
  status: TodoStatus
  area: TodoArea
  ventureTag: VentureTag | null
}

export interface TodoExternalLink {
  id: string
  connector: Exclude<TodoSource, 'local'> | string
  externalId: string
  externalUrl: string | null
  sourceStatus: string | null
  sourceSnapshot: unknown
  lastSyncSnapshot: unknown
  initialStatusSeeded: boolean
  lastObservedAt: string | null
  lastSyncedAt: string | null
  missingAt: string | null
  createdAt: string
  updatedAt: string
}

/** A task's plain GitHub issue link (PUT /api/todos/:id/issue-link); no sync behind it. */
export interface TodoIssueLink {
  connector: 'github'
  /** owner/repo */
  repo: string
  number: number
  url: string
}

/**
 * A T3 Code thread linked to the task (POST /api/todos/:id/t3-threads): work on it that
 * happened in T3 Code. `appUrl` (t3code://) opens it in T3 Code's apps; `webUrl` is the
 * app.t3.codes link that opens it anywhere. `title` is the label it was linked with.
 */
export interface TodoT3Thread {
  id: string
  environmentId: string
  threadId: string
  title: string
  appUrl: string
  webUrl: string
  linkedAt: string
  /**
   * When it wakes, if it was snoozed (here or in T3 Code: the two are kept the same,
   * todos/t3-snooze.ts). Stored as set; compare it with now. Missing from older bridges.
   */
  snoozedUntil?: string | null
}

/** A T3 Code thread the link picker offers (GET /api/todos/t3-threads/search). */
export interface T3ThreadChoice {
  environmentId: string
  threadId: string
  title: string
  /** Which machine: "This machine" or the linked machine's label. */
  machine: string
  status: string | null
  settled: boolean
  snoozedUntil: string | null
  updatedAt: string | null
}

export interface T3ThreadSearch {
  threads: T3ThreadChoice[]
  /** Machines that could not be asked. */
  unreachable: string[]
}

/** What to link a picked thread by (todos/t3-threads.ts reads T3 Code's own link form). */
export const t3ChoiceLink = (choice: Pick<T3ThreadChoice, 'environmentId' | 'threadId'>) =>
  `t3-thread://v2/${choice.environmentId}/${choice.threadId}`

/**
 * Text that is a link or id to paste, not words to search for: a link, a UUID, or an agent's
 * thread id (`thread:delegated-task:…`, `mcp:launch:…`). Any other id is searched for first and
 * linked as pasted on Enter when nothing matched, so a title like `fix:deploy` is still found.
 */
export const looksLikeT3Link = (text: string) =>
  /^\s*(\[|<|https?:|t3code(-[a-z]+)?:\/\/|t3-thread:\/\/)/i.test(text) || /^\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*$/i.test(text)
  || /^\s*(thread|mcp):\S+\s*$/i.test(text)

/** Whether T3 Code heard a snooze. */
export interface T3SnoozeSent {
  ok: boolean
  error?: string
  /** Still on its way: T3 Code was slow, and is told when it answers. */
  pending?: boolean
  /** False when Totem has no T3 Code connection: only Totem has the snooze. */
  connected?: false
}

/** How many sub-tasks a parent has, and how many of them are done. */
export interface TodoSubtaskCounts { total: number; done: number }

/** POST /api/todos/:id/follow-up: the parent, the task it came out of, the new sub-task, and whether a parent was made for it. */
export interface TodoFollowUp { parent: Todo; original: Todo; task: Todo; wrapped: boolean }

/** Tasks off the board, counted by GET /api/todos/board rather than listed. */
export interface TodoBoardCounts { archived: number; deleted: number }

export interface IssueState { state: 'open' | 'closed'; title: string; url: string }
/** GET /api/todos/issue-states. On a failed read: the last good states plus `error`. */
export interface IssueStatesResponse {
  fetchedAt: string | null
  /** Keyed "owner/repo#n". */
  states: Record<string, IssueState>
  error?: string
}

export type TodoSyncStatus = 'idle' | 'pending' | 'synced' | 'conflict' | 'missing' | 'error'
export interface TodoSyncState {
  status: TodoSyncStatus
  pending: number
  conflicts: number
  exhausted: number
  missing: boolean
  lastSuccessAt: string | null
  lastError: string | null
}

export interface Todo {
  id: string
  title: string
  description: string
  area: TodoArea
  ventureTag: VentureTag | null
  /** The chat project or folder the task is filed under; null is unfiled, shown as "Personal". */
  folderId?: string | null
  /** The task this one is a sub-task of (one level deep), or null. Absent from a bridge older than sub-tasks. */
  parentId?: string | null
  /** A parent's sub-tasks, counted (binned ones left out, archived ones in); null when it has none. */
  subtasks?: TodoSubtaskCounts | null
  status: TodoStatus
  priority: 1 | 2 | 3 | 4
  dueDate: string | null
  /** Morning, midday or night of the due day; null (or absent, from an older bridge) is any time that day. */
  dueWhen?: DueWhen | null
  recurrence: string | null
  position: number
  createdAt: string
  updatedAt: string
  completedAt: string | null
  /** How a finished task ended; null while it is still open. */
  outcome: TodoOutcome | null
  archivedAt: string | null
  deletedAt: string | null
  tags: TodoTag[]
  notes: TodoNote[]
  relations: TodoRelation[]
  /** Lightweight Lists that reference this task. Checking either side does not mutate the other. */
  lists: Array<{ id: string; title: string }>
  externalLinks: TodoExternalLink[]
  /** The task's GitHub issue, or null. */
  issueLink: TodoIssueLink | null
  /** T3 Code threads working on it, oldest link first. Absent from a bridge older than the field. */
  t3Threads?: TodoT3Thread[]
  syncState: TodoSyncState
}

export interface TodoQuery {
  search?: string
  outcome?: TodoOutcome | ''
  area?: TodoArea | ''
  ventureTag?: VentureTag | ''
  /** A folder id, or "none" for unfiled tasks. */
  folderId?: string
  priority?: Todo['priority'] | null
  due?: TodoDueFilter | ''
  source?: TodoSource | ''
  status?: TodoStatus | ''
  sort?: TodoSort
  archived?: boolean
  deleted?: boolean
}

export type TodoPatch = Partial<Pick<Todo,
  'title' | 'description' | 'area' | 'ventureTag' | 'priority' | 'dueDate' | 'dueWhen' |
  'recurrence' | 'position'
>> & { tags?: string[]; folderId?: string | null; parentId?: string | null }

export interface TodoConflict {
  id?: string
  todoId: string
  source: Exclude<TodoSource, 'local'>
  fields: string[]
  local?: Record<string, unknown>
  remote?: Record<string, unknown>
  message?: string
}

export interface ConnectorHealth {
  source: Exclude<TodoSource, 'local'>
  status: 'unavailable' | 'idle' | 'healthy' | 'ok' | 'syncing' | 'error' | 'conflict'
  pending: number
  exhausted: number
  conflicts: TodoConflict[] | number
  missing: number
  lastSuccessAt: string | null
  lastError: string | null
  recovery?: string | null
}

/**
 * One open row of the owner's shared action-items sheet (GET /api/todos/sheet): read
 * only, drawn among the tasks with no check circle; the owner's done and snoozed
 * marks stay in Totem (SheetMark). Only rows whose Who names one of
 * the configured assignees and whose Status is not Done arrive.
 */
export interface SheetItem {
  /** "sheet:<sheetGid>:<row>:<8-hex hash of the title>", stable while the row keeps its place and title. */
  id: string
  /** The row number in the sheet (data starts below the header row). */
  row: number
  title: string
  who: string
  /** High 1, Medium 2, Low 3; null when the cell is empty or says something else. Lower is more urgent. */
  priority: 1 | 2 | 3 | null
  /** As the sheet says it: "Not Started", "In Progress", never "Done". */
  status: string
  /** A "YYYY-MM-DD" day key, or null. */
  dueDate: string | null
  notes: string
  /** The row in the sheet ("…#gid=<gid>&range=B<row>"). */
  url: string
  /** The chat project or folder the row is filed under: its own filing, else the sheet's default. */
  folderId?: string | null
  /** Set when `folderId` is the sheet's default rather than a filing of this row. */
  folderDefault?: boolean
}

/**
 * The owner's own mark on a sheet row, kept in Totem and never written to the sheet
 * (POST /api/todos/sheet/mark, todos/sheet-marks.ts): `done` until the owner takes it off
 * or the row leaves the feed, `snoozed` until `until`.
 */
export interface SheetMark {
  state: 'done' | 'snoozed'
  /** When it was marked. */
  at: string
  /** A snooze's end, an ISO instant. */
  until?: string
}

/** A row the owner marked: out of `items`, kept here so it can be put back. */
export interface SheetHiddenItem extends SheetItem {
  mark: SheetMark
}

/** GET /api/todos/sheet. A failed read keeps the last good items, `stale: true`, with a scrubbed `error`. */
export type SheetFeed =
  | {
    configured: true
    /** Display name: TASK_SHEET_TITLE, else the spreadsheet's own title. Unset until a read succeeds, unless TASK_SHEET_TITLE names it. */
    title?: string
    url: string
    /** When the items were read (the last good read when `stale`); null until a read succeeds. */
    fetchedAt: string | null
    stale: boolean
    error: string | null
    items: SheetItem[]
    /** Rows the owner marked done or snoozed in Totem; absent from an older bridge. */
    hidden?: SheetHiddenItem[]
    /** Where rows land until filed (Settings -> Tasks › Task sheet), or null. */
    defaultFolderId?: string | null
  }
  | {
    configured: false
    /** Always empty. */
    items: SheetItem[]
    hidden?: SheetHiddenItem[]
    /** What to set to turn it on. */
    reason: string
  }

export interface TodoPreferences {
  autoArchiveDays: number | null
  /** Local "HH:MM": the daily hour completed tasks are filed into the archive. */
  autoArchiveAt: string | null
  recyclePurgeDays: number | null
  /** Settings → Tasks › Snooze options: null is the defaults. Read through snooze/presets.ts (snoozePresetsOrDefault). */
  snoozePresets?: unknown[] | null
}

export const priorityLabel = (priority: Todo['priority']) => `P${5 - priority}` as 'P1' | 'P2' | 'P3' | 'P4'

/**
 * Priority as urgency you can see without reading.
 *
 * "P3" is a code you have to know the direction of — and the direction is not
 * obvious, since the bigger number is the quieter task. Marks have no direction to
 * learn: more of them is louder, and the emoji carries its own red so the badge does
 * not depend on the card's colour scheme. P4 gets none at all, because "no priority"
 * is most of any list and a badge that says nothing is noise on every card that
 * wears it. `priorityLabel` stays the name for menus and screen readers.
 */
export const priorityMarks = (priority: Todo['priority']) => '\u2757'.repeat(priority - 1)

export function todoSource(todo: Todo): TodoSource {
  const connector = todo.externalLinks[0]?.connector
  return connector === 'github' || connector === 'sheet' ? connector : 'local'
}
