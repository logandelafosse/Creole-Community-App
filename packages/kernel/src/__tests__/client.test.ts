import { RealtimeChannel, RealtimeClient, REALTIME_SUBSCRIBE_STATES } from '@supabase/supabase-js';

import { watchSignIn } from '../answered';
import { createClient, errorCode, storageErrorCode, type StorageAdapter } from '../index';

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

  it('tells the app the code of each failed call, and nothing of the others', async () => {
    const failed = jest.fn();
    const answers = [
      [400, { code: 'P0001', message: 'kv:not_active' }],
      [403, { code: '42501', message: 'permission denied' }],
      [403, { ok: false, code: 'rate_limited' }],
      [200, 'new-id'],
    ] as const;
    const c = createClient<FakeDb>({
      url: 'https://example.supabase.co',
      publishableKey: 'sb_publishable_test',
      storage: memory(),
      fetch: jest.fn(async () => {
        const [status, body] = answers[failed.mock.calls.length] ?? [200, null];
        return new Response(JSON.stringify(body), { status });
      }) as unknown as typeof fetch,
      onFailure: failed,
    });
    await c.rpc('create_thing', { title: 'x' });
    await c.view('posts_feed');
    await expect(c.invoke('unfurl-link', {})).resolves.toEqual({ ok: false, code: 'rate_limited' });
    await expect(c.rpc('create_thing', { title: 'x' })).resolves.toMatchObject({ ok: true });
    expect(failed.mock.calls).toEqual([['not_active'], ['forbidden'], ['rate_limited']]);
  });

  it('does not throw when the network fails', async () => {
    const f = jest.fn(async () => {
      throw new TypeError('Network request failed');
    });
    const res = await client(f as unknown as typeof fetch).rpc('create_thing', { title: 'x' });
    expect(res).toEqual({ ok: false, code: 'network' });
  });

  it('tells how each RPC, upload and sign-in call ended', async () => {
    const onAnswer = jest.fn();
    const answers = [
      new Response(JSON.stringify('new-id')),
      new Response(JSON.stringify({ message: 'kv:not_active' }), { status: 400 }),
      new Response(JSON.stringify({ message: 'x' }), { status: 413 }),
      new Response('{}', { status: 429 }),
      new Response(JSON.stringify({ code: 'otp_expired' }), { status: 403 }),
      new Response('{}', { status: 500 }),
    ];
    const c = createClient<FakeDb>({
      url: 'https://example.supabase.co',
      publishableKey: 'sb_publishable_test',
      storage: memory(),
      fetch: (async () => answers.shift()!) as typeof fetch,
      onAnswer,
    });
    await c.rpc('create_thing', { title: 'x' });
    await c.rpc('create_thing', { title: 'x' });
    await c.storage.upload('photos', 'a.jpg', new Uint8Array(1), 'image/jpeg');
    await c.auth.signInWithOtp({ email: 'a@example.com' });
    await c.auth.verifyOtp({ email: 'a@example.com', token: '123456', type: 'email' });
    await c.auth.signInWithIdToken({ provider: 'google', token: 'x' });
    expect(onAnswer.mock.calls.map(([{ call, code }]) => [call, code])).toEqual([
      ['create_thing', null],
      ['create_thing', 'not_active'],
      ['upload', 'too_large'],
      ['otp', 'rate_limited'],
      ['verify', 'code_wrong'],
      ['token', 'sign_in_failed'],
    ]);
    expect(onAnswer.mock.calls[0][0]).toMatchObject({ args: { title: 'x' }, value: 'new-id' });
    expect(onAnswer.mock.calls[2][0]).toMatchObject({ args: { path: 'a.jpg' } });
    expect(onAnswer.mock.calls[0][0].ms).toBeGreaterThanOrEqual(0);
  });

  it('tells of a sign-in that got no answer, and says nothing of a session renewed', async () => {
    const onAnswer = jest.fn();
    const lost = async () => {
      throw new TypeError('Network request failed');
    };
    const watched = watchSignIn(lost as typeof fetch, onAnswer);
    const auth = 'https://example.supabase.co/auth/v1';
    await expect(watched(`${auth}/token?grant_type=pkce`)).rejects.toThrow('Network');
    await expect(watched(`${auth}/token?grant_type=refresh_token`)).rejects.toThrow('Network');
    await expect(watched(`${auth}/user`)).rejects.toThrow('Network');
    expect(onAnswer.mock.calls).toEqual([
      [{ call: 'token', code: 'network', ms: expect.any(Number) }],
    ]);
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

describe('kernel storage', () => {
  it('uploads without overwriting and reports success', async () => {
    const f = fakeFetch(200, { Key: 'media/a/b/full.jpg' });
    const res = await client(f as unknown as typeof fetch).storage.upload(
      'media',
      'a/b/full.jpg',
      new Uint8Array([0xff, 0xd8]),
      'image/jpeg',
    );
    expect(res).toEqual({ ok: true, value: null });
    const { url, headers } = requestOf(f);
    expect(url).toBe('https://example.supabase.co/storage/v1/object/media/a/b/full.jpg');
    expect(headers.get('x-upsert')).toBe('false');
  });

  it('maps a refused upload to a code', async () => {
    const f = fakeFetch(403, { statusCode: '403', error: 'Unauthorized', message: 'denied' });
    const res = await client(f as unknown as typeof fetch).storage.upload(
      'media',
      'someone-else/x/full.jpg',
      new Uint8Array([1]),
      'image/jpeg',
    );
    expect(res.ok).toBe(false);
  });

  it('builds public links without a network call', () => {
    const f = fakeFetch(200, null);
    const link = client(f as unknown as typeof fetch).storage.publicUrl('media', 'a/b/feed.jpg');
    expect(link).toBe('https://example.supabase.co/storage/v1/object/public/media/a/b/feed.jpg');
    expect(f).not.toHaveBeenCalled();
  });

  it('asks for a signed link to a private file', async () => {
    const f = fakeFetch(200, { signedURL: '/object/sign/claims/a/b/full.jpg?token=t' });
    const res = await client(f as unknown as typeof fetch).storage.signedUrl(
      'claims',
      'a/b/full.jpg',
      60,
    );
    expect(res.ok && res.value).toContain('/storage/v1/object/sign/claims/a/b/full.jpg?token=t');
  });

  describe('signedUrls', () => {
    const signedBody = [
      { error: null, path: 'a/1/feed.jpg', signedURL: '/object/sign/media/a/1/feed.jpg?token=1' },
      { error: 'Object not found', path: 'a/2/feed.jpg', signedURL: null },
    ];

    it('signs a batch in one request and gives null for a path that failed', async () => {
      const f = fakeFetch(200, signedBody);
      const res = await client(f as unknown as typeof fetch).storage.signedUrls(
        'media',
        ['a/1/feed.jpg', 'a/2/feed.jpg'],
        900,
      );
      expect(res.ok && res.value).toEqual([
        'https://example.supabase.co/storage/v1/object/sign/media/a/1/feed.jpg?token=1',
        null,
      ]);
      expect(f).toHaveBeenCalledTimes(1);
      const init = f.mock.calls[0]?.[1] as RequestInit;
      expect(JSON.parse(String(init.body))).toEqual({
        expiresIn: 900,
        paths: ['a/1/feed.jpg', 'a/2/feed.jpg'],
      });
    });

    it('makes no request for no paths', async () => {
      const f = fakeFetch(200, []);
      const res = await client(f as unknown as typeof fetch).storage.signedUrls('media', [], 900);
      expect(res).toEqual({ ok: true, value: [] });
      expect(f).not.toHaveBeenCalled();
    });

    it('maps a refused batch to a code', async () => {
      const f = fakeFetch(403, { statusCode: '403', error: 'Unauthorized', message: 'denied' });
      const res = await client(f as unknown as typeof fetch).storage.signedUrls(
        'media',
        ['a/1/feed.jpg'],
        900,
      );
      expect(res).toEqual({ ok: false, code: 'forbidden' });
    });
  });

  it.each([
    [{ statusCode: '403' }, 'forbidden'],
    [{ statusCode: 409 }, 'conflict'],
    [{ status: 413 }, 'too_large'],
    [{ statusCode: '404' }, 'not_found'],
    [{ message: 'TypeError: Network request failed' }, 'network'],
    [{ statusCode: '500' }, 'upload_failed'],
    [null, 'unknown'],
  ])('maps %j to %s', (error, code) => {
    expect(storageErrorCode(error)).toBe(code);
  });
});

describe('kernel functions', () => {
  it('posts to an Edge Function and unwraps its Result', async () => {
    const f = fakeFetch(200, { ok: true, value: { cached: true } });
    const res = await client(f as unknown as typeof fetch).invoke('unfurl-link', { url: 'u' });
    expect(res).toEqual({ ok: true, value: { cached: true } });
    expect(requestOf(f).url).toBe('https://example.supabase.co/functions/v1/unfurl-link');
  });

  it('maps a refusal to its code', async () => {
    const f = fakeFetch(422, { ok: false, code: 'blocked_address' });
    await expect(client(f as unknown as typeof fetch).invoke('unfurl-link', {})).resolves.toEqual({
      ok: false,
      code: 'blocked_address',
    });
  });

  it('maps a failed call to a code', async () => {
    const f = jest.fn(async () => {
      throw new TypeError('Network request failed');
    });
    await expect(client(f as unknown as typeof fetch).invoke('unfurl-link', {})).resolves.toEqual({
      ok: false,
      code: 'network',
    });
  });
});

describe('kernel realtime', () => {
  afterEach(() => jest.restoreAllMocks());

  it('joins a private channel with the session token, hears one event, and leaves', async () => {
    const order: string[] = [];
    jest.spyOn(RealtimeClient.prototype, 'setAuth').mockImplementation(async () => {
      order.push('auth');
    });
    const channel = jest.spyOn(RealtimeClient.prototype, 'channel');
    jest.spyOn(RealtimeChannel.prototype, 'subscribe').mockImplementation(function (
      this: RealtimeChannel,
      cb,
    ) {
      order.push('join');
      cb?.(REALTIME_SUBSCRIBE_STATES.SUBSCRIBED);
      return this;
    });
    const remove = jest.spyOn(RealtimeClient.prototype, 'removeChannel').mockResolvedValue('ok');
    const onEvent = jest.fn();
    const onStatus = jest.fn();
    const leave = client(fakeFetch(200, null) as unknown as typeof fetch).realtime.listen(
      'inbox:a1',
      'message.sent',
      onEvent,
      onStatus,
    );
    await new Promise((r) => setTimeout(r, 0));

    expect(order).toEqual(['auth', 'join']);
    expect(channel.mock.calls[0]?.[0]).toBe('inbox:a1');
    const ch = channel.mock.results[0]?.value as RealtimeChannel;
    expect(ch.private).toBe(true);
    expect(onStatus).toHaveBeenCalledWith('SUBSCRIBED');
    // The one binding Realtime dispatches `message.sent` broadcasts to.
    const binds = ch.bindings.broadcast ?? [];
    expect(binds.map((b) => b.filter)).toEqual([{ event: 'message.sent' }]);
    const msg = { type: 'broadcast', event: 'message.sent', payload: { id: 'x' } };
    binds[0]?.callback(msg, 'ref', 'join');
    expect(onEvent).toHaveBeenCalledWith({ id: 'x' });

    leave();
    expect(remove).toHaveBeenCalledWith(ch);
  });

  it('removes a channel still leaving before joining the same topic again', async () => {
    jest.spyOn(RealtimeClient.prototype, 'setAuth').mockResolvedValue(undefined);
    const joined: RealtimeChannel[] = [];
    jest.spyOn(RealtimeChannel.prototype, 'subscribe').mockImplementation(function (
      this: RealtimeChannel,
      cb,
    ) {
      joined.push(this);
      cb?.(REALTIME_SUBSCRIBE_STATES.SUBSCRIBED);
      return this;
    });
    // A leave waits for the server's reply; only then does Realtime drop the channel.
    let reply: () => void = () => undefined;
    const answered = new Promise<void>((r) => (reply = r));
    jest.spyOn(RealtimeClient.prototype, 'removeChannel').mockImplementation(async function (
      this: RealtimeClient,
      ch,
    ) {
      await answered;
      (this as unknown as { _remove(c: RealtimeChannel): void })._remove(ch);
      return 'ok';
    });
    const rt = client(fakeFetch(200, null) as unknown as typeof fetch).realtime;
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const leave = rt.listen('inbox:a1', 'message.sent', jest.fn(), jest.fn());
    await tick();
    leave();
    const onStatus = jest.fn();
    rt.listen('inbox:a1', 'message.sent', jest.fn(), onStatus);
    await tick();
    expect(joined).toHaveLength(1);
    reply();
    await tick();

    const [first, second] = joined;
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(onStatus).toHaveBeenCalledWith('SUBSCRIBED');
    const socket = (second as unknown as { socket: RealtimeClient }).socket;
    expect(socket.getChannels()).toEqual([second]);
  });

  it('does not join when left before the token is set', async () => {
    jest.spyOn(RealtimeClient.prototype, 'setAuth').mockResolvedValue(undefined);
    const channel = jest.spyOn(RealtimeClient.prototype, 'channel');
    const leave = client(fakeFetch(200, null) as unknown as typeof fetch).realtime.listen(
      'inbox:a1',
      'message.sent',
      jest.fn(),
      jest.fn(),
    );
    leave();
    await new Promise((r) => setTimeout(r, 0));
    expect(channel).not.toHaveBeenCalled();
  });
});
