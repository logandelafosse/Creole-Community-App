// Events: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Events (K82): community events and who is going. Each event is announced
// by one post, and the server shows an event only to those who may see that
// post. Times are UTC instants with the event's IANA zone; screens show them
// in the phone's zone.
import type { Author, ContentLanguage } from '@kv/content';
import { err, ok, type Client, type Result } from '@kv/kernel';
import { formatDate, t } from '@kv/localization';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { eventEnd } from './calendar';
import type { EventPatch } from './edit';
export {
  endsNextDay,
  EVENT_LIMITS,
  filterZones,
  parseDate,
  parseTime,
  phoneTimeZone,
  timeZoneChoices,
  validateEvent,
  type EventDraft,
  type EventErrors,
  type EventFields,
} from './form';

export {
  DEFAULT_LENGTH_MINUTES,
  eventEnd,
  googleCalendarUrl,
  toIcs,
  type CalendarEvent,
} from './calendar';
export {
  checkDraft,
  draftOf,
  nextDayEnd,
  patchOf,
  wallTime,
  type EditableEvent,
  type EditDraft,
  type EditDraftErrors,
  type EventPatch,
} from './edit';

export type EventMode = 'online' | 'in_person';

export type CommunityEvent = {
  id: string;
  postId: string;
  organizer: Author;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  timeZone: string;
  mode: EventMode;
  /** Set for an in-person event. */
  place: string | null;
  /** Set for an online event; always https. */
  onlineUrl: string | null;
  groupId: string | null;
  state: 'scheduled' | 'cancelled';
  goingCount: number;
  going: boolean;
  /** The caller may change or cancel it: they organize it, or manage its page (K85). */
  mine: boolean;
};

/** A page of upcoming events, soonest first. `nextCursor` is null on the last page. */
export type EventPage = { items: CommunityEvent[]; nextCursor: string | null };

export type EventFilter = { mode?: EventMode | null; groupId?: string | null };

export type NewEvent = {
  title: string;
  description?: string | null;
  /** ISO 8601. Without an offset it is read as a wall-clock time in `timeZone`. */
  startsAt: string;
  endsAt?: string | null;
  /** IANA zone, such as America/Chicago. */
  timeZone: string;
  mode: EventMode;
  place?: string | null;
  onlineUrl?: string | null;
  groupId?: string | null;
  /** A page the caller manages; the caller when left out. */
  actingAs?: string | null;
  /** The language of the announcing post. */
  contentLanguage: ContentLanguage;
};

/** `held` comes with the reason code (`held_term`) the composer explains. */
export type CreatedEvent = {
  id: string;
  postId: string;
  state: 'published' | 'held';
  reason: string | null;
};

type EventRow = {
  event_id: string | null;
  post_id: string | null;
  organizer_actor_id: string | null;
  organizer_kind: string | null;
  organizer_name: string | null;
  organizer_avatar_media_id: string | null;
  organizer_hidden: boolean | null;
  title: string | null;
  description: string | null;
  starts_at: string | null;
  ends_at: string | null;
  time_zone: string | null;
  event_mode: string | null;
  place: string | null;
  online_url: string | null;
  group_id: string | null;
  state: string | null;
  going_count: number | null;
  going: boolean | null;
  mine: boolean | null;
};

const isMode = (v: unknown): v is EventMode => v === 'online' || v === 'in_person';

function eventFromRow(r: EventRow): CommunityEvent | null {
  if (!r.event_id || !r.post_id || !r.organizer_actor_id || !r.title || !r.starts_at) return null;
  if (!r.time_zone || !isMode(r.event_mode)) return null;
  if (r.state !== 'scheduled' && r.state !== 'cancelled') return null;
  return {
    id: r.event_id,
    postId: r.post_id,
    organizer: {
      actorId: r.organizer_actor_id,
      kind: r.organizer_kind === 'page' ? 'page' : 'member',
      name: r.organizer_name,
      avatarMediaId: r.organizer_avatar_media_id,
      hidden: r.organizer_hidden === true,
    },
    title: r.title,
    description: r.description,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    timeZone: r.time_zone,
    mode: r.event_mode,
    place: r.place,
    onlineUrl: r.online_url && /^https:\/\/\S+$/.test(r.online_url) ? r.online_url : null,
    groupId: r.group_id,
    state: r.state,
    goingCount: r.going_count ?? 0,
    going: r.going === true,
    mine: r.mine === true,
  };
}

