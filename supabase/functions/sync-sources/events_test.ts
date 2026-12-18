import { assertEquals } from '@std/assert';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeEventsAdapter } from './adapter.ts';
import { DEFAULT_ZONE, eventsConfig, parseCalendar } from './events.ts';
import type { EventCounts, EventItem, EventsAdapter, EventSkip } from './events.ts';
import { handleSource, parse, type SyncAdapter, type SyncInput } from './handler.ts';

const input: SyncInput = {
  source_key: 'jou_jordi',
  feed_url: 'https://e.com/f',
  timeout_ms: 15000,
  max_bytes: 2000000,
  sections: {},
  events_url: 'https://e.com/e.ics',
  events_time_zone: DEFAULT_ZONE,
};

const NOW = Date.UTC(2026, 11, 18);
const fixture = (name: string) => Deno.readTextFile(new URL(`./fixtures/${name}`, import.meta.url));

const cal = (...events: string[][]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']),
    'END:VCALENDAR',
  ].join('\r\n');
const parsed = (text: string) => parseCalendar(text, DEFAULT_ZONE, NOW);
// The first copy of a property counts, so `lines` override the defaults.
const one = (lines: string[]) =>
  parsed(cal([...lines, 'UID:x', 'SUMMARY:Placeholder', 'LOCATION:Placeholder Room']));

Deno.test('a saved calendar parses into events, exactly as written', async () => {
  const got = parsed(await fixture('events.ics'));
  if (!got.ok) throw new Error(got.code);
  assertEquals(got.value.items, [
    {
      external_id: 'ev-1@example.com',
      title: 'Placeholder event one',
      description: 'First line of a placeholder description, with a comma.\nSecond line; folded.',
      starts_at: '2027-01-10T19:00:00',
      ends_at: '2027-01-10T21:00:00',
      time_zone: 'America/Chicago',
      mode: 'in_person',
      place: 'Placeholder Hall, 1 Example Street',
    },
    {
      external_id: 'ev-2@example.com',
      title: 'Placeholder online event',
      starts_at: '2027-01-15T00:00:00Z',
      ends_at: '2027-01-15T01:30:00Z',
      time_zone: DEFAULT_ZONE,
      mode: 'online',
      online_url: 'https://meet.example.com/placeholder',
    },
    {
      external_id: 'ev-3@example.com',
      title: 'Placeholder floating event',
      starts_at: '2027-01-20T18:30:00',
      time_zone: DEFAULT_ZONE,
      mode: 'in_person',
      place: 'Placeholder Park',
    },
  ] satisfies EventItem[]);
  assertEquals(got.value.skips, [
    { index: 3, id: 'ev-4@example.com', reason: 'no_place' },
    { index: 4, id: 'ev-5@example.com', reason: 'no_time' },
    { index: 5, reason: 'no_id' },
    { index: 6, id: 'ev-7@example.com', reason: 'cancelled' },
    { index: 7, id: 'ev-1@example.com', reason: 'repeating' },
    { index: 8, id: 'ev-9@example.com', reason: 'no_title' },
  ] satisfies EventSkip[]);
  assertEquals(JSON.stringify(got).includes('ALARM'), false, 'an alarm is never read');
});

Deno.test('a feed, a web page or junk is not a calendar', () => {
  assertEquals(parsed('<rss version="2.0"><channel/></rss>'), err('not_ical'));
  assertEquals(parsed('<!doctype html><title>x</title>'), err('not_ical'));
  assertEquals(parsed(''), err('not_ical'));
  assertEquals(parsed(cal()), ok({ items: [], skips: [], past: 0 }));
});

Deno.test('times are read strictly, in the zone they name', () => {
  const reason = (lines: string[]) => {
    const r = one(lines);
    return r.ok ? (r.value.skips[0]?.reason ?? r.value.items[0]) : r.code;
  };
  for (const bad of [
    'DTSTART:20271310T100000Z', // month 13
    'DTSTART:20270230T100000', // 30 February
    'DTSTART:20270110T246000Z',
    'DTSTART:2027-01-10T10:00:00Z',
    'DTSTART:20270110T1000Z',
    'DTSTART;TZID=America/Chicago:20270110T100000Z', // a zone and UTC at once
    'DTSTART;TZID=Not/AZone:20270110T100000',
  ]) {
    assertEquals(reason([bad]), 'bad_time', bad);
  }
  assertEquals(reason(['SUMMARY:x']), 'no_time');
  assertEquals(reason(['DTSTART:20270110T100000Z', 'RRULE:FREQ=WEEKLY']), 'repeating');
  // An end in another zone than the start can't be read in the event's zone.
  assertEquals(
    reason([
      'DTSTART;TZID=America/Chicago:20270110T100000',
      'DTEND;TZID=Europe/Paris:20270110T180000',
    ]),
    'bad_time',
  );
  assertEquals(reason(['DTSTART:20270110T100000Z', 'DTEND:20270110T1100']), 'bad_time');
  // An end in UTC carries its own offset, so any start zone reads it.
  const mixed = one(['DTSTART;TZID=Europe/Paris:20270110T100000', 'DTEND:20270110T110000Z']);
  const item = mixed.ok ? mixed.value.items[0] : undefined;
  assertEquals(
    [item?.starts_at, item?.ends_at, item?.time_zone],
    ['2027-01-10T10:00:00', '2027-01-10T11:00:00Z', 'Europe/Paris'],
  );
});

