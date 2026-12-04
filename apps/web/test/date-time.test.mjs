import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CAIRO_TIMEZONE,
  appointmentTime,
  cairoCalendarDate,
  cairoSlotToUtcIso,
  formatCairoDate,
  formatCairoDateTime,
  formatCallWindow,
} from '../lib/date-time.ts';

test('formats same-day call windows in Africa/Cairo without Intl option errors', () => {
  assert.equal(CAIRO_TIMEZONE, 'Africa/Cairo');
  // 2026-12-03 16:55 UTC -> 18:55 Cairo (UTC+2) to 17:30 UTC -> 19:30 Cairo
  const formatted = formatCallWindow(
    '2026-12-03T16:55:00.000Z',
    '2026-12-03T17:30:00.000Z',
  );
  assert.match(formatted, /^Dec 3, 2026, 6:55 PM to 7:30 PM /);
  assert.match(formatted, /(GMT\+2|EET) \(Cairo\)$/);
});

test('includes end calendar date when call window crosses midnight in Cairo', () => {
  // 2026-12-03 21:55 UTC -> Dec 3, 11:55 PM Cairo; 22:30 UTC -> Dec 4, 12:30 AM Cairo
  const formatted = formatCallWindow(
    '2026-12-03T21:55:00.000Z',
    '2026-12-03T22:30:00.000Z',
  );
  assert.match(
    formatted,
    /^Dec 3, 2026, 11:55 PM to Dec 4, 2026, 12:30 AM (GMT\+2|EET) \(Cairo\)$/,
  );
});

test('formats appointment, chat, notification, review, and slot timestamps in Cairo time', () => {
  const iso = '2026-12-03T15:00:00.000Z'; // 5:00 PM Cairo
  assert.match(appointmentTime(iso), /Thu, Dec 3, 5:00 PM/);
  assert.match(
    appointmentTime(iso, 'UTC', true, false),
    /Thu, Dec 3, 5:00 PM (GMT\+2|EET) \(Cairo\)$/,
  );
  assert.match(
    appointmentTime(iso, 'UTC', false, true),
    /Thu, Dec 3, 2026, 5:00 PM/,
  );
  assert.match(
    appointmentTime(iso, 'UTC', true, true),
    /Thu, Dec 3, 2026, 5:00 PM (GMT\+2|EET) \(Cairo\)$/,
  );
  assert.ok(formatCairoDateTime(iso, 'short').includes('5:00'));
  assert.ok(formatCairoDateTime(iso, 'medium').includes('Dec 3, 2026'));
  assert.equal(formatCairoDate(iso), 'Dec 3, 2026');
  assert.equal(cairoCalendarDate(iso), '2026-12-03');
  assert.equal(cairoSlotToUtcIso('2026-12-03', '17:00'), iso);
});

test('handles invalid date strings gracefully without throwing RangeError', () => {
  assert.equal(formatCallWindow('invalid', '2026-12-03T17:30:00.000Z'), '');
  assert.equal(appointmentTime('not-a-date'), '');
  assert.equal(formatCairoDateTime(''), '');
  assert.equal(formatCairoDate('bad'), '');
  assert.equal(cairoCalendarDate('bad'), '');
});
