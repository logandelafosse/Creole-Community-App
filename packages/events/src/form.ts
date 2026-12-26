// Creating an event (K84): the form's checks, which match events.create_event
// and the checks on events.events, and the time zones a member can pick.
// Times go to the server as wall-clock times in the chosen zone, which it
// reads in that zone; it alone refuses an event that is already over.

/** Must match the checks on events.events: lengths in characters. */
export const EVENT_LIMITS = {
  title: 200,
  description: 5000,
  place: 500,
  onlineUrl: 2048,
  // kernel.config: events.max_days_ahead and events.max_length_days. The catalog says them too.
  daysAhead: 730,
  daysLong: 31,
} as const;

/** The form as typed. Date is YYYY-MM-DD; times are 18:30 or 6:30 PM. */
export type EventDraft = {
  title: string;
  description: string;
  date: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  mode: 'online' | 'in_person';
  place: string;
  onlineUrl: string;
};

export type EventErrors = {
  title?: 'empty' | 'too_long';
  description?: 'too_long';
  date?: 'invalid' | 'too_far';
  startTime?: 'invalid';
  endTime?: 'invalid' | 'before_start';
  place?: 'empty' | 'too_long';
  onlineUrl?: 'invalid' | 'too_long';
};

/** What createEvent takes from the form, trimmed; times are wall-clock in `timeZone`. */
export type EventFields = {
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  timeZone: string;
  mode: EventDraft['mode'];
  place: string | null;
  onlineUrl: string | null;
};

const chars = (s: string) => Array.from(s).length;
const HTTPS = /^https:\/\/\S+$/;
const pad = (n: number) => String(n).padStart(2, '0');

/** 18:30, 6:30 pm or 6 PM as 18:30; null when it isn't a time of day. */
export function parseTime(input: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(?:([ap])\.?\s*(?:m\.?)?)?$/i.exec(input.trim());
  if (!m || (!m[2] && !m[3])) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (minute > 59) return null;
  if (m[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
  } else if (hour > 23) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

/** A real calendar day as YYYY-MM-DD; null otherwise. */
export function parseDate(input: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === m[0] ? m[0] : null;
}

/**
 * The last date an event may start on, YYYY-MM-DD. A day more than the server
 * allows, since the date there may already be tomorrow's: the server decides
 * about that day.
 */
export function lastStartDate(): string {
  const ahead = (EVENT_LIMITS.daysAhead + 1) * 86_400_000;
  return new Date(Date.now() + ahead).toISOString().slice(0, 10);
}

/** The calendar day after a real one, whatever the clocks do that night. */
export function dayAfter(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** The day the event ends when its end is earlier on the clock than its start; else null. */
export function endsNextDay(
  draft: Pick<EventDraft, 'date' | 'startTime' | 'endTime'>,
): string | null {
  const date = parseDate(draft.date);
  const start = parseTime(draft.startTime);
  const end = parseTime(draft.endTime);
  return date && start && end && end < start ? dayAfter(date) : null;
}

/** Checks the form; an end earlier than the start is the next day's. `fields` is set only when nothing is wrong. */
export function validateEvent(draft: EventDraft): {
  errors: EventErrors;
  fields: EventFields | null;
} {
  const errors: EventErrors = {};
  const title = draft.title.trim();
  const description = draft.description.trim();
  const place = draft.place.trim();
  const url = draft.onlineUrl.trim();
  const online = draft.mode === 'online';
  if (!title) errors.title = 'empty';
  else if (chars(title) > EVENT_LIMITS.title) errors.title = 'too_long';
  if (chars(description) > EVENT_LIMITS.description) errors.description = 'too_long';
  if (!online && !place) errors.place = 'empty';
  else if (!online && chars(place) > EVENT_LIMITS.place) errors.place = 'too_long';
  if (online && !HTTPS.test(url)) errors.onlineUrl = 'invalid';
  else if (online && chars(url) > EVENT_LIMITS.onlineUrl) errors.onlineUrl = 'too_long';

  const date = parseDate(draft.date);
  const start = parseTime(draft.startTime);
  const end = draft.endTime.trim() ? parseTime(draft.endTime) : null;
  if (!date) errors.date = 'invalid';
  else if (date > lastStartDate()) errors.date = 'too_far';
  if (!start) errors.startTime = 'invalid';
  if (draft.endTime.trim() && !end) errors.endTime = 'invalid';
  else if (start && end && end === start) errors.endTime = 'before_start';

  if (Object.keys(errors).length > 0 || !date || !start) return { errors, fields: null };
  return {
    errors,
    fields: {
      title,
      description: description || null,
      startsAt: `${date}T${start}`,
      endsAt: end ? `${endsNextDay(draft) ?? date}T${end}` : null,
      timeZone: draft.timeZone,
      mode: draft.mode,
      place: online ? null : place,
      onlineUrl: online ? url : null,
    },
  };
}

/** Offered where the phone can't list its zones: Louisiana's neighbours and the francophone world. */
const SHORT_LIST = (
  'America/Chicago America/New_York America/Denver America/Phoenix America/Los_Angeles ' +
  'America/Anchorage Pacific/Honolulu America/Puerto_Rico America/Port-au-Prince ' +
  'America/Martinique America/Guadeloupe America/Cayenne America/Montreal America/Toronto ' +
  'America/Halifax Europe/London Europe/Paris Europe/Brussels Africa/Dakar Indian/Reunion UTC'
).split(' ');

/** The phone's IANA zone; America/Chicago when the phone doesn't say. */
export function phoneTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago';
  } catch {
    return 'America/Chicago';
  }
}

/** Every zone the phone knows, sorted, or a short list where it can't list them. */
export function timeZoneChoices(): string[] {
  const listed =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const all = listed.length > 0 ? listed : SHORT_LIST;
  return [...new Set([...all, phoneTimeZone(), 'UTC'])].sort();
}

const searchable = (s: string) => s.toLowerCase().replace(/[_\s]+/g, ' ');

/** Zones whose name holds the search, case, spaces and underscores aside. */
export function filterZones(zones: string[], search: string, limit = zones.length): string[] {
  const q = searchable(search).trim();
  return (q ? zones.filter((z) => searchable(z).includes(q)) : zones).slice(0, limit);
}
