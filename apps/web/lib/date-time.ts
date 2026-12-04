export const CAIRO_TIMEZONE = 'Africa/Cairo';

const appointmentFormatters = {
  base: new Intl.DateTimeFormat('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CAIRO_TIMEZONE,
  }),
  zone: new Intl.DateTimeFormat('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CAIRO_TIMEZONE,
    timeZoneName: 'short',
  }),
  year: new Intl.DateTimeFormat('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CAIRO_TIMEZONE,
  }),
  zoneYear: new Intl.DateTimeFormat('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CAIRO_TIMEZONE,
    timeZoneName: 'short',
  }),
};

const callWindowStartFormatter = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: CAIRO_TIMEZONE,
});

const callWindowEndTimeFormatter = new Intl.DateTimeFormat('en', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: CAIRO_TIMEZONE,
  timeZoneName: 'short',
});

const callWindowEndFullFormatter = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: CAIRO_TIMEZONE,
  timeZoneName: 'short',
});

const cairoShortDateTimeFormatter = new Intl.DateTimeFormat('en', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: CAIRO_TIMEZONE,
});

const cairoMediumDateTimeFormatter = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: CAIRO_TIMEZONE,
});

const cairoMediumDateFormatter = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeZone: CAIRO_TIMEZONE,
});

const cairoIsoDayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: CAIRO_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const cairoSlotPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: CAIRO_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function parseValidDate(input: Date | number | string): Date | null {
  const parsed = input instanceof Date ? input : new Date(input);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function cairoCalendarDate(input: Date | number | string): string {
  const date = parseValidDate(input);
  if (!date) return '';
  const parts = cairoIsoDayFormatter.formatToParts(date);
  const read = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${read('year')}-${read('month')}-${read('day')}`;
}

export function appointmentTime(
  date: string,
  _zone: string = CAIRO_TIMEZONE,
  withZone = false,
  withYear = false,
): string {
  void _zone;
  const parsed = parseValidDate(date);
  if (!parsed) return '';
  if (withZone && withYear) {
    return `${appointmentFormatters.zoneYear.format(parsed)} (Cairo)`;
  }
  if (withZone) {
    return `${appointmentFormatters.zone.format(parsed)} (Cairo)`;
  }
  if (withYear) return appointmentFormatters.year.format(parsed);
  return appointmentFormatters.base.format(parsed);
}

export function formatCallWindow(
  windowStart: string,
  windowEnd: string,
): string {
  const start = parseValidDate(windowStart);
  const end = parseValidDate(windowEnd);
  if (!start || !end) return '';
  const sameDay = cairoCalendarDate(start) === cairoCalendarDate(end);
  const endText = sameDay
    ? callWindowEndTimeFormatter.format(end)
    : callWindowEndFullFormatter.format(end);
  return `${callWindowStartFormatter.format(start)} to ${endText} (Cairo)`;
}

export function formatCairoDateTime(
  date: string,
  style: 'short' | 'medium' = 'medium',
): string {
  const parsed = parseValidDate(date);
  if (!parsed) return '';
  return style === 'short'
    ? cairoShortDateTimeFormatter.format(parsed)
    : cairoMediumDateTimeFormatter.format(parsed);
}

export function formatCairoDate(date: string): string {
  const parsed = parseValidDate(date);
  if (!parsed) return '';
  return cairoMediumDateFormatter.format(parsed);
}

export function cairoSlotToUtcIso(dateStr: string, timeStr: string): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute] = timeStr.split(':').map(Number);
  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let current = guessUtc;
  for (let i = 0; i < 2; i++) {
    const parts = cairoSlotPartsFormatter.formatToParts(new Date(current));
    const read = (type: string) =>
      Number(parts.find((part) => part.type === type)?.value ?? 0);
    const displayedAsUtc = Date.UTC(
      read('year'),
      read('month') - 1,
      read('day'),
      read('hour'),
      read('minute'),
      0,
      0,
    );
    const diff = guessUtc - displayedAsUtc;
    if (diff === 0) break;
    current += diff;
  }
  return new Date(current).toISOString();
}