Deno.test('long text is cut to what the database keeps; a NUL is dropped', () => {
  const long = parsed(
    cal([
      'UID:x',
      'DTSTART:20270110T100000Z',
      `SUMMARY:${'t'.repeat(250)}`,
      `DESCRIPTION:${'d'.repeat(6000)}`,
      `LOCATION:p\u0000${'p'.repeat(600)}`,
    ]),
  );
  if (!long.ok) throw new Error(long.code);
  const item = long.value.items[0];
  assertEquals(
    [item?.title.length, item?.description?.length, item?.place?.length],
    [200, 5000, 500],
  );
  assertEquals(item?.place?.includes('\u0000'), false);
  const id = parsed(cal([`UID:${'u'.repeat(501)}`, 'SUMMARY:x', 'DTSTART:20270110T100000Z']));
  assertEquals(id.ok && id.value.skips, [{ index: 0, reason: 'no_id' }]);
  // Only lower-case https is a link, as the database checks it.
  const upper = one(['DTSTART:20270110T100000Z', 'LOCATION:HTTPS://e.com']);
  assertEquals(upper.ok && upper.value.items[0]?.mode, 'in_person');
});

Deno.test('events clearly over are left out before the cap; the overflow is counted', () => {
  const at = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');
  // 250 events a day apart, oldest first: 30 over, 220 to come.
  const ev = (id: string, start: string) => [`UID:${id}`, 'SUMMARY:x', 'LOCATION:y', start];
  const days = Array.from({ length: 250 }, (_, i) =>
    ev(`e${i}`, `DTSTART:${at(NOW + (i - 30) * 86_400_000 - 3_600_000)}`),
  );
  // A local start 20 hours before NOW (read as UTC) is left to the database's check.
  const r = parsed(cal(...days, ev('l', 'DTSTART:20261217T040000')));
  if (!r.ok) throw new Error(r.code);
  const { past, items, skips } = r.value;
  assertEquals([past, items.length, items[0]?.external_id, skips.length], [30, 200, 'e30', 21]);
  assertEquals(skips.at(-1), { index: 250, id: 'l', reason: 'overflow' });
  assertEquals(
    skips.filter((s) => s.reason !== 'overflow' || Object.keys(s).length !== 3),
    [],
  );
});

Deno.test('a source without an events feed sends nothing; a bad one is marked', () => {
  const url = 'https://e.com/events.ics';
  assertEquals(eventsConfig({}), {});
  assertEquals(eventsConfig({ events_url: url }), {
    events_url: url,
    events_time_zone: DEFAULT_ZONE,
  });
  for (const bad of ['file:///etc/passwd', 'http://e.com/e.ics', 'HTTPS://e.com/e.ics']) {
    assertEquals(eventsConfig({ events_url: bad }), { events_invalid: true }, bad);
  }
  const zone = { events_url: url, events_time_zone: 'Mars/Base' };
  assertEquals(eventsConfig(zone), { events_invalid: true });
  const { timeout_ms: _t, max_bytes: _m, ...sent } = input;
  assertEquals(parse(sent), ok(input));
});

// The run ----------------------------------------------------------------------------------

const FEED = { ingested: 0, updated: 0, unchanged: 0, skipped: 0 };
const RSS = '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title></channel></rss>';

type Fake = SyncAdapter &
  EventsAdapter & {
    calls: string[];
    limits: Array<{ accept?: string; httpsOnly?: boolean }>;
    events: Array<[string, EventItem[], string | null]>;
    skips: EventSkip[][];
  };

function fake(pages: Record<string, Result<string>>, events?: Result<EventCounts>): Fake {
  const f: Fake = {
    calls: [],
    limits: [],
    events: [],
    skips: [],
    fetchFeed: (url, { accept, httpsOnly }) => {
      f.calls.push(`fetch ${url}`);
      f.limits.push({ accept, httpsOnly });
      return Promise.resolve(pages[url] ?? err('network'));
    },
    sync: (_key, _items, error) => {
      f.calls.push(`sync ${error}`);
      return Promise.resolve(ok(FEED));
    },
    skipped: () => {},
    importSource: () => Promise.resolve(err('unknown')),
    rowsFailed: () => {},
    syncEvents: (key, items, error) => {
      f.calls.push(`events ${error}`);
      f.events.push([key, items, error]);
      return Promise.resolve(events ?? ok({ synced: items.length, past: 0, skipped: 0 }));
    },
    eventsSkipped: (skips) => {
      f.skips.push(skips);
    },
  };
  return f;
}

