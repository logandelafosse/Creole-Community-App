import { err, ok, type Client } from '@kv/kernel';

import {
  hasSession,
  listSignInMethods,
  readRedirect,
  signedInAccount,
  signIn,
  signOut,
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
  const client = { rpc, view: jest.fn(), auth } as unknown as Client;
  return { client, auth, rpc };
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

describe('session', () => {
  it('knows when a session was restored', async () => {
    const { client, auth } = fakeClient();
    await expect(hasSession(client)).resolves.toEqual(ok(true));
    auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null } as never);
    await expect(hasSession(client)).resolves.toEqual(ok(false));
  });

  it('names the signed-in account, or none', async () => {
    const { client, auth } = fakeClient();
    await expect(signedInAccount(client)).resolves.toBe('acct-1');
    auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: null } as never);
    await expect(signedInAccount(client)).resolves.toBeNull();
    auth.getSession.mockRejectedValueOnce(new Error('offline'));
    await expect(signedInAccount(client)).resolves.toBeNull();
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
    expect(readRedirect('creolecommunity://auth/callback?code=abc')).toEqual({
      kind: 'code',
      code: 'abc',
    });
  });

  it('treats access_denied as cancelled and anything else as failed', () => {
    expect(readRedirect('creolecommunity://auth/callback?error=access_denied')).toEqual({
      kind: 'cancelled',
    });
    expect(readRedirect('creolecommunity://auth/callback?error=server_error')).toEqual({
      kind: 'failed',
    });
    expect(readRedirect('not a url')).toEqual({ kind: 'failed' });
  });
});
