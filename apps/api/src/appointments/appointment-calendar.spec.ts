import {
  calendarDay,
  calendarDayStart,
  nextCalendarDay,
} from './appointment-calendar';

describe('Appointment calendar boundaries', () => {
  it('uses the clinic calendar day when it differs from UTC', () => {
    expect(calendarDay(new Date('2026-12-01T22:30:00Z'), 'Africa/Cairo')).toBe(
      '2026-12-02',
    );
    expect(calendarDayStart('2026-12-02', 'Africa/Cairo').toISOString()).toBe(
      '2026-12-01T22:00:00.000Z',
    );
  });

  it('uses civil dates across a daylight-saving transition', () => {
    const day = '2026-03-08';
    const start = calendarDayStart(day, 'America/New_York');
    const end = calendarDayStart(nextCalendarDay(day), 'America/New_York');
    expect(start.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(end.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });
});
