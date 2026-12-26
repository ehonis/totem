import { randomUUID } from 'node:crypto';

import { DEFAULT_TIME_ZONE, todayKey } from '../dates/day-keys.ts';
import { withTodoTransaction } from './db.ts';
import { TodoDomainError, assertNoSnooze, taskSnoozeRemoved } from './errors.ts';
import { issueLinkFromUrl, parseIssueUrl } from './issue-link.ts';
import { MAX_T3_THREADS, resolveT3ThreadInput, T3_CONNECTOR, t3ExternalId, t3SnoozeOf, t3ThreadFromLink, t3ThreadUrls } from './t3-threads.ts';
import { nextOccurrence } from './recurrence.ts';
import { readSnoozePresets, snoozePresetsError } from '../chat/snooze-presets.ts';

const AREAS = new Set(['Personal', 'Ventures']);
// Venture tags are configured per install (todo_preferences key `ventureTags`,
// seeded by migration 008), not a fixed list. See listVentureTags().
const VENTURE_TAGS_KEY = 'ventureTags';
const MAX_VENTURE_TAG_LENGTH = 40;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
// A task is open (`todo`) or `done`. `doing` is still accepted on every input and
// stored as `todo`: older app bundles and the phone's cached answers still send it
// (migration 011 retired the status).
const STATUSES = new Set(['todo', 'done']);
const RETIRED_STATUSES = Object.freeze({ doing: 'todo' });
const ISSUE_LINK_CONNECTOR = 'github';
const COMPLETION_METADATA_KEY = '__totemCompletion';
const SOURCE_SNAPSHOT_METADATA_KEY = '__totemSourceSnapshot';
const UPDATE_FIELDS = new Set([
  'title',
  'description',
  'area',
  'ventureTag',
  'folderId',
  'parentId',
  'priority',
  'dueDate',
  'dueWhen',
  'recurrence',
  // Snoozing was removed; a patch may still clear it (older clients), and is refused if it sets it.
  'snoozedUntil',
  'position',
  'tags',
]);
// Morning, midday, night, then any time that day (as the clients order a day: board.ts).
const DUE_WHEN_ORDER_SQL = `CASE todos.due_when WHEN 'morning' THEN 0 WHEN 'midday' THEN 1 WHEN 'night' THEN 2 ELSE 3 END`;
const PREFERENCE_FIELDS = new Set(['autoArchiveDays', 'autoArchiveAt', 'recyclePurgeDays', 'snoozePresets']);
const DEFAULT_PREFERENCES = Object.freeze({
  autoArchiveDays: null,
  // Local wall-clock "HH:MM", on by default. A daily sweep at a time of day is how a
  // day's work actually ends — "older than N days" never lines up with an evening —
  // and an empty Done column at six is the point of the thing, not a surprise.
  autoArchiveAt: '18:00',
  recyclePurgeDays: null,
  // Settings → Tasks › Snooze options (chat/snooze-presets.ts): null is the defaults, on every install.
  snoozePresets: null,
});

function domainError(code, message, options?) {
  return new TodoDomainError(code, message, options);
}

function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw domainError('INVALID_TODO_FIELD', `${field} must be a non-empty string.`, {
      details: { field },
    });
  }
  return value.trim();
}

function optionalString(value, field) {
  if (value == null) return null;
  if (typeof value !== 'string') {
    throw domainError('INVALID_TODO_FIELD', `${field} must be a string or null.`, {
      details: { field },
    });
  }
  return value.trim() || null;
}

function description(value = '') {
  if (value == null) return '';
  if (typeof value !== 'string') {
    throw domainError('INVALID_TODO_FIELD', 'description must be a string.', {
      details: { field: 'description' },
    });
  }
  return value;
}

function timestamp(value, field, { nullable = true }: Record<string, any> = {}) {
  if (value == null || value === '') {
    if (nullable) return null;
    throw domainError('INVALID_TIMESTAMP', `${field} must be a valid timestamp.`, {
      details: { field },
    });
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw domainError('INVALID_TIMESTAMP', `${field} must be a valid timestamp.`, {
      details: { field },
    });
  }
  return date.toISOString();
}

const DUE_WHEN = new Set(['morning', 'midday', 'night']);

function dueWhen(value) {
  if (value == null || value === '') return null;
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (!DUE_WHEN.has(normalized)) {
    throw domainError('INVALID_DUE_WHEN', 'dueWhen must be morning, midday, night or null.', {
      details: { dueWhen: value },
    });
  }
  return normalized;
}

