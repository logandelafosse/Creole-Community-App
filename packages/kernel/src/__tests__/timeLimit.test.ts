// Every request has a time limit, and running out of it is an ordinary refusal.
import { createClient, storageErrorCode } from '../index';
import { fetchWithLimit, limitFor, TIME_LIMITS_MS } from '../timeLimit';

type Db = {
  api: {
    Views: { things: { Row: { id: string } } };
    Functions: {
      create_post: { Args: { text: string; key?: string }; Returns: string };
      get_post: { Args: { post: string }; Returns: string };
    };
  };
};

const make = (f: unknown) =>
  createClient<Db>({
    url: 'https://example.supabase.co',
    publishableKey: 'sb_publishable_test',
    fetch: f as typeof fetch,
    storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** Never answers. Fails once stopped, as fetch does; `named` is false for Expo's plain Error. */
const silent = (named = true) =>
  jest.fn(
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_ok, fail) =>
        init?.signal?.addEventListener('abort', () =>
          setTimeout(() => {
            const e = new Error('fetch failed: canceled');
            fail(named ? Object.assign(e, { name: 'AbortError' }) : e);
          }, 5),
        ),
      ),
  );

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

const rpcUrl = (name: string) => `https://x.supabase.co/rest/v1/rpc/${name}`;

test.each([
  ['a read', rpcUrl('get_post'), {}, 'request'],
  ['a view', 'https://x.supabase.co/rest/v1/things?select=*', {}, 'request'],
  ['a sign-in call', 'https://x.supabase.co/auth/v1/token?grant_type=refresh_token', {}, 'request'],
  ['a post with a key', rpcUrl('create_post'), { body: '{"text":"a","key":"k"}' }, 'request'],
  ['a post without one', rpcUrl('create_post'), { body: '{"text":"\\"key\\":\\"k\\""}' }, 'slow'],
  ['invite codes', rpcUrl('create_invite_codes'), { body: '{"count":1}' }, 'slow'],
  ['a new version of the rules', rpcUrl('publish_rules'), { body: '{"body_en":"a"}' }, 'slow'],
  ['a moderation action', rpcUrl('act'), { body: '{"action":"warn"}' }, 'slow'],
  ['a file', 'https://x.supabase.co/storage/v1/object/posts/a/b.jpg', {}, 'slow'],
  ['a link to a file', 'https://x.supabase.co/storage/v1/object/sign/posts/a', {}, 'request'],
] as const)('%s gets its limit', (_name, url, init, kind) => {
  expect(limitFor(url, init)).toBe(TIME_LIMITS_MS[kind]);
});

test.each([true, false])(
  'a request that never answers ends as timeout, and is stopped (named error: %s)',
  async (named) => {
    const f = silent(named);
    const done = jest.fn();
    void make(f).rpc('get_post', { post: 'p' }).then(done);
    await jest.advanceTimersByTimeAsync(TIME_LIMITS_MS.request - 1000);
    expect(done).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2000);
    expect(done).toHaveBeenCalledWith({ ok: false, code: 'timeout' });
    expect(f.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    // A read isn't started again by itself.
    expect(f).toHaveBeenCalledTimes(1);
  },
);

test('an answer that stops halfway ends as timeout too', async () => {
  const f = jest.fn(
    async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([34])) })),
  );
  const done = jest.fn();
  void make(f).rpc('get_post', { post: 'p' }).then(done);
  await jest.advanceTimersByTimeAsync(TIME_LIMITS_MS.request + 10);
  expect(done).toHaveBeenCalledWith({ ok: false, code: 'timeout' });
});

