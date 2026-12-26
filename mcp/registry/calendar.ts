// The owner's Google calendars. On /mcp only.
import { ANN, S_LIST, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const calendar: ToolFamily = {
  id: 'calendar',
  tools: [
    {
      name: 'totem_get_calendar',
      title: 'Read calendar',
      description:
        'Read the owner\'s calendar across all connected Google accounts. Either pass an explicit '
        + 'start/end ISO date range, or days to look ahead from today.',
      inputSchema: {
        type: 'object',
        properties: {
          days: { type: 'number', description: 'Days ahead from today. Default 7. Ignored if start and end are given.' },
          start: { type: 'string', description: 'ISO date (YYYY-MM-DD) range start.' },
          end: { type: 'string', description: 'ISO date (YYYY-MM-DD) range end.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        events: S_LIST('Events across all connected Google accounts. `id` is a composite "account:eventId" — pass it back verbatim to totem_update_event.'),
        range: { ...S_OBJ, description: 'The window actually queried.' },
        accounts: { type: 'array', items: S_STR, description: 'Connected account labels.' },
      }),
      annotations: ANN.readRemote,
      voice: { speaker: true, live: true },
    },
    {
      name: 'totem_create_event',
      title: 'Create a calendar event',
      description:
        'Create a Google Calendar event. `when` is parsed the same way as Totem\'s inbox proposals: an ISO '
        + 'datetime, "YYYY-MM-DD HH:MM", or a plain YYYY-MM-DD for an all-day event. Call totem_get_status '
        + 'or totem_get_calendar first if you need to know which accounts are connected.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Event title. Required.' },
          when: { type: 'string', description: 'When it happens. Required. ISO datetime, "YYYY-MM-DD HH:MM", or YYYY-MM-DD for all-day.' },
          description: { type: 'string', description: 'Event body.' },
          account: { type: 'string', description: 'Which connected Google account. Defaults to the primary one.' },
        },
        required: ['title', 'when'],
        additionalProperties: false,
      },
      outputSchema: out({ event: { ...S_OBJ, description: 'The created event. `id` is the composite "account:eventId".' } }, { required: ['fetchedAt', 'event'] }),
      annotations: ANN.addRemote,
      audit: 'event.create',
      voice: { live: true },
    },
    {
      name: 'totem_update_event',
      title: 'Move or edit an event',
      description:
        'Move or edit an existing calendar event. The id is the composite id from totem_get_calendar '
        + '(it carries which account the event lives in). This is a full replace of title/start/end, not a '
        + 'patch, so read the event first and pass back every field you want kept. Attendees are notified.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Composite event id from totem_get_calendar. Required.' },
          title: { type: 'string', description: 'Event title. Required — pass the existing one if unchanged.' },
          start: { type: 'string', description: 'ISO datetime, or YYYY-MM-DD when allDay. Required.' },
          end: { type: 'string', description: 'ISO datetime, or YYYY-MM-DD when allDay. Required.' },
          allDay: { type: 'boolean', description: 'Treat start/end as whole dates.' },
          location: { type: 'string', description: 'Location. Cleared if omitted.' },
          description: { type: 'string', description: 'Event body. Cleared if omitted.' },
        },
        required: ['id', 'title', 'start', 'end'],
        additionalProperties: false,
      },
      outputSchema: out({ event: { ...S_OBJ, description: 'The event after the edit. Attendees have been notified.' } }),
      annotations: ANN.editRemote,
      audit: 'event.update',
      voice: { live: true },
    },
  ],
}
