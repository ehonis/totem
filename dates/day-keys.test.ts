import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addDays, isDayKey, todayKey, weekdayOf } from './day-keys.ts';

const TZ = 'America/New_York';

test('the local day is the local day, not the UTC one', () => {
  // 00:30 UTC on the 16th is still 20:30 on the 15th in Eastern.
  const lateEvening = new Date('2026-09-16T00:30:00Z');
  assert.equal(todayKey(lateEvening, TZ), '2026-09-15');
  assert.equal(todayKey(lateEvening, 'UTC'), '2026-09-16');
  assert.equal(todayKey(lateEvening.getTime(), TZ), '2026-09-15');
});

test('stepping days survives both DST changes, month ends and leap years', () => {
  assert.equal(addDays('2026-11-01', 1), '2026-11-02');
  assert.equal(addDays('2026-03-07', 1), '2026-03-08');
  assert.equal(addDays('2026-03-08', 1), '2026-03-09');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.throws(() => addDays('tomorrow', 1), /not a day key/);
});

test('weekdays count from Sunday', () => {
  assert.equal(weekdayOf('2026-09-15'), 2);
  assert.equal(weekdayOf('2026-09-20'), 0);
});

test('a day key must be a real day', () => {
  assert.ok(isDayKey('2024-02-29'));
  assert.ok(!isDayKey('2026-02-31'));
  assert.ok(!isDayKey('2026-13-01'));
  assert.ok(!isDayKey('2026-9-1'));
  assert.ok(!isDayKey('not a date'));
  assert.ok(!isDayKey(20260915));
});
