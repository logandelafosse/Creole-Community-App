import { err, ok, type Client } from '@kv/kernel';

import { listOrganizations, listOrganizationTypes } from '../index';

const row = {
  actor_id: 'p1',
  name: 'Café Kréyòl',
  description: null,
  organization_type: 'food',
  claimed: false,
  following: true,
  next_cursor: null,
};

function fake(rpc: (name: string) => unknown, rows: unknown[] = []) {
  const client = {
    rpc: jest.fn(async (name: string) => rpc(name)),
    view: jest.fn(async () => ok(rows)),
  };
  return { client: client as unknown as Client, rpc: client.rpc };
}

describe('listOrganizations', () => {
  it('sends only the filters given and reads the cursor off the last row', async () => {
    const { client, rpc } = fake(() =>
      ok([row, { ...row, actor_id: null }, { ...row, actor_id: 'p2', next_cursor: 'p2' }]),
    );
    const res = await listOrganizations(client, { type: 'food', search: '  café ' }, 'c1');
    expect(rpc).toHaveBeenCalledWith('list_organizations', {
      type: 'food',
      search: 'café',
      cursor: 'c1',
    });
    expect(res.ok && res.value.items.map((o) => o.id)).toEqual(['p1', 'p2']);
    expect(res.ok && res.value.items[0]).toMatchObject({ following: true, claimed: false });
    expect(res.ok && res.value.next).toBe('p2');

    await listOrganizations(client, { type: null, search: ' ' });
    expect(rpc).toHaveBeenLastCalledWith('list_organizations', {});
  });

  it('passes on an error', async () => {
    const { client } = fake(() => err('network'));
    await expect(listOrganizations(client, {})).resolves.toEqual(err('network'));
  });
});

test('listOrganizationTypes orders the codes', async () => {
  const { client } = fake(
    () => null,
    [
      { code: 'music', sort: 4 },
      { code: 'cultural', sort: 1 },
    ],
  );
  await expect(listOrganizationTypes(client)).resolves.toEqual(ok(['cultural', 'music']));
});
