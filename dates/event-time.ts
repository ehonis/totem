import { zonedToUtc } from '../jobs/schedule.ts';
import { isDayKey } from './day-keys.ts';

const TIME = /^(\d{4}-\d{2}-\d{2})([T ])(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * A calendar event's date and time as an instant, or null when it is not exactly that:
 * a time guessed from "02:30 PM" would be saved, and its guests told, hours off. One that
 * names no zone is on the owner's clock (`tz`), never the server's, which is UTC under Docker.
 */
export function eventInstant(value: unknown, tz: string): Date | null {
  const m = TIME.exec(String(value ?? '').trim());
  if (!m) return null;
  const [, day, separator, hour, minute, second = '00', zone] = m;
  if (!isDayKey(day) || +hour > 23 || +minute > 59 || +second >= 60) return null;
  // "2026-07-10 09:00-10:00" may be nine to ten, or nine in Hawaii.
  if (separator === ' ' && !m[5] && zone?.startsWith('-')) return null;
  if (zone) {
    const at = new Date(`${day}T${hour}:${minute}:${second}${zone.toUpperCase()}`);
    return Number.isNaN(at.getTime()) ? null : at;
  }
  const [year, month, date] = day.split('-').map(Number);
  return new Date(zonedToUtc({ year, month, day: date, hour: +hour, minute: +minute }, tz) + Math.round(+second * 1000));
}
