import { gatewayToolName } from '../mcp/registry/index.ts';
import { lists } from '../mcp/registry/lists.ts';
import { descriptor } from '../mcp/registry/tool.ts';
import { ListDomainError } from './errors.ts';

export function createListMcpTools({ service, fetchedAt = () => new Date().toISOString() }: { service?: any; fetchedAt?: () => string } = {}) {
  if (!service) throw new TypeError('createListMcpTools requires service');
  const required = (input, field) => {
    if (!input?.[field]) throw new ListDomainError(`MISSING_${field.toUpperCase()}`, `${field} is required.`);
    return input[field];
  };
  const context = (session, reason) => ({ actor: session?.actor ?? session?.client ?? 'mcp', reason: `mcp: ${reason}` });
  const stamp = (body) => ({ ...body, fetchedAt: fetchedAt() });
  return {
    async totem_lists_list(input: any = {}) {
      if (input.id) return stamp({ list: await service.getList(input.id) });
      const lists = await service.listLists();
      return stamp({ lists, count: lists.length });
    },
    async totem_lists_create(input: any = {}, session?) {
      return stamp({ ok: true, ...(await service.createList(input, context(session, 'create list'))) });
    },
    async totem_lists_update(input: any = {}, session?) {
      const { id, ...patch } = input;
      return stamp({ ok: true, ...(await service.updateList(required(input, 'id'), patch, context(session, 'update list'))) });
    },
    async totem_lists_delete(input: any = {}, session?) {
      return stamp(await service.deleteList(required(input, 'id'), context(session, 'delete list')));
    },
    async totem_lists_add_items(input: any = {}, session?) {
      const items = input.items ?? (input.text ? [{ text: input.text }] : null);
      return stamp({ ok: true, ...(await service.addItems(required(input, 'listId'), items, context(session, 'add list items'))) });
    },
    async totem_lists_update_item(input: any = {}, session?) {
      const { itemId, ...patch } = input;
      return stamp({ ok: true, ...(await service.updateItem(required(input, 'itemId'), patch, context(session, 'update list item'))) });
    },
    async totem_lists_delete_item(input: any = {}, session?) {
      return stamp({ ok: true, ...(await service.deleteItem(required(input, 'itemId'), context(session, 'delete list item'))) });
    },
    async totem_lists_link_task(input: any = {}, session?) {
      return stamp({ ok: true, ...(await service.linkTodo(required(input, 'listId'), required(input, 'todoId'), context(session, 'link task to list'))) });
    },
    async totem_lists_unlink_task(input: any = {}, session?) {
      return stamp({ ok: true, ...(await service.unlinkTodo(required(input, 'listId'), required(input, 'todoId'), context(session, 'unlink task from list'))) });
    },
  };
}

export function createListMcpClient(options) {
  const tools = createListMcpTools(options);
  const definitions = lists.tools.map((tool) => ({ ...descriptor(tool), name: gatewayToolName(lists, tool.name) }));
  const names = new Set(definitions.map((tool) => tool.name));
  return {
    async start() {}, async listTools() { return definitions; },
    async callTool(name, args) {
      if (!names.has(name)) throw new Error(`unknown list tool: ${name}`);
      const payload = await tools[`totem_lists_${name}`](args, { actor: 'mcp-gateway' });
      return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
    },
    close() {},
  };
}
