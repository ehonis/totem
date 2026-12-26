/**
 * Away spans for agents: read them, and propose a new one through the inbox.
 *
 * There is deliberately no create, update or delete tool. A trip found in an email or a
 * calendar invite is an inference, and AGENTS.md §5 makes anything inferred confirm-only:
 * `totem_away_propose` stages an `away` inbox item and the span exists only once the owner
 * accepts it. The bridge registers these on /mcp; the gateway re-serves them as away__*.
 */

import { todayKey } from '../dates/day-keys.ts';
import { awayOn } from './days.ts';
import { normalizeSpan } from './store.ts';

/**
 * `store` is read only here (snapshot). `stage` is the bridge's inbox stager; it is the
 * only way a span leaves this module.
 */
export function createAwayMcpTools({ store, stage, tz, now = () => new Date(), fetchedAt = () => new Date().toISOString() }: {
  store?: any, stage?: (span: any, session?: any) => any, tz?: string, now?: () => Date, fetchedAt?: () => string,
} = {}) {
  if (!store || typeof store.snapshot !== 'function') throw new TypeError('createAwayMcpTools requires store');
  if (typeof stage !== 'function') throw new TypeError('createAwayMcpTools requires stage');
  const stamp = (body) => ({ ...body, fetchedAt: fetchedAt() });
  return {
    async totem_away_list(input: Record<string, any> = {}) {
      const today = todayKey(now(), tz);
      const all = store.snapshot();
      const spans = input.includePast ? all : all.filter((s) => s.end >= today);
      return stamp({ today, awayToday: awayOn(all, today), spans, count: spans.length });
    },

    async totem_away_propose(input: Record<string, any> = {}, session?) {
      const span = normalizeSpan(input);
      const why = String(input.why || '').trim();
      if (why.length < 8) throw new Error('why is required: say which email or event shows the owner is away');
      const same = store.snapshot().find((s) => s.start === span.start && s.end === span.end);
      if (same) {
        return stamp({ staged: false, created: false, span, alreadyListed: same, alreadyProposed: null, nextStep: 'Already listed; nothing to propose.' });
      }
      // The session goes along so the proposal remembers the chat that asked (chat/inbox-outcome.ts).
      const staged = await stage({ ...span, why, src: session?.actor ?? session?.client ?? 'mcp' }, session);
      if (staged.alreadyProposed) {
        const { id, status } = staged.alreadyProposed;
        return stamp({
          staged: false, created: false, span, alreadyListed: null, alreadyProposed: { id, status },
          nextStep: status === 'open' ? `Already waiting in the inbox as ${id}.` : `The owner already ${status} ${id}; do not propose these dates again.`,
        });
      }
      return stamp({
        id: staged.id, staged: true, created: false, span, alreadyListed: null, alreadyProposed: null,
        nextStep: 'Tell the owner it is waiting in the Totem inbox to accept. Do not treat these dates as away until then.',
      });
    },
  };
}
