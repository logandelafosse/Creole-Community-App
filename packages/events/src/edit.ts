// Editing an event (K85): the edit form's draft, its checks, and the patch of
// what changed. Times are typed on the event's own clock, "2030-01-10 18:00";
// the server reads a time without an offset in the event's zone.

import { dayAfter, EVENT_LIMITS, lastStartDate, parseDate } from './form';

/** What the form edits of an event (a CommunityEvent has all of it). */
export type EditableEvent = {
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  timeZone: string;
  mode: 'online' | 'in_person';
  place: string | null;
  onlineUrl: string | null;
};

export type EditDraft = {
  title: string;
  description: string;
  /** On the event's clock: "YYYY-MM-DD HH:MM". */
  starts: string;
  /** Empty for no end. */
  ends: string;
  /** The place of an in-person event, or the https link of an online one. */
  where: string;
};

/** Why a field is refused: a key under screens.eventEdit.errors. */
export type EditDraftErrors = Partial<
  Record<
    keyof EditDraft,
    'required' | 'time' | 'tooFar' | 'endBeforeStart' | 'lastsTooLong' | 'link' | 'tooLong'
  >
>;

/** The fields to change; null clears. */
export type EventPatch = {
  title?: string;
  description?: string | null;
  startsAt?: string;
  endsAt?: string | null;
  place?: string;
  onlineUrl?: string;
};

const WALL = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d$/;
// Also what the server sends: seconds, fractions and an offset.
const TIME = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?([Zz]|[+-]\d\d(:?\d\d)?)?$/;

/**
 * An instant on `timeZone`'s clock, "YYYY-MM-DD HH:MM". Where the phone can't
 * read the zone, the instant itself (with its offset), which the server reads
 * the same.
 */
export function wallTime(iso: string, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(iso));
    const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  } catch (e) {
    if (e instanceof RangeError) return iso;
    throw e;
  }
}

/** A wall-clock time as if in UTC, to subtract two of them; no date for anything else. */
const utc = (wall: string) => (WALL.test(wall) ? `${wall.replace(' ', 'T')}Z` : '');

/** The form's starting draft: the event as it is. */
export function draftOf(event: EditableEvent): EditDraft {
  return {
    title: event.title,
    description: event.description ?? '',
    starts: wallTime(event.startsAt, event.timeZone),
    ends: event.endsAt ? wallTime(event.endsAt, event.timeZone) : '',
    where: (event.mode === 'online' ? event.onlineUrl : event.place) ?? '',
  };
}

/**
 * The end meant, when it is typed on the start's date but earlier on the clock:
 * the same time the next day. Null when the end stands as typed. Times nobody
 * edited stand too: across the hour that repeats when the clocks go back, a
 * later end can read earlier.
 */
export function nextDayEnd(event: EditableEvent, draft: EditDraft): string | null {
  const was = draftOf(event);
  const starts = draft.starts.trim().replace('T', ' ');
  const ends = draft.ends.trim().replace('T', ' ');
  if (!WALL.test(starts) || !WALL.test(ends)) return null;
  if (starts === was.starts && ends === was.ends) return null;
  const day = parseDate(ends.slice(0, 10));
  if (!day || !starts.startsWith(day) || ends >= starts) return null;
  return `${dayAfter(day)}${ends.slice(10)}`;
}

/** The draft's problems, by field; empty when it can be sent. Limits as the server's. */
export function checkDraft(event: EditableEvent, draft: EditDraft): EditDraftErrors {
  const errors: EditDraftErrors = {};
  const was = draftOf(event);
  const title = draft.title.trim();
  const where = draft.where.trim();
  const starts = draft.starts.trim();
  const ends = draft.ends.trim();
  if (!title) errors.title = 'required';
  else if (title.length > 200) errors.title = 'tooLong';
  if (draft.description.trim().length > 5000) errors.description = 'tooLong';
  if (!starts) errors.starts = 'required';
  else if (!TIME.test(starts)) errors.starts = 'time';
  if (ends && !TIME.test(ends)) errors.ends = 'time';
  else if (
    WALL.test(starts) &&
    WALL.test(ends) &&
    ends.replace('T', ' ') <= starts.replace('T', ' ') &&
    !nextDayEnd(event, draft) &&
    !(starts === was.starts && ends === was.ends)
  ) {
    errors.ends = 'endBeforeStart';
  }
  // Only new times are checked, as on the server: an event saved with others keeps them.
  if (WALL.test(starts) && starts !== was.starts && starts.slice(0, 10) > lastStartDate()) {
    errors.starts = 'tooFar';
  }
  if (!errors.ends && (starts !== was.starts || ends !== was.ends)) {
    const days = (Date.parse(utc(ends)) - Date.parse(utc(starts))) / 86_400_000;
    if (days > EVENT_LIMITS.daysLong) errors.ends = 'lastsTooLong';
  }
  if (!where) errors.where = 'required';
  else if (event.mode === 'online' && !/^https:\/\/\S+$/.test(where)) errors.where = 'link';
  else if (where.length > (event.mode === 'online' ? 2048 : 500)) errors.where = 'tooLong';
  return errors;
}

/** What the draft changes, field by field; empty when nothing changed. */
export function patchOf(event: EditableEvent, draft: EditDraft): EventPatch {
  const was = draftOf(event);
  const now = {
    title: draft.title.trim(),
    description: draft.description.trim(),
    starts: draft.starts.trim(),
    ends: nextDayEnd(event, draft) ?? draft.ends.trim(),
    where: draft.where.trim(),
  };
  const patch: EventPatch = {};
  if (now.title !== was.title) patch.title = now.title;
  if (now.description !== was.description) patch.description = now.description || null;
  if (now.starts !== was.starts) patch.startsAt = now.starts;
  if (now.ends !== was.ends) patch.endsAt = now.ends || null;
  if (now.where !== was.where) {
    if (event.mode === 'online') patch.onlineUrl = now.where;
    else patch.place = now.where;
  }
  return patch;
}
