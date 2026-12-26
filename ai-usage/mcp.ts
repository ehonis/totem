/**
 * AI subscription usage for agents: the live meters, the recorded history and the
 * limit report (ai-usage/report.ts). Read-only. The bridge registers these on
 * /mcp as totem_usage_*; the gateway re-serves them as usage__*.
 *
 * Nothing here can change a login, refresh a token or spend a vendor's rate limit:
 * get_current reads the poller's last snapshot, and the history is CLIProxy's own
 * record, read through the same management call the CLIProxy tab's graphs use.
 */

import {
  HISTORY_MAX_DAYS, clampDays, downsampleHistory, limitReport, localStamp, selectSamples, summarizeCurrent,
} from './report.ts';
import { buildForecast, buildPlan } from './forecast.ts';

const HISTORY_TTL_MS = 60_000;

/**
 * `snapshot()` answers what /api/ai-usage does. `history()` answers CLIProxy's
 * normalised history ({ supported, samples }). `accounts()` lists every account the
 * poller knows, hidden ones included, so history can be named. `configured()` says
 * whether CLIProxy is set up. `redact` scrubs error text.
 */
export function createUsageMcpTools({
  snapshot, history, accounts = () => [], configured = () => true, tz = 'UTC',
  now = () => Date.now(), redact = (s) => s,
}: {
  snapshot?: () => any; history?: () => any; accounts?: () => any[]; configured?: () => boolean;
  tz?: string | (() => string); now?: () => number; redact?: (s: any) => any;
} = {}) {
  if (typeof snapshot !== 'function') throw new TypeError('createUsageMcpTools requires snapshot');
  if (typeof history !== 'function') throw new TypeError('createUsageMcpTools requires history');
  const zone = () => (typeof tz === 'function' ? tz() : tz);

  // A report and a history call in one turn read the proxy once.
  let cached = null;
  async function readHistory() {
    const at = now();
    if (cached && at - cached.at < HISTORY_TTL_MS) return cached.value;
    const value = await history();
    cached = { at, value };
    return value;
  }

  const names = () => new Map((accounts() || []).map((a) => [a.id, String(a.displayName || a.label || a.id)]));

  async function samplesFor(input, fallbackDays) {
    if (!configured()) {
      return { reason: 'CLIProxy is not set up, so no usage history is recorded. Use the current-usage tool for live readings.' };
    }
    let body;
    try {
      body = await readHistory();
    } catch (err) {
      return { reason: `CLIProxy's history could not be read: ${redact(String(err?.message || err)).slice(0, 200)}` };
    }
    if (!body?.supported) {
      return { reason: 'This CLIProxy keeps no quota history (no /quota/history endpoint), so only live readings exist.' };
    }
    const to = now();
    const from = to - clampDays(input.days, fallbackDays) * 86400_000;
    const provider = ['claude', 'codex', 'antigravity'].includes(input.provider) ? input.provider : null;
    const accountId = typeof input.accountId === 'string' && input.accountId.trim() ? input.accountId.trim() : null;
    return { from, to, samples: selectSamples(body.samples, { from, to, provider, accountId }), provider, accountId };
  }

  // The forecast reads the live snapshot plus a week of history: the pace needs a few
  // hours, the weekly-per-5-hour ratio the week. Without history every login is idle.
  async function forecastInputs() {
    const snap = await snapshot();
    const got = await samplesFor({ days: 7 }, 7);
    if (got.reason) return { snap, samples: [], note: `${got.reason} So every login is projected idle: resets and what is left now are real, the pace is not.` };
    return { snap, samples: got.samples, note: null };
  }
  const forecastOptions = (input) => ({
    now: now(), tz: zone(),
    burnWindowHours: input.burnWindowHours, futureFactor: input.futureFactor, horizonHours: input.horizonHours, pace: input.pace,
    quietHours: input.quietHours, offDays: input.offDays,
  });
  const withState = (out, snap, note) => ({
    ...out,
    ...(note ? { historyNote: note } : {}),
    ...(snap?.ok === false ? { error: redact(String(snap.error || 'AI usage polling is unavailable')) } : {}),
  });

  return {
    async totem_usage_get_current(input: any = {}): Promise<any> {
      const snap = await snapshot();
      const provider = ['claude', 'codex', 'antigravity', 'cursor'].includes(input.provider) ? input.provider : null;
      const out = summarizeCurrent(snap, { tz: zone(), now: now(), provider, redact });
      return snap?.ok === false ? { ...out, error: redact(String(snap.error || 'AI usage polling is unavailable')) } : out;
    },

    async totem_usage_get_history(input: any = {}) {
      const got = await samplesFor(input, 7);
      if (got.reason) return { supported: false, reason: got.reason, accounts: [] };
      const maxPoints = Math.min(2000, Math.max(50, Number(input.maxPoints) || 400));
      const { bucketMinutes, accounts: list } = downsampleHistory(got.samples, { from: got.from, to: got.to, tz: zone(), names: names(), maxPoints });
      const range = { from: localStamp(got.from, zone()), to: localStamp(got.to, zone()), days: Math.round((got.to - got.from) / 8640_000) / 10 };
      return { supported: true, timeZone: zone() || 'UTC', range, bucketMinutes, accounts: list };
    },

    async totem_usage_forecast(input: any = {}) {
      const { snap, samples, note } = await forecastInputs();
      const out = buildForecast(snap, samples, { ...forecastOptions(input), provider: ['claude', 'codex', 'antigravity'].includes(input.provider) ? input.provider : null });
      return withState(out, snap, note);
    },

    async totem_usage_plan(input: any = {}) {
      const { snap, samples, note } = await forecastInputs();
      const out = buildPlan(snap, samples, {
        ...forecastOptions(input),
        size: input.size,
        fiveHourPct: input.fiveHourPct,
        weeklyPct: input.weeklyPct,
        provider: input.provider,
        accountId: input.accountId,
        reservePct: input.reservePct,
        notBefore: input.notBefore,
        afterHours: input.afterHours,
        deadline: input.deadline,
        withinHours: input.withinHours,
      });
      return withState(out, snap, note);
    },

    async totem_usage_get_limits(input: any = {}) {
      const got = await samplesFor(input, HISTORY_MAX_DAYS);
      if (got.reason) return { supported: false, reason: got.reason, summary: [got.reason], accounts: [], providers: [], noHistory: [], method: [] };
      const snap = await snapshot().catch(() => null);
      const known = (accounts() || []).filter((a) => (!got.provider || a.backend === got.provider) && (!got.accountId || a.id === got.accountId));
      const report = limitReport(got.samples, {
        from: got.from, to: got.to, now: now(), tz: zone(), names: names(), known, providerNames: snap?.providers || {},
      });
      return { supported: true, ...report };
    },
  };
}
