// Totem's local tasks, filed under the owner's chat projects and folders (todos/). The
// gateway runs these in its own process.
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, type ToolFamily } from './tool.ts'

const S_FOLDER = Object.freeze({
  type: ['string', 'null'],
  description: 'The folder to file the task under: one of the owner\'s chat projects or folders, by name ("Gizmo Labs"), path ("Work - Northwind / r+d") or id (see totem_tasks_list_folders). "Personal" or null leaves it unfiled, which the owner sees as Personal.',
})

const taskOut = (properties, required = ['fetchedAt']) => ({
  type: 'object',
  properties: {
    fetchedAt: { type: 'string', description: 'ISO timestamp for this result.' },
    ...properties,
  },
  required,
})

const CREATE_PROPERTIES = {
  content: { type: 'string', description: 'Legacy task title.' },
  title: { type: 'string', description: 'Task title.' },
  description: { type: 'string' },
  dueString: { type: 'string', description: 'Explicit YYYY-MM-DD, recurrence ending in "starting YYYY-MM-DD", or "no date".' },
  due: { type: ['string', 'null'], description: 'YYYY-MM-DD or ISO datetime.' },
  dueDate: { type: ['string', 'null'], description: 'YYYY-MM-DD.' },
  dueWhen: {
    type: ['string', 'null'],
    enum: ['morning', 'midday', 'night', null],
    description: 'The part of the due day: morning, midday (lunch) or night; null for any time that day. Needs a due date (send one with it, or the task must have one). A date change keeps it; clearing the date clears it. Not a clock time.',
  },
  priority: { type: 'number', minimum: 1, maximum: 4 },
  labels: { type: 'array', items: S_STR },
  tags: { type: 'array', items: S_STR },
  folder: S_FOLDER,
  folderId: { type: ['string', 'null'], description: 'A folder id from totem_tasks_list_folders; prefer folder.' },
  parentId: {
    type: ['string', 'null'],
    description: 'Make it a sub-task of this task (its id). One level deep: the parent cannot be a sub-task, and a task with sub-tasks cannot become one. A sub-task is filed in its parent\'s folder. null takes it out from under its parent. Finishing a parent finishes its open sub-tasks.',
  },
  source: { type: 'string' },
  status: {
    type: 'string',
    enum: ['todo', 'done'],
    description: 'A task is open (todo) or done.',
  },
  syncTarget: {
    type: 'string',
    enum: ['local'],
    default: 'local',
    description: 'Tasks stay in Totem. Sharing a task to GitHub or the sheet was removed and is refused.',
  },
}

