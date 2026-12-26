import { err, ok, type Client } from '@kv/kernel';

import {
  hasSession,
  listSignInMethods,
  readRedirect,
  retrySession,
  signedInAccount,
  signIn,
  signOut,
  storedAccount,
  type ProviderAdapter,
  type ProviderResult,
} from '../index';

function fakeClient() {
  const auth = {
    signInWithIdToken: jest.fn(async () => ({ data: {}, error: null })),
    exchangeCodeForSession: jest.fn(async () => ({ data: {}, error: null })),
    getSession: jest.fn(async () => ({
      data: { session: { access_token: 'x', user: { id: 'acct-1' } } },
      error: null,
    })),
    signOut: jest.fn(async () => ({ error: null })),
  };
  const rpc = jest.fn(async () =>
    ok([{ id: 'google' }, { id: 'apple' }, { id: 'carrier_pigeon' }, { id: 'email' }]),
  );
  const invoke = jest.fn(async () => ok({ outcome: 'stored' }));
  const client = { rpc, view: jest.fn(), auth, invoke } as unknown as Client;
  return { client, auth, rpc, invoke };
}

const adapter =
  (result: ProviderResult): ProviderAdapter =>
  async () =>
    result;

describe('sign-in methods', () => {
  it('lists the enabled methods and skips ids it does not know', async () => {
    const { client, rpc } = fakeClient();
    await expect(listSignInMethods(client)).resolves.toEqual(ok(['google', 'apple', 'email']));
    expect(rpc).toHaveBeenCalledWith('list_sign_in_methods', {});
  });
});

describe('signIn with a fake provider', () => {
  it('turns an Apple ID token and nonce into a session', async () => {
    const { client, auth } = fakeClient();
    const res = await signIn(
      client,
      'apple',
      adapter({ kind: 'id_token', provider: 'apple', token: 'jwt', nonce: 'raw' }),
    );
    expect(res).toEqual(ok('signed_in'));
    expect(auth.signInWithIdToken).toHaveBeenCalledWith({
      provider: 'apple',
      token: 'jwt',
      nonce: 'raw',
    });
  });

  it('exchanges a browser code for a session', async () => {
    const { client, auth } = fakeClient();
    await expect(signIn(client, 'google', adapter({ kind: 'code', code: 'c1' }))).resolves.toEqual(
      ok('signed_in'),
    );
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith('c1');
  });

  it('treats a cancelled sheet as no error and no session', async () => {
    const { client, auth } = fakeClient();
    await expect(signIn(client, 'google', adapter({ kind: 'cancelled' }))).resolves.toEqual(
      ok('cancelled'),
    );
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(auth.signInWithIdToken).not.toHaveBeenCalled();
  });

  it('reports a web redirect', async () => {
    const { client } = fakeClient();
    await expect(signIn(client, 'apple', adapter({ kind: 'redirected' }))).resolves.toEqual(
      ok('redirected'),
    );
  });

  it('reports a provider failure', async () => {
    const { client } = fakeClient();
    await expect(signIn(client, 'google', adapter({ kind: 'failed' }))).resolves.toEqual(
      err('sign_in_failed'),
    );
  });

  it('reports an adapter that throws', async () => {
    const { client } = fakeClient();
    const throwing: ProviderAdapter = async () => {
      throw new Error('native module missing');
    };
    await expect(signIn(client, 'google', throwing)).resolves.toEqual(err('sign_in_failed'));
  });

  it('reports a session the server refuses', async () => {
    const { client, auth } = fakeClient();
    auth.exchangeCodeForSession.mockResolvedValueOnce({
      data: {},
      error: { message: 'bad code' },
    } as never);
    await expect(signIn(client, 'google', adapter({ kind: 'code', code: 'c2' }))).resolves.toEqual(
      err('sign_in_failed'),
    );
  });
});

