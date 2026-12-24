import { ok } from '@kv/kernel';
import { inExpoGo, openExternal } from '@kv/kernel/native';
import * as Calendar from 'expo-calendar/legacy';
import { Platform } from 'react-native';

import { addToPhoneCalendar, icsFileName } from '../addToCalendar';
import type { CalendarEvent } from '../../index';

// noCalendarModule: a build made before expo-calendar was added.
type BuildFlags = { noCalendarModule?: boolean; fatalErrors?: string[] };
jest.mock('@kv/kernel/native', () => ({
  inExpoGo: jest.fn(() => false),
  hasNativeModule: (name: string) =>
    name === 'ExpoCalendar' && !(globalThis as BuildFlags).noCalendarModule,
  openExternal: jest.fn(),
}));
// Requiring the package without its native module, as Metro does it from a
// press: a fatal error (the red screen), and require returns undefined.
jest.mock('expo-calendar/legacy', () => {
  const g = globalThis as BuildFlags;
  if (g.noCalendarModule) {
    g.fatalErrors?.push("Cannot find native module 'ExpoCalendar'");
    return undefined;
  }
  return {
    createEventInCalendarAsync: jest.fn(),
    getCalendarPermissionsAsync: jest.fn(),
    requestCalendarPermissionsAsync: jest.fn(),
  };
});
const openLink = openExternal as jest.MockedFunction<typeof openExternal>;
const cal = jest.mocked(Calendar);

const event: CalendarEvent = {
  id: 'e1',
  title: 'Bal de maison',
  description: null,
  startsAt: '2027-03-06T00:00:00Z',
  endsAt: null,
  mode: 'in_person',
  place: 'Hall',
  onlineUrl: null,
  timeZone: 'America/New_York',
};

const os = Platform.OS;
const version = Platform.Version;
const setOs = (value: typeof Platform.OS, v: string | number = version) => {
  Object.defineProperty(Platform, 'OS', { value, configurable: true });
  Object.defineProperty(Platform, 'Version', { value: v, configurable: true });
};
const granted = (yes: boolean) =>
  ({
    granted: yes,
    status: yes ? 'granted' : 'denied',
    canAskAgain: true,
    expires: 'never',
  }) as never;

beforeEach(() => {
  cal.createEventInCalendarAsync.mockResolvedValue({ action: 'done', id: null } as never);
});

afterEach(() => {
  setOs(os, version);
  openLink.mockReset();
  jest.resetAllMocks();
});

test.each([
  ['android', 34],
  ['ios', '17.4'],
] as const)("%s opens the phone's own new-event screen, filled in", async (platform, v) => {
  setOs(platform, v);
  expect(await addToPhoneCalendar(event)).toEqual(ok('opened'));
  expect(cal.createEventInCalendarAsync).toHaveBeenCalledTimes(1);
  expect(cal.createEventInCalendarAsync).toHaveBeenCalledWith({
    title: 'Bal de maison',
    startDate: new Date('2027-03-06T00:00:00Z'),
    endDate: new Date('2027-03-06T02:00:00Z'),
    location: 'Hall',
    timeZone: 'America/New_York',
  });
  // No calendar access is asked for: the system screen needs none.
  expect(cal.requestCalendarPermissionsAsync).not.toHaveBeenCalled();
  expect(openLink).not.toHaveBeenCalled();
});

test('an online event gives its link as notes and as the URL', async () => {
  setOs('android', 34);
  await addToPhoneCalendar({
    ...event,
    description: 'Bring a dish.',
    mode: 'online',
    place: null,
    onlineUrl: 'https://example.com/m',
    endsAt: '2027-03-06T01:00:00Z',
  });
  expect(cal.createEventInCalendarAsync).toHaveBeenCalledWith({
    title: 'Bal de maison',
    startDate: new Date('2027-03-06T00:00:00Z'),
    endDate: new Date('2027-03-06T01:00:00Z'),
    location: 'https://example.com/m',
    notes: 'Bring a dish.\n\nhttps://example.com/m',
    url: 'https://example.com/m',
    timeZone: 'America/New_York',
  });
});

test('closing the screen without saving is not an error', async () => {
  setOs('ios', '18.0');
  cal.createEventInCalendarAsync.mockResolvedValue({ action: 'canceled', id: null } as never);
  expect(await addToPhoneCalendar(event)).toEqual(ok('opened'));
});