test('a request that finished in time is never stopped', async () => {
  const f = jest.fn(async (_url: unknown, _init?: RequestInit) => json('it'));
  const res = await fetchWithLimit(f as unknown as typeof fetch)('https://x.supabase.co/a');
  await expect(res.json()).resolves.toBe('it');
  await jest.advanceTimersByTimeAsync(TIME_LIMITS_MS.slow);
  expect(f.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
});

test("a lost connection is 'network', also when fetch throws a plain Error as Expo's does", async () => {
  const lost = jest.fn(async () => {
    throw new Error('fetch failed: unexpected end of stream');
  });
  const c = make(lost);
  const { storage } = c;
  await expect(c.rpc('create_post', { text: 'a', key: 'k' })).resolves.toEqual({
    ok: false,
    code: 'network',
  });
  await expect(c.invoke('unfurl-link', {})).resolves.toEqual({ ok: false, code: 'network' });
  await expect(
    storage.upload('posts', 'a/b.jpg', new Uint8Array([1]), 'image/jpeg'),
  ).resolves.toEqual({ ok: false, code: 'network' });
});

test('an upload and an Edge Function call that never answer say timeout', async () => {
  const done = jest.fn();
  const c = make(silent());
  const { storage } = c;
  void storage.upload('posts', 'a/b.jpg', new Uint8Array([1]), 'image/jpeg').then(done);
  await jest.advanceTimersByTimeAsync(TIME_LIMITS_MS.request + 1000);
  expect(done).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(TIME_LIMITS_MS.slow);
  expect(done).toHaveBeenCalledWith({ ok: false, code: 'timeout' });
  void c.invoke('unfurl-link', {}).then(done);
  await jest.advanceTimersByTimeAsync(TIME_LIMITS_MS.request + 10);
  expect(done).toHaveBeenLastCalledWith({ ok: false, code: 'timeout' });
  expect(storageErrorCode({ message: 'odd' })).toBe('upload_failed');
});

test('the refusal in an answer comes through', async () => {
  const c = make(jest.fn(async () => json({ ok: false, code: 'rate_limited' }, 429)));
  await expect(c.invoke('send-feedback', {})).resolves.toEqual({ ok: false, code: 'rate_limited' });
});

test("a caller's own signal stops the request, before it starts and after", async () => {
  const f = silent();
  const limited = fetchWithLimit(f as unknown as typeof fetch);
  const caller = new AbortController();
  const failed = jest.fn();
  limited('https://x.supabase.co/a', { signal: caller.signal }).catch(failed);
  caller.abort();
  await jest.advanceTimersByTimeAsync(10);
  expect(failed.mock.calls[0]?.[0]).toMatchObject({ name: 'AbortError' });
  await expect(limited('https://x.supabase.co/a', { signal: caller.signal })).rejects.toMatchObject(
    { name: 'AbortError' },
  );
  expect(f.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
});

describe('a database whose calls take no key yet', () => {
  const missing = { code: 'PGRST202', message: 'Could not find the function' };
  const bodies = (f: jest.Mock) =>
    f.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)));

  test('gets the call again without the key, once', async () => {
    const f = jest.fn(async (_url: unknown, init?: RequestInit) =>
      String(init?.body).includes('"key"') ? json(missing, 404) : json('new'),
    );
    await expect(make(f).rpc('create_post', { text: 'a', key: 'k' })).resolves.toEqual({
      ok: true,
      value: 'new',
    });
    expect(bodies(f)).toEqual([{ text: 'a', key: 'k' }, { text: 'a' }]);
  });

  test('and only then: another failure, or a call with no key, is not sent again', async () => {
    const f = jest.fn(async (_url: unknown, _init?: RequestInit) => json(missing, 404));
    const c = make(f);
    await expect(c.rpc('get_post', { post: 'p' })).resolves.toMatchObject({ code: 'not_found' });
    expect(f).toHaveBeenCalledTimes(1);
    f.mockImplementation(async () => json({ code: 'P0001', message: 'kv:suspended' }, 400));
    await expect(c.rpc('create_post', { text: 'a', key: 'k' })).resolves.toMatchObject({
      code: 'suspended',
    });
    expect(f).toHaveBeenCalledTimes(2);
  });
});
