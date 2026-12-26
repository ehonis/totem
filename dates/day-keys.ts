/**
 * Local days as `YYYY-MM-DD` keys: today, and stepping from one day to the next.
 *
 * A day key is the shape `todos.due_date` stores. Once "today" has been resolved to a
 * local day key, everything else here is plain calendar arithmetic that no time zone can
 * perturb, which is why DST cannot move a day: step with `addDays`, never by adding
 * 24 hours to an instant.
 */

import { localParts } from '../jobs/schedule.ts';

export const DEFAULT_TIME_ZONE = process.env.MORNING_BRIEFING_TZ || 'America/New_York';

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (value, width = 2) => String(value).padStart(width, '0');

/** Today where you are, as a day key. The only function here that knows about clocks. */
export function todayKey(now: Date | number = new Date(), tz = DEFAULT_TIME_ZONE) {
  const p = localParts(now instanceof Date ? now.getTime() : now, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function isDayKey(value) {
  if (typeof value !== 'string') return false;
  const m = DAY_KEY.exec(value);
  if (!m) return false;
  // Round-trip through the calendar so 2026-02-31 fails rather than silently rolling.
  return keyOf(calendarDate(+m[1], +m[2], +m[3])) === value;
}

// A UTC Date used purely as a calendar. Nothing here is ever rendered as an instant or
// compared against a clock, so the zero-offset is an implementation detail, not a claim
// about when the day starts.
const calendarDate = (year, month, day) => new Date(Date.UTC(year, month - 1, day));

const dateOf = (key) => {
  const m = DAY_KEY.exec(String(key));
  if (!m) throw new Error(`not a day key: ${key}`);
  return calendarDate(+m[1], +m[2], +m[3]);
};

const keyOf = (date) =>
  `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

/** `n` days after a day key; negative goes back. */
export function addDays(key, n) {
  const d = dateOf(key);
  d.setUTCDate(d.getUTCDate() + n);
  return keyOf(d);
}

/** 0 = Sunday … 6 = Saturday, matching `localParts().weekday` and `Date#getDay`. */
export function weekdayOf(key) {
  return dateOf(key).getUTCDay();
}
