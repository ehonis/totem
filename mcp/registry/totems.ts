// The owner's totems, brought into a chat: totems__ask runs one on its own account with its
// memory and tools, and its answer shows in the chat under its name (totems/core.ts).
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const totems: ToolFamily = {
  id: 'totems',
  gateway: 'bridge',
  about: 'The owner\'s totems (standing agents), asked in a chat, via the Totem bridge',
  tools: [
    {
      name: 'totem_totems_list',
      title: 'List the owner\'s totems',
      description:
        'The owner\'s totems: standing agents with one job each, their own memory and tools. Each row says what it does, '
        + 'whether it can be asked (agent totems can; built-in jobs cannot), whether it is already in the given chat, and its last run. '
        + 'Use it to find the totem whose job matches what the owner wants, then ask it with totem_totems_ask.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Topic words matched against names, summaries and jobs. Omit for all.' },
          chat: { type: 'string', description: 'This chat\'s id, to mark which totems are already in it.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        total: S_NUM,
        totems: S_LIST('id, name, summary, kind, askable, inChat, enabled, schedule, job (its instructions, clipped), lastRun {status, at, preview}.'),
      }, { required: ['fetchedAt', 'total', 'totems'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_totems_ask',
      title: 'Ask a totem',
      description:
        'Ask one of the owner\'s totems something in this chat. It runs on its own account and model with its memory and tools, '
        + 'answers in the first person, and joins the chat (a group chat). Its answer is shown in the chat under its name, so do not '
        + 'repeat it; build on it. Waits up to about 45 seconds: if status is "working", call totem_totems_wait with the askId. '
        + 'Several can work at once (up to 3 per chat): ask them all, then wait for each.',
      inputSchema: {
        type: 'object',
        properties: {
          chat: { type: 'string', description: 'This chat\'s id.' },
          totem: { type: 'string', description: 'The totem\'s id, from totem_totems_list or the chat\'s member list.' },
          message: { type: 'string', description: 'What you need from it, self-contained: it sees the last few messages of the chat, not your reasoning.' },
        },
        required: ['chat', 'totem', 'message'],
        additionalProperties: false,
      },
      outputSchema: out({
        askId: S_STR,
        status: { ...S_STR, description: 'done, working (call totem_totems_wait) or error.' },
        totem: { ...S_OBJ, description: 'id, name, icon.' },
        reply: { ...S_STR, description: 'Its answer, as shown in the chat.' },
        error: S_STR,
        workingFor: { ...S_NUM, description: 'Seconds so far, while working.' },
      }, { required: ['fetchedAt', 'askId', 'status', 'totem'] }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      voice: { live: true },
    },
    {
      name: 'totem_totems_wait',
      title: 'Wait for a totem\'s answer',
      description: 'Wait for a totem\'s answer that totem_totems_ask returned as "working". Waits up to about 45 seconds; call again while it is still working.',
      inputSchema: {
        type: 'object',
        properties: { askId: { type: 'string', description: 'The askId totem_totems_ask returned.' } },
        required: ['askId'],
        additionalProperties: false,
      },
      outputSchema: out({
        askId: S_STR, status: S_STR, totem: S_OBJ, reply: S_STR, error: S_STR, workingFor: S_NUM,
      }, { required: ['fetchedAt', 'askId', 'status', 'totem'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_totems_invite',
      title: 'Bring totems into a chat',
      description: 'Bring totems into this chat without asking them anything yet, so the owner can talk to them here. Asking one with totem_totems_ask brings it in too.',
      inputSchema: {
        type: 'object',
        properties: {
          chat: { type: 'string', description: 'This chat\'s id.' },
          totems: { type: 'array', items: { type: 'string' }, description: 'Totem ids.' },
        },
        required: ['chat', 'totems'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, members: { type: 'array', items: S_STR } }, { required: ['fetchedAt', 'ok', 'members'] }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      voice: { live: true },
    },
  ],
}
