export const operationsTimezone = 'Africa/Cairo';
const dayMs = 86_400_000;

function dayFormatter(timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (date: Date) => {
    const parts = formatter.formatToParts(date);
    const value = (type: string) =>
      parts.find((part) => part.type === type)?.value;
    return `${value('year')}-${value('month')}-${value('day')}`;
  };
}

export function calendarDay(date: Date, timeZone: string): string {
  return dayFormatter(timeZone)(date);
}

export function nextCalendarDay(day: string): string {
  return new Date(Date.parse(day) + dayMs).toISOString().slice(0, 10);
}

export function calendarDayStart(day: string, timeZone: string): Date {
  // Find the first instant on the civil day, including DST at midnight.
  const format = dayFormatter(timeZone);
  const midnight = Date.parse(day);
  let low = midnight - dayMs;
  let high = midnight + dayMs;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (format(new Date(middle)) < day) low = middle + 1;
    else high = middle;
  }
  return new Date(low);
}
