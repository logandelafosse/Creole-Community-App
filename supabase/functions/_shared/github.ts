// GitHub, server side, as a GitHub App installed on one private repo with
// Issues read and write: an RS256 JWT signed with the App's key mints a
// one-hour installation token, which files and lists issues. Used by the
// send-feedback adapter; handlers never import it.
//
// Nothing here logs. Results carry a code, the step (token, create, find) and
// GitHub's HTTP status, never a token, a key or a response body.

import { b64url, b64urlJson, pemBody } from './jwt.ts';
import { err, ok, type Result } from './result.ts';

export const GITHUB_API = 'https://api.github.com';
export const GITHUB_API_VERSION = '2022-11-28';

/** Function secret names; values never appear in the repo or logs. */
export const GITHUB_SECRETS = [
  'KV_FEEDBACK_GITHUB_APP_ID',
  'KV_FEEDBACK_GITHUB_INSTALLATION_ID',
  'KV_FEEDBACK_GITHUB_PRIVATE_KEY',
  'KV_FEEDBACK_REPO',
] as const;

export interface GitHubAppConfig {
  /** The App id (digits) or its client id. */
  appId: string;
  installationId: string;
  /** The App's key as PKCS #8 PEM (GitHub's download is PKCS #1; convert it once). */
  privateKey: string;
  owner: string;
  repo: string;
}

export interface IssueDraft {
  title: string;
  body: string;
  labels: string[];
}

/** The GitHub secrets, or null unless every one is set and the repo reads owner/name. */
export function githubConfig(env: {
  get(name: string): string | undefined;
}): GitHubAppConfig | null {
  const [appId, installationId, privateKey, repo] = GITHUB_SECRETS.map((n) => env.get(n)?.trim());
  if (!appId || !installationId || !privateKey || !repo) return null;
  const m = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/.exec(repo);
  if (!m?.[1] || !m[2] || !/^\d+$/.test(installationId)) return null;
  return { appId, installationId, privateKey, owner: m[1], repo: m[2] };
}

/** The App JWT: RS256; iat a minute back for clock drift, nine minutes in all (GitHub allows ten). */
export async function appJwt(config: GitHubAppConfig, nowSeconds: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemBody(config.privateKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const iss = /^\d+$/.test(config.appId) ? Number(config.appId) : config.appId;
  const input = `${b64urlJson({ alg: 'RS256', typ: 'JWT' })}.${b64urlJson({
    iat: nowSeconds - 60,
    exp: nowSeconds + 540,
    iss,
  })}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(input),
  );
  return `${input}.${b64url(new Uint8Array(signature))}`;
}

type Step = 'token' | 'create' | 'find';

/**
 * One request. Codes: provider_unavailable (5xx, 429, a 403 rate limit, an
 * unreadable answer), provider_config (any other refusal: 401, 403, 404, 410,
 * 422), timeout, network.
 */
async function request(
  fetchFn: typeof fetch,
  step: Step,
  url: string,
  bearer: string,
  timeoutMs: number,
  body?: unknown,
): Promise<Result<unknown>> {
  if (timeoutMs <= 0) return err('timeout', { step });
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${bearer}`,
        'x-github-api-version': GITHUB_API_VERSION,
        'user-agent': 'kv-send-feedback',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return err(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', { step });
  }
  const params = { status: res.status, step };
  let parsed: unknown = null;
  try {
    const text = await res.text();
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (res.ok) return ok(parsed);
  const limited =
    res.headers.get('retry-after') !== null || res.headers.get('x-ratelimit-remaining') === '0';
  if (res.status === 429 || res.status >= 500 || (res.status === 403 && limited)) {
    return err('provider_unavailable', params);
  }
  return err('provider_config', params);
}

/** A token for the one repo, with issues write and nothing else. */
export async function installationToken(
  fetchFn: typeof fetch,
  config: GitHubAppConfig,
  nowSeconds: number,
  timeoutMs: number,
): Promise<Result<string>> {
  if (timeoutMs <= 0) return err('timeout', { step: 'token' });
  let jwt: string;
  try {
    jwt = await appJwt(config, nowSeconds);
  } catch {
    return err('provider_config', { reason: 'bad_key', step: 'token' });
  }
  const res = await request(
    fetchFn,
    'token',
    `${GITHUB_API}/app/installations/${config.installationId}/access_tokens`,
    jwt,
    timeoutMs,
    { repositories: [config.repo], permissions: { issues: 'write' } },
  );
  if (!res.ok) return res;
  const token = (res.value as { token?: unknown } | null)?.token;
  return typeof token === 'string' && token.length > 0
    ? ok(token)
    : err('provider_unavailable', { status: 201, step: 'token' });
}

export interface GitHubClient {
  /** Files an issue; its number. */
  createIssue(issue: IssueDraft): Promise<Result<number>>;
  /**
   * The newest issue updated since `since` that `matches` takes (body '' when
   * GitHub gives none), or null; provider_unavailable (reason too_many) when
   * every page it reads is full, since the issue may lie past them.
   */
  findIssue(
    matches: (issue: { title: string; body: string }) => boolean,
    since: string,
  ): Promise<Result<number | null>>;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 3;
const SKEW_MS = 5 * 60_000;

export function githubClient(
  fetchFn: typeof fetch,
  repo: { owner: string; repo: string },
  getToken: () => Promise<Result<string>>,
  timeoutMs: () => number,
): GitHubClient {
  const base = `${GITHUB_API}/repos/${repo.owner}/${repo.repo}/issues`;
  return {
    createIssue: async (issue) => {
      const token = await getToken();
      if (!token.ok) return token;
      const res = await request(fetchFn, 'create', base, token.value, timeoutMs(), issue);
      if (!res.ok) return res;
      const n = (res.value as { number?: unknown } | null)?.number;
      return Number.isInteger(n) && (n as number) >= 1
        ? ok(n as number)
        : err('provider_unavailable', { status: 201, step: 'create' });
    },
    findIssue: async (matches, since) => {
      const at = Date.parse(since);
      if (Number.isNaN(at)) return err('unknown', { step: 'find' });
      // `since` filters by last update; an issue made after the item was
      // admitted was updated after it too. Minutes back allow for clock skew.
      const from = new Date(at - SKEW_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
      const token = await getToken();
      if (!token.ok) return token;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const url =
          `${base}?state=all&since=${from}&sort=created&direction=desc` +
          `&per_page=${PAGE_SIZE}&page=${page}`;
        const res = await request(fetchFn, 'find', url, token.value, timeoutMs());
        if (!res.ok) return res;
        if (!Array.isArray(res.value))
          return err('provider_unavailable', { status: 200, step: 'find' });
        for (const item of res.value as Array<Record<string, unknown>>) {
          if (item.pull_request !== undefined || typeof item.title !== 'string') continue;
          const body = typeof item.body === 'string' ? item.body : '';
          if (Number.isInteger(item.number) && matches({ title: item.title, body })) {
            return ok(item.number as number);
          }
        }
        if (res.value.length < PAGE_SIZE) return ok(null);
      }
      return err('provider_unavailable', { reason: 'too_many', step: 'find' });
    },
  };
}
