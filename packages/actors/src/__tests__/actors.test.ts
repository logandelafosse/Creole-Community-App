import { err, ok, type Client } from '@kv/kernel';

import { getActor, listMyActors, toActor } from '../index';

type Query = { eq: jest.Mock; limit: jest.Mock };

function clientWithView(value: unknown) {
  const query: Query = { eq: jest.fn(), limit: jest.fn() };
  query.eq.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  const view = jest.fn(async (_name: string, build?: (q: Query) => Query) => {
    build?.(query);
    return value;
  });
  return { client: { rpc: jest.fn(), view } as unknown as Client, view, query };
}

const pageRow = {
  actor_id: 'p1',
  kind: 'page',
  name: 'Page One',
  avatar_media_id: null,
  bio: null,
  place: null,
  languages: null,
  kv_level: null,
  professions: null,
  description: 'About',
  organization_type: 'cultural',
  contact: { email: 'hello@example.org', phone: 5 },
  links: ['https://example.org'],
  hours: null,
  claimed: false,
};

describe('getActor', () => {
  it('reads one active actor by id', async () => {
    const { client, view, query } = clientWithView(ok([pageRow]));
    const res = await getActor(client, 'p1');
    expect(view).toHaveBeenCalledWith('actor_view', expect.any(Function));
    expect(query.eq).toHaveBeenCalledWith('actor_id', 'p1');
    expect(res).toEqual(
      ok(
        expect.objectContaining({
          id: 'p1',
          kind: 'page',
          name: 'Page One',
          languages: [],
          contact: { email: 'hello@example.org' },
          links: ['https://example.org'],
          claimed: false,
        }),
      ),
    );
  });

  it('calls a hidden or missing actor not_found', async () => {
    const { client } = clientWithView(ok([]));
    await expect(getActor(client, 'gone')).resolves.toEqual(err('not_found'));
  });

  it('passes on a read error', async () => {
    const { client } = clientWithView(err('network'));
    await expect(getActor(client, 'p1')).resolves.toEqual(err('network'));
  });
});

describe('toActor', () => {
  it('drops an unknown Kouri-Vini level and a row of an unknown kind', () => {
    expect(toActor({ ...pageRow, kind: 'member', kv_level: 'expert' })?.kvLevel).toBeNull();
    expect(toActor({ ...pageRow, kv_level: 'fluent' })?.kvLevel).toBe('fluent');
    expect(toActor({ ...pageRow, kind: 'group' })).toBeNull();
  });
});

describe('listMyActors', () => {
  it('puts the member first, then pages by name', async () => {
    const { client, view } = clientWithView(
      ok([
        { actor_id: 'p2', kind: 'page', name: 'Zydeco Club', avatar_media_id: null },
        { actor_id: 'm1', kind: 'member', name: null, avatar_media_id: 'a1' },
        { actor_id: 'p1', kind: 'page', name: 'Archive', avatar_media_id: null },
      ]),
    );
    const res = await listMyActors(client);
    expect(view).toHaveBeenCalledWith('my_actors');
    expect(res.ok && res.value.map((a) => a.id)).toEqual(['m1', 'p1', 'p2']);
  });
});
