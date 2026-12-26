// The owner's trips and days off: read them, and propose one through the inbox. There is no
// write tool: a trip found in an email is an inference, and only he confirms it (away/mcp.ts).
import { AWAY_KINDS } from '../../away/days.ts'
import { ANN, S_BOOL, S_NUM, S_OBJ, S_STR, output, type ToolFamily } from './tool.ts'

const NULLABLE_O = { type: ['object', 'null'] }
const DAY = { type: 'string', description: 'A local date, YYYY-MM-DD. Resolve relative dates against the date table first.' }

export const away: ToolFamily = {
  id: 'away',
  gateway: 'bridge',
  about: 'The owner\'s away spans (trips, days off), via the Totem bridge',
  gatewayInstructions: 'away__list reads the owner\'s trips and days off; away__propose only stages a new one in the '
    + 'Totem inbox for the owner to accept, so treat proposed dates as unconfirmed.',
  tools: [
    {
      name: 'totem_away_list',
      title: 'Read away spans',
      description:
        'The owner\'s away spans (trips, days off): today\'s, if any, and those still to come. Check this before '
        + 'scheduling, dating a task or planning a reminder. includePast also returns finished spans.',
      inputSchema: { type: 'object', properties: { includePast: S_BOOL }, additionalProperties: false },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({
        today: { ...S_STR, description: 'Today as YYYY-MM-DD in the owner\'s time zone.' },
        awayToday: { ...NULLABLE_O, description: 'The span covering today, or null.' },
        spans: { type: 'array', items: S_OBJ, description: '{ id, start, end, label, kind, note? }, start and end inclusive.' },
        count: S_NUM,
      }, ['today', 'spans', 'count']),
    },
    {
      name: 'totem_away_propose',
      title: 'Propose an away span (owner confirms)',
      description:
        'Propose a trip or day off for the owner to confirm. This does NOT add it: it lands in the Totem inbox as an '
        + '`away` proposal and becomes an away span only when the owner accepts it. Use it when an email, a booking or '
        + 'the calendar shows the owner will be away on dates not already listed by totem_away_list. The same dates are '
        + 'proposed once: a repeat returns the earlier proposal (open, accepted or denied) instead. start and end are '
        + `inclusive local dates; kind is one of ${AWAY_KINDS.join(', ')}. why says what the evidence is, for the owner to read.`,
      inputSchema: {
        type: 'object',
        properties: {
          start: DAY,
          end: { ...DAY, description: 'Last away day, inclusive. Defaults to start.' },
          label: { ...S_STR, description: 'Short name, e.g. "Lisbon" or "Thanksgiving". Shown on the calendar.' },
          kind: { type: 'string', enum: AWAY_KINDS },
          note: { ...S_STR, description: 'Optional detail kept with the span (flight times, who to call).' },
          why: { ...S_STR, description: 'The evidence, in a sentence: which email or event shows this. Required.' },
        },
        required: ['start', 'label', 'why'],
        additionalProperties: false,
      },
      annotations: ANN.stageLocal,
      voice: { chat: true, live: true },
      outputSchema: output({
        id: { ...S_STR, description: 'The inbox P-id of the proposal.' },
        staged: { ...S_BOOL, description: 'True when it is waiting in the inbox.' },
        created: { ...S_BOOL, description: 'Always false: only the owner accepting it creates the span.' },
        span: S_OBJ,
        alreadyListed: { ...NULLABLE_O, description: 'An existing span with the same dates; nothing was staged.' },
        alreadyProposed: { ...NULLABLE_O, description: '{ id, status } of an earlier proposal for the same dates (open, accepted or denied); nothing was staged.' },
        nextStep: S_STR,
      }, ['staged', 'created']),
    },
  ],
}
