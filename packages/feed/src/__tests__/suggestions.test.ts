import { err, ok, type Client } from '@kv/kernel';

import { finishSuggestions, getSuggestions, setSuggestions, suggestionsDue } from '../index';

type Rpc = jest.Mock<Promise<unknown>, [string, Record<string, unknown>]>;

function fakeClient(result: unknown) {
  const rpc: Rpc = jest.fn(async (_name: string, _args: Record<string, unknown>) => result);
  return { client: { rpc } as unknown as Client, rpc };
}

const base = {
  description: null,
  photo_media_id: null,
  visibility: null,
  join_policy: null,
  member_count: null,
  following: null,
  my_role: null,
  requested: null,
};

const pageRow = (over: Record<string, unknown> = {}) => ({
  ...base,
  kind: 'actor',
  ref_id: 'p1',
  sort: 1,
  name: 'Sample Page',
  description: 'A page.',
  following: false,
  ...over,
});

const groupRow = (over: Record<string, unknown> = {}) => ({
  ...base,
  kind: 'group',
  ref_id: 'g1',
  sort: 2,
  name: 'Sample Group',
  photo_media_id: 'm1',
  visibility: 'private',
  join_policy: 'approval',
  member_count: 4,
  requested: false,
  ...over,
});

describe('getSuggestions', () => {
  it('shapes pages and groups in the server order, with my state', async () => {
    const { client, rpc } = fakeClient(
      ok([
        groupRow({ ref_id: 'g2', sort: 1, my_role: 'member', join_policy: 'open' }),
        pageRow({ sort: 2, following: true }),
        groupRow({ sort: 3, requested: true }),
      ]),
    );
    const res = await getSuggestions(client);
    expect(rpc).toHaveBeenCalledWith('get_suggestions', {});
    expect(res).toEqual(
      ok([
        {
          kind: 'group',
          group: {
            id: 'g2',
            name: 'Sample Group',
            description: null,
            photoMediaId: 'm1',
            visibility: 'private',
            joinPolicy: 'open',
            memberCount: 4,
            myRole: 'member',
          },
          membership: 'member',
        },
        { kind: 'page', id: 'p1', name: 'Sample Page', description: 'A page.', following: true },
        {
          kind: 'group',
          group: {
            id: 'g1',
            name: 'Sample Group',
            description: null,
            photoMediaId: 'm1',
            visibility: 'private',
            joinPolicy: 'approval',
            memberCount: 4,
            myRole: null,
          },
          membership: 'requested',
        },
      ]),
    );
  });

  it('shows a group I have not joined or asked as none', async () => {
    const { client } = fakeClient(ok([groupRow()]));
    const res = await getSuggestions(client);
    expect(res.ok && res.value[0]).toMatchObject({ kind: 'group', membership: 'none' });
  });

  it('drops malformed rows', async () => {
    const { client } = fakeClient(
      ok([
        pageRow({ name: null }),
        pageRow({ kind: 'post' }),
        groupRow({ visibility: 'secret' }),
        pageRow({ ref_id: 'p2', name: 'Kept' }),
      ]),
    );
    const res = await getSuggestions(client);
    expect(res.ok && res.value.map((s) => (s.kind === 'page' ? s.id : s.group.id))).toEqual(['p2']);
  });

  it('passes a refusal through', async () => {
    const { client } = fakeClient(err('not_active'));
    expect(await getSuggestions(client)).toEqual(err('not_active'));
  });
});

describe('setSuggestions', () => {
  it('sends pages as actors and groups as groups, in order', async () => {
    const { client, rpc } = fakeClient(ok(2));
    const res = await setSuggestions(client, [
      { kind: 'group', id: 'g1' },
      { kind: 'page', id: 'p1' },
    ]);
    expect(rpc).toHaveBeenCalledWith('set_suggestions', {
      refs: [
        { kind: 'group', id: 'g1' },
        { kind: 'actor', id: 'p1' },
      ],
    });
    expect(res).toEqual(ok(2));
  });

  it('passes a refusal through', async () => {
    const { client } = fakeClient(err('forbidden'));
    expect(await setSuggestions(client, [])).toEqual(err('forbidden'));
  });
});

describe('the gate step', () => {
  it('says whether the step is still to do', async () => {
    const { client, rpc } = fakeClient(ok(true));
    expect(await suggestionsDue(client)).toEqual(ok(true));
    expect(rpc).toHaveBeenCalledWith('suggestions_due', {});
    expect(await suggestionsDue(fakeClient(ok(false)).client)).toEqual(ok(false));
  });

  it('reads anything but true as done', async () => {
    expect(await suggestionsDue(fakeClient(ok(null)).client)).toEqual(ok(false));
  });

  it('finishes the step', async () => {
    const { client, rpc } = fakeClient(ok(null));
    expect(await finishSuggestions(client)).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('finish_suggestions', {});
    expect(await finishSuggestions(fakeClient(err('suspended')).client)).toEqual(err('suspended'));
  });
});
