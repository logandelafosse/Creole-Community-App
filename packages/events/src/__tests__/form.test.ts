// Jest's zone is pinned to America/Chicago (tools/jest/setup.js).
import {
  endsNextDay,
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

  test('an end at the start is refused', () => {
    expect(validateEvent(draft({ endTime: '18:00' }))).toEqual({
      errors: { endTime: 'before_start' },
      fields: null,
    });
    expect(endsNextDay(draft({ endTime: '18:00' }))).toBeNull();
  });

  // The clocks change in Chicago on 2027-03-14 and 2027-11-07; the end is a day on the calendar
  // and a time on the clock, whatever the length of the night.
  test.each([
    ['2027-06-04', '9:00 PM', '1:00 AM', '2027-06-05T01:00'],
    ['2027-06-04', '9:00 PM', '8:59 PM', '2027-06-05T20:59'],
    ['2027-06-04', '21:00', '0:00', '2027-06-05T00:00'],
    ['2027-06-30', '21:00', '1:00', '2027-07-01T01:00'],
    ['2027-12-31', '22:00', '2:00', '2028-01-01T02:00'],
    ['2028-02-28', '22:00', '2:00', '2028-02-29T02:00'],
    ['2027-03-13', '21:00', '3:30', '2027-03-14T03:30'],
    ['2027-03-14', '21:00', '1:00', '2027-03-15T01:00'],
    ['2027-11-06', '21:00', '1:30', '2027-11-07T01:30'],
    ['2027-11-07', '23:30', '0:30', '2027-11-08T00:30'],
  ])('on %s from %s to %s ends the next day', (date, startTime, endTime, endsAt) => {
    const d = draft({ date, startTime, endTime });
    expect(validateEvent(d)).toMatchObject({ errors: {}, fields: { endsAt } });
    expect(endsNextDay(d)).toBe(endsAt.slice(0, 10));
  });

  test('no next day while the end is later, missing or unreadable, or the day is not known', () => {
    expect(endsNextDay(draft())).toBeNull();
    for (const endTime of ['', 'late']) expect(endsNextDay(draft({ endTime }))).toBeNull();
    const late = { startTime: '21:00', endTime: '1:00' };
    expect(endsNextDay(draft({ ...late, startTime: '' }))).toBeNull();
    expect(endsNextDay(draft({ ...late, date: '2027-02-29' }))).toBeNull();
  });

  test('starts at most two years ahead', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-01T12:00:00Z'));
    expect(validateEvent(draft({ date: '2028-12-31' })).errors).toEqual({});
    expect(validateEvent(draft({ date: '2029-01-02' }))).toEqual({
      errors: { date: 'too_far' },
      fields: null,
    });
    expect(validateEvent(draft({ date: '9999-12-30' })).errors).toEqual({ date: 'too_far' });
    now.mockRestore();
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