function date(value, field) {
  const normalized = optionalString(value, field);
  if (normalized == null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw domainError('INVALID_DATE', `${field} must be a YYYY-MM-DD date.`, {
      details: { field },
    });
  }
  const parsed = new Date(`${normalized}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized) {
    throw domainError('INVALID_DATE', `${field} must be a real calendar date.`, {
      details: { field },
    });
  }
  return normalized;
}

function status(value) {
  const current = Object.hasOwn(RETIRED_STATUSES, value) ? RETIRED_STATUSES[value] : value;
  if (!STATUSES.has(current)) {
    throw domainError('INVALID_STATUS', 'status must be todo or done.', {
      details: { status: value },
    });
  }
  return current;
}

/** A status as a caller names it, `doing` included, as the board stores it. Throws on anything else. */
export const normalizeStatus = value => status(value);

/** What a stored status reads as. A `doing` row left by a restore is open. */
function storedStatus(value) {
  return Object.hasOwn(RETIRED_STATUSES, value) ? RETIRED_STATUSES[value] : value;
}

/** How a finished task ended: it happened, or it never will. */
function completionOutcome(value) {
  if (value === 'completed' || value === 'not_doing') return value;
  throw domainError('INVALID_OUTCOME', 'outcome must be completed or not_doing.', {
    details: { outcome: value },
  });
}

function priority(value) {
  if (!Number.isInteger(value) || value < 1 || value > 4) {
    throw domainError('INVALID_PRIORITY', 'priority must be an integer from 1 to 4.', {
      details: { priority: value },
    });
  }
  return value;
}

function position(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw domainError('INVALID_POSITION', 'position must be a finite number.', {
      details: { position: value },
    });
  }
  return value;
}

/**
 * `allowed` is the configured tag names, or null to check only the shape (imports,
 * whose connector validated the tag already). A tag the task already carries stays
 * valid after it is removed from the list, so an old task can still be edited.
 */
function classification(area, ventureTag, allowed = null, current = null) {
  if (!AREAS.has(area)) {
    throw domainError('INVALID_AREA', 'area must be Personal or Ventures.', {
      details: { area },
    });
  }
  if (area === 'Ventures') {
    if (ventureTag == null) {
      throw domainError('VENTURE_TAG_REQUIRED', 'Ventures tasks require one venture classification.');
    }
    if (ventureTag.length > MAX_VENTURE_TAG_LENGTH) {
      throw domainError('INVALID_VENTURE_TAG', `ventureTag must be at most ${MAX_VENTURE_TAG_LENGTH} characters.`, {
        details: { ventureTag },
      });
    }
    if (allowed) {
      const match = allowed.find(name => name.toLowerCase() === ventureTag.toLowerCase());
      if (match) return { area, ventureTag: match };
      if (ventureTag !== current) {
        throw domainError(
          'INVALID_VENTURE_TAG',
          allowed.length
            ? `ventureTag must be one of: ${allowed.join(', ')}.`
            : 'No venture tags are configured. Add one in the task settings first.',
          { details: { ventureTag, allowed } },
        );
      }
    }
  } else if (ventureTag != null) {
    throw domainError('VENTURE_TAG_NOT_ALLOWED', 'Personal tasks cannot have a venture classification.');
  }
  return { area, ventureTag };
}

// A chat project id (chat/projects.ts validProjectId). Whether the project still
// exists is the bridge's to say (`folderExists`); a task filed under one that was
// deleted reads as unfiled in every client.
const FOLDER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function folderId(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !FOLDER_ID_RE.test(value)) {
    throw domainError('INVALID_FOLDER', 'folderId must be a chat project or folder id, or null.', {
      details: { folderId: value },
    });
  }
  return value;
}

// The task a sub-task sits under: a task id, or null. Whether it may (one level deep,
// a live task) is the service's to say once it can read the database (checkParent).
function parentIdValue(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 128) {
    throw domainError('INVALID_PARENT', 'parentId must be a task id, or null.', { details: { parentId: value } });
  }
  return value.trim();
}

function fieldValue(input, defaults, field, fallback?) {
  if (Object.hasOwn(input, field) && input[field] !== undefined) return input[field];
  if (Object.hasOwn(defaults, field)) return defaults[field];
  return fallback;
}

function normalizedTodo(input, defaults: Record<string, any> = {}, allowedVentureTags = null) {
  const area = fieldValue(input, defaults, 'area', 'Personal');
  const ventureTag = classification(
    area,
    optionalString(fieldValue(input, defaults, 'ventureTag', null), 'ventureTag'),
    allowedVentureTags,
    defaults.ventureTag ?? null,
  ).ventureTag;
  const dueDate = date(fieldValue(input, defaults, 'dueDate', null), 'dueDate');
  // A part of the day belongs to a date: clearing the date clears it, and one asked
  // for with no date is refused rather than dropped.
  const when = dueWhen(fieldValue(input, defaults, 'dueWhen', null));
  if (!dueDate && input.dueWhen != null && input.dueWhen !== '') {
    throw domainError('DUE_WHEN_REQUIRES_DUE_DATE', 'A part of the day (dueWhen) needs a due date.');
  }
  const recurrence = optionalString(fieldValue(input, defaults, 'recurrence', null), 'recurrence');
  if (recurrence && !dueDate) {
    throw domainError('RECURRENCE_REQUIRES_DUE_DATE', 'A recurring todo requires a due date.');
  }
  if (recurrence) {
    try {
      nextOccurrence({ dueDate, recurrence });
    } catch (error) {
      throw domainError('INVALID_RECURRENCE', error.message, { details: { recurrence } });
    }
  }
  return {
    title: requiredString(fieldValue(input, defaults, 'title'), 'title'),
    description: description(fieldValue(input, defaults, 'description', '')),
    area,
    ventureTag,
    folderId: folderId(fieldValue(input, defaults, 'folderId', null)),
    parentId: parentIdValue(fieldValue(input, defaults, 'parentId', null)),
    status: status(fieldValue(input, defaults, 'status', 'todo')),
    priority: priority(fieldValue(input, defaults, 'priority', 1)),
    dueDate,
    dueWhen: dueDate ? when : null,
    recurrence,
    position: position(fieldValue(input, defaults, 'position', 0)),
  };
}

function normalizedTags(value, field = 'tags') {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw domainError('INVALID_TODO_FIELD', `${field} must be an array of tag names.`, {
      details: { field },
    });
  }
  const names = value.map(item => requiredString(item, field));
  return [...new Map(names.map(name => [name.toLocaleLowerCase(), name])).values()];
}

function jsonForStorage(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    try {
      JSON.parse(value);
      return value;
    } catch {
      return JSON.stringify(value);
    }
  }
  return JSON.stringify(value);
}

function jsonFromStorage(value) {
  if (value == null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

// Back-compat: link snapshots stored before the 2026-10-02 rename use these keys.
// Read-only fallback; every write uses the keys above. Can go once no
// `source_snapshot` in data/todos.db contains `__vesperCompletion`.
const LEGACY_COMPLETION_METADATA_KEY = '__vesperCompletion';
const LEGACY_SOURCE_SNAPSHOT_METADATA_KEY = '__vesperSourceSnapshot';

/** At most a year: T3 Code's own custom snooze reaches no further in practice. */
const MAX_T3_SNOOZE_MS = 366 * 86_400_000;

/** The snooze a T3 Code link carries, to keep when its snapshot is rewritten. */
function snoozeFields(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return {};
  const out: Record<string, any> = {};
  for (const key of ['snoozedUntil', 'snoozeAt', 'snoozePending']) if (snapshot[key] !== undefined) out[key] = snapshot[key];
  return out;
}

function observationMetadata(value) {
  const parsed = jsonFromStorage(value);
  if (
    parsed &&
    !Array.isArray(parsed) &&
    typeof parsed === 'object' &&
    typeof parsed[LEGACY_COMPLETION_METADATA_KEY] === 'boolean' &&
    Object.hasOwn(parsed, LEGACY_SOURCE_SNAPSHOT_METADATA_KEY)
  ) {
    return {
      completed: parsed[LEGACY_COMPLETION_METADATA_KEY],
      sourceSnapshot: parsed[LEGACY_SOURCE_SNAPSHOT_METADATA_KEY],
    };
  }
  if (
    parsed &&
    !Array.isArray(parsed) &&
    typeof parsed === 'object' &&
    typeof parsed[COMPLETION_METADATA_KEY] === 'boolean' &&
    Object.hasOwn(parsed, SOURCE_SNAPSHOT_METADATA_KEY)
  ) {
    return {
      completed: parsed[COMPLETION_METADATA_KEY],
      sourceSnapshot: parsed[SOURCE_SNAPSHOT_METADATA_KEY],
    };
  }
  return { completed: false, sourceSnapshot: parsed };
}

function observationSnapshotForStorage(sourceSnapshot, completed) {
  return JSON.stringify({
    [COMPLETION_METADATA_KEY]: completed,
    [SOURCE_SNAPSHOT_METADATA_KEY]: sourceSnapshot,
  });
}

function sourceWasCompleted(link) {
  return observationMetadata(link.source_snapshot).completed;
}

function maxTimestamp(values) {
  const present = values.filter(Boolean).sort();
  return present.at(-1) ?? null;
}

export function createTodoService({
  db,
  now = () => new Date().toISOString(),
  makeId = randomUUID,
  actionLog,
  // The owner's time zone: "today" for a repeating task's next date is a local day.
  tz = DEFAULT_TIME_ZONE,
  // Connectors that decide when their tasks are done: none. The GitHub task connector
  // (migration 011) and the sheet sync (012) were retired, so a GitHub issue link is
  // only a link and a task still carrying a sheet link completes here like any other.
  // The rules for an owning connector stay (its tests pass a stand-in).
  completionOwners = [],
  // Connectors that still sync, so their queued writes and state say something about a
  // task: none. Leftovers of a retired one must not keep a task "pending" for ever.
  // (An empty `IN ()` is valid SQLite, so the queries below still run.)
  syncingConnectors = [],
  // Whether a chat project or folder exists, for a task being filed under it. Left
  // out (the gateway, tests), any well-formed id is taken.
  folderExists = null,
}: {
  db?: any;
  now?: () => string;
  makeId?: () => string;
  actionLog?: { record: (entry: any) => unknown };
  tz?: string;
  completionOwners?: string[];
  syncingConnectors?: string[];
  folderExists?: ((id: string) => boolean) | null;
} = {}) {
  const COMPLETION_OWNERS = new Set(completionOwners);
  const SYNCING_CONNECTORS = [...syncingConnectors];
  if (!db) throw new Error('createTodoService requires db');
  if (typeof now !== 'function') throw new Error('createTodoService requires now to be a function');
  if (typeof makeId !== 'function') throw new Error('createTodoService requires makeId to be a function');
  if (!actionLog || typeof actionLog.record !== 'function') {
    throw new Error('createTodoService requires an actionLog with record()');
  }

  const getTodoRow = db.prepare('SELECT * FROM todos WHERE id = ?');

  function currentTimestamp() {
    return timestamp(now(), 'now', { nullable: false });
  }

  function notFound(id) {
    return domainError('TODO_NOT_FOUND', `Todo ${id} was not found.`, {
      status: 404,
      details: { id },
    });
  }

  function requireRow(id) {
    const row = getTodoRow.get(id);
    if (!row) throw notFound(id);
    return row;
  }

  // A linked T3 Code thread is an external_links row too, but only a pointer: it is
  // served as the task's `t3Threads`, never in `externalLinks`, whose first entry
  // older clients read as the task's source.
  function linkRowsFor(id) {
    return db.prepare(`
      SELECT * FROM external_links WHERE todo_id = ? ORDER BY connector, id
    `).all(id).map(link => ({
      id: link.id,
      connector: link.connector,
      externalId: link.external_id,
      externalUrl: link.external_url,
      sourceStatus: link.source_status,
      sourceSnapshot: observationMetadata(link.source_snapshot).sourceSnapshot,
      lastSyncSnapshot: jsonFromStorage(link.last_sync_snapshot),
      initialStatusSeeded: Boolean(link.initial_status_seeded),
      lastObservedAt: link.last_observed_at,
      lastSyncedAt: link.last_synced_at,
      missingAt: link.missing_at,
      createdAt: link.created_at,
      updatedAt: link.updated_at,
    }));
  }

  function t3ThreadsOf(rows) {
    return rows
      .filter(link => link.connector === T3_CONNECTOR)
      .map(t3ThreadFromLink)
      .filter(Boolean)
      .sort((a, b) => a.linkedAt.localeCompare(b.linkedAt) || a.id.localeCompare(b.id));
  }

  function syncStateFor(id, allLinks) {
    const links = allLinks.filter(link => SYNCING_CONNECTORS.includes(link.connector));
    const outbox = db.prepare(`
      SELECT status, COUNT(*) AS count, MAX(last_error) AS last_error
      FROM sync_outbox
      WHERE todo_id = ? AND status <> 'completed'
        AND connector IN (${SYNCING_CONNECTORS.map(() => '?').join(', ')})
      GROUP BY status
    `).all(id, ...SYNCING_CONNECTORS);
    const counts = Object.fromEntries(outbox.map(row => [row.status, Number(row.count)]));
    const pending = (counts.pending ?? 0) + (counts.leased ?? 0) + (counts.retry ?? 0);
    const conflicts = counts.conflict ?? 0;
    const exhausted = counts.exhausted ?? 0;
    const missing = links.some(link => link.missingAt != null);
    const connectors = [...new Set(links.map(link => link.connector))];
    const connectorRows = connectors.length === 0 ? [] : db.prepare(`
      SELECT connector, last_success_at, last_error
      FROM connector_state
      WHERE connector IN (${connectors.map(() => '?').join(', ')})
    `).all(...connectors);
    const lastError = connectorRows.find(row => row.last_error)?.last_error
      ?? outbox.find(row => row.status === 'exhausted')?.last_error
      ?? null;
    const lastSuccessAt = maxTimestamp([
      ...links.map(link => link.lastSyncedAt),
      ...connectorRows.map(row => row.last_success_at),
    ]);
    let syncStatus = 'idle';
    if (conflicts > 0) syncStatus = 'conflict';
    else if (missing) syncStatus = 'missing';
    else if (pending > 0) syncStatus = 'pending';
    else if (exhausted > 0) syncStatus = 'error';
    else if (lastError) syncStatus = 'error';
    else if (lastSuccessAt) syncStatus = 'synced';
    return { status: syncStatus, pending, conflicts, exhausted, missing, lastSuccessAt, lastError };
  }

  function dtoFromRow(row) {
    const rows = linkRowsFor(row.id);
    const links = rows.filter(link => link.connector !== T3_CONNECTOR);
    const tags = db.prepare(`
      SELECT tags.id, tags.name
      FROM tags JOIN todo_tags ON todo_tags.tag_id = tags.id
      WHERE todo_tags.todo_id = ? ORDER BY tags.name, tags.id
    `).all(row.id);
    const notes = db.prepare(`
      SELECT id, body, created_at FROM todo_notes
      WHERE todo_id = ? ORDER BY created_at, id
    `).all(row.id).map(note => ({
      id: note.id,
      body: note.body,
      createdAt: note.created_at,
    }));
    const relations = db.prepare(`
      SELECT todos.id, todos.title, todos.status, todos.area, todos.venture_tag
      FROM todo_relations
      JOIN todos ON todos.id = CASE
        WHEN todo_relations.left_todo_id = ? THEN todo_relations.right_todo_id
        ELSE todo_relations.left_todo_id
      END
      WHERE todo_relations.left_todo_id = ? OR todo_relations.right_todo_id = ?
      ORDER BY todos.id
    `).all(row.id, row.id, row.id).map(relation => ({
      id: relation.id,
      title: relation.title,
      status: storedStatus(relation.status),
      area: relation.area,
      ventureTag: relation.venture_tag,
    }));
    // Reverse side of the Lists relationship. It is intentionally only a pointer:
    // list items and task completion remain independent state machines.
    const lists = db.prepare(`
      SELECT lists.id, lists.title
      FROM list_todos JOIN lists ON lists.id = list_todos.list_id
      WHERE list_todos.todo_id = ? ORDER BY lists.position, lists.id
    `).all(row.id).map((list) => ({ id: list.id, title: list.title }));
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      area: row.area,
      ventureTag: row.venture_tag,
      folderId: row.folder_id ?? null,
      // The task this one is a sub-task of, or null. One level: a parent has no parent.
      parentId: row.parent_id ?? null,
      // A parent's sub-tasks, counted (binned ones left out, archived ones in), or null when it has none.
      subtasks: subtaskCounts(row.id),
      status: storedStatus(row.status),
      priority: row.priority,
      dueDate: row.due_date,
      dueWhen: row.due_when ?? null,
      recurrence: row.recurrence,
      position: row.position,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      // Only a finished task has an outcome, and a row finished before outcomes
      // existed was finished the only way there was.
      outcome: row.status === 'done' ? (row.outcome ?? 'completed') : null,
      archivedAt: row.archived_at,
      deletedAt: row.deleted_at,
      tags,
      notes,
      relations,
      lists,
      externalLinks: links,
      // The task's GitHub issue, as a plain link: { connector, repo, number, url }.
      issueLink: issueLinkFor(links),
      // T3 Code threads working on it, oldest link first: { id, environmentId, threadId, title, appUrl, webUrl, linkedAt }.
      t3Threads: t3ThreadsOf(rows),
      syncState: syncStateFor(row.id, links),
    };
  }

  const countSubtasks = db.prepare(`
    SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'done') AS done
    FROM todos WHERE parent_id = ? AND deleted_at IS NULL
  `);
  function subtaskCounts(id) {
    const row = countSubtasks.get(id);
    return row && Number(row.total) > 0 ? { total: Number(row.total), done: Number(row.done) } : null;
  }

  const firstSubtask = db.prepare('SELECT id FROM todos WHERE parent_id = ? AND deleted_at IS NULL LIMIT 1');
  const hasSubtasks = id => Boolean(firstSubtask.get(id));
  const subtaskIds = db.prepare('SELECT id FROM todos WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position, created_at, id');
  // Binned parts count too: one restored later keeps its place.
  const lastPosition = db.prepare('SELECT MAX(position) AS position FROM todos WHERE parent_id = ?');
  /** Where a new sub-task goes: after its parent's others (lists break a position tie by id, which is random). */
  const nextSubtaskPosition = parentId => (lastPosition.get(parentId)?.position ?? -1) + 1;

  /** A parent's sub-tasks out of the bin, archived ones included, in list order. */
  function subtasks(parentId) {
    return subtaskIds.all(parentId).map(row => get(row.id));
  }

  /**
   * An open sub-task under a finished or archived parent brings the parent back: a
   * parent is done only when its parts are, and a part on the list needs its parent there.
   */
  function reviveParent(parentId, at) {
    const parent = parentId ? getTodoRow.get(parentId) : null;
    if (!parent || parent.deleted_at || (parent.status !== 'done' && !parent.archived_at)) return;
    db.prepare(`
      UPDATE todos SET status = 'todo', completed_at = NULL, outcome = NULL, archived_at = NULL, updated_at = ?
      WHERE id = ?
    `).run(at, parentId);
    // Out of the archive, it brings back the parts that went there with it.
    if (parent.archived_at) {
      db.prepare('UPDATE todos SET archived_at = NULL, updated_at = ? WHERE parent_id = ? AND archived_at = ?')
        .run(at, parentId, parent.archived_at);
    }
  }

  /**
   * The row a task may be filed under, or null for none. One level deep: the parent is
   * a task that is not in the bin and not a sub-task itself, and a task with sub-tasks
   * of its own cannot become one.
   */
  function checkParent(parentId, selfId = null) {
    if (!parentId) return null;
    if (parentId === selfId) throw domainError('INVALID_PARENT', 'A task cannot be its own sub-task.', { details: { parentId } });
    const parent = getTodoRow.get(parentId);
    if (!parent || parent.deleted_at) {
      throw domainError('UNKNOWN_PARENT', 'There is no task with that id to put it under.', { details: { parentId } });
    }
    if (parent.parent_id) {
      throw domainError('SUBTASK_DEPTH', 'That task is a sub-task itself; sub-tasks go one level deep.', { details: { parentId } });
    }
    if (selfId && hasSubtasks(selfId)) {
      throw domainError('SUBTASK_DEPTH', 'This task has sub-tasks of its own, so it cannot be a sub-task.', { details: { parentId } });
    }
    return parent;
  }

  function issueLinkFor(links) {
    for (const link of links) {
      if (link.connector !== ISSUE_LINK_CONNECTOR) continue;
      const parsed = issueLinkFromUrl(link.externalUrl);
      if (parsed) return parsed;
    }
    return null;
  }

  function get(id) {
    const row = getTodoRow.get(requiredString(id, 'id'));
    return row ? dtoFromRow(row) : null;
  }

  function requireTodo(id) {
    return dtoFromRow(requireRow(requiredString(id, 'id')));
  }

  function list(query: Record<string, any> = {}) {
    const where = [];
    const parameters = [];
    const deletedOnly = query.deleted === true || query.includeDeleted === true;
    if (deletedOnly) {
      where.push('todos.deleted_at IS NOT NULL');
    } else {
      where.push('todos.deleted_at IS NULL');
    }
    if (query.archived === true) {
      where.push('todos.archived_at IS NOT NULL');
    } else if (query.archived === false || (!query.includeArchived && !deletedOnly)) {
      where.push('todos.archived_at IS NULL');
    }
    if (query.status !== undefined && query.status !== null && query.status !== '') {
      // `doing` reads as open; a status that never existed is refused, not matched to nothing.
      where.push('todos.status = ?');
      parameters.push(status(query.status));
    }
    for (const [field, column] of [
      ['area', 'area'],
      ['ventureTag', 'venture_tag'],
      ['outcome', 'outcome'],
      ['priority', 'priority'],
    ]) {
      if (query[field] !== undefined && query[field] !== null && query[field] !== '') {
        where.push(`todos.${column} = ?`);
        parameters.push(query[field]);
      }
    }
    if (query.folderId !== undefined && query.folderId !== null && query.folderId !== '') {
      if (query.folderId === 'none') where.push('todos.folder_id IS NULL');
      else {
        where.push('todos.folder_id = ?');
        parameters.push(folderId(query.folderId));
      }
    }
    if (query.source) {
      where.push('EXISTS (SELECT 1 FROM external_links el WHERE el.todo_id = todos.id AND el.connector = ?)');
      parameters.push(query.source);
    }
    if (query.due !== undefined && query.due !== null && query.due !== '') {
      where.push('todos.due_date = ?');
      parameters.push(date(query.due, 'due'));
    }
    const search = optionalString(query.search ?? query.text, 'search');
    if (search) {
      where.push(`(
        lower(todos.title) LIKE lower(?) OR
        lower(todos.description) LIKE lower(?) OR
        EXISTS (
          SELECT 1 FROM todo_notes n
          WHERE n.todo_id = todos.id AND lower(n.body) LIKE lower(?)
        ) OR
        EXISTS (
          SELECT 1 FROM tags t JOIN todo_tags tt ON tt.tag_id = t.id
          WHERE tt.todo_id = todos.id AND lower(t.name) LIKE lower(?)
        ) OR
        EXISTS (
          SELECT 1 FROM external_links el
          WHERE el.todo_id = todos.id AND CASE
            -- A T3 Code thread is found by its title only: its ids, link and JSON keys
            -- would match "thread" on every task that has one.
            WHEN el.connector = '${T3_CONNECTOR}' THEN json_valid(el.source_snapshot)
              AND lower(COALESCE(json_extract(el.source_snapshot, '$.title'), '')) LIKE lower(?)
            ELSE (
              lower(el.external_id) LIKE lower(?) OR
              lower(el.connector || '#' || el.external_id) LIKE lower(?) OR
              lower(COALESCE(el.external_url, '')) LIKE lower(?) OR
              lower(COALESCE(el.source_snapshot, '')) LIKE lower(?)
            )
          END
        )
      )`);
      const pattern = `%${search}%`;
      const githubReference = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(search);
      const githubUrlPattern = githubReference
        ? `%github.com/${githubReference[1]}/issues/${githubReference[2]}%`
        : pattern;
      parameters.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, githubUrlPattern, pattern);
    }
    const orderBy = {
      manual: `CASE todos.status WHEN 'done' THEN 1 ELSE 0 END,
        todos.position, todos.id`,
      priority: `todos.priority DESC, todos.position, todos.id`,
      due: `todos.due_date IS NULL, todos.due_date, ${DUE_WHEN_ORDER_SQL}, todos.position, todos.id`,
      title: `lower(todos.title), todos.position, todos.id`,
    }[query.sort ?? 'manual'];
    if (!orderBy) {
      throw domainError('INVALID_SORT', 'sort must be manual, priority, due, or title.', {
        details: { sort: query.sort },
      });
    }
    return db.prepare(`
      SELECT todos.* FROM todos
      WHERE ${where.join(' AND ')}
      ORDER BY ${orderBy}
    `).all(...parameters).map(dtoFromRow);
  }

  function audit(action, target, context, summary, result) {
    const entry = {
      action,
      actor: context?.actor ?? 'unknown',
      ...(context?.channel ? { channel: context.channel } : {}),
      target,
      status: 'ok',
      summary,
      why: context?.reason ?? context?.why ?? summary,
      detail: { result },
      correlationId: context?.correlationId ?? randomUUID(),
    };
    actionLog.record(entry);
  }

  /** `changed` says whether the run did anything; housekeeping that did not writes no audit line. */
  function mutate({ action, target, context, summary, result, changed = null as ((value: any) => boolean) | null }, fn) {
    const value = withTodoTransaction(db, fn);
    if (changed && !changed(value)) return value;
    audit(
      action,
      target,
      context,
      typeof summary === 'function' ? summary(value) : summary,
      result,
    );
    return value;
  }

  /** Returns whether a row was written; a roll that already happened writes none. */
  function insertTodo(input, timestamps, { rolledFrom = null }: Record<string, any> = {}) {
    return db.prepare(`
      INSERT INTO todos (
        id, title, description, area, venture_tag, folder_id, parent_id, status, priority, due_date,
        due_when, recurrence, snoozed_until, position, created_at, updated_at, completed_at,
        archived_at, deleted_at, rolled_from
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (rolled_from) WHERE rolled_from IS NOT NULL DO NOTHING
    `).run(
      timestamps.id,
      input.title,
      input.description,
      input.area,
      input.ventureTag,
      input.folderId ?? null,
      input.parentId ?? null,
      input.status,
      input.priority,
      input.dueDate,
      input.dueWhen ?? null,
      input.recurrence,
      null, // snoozed_until: snoozing was removed; the column stays, unread.
      input.position,
      timestamps.createdAt,
      timestamps.updatedAt,
      timestamps.completedAt,
      timestamps.archivedAt,
      timestamps.deletedAt,
      rolledFrom,
    ).changes > 0;
  }

  function assertFolderExists(id, current = null) {
    if (!id || id === current || typeof folderExists !== 'function') return;
    if (!folderExists(id)) {
      throw domainError('UNKNOWN_FOLDER', 'There is no chat project or folder with that id.', {
        status: 400,
        details: { folderId: id },
      });
    }
  }

  function create(input: Record<string, any> = {}, context?) {
    assertNoSnooze(input.snoozedUntil);
    const normalized = normalizedTodo(input, {}, ventureTagNames());
    if (!normalized.parentId) assertFolderExists(normalized.folderId);
    const tags = normalizedTags(input.tags) ?? [];
    const at = currentTimestamp();
    const id = requiredString(makeId(), 'id');
    const completedAt = normalized.status === 'done' ? at : null;
    return mutate({
      action: 'todo.create',
      target: id,
      context,
      summary: `Created todo "${normalized.title}"`,
      result: 'created',
    }, () => {
      // A sub-task is filed where its parent is, whatever folder came with it. Checked
      // inside the write, so the parent cannot change between the check and the insert.
      const parent = checkParent(normalized.parentId);
      if (parent) normalized.folderId = parent.folder_id ?? null;
      if (parent && !Object.hasOwn(input, 'position')) normalized.position = nextSubtaskPosition(parent.id);
      insertTodo(normalized, {
        id,
        createdAt: at,
        updatedAt: at,
        completedAt,
        archivedAt: null,
        deletedAt: null,
      });
      for (const tag of tags) addTagToTodo(id, tag, at);
      if (parent && !completedAt) reviveParent(parent.id, at);
      return get(id);
    });
  }

  /**
   * Something that came out of a task, added as a sub-task beside it: under the task's
   * parent when it has one, under the task itself when it already has sub-tasks, and
   * otherwise the task is wrapped first: a parent is made above it (`parentTitle`, else
   * its own title, which the bridge may rename) and it becomes the parent's first
   * sub-task. `completeOriginal` checks the task off too (never the parent). One write,
   * one audit line. Returns { parent, original, task, wrapped }.
   */
  function followUp(id, input: Record<string, any> = {}, context?) {
    const original = requireTodo(id);
    if (original.deletedAt) throw notFound(id);
    if (!input || Array.isArray(input) || typeof input !== 'object') {
      throw domainError('INVALID_TODO_INPUT', 'A follow-up must be an object.');
    }
    assertNoSnooze(input.snoozedUntil);
    const { parentTitle: rawParentTitle, completeOriginal, parentId: _ignored, folderId: _folder, ...fields } = input;
    const next = normalizedTodo({ ...fields, status: 'todo' }, {}, ventureTagNames());
    const parentTitle = rawParentTitle == null || rawParentTitle === '' ? null : requiredString(rawParentTitle, 'parentTitle');
    const tags = normalizedTags(fields.tags) ?? [];
    const at = currentTimestamp();
    return mutate({
      action: 'todo.follow-up',
      target: id,
      context,
      summary: result => `${result.wrapped
        ? `Put "${original.title}" under a new task "${result.parent.title}" and added "${result.task.title}" beside it`
        : `Added "${result.task.title}" under "${result.parent.title}"`}${result.completed ? `, and checked off "${original.title}"` : ''}`,
      result: 'created',
    }, () => {
      const row = getTodoRow.get(id);
      if (!row || row.deleted_at) throw notFound(id);
      const current = getTodoRow.get(row.parent_id ?? '');
      let parentId = current && !current.deleted_at ? current.id : null;
      let wrapped = false;
      if (!parentId && hasSubtasks(id)) parentId = id;
      if (!parentId) {
        wrapped = true;
        parentId = requiredString(makeId(), 'id');
        insertTodo({
          title: parentTitle ?? original.title,
          description: '',
          area: original.area,
          ventureTag: original.ventureTag,
          folderId: original.folderId ?? null,
          parentId: null,
          status: 'todo',
          priority: 1,
          dueDate: null,
          dueWhen: null,
          recurrence: null,
          position: original.position,
        }, { id: parentId, createdAt: at, updatedAt: at, completedAt: null, archivedAt: null, deletedAt: null });
        db.prepare('UPDATE todos SET parent_id = ?, updated_at = ? WHERE id = ?').run(parentId, at, id);
      }
      const parent = getTodoRow.get(parentId);
      const taskId = requiredString(makeId(), 'id');
      // Listed after the parts already there, the task it came out of included.
      const position = Object.hasOwn(fields, 'position') ? next.position : nextSubtaskPosition(parentId);
      insertTodo({ ...next, position, folderId: parent.folder_id ?? null, parentId }, {
        id: taskId, createdAt: at, updatedAt: at, completedAt: null, archivedAt: null, deletedAt: null,
      });
      for (const tag of tags) addTagToTodo(taskId, tag, at);
      reviveParent(parentId, at);
      const completed = completeOriginal === true && row.status !== 'done' && id !== parentId;
      if (completed) applyStatusChange(get(id), 'done', at, 'completed');
      return { parent: get(parentId), original: get(id), task: get(taskId), wrapped, completed };
    });
  }

  function ensureTag(rawName, createdAt) {
    const name = requiredString(rawName, 'tag');
    let tag = db.prepare('SELECT id, name FROM tags WHERE name = ? COLLATE NOCASE').get(name);
    if (!tag) {
      const id = requiredString(makeId(), 'tag id');
      db.prepare('INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)').run(id, name, createdAt);
      tag = { id, name };
    }
    return tag;
  }

  function addTagToTodo(todoId, rawName, createdAt) {
    const tag = ensureTag(rawName, createdAt);
    db.prepare(`
      INSERT OR IGNORE INTO todo_tags (todo_id, tag_id, created_at) VALUES (?, ?, ?)
    `).run(todoId, tag.id, createdAt);
    return tag;
  }

  function removeTagFromTodo(todoId, rawName) {
    const name = requiredString(rawName, 'tag');
    db.prepare(`
      DELETE FROM todo_tags
      WHERE todo_id = ? AND tag_id IN (SELECT id FROM tags WHERE name = ? COLLATE NOCASE)
    `).run(todoId, name);
  }

  function replaceTodoTags(todoId, tags, createdAt) {
    db.prepare('DELETE FROM todo_tags WHERE todo_id = ?').run(todoId);
    for (const tag of tags) addTagToTodo(todoId, tag, createdAt);
  }

  function addImportedCollections(todoId, input, createdAt) {
    if (Array.isArray(input.tags)) {
      for (const rawName of input.tags) addTagToTodo(todoId, rawName, createdAt);
    }
    if (Array.isArray(input.notes)) {
      for (const rawNote of input.notes) {
        const note = typeof rawNote === 'string' ? { body: rawNote } : rawNote;
        const body = requiredString(note?.body, 'note body');
        const noteAt = timestamp(note?.createdAt ?? createdAt, 'note.createdAt', { nullable: false });
        db.prepare(`
          INSERT INTO todo_notes (id, todo_id, body, created_at) VALUES (?, ?, ?, ?)
        `).run(requiredString(note?.id ?? makeId(), 'note id'), todoId, body, noteAt);
      }
    }
  }

  function importRecord(input: Record<string, any> = {}, importMeta: Record<string, any> = {}, context?) {
    const source = requiredString(importMeta.source, 'importMeta.source');
    const externalId = requiredString(importMeta.externalId, 'importMeta.externalId');
    let inserted = false;
    const todo = withTodoTransaction(db, () => {
      const existing = db.prepare(`
        SELECT todo_id FROM todo_import_keys WHERE source = ? AND external_id = ?
      `).get(source, externalId);
      if (existing) return get(existing.todo_id);

      const normalized = normalizedTodo(input);
      checkParent(normalized.parentId);
      const fallbackAt = currentTimestamp();
      const createdAt = timestamp(input.createdAt ?? fallbackAt, 'createdAt', { nullable: false });
      const updatedAt = timestamp(input.updatedAt ?? createdAt, 'updatedAt', { nullable: false });
      const completedAt = normalized.status === 'done'
        ? timestamp(input.completedAt ?? updatedAt, 'completedAt', { nullable: false })
        : null;
      const archivedAt = input.archived === true && input.archivedAt == null
        ? updatedAt
        : timestamp(input.archivedAt ?? null, 'archivedAt');
      const id = requiredString(input.id ?? makeId(), 'id');
      insertTodo(normalized, {
        id,
        createdAt,
        updatedAt,
        completedAt,
        archivedAt,
        deletedAt: timestamp(input.deletedAt ?? null, 'deletedAt'),
      });
      addImportedCollections(id, input, createdAt);
      db.prepare(`
        INSERT INTO todo_import_keys (source, external_id, todo_id, source_snapshot, imported_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(source, externalId, id, jsonForStorage(importMeta.sourceSnapshot), currentTimestamp());
      inserted = true;
      return get(id);
    });
    if (inserted) {
      audit(
        'todo.import',
        todo.id,
        context,
        `Imported todo "${todo.title}" from ${source}`,
        'imported',
      );
    }
    return todo;
  }

  function validateUpdate(id, patch: Record<string, any> = {}) {
    requireRow(id);
    if (!patch || Array.isArray(patch) || typeof patch !== 'object') {
      throw domainError('INVALID_PATCH', 'Todo patch must be an object.');
    }
    const unknown = Object.keys(patch).filter(key => !UPDATE_FIELDS.has(key));
    if (unknown.length) {
      throw domainError('UNKNOWN_PATCH_FIELD', `Unknown todo patch field: ${unknown.join(', ')}.`, {
        details: { fields: unknown },
      });
    }
    assertNoSnooze(patch.snoozedUntil);
    const before = requireTodo(id);
    const normalized = normalizedTodo(patch, before, ventureTagNames());
    // A sub-task is filed with its parent: put under one, it moves to the parent's
    // folder; moved on its own, it is refused (move the parent, and its sub-tasks go too).
    const parent = Object.hasOwn(patch, 'parentId')
      ? checkParent(normalized.parentId, id)
      : (normalized.parentId ? getTodoRow.get(normalized.parentId) : null);
    if (parent && !parent.deleted_at) {
      const home = parent.folder_id ?? null;
      if (!Object.hasOwn(patch, 'parentId') && Object.hasOwn(patch, 'folderId') && normalized.folderId !== home) {
        throw domainError('SUBTASK_FOLDER', 'A sub-task is filed with its parent: move the parent, and its sub-tasks go with it.', {
          details: { folderId: normalized.folderId, parentId: normalized.parentId },
        });
      }
      normalized.folderId = home;
    } else {
      assertFolderExists(normalized.folderId, before.folderId);
    }
    const tags = normalizedTags(patch.tags);
    return { before, normalized, tags };
  }

  function update(id, patch: Record<string, any> = {}, context?) {
    const at = currentTimestamp();
    return mutate({
      action: 'todo.update',
      target: id,
      context,
      summary: todo => `Updated todo "${todo.title}"`,
      result: 'updated',
    }, () => {
      // Inside the write, so the parent it names cannot change between the check and the save.
      const { before, normalized, tags } = validateUpdate(id, patch);
      db.prepare(`
        UPDATE todos SET
          title = ?, description = ?, area = ?, venture_tag = ?, folder_id = ?, parent_id = ?, priority = ?,
          due_date = ?, due_when = ?, recurrence = ?, position = ?, updated_at = ?
        WHERE id = ?
      `).run(
        normalized.title,
        normalized.description,
        normalized.area,
        normalized.ventureTag,
        normalized.folderId,
        normalized.parentId,
        normalized.priority,
        normalized.dueDate,
        normalized.dueWhen,
        normalized.recurrence,
        normalized.position,
        at,
        id,
      );
      if (tags !== undefined) replaceTodoTags(id, tags, at);
      // A parent's sub-tasks are filed with it.
      db.prepare(`
        UPDATE todos SET folder_id = ?, updated_at = ?
        WHERE parent_id = ? AND folder_id IS NOT ?
      `).run(normalized.folderId, at, id, normalized.folderId);
      if (normalized.parentId && normalized.parentId !== before.parentId && before.status !== 'done' && !before.archivedAt) {
        reviveParent(normalized.parentId, at);
      }
      return get(id);
    });
  }

  function completionOwner(todo) {
    return todo.externalLinks.find(link => COMPLETION_OWNERS.has(link.connector)) ?? null;
  }

  function assertCanChangeCompletion(todo, nextStatus) {
    const owner = completionOwner(todo);
    if (!owner || (todo.status !== 'done' && nextStatus !== 'done')) return;
    throw domainError(
      'SOURCE_OWNS_COMPLETION',
      'Complete this task where it came from.',
      { status: 409, details: { source: owner.connector, url: owner.externalUrl } },
    );
  }

  function applyStatusChange(todo, nextStatus, at, outcome, { roll = true }: Record<string, any> = {}) {
    const done = nextStatus === 'done';
    db.prepare(`
      UPDATE todos SET status = ?, completed_at = ?, outcome = ?, updated_at = ? WHERE id = ?
    `).run(
      nextStatus,
      done ? (todo.completedAt ?? at) : null,
      // Reopening clears the outcome: a task back on the board has not ended yet.
      done ? (outcome ?? todo.outcome ?? 'completed') : null,
      at,
      todo.id,
    );
    if (done && todo.status !== 'done') {
      // Finishing a parent finishes what is still open under it, the same way. A
      // repeating sub-task does not roll: the work it belonged to is over.
      const open = db.prepare(`
        SELECT id FROM todos WHERE parent_id = ? AND status != 'done' AND deleted_at IS NULL ORDER BY id
      `).all(todo.id);
      for (const child of open) applyStatusChange(get(child.id), 'done', at, outcome ?? todo.outcome ?? 'completed', { roll: false });
    }
    if (!done && todo.status === 'done' && !todo.parentId && todo.completedAt) {
      // Reopening a parent brings back the parts that were finished with it (the same
      // moment), not one checked off on its own before.
      db.prepare(`
        UPDATE todos SET status = 'todo', completed_at = NULL, outcome = NULL, updated_at = ?
        WHERE parent_id = ? AND status = 'done' AND completed_at = ? AND deleted_at IS NULL
      `).run(at, todo.id, todo.completedAt);
    }
    if (!done && todo.status === 'done' && todo.parentId && !todo.archivedAt && !todo.deletedAt) {
      // A sub-task back on the list brings its finished parent back with it, or it would stand alone.
      reviveParent(todo.parentId, at);
    }
    if (!roll) return;
    // Abandoning a repeating task ends the series. Rolling the next occurrence would
    // put back exactly the thing just declared not worth doing.
    if (done && (outcome ?? todo.outcome) === 'not_doing') return;
    if (
      nextStatus !== 'done' ||
      todo.status === 'done' ||
      !todo.recurrence ||
      !todo.dueDate ||
      completionOwner(todo)
    ) return;

    // The next date is the first one after today, so a task finished late does not
    // come back already overdue. A task rolls once: `rolled_from` is unique, so
    // completing it again after a reopen finds its next occurrence already there.
    const nextId = requiredString(makeId(), 'id');
    const inserted = insertTodo({
      title: todo.title,
      description: todo.description,
      area: todo.area,
      ventureTag: todo.ventureTag,
      folderId: todo.folderId,
      parentId: todo.parentId ?? null,
      status: 'todo',
      priority: todo.priority,
      dueDate: nextOccurrence({
        dueDate: todo.dueDate,
        recurrence: todo.recurrence,
        after: todayKey(Date.parse(at), tz),
      }),
      dueWhen: todo.dueWhen ?? null,
      recurrence: todo.recurrence,
      position: todo.position,
    }, {
      id: nextId,
      createdAt: at,
      updatedAt: at,
      completedAt: null,
      archivedAt: null,
      deletedAt: null,
    }, { rolledFrom: todo.id });
    if (!inserted) return;
    db.prepare(`
      INSERT INTO todo_tags (todo_id, tag_id, created_at)
      SELECT ?, tag_id, ? FROM todo_tags WHERE todo_id = ?
    `).run(nextId, at, todo.id);
  }

  function move(id, nextStatus, context?, { outcome }: Record<string, any> = {}) {
    nextStatus = status(nextStatus);
    const ending = outcome === undefined ? undefined : completionOutcome(outcome);
    if (ending && nextStatus !== 'done') {
      throw domainError('INVALID_OUTCOME', 'Only a completed task has an outcome.');
    }
    const at = currentTimestamp();
    let todo;
    return mutate({
      action: 'todo.move',
      target: id,
      context,
      summary: () => ending === 'not_doing'
        ? `Marked todo "${todo.title}" as not doing`
        : `Moved todo "${todo.title}" to ${nextStatus}`,
      result: ending === 'not_doing' ? 'not_doing' : nextStatus,
    }, () => {
      todo = requireTodo(id);
      assertCanChangeCompletion(todo, nextStatus);
      applyStatusChange(todo, nextStatus, at, ending);
      return get(id);
    });
  }

  function complete(id, context?, options: Record<string, any> = {}) {
    return move(id, 'done', context, options);
  }

  /** Declare a task finished without it having been done. */
  function abandon(id, context?) {
    return move(id, 'done', context, { outcome: 'not_doing' });
  }

  function addNote(id, body, context?) {
    body = requiredString(body, 'note body');
    const noteId = requiredString(makeId(), 'note id');
    const at = currentTimestamp();
    let todo;
    return mutate({
      action: 'todo.note.add',
      target: id,
      context,
      summary: () => `Added note to todo "${todo.title}"`,
      result: 'noted',
    }, () => {
      todo = requireTodo(id);
      db.prepare('INSERT INTO todo_notes (id, todo_id, body, created_at) VALUES (?, ?, ?, ?)')
        .run(noteId, id, body, at);
      return { id: noteId, body, createdAt: at };
    });
  }

  function relationPair(leftId, rightId) {
    leftId = requiredString(leftId, 'leftId');
    rightId = requiredString(rightId, 'rightId');
    if (leftId === rightId) {
      throw domainError('TODO_RELATION_SELF', 'A todo cannot be related to itself.', {
        details: { id: leftId },
      });
    }
    return leftId < rightId ? [leftId, rightId] : [rightId, leftId];
  }

  function linkRelated(leftId, rightId, context?) {
    const pair = relationPair(leftId, rightId);
    const at = currentTimestamp();
    return mutate({
      action: 'todo.relation.link',
      target: pair.join(':'),
      context,
      summary: `Related todos ${pair[0]} and ${pair[1]}`,
      result: 'linked',
    }, () => {
      requireRow(pair[0]);
      requireRow(pair[1]);
      db.prepare(`
        INSERT OR IGNORE INTO todo_relations (left_todo_id, right_todo_id, created_at)
        VALUES (?, ?, ?)
      `).run(pair[0], pair[1], at);
      return get(leftId);
    });
  }

  function unlinkRelated(leftId, rightId, context?) {
    const pair = relationPair(leftId, rightId);
    return mutate({
      action: 'todo.relation.unlink',
      target: pair.join(':'),
      context,
      summary: `Unrelated todos ${pair[0]} and ${pair[1]}`,
      result: 'unlinked',
    }, () => {
      requireRow(pair[0]);
      requireRow(pair[1]);
      db.prepare('DELETE FROM todo_relations WHERE left_todo_id = ? AND right_todo_id = ?')
        .run(pair[0], pair[1]);
      return get(leftId);
    });
  }

  function reorder({ status: requestedStatus, orderedIds, context }: Record<string, any> = {}) {
    const expectedStatus = status(requestedStatus);
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      throw domainError('INVALID_REORDER', 'orderedIds must be a non-empty array.');
    }
    const ids = orderedIds.map(id => requiredString(id, 'orderedIds'));
    if (new Set(ids).size !== ids.length) {
      throw domainError('INVALID_REORDER', 'orderedIds cannot contain duplicates.');
    }
    const at = currentTimestamp();
    return mutate({
      action: 'todo.reorder',
      target: expectedStatus,
      context,
      summary: `Reordered ${ids.length} ${expectedStatus} todos`,
      result: 'reordered',
    }, () => {
      const todos = ids.map(requireTodo);
      const invalid = todos.find(todo => todo.status !== expectedStatus || todo.deletedAt || todo.archivedAt);
      if (invalid) {
        throw domainError('REORDER_STATUS_MISMATCH', `Todo ${invalid.id} is not an active ${expectedStatus} todo.`, {
          details: { id: invalid.id, status: invalid.status },
        });
      }
      const updatePosition = db.prepare('UPDATE todos SET position = ?, updated_at = ? WHERE id = ?');
      ids.forEach((id, index) => updatePosition.run(index, at, id));
      return ids.map(get);
    });
  }

  function normalizeBulk({ ids, operation, value }: Record<string, any> = {}) {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw domainError('INVALID_BULK', 'ids must be a non-empty array.');
    }
    const normalizedIds = ids.map(id => requiredString(id, 'ids'));
    if (new Set(normalizedIds).size !== normalizedIds.length) {
      throw domainError('INVALID_BULK', 'ids cannot contain duplicates.');
    }
    operation = requiredString(operation, 'operation');
    const allowed = new Set([
      'move', 'complete', 'notDoing', 'priority', 'archive', 'unarchive',
      'delete', 'softDelete', 'restore', 'addTag', 'removeTag',
    ]);
    if (operation === 'snooze') throw taskSnoozeRemoved();
    if (!allowed.has(operation)) {
      throw domainError('INVALID_BULK_OPERATION', `Unsupported bulk operation: ${operation}.`, {
        details: { operation },
      });
    }
    if (operation === 'move') value = status(value);
    if (operation === 'complete' || operation === 'notDoing') value = 'done';
    if (operation === 'priority') value = priority(value);
    if (operation === 'addTag' || operation === 'removeTag') value = requiredString(value, 'value');
    return { ids: normalizedIds, operation, value };
  }

  function bulk(input: Record<string, any> = {}) {
    const { ids, operation, value } = normalizeBulk(input);
    const at = currentTimestamp();
    return mutate({
      action: 'todo.bulk',
      target: `${ids.length} todos`,
      context: input.context,
      summary: `Applied ${operation} to ${ids.length} todos`,
      result: operation,
    }, () => {
      // Parents first, so a family moves as the single calls move it whatever order the ids
      // came in (a sub-task restored before its binned parent would be cut loose).
      const todos = ids.map(requireTodo).sort((a, b) => Number(Boolean(a.parentId)) - Number(Boolean(b.parentId)));
      if (operation === 'move' || operation === 'complete' || operation === 'notDoing') {
        for (const todo of todos) assertCanChangeCompletion(todo, value);
        const outcome = operation === 'notDoing' ? 'not_doing' : undefined;
        // Read each again: finishing a parent may already have finished one listed after it.
        for (const todo of todos) applyStatusChange(get(todo.id), value, at, outcome);
      } else if (operation === 'priority') {
        const statement = db.prepare('UPDATE todos SET priority = ?, updated_at = ? WHERE id = ?');
        for (const todo of todos) statement.run(value, at, todo.id);
      } else if (operation === 'archive' || operation === 'unarchive') {
        for (const todo of todos) applyLifecycle(todo.id, 'archived_at', operation === 'archive' ? at : null, at);
      } else if (operation === 'delete' || operation === 'softDelete' || operation === 'restore') {
        for (const todo of todos) applyLifecycle(todo.id, 'deleted_at', operation === 'restore' ? null : at, at);
      } else if (operation === 'addTag') {
        for (const todo of todos) addTagToTodo(todo.id, value, at);
      } else if (operation === 'removeTag') {
        for (const todo of todos) removeTagFromTodo(todo.id, value);
      }
      return ids.map(get);
    });
  }

  function lifecycle(id, column, value, action, verb, result, context?) {
    const todo = requireTodo(id);
    const at = currentTimestamp();
    return mutate({
      action,
      target: id,
      context,
      summary: `${verb} todo "${todo.title}"`,
      result,
    }, () => {
      applyLifecycle(id, column, value(at), at);
      return get(id);
    });
  }

  /** Puts a task in or out of the archive or the bin (`column`), with its family. Returns the parts it moved. */
  function applyLifecycle(id, column, value, at) {
    const row = getTodoRow.get(id);
    const was = row[column];
    // Archived or binned again, it keeps its first time, which its sub-tasks carry too.
    const next = value && was ? was : value;
    db.prepare(`UPDATE todos SET ${column} = ?, updated_at = ? WHERE id = ?`).run(next, at, id);
    // A parent's sub-tasks go to the archive or the bin with it, and come back with it:
    // only the ones that went with it (the same moment), not one put away on its own before.
    // A part already in the bin stays there, out of the archive, so restoring it brings it back.
    const binned = column === 'archived_at' ? ' AND deleted_at IS NULL' : '';
    let parts = 0;
    if (next) {
      parts = db.prepare(`UPDATE todos SET ${column} = ?, updated_at = ? WHERE parent_id = ? AND ${column} IS NULL${binned}`).run(next, at, id).changes;
    } else if (was) {
      parts = db.prepare(`UPDATE todos SET ${column} = NULL, updated_at = ? WHERE parent_id = ? AND ${column} = ?`).run(at, id, was).changes;
    }
    if (next) return parts;
    if (!row.parent_id) {
      // Back with a part that is open (reopened while put away), it is open too.
      const now = getTodoRow.get(id);
      if (now.status === 'done' && !now.archived_at && !now.deleted_at && db.prepare(`
        SELECT 1 FROM todos WHERE parent_id = ? AND status != 'done' AND archived_at IS NULL AND deleted_at IS NULL LIMIT 1
      `).get(id)) {
        db.prepare("UPDATE todos SET status = 'todo', completed_at = NULL, outcome = NULL, updated_at = ? WHERE id = ?").run(at, id);
      }
      return parts;
    }
    const parent = getTodoRow.get(row.parent_id);
    if (column === 'deleted_at' && (!parent || parent.deleted_at || parent.parent_id)) {
      // A sub-task taken out of the bin on its own, whose parent is gone or has become a
      // sub-task since, comes back as a task of its own.
      db.prepare('UPDATE todos SET parent_id = NULL WHERE id = ?').run(id);
    } else if (row.status !== 'done' && !getTodoRow.get(id).archived_at && !getTodoRow.get(id).deleted_at) {
      reviveParent(row.parent_id, at);
    }
    return parts;
  }

  const archive = (id, context?) => lifecycle(
    id, 'archived_at', at => at, 'todo.archive', 'Archived', 'archived', context,
  );
  const unarchive = (id, context?) => lifecycle(
    id, 'archived_at', () => null, 'todo.unarchive', 'Unarchived', 'unarchived', context,
  );
  const softDelete = (id, context?) => lifecycle(
    id, 'deleted_at', at => at, 'todo.delete', 'Deleted', 'deleted', context,
  );
  const restore = (id, context?) => lifecycle(
    id, 'deleted_at', () => null, 'todo.restore', 'Restored', 'restored', context,
  );

  function archiveCompleted({ olderThan, context }: Record<string, any> = {}) {
    const cutoff = timestamp(olderThan, 'olderThan', { nullable: false });
    const at = currentTimestamp();
    return mutate({
      action: 'todo.archive-completed',
      target: 'completed todos',
      context,
      summary: count => `Archived ${count} completed todo${count === 1 ? '' : 's'}`,
      result: 'archived',
      changed: count => count > 0,
    }, () => {
      const ids = db.prepare(`
        SELECT id FROM todos
        WHERE status = 'done' AND completed_at IS NOT NULL AND completed_at < ?
          AND archived_at IS NULL AND deleted_at IS NULL
          -- A finished sub-task stays beside its parent while the parent is on the list, and
          -- goes to the archive with it, at the same moment, so unarchiving it brings it back.
          AND NOT EXISTS (
            SELECT 1 FROM todos parent WHERE parent.id = todos.parent_id
              AND parent.deleted_at IS NULL AND parent.archived_at IS NULL
          )
        ORDER BY id
      `).all(cutoff).map(row => row.id);
      // Each row, and the parts that went with it.
      return ids.reduce((count, id) => count + 1 + applyLifecycle(id, 'archived_at', at, at), 0);
    });
  }

  /** The configured venture tags, in display order: [{ name, color }]. */
  function listVentureTags() {
    const row = db.prepare('SELECT value_json FROM todo_preferences WHERE key = ?').get(VENTURE_TAGS_KEY);
    const parsed = row ? jsonFromStorage(row.value_json) : [];
    return (Array.isArray(parsed) ? parsed : [])
      .filter(tag => tag && typeof tag.name === 'string' && tag.name.trim())
      .map(tag => ({ name: tag.name.trim(), color: COLOR_RE.test(tag.color ?? '') ? tag.color : null }));
  }

  function ventureTagNames() {
    return listVentureTags().map(tag => tag.name);
  }

  /**
   * Replace the venture tag list. Each entry is { name, color?, previousName? };
   * `previousName` renames a tag and every task carrying it. A tag left out is
   * removed, which is refused while any task (not in the recycle bin) still uses it.
   */
  function saveVentureTags(input, context?) {
    if (!Array.isArray(input)) throw domainError('INVALID_VENTURE_TAGS', 'Venture tags must be an array.');
    const current = ventureTagNames();
    const next = input.map((entry, index) => {
      const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
      if (!name || name.length > MAX_VENTURE_TAG_LENGTH) {
        throw domainError('INVALID_VENTURE_TAGS', `Tag ${index + 1} needs a name of 1-${MAX_VENTURE_TAG_LENGTH} characters.`);
      }
      if (entry.color != null && entry.color !== '' && !COLOR_RE.test(entry.color)) {
        throw domainError('INVALID_VENTURE_TAGS', `Tag "${name}" has an invalid color; use #rrggbb.`);
      }
      const previousName = typeof entry.previousName === 'string' && current.includes(entry.previousName)
        ? entry.previousName : null;
      return { name, color: entry.color || null, previousName };
    });
    const lower = next.map(tag => tag.name.toLowerCase());
    if (new Set(lower).size !== lower.length) {
      throw domainError('INVALID_VENTURE_TAGS', 'Venture tag names must be unique.');
    }
    const sources = next.map(tag => tag.previousName).filter(Boolean);
    if (new Set(sources).size !== sources.length) {
      throw domainError('INVALID_VENTURE_TAGS', 'A tag can only be renamed to one new name.');
    }
    const kept = new Set(next.map(tag => tag.previousName ?? tag.name));
    const removed = current.filter(name => !kept.has(name));
    const at = currentTimestamp();
    return mutate({
      action: 'todo.venture_tags.update',
      target: 'todo-venture-tags',
      context,
      summary: 'Updated venture tags',
      result: 'updated',
    }, () => {
      for (const name of removed) {
        const { n } = db.prepare(
          'SELECT count(*) AS n FROM todos WHERE venture_tag = ? AND deleted_at IS NULL',
        ).get(name);
        if (n > 0) {
          throw domainError('VENTURE_TAG_IN_USE', `${n} task(s) still use "${name}". Rename it, or move those tasks first.`, {
            status: 409, details: { name, count: n },
          });
        }
      }
      // Every rename is applied against the tags the tasks had BEFORE this save,
      // in one statement. Renaming one at a time would chain: a swap (A->B, B->A)
      // would put everything on A, and A->B with B->C would carry A's tasks to C.
      const renames = next.filter(tag => tag.previousName && tag.previousName !== tag.name);
      if (renames.length) {
        const cases = renames.map(() => 'WHEN ? THEN ?').join(' ');
        db.prepare(`
          UPDATE todos SET venture_tag = CASE venture_tag ${cases} END, updated_at = ?
          WHERE venture_tag IN (${renames.map(() => '?').join(', ')})
        `).run(
          ...renames.flatMap(tag => [tag.previousName, tag.name]),
          at,
          ...renames.map(tag => tag.previousName),
        );
      }
      db.prepare(`
        INSERT INTO todo_preferences (key, value_json, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
      `).run(VENTURE_TAGS_KEY, JSON.stringify(next.map(({ name, color }) => ({ name, color }))), at);
      return listVentureTags();
    });
  }

  function getPreferences() {
    const preferences = { ...DEFAULT_PREFERENCES };
    for (const row of db.prepare('SELECT key, value_json FROM todo_preferences ORDER BY key').all()) {
      if (!PREFERENCE_FIELDS.has(row.key)) continue;
      const value = jsonFromStorage(row.value_json);
      // A list edited by hand into something the menus can't read is the defaults, not an error.
      preferences[row.key] = row.key === 'snoozePresets' ? readSnoozePresets(value) : value;
    }
    return preferences;
  }

  function preferenceTimeOfDay(value, field) {
    if (value == null || value === '') return null;
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value).trim());
    if (!match) {
      throw domainError('INVALID_PREFERENCE', `${field} must be a 24-hour HH:MM time or null.`, {
        details: { field },
      });
    }
    return `${match[1]}:${match[2]}`;
  }

  function preferenceDays(value, field) {
    if (value == null) return null;
    if (!Number.isSafeInteger(value) || value < 1) {
      throw domainError('INVALID_PREFERENCE', `${field} must be a positive integer or null.`, {
        details: { field },
      });
    }
    return value;
  }

  function preferenceSnoozePresets(value, field) {
    const error = snoozePresetsError(value === undefined ? null : value);
    if (error) throw domainError('INVALID_PREFERENCE', error, { details: { field } });
    return readSnoozePresets(value);
  }

  function updatePreferences(patch: Record<string, any> = {}, context?) {
    if (!patch || Array.isArray(patch) || typeof patch !== 'object') {
      throw domainError('INVALID_PREFERENCES', 'Preference patch must be an object.');
    }
    const unknown = Object.keys(patch).filter(key => !PREFERENCE_FIELDS.has(key));
    if (unknown.length) {
      throw domainError('UNKNOWN_PREFERENCE', `Unknown todo preference: ${unknown.join(', ')}.`, {
        details: { fields: unknown },
      });
    }
    const normalized = Object.fromEntries(Object.entries(patch).map(([key, value]) => [
      key,
      key === 'autoArchiveAt' ? preferenceTimeOfDay(value, key)
        : key === 'snoozePresets' ? preferenceSnoozePresets(value, key)
        : preferenceDays(value, key),
    ]));
    const at = currentTimestamp();
    return mutate({
      action: 'todo.preferences.update',
      target: 'todo-preferences',
      context,
      summary: 'Updated todo maintenance preferences',
      result: 'updated',
    }, () => {
      const statement = db.prepare(`
        INSERT INTO todo_preferences (key, value_json, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
      `);
      for (const [key, value] of Object.entries(normalized)) {
        statement.run(key, JSON.stringify(value), at);
      }
      return getPreferences();
    });
  }

  function purgeDeletedAfterBackup({ olderThan, eligibleIds, context }: Record<string, any> = {}) {
    const cutoff = timestamp(olderThan, 'olderThan', { nullable: false });
    if (eligibleIds !== undefined && !Array.isArray(eligibleIds)) {
      throw domainError('INVALID_PURGE_SNAPSHOT', 'eligibleIds must be an array when supplied.');
    }
    const snapshotIds = eligibleIds?.map(id => requiredString(id, 'eligibleIds'));
    return mutate({
      action: 'todo.purge',
      target: 'deleted todos',
      context,
      summary: count => `Purged ${count} deleted todo${count === 1 ? '' : 's'} after backup`,
      result: 'purged',
      changed: count => count > 0,
    }, () => {
      const ids = snapshotIds ?? db.prepare(`
        SELECT id FROM todos WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY id
      `).all(cutoff).map(row => row.id);
      const statement = db.prepare(`
        DELETE FROM todos WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at < ?
      `);
      let purged = 0;
      for (const id of ids) purged += Number(statement.run(id, cutoff).changes);
      return purged;
    });
  }

  function attachExternalLink(id, link: Record<string, any> = {}, context?) {
    const connector = requiredString(link.connector, 'connector').toLowerCase();
    const externalId = requiredString(link.externalId, 'externalId');
    const at = currentTimestamp();
    const linkId = requiredString(link.id ?? makeId(), 'link id');
    const externalUrl = optionalString(link.externalUrl, 'externalUrl');
    const sourceStatus = optionalString(link.sourceStatus, 'sourceStatus');
    const lastObservedAt = timestamp(link.lastObservedAt ?? null, 'lastObservedAt');
    const lastSyncedAt = timestamp(link.lastSyncedAt ?? null, 'lastSyncedAt');
    const missingAt = timestamp(link.missingAt ?? null, 'missingAt');
    let todo;
    try {
      return mutate({
        action: 'todo.external-link.attach',
        target: id,
        context,
        summary: () => `Linked todo "${todo.title}" to ${connector}`,
        result: 'linked',
      }, () => {
        todo = requireTodo(id);
        if (COMPLETION_OWNERS.has(connector)) {
          const owner = completionOwner(todo);
          if (owner) {
            throw domainError(
              'EXTERNAL_COMPLETION_OWNER_EXISTS',
              `This task already gets completion state from ${owner.connector}.`,
              { status: 409, details: { source: owner.connector, url: owner.externalUrl } },
            );
          }
        }
        db.prepare(`
          INSERT INTO external_links (
            id, todo_id, connector, external_id, external_url, source_status,
            source_snapshot, last_sync_snapshot, initial_status_seeded,
            last_observed_at, last_synced_at, missing_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          linkId,
          id,
          connector,
          externalId,
          externalUrl,
          sourceStatus,
          jsonForStorage(link.sourceSnapshot),
          jsonForStorage(link.lastSyncSnapshot),
          link.initialStatusSeeded ? 1 : 0,
          lastObservedAt,
          lastSyncedAt,
          missingAt,
          at,
          at,
        );
        return get(id);
      });
    } catch (error) {
      if (/UNIQUE constraint failed: external_links\.connector, external_links\.external_id/.test(error.message)) {
        throw domainError('EXTERNAL_LINK_EXISTS', 'That external record is already linked.', {
          status: 409,
          details: { connector, externalId },
        });
      }
      throw error;
    }
  }

  function detachExternalLink(id, connector, context?) {
    const todo = requireTodo(id);
    connector = requiredString(connector, 'connector').toLowerCase();
    return mutate({
      action: 'todo.external-link.detach',
      target: id,
      context,
      summary: `Unlinked todo "${todo.title}" from ${connector}`,
      result: 'unlinked',
    }, () => {
      db.prepare('DELETE FROM external_links WHERE todo_id = ? AND connector = ?').run(id, connector);
      return get(id);
    });
  }

  function observationLink(observation) {
    const taskId = requiredString(observation.taskId, 'taskId');
    requireRow(taskId);
    const clauses = ['todo_id = ?'];
    const parameters = [taskId];
    if (observation.connector) {
      clauses.push('connector = ?');
      parameters.push(requiredString(observation.connector, 'connector').toLowerCase());
    }
    if (observation.externalId) {
      clauses.push('external_id = ?');
      parameters.push(requiredString(observation.externalId, 'externalId'));
    }
    const links = db.prepare(`
      SELECT * FROM external_links WHERE ${clauses.join(' AND ')} ORDER BY id
    `).all(...parameters);
    const owners = links.filter(link => COMPLETION_OWNERS.has(link.connector));
    const link = owners.length === 1 ? owners[0] : links.length === 1 ? links[0] : null;
    if (!link) {
      throw domainError('EXTERNAL_LINK_NOT_FOUND', 'A unique external link was not found for this observation.', {
        status: 404,
        details: { taskId },
      });
    }
    return link;
  }

  function applyExternalObservation(observation: Record<string, any> = {}, context?) {
    if (typeof observation.completed !== 'boolean') {
      throw domainError('INVALID_EXTERNAL_OBSERVATION', 'completed must be a boolean.', {
        details: { field: 'completed' },
      });
    }
    const link = observationLink(observation);
    const todo = get(link.todo_id);
    const ownsCompletion = COMPLETION_OWNERS.has(link.connector);
    const at = currentTimestamp();
    const observedAt = timestamp(observation.observedAt ?? at, 'observedAt', { nullable: false });
    const lastSyncedAt = observation.lastSyncedAt === undefined
      ? link.last_synced_at
      : timestamp(observation.lastSyncedAt, 'lastSyncedAt');
    const priorCompleted = sourceWasCompleted(link);
    const firstObservation = !Boolean(link.initial_status_seeded);
    let nextStatus = todo.status;
    let nextCompletedAt = todo.completedAt;
    if (ownsCompletion && observation.completed) {
      nextStatus = 'done';
      nextCompletedAt = todo.status === 'done' ? todo.completedAt : observedAt;
    } else if (ownsCompletion && priorCompleted) {
      nextStatus = 'todo';
      nextCompletedAt = null;
    } else if (ownsCompletion && firstObservation) {
      const seed = status(observation.initialStatus ?? todo.status);
      if (seed === 'done') {
        throw domainError('INVALID_INITIAL_STATUS', 'An open external task can only seed an open status.');
      }
      nextStatus = seed;
      nextCompletedAt = null;
    }
    const sourceStatus = optionalString(
      observation.sourceStatus ?? (observation.completed ? 'completed' : 'open'),
      'sourceStatus',
    );
    const rawSourceSnapshot = observation.sourceSnapshot === undefined
      ? observationMetadata(link.source_snapshot).sourceSnapshot
      : observation.sourceSnapshot;
    const snapshotValue = observationSnapshotForStorage(rawSourceSnapshot ?? null, observation.completed);
    const syncSnapshotValue = observation.lastSyncSnapshot === undefined
      ? link.last_sync_snapshot
      : jsonForStorage(observation.lastSyncSnapshot);
    const externalUrl = observation.externalUrl === undefined
      ? link.external_url
      : optionalString(observation.externalUrl, 'externalUrl');
    const missingAt = observation.missing === undefined
      ? link.missing_at
      : observation.missing
        ? timestamp(observation.missingAt ?? observedAt, 'missingAt', { nullable: false })
        : null;
    const nextTitle = observation.title === undefined
      ? todo.title
      : requiredString(observation.title, 'title');

    return mutate({
      action: 'todo.external.observe',
      target: todo.id,
      context,
      summary: `Observed ${link.connector} state for todo "${todo.title}"`,
      result: observation.completed ? 'completed' : priorCompleted ? 'reopened' : 'open',
    }, () => {
      db.prepare(`
        UPDATE external_links SET
          external_url = ?, source_status = ?, source_snapshot = ?, last_sync_snapshot = ?,
          initial_status_seeded = 1, last_observed_at = ?, last_synced_at = ?,
          missing_at = ?, updated_at = ?
        WHERE id = ?
      `).run(
        externalUrl,
        sourceStatus,
        snapshotValue,
        syncSnapshotValue,
        observedAt,
        lastSyncedAt,
        missingAt,
        at,
        link.id,
      );
      if (
        nextTitle !== todo.title ||
        nextStatus !== todo.status ||
        nextCompletedAt !== todo.completedAt
      ) {
        db.prepare(`
          UPDATE todos SET title = ?, status = ?, completed_at = ?, updated_at = ? WHERE id = ?
        `).run(nextTitle, nextStatus, nextCompletedAt, at, todo.id);
      }
      return get(todo.id);
    });
  }

  /**
   * Set or clear the task's GitHub issue link: a plain link, with no sync. `url` is
   * `https://github.com/<owner>/<repo>/issues/<n>` or null to clear. It replaces any
   * GitHub link the task had, including one the retired connector left behind.
   *
   * The link's external id carries the task id, so two tasks may point at the same
   * issue (external_links is unique per connector and id).
   */
  function setIssueLink(id, url, context?) {
    const parsed = url == null || url === '' ? null : parseIssueUrl(url);
    const at = currentTimestamp();
    let todo;
    return mutate({
      action: parsed ? 'todo.issue-link.set' : 'todo.issue-link.clear',
      target: id,
      context,
      summary: () => parsed
        ? `Linked todo "${todo.title}" to ${parsed.repo}#${parsed.number}`
        : `Removed the issue link from todo "${todo.title}"`,
      result: parsed ? 'linked' : 'unlinked',
    }, () => {
      todo = requireTodo(requiredString(id, 'id'));
      db.prepare('DELETE FROM external_links WHERE todo_id = ? AND connector = ?')
        .run(todo.id, ISSUE_LINK_CONNECTOR);
      if (parsed) {
        db.prepare(`
          INSERT INTO external_links (
            id, todo_id, connector, external_id, external_url, initial_status_seeded,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
        `).run(
          requiredString(makeId(), 'link id'),
          todo.id,
          ISSUE_LINK_CONNECTOR,
          `${parsed.repo}#${parsed.number}@${todo.id}`,
          parsed.url,
          at,
          at,
        );
      }
      db.prepare('UPDATE todos SET updated_at = ? WHERE id = ?').run(at, todo.id);
      return get(todo.id);
    });
  }

  /**
   * Link a T3 Code thread to the task: `{ link }` (what T3 Code's Copy → Thread gives, or
   * any thread link) or `{ environmentId, threadId }`, with an optional `title`. A bare id
   * is found on its machine first, by `commands.linkT3Thread` (todos/t3-lookup.ts). Linking
   * a thread the task already names only updates its title (when one is given).
   */
  function linkT3Thread(id, input, context?) {
    const thread = resolveT3ThreadInput(input);
    const at = currentTimestamp();
    let todo;
    let label;
    return mutate({
      action: 'todo.t3-thread.link',
      target: id,
      context,
      summary: () => `Linked todo "${todo.title}" to the T3 Code thread ${label}`,
      result: 'linked',
    }, () => {
      todo = requireTodo(requiredString(id, 'id'));
      const externalId = t3ExternalId(thread.environmentId, thread.threadId, todo.id);
      const existing = db.prepare('SELECT id, source_snapshot FROM external_links WHERE connector = ? AND external_id = ?')
        .get(T3_CONNECTOR, externalId);
      const before = existing ? jsonFromStorage(existing.source_snapshot) : null;
      const kept = before?.title ?? '';
      const title = thread.title || kept;
      label = title ? `"${title}"` : thread.threadId;
      // A snooze is the thread's: kept on a relink, and taken from another task's link to it.
      const snooze = snoozeFields(before ?? latestSnooze(t3RowsNaming(thread.environmentId, thread.threadId)));
      const snapshot = jsonForStorage({ ...snooze, environmentId: thread.environmentId, threadId: thread.threadId, title });
      if (existing) {
        db.prepare('UPDATE external_links SET source_snapshot = ?, updated_at = ? WHERE id = ?').run(snapshot, at, existing.id);
      } else {
        const count = db.prepare('SELECT COUNT(*) AS n FROM external_links WHERE todo_id = ? AND connector = ?')
          .get(todo.id, T3_CONNECTOR).n;
        if (Number(count) >= MAX_T3_THREADS) {
          throw domainError('TOO_MANY_T3_THREADS', `A task can link at most ${MAX_T3_THREADS} T3 Code threads.`, { status: 409 });
        }
        db.prepare(`
          INSERT INTO external_links (
            id, todo_id, connector, external_id, external_url, source_snapshot, initial_status_seeded,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
        `).run(
          requiredString(makeId(), 'link id'),
          todo.id,
          T3_CONNECTOR,
          externalId,
          t3ThreadUrls(thread.environmentId, thread.threadId).webUrl,
          snapshot,
          at,
          at,
        );
      }
      db.prepare('UPDATE todos SET updated_at = ? WHERE id = ?').run(at, todo.id);
      return get(todo.id);
    });
  }

  /** Unlink one T3 Code thread, named by its link id (the `t3Threads` entry's `id`) or by its ids. */
  function unlinkT3Thread(id, which: Record<string, any> = {}, context?) {
    const at = currentTimestamp();
    let todo;
    let label = 'a thread';
    return mutate({
      action: 'todo.t3-thread.unlink',
      target: id,
      context,
      summary: () => `Unlinked the T3 Code thread ${label} from todo "${todo.title}"`,
      result: 'unlinked',
    }, () => {
      todo = requireTodo(requiredString(id, 'id'));
      const rows = db.prepare('SELECT id, source_snapshot, created_at FROM external_links WHERE todo_id = ? AND connector = ?')
        .all(todo.id, T3_CONNECTOR)
        .map(row => ({ row, thread: t3ThreadFromLink({ id: row.id, sourceSnapshot: jsonFromStorage(row.source_snapshot), createdAt: row.created_at }) }));
      const matches = typeof which === 'string'
        ? rows.filter(({ row }) => row.id === which)
        : rows.filter(({ thread }) => thread && thread.threadId === which?.threadId
          && (which?.environmentId == null || thread.environmentId === which.environmentId));
      // A thread id alone names no machine: when the task links that id on two, say which.
      if (matches.length > 1) {
        throw domainError('T3_THREAD_AMBIGUOUS', 'This task links that thread ID on more than one machine. Pass its environmentId too.', { status: 409 });
      }
      const [target] = matches;
      if (!target) {
        throw domainError('T3_THREAD_NOT_LINKED', 'That T3 Code thread is not linked to this task.', { status: 404 });
      }
      label = target.thread?.title ? `"${target.thread.title}"` : (target.thread?.threadId ?? target.row.id);
      db.prepare('DELETE FROM external_links WHERE id = ?').run(target.row.id);
      db.prepare('UPDATE todos SET updated_at = ? WHERE id = ?').run(at, todo.id);
      return get(todo.id);
    });
  }

  // Snoozing a linked T3 Code thread (todos/t3-snooze.ts). The snooze is the thread's, as it
  // is in T3 Code, so it is written to every task's link to it. Held on the link's snapshot:
  // `snoozedUntil` (ISO, or null), `snoozeAt` (when the owner last changed it here) and
  // `snoozePending` (not yet told to T3 Code). No migration: older rows have none of them.

  /** Every link row naming one T3 Code thread, on any task. */
  function t3RowsNaming(environmentId, threadId) {
    return db.prepare('SELECT id, todo_id, source_snapshot FROM external_links WHERE connector = ?')
      .all(T3_CONNECTOR)
      .map(row => ({ row, snapshot: jsonFromStorage(row.source_snapshot) }))
      .filter(({ snapshot }) => snapshot && snapshot.environmentId === environmentId && snapshot.threadId === threadId);
  }

  /** Of the rows naming one thread, the snapshot with the owner's latest snooze change. */
  function latestSnooze(rows) {
    let best = null;
    for (const { snapshot } of rows) if (!best || (snapshot.snoozeAt ?? '') > (best.snoozeAt ?? '')) best = snapshot;
    return best;
  }

  function writeT3Snooze(environmentId, threadId, fields, at, keep = (_snapshot) => true) {
    const rows = t3RowsNaming(environmentId, threadId).filter(({ snapshot }) => keep(snapshot));
    const update = db.prepare('UPDATE external_links SET source_snapshot = ?, updated_at = ? WHERE id = ?');
    for (const { row, snapshot } of rows) update.run(jsonForStorage({ ...snapshot, ...fields }), at, row.id);
    return rows;
  }

  /** A wake time the owner asked for: an exact UTC ISO time, in the future, and within a year. */
  function t3SnoozeTime(value, at) {
    const exact = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value);
    const ms = exact ? Date.parse(value) : NaN;
    // Date.parse rolls 2026-02-31 over to March: the date has to read back as written.
    const real = Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19);
    const from = Date.parse(at);
    if (!real || ms <= from || ms > from + MAX_T3_SNOOZE_MS) {
      throw domainError('INVALID_T3_SNOOZE', 'until must be a time in the next year, or null to wake the thread.', { status: 400 });
    }
    return new Date(ms).toISOString();
  }

  /**
   * Snooze one of the task's T3 Code threads until `until` (ISO), or wake it (null). Answers
   * `{ todo, thread }`, the thread being what to tell T3 Code (commands.snoozeT3Thread does).
   */
  function snoozeT3Thread(id, linkId, until, context?) {
    const at = currentTimestamp();
    const wake = until == null ? null : t3SnoozeTime(until, at);
    let label = 'a thread';
    let thread;
    const todo = mutate({
      action: wake ? 'todo.t3-thread.snooze' : 'todo.t3-thread.unsnooze',
      target: id,
      context,
      summary: () => (wake ? `Snoozed the T3 Code thread ${label} until ${wake}` : `Woke the T3 Code thread ${label}`),
      result: wake ? 'snoozed' : 'woken',
    }, () => {
      const owner = requireTodo(requiredString(id, 'id'));
      const row = db.prepare('SELECT id, source_snapshot, created_at FROM external_links WHERE id = ? AND todo_id = ? AND connector = ?')
        .get(requiredString(linkId, 'linkId'), owner.id, T3_CONNECTOR);
      const found = row ? t3ThreadFromLink({ id: row.id, sourceSnapshot: jsonFromStorage(row.source_snapshot), createdAt: row.created_at }) : null;
      if (!found) throw domainError('T3_THREAD_NOT_LINKED', 'That T3 Code thread is not linked to this task.', { status: 404 });
      label = found.title ? `"${found.title}"` : found.threadId;
      thread = { environmentId: found.environmentId, threadId: found.threadId, snoozedUntil: wake, snoozeAt: at };
      writeT3Snooze(found.environmentId, found.threadId, { snoozedUntil: wake, snoozeAt: at, snoozePending: true }, at);
      return get(owner.id);
    });
    return { todo, thread };
  }

  /**
   * T3 Code has the snooze set at `snoozeAt`: stop retrying it, unless the owner changed it
   * since. The wake is compared too: a Snooze and its Undo can share a millisecond.
   */
  function markT3SnoozeSent({ environmentId, threadId, snoozeAt, snoozedUntil = null }) {
    withTodoTransaction(db, () => writeT3Snooze(environmentId, threadId, { snoozePending: false }, currentTimestamp(),
      snapshot => snapshot.snoozePending === true && snapshot.snoozeAt === snoozeAt && t3SnoozeOf(snapshot) === t3SnoozeOf({ snoozedUntil })));
  }

  /**
   * The threads linked to a task not deleted, one entry each, `live` when one of those tasks
   * is still in play (not done or archived): only those are asked about, but a change still
   * waiting to reach T3 Code is sent whatever became of the task since. With the time of the
   * read (`at`), which syncT3Snoozes takes back so a change made here after it is never undone.
   */
  function t3SnoozeTargets() {
    const at = currentTimestamp();
    const rows = db.prepare(`
      SELECT el.source_snapshot, (todos.archived_at IS NULL AND todos.status <> 'done') AS live FROM external_links el
      JOIN todos ON todos.id = el.todo_id
      WHERE el.connector = ? AND todos.deleted_at IS NULL
    `).all(T3_CONNECTOR);
    const byThread = new Map();
    const liveThreads = new Set();
    for (const { source_snapshot: raw, live } of rows) {
      const snapshot = jsonFromStorage(raw);
      if (!snapshot?.environmentId || !snapshot?.threadId) continue;
      const key = `${snapshot.environmentId}\n${snapshot.threadId}`;
      if (Number(live)) liveThreads.add(key);
      const seen = byThread.get(key);
      const entry = {
        environmentId: snapshot.environmentId,
        threadId: snapshot.threadId,
        snoozedUntil: t3SnoozeOf(snapshot),
        snoozeAt: typeof snapshot.snoozeAt === 'string' ? snapshot.snoozeAt : null,
        snoozePending: snapshot.snoozePending === true,
      };
      // The latest change wins: a link made since may not carry it yet.
      if (!seen || (entry.snoozeAt ?? '') > (seen.snoozeAt ?? '')) byThread.set(key, entry);
    }
    const targets = [...byThread].map(([key, entry]) => ({ ...entry, live: liveThreads.has(key) }))
      .filter((t) => t.live || t.snoozePending);
    return { at, targets };
  }

  /**
   * What T3 Code says each thread's snooze is (`snoozedUntil` ISO or null), for threads it was
   * asked about at `since`. A link still waiting to tell T3 Code, or changed here after
   * `since`, is left alone. A snooze that has run out here and is gone there is no change.
   * Answers how many links changed; one audit line for them all.
   */
  function syncT3Snoozes(updates, since) {
    const at = currentTimestamp();
    const nowMs = Date.parse(at);
    const live = until => (until && Date.parse(until) > nowMs ? until : null);
    const changed = [];
    withTodoTransaction(db, () => {
      for (const update of updates) {
        const wanted = live(t3SnoozeOf(update));
        const rows = writeT3Snooze(update.environmentId, update.threadId, { snoozedUntil: wanted }, at, (snapshot) =>
          snapshot.snoozePending !== true
          // Changed here at or after the read: the same millisecond counts as after.
          && !(typeof snapshot.snoozeAt === 'string' && snapshot.snoozeAt >= since)
          && live(t3SnoozeOf(snapshot)) !== wanted);
        for (const { snapshot } of rows) changed.push({ title: snapshot.title || update.threadId, wanted });
      }
    });
    if (changed.length) {
      const names = [...new Set(changed.map(c => `"${c.title}"`))].join(', ');
      audit('todo.t3-thread.snooze-sync', 'external_links', { actor: 'system', reason: 'Snooze changed in T3 Code' },
        `Took T3 Code's snooze for ${names}`, 'synced');
    }
    return changed.length;
  }

  /**
   * The issues linked from tasks still on the board (not archived, not deleted),
   * one entry per issue, most recently updated task first, at most `limit`.
   */
  function issueLinks({ limit = 50 }: Record<string, any> = {}) {
    const rows = db.prepare(`
      SELECT el.external_url FROM external_links el
      JOIN todos ON todos.id = el.todo_id
      WHERE el.connector = ? AND todos.deleted_at IS NULL AND todos.archived_at IS NULL
      ORDER BY todos.updated_at DESC, todos.id
    `).all(ISSUE_LINK_CONNECTOR);
    const seen = new Map();
    for (const row of rows) {
      const link = issueLinkFromUrl(row.external_url);
      if (!link) continue;
      const key = `${link.repo}#${link.number}`;
      if (!seen.has(key)) seen.set(key, { key, ...link });
      if (seen.size >= limit) break;
    }
    return [...seen.values()];
  }

  /**
   * A chat project or folder was deleted: its tasks move to `to` (the parent
   * project of a deleted folder) or become unfiled. One audit line for the lot.
   */
  function refileFolder(from, to = null, context?) {
    const source = folderId(from);
    const target = folderId(to);
    if (!source) return 0;
    const ids = db.prepare('SELECT id FROM todos WHERE folder_id = ?').all(source).map(row => row.id);
    if (!ids.length) return 0;
    const at = currentTimestamp();
    mutate({
      action: 'todo.folder.refile',
      target: source,
      context,
      summary: `Moved ${ids.length} task(s) out of a removed folder`,
      result: 'updated',
    }, () => {
      db.prepare('UPDATE todos SET folder_id = ?, updated_at = ? WHERE folder_id = ?').run(target, at, source);
      return ids.length;
    });
    return ids.length;
  }

  /**
   * The one-time move from areas to folders (adoptTaskFolders in bridge.ts):
   * file each { id, folderId } whose task is still unfiled, and record that it ran
   * under `marker`, in one transaction. Returns how many tasks were filed, or null
   * when it already ran.
   */
  function adoptFolders(entries, marker, context?) {
    const key = requiredString(marker, 'marker');
    if (db.prepare('SELECT 1 FROM todo_preferences WHERE key = ?').get(key)) return null;
    const at = currentTimestamp();
    return mutate({
      action: 'todo.folder.adopt',
      target: key,
      context,
      summary: count => `Filed ${count} task(s) under chat folders`,
      result: 'updated',
      changed: count => count > 0,
    }, () => {
      const statement = db.prepare('UPDATE todos SET folder_id = ?, updated_at = ? WHERE id = ? AND folder_id IS NULL');
      let count = 0;
      for (const entry of Array.isArray(entries) ? entries : []) {
        const target = folderId(entry?.folderId);
        if (!target || typeof entry.id !== 'string') continue;
        count += statement.run(target, at, entry.id).changes;
      }
      db.prepare('INSERT INTO todo_preferences (key, value_json, updated_at) VALUES (?, ?, ?)')
        .run(key, JSON.stringify({ at, filed: count }), at);
      return count;
    });
  }

  /** How many tasks sit off the board, counted rather than listed. */
  function counts() {
    const row = db.prepare(`
      SELECT
        COUNT(*) FILTER (WHERE deleted_at IS NULL AND archived_at IS NOT NULL) AS archived,
        COUNT(*) FILTER (WHERE deleted_at IS NOT NULL) AS deleted
      FROM todos
    `).get();
    return { archived: Number(row.archived), deleted: Number(row.deleted) };
  }

  return {
    list,
    get,
    subtasks,
    create,
    followUp,
    importRecord,
    validateUpdate,
    update,
    move,
    complete,
    abandon,
    addNote,
    linkRelated,
    unlinkRelated,
    reorder,
    bulk,
    archive,
    unarchive,
    softDelete,
    restore,
    archiveCompleted,
    getPreferences,
    updatePreferences,
    listVentureTags,
    saveVentureTags,
    purgeDeletedAfterBackup,
    attachExternalLink,
    detachExternalLink,
    applyExternalObservation,
    setIssueLink,
    issueLinks,
    linkT3Thread,
    unlinkT3Thread,
    snoozeT3Thread,
    markT3SnoozeSent,
    t3SnoozeTargets,
    syncT3Snoozes,
    counts,
    refileFolder,
    adoptFolders,
  };
}

export { TodoDomainError } from './errors.ts';