Deno.test('a run syncs the feed, then the events feed through one RPC', async () => {
  const f = fake({
    'https://e.com/f': ok(RSS),
    'https://e.com/e.ics': ok(await fixture('events.ics')),
  });
  const result = await handleSource(input, f, NOW);
  assertEquals(
    f.calls.join(),
    'fetch https://e.com/f,sync null,fetch https://e.com/e.ics,events null',
  );
  assertEquals(f.limits[1], { accept: 'text/calendar, */*;q=0.1', httpsOnly: true });
  const ids = f.events[0]?.[1].map((e) => e.external_id.slice(0, 4));
  assertEquals(ids, ['ev-1', 'ev-2', 'ev-3']);
  assertEquals(f.skips[0]?.length, 6);
  assertEquals(JSON.stringify(f.skips).includes('Placeholder'), false, 'skips carry no text');
  const events = { synced: 3, past: 0, skipped: 0, malformed: 6, overflow: 0 };
  assertEquals(result, ok({ ...FEED, malformed: 0, events }));
});

Deno.test('without an events feed, only the feed runs', async () => {
  const f = fake({ 'https://e.com/f': ok(RSS) });
  const { events_url: _u, events_time_zone: _z, ...feedOnly } = input;
  const result = await handleSource(feedOnly, f, NOW);
  assertEquals(f.calls, ['fetch https://e.com/f', 'sync null']);
  assertEquals(result.ok, true);
});

Deno.test('a failed events fetch is recorded and returned, not thrown', async () => {
  const f = fake({ 'https://e.com/f': ok(RSS), 'https://e.com/e.ics': err('timeout') });
  assertEquals(await handleSource(input, f, NOW), err('timeout'));
  assertEquals(f.calls.at(-1), 'events fetch:timeout');
  const junk = fake({ 'https://e.com/f': ok(RSS), 'https://e.com/e.ics': ok(RSS) });
  assertEquals(await handleSource(input, junk, NOW), err('not_ical'));
  assertEquals(junk.calls.at(-1), 'events parse:not_ical');
});

Deno.test('a failed feed still lets the events sync, and its code is returned', async () => {
  const f = fake({ 'https://e.com/e.ics': ok(cal()) });
  assertEquals(await handleSource(input, f, NOW), err('network'));
  assertEquals(
    f.calls.join(),
    'fetch https://e.com/f,sync fetch:network,fetch https://e.com/e.ics,events null',
  );
});

Deno.test('a bad events config still syncs the feed, and is recorded', async () => {
  const bad = parse({ ...input, events_time_zone: 'Mars/Base' });
  if (!bad.ok) throw new Error(bad.code);
  const f = fake({ 'https://e.com/f': ok(RSS) });
  assertEquals(await handleSource(bad.value, f, NOW), err('events_config_invalid'));
  assertEquals(f.calls, ['fetch https://e.com/f', 'sync null', 'events config:invalid']);
});

Deno.test('a failed events RPC is returned', async () => {
  const f = fake({ 'https://e.com/f': ok(RSS), 'https://e.com/e.ics': ok(cal()) }, err('no'));
  assertEquals(await handleSource(input, f, NOW), err('no'));
});

Deno.test('the adapter calls api.sync_events and logs skips by index only', async () => {
  const calls: Array<[string, unknown]> = [];
  const lines: string[] = [];
  const a = makeEventsAdapter({
    service: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve({ data: [{ synced: 1, past: 2, skipped: 3 }], error: null });
    },
    fetch: (() => Promise.reject(new Error('unused'))) as typeof fetch,
    log: makeLogger('sync-sources', (l) => lines.push(l)),
  });
  assertEquals(
    await a.syncEvents('jou_jordi', [], 'fetch:timeout'),
    ok({ synced: 1, past: 2, skipped: 3 }),
  );
  assertEquals(calls, [
    ['sync_events', { source_key: 'jou_jordi', items: [], error: 'fetch:timeout' }],
  ]);
  a.eventsSkipped([{ index: 4, id: 'ev-4', reason: 'no_place' }]);
  const line = JSON.parse(lines[0] ?? '{}');
  assertEquals(
    [line.event, line.index, line.id, line.reason],
    ['event_skipped', 4, 'ev-4', 'no_place'],
  );
});
