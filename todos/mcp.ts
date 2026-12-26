import { gatewayToolName } from '../mcp/registry/index.ts';
import { descriptor } from '../mcp/registry/tool.ts';
import { tasks } from '../mcp/registry/tasks.ts';
import { assertSyncTarget, TodoDomainError } from './errors.ts';
import { normalizeStatus } from './service.ts';
import { compatibilityTodo, normalizeTodoInput } from './http.ts';
import { folderList, folderPath, resolveFolder } from './folders.ts';
import { resolveT3ThreadInput, t3ThreadIdOnly } from './t3-threads.ts';

// Folders replaced areas and venture tags, and a task is only open or done. A caller still
// sending the old words is told so: ignored, a filter would answer with every task.
const RETIRED_FIELDS = ['area', 'ventureTag', 'projectId'];

function refuseRetired(input) {
  const field = RETIRED_FIELDS.find(name => Object.hasOwn(input, name));
  if (field) throw new TodoDomainError('RETIRED_FIELD', `${field} is gone: tasks are filed by folder. Pass folder instead.`, { details: { field } });
  if (input.status === 'doing') throw new TodoDomainError('RETIRED_FIELD', 'doing is gone: a task is open (todo) or done.', { details: { field: 'status' } });
}

function conflict(message, details) {
  throw new TodoDomainError('ALIAS_CONFLICT', message, { details });
}

function comparable(value) {
  return Array.isArray(value) ? JSON.stringify(value) : String(value);
}

function assertSameAlias(input, first, second, normalize = comparable) {
  if (!Object.hasOwn(input, first) || !Object.hasOwn(input, second)) return;
  if (normalize(input[first]) !== normalize(input[second])) {
    conflict(`${first} and ${second} disagree.`, { fields: [first, second] });
  }
}

function normalizedDueAlias(field, value) {
  return normalizeTodoInput({ [field]: value }, { update: true });
}

function assertDueAliases(input) {
  const fields = ['dueString', 'due', 'dueDate'].filter(field => Object.hasOwn(input, field));
  if (fields.length < 2) return;
  const normalized = fields.map(field => [field, normalizedDueAlias(field, input[field])]);
  const first = JSON.stringify(normalized[0][1]);
  const mismatch = normalized.find(([, value]) => JSON.stringify(value) !== first);
  if (mismatch) conflict(`${normalized[0][0]} and ${mismatch[0]} disagree.`, { fields });
}

function normalizeAliases(input: Record<string, any> = {}, { update = false }: Record<string, any> = {}) {
  refuseRetired(input);
  assertSameAlias(input, 'content', 'title', value => String(value).trim());
  assertSameAlias(input, 'labels', 'tags', value => JSON.stringify(value));
  assertDueAliases(input);
  const normalized = normalizeTodoInput(input, { update });
  if (!update && Object.hasOwn(input, 'status')) normalized.status = input.status;
  for (const field of ['source']) {
    if (Object.hasOwn(input, field)) normalized[field] = input[field];
  }
  return normalized;
}

function contextFor(session, action) {
  const actor = session?.actor || session?.client || session?.clientInfo?.name || 'mcp';
  return { actor, reason: `MCP ${action}` };
}

function daysValue(value) {
  if (value == null || value === '') return 30;
  const days = Number(value);
  if (!Number.isFinite(days) || days < 0) {
    throw new TodoDomainError('INVALID_COMPLETED_WINDOW', 'days must be a non-negative number.');
  }
  return days;
}

// A task filed under a project that was since deleted is Personal, as every client shows it.
const liveFolder = (todo, projects) => (todo.folderId && projects.some(p => p.id === todo.folderId) ? todo.folderId : null);

function matchesReadFilters(todo, input, projects = []) {
  if (input.status && todo.status !== normalizeStatus(input.status)) return false;
  if (input.outcome && todo.outcome !== input.outcome) return false;
  if (Object.hasOwn(input, 'folderId') && input.folderId !== undefined && liveFolder(todo, projects) !== input.folderId) return false;
  if (input.source === 'local' && todo.externalLinks.length !== 0) return false;
  if (input.source && input.source !== 'local' && !todo.externalLinks.some(link => link.connector === input.source)) return false;
  return true;
}

function mcpTodo(todo, projects = []) {
  // A folder that was deleted reads as unfiled, as it does in every client.
  const folder = folderPath(projects, todo.folderId);
  const { area, ventureTag, projectId, project, ...rest } = { ...todo, ...compatibilityTodo(todo) };
  return {
    ...rest,
    folderId: folder ? todo.folderId : null,
    folder: folder ?? 'Personal',
    source: todo.externalLinks[0]?.connector ?? 'local',
  };
}