/**
 * A page of upcoming events the caller may see, of one mode and one group or
 * of all. Pass the previous page's `nextCursor` to carry on. Refusals come
 * back as codes: `invalid` (a bad mode or cursor), `not_active`,
 * `rules_not_accepted`, `unauthenticated`.
 */
export async function listEvents(
  client: Client,
  filter: EventFilter = {},
  cursor?: string | null,
): Promise<Result<EventPage>> {
  const res = await client.rpc('list_events', {
    ...(filter.mode ? { mode: filter.mode } : {}),
    ...(filter.groupId ? { group: filter.groupId } : {}),
    ...(cursor ? { cursor } : {}),
  });
  if (!res.ok) return res;
  const rows = res.value as (EventRow & { next_cursor: string | null })[];
  // The cursor comes from the last row the server sent, before dropping malformed ones.
  const nextCursor = rows[rows.length - 1]?.next_cursor ?? null;
  return ok({ items: rows.flatMap((r) => eventFromRow(r) ?? []), nextCursor });
}

/** One event, cancelled or over included; `not_found` when the caller may not see it. */
export async function getEvent(client: Client, eventId: string): Promise<Result<CommunityEvent>> {
  const res = await client.rpc('get_event', { event: eventId });
  if (!res.ok) return res;
  const row = (res.value as EventRow[])[0];
  const event = row ? eventFromRow(row) : null;
  return event ? ok(event) : err('not_found');
}

/**
 * Creates an event and its announcing post. Refusals: `forbidden` (acting as
 * someone else, or a group the caller can't post in), `invalid` (bad times or
 * zone, an event already over, a missing place or https link), and admit's
 * codes (`blocked_term`, `rate_limited`, `suspended`, ...). A repeat with the same
 * `key` answers the first result and makes nothing.
 */
export async function createEvent(
  client: Client,
  input: NewEvent,
  key?: string,
): Promise<Result<CreatedEvent>> {
  const res = await client.rpc('create_event', {
    input: {
      title: input.title,
      description: input.description ?? null,
      starts_at: input.startsAt,
      ends_at: input.endsAt ?? null,
      time_zone: input.timeZone,
      mode: input.mode,
      place: input.mode === 'in_person' ? (input.place ?? null) : null,
      online_url: input.mode === 'online' ? (input.onlineUrl ?? null) : null,
      group: input.groupId ?? null,
      acting_as: input.actingAs ?? null,
      content_language: input.contentLanguage,
    },
    ...(key ? { key } : {}),
  });
  if (!res.ok) return res;
  const row = res.value[0];
  if (!row?.event_id || !row.post_id || (row.state !== 'published' && row.state !== 'held')) {
    return err('unknown');
  }
  return ok({ id: row.event_id, postId: row.post_id, state: row.state, reason: row.reason });
}

/**
 * Says the caller is going, or no longer going; saying the same twice changes
 * nothing. Returns the new going count. `not_found` for an event the caller
 * can't see; `invalid` for going to one that is cancelled or over.
 */
export async function setGoing(
  client: Client,
  eventId: string,
  going: boolean,
): Promise<Result<number>> {
  const res = await client.rpc('set_going', { event: eventId, going });
  if (!res.ok) return res;
  return Number.isInteger(res.value) ? ok(res.value as number) : err('unknown');
}

/** A change the server took: `held` while a held term waits for a moderator. */
export type UpdatedEvent = { state: 'published' | 'held'; reason: string | null };

