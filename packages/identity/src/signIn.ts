// Sign-in and sign-out. The provider step (Apple's sheet, a browser window,
// a web redirect) sits behind a ProviderAdapter so it can be faked in tests
// and in the fake-account build; this file only turns its result into a session.
import { err, ok, type Client, type Result } from '@kv/kernel';

/** Every method the database can list. The screen shows the ones this build supports. */
export type SignInMethod = 'google' | 'apple' | 'email';
export type Provider = 'google' | 'apple';

export const PROVIDERS: readonly Provider[] = ['google', 'apple'];

/** What a provider step returned. */
export type ProviderResult =
  /**
   * A native sheet returned an ID token (Apple on iOS). `nonce` is the raw
   * nonce; `authorizationCode` is Apple's one-time code, sent to apple-token
   * after sign-in so the account's deletion can revoke the Apple sign-in.
   */
  | {
      kind: 'id_token';
      provider: Provider;
      token: string;
      nonce?: string;
      authorizationCode?: string;
    }
  /** A browser window came back with a one-time code. */
  | { kind: 'code'; code: string }
  /** Web: the page is leaving for the provider and comes back signed in. */
  | { kind: 'redirected' }
  | { kind: 'cancelled' }
  | { kind: 'failed'; code?: string };

export type ProviderAdapter = (provider: Provider) => Promise<ProviderResult>;

export type SignInOutcome = 'signed_in' | 'cancelled' | 'redirected';

const KNOWN: readonly SignInMethod[] = ['google', 'apple', 'email'];

function isSignInMethod(value: unknown): value is SignInMethod {
  return typeof value === 'string' && (KNOWN as readonly string[]).includes(value);
}

/** The enabled sign-in methods, in the order the database gives. Unknown ids are skipped. */
export async function listSignInMethods(client: Client): Promise<Result<SignInMethod[]>> {
  const res = await client.rpc('list_sign_in_methods', {});
  if (!res.ok) return res;
  return ok(res.value.map((row) => row.id).filter(isSignInMethod));
}

/**
 * Signs in with Google or Apple. Cancelling the provider sheet is not an
 * error: it returns `cancelled` and the screen stays as it was.
 */
export async function signIn(
  client: Client,
  provider: Provider,
  adapter: ProviderAdapter,
): Promise<Result<SignInOutcome>> {
  let step: ProviderResult;
  try {
    step = await adapter(provider);
  } catch {
    return err('sign_in_failed');
  }
  switch (step.kind) {
    case 'cancelled':
      return ok('cancelled');
    case 'redirected':
      return ok('redirected');
    case 'failed':
      return err(step.code ?? 'sign_in_failed');
    case 'id_token': {
      const done = await settle(() =>
        client.auth.signInWithIdToken({
          provider: step.provider,
          token: step.token,
          ...(step.nonce ? { nonce: step.nonce } : {}),
        }),
      );
      if (done.ok && step.provider === 'apple' && step.authorizationCode) {
        keepAppleToken(client, step.authorizationCode);
      }
      return done;
    }
    case 'code':
      return settle(() => client.auth.exchangeCodeForSession(step.code));
  }
}

/**
 * Sends Apple's code to apple-token, which keeps Apple's refresh token for
 * revocation when the account is deleted (App Store guideline 5.1.1(v)).
 * Not awaited, and every failure is ignored: it never holds up or fails a
 * sign-in. The code is never logged or reported.
 */
function keepAppleToken(client: Client, code: string): void {
  try {
    void client.invoke('apple-token', { code }).catch(() => undefined);
  } catch {
    // An invoke that throws at once is ignored too.
  }
}

async function settle(
  run: () => Promise<{ error: { message?: string } | null }>,
): Promise<Result<SignInOutcome>> {
  try {
    const { error } = await run();
    return error ? err('sign_in_failed') : ok('signed_in');
  } catch {
    return err('network');
  }
}

/** True when a session was restored from this phone's storage. */
export async function hasSession(client: Client): Promise<Result<boolean>> {
  try {
    const { data, error } = await client.auth.getSession();
    return error ? err('unauthenticated') : ok(data.session !== null);
  } catch {
    return err('network');
  }
}

/**
 * Reads the session again after a renewal failed, asking the server even when
 * it was asked a moment ago: auth-js otherwise repeats a failed renewal's
 * answer for a minute, so a person who is back online would press Retry in vain.
 */
export function retrySession(client: Client): Promise<Result<boolean>> {
  (client.auth as unknown as { lastRefreshFailure: unknown }).lastRefreshFailure = null;
  return hasSession(client);
}

/** The signed-in account's id, or null when no one is signed in on this phone. */
export async function signedInAccount(client: Client): Promise<string | null> {
  try {
    const { data } = await client.auth.getSession();
    return data.session?.user.id ?? null;
  } catch {
    return null;
  }
}

/**
 * The account whose session this phone keeps, read without needing a refresh:
 * an expired session read offline still names its account (getSession can't
 * refresh it, so signedInAccount says null). For a sign-out, which has to know
 * whose data on this phone to forget, and for the gate, to tell a session it
 * can't check yet from one that ended. Null when no session is stored.
 */
export async function storedAccount(client: Client): Promise<string | null> {
  const live = await signedInAccount(client);
  if (live) return live;
  // auth-js keeps the session as JSON under its storage key (its own key-value
  // store on this phone, not Supabase Storage).
  const { storage: kept, storageKey: key } = client.auth as unknown as {
    storage?: { getItem(key: string): unknown };
    storageKey?: string;
  };
  try {
    if (!kept || !key) return null;
    const raw = await kept.getItem(key);
    const stored = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
      user?: { id?: unknown };
    } | null;
    const id = stored?.user?.id;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

/**
 * Ends the session on this phone only ('local'; other phones stay signed in),
 * or on every phone ('global', after a deletion request).
 */
export async function signOut(
  client: Client,
  scope: 'local' | 'global' = 'local',
): Promise<Result<null>> {
  try {
    const { error } = await client.auth.signOut({ scope });
    return error ? err('unknown') : ok(null);
  } catch {
    return err('network');
  }
}

/** The one-time code from a browser sign-in's return URL, or the error it reports. */
export function readRedirect(url: string): ProviderResult {
  let params: URLSearchParams;
  try {
    const parsed = new URL(url);
    params = new URLSearchParams(parsed.search || parsed.hash.replace(/^#/, ''));
  } catch {
    return { kind: 'failed' };
  }
  const code = params.get('code');
  if (code) return { kind: 'code', code };
  const error = params.get('error');
  if (error === 'access_denied') return { kind: 'cancelled' };
  return { kind: 'failed' };
}
