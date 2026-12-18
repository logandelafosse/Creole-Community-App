import { err, ok, type Client } from '@kv/kernel';

import { cancelEvent, createEvent, getEvent, listEvents, setGoing, updateEvent } from '../index';

type Rpc = jest.Mock<Promise<unknown>, [string, Record<string, unknown>]>;

function fakeClient(result: unknown) {
  const rpc: Rpc = jest.fn(async (_name: string, _args: Record<string, unknown>) => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const row = (id: string, over: Record<string, unknown> = {}) => ({
  event_id: id,
  post_id: `post-${id}`,
  organizer_actor_id: 'actor-1',
  organizer_kind: 'member',
  organizer_name: 'Ada',
  organizer_avatar_media_id: null,
  organizer_hidden: false,
  title: `Event ${id}`,
  description: null,
  starts_at: '2030-01-11T00:00:00+00:00',
  ends_at: null,
  time_zone: 'America/Chicago',
  event_mode: 'online',
  place: null,
  online_url: 'https://example.com/m',
  group_id: null,
  state: 'scheduled',
  going_count: 2,
  going: true,
  mine: false,
  next_cursor: null,
  ...over,
});

describe('listEvents', () => {
  it('asks for the first page of all events with no arguments', async () => {
    const { client, rpc } = fakeClient(ok([]));
    expect(await listEvents(client)).toEqual(ok({ items: [], nextCursor: null }));
    expect(rpc).toHaveBeenCalledWith('list_events', {});
  });

  it('passes mode, group and cursor, shapes rows in order and drops malformed ones', async () => {
    const { client, rpc } = fakeClient(
      ok([
        row('e1'),
        row('bad', { event_mode: 'hybrid' }),
        row('e2', { online_url: 'http://example.com', next_cursor: 'c2' }),
      ]),
    );
    const res = await listEvents(client, { mode: 'online', groupId: 'g1' }, 'c1');
    expect(rpc).toHaveBeenCalledWith('list_events', { mode: 'online', group: 'g1', cursor: 'c1' });
    if (!res.ok) throw new Error('expected ok');
    expect(res.value.nextCursor).toBe('c2');
    expect(res.value.items.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(res.value.items[0]).toEqual({
      id: 'e1',
      postId: 'post-e1',
      organizer: {
        actorId: 'actor-1',
        kind: 'member',
        name: 'Ada',
        avatarMediaId: null,
        hidden: false,
      },
      title: 'Event e1',
      description: null,
      startsAt: '2030-01-11T00:00:00+00:00',
      endsAt: null,
      timeZone: 'America/Chicago',
      mode: 'online',
      place: null,
      onlineUrl: 'https://example.com/m',
      groupId: null,
      state: 'scheduled',
      goingCount: 2,
      going: true,
      mine: false,
    });
    expect(res.value.items[1]?.onlineUrl).toBeNull();
  });

  it('passes a refusal through', async () => {
    const { client } = fakeClient(err('invalid'));
    expect(await listEvents(client, {}, 'nope')).toEqual(err('invalid'));
  });
});

describe('getEvent', () => {
  it('returns the event, or not_found when the server gives no row', async () => {
    const { client, rpc } = fakeClient(ok([row('e1', { state: 'cancelled' })]));
    const res = await getEvent(client, 'e1');
    expect(rpc).toHaveBeenCalledWith('get_event', { event: 'e1' });
    expect(res.ok && res.value.state).toBe('cancelled');
    expect(await getEvent(fakeClient(ok([])).client, 'e2')).toEqual(err('not_found'));
  });
});

describe('createEvent', () => {
  const input = {
    title: 'Supper',
    startsAt: '2030-01-10T18:00',
    timeZone: 'America/Chicago',
    mode: 'in_person' as const,
    place: 'Lafayette',
    onlineUrl: 'https://example.com/m',
    contentLanguage: 'en' as const,
  };

  it('sends one input object, keeping only the place or link of its mode', async () => {
    const { client, rpc } = fakeClient(
      ok([{ event_id: 'e1', post_id: 'p1', state: 'held', reason: 'held_term' }]),
    );
    expect(await createEvent(client, input)).toEqual(
      ok({ id: 'e1', postId: 'p1', state: 'held', reason: 'held_term' }),
    );
    expect(rpc).toHaveBeenCalledWith('create_event', {
      input: {
        title: 'Supper',
        description: null,
        starts_at: '2030-01-10T18:00',
        ends_at: null,
        time_zone: 'America/Chicago',
        mode: 'in_person',
        place: 'Lafayette',
        online_url: null,
        group: null,
        acting_as: null,
        content_language: 'en',
      },
    });
  });

  it('passes refusals through and rejects a malformed answer', async () => {
    expect(await createEvent(fakeClient(err('forbidden')).client, input)).toEqual(err('forbidden'));
    expect(await createEvent(fakeClient(ok([])).client, input)).toEqual(err('unknown'));
  });
});

describe('setGoing', () => {
  it('returns the going count', async () => {
    const { client, rpc } = fakeClient(ok(3));
    expect(await setGoing(client, 'e1', true)).toEqual(ok(3));
    expect(rpc).toHaveBeenCalledWith('set_going', { event: 'e1', going: true });
    expect(await setGoing(fakeClient(err('not_found')).client, 'e1', false)).toEqual(
      err('not_found'),
    );
  });

  it('gives unknown for a malformed answer', async () => {
    expect(await setGoing(fakeClient(ok(null)).client, 'e1', true)).toEqual(err('unknown'));
  });
});

describe('updateEvent and cancelEvent (K85)', () => {
  it('sends only the fields in the patch, with null to clear, and says when a term holds it', async () => {
    const { client, rpc } = fakeClient(ok([{ state: 'held', reason: 'held_term' }]));
    const patch = { title: 'Supper', endsAt: null, place: 'Hall', description: undefined };
    expect(await updateEvent(client, 'e1', patch)).toEqual(
      ok({ state: 'held', reason: 'held_term' }),
    );
    expect(rpc).toHaveBeenCalledWith('update_event', {
      event: 'e1',
      patch: { title: 'Supper', ends_at: null, place: 'Hall' },
    });
    const link = { startsAt: '2030-01-10 19:00', onlineUrl: 'https://x.test' };
    const sent = fakeClient(ok([{ state: 'published', reason: null }]));
    expect(await updateEvent(sent.client, 'e1', link)).toEqual(
      ok({ state: 'published', reason: null }),
    );
    expect(sent.rpc.mock.calls[0]?.[1].patch).toEqual({
      starts_at: '2030-01-10 19:00',
      online_url: 'https://x.test',
    });
  });

  it('passes refusals through and rejects a malformed answer', async () => {
    const update = (result: unknown) => updateEvent(fakeClient(result).client, 'e1', {});
    expect(await update(err('forbidden'))).toEqual(err('forbidden'));
    expect(await update(ok([]))).toEqual(err('unknown'));
    expect(await update(ok([{ state: 'deleted' }]))).toEqual(err('unknown'));
  });

  it('cancels by id, and passes refusals through', async () => {
    const { client, rpc } = fakeClient(ok(undefined));
    expect(await cancelEvent(client, 'e1')).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('cancel_event', { event: 'e1' });
    expect(await cancelEvent(fakeClient(err('invalid')).client, 'e1')).toEqual(err('invalid'));
  });
});
