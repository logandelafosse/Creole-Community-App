// Source events (K86): a source whose config names an events_url has that iCalendar
// (RFC 5545) feed read each hour (sources.claim_events). Each VEVENT becomes one event input for
// events.upsert_external, sent through api.sync_events with the error code if the fetch
// or parse failed. Times keep the zone they name; the database converts them.

import { err, ok, type Result } from '../_shared/result.ts';
import { clamp } from './fields.ts';
import type { SyncAdapter } from './handler.ts';

/** The zone of floating and UTC times when the source names none. */
export const DEFAULT_ZONE = 'America/Chicago';
const MAX_EVENTS = 200;
const HOUR = 3_600_000;

/** One event as events.fields reads it, keyed by the calendar's UID. */
export interface EventItem {
  external_id: string;
  title: string;
  description?: string;
  /** ISO 8601: with `Z` when the calendar gave UTC, else local time in time_zone. */
  starts_at: string;
  ends_at?: string;
  time_zone: string;
  mode: 'online' | 'in_person';
  place?: string;
  online_url?: string;
}

export interface EventSkip {
  index: number;
  id?: string;
  reason: Reason | 'duplicate' | 'overflow';
}
type Reason =
  'no_id' | 'no_title' | 'no_time' | 'bad_time' | 'no_place' | 'cancelled' | 'repeating';

export type EventCounts = Record<'synced' | 'past' | 'skipped', number>;
export type EventsResult = EventCounts & { malformed: number; overflow: number };

export interface EventsAdapter {
  /** api.sync_events: upserts the events, or records the error code. */
  syncEvents(key: string, items: EventItem[], error: string | null): Promise<Result<EventCounts>>;
  /** Logs the events left out, by index and id only. */
  eventsSkipped(skips: EventSkip[]): void;
}

export const isZone = (tz: string) => {
  if (!/^[A-Za-z][\w+-]*(\/[\w+-]+)*$/.test(tz) || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** As the database checks online_url: `https://` in lower case, no spaces. */
const isHttps = (s: string) => /^https:\/\/\S+$/.test(s) && s.length <= 2048;

export interface EventsInput {
  source_key: string;
  /** Undefined when the config's address or zone can't be used; the run records it. */
  calendar?: { url: string; time_zone: string };
  timeout_ms: number;
  max_bytes: number;
}

export function parseEvents(
  source_key: string,
  body: Record<string, unknown>,
): Result<EventsInput> {
  const { events_url, events_time_zone = DEFAULT_ZONE } = body;
  if (typeof events_url !== 'string') return err('invalid');
  const good = isHttps(events_url) && typeof events_time_zone === 'string';
  return ok({
    source_key,
    ...(good && isZone(events_time_zone)
      ? { calendar: { url: events_url, time_zone: events_time_zone } }
      : {}),
    timeout_ms: clamp(body.timeout_ms, 1000, 60000, 15000),
    max_bytes: clamp(body.max_bytes, 1000, 10_000_000, 2_000_000),
  });
}

// iCalendar ------------------------------------------------------------------------------

interface Prop {
  params: Record<string, string>;
  value: string;
}

/** `NAME;PARAM=a;PARAM="b:c":value`, or undefined for a line that isn't one. */
function propOf(line: string): [string, Prop] | undefined {
  const m = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^";:]*))*):(.*)$/.exec(line);
  if (!m) return undefined;
  const params: Record<string, string> = {};
  for (const p of (m[2] ?? '').matchAll(/;([A-Za-z0-9-]+)=("[^"]*"|[^";:]*)/g)) {
    params[(p[1] ?? '').toUpperCase()] = (p[2] ?? '').replace(/^"|"$/g, '');
  }
  return [(m[1] ?? '').toUpperCase(), { params, value: m[3] ?? '' }];
}

/** TEXT values: `\n` is a line break; `\,`, `\;` and `\\` stand for themselves. */
const unescape = (v: string) =>
  v.replace(/\\([\\;,nN])/g, (_, c: string) => (/n/i.test(c) ? '\n' : c));

/** At most `max` characters (code points, as Postgres counts them), trimmed. */
const cut = (s: string, max: number) => Array.from(s.trim()).slice(0, max).join('').trim();

