// Checklists and the tasks they relate to (lists/). The gateway runs these in its own process.
import { ANN, S_BOOL, S_NUM, S_OBJ, S_STR, output, type ToolFamily } from './tool.ts'

const itemSchema = {
  type: 'object', properties: { text: S_STR, checked: S_BOOL }, required: ['text'], additionalProperties: false,
}

export const lists: ToolFamily = {
  id: 'lists',
  gateway: 'process',
  about: 'Totem checklists and their related tasks, in process',
  instructions: [
    'LISTS. Lists are lightweight checklists for groceries, packing and similar things. Read them with',
    'totem_lists_list; create one with totem_lists_create; add several dictated lines in one call with',
    'totem_lists_add_items; and check lines with totem_lists_update_item. A list may link real Totem',
    'tasks, but that link is relational only: checking an item never completes a task, and completing a',
    'task never checks an item.',
  ].join('\n'),
  tools: [
    {
      name: 'totem_lists_list', title: 'Read lists',
      description: 'Read all of the owner’s simple lists, or one list by id. Results include ordered checkable items and any related Totem tasks.',
      inputSchema: { type: 'object', properties: { id: S_STR }, additionalProperties: false },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({ lists: { type: 'array', items: S_OBJ }, list: S_OBJ, count: S_NUM }, []),
    },
    {
      name: 'totem_lists_create', title: 'Create a list',
      description: 'Create a named list such as Groceries or Packing. Items may be strings or {text, checked}; todoIds optionally links existing Totem tasks in the same call.',
      inputSchema: { type: 'object', properties: { title: S_STR, items: { type: 'array', items: { anyOf: [S_STR, itemSchema] } }, todoIds: { type: 'array', items: S_STR } }, required: ['title'], additionalProperties: false },
      annotations: ANN.appendLocal, outputSchema: output({ ok: S_BOOL, list: S_OBJ }, ['ok', 'list']),
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_lists_update', title: 'Rename or reorder a list',
      description: 'Change a list title or its numeric position.',
      inputSchema: { type: 'object', properties: { id: S_STR, title: S_STR, position: S_NUM }, required: ['id'], additionalProperties: false },
      annotations: ANN.replaceLocal, outputSchema: output({ ok: S_BOOL, list: S_OBJ }, ['ok', 'list']),
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_lists_delete', title: 'Delete a list',
      description: 'Permanently delete a list and its checklist items. Linked tasks are untouched.',
      inputSchema: { type: 'object', properties: { id: S_STR }, required: ['id'], additionalProperties: false },
      annotations: ANN.replaceLocal, outputSchema: output({ ok: S_BOOL, id: S_STR, deleted: S_BOOL }, ['ok', 'deleted']),
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_lists_add_items', title: 'Add list items',
      description: 'Add one or several lines to a list. Use one call for a dictated grocery list.',
      inputSchema: { type: 'object', properties: { listId: S_STR, text: S_STR, items: { type: 'array', items: itemSchema } }, required: ['listId'], anyOf: [{ required: ['text'] }, { required: ['items'] }], additionalProperties: false },
      annotations: ANN.appendLocal, outputSchema: output({ ok: S_BOOL, itemIds: { type: 'array', items: S_STR }, list: S_OBJ }, ['ok', 'list']),
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_lists_update_item', title: 'Edit or check a list item',
      description: 'Change an item’s text, checked state, or numeric position. Pass checked:false to put it back.',
      inputSchema: { type: 'object', properties: { itemId: S_STR, text: S_STR, checked: S_BOOL, position: S_NUM }, required: ['itemId'], additionalProperties: false },
      annotations: ANN.replaceLocal, outputSchema: output({ ok: S_BOOL, list: S_OBJ }, ['ok', 'list']),
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_lists_delete_item', title: 'Remove a list item',
      description: 'Permanently remove one line from a list.',
      inputSchema: { type: 'object', properties: { itemId: S_STR }, required: ['itemId'], additionalProperties: false },
      annotations: ANN.replaceLocal, outputSchema: output({ ok: S_BOOL, list: S_OBJ }, ['ok', 'list']),
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_lists_link_task', title: 'Link a task to a list',
      description: 'Relate an existing Totem task to a list. This is a reference only; checking list items never completes the task.',
      inputSchema: { type: 'object', properties: { listId: S_STR, todoId: S_STR }, required: ['listId', 'todoId'], additionalProperties: false },
      annotations: ANN.appendLocal, outputSchema: output({ ok: S_BOOL, list: S_OBJ }, ['ok', 'list']),
      voice: { chat: true },
    },
    {
      name: 'totem_lists_unlink_task', title: 'Unlink a task from a list',
      description: 'Remove a list-to-task relationship without changing either record.',
      inputSchema: { type: 'object', properties: { listId: S_STR, todoId: S_STR }, required: ['listId', 'todoId'], additionalProperties: false },
      annotations: ANN.replaceLocal, outputSchema: output({ ok: S_BOOL, list: S_OBJ }, ['ok', 'list']),
      voice: { chat: true },
    },
  ],
}
