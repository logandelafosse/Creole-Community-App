// Add to calendar (K83), one event at a time, from that event's own button.
// * Android and iOS: the phone's own new-event screen (expo-calendar's
//   createEventInCalendarAsync), filled in with the event; the member saves it
//   there. Android hands it to the calendar app with an intent and needs no
//   calendar permission. iOS 17 and later show Calendar's sheet without
//   calendar access; iOS 16 needs access for it, so the app asks then, on tap.
// * A build without the calendar module (a dev build made before expo-calendar
//   was added, or Expo Go, which has none): Google Calendar's new-event page.
// * Web: the browser downloads an .ics file.
import { err, ok, type Result } from '@kv/kernel';
import { hasNativeModule, inExpoGo, openExternal } from '@kv/kernel/native';
import { Platform } from 'react-native';

import {
  details,
  eventEnd,
  googleCalendarUrl,
  toIcs,
  where,
  type CalendarEvent,
} from '../calendar';

export type CalendarOutcome = 'downloaded' | 'opened';

type CalendarModule = Pick<
  typeof import('expo-calendar/legacy'),
  'createEventInCalendarAsync' | 'getCalendarPermissionsAsync' | 'requestCalendarPermissionsAsync'
>;

type WebDocument = {
  createElement: (tag: 'a') => { href: string; download: string; click: () => void };
};
type WebGlobals = {
  document?: WebDocument;
  URL?: { createObjectURL?: (b: unknown) => string; revokeObjectURL: (u: string) => void };
  Blob?: new (parts: string[], options: { type: string }) => unknown;
};

/** A file name from the title: letters, digits and dashes, or "event". */
export const icsFileName = (title: string) =>
  `${
    title
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'event'
  }.ics`;

function download(event: CalendarEvent): Result<CalendarOutcome> {
  const g = globalThis as WebGlobals;
  if (!g.document || !g.URL?.createObjectURL || !g.Blob) return err('open_failed');
  const href = g.URL.createObjectURL(new g.Blob([toIcs(event)], { type: 'text/calendar' }));
  const a = g.document.createElement('a');
  a.href = href;
  a.download = icsFileName(event.title);
  a.click();
  setTimeout(() => g.URL?.revokeObjectURL(href), 1000);
  return ok('downloaded');
}

async function openGoogle(event: CalendarEvent): Promise<Result<CalendarOutcome>> {
  const res = await openExternal(googleCalendarUrl(event));
  return res.ok ? ok('opened') : res;
}

/**
 * The calendar module, or null in Expo Go and in a build that lacks it. It
 * loads on tap, and only after hasNativeModule says yes: requiring the package
 * without its native module stops the app, even inside try/catch.
 */
function loadCalendar(): CalendarModule | null {
  if (inExpoGo() || !hasNativeModule('ExpoCalendar')) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-calendar/legacy') as CalendarModule;
}

/** The new-event screen's fields: title, times, place, notes, link and zone. */
function fields(event: CalendarEvent) {
  const place = where(event);
  const notes = details(event);
  return {
    title: event.title,
    startDate: new Date(event.startsAt),
    endDate: eventEnd(event),
    ...(place ? { location: place } : {}),
    ...(notes ? { notes } : {}),
    ...(event.mode === 'online' && event.onlineUrl ? { url: event.onlineUrl } : {}),
    ...(event.timeZone ? { timeZone: event.timeZone } : {}),
  };
}

/** iOS before 17 shows Calendar's new-event sheet only with calendar access. */
const needsAccess = () => Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) < 17;

async function hasAccess(calendar: CalendarModule): Promise<boolean> {
  if ((await calendar.getCalendarPermissionsAsync()).granted) return true;
  return (await calendar.requestCalendarPermissionsAsync()).granted;
}

/** expo-modules' UnavailabilityError: this build has no such native function. */
const unavailable = (e: unknown) => (e as { code?: unknown } | null)?.code === 'ERR_UNAVAILABLE';

/** Opens the phone's calendar on a new event filled in with this one. */
export async function addToPhoneCalendar(event: CalendarEvent): Promise<Result<CalendarOutcome>> {
  if (Platform.OS === 'web') return download(event);
  const calendar = loadCalendar();
  if (!calendar) return openGoogle(event);
  try {
    if (needsAccess() && !(await hasAccess(calendar))) return err('calendar_denied');
    // Saved, closed or cancelled: the member decided on the calendar's own screen.
    await calendar.createEventInCalendarAsync(fields(event));
    return ok('opened');
  } catch (e) {
    return unavailable(e) ? openGoogle(event) : err('calendar_failed');
  }
}
