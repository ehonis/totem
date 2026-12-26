// AI subscription usage (Claude, Codex, Grok Build), how often each account hit a cap, and
// where usage is heading. Read-only: the poller and CLIProxy's history live in the bridge
// (ai-usage/mcp.ts).
import { BURN_WINDOW_MAX_HOURS, FORECAST_DEFAULTS, HORIZON_MAX_HOURS, JOB_SIZES, PACES } from '../../ai-usage/forecast.ts'
import { HISTORY_MAX_DAYS } from '../../ai-usage/report.ts'
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, output, type ToolFamily } from './tool.ts'

const PROVIDER = { type: 'string', enum: ['claude', 'codex', 'antigravity', 'cursor'], description: 'Only this provider.' }
const ACCOUNT = { type: 'string', description: 'Only this account: an accountId from totem_usage_get_current or an earlier answer.' }
const days = (fallback) => ({
  type: 'number', minimum: 0.05, maximum: HISTORY_MAX_DAYS,
  description: `Days back from now, at most ${HISTORY_MAX_DAYS} (all CLIProxy keeps). Default ${fallback}.`,
})

const WHEN = 'Use for questions about AI subscription usage, quotas, rate limits or hitting limits (Claude, Codex, Antigravity, Grok Build).'
const SCHEDULE = 'Use before scheduling or starting AI work (a totem, a job, sub-agents, a long run) to pick when and on which provider it fits.'

// The forecast's tuning, shared by both forecast tools. Defaults match the CLIProxy tab's graphs.
const FORECAST_INPUTS = {
  burnWindowHours: {
    type: 'number', minimum: 1, maximum: BURN_WINDOW_MAX_HOURS,
    description: `Hours of readings the pace is measured over. Default ${FORECAST_DEFAULTS.burnWindowHours}, as the dashboard's graphs; 24 smooths a bursty day.`,
  },
  pace: {
    type: 'string', enum: [...PACES],
    description: 'Which pace to project: blend (default) runs the recent pace for 5 h, then each login\'s 7-day average; recent runs the recent pace throughout, as the dashboard\'s graphs (pessimistic past a few hours); week runs the 7-day average.',
  },
  futureFactor: { type: 'number', minimum: 0, maximum: 5, description: 'Multiply the measured pace from now on: 1 same (default), 2 double, 0.5 half, 0 nothing else runs.' },
  quietHours: { type: 'string', description: 'A nightly block with no use, in the owner\'s local hours, "start-end" (e.g. "23-7"). Default none: the pace runs around the clock.' },
  offDays: { type: 'array', items: { type: ['string', 'number'] }, description: 'Weekdays with no use: "Sat", "Sun" or 0–6 (0 = Sunday).' },
}
const TIME = { type: 'string', description: 'An ISO time with an offset, or "YYYY-MM-DD HH:MM" in the owner\'s time zone.' }

