import { err, ok, type Client } from '@kv/kernel';

import { decideClaim, getMyClaim, listClaims, submitClaim, validateClaim } from '../index';

function fake(rpc: (name: string) => unknown, rows: unknown[] = []) {
  const q = { eq: jest.fn(), order: jest.fn(), limit: jest.fn() };
  q.eq.mockReturnValue(q);
  q.order.mockReturnValue(q);
  q.limit.mockReturnValue(q);
  const client = {
    rpc: jest.fn(async (name: string) => rpc(name)),
    view: jest.fn(async (_name: string, build?: (b: typeof q) => unknown) => {
      build?.(q);
      return ok(rows);
    }),
  };
  return { client: client as unknown as Client, rpc: client.rpc, q };
}

const pending = {
  claim_id: 'c1',
  page_id: 'p1',
  page_name: 'Café Kréyòl',
  claimant_actor_id: 'a1',
  claimant_name: 'Ada',
  proof_text: 'I run it',
  proof_media_ids: ['m1'],
  created_at: '2026-12-18T10:00:00Z',
  next_cursor: null,
};

describe('validateClaim', () => {
  it('needs a proof within the limit and at most four photos', () => {
    expect(validateClaim('  ', 0)).toEqual({ proof: 'required' });
    expect(validateClaim('a'.repeat(2001), 5)).toEqual({ proof: 'too_long', photos: 'too_many' });
    expect(validateClaim(` ${'é'.repeat(2000)} `, 4)).toEqual({});
  });
});

describe('submitClaim', () => {
  it('sends the trimmed proof and photo ids', async () => {
    const { client, rpc } = fake(() => ok('c1'));
    expect(await submitClaim(client, 'p1', '  I run it ', ['m1'])).toEqual(ok('c1'));
    expect(rpc).toHaveBeenCalledWith('submit_claim', {
      page: 'p1',
      proof_text: 'I run it',
      media_ids: ['m1'],
    });
  });

  it('sends nothing when the draft has errors', async () => {
    const { client, rpc } = fake(() => ok('c1'));
    const res = await submitClaim(client, 'p1', '', []);
    expect(res).toMatchObject({
      ok: false,
      code: 'invalid',
      params: { fields: { proof: 'required' } },
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('getMyClaim', () => {
  it('reads my newest claim on the page', async () => {
    const { client, q } = fake(
      () => null,
      [{ claim_id: 'c1', state: 'rejected', note: 'Send more' }],
    );
    expect(await getMyClaim(client, 'p1')).toEqual(
      ok({ id: 'c1', state: 'rejected', note: 'Send more' }),
    );
    expect(q.eq).toHaveBeenCalledWith('page_id', 'p1');
    expect(q.order).toHaveBeenCalledWith('created_at', { ascending: false });
  });

  it('is null with no claim or an unknown state', async () => {
    expect(await getMyClaim(fake(() => null).client, 'p1')).toEqual(ok(null));
    const odd = fake(() => null, [{ claim_id: 'c1', state: 'lost', note: null }]);
    expect(await getMyClaim(odd.client, 'p1')).toEqual(ok(null));
  });
});

describe('listClaims', () => {
  it('shapes the rows and reads the cursor off the last row', async () => {
    const { client, rpc } = fake(() =>
      ok([
        pending,
        { ...pending, claim_id: null },
        { ...pending, claim_id: 'c2', next_cursor: 'n' },
      ]),
    );
    const res = await listClaims(client, 'k');
    expect(rpc).toHaveBeenCalledWith('list_claims', { cursor: 'k' });
    expect(res.ok && res.value.items.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(res.ok && res.value.items[0]).toMatchObject({
      pageName: 'Café Kréyòl',
      claimantName: 'Ada',
      proof: 'I run it',
      photoIds: ['m1'],
    });
    expect(res.ok && res.value.next).toBe('n');
  });

  it('passes a refusal on', async () => {
    expect(await listClaims(fake(() => err('forbidden')).client)).toEqual(err('forbidden'));
  });
});

describe('decideClaim', () => {
  it('sends the decision with a trimmed note, or none', async () => {
    const { client, rpc } = fake(() => ok(null));
    expect(await decideClaim(client, 'c1', false, '  Send a photo ')).toEqual(ok(null));
    expect(rpc).toHaveBeenCalledWith('decide_claim', {
      claim: 'c1',
      approve: false,
      note: 'Send a photo',
    });
    await decideClaim(client, 'c1', true, '   ');
    expect(rpc).toHaveBeenLastCalledWith('decide_claim', { claim: 'c1', approve: true });
  });

  it('refuses a note over the limit before sending', async () => {
    const { client, rpc } = fake(() => ok(null));
    expect(await decideClaim(client, 'c1', false, 'a'.repeat(1001))).toMatchObject({
      ok: false,
      code: 'invalid',
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});
