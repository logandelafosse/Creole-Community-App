import { ok } from '@kv/kernel';
import { openExternal } from '@kv/kernel/native';
import { Platform, Share } from 'react-native';

import { addToPhoneCalendar, icsFileName } from '../addToCalendar';
import type { CalendarEvent } from '../../index';

jest.mock('@kv/kernel/native', () => ({ openExternal: jest.fn() }));
const openLink = openExternal as jest.MockedFunction<typeof openExternal>;

const event: CalendarEvent = {
  id: 'e1',
  title: 'Bal de maison',
  description: null,
  startsAt: '2027-03-06T00:00:00Z',
  endsAt: null,
  mode: 'in_person',
  place: 'Hall',
  onlineUrl: null,
};

const os = Platform.OS;
const setOs = (value: typeof Platform.OS) =>
  Object.defineProperty(Platform, 'OS', { value, configurable: true });

afterEach(() => {
  setOs(os);
  openLink.mockReset();
  jest.restoreAllMocks();
});

test("Android opens Google Calendar's new-event page outside the app", async () => {
  setOs('android');
  openLink.mockResolvedValue(ok(undefined));
  expect(await addToPhoneCalendar(event)).toEqual(ok('opened'));
  expect(openLink.mock.calls[0]?.[0]).toMatch(
    /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE&text=Bal%20de%20maison&dates=20270306T000000Z%2F20270306T020000Z/,
  );
});

test('Android passes on why the link would not open', async () => {
  setOs('android');
  openLink.mockResolvedValue({ ok: false, code: 'open_failed' });
  expect(await addToPhoneCalendar(event)).toEqual({ ok: false, code: 'open_failed' });
});

test('iOS shares the .ics file', async () => {
  setOs('ios');
  const share = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
  expect(await addToPhoneCalendar(event)).toEqual(ok('shared'));
  const arg = share.mock.calls[0]?.[0] as { url: string; title: string };
  expect(arg.title).toBe('Bal de maison');
  expect(decodeURIComponent(arg.url)).toMatch(/^data:text\/calendar;charset=utf-8,BEGIN:VCALENDAR/);
  expect(openLink).not.toHaveBeenCalled();
});

test('iOS reports a share sheet that failed', async () => {
  setOs('ios');
  jest.spyOn(Share, 'share').mockRejectedValue(new Error('no'));
  expect(await addToPhoneCalendar(event)).toEqual({ ok: false, code: 'share_failed' });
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
