// The habit tracker. On /mcp only.
import { ANN, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const habits: ToolFamily = {
  id: 'habits',
  tools: [
    {
      name: 'totem_get_habits',
      title: 'Read habits',
      description:
        'Read the owner\'s habit tracker: definitions, per-day logs, streaks and completion grids. '
        + 'Habits carry daily, weekly or monthly cadences, so "behind" is relative to the cadence, not the day.',
      inputSchema: {
        type: 'object',
        properties: {
          days: { type: 'number', description: 'History window in days. Default 371 (a full grid year).' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        habits: S_LIST('Habit definitions: id, name, cadence, target, streak.'),
        entries: { ...S_OBJ, description: 'Logs keyed by YYYY-MM-DD, then by habit id.' },
        days: { ...S_NUM, description: 'Size of the history window returned.' },
      }),
      annotations: ANN.readLocal,
      voice: { speaker: true, live: true },
    },
    {
      name: 'totem_log_habit',
      title: 'Log a habit',
      description:
        'Log a habit for a day. Get habit ids from totem_get_habits. Pass count to set an absolute value or '
        + 'delta to add to what is already there — delta is what you want for "I did one more". Defaults to '
        + 'today; future dates are rejected. A habit with sub-habits (others whose parentId is its id) is a group '
        + 'with no count of its own: pass complete true to mark all its hand-logged sub-habits done, false to clear '
        + 'them, or log a sub-habit by its own id.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Habit id from totem_get_habits. Required.' },
          date: { type: 'string', description: 'YYYY-MM-DD. Defaults to today. Cannot be in the future.' },
          count: { type: 'number', description: 'Set the count for that day to this absolute value.' },
          delta: { type: 'number', description: 'Add this to the existing count. Use a negative number to undo.' },
          complete: { type: 'boolean', description: 'Mark the habit done for the day, whatever its target is. On a group: true marks every hand-logged sub-habit done, false clears them.' },
          counts: { type: 'object', additionalProperties: { type: 'number' }, description: 'Groups only: set these sub-habits\' counts exactly, { "<sub-habit id>": n }.' },
          skips: { type: 'array', items: { type: 'string' }, description: 'Groups only, with counts: sub-habits whose day is a check-in "No" (count 0, answered).' },
          note: { type: 'string', description: 'A short note on the day\'s entry.' },
          value: { type: 'number', description: 'Numeric value for habits that track an amount rather than a count.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({
        habit: { ...S_OBJ, description: 'The habit definition.' },
        entry: { ...S_OBJ, description: 'The day\'s entry after the change: count, note, value.' },
        date: { ...S_STR, description: 'The day that was written, YYYY-MM-DD.' },
        stats: { ...S_OBJ, description: 'Recomputed streak and completion figures.' },
      }),
      annotations: ANN.editLocal,
      audit: 'habit.log',
      voice: { live: true },
    },
  ],
}