/**
 * Change an event the caller may manage, sending only the fields in `patch`
 * (null clears). Everyone going gets one notice. Refusals come back as codes:
 * `forbidden`, `not_found`, `invalid` (a bad field, a cancelled or finished
 * event, or a time in the past), and admit's codes.
 */
export async function updateEvent(
  client: Client,
  eventId: string,
  patch: EventPatch,
): Promise<Result<UpdatedEvent>> {
  const fields: Record<string, string | null | undefined> = {
    title: patch.title,
    description: patch.description,
    starts_at: patch.startsAt,
    ends_at: patch.endsAt,
    place: patch.place,
    online_url: patch.onlineUrl,
  };
  const res = await client.rpc('update_event', {
    event: eventId,
    patch: Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
  });
  if (!res.ok) return res;
  const row = res.value[0];
  if (row?.state !== 'published' && row?.state !== 'held') return err('unknown');
  return ok({ state: row.state, reason: row.reason ?? null });
}

/** Cancel an event the caller may manage; everyone going is told. Cancelling twice is fine. */
export async function cancelEvent(client: Client, eventId: string): Promise<Result<null>> {
  const res = await client.rpc('cancel_event', { event: eventId });
  return res.ok ? ok(null) : res;
}

// ── Screen state (K83): the upcoming list, page by page, and one event with a
// Going toggle that answers at once. ──────────────────────────────────────────

/** Upcoming events for a screen. `failedMore`: the failed load was more at the end. */
export type EventsState = {
  items: CommunityEvent[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  failedMore: boolean;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
};

type Loaded = Pick<EventsState, 'items' | 'error' | 'failedMore'> & {
  key: string;
  cursor: string | null;
};

/**
 * Upcoming events of one mode, or of all: the first page, then more on
 * `loadMore`, and again from the top on `refresh` or a new mode. Pass a
 * stable `client`.
 */
export function useEvents(client: Client, mode: EventMode | null): EventsState {
  const key = mode ?? '';
  const [data, setData] = useState<Loaded | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Each load takes a number; the answer to an older load is dropped.
  const latest = useRef(0);
  const busy = useRef(false);
  const current = data?.key === key ? data : null;

  const fetchPage = useCallback(
    async (from: string | null) => {
      const ticket = ++latest.current;
      busy.current = true;
      const res = await listEvents(client, { mode }, from);
      if (ticket !== latest.current) return;
      busy.current = false;
      setRefreshing(false);
      setData((prev) => {
        const base = prev?.key === key ? prev : { key, items: [], cursor: null };
        if (!res.ok) return { ...base, error: res.code, failedMore: from !== null };
        const seen = new Set(from ? base.items.map((e) => e.id) : []);
        const fresh = res.value.items.filter((e) => !seen.has(e.id));
        const items = from ? [...base.items, ...fresh] : fresh;
        return { key, items, cursor: res.value.nextCursor, error: null, failedMore: false };
      });
    },
    [client, mode, key],
  );

  // Again after an event changes: a cancelled one leaves the list.
  const changes = useEventsVersion();
  useEffect(() => {
    void fetchPage(null);
  }, [fetchPage, changes]);

  const cursor = current?.cursor ?? null;
  const loadMore = useCallback(async () => {
    if (!busy.current && cursor) await fetchPage(cursor);
  }, [cursor, fetchPage]);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    await fetchPage(null);
  }, [fetchPage]);

  return {
    items: current?.items ?? [],
    loading: current === null,
    refreshing,
    error: current?.error ?? null,
    failedMore: current?.failedMore ?? false,
    hasMore: cursor !== null,
    loadMore,
    refresh,
  };
}

export type EventLoad =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'gone' }
  | { kind: 'ready'; event: CommunityEvent };

export type EventState = {
  load: EventLoad;
  retry: () => void;
  /** Flips Going at once, then keeps the server's count, or puts it back and keeps the code. */
  toggleGoing: () => Promise<void>;
  goingError: string | null;
};

