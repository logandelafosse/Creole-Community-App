// Jest's zone is pinned to America/Chicago (tools/jest/setup.js).
import {
  eventEnd,
  eventTimes,
  googleCalendarUrl,
  isOver,
  toIcs,
  type CalendarEvent,
} from '../index';

const base: CalendarEvent = {
  id: 'e1',
  title: 'Bal de maison',
  description: null,
  // 6 PM in Lafayette (CST).
  startsAt: '2027-03-06T00:00:00Z',
  endsAt: '2027-03-06T03:00:00Z',
  mode: 'in_person',
  place: 'Hall, Breaux Bridge',
  onlineUrl: null,
};

describe('toIcs', () => {
  test('one VEVENT with UTC times, CRLF lines and the place', () => {
    const ics = toIcs(base, new Date('2027-01-02T03:04:05Z'));
    expect(ics.split('\r\n')).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//kv//events//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      'UID:e1@kv-events',
      'DTSTAMP:20270102T030405Z',
      'DTSTART:20270306T000000Z',
      'DTEND:20270306T030000Z',
      'SUMMARY:Bal de maison',
      'LOCATION:Hall\\, Breaux Bridge',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ]);
  });

  test('an event with no end lasts the default two hours', () => {
    expect(toIcs({ ...base, endsAt: null })).toContain('DTEND:20270306T020000Z');
    expect(eventEnd({ startsAt: base.startsAt, endsAt: null }).toISOString()).toBe(
      '2027-03-06T02:00:00.000Z',
    );
  });

  test('escapes text, and an online event carries its link as place, notes and URL', () => {
    const ics = toIcs({
      ...base,
      mode: 'online',
      place: null,
      onlineUrl: 'https://example.com/m',
      title: 'A; B, C\\D',
      description: 'Line one\nLine two',
    });
    expect(ics).toContain('SUMMARY:A\\; B\\, C\\\\D');
    expect(ics).toContain('DESCRIPTION:Line one\\nLine two\\n\\nhttps://example.com/m');
    expect(ics).toContain('LOCATION:https://example.com/m');
    expect(ics).toContain('URL:https://example.com/m');
  });

  test('folds lines over 75 octets without splitting a character', () => {
    const title = 'é'.repeat(80);
    const lines = toIcs({ ...base, title }).split('\r\n');
    const start = lines.findIndex((l) => l.startsWith('SUMMARY:'));
    const folded = [lines[start] ?? ''];
    for (let i = start + 1; lines[i]?.startsWith(' '); i++) folded.push(lines[i] ?? '');
    expect(folded.length).toBeGreaterThan(1);
    for (const l of folded) expect(Buffer.byteLength(l, 'utf8')).toBeLessThanOrEqual(75);
    expect(folded.map((l, i) => (i ? l.slice(1) : l)).join('')).toBe(`SUMMARY:${title}`);
  });
});

test("googleCalendarUrl fills Google Calendar's new-event page", () => {
  const url = new URL(googleCalendarUrl({ ...base, description: 'Music & food' }));
  expect(`${url.origin}${url.pathname}`).toBe('https://calendar.google.com/calendar/render');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    action: 'TEMPLATE',
    text: 'Bal de maison',
    dates: '20270306T000000Z/20270306T030000Z',
    details: 'Music & food',
    location: 'Hall, Breaux Bridge',
  });
});

describe('eventTimes', () => {
  test("in the phone's zone, with no note when the event's zone reads the same clock", () => {
    expect(eventTimes({ ...base, timeZone: 'America/Chicago' })).toEqual({
      day: 'March 5, 2027',
      hours: '6:00 PM – 9:00 PM',
      inEventZone: null,
    });
  });

  test("names the event's zone and its time there when that differs", () => {
    expect(eventTimes({ ...base, timeZone: 'America/New_York' }).inEventZone).toBe(
      'March 5, 2027 at 7:00 PM (America/New York)',
    );
  });

  test("a zone the phone can't read shows no note and keeps the phone's times", () => {
    for (const timeZone of ['localtime', 'posixrules', 'Factory', 'Not/A_Zone']) {
      expect(eventTimes({ ...base, timeZone })).toEqual({
        day: 'March 5, 2027',
        hours: '6:00 PM – 9:00 PM',
        inEventZone: null,
      });
    }
  });

  test('compares clocks, not names: a zone without daylight time matches only in one season', () => {
    // Like Phoenix beside Los Angeles: Regina keeps standard time, which is
    // the phone's (Chicago's) clock in winter but not in summer.
    const at = (startsAt: string) =>
      eventTimes({ ...base, startsAt, endsAt: null, timeZone: 'America/Regina' }).inEventZone;
    expect(at('2027-01-15T18:00:00Z')).toBeNull();
    expect(at('2027-07-01T18:00:00Z')).toBe('July 1, 2027 at 12:00 PM (America/Regina)');
  });

  test('an end on another day shows its date', () => {
    const t = eventTimes({ ...base, endsAt: '2027-03-07T03:00:00Z', timeZone: 'America/Chicago' });
    expect(t.hours).toBe('6:00 PM – March 6, 2027 at 9:00 PM');
  });
});

test('isOver: after the end, or the default length when there is none', () => {
  const at = (iso: string) => new Date(iso);
  expect(isOver(base, at('2027-03-06T02:59:00Z'))).toBe(false);
  expect(isOver(base, at('2027-03-06T03:00:00Z'))).toBe(true);
  expect(isOver({ ...base, endsAt: null }, at('2027-03-06T02:00:00Z'))).toBe(true);
});