test('iOS 16 asks for calendar access first, then opens the screen', async () => {
  setOs('ios', '16.4');
  cal.getCalendarPermissionsAsync.mockResolvedValue(granted(false));
  cal.requestCalendarPermissionsAsync.mockResolvedValue(granted(true));
  expect(await addToPhoneCalendar(event)).toEqual(ok('opened'));
  expect(cal.requestCalendarPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(cal.createEventInCalendarAsync).toHaveBeenCalledTimes(1);
});

test('iOS 16 with access already given does not ask again', async () => {
  setOs('ios', '16.7');
  cal.getCalendarPermissionsAsync.mockResolvedValue(granted(true));
  expect(await addToPhoneCalendar(event)).toEqual(ok('opened'));
  expect(cal.requestCalendarPermissionsAsync).not.toHaveBeenCalled();
});

test('iOS 16 with access refused says so and opens nothing', async () => {
  setOs('ios', '16.4');
  cal.getCalendarPermissionsAsync.mockResolvedValue(granted(false));
  cal.requestCalendarPermissionsAsync.mockResolvedValue(granted(false));
  expect(await addToPhoneCalendar(event)).toEqual({ ok: false, code: 'calendar_denied' });
  expect(cal.createEventInCalendarAsync).not.toHaveBeenCalled();
  expect(openLink).not.toHaveBeenCalled();
});

test('a screen that fails to open is reported', async () => {
  setOs('android', 34);
  cal.createEventInCalendarAsync.mockRejectedValue(new Error('No activity found'));
  expect(await addToPhoneCalendar(event)).toEqual({ ok: false, code: 'calendar_failed' });
  expect(openLink).not.toHaveBeenCalled();
});

test("a build without the calendar screen falls back to Google Calendar's page", async () => {
  setOs('android', 34);
  cal.createEventInCalendarAsync.mockRejectedValue(
    Object.assign(new Error('unavailable'), { code: 'ERR_UNAVAILABLE' }),
  );
  openLink.mockResolvedValue(ok(undefined));
  expect(await addToPhoneCalendar(event)).toEqual(ok('opened'));
  expect(openLink.mock.calls[0]?.[0]).toMatch(
    /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE&text=Bal%20de%20maison&dates=20270306T000000Z%2F20270306T020000Z/,
  );
});

test("Expo Go, which has no calendar module, opens Google Calendar's page without asking", async () => {
  jest.mocked(inExpoGo).mockReturnValue(true);
  setOs('ios', '16.4');
  openLink.mockResolvedValue(ok(undefined));
  expect(await addToPhoneCalendar(event)).toEqual(ok('opened'));
  expect(cal.requestCalendarPermissionsAsync).not.toHaveBeenCalled();
  expect(cal.createEventInCalendarAsync).not.toHaveBeenCalled();
  expect(openLink.mock.calls[0]?.[0]).toMatch(
    /^https:\/\/calendar\.google\.com\/calendar\/render\?/,
  );
});

test('web downloads the .ics file', async () => {
  setOs('web');
  const g = globalThis as Record<string, unknown>;
  const saved = { document: g.document, URL: g.URL, Blob: g.Blob };
  const click = jest.fn();
  const anchor = { href: '', download: '', click };
  const blobs: unknown[][] = [];
  g.document = { createElement: () => anchor };
  g.URL = { createObjectURL: () => 'blob:1', revokeObjectURL: jest.fn() };
  g.Blob = class {
    constructor(...args: unknown[]) {
      blobs.push(args);
    }
  };
  try {
    expect(await addToPhoneCalendar(event)).toEqual(ok('downloaded'));
    expect(anchor).toMatchObject({ href: 'blob:1', download: 'Bal-de-maison.ics' });
    expect(click).toHaveBeenCalledTimes(1);
    expect(blobs[0]?.[1]).toEqual({ type: 'text/calendar' });
    expect(String((blobs[0]?.[0] as string[])[0])).toContain('SUMMARY:Bal de maison');
  } finally {
    Object.assign(g, saved);
  }
});

test('web with no document reports that nothing opened', async () => {
  setOs('web');
  const g = globalThis as Record<string, unknown>;
  const doc = g.document;
  delete g.document;
  try {
    expect(await addToPhoneCalendar(event)).toEqual({ ok: false, code: 'open_failed' });
  } finally {
    if (doc !== undefined) g.document = doc;
  }
});

test('icsFileName keeps letters and digits', () => {
  expect(icsFileName('Bal de maison: Créole 2027!')).toBe('Bal-de-maison-Creole-2027.ics');
  expect(icsFileName('!!!')).toBe('event.ics');
});

// Last: it starts a fresh module registry, so the package loads anew.
/* eslint-disable @typescript-eslint/no-require-imports */
test('a build without the calendar module falls back to the Google page too', async () => {
  const g = globalThis as BuildFlags;
  g.noCalendarModule = true;
  g.fatalErrors = [];
  try {
    jest.resetModules();
    const rn = require('react-native') as typeof import('react-native');
    Object.defineProperty(rn.Platform, 'OS', { value: 'ios', configurable: true });
    Object.defineProperty(rn.Platform, 'Version', { value: '18.0', configurable: true });
    const native = require('@kv/kernel/native') as { openExternal: jest.Mock };
    native.openExternal.mockResolvedValue({ ok: false, code: 'open_failed' });
    const mod = require('../addToCalendar') as typeof import('../addToCalendar');
    // The Google page's own failure is passed on.
    expect(await mod.addToPhoneCalendar(event)).toEqual({ ok: false, code: 'open_failed' });
    expect(native.openExternal).toHaveBeenCalledTimes(1);
    expect(g.fatalErrors).toEqual([]);
  } finally {
    delete g.noCalendarModule;
    delete g.fatalErrors;
  }
});
/* eslint-enable @typescript-eslint/no-require-imports */
