import { checkDraft, draftOf, nextDayEnd, patchOf, wallTime, type EditableEvent } from '../index';

// How far ahead an event may start is counted from now.
beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2029-12-01T12:00:00Z')));
afterEach(() => jest.restoreAllMocks());

// 6 PM to 8:30 PM in Chicago.
const event = (over: Partial<EditableEvent> = {}): EditableEvent => ({
  title: 'Supper',
  description: null,
  startsAt: '2030-01-11T00:00:00+00:00',
  endsAt: '2030-01-11T02:30:00+00:00',
  timeZone: 'America/Chicago',
  mode: 'in_person',
  place: 'Hall, Lafayette',
  onlineUrl: null,
  ...over,
});
const online = event({ mode: 'online', place: null, onlineUrl: 'https://x.test/m', endsAt: null });

test("wallTime reads an instant on the event's clock, or keeps it when the zone is unknown", () => {
  expect(wallTime('2030-01-11T00:00:00+00:00', 'America/Chicago')).toBe('2030-01-10 18:00');
  expect(wallTime('2030-07-01T00:05:00Z', 'Europe/Paris')).toBe('2030-07-01 02:05');
  expect(wallTime('2030-01-01T00:00:00Z', 'Not/A_Zone')).toBe('2030-01-01T00:00:00Z');
});

test('draftOf starts from the event as it is: its place, or its link and no end', () => {
  expect(draftOf(event())).toEqual({
    title: 'Supper',
    description: '',
    starts: '2030-01-10 18:00',
    ends: '2030-01-10 20:30',
    where: 'Hall, Lafayette',
  });
  expect(draftOf(online)).toMatchObject({ ends: '', where: 'https://x.test/m' });
});

describe('checkDraft', () => {
  const ok = draftOf(event());

  it('takes the event as it is, and wants a name, a start and a place', () => {
    expect(checkDraft(event(), ok)).toEqual({});
    expect(checkDraft(event(), { ...ok, title: ' ', starts: '', where: '' })).toEqual({
      title: 'required',
      starts: 'required',
      where: 'required',
    });
  });

  it('reads times like 2030-01-31 18:30 or with an offset, and wants the end after the start', () => {
    expect(checkDraft(event(), { ...ok, starts: 'tomorrow', ends: '6pm' })).toEqual({
      starts: 'time',
      ends: 'time',
    });
    const offset = { ...ok, starts: '2030-01-10T18:00:00-06:00', ends: '' };
    expect(checkDraft(event(), offset)).toEqual({});
    for (const ends of ['2030-01-10 18:00', '2030-01-09 23:00']) {
      expect(checkDraft(event(), { ...ok, ends })).toEqual({ ends: 'endBeforeStart' });
    }
  });

  it("wants an https link for an online event, and keeps to the server's lengths", () => {
    expect(checkDraft(online, { ...draftOf(online), where: 'http://x.test' })).toEqual({
      where: 'link',
    });
    const long = { title: 'a'.repeat(201), description: 'b'.repeat(5001), where: 'c'.repeat(501) };
    expect(checkDraft(event(), { ...ok, ...long })).toEqual({
      title: 'tooLong',
      description: 'tooLong',
      where: 'tooLong',
    });
  });
});

describe('patchOf', () => {
  it('is empty when nothing changed, spaces aside', () => {
    expect(patchOf(event(), { ...draftOf(event()), title: ' Supper ' })).toEqual({});
  });

  it('sends what changed, clearing an emptied end or description', () => {
    const e = event({ description: 'Bring a dish.' });
    const draft = { title: 'Big supper', description: '', starts: '2030-01-10 19:00', ends: '' };
    expect(patchOf(e, { ...draftOf(e), ...draft, where: 'Hall, Breaux Bridge' })).toEqual({
      title: 'Big supper',
      description: null,
      startsAt: '2030-01-10 19:00',
      endsAt: null,
      place: 'Hall, Breaux Bridge',
    });
    expect(patchOf(online, { ...draftOf(online), where: 'https://x.test/n' })).toEqual({
      onlineUrl: 'https://x.test/n',
    });
  });
});