function openTodos(service, input, projects) {
  return service.list({ sort: 'manual' })
    .filter(todo => todo.status === 'todo')
    .filter(todo => matchesReadFilters(todo, input, projects))
    .map(todo => mcpTodo(todo, projects));
}

function completedTodos(service, days, now, input, projects) {
  const cutoff = new Date(new Date(now).getTime() - days * 86_400_000).toISOString();
  return service.list({ status: 'done', includeArchived: true })
    .filter(todo => todo.completedAt && todo.completedAt >= cutoff)
    .filter(todo => matchesReadFilters(todo, { ...input, status: 'done' }, projects))
    .sort((left, right) => right.completedAt.localeCompare(left.completedAt))
    .map(todo => ({ ...mcpTodo(todo, projects), completed: true, completedAt: todo.completedAt }));
}

/**
 * `folders` (optional) knows the owner's chat projects and the chat a call came
 * from: { list(): projects, chat(session): { threadId, projectId, taskId } | null,
 * linkChat(session, chat, taskId) }. Without it every task reads as Personal and
 * a `folder` name cannot be resolved (an id still can).
 */
export function createTodoMcpTools({
  service,
  commands,
  folders = null,
  fetchedAt = () => new Date().toISOString(),
}: {
  service?: any;
  commands?: any;
  folders?: any;
  fetchedAt?: () => string;
} = {}) {
  if (!service || !commands) throw new TypeError('createTodoMcpTools requires service and commands');
  async function projects() {
    if (!folders?.list) return [];
    try { return folderList(await folders.list()); } catch { return []; }
  }
  async function chatOf(session) {
    if (!folders?.chat) return null;
    try { return await folders.chat(session); } catch { return null; }
  }
  // `folder` (a name) and `folderId` both become `folderId`; a name that fits no
  // folder, or several, is refused with the names that do exist.
  function applyFolder(input, fields, list) {
    if (!Object.hasOwn(input, 'folder')) return;
    const found = resolveFolder(list, input.folder);
    if (!found || found.ambiguous) {
      const names = list.map(p => folderPath(list, p.id));
      throw new TodoDomainError(
        found?.ambiguous ? 'AMBIGUOUS_FOLDER' : 'FOLDER_NOT_FOUND',
        found?.ambiguous
          ? `"${input.folder}" fits several folders: ${found.ambiguous.join(', ')}. Name one by its path.`
          : `There is no folder called "${input.folder}". Folders: ${names.length ? names.join(', ') : 'none yet'}; "Personal" leaves a task unfiled.`,
        { details: { folder: input.folder } },
      );
    }
    if (Object.hasOwn(fields, 'folderId') && (fields.folderId || null) !== found.id) {
      conflict('folder and folderId disagree.', { fields: ['folder', 'folderId'] });
    }
    fields.folderId = found.id;
  }
  return {
    async totem_tasks_list(input: Record<string, any> = {}): Promise<Record<string, any>> {
      refuseRetired(input);
      const now = fetchedAt();
      const list = await projects();
      const filters = { ...input };
      delete filters.folder;
      if (Object.hasOwn(input, 'folder')) applyFolder(input, filters, list);
      const todos = openTodos(service, filters, list);
      const result: Record<string, any> = { todos, count: todos.length };
      if (input.includeCompleted) {
        const days = daysValue(input.days);
        const completed = completedTodos(service, days, now, filters, list);
        Object.assign(result, {
          completed,
          completedCount: completed.length,
          completedWindowDays: days,
        });
      }
      return { ...result, fetchedAt: now };
    },
    async totem_tasks_list_folders() {
      const list = await projects();
      return {
        folders: [
          { id: null, name: 'Personal', path: 'Personal', note: 'Unfiled: a task with no folder.' },
          ...list.map(p => ({ id: p.id, name: p.name, path: folderPath(list, p.id), parentId: p.parentId })),
        ],
        fetchedAt: fetchedAt(),
      };
    },
    async totem_tasks_create(input: Record<string, any> = {}, session?) {
      const list = await projects();
      const fields = normalizeAliases(input);
      applyFolder(input, fields, list);
      // A task made from a chat lands in that chat's folder, unless one was named.
      const chat = await chatOf(session);
      const filedFromChat = !Object.hasOwn(fields, 'folderId') && !!chat?.projectId && list.some(p => p.id === chat.projectId);
      if (filedFromChat) fields.folderId = chat.projectId;
      const todo = await commands.create(fields, contextFor(session, 'create task'));
      // ...and the chat names it, when it names no task yet (a chat names at most one).
      let linkedToChat = false;
      if (chat?.threadId && !chat.taskId && folders?.linkChat) {
        try { await folders.linkChat(session, chat, todo.id); linkedToChat = true; } catch { /* the task stands */ }
      }
      return {
        ok: true,
        todo: mcpTodo(todo, list),
        ...(filedFromChat ? { filedFromChat: true } : {}),
        ...(linkedToChat ? { linkedToChat: true } : {}),
        fetchedAt: fetchedAt(),
      };
    },
    async totem_tasks_update(input: Record<string, any> = {}, session?) {
      if (!input.id) throw new TodoDomainError('MISSING_TODO_ID', 'id is required.');
      const { id } = input;
      const list = await projects();
      const fields = normalizeAliases(input, { update: true });
      applyFolder(input, fields, list);
      // Before any change: a refused share (github, sheet, anything unknown) must not
      // leave the task renamed or completed behind an error.
      assertSyncTarget(fields.syncTarget);
      let requestedStatus = Object.hasOwn(input, 'status') ? normalizeStatus(input.status) : null;
      // "Not doing" is how a task reached done, not a different place it went, so it
      // rides the same status change and only adds the outcome.
      const notDoing = input.notDoing === true;
      if (notDoing) {
        if (requestedStatus && requestedStatus !== 'done') {
          conflict('notDoing and status disagree.', { fields: ['notDoing', 'status'] });
        }
        if (input.complete === false) {
          conflict('notDoing and complete disagree.', { fields: ['notDoing', 'complete'] });
        }
        requestedStatus = 'done';
      }
      if (Object.hasOwn(input, 'complete')) {
        if (input.complete === true && requestedStatus && requestedStatus !== 'done') {
          conflict('complete and status disagree.', { fields: ['complete', 'status'] });
        }
        if (input.complete === false && requestedStatus === 'done') {
          conflict('complete and status disagree.', { fields: ['complete', 'status'] });
        }
        if (input.complete === true) requestedStatus = 'done';
      }
      delete fields.source;
      delete fields.syncTarget;
      const changedFields = Object.keys(fields).length > 0;
      let todo = changedFields
        ? await commands.update(id, fields, contextFor(session, 'update task'))
        : service.get(id);
      if (!todo) throw new TodoDomainError('TODO_NOT_FOUND', `Todo ${id} was not found.`, { status: 404 });
      const statusChanged = requestedStatus != null && requestedStatus !== todo.status;
      if (statusChanged) {
        todo = await commands.move(
          id,
          requestedStatus,
          contextFor(session, notDoing ? 'stop doing task' : 'change task status'),
          notDoing ? { outcome: 'not_doing' } : undefined,
        );
      }
      const result: Record<string, any> = {
        ok: true,
        updated: changedFields || (statusChanged && !Object.hasOwn(input, 'complete')),
        todo: mcpTodo(todo, list),
        fetchedAt: fetchedAt(),
      };
      if (requestedStatus === 'done') result.completed = true;
      if (notDoing) result.notDoing = true;
      return result;
    },
    async totem_tasks_link_t3_thread(input: Record<string, any> = {}, session?) {
      if (!input.id) throw new TodoDomainError('MISSING_TODO_ID', 'id is required.');
      const list = await projects();
      const { id, unlink, ...thread } = input;
      let todo;
      if (unlink === true) {
        const idOnly = t3ThreadIdOnly(thread);
        const named: { environmentId?: any; threadId: any } = idOnly ? { threadId: idOnly.threadId } : resolveT3ThreadInput(thread);
        todo = await commands.unlinkT3Thread(id, { environmentId: named.environmentId, threadId: named.threadId }, contextFor(session, 'unlink T3 Code thread'));
      } else {
        todo = await commands.linkT3Thread(id, thread, contextFor(session, 'link T3 Code thread'));
      }
      return { ok: true, linked: unlink !== true, todo: mcpTodo(todo, list), t3Threads: todo.t3Threads, fetchedAt: fetchedAt() };
    },
  };
}

export function todoMcpResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function createTodoMcpClient(options?) {
  const tools = createTodoMcpTools(options);
  const definitions = tasks.tools.map(definition => ({
    ...descriptor(definition),
    name: gatewayToolName(tasks, definition.name),
  }));
  const index = new Map(definitions.map(definition => [definition.name, definition]));
  return {
    async start() {},
    async listTools() { return definitions; },
    async callTool(name, args) {
      if (!index.has(name)) throw new Error(`unknown task tool: ${name}`);
      return todoMcpResult(await tools[`totem_tasks_${name}`](args, { actor: 'mcp-gateway' }));
    },
    close() {},
  };
}
