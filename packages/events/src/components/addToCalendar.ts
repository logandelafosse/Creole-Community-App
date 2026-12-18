// Add to calendar (K83), without a calendar package: the app lists none, and
// adding one (expo-calendar) waits on Logan.
// * Web: the browser downloads an .ics file.
// * Android: Google Calendar's new-event page, which the Calendar app opens
//   when it is installed, else the browser. [verify] on a device.
// * iOS: the share sheet with the .ics file, from which Calendar adds it.
//   [verify] that iOS offers Calendar for a shared data: link; if not, this
//   needs expo-calendar's createEventInCalendarAsync.
import { err, ok, type Result } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { Platform, Share } from 'react-native';

import { googleCalendarUrl, toIcs, type CalendarEvent } from '../calendar';

export type CalendarOutcome = 'downloaded' | 'opened' | 'shared' | 'dismissed';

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

/** Hands the event to the phone's calendar with its fields filled in. */
export async function addToPhoneCalendar(event: CalendarEvent): Promise<Result<CalendarOutcome>> {
  if (Platform.OS === 'web') return download(event);
  if (Platform.OS === 'android') {
    const res = await openExternal(googleCalendarUrl(event));
    return res.ok ? ok('opened') : res;
  }
  try {
    const url = `data:text/calendar;charset=utf-8,${encodeURIComponent(toIcs(event))}`;
    const res = await Share.share({ url, title: event.title });
    return ok(res.action === Share.dismissedAction ? 'dismissed' : 'shared');
  } catch {
    return err('share_failed');
  }
}
