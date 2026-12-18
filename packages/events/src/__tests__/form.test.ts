// Jest's zone is pinned to America/Chicago (tools/jest/setup.js).
import {
  EVENT_LIMITS,
  filterZones,
  parseDate,
  parseTime,
  phoneTimeZone,
  timeZoneChoices,
  validateEvent,
  type EventDraft,
} from '../index';

const year = new Date().getFullYear() + 1;
const draft = (over: Partial<EventDraft> = {}): EventDraft => ({
  title: ' Bal de maison ',
  description: '',
  date: `${year}-03-06`,
  startTime: '6:00 pm',
  endTime: '21:00',
  timeZone: 'America/Chicago',
  mode: 'in_person',
  place: ' Hall, Breaux Bridge ',
  onlineUrl: '',
  ...over,
});
const errorsOf = (over: Partial<EventDraft>) => validateEvent(draft(over)).errors;

test.each([
  ['18:30', '18:30'],
  ['6:30 pm', '18:30'],
  ['6 PM', '18:00'],
  ['12:15 am', '00:15'],
  ['12 pm', '12:00'],
  ['24:00', null],
  ['9:7', null],
  ['13 pm', null],
  ['', null],
])('the time %s reads as %s', (input, out) => expect(parseTime(input)).toBe(out));

test.each([
  [' 2028-02-29 ', '2028-02-29'],
  ['2027-02-29', null],
  ['2027-13-01', null],
  ['3/14/2027', null],
])('the date %s reads as %s', (input, out) => expect(parseDate(input)).toBe(out));

describe('validateEvent', () => {
  test('trims and gives wall-clock times in the chosen zone; the end is optional', () => {
    expect(validateEvent(draft())).toEqual({
      errors: {},
      fields: {
        title: 'Bal de maison',
        description: null,
        startsAt: `${year}-03-06T18:00`,
        endsAt: `${year}-03-06T21:00`,
        timeZone: 'America/Chicago',
        mode: 'in_person',
        place: 'Hall, Breaux Bridge',
        onlineUrl: null,
      },
    });
    expect(validateEvent(draft({ endTime: ' ' })).fields?.endsAt).toBeNull();
  });

  test.each(['17:00', '6 pm'])('an end at or before the start (%s) is refused', (endTime) => {
    expect(validateEvent(draft({ endTime }))).toEqual({
      errors: { endTime: 'before_start' },
      fields: null,
    });
  });

  test('empty, unreadable or too long fields', () => {
    const long = (n: number) => 'x'.repeat(n + 1);
    const bad = { title: ' ', place: '', date: 'soon', startTime: 'evening', endTime: 'late' };
    expect(errorsOf({ ...bad, description: long(EVENT_LIMITS.description) })).toEqual({
      title: 'empty',
      description: 'too_long',
      place: 'empty',
      date: 'invalid',
      startTime: 'invalid',
      endTime: 'invalid',
    });
    expect(errorsOf({ title: long(200), place: long(500) })).toEqual({
      title: 'too_long',
      place: 'too_long',
    });
  });

  test('an online event needs an https link and drops the place', () => {
    const online = (onlineUrl: string) => ({ mode: 'online' as const, place: 'Hall', onlineUrl });
    expect(errorsOf(online('http://x.org'))).toEqual({ onlineUrl: 'invalid' });
    expect(errorsOf(online(''))).toEqual({ onlineUrl: 'invalid' });
    expect(errorsOf(online(`https://x.org/${'a'.repeat(2048)}`))).toEqual({
      onlineUrl: 'too_long',
    });
    expect(validateEvent(draft(online(' https://x.org/bal '))).fields).toMatchObject({
      place: null,
      onlineUrl: 'https://x.org/bal',
    });
  });
});

describe('time zones', () => {
  test("the phone's zone is the default; the choices are sorted and unique", () => {
    expect(phoneTimeZone()).toBe('America/Chicago');
    const zones = timeZoneChoices();
    expect(zones).toEqual([...new Set(zones)].sort());
    expect(zones).toEqual(expect.arrayContaining(['America/Chicago', 'UTC', 'Europe/Paris']));
  });

  test('a short list when the phone cannot list zones', () => {
    const real = Intl.supportedValuesOf;
    // @ts-expect-error: some engines (older Hermes) have no supportedValuesOf.
    delete Intl.supportedValuesOf;
    try {
      const zones = timeZoneChoices();
      expect(zones).toEqual(expect.arrayContaining(['America/Chicago', 'America/New_York', 'UTC']));
      expect(zones.length).toBeLessThan(40);
    } finally {
      Intl.supportedValuesOf = real;
    }
  });

  test('search ignores case, spaces and underscores, and stops at the limit', () => {
    const zones = ['America/Chicago', 'America/New_York', 'Europe/Paris', 'UTC'];
    expect(filterZones(zones, 'new york')).toEqual(['America/New_York']);
    expect(filterZones(zones, 'AMERICA', 1)).toEqual(['America/Chicago']);
    expect(filterZones(zones, '  ')).toEqual(zones);
  });
});