describe('an end earlier on the clock than the start', () => {
  const draft = (starts: string, ends: string) => ({ ...draftOf(event()), starts, ends });

  it('on the same date, means the next day', () => {
    const d = draft('2030-01-10 21:00', ' 2030-01-10T01:00 ');
    expect(nextDayEnd(event(), d)).toBe('2030-01-11 01:00');
    expect(checkDraft(event(), d)).toEqual({});
    expect(patchOf(event(), d)).toEqual({
      startsAt: '2030-01-10 21:00',
      endsAt: '2030-01-11 01:00',
    });
  });

  it('moves with a start made later, though the end was not typed', () => {
    const d = draft('2030-01-10 21:00', '2030-01-10 20:30');
    expect(patchOf(event(), d)).toEqual({
      startsAt: '2030-01-10 21:00',
      endsAt: '2030-01-11 20:30',
    });
  });

  it('is only for that date: an end on an earlier day, at the start, or later stays as typed', () => {
    for (const ends of ['2030-01-09 23:00', '2030-01-10 21:00', '2030-01-10 23:00', '', '1:00']) {
      expect(nextDayEnd(event(), draft('2030-01-10 21:00', ends))).toBeNull();
    }
  });

  it('counts calendar days over a month, a year and the nights the clocks change', () => {
    for (const [day, next] of [
      ['2030-01-31', '2030-02-01'],
      ['2030-12-31', '2031-01-01'],
      ['2030-03-09', '2030-03-10'],
      ['2030-11-02', '2030-11-03'],
      ['2030-11-03', '2030-11-04'],
    ]) {
      const d = draft(`${day} 21:00`, `${day} 01:30`);
      expect(nextDayEnd(event(), d)).toBe(`${next} 01:30`);
    }
  });

  // On 2030-11-03 Chicago's clocks go back at 2 AM: this is 1:30 AM to 1:15 AM, 45 minutes later.
  it('leaves an event across the hour that repeats as it is until its times are edited', () => {
    const e = event({ startsAt: '2030-11-03T06:30:00Z', endsAt: '2030-11-03T07:15:00Z' });
    const d = draftOf(e);
    expect([d.starts, d.ends]).toEqual(['2030-11-03 01:30', '2030-11-03 01:15']);
    expect(nextDayEnd(e, d)).toBeNull();
    expect(checkDraft(e, { ...d, title: 'Late supper' })).toEqual({});
    expect(patchOf(e, { ...d, title: 'Late supper' })).toEqual({ title: 'Late supper' });
  });
});

describe('times out of range', () => {
  const check = (starts: string, ends: string, over: Partial<EditableEvent> = {}) =>
    checkDraft(event(over), { ...draftOf(event(over)), starts, ends });

  it('starts at most two years ahead', () => {
    expect(check('2031-12-01 18:00', '')).toEqual({});
    expect(check('2031-12-03 18:00', '2031-12-03 20:00')).toEqual({ starts: 'tooFar' });
  });

  it('lasts at most 31 days', () => {
    expect(check('2030-01-10 18:00', '2030-02-10 18:00')).toEqual({});
    expect(check('2030-01-10 18:00', '2030-02-10 18:01')).toEqual({ ends: 'lastsTooLong' });
    expect(check('2030-01-10 18:00', '9999-12-30 18:00')).toEqual({ ends: 'lastsTooLong' });
  });

  it('keeps the times an event was saved with', () => {
    const over = { startsAt: '2035-01-11T00:00:00Z', endsAt: '2035-06-11T00:00:00Z' };
    const e = event(over);
    expect(checkDraft(e, { ...draftOf(e), title: 'Late supper' })).toEqual({});
    expect(check('2035-01-12 18:00', draftOf(e).ends, over)).toEqual({
      starts: 'tooFar',
      ends: 'lastsTooLong',
    });
  });
});