export const usage: ToolFamily = {
  id: 'usage',
  gateway: 'bridge',
  about: 'AI subscription usage, quotas and limit hits, via the Totem bridge',
  gatewayInstructions: 'For questions about AI subscription usage, quotas, rate limits or hitting limits (Claude, Codex, '
    + 'Grok Build), use usage__get_current for now, usage__get_history for the recorded readings and '
    + 'usage__get_limits for how often and how long each account was capped; pass its method lines on '
    + 'with its numbers. Before scheduling or starting AI work (a totem, a job, sub-agents, a long run), '
    + 'call usage__plan with the job\'s size for when and on which provider it fits, or usage__forecast for '
    + 'where each login\'s usage is heading and what would reset unused.',
  tools: [
    {
      name: 'totem_usage_get_current',
      title: 'Read AI usage now',
      description:
        `${WHEN} Every account Totem tracks right now: its provider, name and plan, each quota window's used %, `
        + 'when it resets (owner\'s local time) and its status (spent, low, ok, or no data), the account\'s state, and '
        + 'per provider how many accounts can still serve. A meter with no reading is "no data", never 0%.',
      inputSchema: { type: 'object', properties: { provider: PROVIDER }, additionalProperties: false },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({
        timeZone: S_STR,
        now: S_STR,
        updatedAt: { type: ['string', 'null'], description: 'When the poller last read the vendors.' },
        firstPollPending: S_BOOL,
        thresholds: S_OBJ,
        proxy: S_OBJ,
        accounts: S_LIST('{ id, provider, providerName, name, plan, source, state, headroomPct, limitedUntil, stale, error, readAt, meters[{ key, label, scope, usedPct, remainingPct, resetsAt, status }], summary }'),
        pools: S_LIST('Per provider: { accounts, usable, limited, errors, disabled, bestHeadroomPct, nextBackAt }'),
        error: S_STR,
      }, ['accounts']),
    },
    {
      name: 'totem_usage_get_history',
      title: 'Read AI usage history',
      description:
        `${WHEN} Recorded quota readings for the CLIProxy Claude and Codex logins over the last days (default 7, at most `
        + `${HISTORY_MAX_DAYS}), per account, bucketed so the answer stays small: each point is the highest used % of each `
        + 'window in that bucket. Grok Build and logins outside CLIProxy have no history. For how often a cap was hit, call '
        + 'totem_usage_get_limits instead of counting points.',
      inputSchema: {
        type: 'object',
        properties: {
          days: days(7),
          provider: { ...PROVIDER, enum: ['claude', 'codex', 'antigravity'] },
          accountId: ACCOUNT,
          maxPoints: { type: 'number', minimum: 50, maximum: 2000, description: 'Rough cap on points across all accounts. Default 400.' },
        },
        additionalProperties: false,
      },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({
        supported: S_BOOL,
        reason: S_STR,
        timeZone: S_STR,
        range: S_OBJ,
        bucketMinutes: S_NUM,
        accounts: S_LIST('{ accountId, provider, providerName, name, windows{ id: { label, minutes, scope } }, readings, firstReading, lastReading, points[{ at, <window>: used % }] }'),
      }, ['supported']),
    },
    {
      name: 'totem_usage_get_limits',
      title: 'Report AI usage limit hits',
      description:
        `${WHEN} Evidence for "where am I hitting limits, on which account, how often": per account and window, how many `
        + 'times the cap was reached (one per window period, not per reading), when, how long it stayed blocked until the '
        + 'reset, total blocked hours, peak and average peak %, busiest days and hours; per provider, how long every account '
        + 'was capped at once; what the data covers (range, gaps, accounts with no history) and how it was counted. Lead '
        + 'with its `summary` lines and keep `method` with any figure you pass on. Default the last 21 days.',
      inputSchema: {
        type: 'object',
        properties: { days: days(HISTORY_MAX_DAYS), provider: { ...PROVIDER, enum: ['claude', 'codex', 'antigravity'] }, accountId: ACCOUNT },
        additionalProperties: false,
      },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({
        supported: S_BOOL,
        reason: S_STR,
        timeZone: S_STR,
        range: S_OBJ,
        thresholds: S_OBJ,
        summary: { type: 'array', items: S_STR, description: 'One plain-English line per account.' },
        accounts: S_LIST('{ accountId, provider, providerName, name, coverage, windows[{ window, label, scope, periodsUsed, hits, blockedHours, peakPct, avgPeakPct, recentHits[] }], totalBlockedHours, busiest, summary }'),
        providers: S_LIST('{ provider, accountsWithHistory, capHits, accountBlockedHours, allAccountsBlockedHours, summary }'),
        noHistory: S_LIST('Accounts tracked live with no recorded history, and why.'),
        method: { type: 'array', items: S_STR, description: 'How every figure was counted. Pass it on with the numbers.' },
      }, ['supported']),
    },
    {
      name: 'totem_usage_forecast',
      title: 'Forecast AI usage',
      description:
        `${WHEN} ${SCHEDULE} Projects every Claude and Codex login forward at its recent pace (the same model as the `
        + 'dashboard\'s CLIProxy graphs): per login, each 5-hour and weekly window\'s % left, reset, pace in %/h, when it runs '
        + 'out before its reset, and how much would reset unused (spare a scheduled job can take at no cost); per provider, '
        + 'the pool\'s pace, when every login is capped at once and for how long, and the spare to use before resets. Lead '
        + 'with `summary`, and keep `method` with any figure you pass on. Default horizon 7 days.',
      inputSchema: {
        type: 'object',
        properties: {
          provider: { ...PROVIDER, enum: ['claude', 'codex', 'antigravity'] },
          horizonHours: { type: 'number', minimum: 1, maximum: HORIZON_MAX_HOURS, description: `How far ahead, in hours. Default ${FORECAST_DEFAULTS.horizonHours}.` },
          ...FORECAST_INPUTS,
        },
        additionalProperties: false,
      },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({
        timeZone: S_STR,
        now: S_STR,
        historyNote: S_STR,
        horizon: S_OBJ,
        assumptions: S_OBJ,
        summary: { type: 'array', items: S_STR, description: 'One line per provider pool or standalone login.' },
        providers: S_LIST('{ provider, pooled, accounts[], capacityPoolPct, usableNowPoolPct, pacePoolPctPerHour, weekAveragePoolPctPerHour, allCappedAt, allCappedInHours, blockedSpans[{ from, to, fromInHours, hours }], unservedPoolPct, spare[{ accountId, name, pct, before }], summary }'),
        accounts: S_LIST('{ accountId, provider, name, plan, source, pooled, poolShare, state, usableNowPct, binding, weeklyPerFiveHourPoint, windows[{ window, remainingPct, resetsAt, resetsInHours, startsOnFirstUse, pacePctPerHour, weekAveragePctPerHour, spentNow, runsOutAt, runsOutInHours, unusedAtResetPct }], modelCaps[], spareBeforeResetPct, fiveHourSparePct, summary }'),
        unprojected: S_LIST('Logins with nothing to project (switched off, or a monthly cycle like Grok Build), with their windows.'),
        method: { type: 'array', items: S_STR, description: 'How the projection was made. Pass it on with the numbers.' },
        error: S_STR,
      }, ['summary', 'providers', 'accounts']),
    },
    {
      name: 'totem_usage_plan',
      title: 'Plan when AI work fits',
      description:
        `${SCHEDULE} Given a job's size, says when it fits and on which provider and login, with everything else projected `
        + 'at its recent pace and a reserve left for the owner: now if there is room, otherwise the first time a reset makes '
        + 'room, preferring a login whose week would otherwise reset unused. Sizes are shares of one 5-hour window on the '
        + `provider's largest plan: small ${JOB_SIZES.small}% (a quick single-agent task), medium ${JOB_SIZES.medium}% (a focused `
        + `multi-step coding task, default), large ${JOB_SIZES.large}% (several sub-agents or a long session), full ${JOB_SIZES.full}% `
        + '(a whole window); or give fiveHourPct. Returns `best` (startAt local, startAtIso for a scheduler, startsNow), up '
        + 'to three alternatives and `summary`. A job bigger than one window comes back as tooBig: split it. Re-check just '
        + 'before starting; the answer moves with the pace.',
      inputSchema: {
        type: 'object',
        properties: {
          size: { type: 'string', enum: Object.keys(JOB_SIZES), description: 'How big the job is. Default medium.' },
          fiveHourPct: { type: 'number', minimum: 0.5, maximum: 1000, description: 'The job\'s cost as % of one 5-hour window on the largest plan; overrides size.' },
          weeklyPct: { type: 'number', minimum: 0, maximum: 100, description: 'The job\'s cost as % of a login\'s week, if known; otherwise derived from its 5-hour cost.' },
          provider: { ...PROVIDER, enum: ['claude', 'codex', 'antigravity'], description: 'Only this provider. Default: whichever fits first.' },
          accountId: ACCOUNT,
          reservePct: { type: 'number', minimum: 0, maximum: 90, description: 'Points of a 5-hour window to leave for the owner. Default 10.' },
          notBefore: TIME,
          afterHours: { type: 'number', minimum: 0, maximum: HORIZON_MAX_HOURS, description: 'Not before this many hours from now (instead of notBefore).' },
          deadline: TIME,
          withinHours: { type: 'number', minimum: 0.1, maximum: HORIZON_MAX_HOURS, description: 'Must start within this many hours (instead of deadline).' },
          horizonHours: { type: 'number', minimum: 1, maximum: HORIZON_MAX_HOURS, description: `How far ahead to look. Default ${FORECAST_DEFAULTS.horizonHours}.` },
          ...FORECAST_INPUTS,
        },
        additionalProperties: false,
      },
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({
        timeZone: S_STR,
        now: S_STR,
        historyNote: S_STR,
        job: S_OBJ,
        fits: S_BOOL,
        best: { type: ['object', 'null'], description: '{ provider, accountId, name, plan, pooled, startsNow, atEarliest, startAt, startAtIso, startInHours, fiveHourLeftPct, weeklyLeftPct, jobFiveHourPct, jobWeeklyPct, spareBeforeResetPct, why }' },
        alternatives: S_LIST('Other logins, same shape as best, earliest first.'),
        afterDeadline: { type: ['object', 'null'], description: 'When nothing fits before the deadline: the first fit after it, same shape as best.' },
        tooBig: S_LIST('Logins where the job is more than one 5-hour window.'),
        summary: S_STR,
        assumptions: S_OBJ,
        method: { type: 'array', items: S_STR },
        error: S_STR,
      }, ['fits', 'summary']),
    },
  ],
}