// Event changes (K85): a count bumped after each, so open event screens and
// lists read again and show the change at once.
let version = 0;
const listeners = new Set<() => void>();

/** Call after changing or cancelling an event. */
export function eventsChanged(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const readVersion = () => version;
const useEventsVersion = () => useSyncExternalStore(subscribe, readVersion, readVersion);

/** One event by id. `gone` when the caller may not see it (or it was deleted). */
export function useEvent(client: Client, eventId: string): EventState {
  const [attempt, setAttempt] = useState(0);
  const key = `${eventId}#${attempt}`;
  // Kept with the id and attempt it answers, so a new one reads as loading.
  const [data, setData] = useState<{ key: string; load: EventLoad } | null>(null);
  const [goingError, setGoingError] = useState<string | null>(null);
  const busy = useRef(false);
  const load: EventLoad = data?.key === key ? data.load : { kind: 'loading' };
  // After a change the event reads again, showing the old one until then.
  const changes = useEventsVersion();

  useEffect(() => {
    let live = true;
    void getEvent(client, eventId).then((res) => {
      if (!live) return;
      const next: EventLoad = res.ok
        ? { kind: 'ready', event: res.value }
        : res.code === 'not_found'
          ? { kind: 'gone' }
          : { kind: 'error', code: res.code };
      setData({ key, load: next });
    });
    return () => {
      live = false;
    };
  }, [client, eventId, key, changes]);

  const event = load.kind === 'ready' ? load.event : null;
  const toggleGoing = useCallback(async () => {
    if (!event || busy.current) return;
    busy.current = true;
    setGoingError(null);
    const going = !event.going;
    const show = (e: CommunityEvent) => setData({ key, load: { kind: 'ready', event: e } });
    show({ ...event, going, goingCount: Math.max(0, event.goingCount + (going ? 1 : -1)) });
    const res = await setGoing(client, event.id, going);
    busy.current = false;
    if (res.ok) {
      show({ ...event, going, goingCount: res.value });
    } else {
      show(event);
      setGoingError(res.code);
    }
  }, [client, event, key]);

  return { load, retry: () => setAttempt((n) => n + 1), toggleGoing, goingError };
}

/** A time on the event's own clock; null where the phone can't read that zone. */
function inZone(date: Date, timeZone: string): string | null {
  try {
    return formatDate(date, 'dateTime', undefined, timeZone);
  } catch (e) {
    // Some phones can't read every IANA name (localtime, Factory, old aliases).
    if (e instanceof RangeError) return null;
    throw e;
  }
}

/**
 * When an event happens, in the phone's zone: the day, the hours, and, where
 * the event's own zone reads another clock, its start there with the zone's
 * name (America/New_York as America/New York). No note for a zone the phone
 * can't read.
 */
export function eventTimes(event: Pick<CommunityEvent, 'startsAt' | 'endsAt' | 'timeZone'>): {
  day: string;
  hours: string;
  inEventZone: string | null;
} {
  const start = new Date(event.startsAt);
  const end = eventEnd(event);
  const sameDay = formatDate(start, 'date') === formatDate(end, 'date');
  const hours = t('screens.events.hours', {
    start: formatDate(start, 'time'),
    end: formatDate(end, sameDay ? 'time' : 'dateTime'),
  });
  const there = inZone(start, event.timeZone);
  const here = formatDate(start, 'dateTime');
  return {
    day: formatDate(start, 'date'),
    hours,
    inEventZone:
      there === null || there === here
        ? null
        : t('screens.events.inZone', { time: there, zone: event.timeZone.replace(/_/g, ' ') }),
  };
}

/** The event has ended (or, with no end, its default length has passed). */
export const isOver = (event: Pick<CommunityEvent, 'startsAt' | 'endsAt'>, now = new Date()) =>
  eventEnd(event).getTime() <= now.getTime();