/** The VEVENTs, each as its own properties (nested alarms left out). */
function vevents(text: string): Array<Map<string, Prop>> | undefined {
  const lines = text
    .replaceAll('\u0000', '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
  const first = lines.find((l) => l.trim() !== '')?.trim() ?? '';
  if (!/^BEGIN:VCALENDAR$/i.test(first)) return undefined;
  const events: Array<Map<string, Prop>> = [];
  const stack: string[] = [];
  for (const line of lines) {
    const prop = propOf(line);
    if (!prop) continue;
    const [name, { value }] = prop;
    if (name === 'BEGIN') {
      stack.push(value.trim().toUpperCase());
      if (stack.at(-1) === 'VEVENT') events.push(new Map());
    } else if (name === 'END') {
      stack.pop();
    } else if (stack.at(-1) === 'VEVENT' && !events.at(-1)?.has(name)) {
      events.at(-1)?.set(name, prop[1]);
    }
  }
  return events;
}

type Time = { at: string; tzid?: string; utc: boolean };

/** A DATE-TIME read strictly: `YYYYMMDDTHHMMSS`, UTC with `Z` or local in its TZID. */
function timeOf(p: Prop | undefined): Time | 'none' | 'bad' {
  if (p === undefined || p.params.VALUE === 'DATE' || /^\d{8}$/.test(p.value.trim())) return 'none';
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(Z?)$/.exec(p.value.trim());
  if (!m) return 'bad';
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as number[];
  const date = new Date(Date.UTC(y!, mo! - 1, d!, h, mi, s));
  if (date.getUTCMonth() !== mo! - 1 || date.getUTCDate() !== d || h! > 23 || mi! > 59 || s! > 59) {
    return 'bad';
  }
  const utc = m[7] === 'Z';
  const tzid = p.params.TZID;
  if (tzid !== undefined && (utc || !isZone(tzid))) return 'bad';
  const at = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${utc ? 'Z' : ''}`;
  return { at, tzid, utc };
}

type Left = Omit<EventSkip, 'index'>;

function eventOf(props: Map<string, Prop>, zone: string): EventItem | Left {
  const text = (name: string) => {
    const raw = props.get(name)?.value;
    const value = raw === undefined ? '' : unescape(raw).trim();
    return value === '' ? undefined : value;
  };
  const id = props.get('UID')?.value.trim();
  if (!id || id.length > 500) return { reason: 'no_id' };
  const title = text('SUMMARY');
  if (title === undefined) return { id, reason: 'no_title' };
  if (text('STATUS')?.toUpperCase() === 'CANCELLED') {
    return { id, reason: 'cancelled' };
  }
  // Until repeats are supported: a rule, extra dates or a changed occurrence.
  if (['RRULE', 'RDATE', 'RECURRENCE-ID'].some((n) => props.has(n))) {
    return { id, reason: 'repeating' };
  }

  const start = timeOf(props.get('DTSTART'));
  if (start === 'none') return { id, reason: 'no_time' };
  const end = props.has('DTEND') ? timeOf(props.get('DTEND')) : undefined;
  // A local end must be in the start's zone: the database reads both in the event's zone.
  if (start === 'bad' || end === 'bad' || end === 'none') {
    return { id, reason: 'bad_time' };
  }
  if (end && !end.utc && (end.tzid !== start.tzid || start.utc)) {
    return { id, reason: 'bad_time' };
  }

  const location = text('LOCATION');
  if (location === undefined) return { id, reason: 'no_place' };
  const online = isHttps(location);
  const description = text('DESCRIPTION');
  const item: EventItem = {
    external_id: id,
    title: cut(title, 200),
    ...(description === undefined ? {} : { description: cut(description, 5000) }),
    starts_at: start.at,
    ...(end ? { ends_at: end.at } : {}),
    time_zone: start.tzid ?? zone,
    mode: online ? 'online' : 'in_person',
    ...(online ? { online_url: location } : { place: cut(location, 500) }),
  };
  return item;
}

/**
 * Clearly over: its end (else start) over a day before `now`, a local time read 14 hours
 * late (the latest any zone runs). Only a first cut; the database's check decides.
 */
function isOver(e: EventItem, now: number): boolean {
  const at = e.ends_at ?? e.starts_at;
  const utc = at.endsWith('Z');
  return Date.parse(utc ? at : `${at}Z`) + (utc ? 0 : 14 * HOUR) < now - 24 * HOUR;
}

/**
 * The calendar's events, the ones clearly over counted as `past` and left out before the
 * MAX_EVENTS cap (a feed may list its history first); err('not_ical') when not iCalendar.
 */
export function parseCalendar(
  text: string,
  zone: string,
  now: number,
): Result<{ items: EventItem[]; skips: EventSkip[]; past: number }> {
  const events = vevents(text);
  if (events === undefined) return err('not_ical');
  const items: EventItem[] = [];
  const skips: EventSkip[] = [];
  const seen = new Set<string>();
  let past = 0;
  for (const [index, props] of events.entries()) {
    const event = eventOf(props, zone);
    const id = 'reason' in event ? event.id : event.external_id;
    // A UID seen before is a second copy of an event: the first one stands.
    const copy =
      id !== undefined && seen.has(id) && !('reason' in event && event.reason === 'repeating');
    if (id !== undefined) seen.add(id);
    if (copy) skips.push({ index, id, reason: 'duplicate' });
    else if ('reason' in event) skips.push({ index, ...event });
    else if (isOver(event, now)) past += 1;
    else if (items.length >= MAX_EVENTS) skips.push({ index, id, reason: 'overflow' });
    else items.push(event);
  }
  return ok({ items, skips, past });
}

// The run ---------------------------------------------------------------------------------

/** Fetches and parses the events feed, then records the events or the failure. */
export async function syncEvents(
  input: EventsInput,
  adapter: EventsAdapter & Pick<SyncAdapter, 'fetchText'>,
  now: number,
): Promise<Result<EventsResult>> {
  const { source_key, calendar, timeout_ms: timeoutMs, max_bytes: maxBytes } = input;
  if (calendar === undefined) {
    const recorded = await adapter.syncEvents(source_key, [], 'config:invalid');
    return recorded.ok ? err('events_config_invalid') : recorded;
  }
  const limits = { timeoutMs, maxBytes, accept: 'text/calendar, */*;q=0.1' };
  const doc = await adapter.fetchText(calendar.url, limits);
  const parsed = doc.ok ? parseCalendar(doc.value, calendar.time_zone, now) : doc;
  if (!parsed.ok) {
    const error = `${doc.ok ? 'parse' : 'fetch'}:${parsed.code}`;
    const recorded = await adapter.syncEvents(source_key, [], error);
    return recorded.ok ? err(parsed.code) : recorded;
  }
  const { items, skips, past } = parsed.value;
  if (skips.length > 0) adapter.eventsSkipped(skips);
  const synced = await adapter.syncEvents(source_key, items, null);
  if (!synced.ok) return synced;
  const overflow = skips.filter((s) => s.reason === 'overflow').length;
  const malformed = skips.length - overflow;
  return ok({ ...synced.value, past: synced.value.past + past, malformed, overflow });
}
