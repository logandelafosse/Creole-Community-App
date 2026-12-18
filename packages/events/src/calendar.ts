// What Add to calendar hands the calendar (K83): an iCalendar (.ics) file, a
// Google Calendar link, and the place and notes the phone's own new-event
// screen is filled with, all made from an event. Times go out in UTC, so no
// zone table is needed; the calendar shows them in its own zone.
/** How long an event with no end counts as running; events.default_length_minutes. */
export const DEFAULT_LENGTH_MINUTES = 120;

/** The fields of a CommunityEvent a calendar needs. */
export type CalendarEvent = {
  id: string;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  mode: 'online' | 'in_person';
  place: string | null;
  onlineUrl: string | null;
  /** The event's IANA zone; the phone's new-event screen keeps the event in it. */
  timeZone?: string;
};

/** The event's end: its own, or the default length after the start. */
export function eventEnd(event: Pick<CalendarEvent, 'startsAt' | 'endsAt'>): Date {
  if (event.endsAt) return new Date(event.endsAt);
  return new Date(new Date(event.startsAt).getTime() + DEFAULT_LENGTH_MINUTES * 60_000);
}

/** 2027-03-14T23:00:00.000Z as 20270314T230000Z. */
const utcStamp = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

/** Where the event is: its place, or its link when it is online. */
export const where = (e: CalendarEvent) => (e.mode === 'online' ? e.onlineUrl : e.place);

/** The calendar entry's notes: the description, then the online link. */
export const details = (e: CalendarEvent) =>
  [e.description, e.mode === 'online' ? e.onlineUrl : null].filter(Boolean).join('\n\n');

/** RFC 5545 TEXT: backslash, semicolon, comma and newlines escaped. */
const escapeText = (s: string) =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');

const utf8Length = (ch: string) => {
  const cp = ch.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
};

/** Lines longer than 75 octets fold onto lines that start with a space, never inside a character. */
function fold(line: string): string {
  const out: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of Array.from(line)) {
    const n = utf8Length(ch);
    // The first line holds 75 octets; the rest hold 74 after their space.
    if (size + n > (out.length === 0 ? 75 : 74)) {
      out.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += n;
  }
  out.push(current);
  return out.join('\r\n ');
}

/** The event as an iCalendar file with one VEVENT. `now` stamps it. */
export function toIcs(event: CalendarEvent, now: Date = new Date()): string {
  const place = where(event);
  const notes = details(event);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//kv//events//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${event.id}@kv-events`,
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART:${utcStamp(new Date(event.startsAt))}`,
    `DTEND:${utcStamp(eventEnd(event))}`,
    `SUMMARY:${escapeText(event.title)}`,
    ...(notes ? [`DESCRIPTION:${escapeText(notes)}`] : []),
    ...(place ? [`LOCATION:${escapeText(place)}`] : []),
    ...(event.mode === 'online' && event.onlineUrl ? [`URL:${event.onlineUrl}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** Google Calendar's new-event page with the fields filled in. */
export function googleCalendarUrl(event: CalendarEvent): string {
  const params: [string, string][] = [
    ['action', 'TEMPLATE'],
    ['text', event.title],
    ['dates', `${utcStamp(new Date(event.startsAt))}/${utcStamp(eventEnd(event))}`],
  ];
  const notes = details(event);
  const place = where(event);
  if (notes) params.push(['details', notes]);
  if (place) params.push(['location', place]);
  const query = params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return `https://calendar.google.com/calendar/render?${query}`;
}
