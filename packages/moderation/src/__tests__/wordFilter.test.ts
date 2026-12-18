import { err, ok, type Client } from '@kv/kernel';

import { listWordFilter, updateWordFilter } from '../index';

function fakeClient(result: unknown) {
  const rpc = jest.fn(async () => result);
  return { client: { rpc } as unknown as Client, rpc };
}

describe('listWordFilter', () => {
  it('maps the terms', async () => {
    const { client, rpc } = fakeClient(
      ok([
        { term: 'aa', list: 'block', version: 2, created_at: 't1' },
        { term: 'bb', list: 'hold', version: 1, created_at: 't2' },
      ]),
    );
    await expect(listWordFilter(client)).resolves.toEqual(
      ok([
        { term: 'aa', list: 'block', version: 2, createdAt: 't1' },
        { term: 'bb', list: 'hold', version: 1, createdAt: 't2' },
      ]),
    );
    expect(rpc).toHaveBeenCalledWith('list_word_filter', {});
  });

  it('passes errors through', async () => {
    const { client } = fakeClient(err('forbidden'));
    await expect(listWordFilter(client)).resolves.toEqual(err('forbidden'));
  });
});

describe('updateWordFilter', () => {
  it('sends only the non-empty lists, trimmed, and returns the count', async () => {
    const { client, rpc } = fakeClient(ok(2));
    await expect(
      updateWordFilter(client, { block: [' aa ', ''], hold: [], remove: ['cc'] }),
    ).resolves.toEqual(ok(2));
    expect(rpc).toHaveBeenCalledWith('update_word_filter', {
      patch: { block: ['aa'], remove: ['cc'] },
    });
  });

  it('is invalid without a term, and sends nothing', async () => {
    const { client, rpc } = fakeClient(ok(0));
    await expect(updateWordFilter(client, { block: ['  '] })).resolves.toEqual(err('invalid'));
    expect(rpc).not.toHaveBeenCalled();
  });
});
