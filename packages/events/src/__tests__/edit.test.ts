import { checkDraft, draftOf, patchOf, wallTime, type EditableEvent } from '../index';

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
