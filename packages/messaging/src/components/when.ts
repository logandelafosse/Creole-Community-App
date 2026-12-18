import { formatDate } from '@kv/localization';

/** A message time: the hour today, else the day (with the year when it differs). */
export function when(at: string, now: Date = new Date()): string {
  const date = new Date(at);
  if (date.toDateString() === now.toDateString()) return formatDate(date, 'time');
  return formatDate(date, date.getFullYear() === now.getFullYear() ? 'monthDay' : 'date');
}
