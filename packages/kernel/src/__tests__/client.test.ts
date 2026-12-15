import { createClient, errorCode, type StorageAdapter } from '../index';

// A small fake api schema, so the typed helpers can be exercised before real views exist.
type FakeDb = {
  api: {
    Views: { posts_feed: { Row: { id: string; author: string } } };
    Functions: { create_thing: { Args: { title: string }; Returns: string } };
  };
};

const memory = (): StorageAdapter => {
  const items = new Map<string, string>();
  return {
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => void items.set(k, v),
    removeItem: (k) => void items.delete(k),
  };
};

function fakeFetch(status: number, body: unknown) {
  return jest.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

function client(fetchImpl: typeof fetch) {
  return createClient<FakeDb>({
    url: 'https://example.supabase.co',
    publishableKey: 'sb_publishable_test',
    storage: memory(),
    fetch: fetchImpl,
  });
}

const requestOf = (f: jest.Mock) => {
  const [input, init] = f.mock.calls[0] as [RequestInfo | URL, RequestInit | undefined];
  return { url: String(input), headers: new Headers(init?.headers) };
};

describe('kernel client', () => {
  it('calls an api RPC and returns its value', async () => {
    const f = fakeFetch(200, 'new-id');
    const res = await client(f as unknown as typeof fetch).rpc('create_thing', { title: 'Hi' });
    expect(res).toEqual({ ok: true, value: 'new-id' });
    const { url, headers } = requestOf(f);
    expect(url).toBe('https://example.supabase.co/rest/v1/rpc/create_thing');
    expect(headers.get('Content-Profile')).toBe('api');
  });

  it('reads a view with filters', async () => {
    const f = fakeFetch(200, [{ id: '1', author: 'a' }]);
    const res = await client(f as unknown as typeof fetch).view('posts_feed', (q) =>
      q.eq('author', 'a').limit(20),
    );
    expect(res).toEqual({ ok: true, value: [{ id: '1', author: 'a' }] });
    const { url, headers } = requestOf(f);
    expect(url).toContain('/rest/v1/posts_feed?select=*&author=eq.a&limit=20');
    expect(headers.get('Accept-Profile')).toBe('api');
  });

  it('turns an RPC reason into its code', async () => {
    const f = fakeFetch(400, { code: 'P0001', message: 'kv:rules_not_accepted' });
    const res = await client(f as unknown as typeof fetch).rpc('create_thing', { title: 'x' });
    expect(res).toEqual({ ok: false, code: 'rules_not_accepted' });
  });

  it('maps Postgres errors to stable codes', async () => {
    const f = fakeFetch(403, { code: '42501', message: 'permission denied for table things' });
    const res = await client(f as unknown as typeof fetch).view('posts_feed');
    expect(res).toEqual({ ok: false, code: 'forbidden' });
  });

  it('does not throw when the network fails', async () => {
    const f = jest.fn(async () => {
      throw new TypeError('Network request failed');
    });
    const res = await client(f as unknown as typeof fetch).rpc('create_thing', { title: 'x' });
    expect(res).toEqual({ ok: false, code: 'network' });
  });

  it('has no table write path', () => {
    const c = client(fakeFetch(200, null) as unknown as typeof fetch);
    // @ts-expect-error: the client exposes views and RPCs only.
    expect(c.from).toBeUndefined();
    // @ts-expect-error: unknown RPC names are a type error.
    void c.rpc('drop_everything', {});
  });
});

describe('errorCode', () => {
  it.each([
    [{ code: '23505', message: 'duplicate key' }, 'conflict'],
    [{ code: 'PGRST116', message: 'no rows' }, 'not_found'],
    [{ code: '22P02', message: 'bad uuid' }, 'invalid'],
    [{ code: 'XX000', message: 'boom' }, 'unknown'],
    [null, 'unknown'],
  ])('%j -> %s', (error, code) => {
    expect(errorCode(error)).toBe(code);
  });
});