describe("Apple's authorization code (token revocation on deletion)", () => {
  // Built at run time so nothing code-like is stored in the repo.
  const CODE = ['c', 'apple', 'auth', '0'].join('.');
  const appleSheet = adapter({
    kind: 'id_token',
    provider: 'apple',
    token: 'jwt',
    nonce: 'raw',
    authorizationCode: CODE,
  });
  let logs: jest.SpyInstance[] = [];

  beforeEach(() => {
    logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(console, m).mockImplementation(() => undefined),
    );
  });
  afterEach(() => {
    for (const spy of logs) {
      for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(CODE);
      spy.mockRestore();
    }
  });

  it('sends the code to apple-token once the Apple session is made', async () => {
    const { client, auth, invoke } = fakeClient();
    await expect(signIn(client, 'apple', appleSheet)).resolves.toEqual(ok('signed_in'));
    expect(auth.signInWithIdToken).toHaveBeenCalledWith({
      provider: 'apple',
      token: 'jwt',
      nonce: 'raw',
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('apple-token', { code: CODE });
    expect(auth.signInWithIdToken.mock.invocationCallOrder[0]).toBeLessThan(
      invoke.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('never sends it when the sign-in failed', async () => {
    const { client, auth, invoke } = fakeClient();
    auth.signInWithIdToken.mockResolvedValueOnce({ data: {}, error: { message: 'no' } } as never);
    await expect(signIn(client, 'apple', appleSheet)).resolves.toEqual(err('sign_in_failed'));
    expect(invoke).not.toHaveBeenCalled();
  });

  it('a failed or throwing exchange never fails the sign-in', async () => {
    const { client, invoke } = fakeClient();
    invoke.mockResolvedValueOnce(err('provider_unavailable') as never);
    await expect(signIn(client, 'apple', appleSheet)).resolves.toEqual(ok('signed_in'));
    invoke.mockRejectedValueOnce(new Error(`boom ${CODE}`));
    await expect(signIn(client, 'apple', appleSheet)).resolves.toEqual(ok('signed_in'));
    invoke.mockImplementationOnce(() => {
      throw new Error('sync boom');
    });
    await expect(signIn(client, 'apple', appleSheet)).resolves.toEqual(ok('signed_in'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('sends nothing without a code, or for a browser or Google sign-in', async () => {
    const { client, invoke } = fakeClient();
    await signIn(client, 'apple', adapter({ kind: 'id_token', provider: 'apple', token: 'jwt' }));
    await signIn(client, 'apple', adapter({ kind: 'code', code: 'c1' }));
    await signIn(
      client,
      'google',
      adapter({ kind: 'id_token', provider: 'google', token: 'jwt', authorizationCode: CODE }),
    );
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('session', () => {
  it('knows when a session was restored', async () => {
    const { client, auth } = fakeClient();
    await expect(hasSession(client)).resolves.toEqual(ok(true));
    auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null } as never);
    await expect(hasSession(client)).resolves.toEqual(ok(false));
  });

  it('drops the remembered failure before it reads the session again', async () => {
    const { client, auth } = fakeClient();
    Object.assign(auth, { lastRefreshFailure: { result: 'failed' } });
    await expect(retrySession(client)).resolves.toEqual(ok(true));
    expect(auth).toHaveProperty('lastRefreshFailure', null);
  });

  it('names the signed-in account, or none', async () => {
    const { client, auth } = fakeClient();
    await expect(signedInAccount(client)).resolves.toBe('acct-1');
    auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null } as never);
    await expect(signedInAccount(client)).resolves.toBeNull();
    auth.getSession.mockRejectedValueOnce(new Error('offline'));
    await expect(signedInAccount(client)).resolves.toBeNull();
  });

  it('names the stored account when an expired session cannot be refreshed offline', async () => {
    const { client, auth } = fakeClient();
    const stored = new Map([['sb-test-auth-token', JSON.stringify({ user: { id: 'acct-1' } })]]);
    Object.assign(auth, {
      storageKey: 'sb-test-auth-token',
      storage: { getItem: async (k: string) => stored.get(k) ?? null },
    });
    // The refresh failed: getSession gives no session, but one is still stored.
    auth.getSession.mockResolvedValue({
      data: { session: null },
      error: { name: 'AuthRetryableFetchError' },
    } as never);
    await expect(storedAccount(client)).resolves.toBe('acct-1');
    stored.clear();
    await expect(storedAccount(client)).resolves.toBeNull();
    stored.set('sb-test-auth-token', 'not json');
    await expect(storedAccount(client)).resolves.toBeNull();
  });

  it('names the live account first, and none without a session or storage', async () => {
    const { client, auth } = fakeClient();
    await expect(storedAccount(client)).resolves.toBe('acct-1');
    auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null } as never);
    await expect(storedAccount(client)).resolves.toBeNull();
  });

  it('signs out on this phone only', async () => {
    const { client, auth } = fakeClient();
    await expect(signOut(client)).resolves.toEqual(ok(null));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('signs out on every phone when asked to', async () => {
    const { client, auth } = fakeClient();
    await expect(signOut(client, 'global')).resolves.toEqual(ok(null));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'global' });
  });
});

describe('readRedirect', () => {
  it('reads the code from the return URL', () => {
    expect(readRedirect('nouzot://auth/callback?code=abc')).toEqual({
      kind: 'code',
      code: 'abc',
    });
  });

  it('treats access_denied as cancelled and anything else as failed', () => {
    expect(readRedirect('nouzot://auth/callback?error=access_denied')).toEqual({
      kind: 'cancelled',
    });
    expect(readRedirect('nouzot://auth/callback?error=server_error')).toEqual({
      kind: 'failed',
    });
    expect(readRedirect('not a url')).toEqual({ kind: 'failed' });
  });
});
