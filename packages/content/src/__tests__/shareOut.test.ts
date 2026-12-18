import { err, ok, type Client, type Result, type ShareOutcome } from '@kv/kernel';

import { shareOut } from '../native';

jest.mock('@kv/kernel/native', () => ({ shareUrl: jest.fn() }));

const ID = '3f1c2b9e-8a4d-4c1e-9b2a-7d6e5f4a3b21';
// The share sheet, as kernel's native entry opens it.
const share = jest.requireMock<{
  shareUrl: jest.Mock<Promise<Result<ShareOutcome>>, [string]>;
}>('@kv/kernel/native').shareUrl;

function client(row: Record<string, unknown>) {
  return { rpc: jest.fn(async () => ok([row])) } as unknown as Client;
}

const post = { post_id: ID, author_actor_id: 'a1', created_at: '2026-12-16T10:00:00Z' };

beforeEach(() => share.mockReset());

describe('shareOut', () => {
  test("opens the share sheet with the post's link", async () => {
    share.mockResolvedValue(ok('shared'));
    await expect(shareOut(client({ ...post, shareable: true }), ID)).resolves.toEqual(ok('shared'));
    expect(share).toHaveBeenCalledWith(`https://links.example.com/p/${ID}`);
  });

  test('refuses a private-group post even when called directly', async () => {
    const res = await shareOut(client({ ...post, group_id: 'g1', shareable: false }), ID);
    expect(res).toEqual(err('private_group'));
    expect(share).not.toHaveBeenCalled();
  });

  test('refuses a post that is gone', async () => {
    const res = await shareOut(client({ unavailable: 'gone' }), ID);
    expect(res).toEqual(err('not_found'));
    expect(share).not.toHaveBeenCalled();
  });
});
