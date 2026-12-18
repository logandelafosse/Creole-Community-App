import { assertEquals } from '@std/assert';
import { makeLogger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { makeEventsAdapter } from './adapter.ts';
import {
  DEFAULT_ZONE,
  type EventCounts,
  type EventItem,
  type EventsAdapter,
  eventsConfig,
  type EventSkip,
  parseCalendar,
} from './events.ts';
import { handleSource, parse, type SyncAdapter, type SyncInput } from './handler.ts';

const input: SyncInput = {
  source_key: 'jou_jordi',
  feed_url: 'https://e.com/feed/',
  timeout_ms: 15000,
  max_bytes: 2000000,
  sections: {},
  events_url: 'https://e.com/e.ics',
  events_time_zone: DEFAULT_ZONE,
};

const fixture = (name: string) => Deno.readTextFile(new URL(`./fixtures/${name}`, import.meta.url));

const cal = (...events: string[][]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']),
    'END:VCALENDAR',
  ].join('\r\n');
const one = (lines: string[]) =>
  parseCalendar(
    cal(['UID:x', 'SUMMARY:Placeholder', 'LOCATION:Placeholder Room', ...lines]),
    'America/Chicago',
  );

Deno.test('a saved calendar parses into events, exactly as written', async () => {
  const parsed = parseCalendar(await fixture('events.ics'), DEFAULT_ZONE);
  assertEquals(parsed.ok, true);
  if (!parsed.ok) return;
  assertEquals(parsed.value.items, [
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
  assertEquals(parsed.value.skips, [
    { index: 3, id: 'ev-4@example.com', reason: 'no_place' },
    { index: 4, id: 'ev-5@example.com', reason: 'no_time' },
    { index: 5, reason: 'no_id' },
    { index: 6, id: 'ev-7@example.com', reason: 'cancelled' },
    { index: 7, id: 'ev-1@example.com', reason: 'duplicate' },
    { index: 8, id: 'ev-9@example.com', reason: 'no_title' },
    { index: 9, id: 'ev-10@example.com', reason: 'bad_time' },
  ] satisfies EventSkip[]);
  assertEquals(JSON.stringify(parsed).includes('ALARM'), false, 'an alarm is never read');
});

Deno.test('a feed, a web page or junk is not a calendar', () => {
  assertEquals(parseCalendar('<rss version="2.0"><channel/></rss>', DEFAULT_ZONE), err('not_ical'));
  assertEquals(parseCalendar('<!doctype html><title>x</title>', DEFAULT_ZONE), err('not_ical'));
  assertEquals(parseCalendar('', DEFAULT_ZONE), err('not_ical'));
  assertEquals(parseCalendar(cal(), DEFAULT_ZONE), ok({ items: [], skips: [] }));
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
  const long = parseCalendar(
    cal([
      'UID:x',
      'DTSTART:20270110T100000Z',
      `SUMMARY:${'t'.repeat(250)}`,
      `DESCRIPTION:${'d'.repeat(6000)}`,
      `LOCATION:p\u0000${'p'.repeat(600)}`,
    ]),
    'UTC',
  );
  if (!long.ok) throw new Error(long.code);
  const item = long.value.items[0];
  assertEquals(
    [item?.title.length, item?.description?.length, item?.place?.length],
    [200, 5000, 500],
  );
  assertEquals(item?.place?.includes('\u0000'), false);
  const id = parseCalendar(
    cal([`UID:${'u'.repeat(501)}`, 'SUMMARY:x', 'DTSTART:20270110T100000Z']),
    'UTC',
  );
  assertEquals(id.ok && id.value.skips, [{ index: 0, reason: 'no_id' }]);
});

Deno.test('a source without an events feed sends nothing; a bad one is refused', () => {
  assertEquals(eventsConfig({}), ok({}));
  assertEquals(
    eventsConfig({ events_url: 'https://e.com/events.ics' }),
    ok({
      events_url: 'https://e.com/events.ics',
      events_time_zone: DEFAULT_ZONE,
    }),
  );
  assertEquals(eventsConfig({ events_url: 'file:///etc/passwd' }), err('invalid'));
  assertEquals(
    eventsConfig({
      events_url: 'https://e.com/e.ics',
      events_time_zone: 'Mars/Base',
    }),
    err('invalid'),
  );
  const { timeout_ms: _t, max_bytes: _m, ...sent } = input;
  assertEquals(parse(sent), ok(input));
});

// The run ----------------------------------------------------------------------------------

const RSS = '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title></channel></rss>';

type Fake = SyncAdapter &
  EventsAdapter & {
    calls: string[];
    events: Array<[string, EventItem[], string | null]>;
    skips: EventSkip[][];
  };

function fake(pages: Record<string, Result<string>>, events?: Result<EventCounts>): Fake {
  const f: Fake = {
    calls: [],
    events: [],
    skips: [],
    fetchFeed: (url) => {
      f.calls.push(`fetch ${url}`);
      return Promise.resolve(pages[url] ?? err('network'));
    },
    sync: (_key, _items, error) => {
      f.calls.push(`sync ${error}`);
      return Promise.resolve(ok({ ingested: 0, updated: 0, unchanged: 0, skipped: 0 }));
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
    'https://e.com/feed/': ok(RSS),
    'https://e.com/e.ics': ok(await fixture('events.ics')),
  });
  const result = await handleSource(input, f);
  assertEquals(f.calls, [
    'fetch https://e.com/feed/',
    'sync null',
    'fetch https://e.com/e.ics',
    'events null',
  ]);
  assertEquals(
    f.events[0]?.[1].map((e) => e.external_id),
    ['ev-1@example.com', 'ev-2@example.com', 'ev-3@example.com'],
  );
  assertEquals(f.skips[0]?.length, 7);
  assertEquals(JSON.stringify(f.skips).includes('Placeholder'), false, 'skips carry no text');
  assertEquals(
    result,
    ok({
      ingested: 0,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      malformed: 0,
      events: { synced: 3, past: 0, skipped: 0, malformed: 7 },
    }),
  );
});

Deno.test('without an events feed, only the feed runs', async () => {
  const f = fake({ 'https://e.com/feed/': ok(RSS) });
  const { events_url: _u, events_time_zone: _z, ...feedOnly } = input;
  const result = await handleSource(feedOnly, f);
  assertEquals(f.calls, ['fetch https://e.com/feed/', 'sync null']);
  assertEquals(result.ok, true);
});

Deno.test('a failed events fetch is recorded and returned, not thrown', async () => {
  const f = fake({
    'https://e.com/feed/': ok(RSS),
    'https://e.com/e.ics': err('timeout'),
  });
  assertEquals(await handleSource(input, f), err('timeout'));
  assertEquals(f.calls.at(-1), 'events fetch:timeout');
  const junk = fake({
    'https://e.com/feed/': ok(RSS),
    'https://e.com/e.ics': ok(RSS),
  });
  assertEquals(await handleSource(input, junk), err('not_ical'));
  assertEquals(junk.calls.at(-1), 'events parse:not_ical');
});

Deno.test('a failed feed still lets the events sync, and its code is returned', async () => {
  const f = fake({ 'https://e.com/e.ics': ok(cal()) });
  assertEquals(await handleSource(input, f), err('network'));
  assertEquals(f.calls, [
    'fetch https://e.com/feed/',
    'sync fetch:network',
    'fetch https://e.com/e.ics',
    'events null',
  ]);
});

Deno.test('a failed events RPC is returned', async () => {
  const f = fake(
    {
      'https://e.com/feed/': ok(RSS),
      'https://e.com/e.ics': ok(cal()),
    },
    err('forbidden'),
  );
  assertEquals(await handleSource(input, f), err('forbidden'));
});

Deno.test('the adapter calls api.sync_events and logs skips by index only', async () => {
  const calls: Array<[string, unknown]> = [];
  const lines: string[] = [];
  const a = makeEventsAdapter({
    service: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve({
        data: [{ synced: 1, past: 2, skipped: 3 }],
        error: null,
      });
    },
    fetch: (() => Promise.reject(new Error('unused'))) as typeof fetch,
    log: makeLogger('sync-sources', (l) => lines.push(l)),
  });
  assertEquals(
    await a.syncEvents('jou_jordi', [], 'fetch:timeout'),
    ok({ synced: 1, past: 2, skipped: 3 }),
  );
  assertEquals(calls, [
    [
      'sync_events',
      {
        source_key: 'jou_jordi',
        items: [],
        error: 'fetch:timeout',
      },
    ],
  ]);
  a.eventsSkipped([{ index: 4, id: 'ev-4', reason: 'no_place' }]);
  const line = JSON.parse(lines[0] ?? '{}');
  assertEquals(
    [line.event, line.index, line.id, line.reason],
    ['event_skipped', 4, 'ev-4', 'no_place'],
  );
});
