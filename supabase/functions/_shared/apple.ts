// Sign in with Apple, server side: the client secret (an ES256 JWT signed with
// the team's .p8 key), the exchange of an authorization code for a refresh
// token, and the token's revocation (App Store guideline 5.1.1(v)). Used by the
// apple-token and delete-account adapters; handlers never import it.
//
// Nothing here logs. Results carry a code and, on Apple's refusal, the HTTP
// status and Apple's own error name (a fixed word such as invalid_grant),
// never a code, token or key.

import { err, ok, type Result } from './result.ts';

export const APPLE_AUDIENCE = 'https://appleid.apple.com';
export const TOKEN_URL = 'https://appleid.apple.com/auth/token';
export const REVOKE_URL = 'https://appleid.apple.com/auth/revoke';

/** Function secret names; values never appear in the repo or logs. */
export const APPLE_SECRETS = [
  'APPLE_TEAM_ID',
  'APPLE_KEY_ID',
  'APPLE_PRIVATE_KEY',
  'APPLE_CLIENT_ID',
] as const;

/** A client secret is made per request, so it need only outlive that request (Apple allows six months). */
export const SECRET_TTL_SECONDS = 300;
export const APPLE_TIMEOUT_MS = 10_000;

export interface AppleConfig {
  teamId: string;
  keyId: string;
  /** The .p8 key, PEM (PKCS #8). */
  privateKey: string;
  /** The app's bundle id (native sign-in's audience). */
  clientId: string;
}

/** The Apple secrets, or null unless every one is set. */
export function appleConfig(env: { get(name: string): string | undefined }): AppleConfig | null {
  const [teamId, keyId, privateKey, clientId] = APPLE_SECRETS.map((n) => env.get(n)?.trim());
  if (!teamId || !keyId || !privateKey || !clientId) return null;
  return { teamId, keyId, privateKey, clientId };
}

const encoder = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const b64urlJson = (value: unknown) => b64url(encoder.encode(JSON.stringify(value)));

/** The DER bytes of a PEM key; a secret pasted with literal `\n`s works too. */
function pemBody(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----[A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}

/** The client secret JWT: ES256, kid = Key ID; iss = Team ID, sub = client id, aud = Apple. */
export async function clientSecret(config: AppleConfig, nowSeconds: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemBody(config.privateKey),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const input = `${b64urlJson({ alg: 'ES256', kid: config.keyId })}.${b64urlJson({
    iss: config.teamId,
    iat: nowSeconds,
    exp: nowSeconds + SECRET_TTL_SECONDS,
    aud: APPLE_AUDIENCE,
    sub: config.clientId,
  })}`;
  // WebCrypto gives the raw r || s signature JWS expects.
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    encoder.encode(input),
  );
  return `${input}.${b64url(new Uint8Array(signature))}`;
}

/** Codes: provider_config (our key or client id), provider_refused, provider_unavailable, timeout, network. */
async function post(
  fetchFn: typeof fetch,
  url: string,
  config: AppleConfig,
  nowSeconds: number,
  form: Record<string, string>,
): Promise<Result<Record<string, unknown> | null>> {
  let secret: string;
  try {
    secret = await clientSecret(config, nowSeconds);
  } catch {
    return err('provider_config', { reason: 'bad_key' });
  }
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: secret, ...form }),
      signal: AbortSignal.timeout(APPLE_TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return err(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
  }
  let body: Record<string, unknown> | null = null;
  try {
    const text = await res.text();
    const parsed: unknown = text ? JSON.parse(text) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }
  if (res.ok) return ok(body);
  const appleError =
    typeof body?.error === 'string' && /^[a-z_]{1,40}$/.test(body.error) ? body.error : undefined;
  const params = { status: res.status, ...(appleError ? { apple_error: appleError } : {}) };
  if (res.status === 429 || res.status >= 500) return err('provider_unavailable', params);
  if (
    res.status === 401 ||
    appleError === 'invalid_client' ||
    appleError === 'unauthorized_client'
  ) {
    return err('provider_config', params);
  }
  return err('provider_refused', params);
}

/** Exchanges the app's one-time authorization code for Apple's refresh token. */
export async function exchangeCode(
  fetchFn: typeof fetch,
  config: AppleConfig,
  code: string,
  nowSeconds: number,
): Promise<Result<string>> {
  const res = await post(fetchFn, TOKEN_URL, config, nowSeconds, {
    code,
    grant_type: 'authorization_code',
  });
  if (!res.ok) return res;
  const token = res.value?.refresh_token;
  return typeof token === 'string' && token.length > 0
    ? ok(token)
    : err('provider_refused', { status: 200, reason: 'no_refresh_token' });
}

/** Revokes a refresh token. Apple answers 200 also for a token already invalid. */
export async function revokeToken(
  fetchFn: typeof fetch,
  config: AppleConfig,
  refreshToken: string,
  nowSeconds: number,
): Promise<Result<null>> {
  const res = await post(fetchFn, REVOKE_URL, config, nowSeconds, {
    token: refreshToken,
    token_type_hint: 'refresh_token',
  });
  return res.ok ? ok(null) : res;
}