export const tasks: ToolFamily = {
  id: 'tasks',
  gateway: 'process',
  about: 'Totem local tasks, in process',
  gatewayInstructions: 'Use tasks__* for Totem\'s local tasks, each filed under one of the owner\'s chat projects or folders (unfiled is Personal); nothing syncs a task '
    + 'out, and the shared task sheet is read-only.',
  tools: [
    {
      name: 'totem_tasks_list',
      title: 'Read tasks',
      description: 'Read Totem tasks. Returns open tasks by default and optionally recent completions — including archived ones, since completed work is swept into the archive at the end of each day. Each task carries `folder` (the chat project or folder it is filed under, or "Personal" when unfiled), `parentId` when it is a sub-task of another task, and `subtasks` ({ total, done }) when it has sub-tasks. Each finished task carries `outcome`: "completed" if it happened, "not_doing" if he decided against it.',
      inputSchema: {
        type: 'object',
        properties: {
          includeCompleted: { type: 'boolean' },
          days: { type: 'number', minimum: 0, description: 'Completed-task look-back window. Default 30.' },
          status: { type: 'string', enum: ['todo'], description: 'Open tasks are todo.' },
          outcome: {
            type: 'string',
            enum: ['completed', 'not_doing'],
            description: 'Filter completions by how they ended. Only meaningful with includeCompleted.',
          },
          folder: { ...S_FOLDER, description: 'Only tasks filed under this folder (name, path or id); "Personal" for unfiled ones.' },
          source: { type: 'string', enum: ['local', 'github', 'sheet'] },
        },
        additionalProperties: false,
      },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: taskOut({
        todos: S_LIST('Open local tasks in the legacy Totem task shape.'),
        count: S_NUM,
        completed: S_LIST('Recently completed local tasks.'),
        completedCount: S_NUM,
        completedWindowDays: S_NUM,
      }, ['fetchedAt', 'todos', 'count']),
    },
    {
      name: 'totem_tasks_list_folders',
      title: 'Read task folders',
      description: 'List the folders tasks are filed under: the owner\'s chat projects and the folders inside them, by name, path and id. An unfiled task is Personal.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: taskOut({
        folders: S_LIST('Personal (unfiled), then each chat project and folder: id, name, path, parentId.'),
      }, ['fetchedAt', 'folders']),
    },
    {
      name: 'totem_tasks_create',
      title: 'Create a task',
      description: 'Create a Totem task. Pass folder to file it under one of the owner\'s chat projects or folders. Created from a chat in a project, it is filed there when no folder is named, and linked to that chat if the chat has no task yet. Tasks stay local; the shared task sheet is read-only.',
      inputSchema: {
        type: 'object', properties: CREATE_PROPERTIES, anyOf: [{ required: ['content'] }, { required: ['title'] }], additionalProperties: false,
      },
      annotations: ANN.addRemote,
      voice: { chat: true, live: true },
      outputSchema: taskOut({ ok: S_BOOL, todo: S_OBJ, filedFromChat: S_BOOL, linkedToChat: S_BOOL }, ['fetchedAt', 'ok', 'todo']),
    },
    {
      name: 'totem_tasks_update',
      title: 'Update or complete a task',
      description: 'Update a Totem task or change its status. Pass complete for work that happened and notDoing for work he has decided against — both land in Done, and `outcome` on the task says which. Tasks stay local: completing one does not update a linked sheet row or GitHub issue.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          complete: { type: 'boolean' },
          notDoing: {
            type: 'boolean',
            description: 'Finish the task by deciding against it. It lands in Done marked "not doing" rather than claiming the work happened, and a repeating task ends its series instead of rolling forward. Never infer this: only when the owner says he is not doing something.',
          },
          ...CREATE_PROPERTIES,
        },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: ANN.editRemote,
      voice: { chat: true, live: true },
      outputSchema: taskOut({ ok: S_BOOL, updated: S_BOOL, completed: S_BOOL, notDoing: S_BOOL, todo: S_OBJ }, ['fetchedAt', 'ok', 'updated', 'todo']),
    },
    {
      name: 'totem_tasks_link_t3_thread',
      title: 'Link a T3 Code thread to a task',
      description: 'Link a T3 Code thread to a Totem task (or unlink it with unlink: true), so the task shows the thread and opens it in T3 Code with one click. Use it when work on the task happens in T3 Code: name the thread by its link (T3 Code\'s Copy → Thread, https://app.t3.codes/threads/<environment>/<thread>, or t3code://threads/…), by environmentId and threadId (from t3_thread_list or the T3 Code tools), or by threadId alone, which Totem finds on its machine through its T3 Code connection. Without a title, Totem reads the thread\'s title from T3 Code. A task lists its threads in `t3Threads`. Linking one again only updates its title.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The task id.' },
          link: { type: 'string', description: 'A T3 Code thread link, the Markdown link T3 Code copies, or a bare thread id.' },
          environmentId: { type: 'string', description: 'The T3 Code environment (machine) the thread lives on. Optional with threadId: Totem finds it.' },
          threadId: { type: 'string', description: 'The T3 Code thread id (Copy → Thread ID in T3 Code).' },
          title: { type: 'string', description: 'The thread\'s title, shown on the task. Defaults to the Markdown label, else its title in T3 Code.' },
          unlink: { type: 'boolean', description: 'Unlink the thread instead of linking it.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: ANN.editRemote,
      voice: { chat: true, live: true },
      outputSchema: taskOut({ ok: S_BOOL, linked: S_BOOL, todo: S_OBJ, t3Threads: S_LIST('The task\'s linked T3 Code threads: id, environmentId, threadId, title, appUrl, webUrl, linkedAt.') }, ['fetchedAt', 'ok', 'linked', 'todo', 't3Threads']),
    },
  ],
}
