// GitHub, server side, as a GitHub App installed on one private repo with
// Issues read and write: an RS256 JWT signed with the App's key mints a
// one-hour installation token, which files, lists and (for a deleted account)
// erases issues. Used by the send-feedback and feedback-erase adapters; their
// handlers import only the pure helpers (titleStart, matchesReference).
//
// Nothing here logs. Results carry a code, the step (token, create, find, repo,
// read, update, lock) and GitHub's HTTP status, never a token, a key or a
// response body. Requests name their function in the user agent
// (kv-send-feedback by default, kv-feedback-erase for the eraser).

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

/** The start every feedback title has for a reference; findIssue matches on it. */
export const titleStart = (reference: string) => `Feedback ${reference} ·`;

const APP_SECTION = '### Added by the app\n';

/**
 * The item's issue: its title start, or (renamed) the reference line in the
 * section the app added, the last one, so a member's text cannot fake it. A
 * body edited on the web may end its lines with \r\n; a body with no app
 * section matches only by its title, never by a line anywhere in it.
 */
export const matchesReference = (reference: string) => {
  const line = `- Reference: ${reference}`;
  return ({ title, body }: { title: string; body: string }) => {
    if (title.startsWith(titleStart(reference))) return true;
    const text = body.replace(/\r\n/g, '\n');
    const at = text.lastIndexOf(APP_SECTION);
    return at >= 0 && text.slice(at).split('\n').includes(line);
  };
};

type Step = 'token' | 'create' | 'find' | 'repo' | 'read' | 'update' | 'lock';
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';

const DEFAULT_USER_AGENT = 'kv-send-feedback';

/**
 * One request. Codes: provider_unavailable (5xx, 429, a 403 rate limit, an
 * unreadable answer), provider_config (any other refusal: 401, 403, 404, 410,
 * 422, and a redirect, which is never followed), timeout, network.
 */
async function request(
  fetchFn: typeof fetch,
  step: Step,
  url: string,
  bearer: string,
  timeoutMs: number,
  body?: unknown,
  method: Method = body === undefined ? 'GET' : 'POST',
  userAgent = DEFAULT_USER_AGENT,
): Promise<Result<unknown>> {
  if (timeoutMs <= 0) return err('timeout', { step });
  let res: Response;
  try {
    res = await fetchFn(url, {
      method,
      // A moved (transferred) issue is not followed into another repo.
      redirect: 'manual',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${bearer}`,
        'x-github-api-version': GITHUB_API_VERSION,
        'user-agent': userAgent,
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
  userAgent = DEFAULT_USER_AGENT,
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
    'POST',
    userAgent,
  );
  if (!res.ok) return res;
  const token = (res.value as { token?: unknown } | null)?.token;
  return typeof token === 'string' && token.length > 0
    ? ok(token)
    : err('provider_unavailable', { status: 201, step: 'token' });
}

/** An issue as read for erasing: its labels by name, and whether it is locked. */
export interface IssueRead {
  title: string;
  body: string;
  labels: string[];
  locked: boolean;
}

/** The fields an erasure sets (PATCH replaces the labels with this list). */
export interface IssuePatch {
  title: string;
  body: string;
  labels: string[];
  state: 'closed';
  state_reason: 'not_planned';
}

/**
 * 404 or 410 for one issue: deleted, or never that number. Also what GitHub
 * answers for every issue when the repo's Issues are off, so a caller checks
 * issuesOn first and looks a missing issue up by reference before calling it gone.
 */
const isGone = (r: Result<unknown>) =>
  !r.ok && (r.params?.status === 404 || r.params?.status === 410);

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
  /** Whether the repo has Issues on (has_issues); any refusal is an error. */
  issuesOn(): Promise<Result<boolean>>;
  /**
   * The issue, or null when GitHub answers 404 or 410; mismatch (reason
   * pull_request) when the number is a pull request's.
   */
  getIssue(issue: number): Promise<Result<IssueRead | null>>;
  /** Edits the issue; 'gone' on 404 or 410. */
  updateIssue(issue: number, patch: IssuePatch): Promise<Result<'done' | 'gone'>>;
  /** Locks the issue as resolved; 'gone' on 404 or 410. */
  lockIssue(issue: number): Promise<Result<'done' | 'gone'>>;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 3;
const SKEW_MS = 5 * 60_000;

export function githubClient(
  fetchFn: typeof fetch,
  repo: { owner: string; repo: string },
  getToken: () => Promise<Result<string>>,
  timeoutMs: () => number,
  userAgent = DEFAULT_USER_AGENT,
): GitHubClient {
  const repoUrl = `${GITHUB_API}/repos/${repo.owner}/${repo.repo}`;
  const base = `${repoUrl}/issues`;
  const send = (step: Step, url: string, bearer: string, body?: unknown, method?: Method) =>
    request(fetchFn, step, url, bearer, timeoutMs(), body, method, userAgent);
  return {
    createIssue: async (issue) => {
      const token = await getToken();
      if (!token.ok) return token;
      const res = await send('create', base, token.value, issue);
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
        const res = await send('find', url, token.value);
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
    issuesOn: async () => {
      const token = await getToken();
      if (!token.ok) return token;
      const res = await send('repo', repoUrl, token.value);
      if (!res.ok) return res;
      const on = (res.value as { has_issues?: unknown } | null)?.has_issues;
      return typeof on === 'boolean'
        ? ok(on)
        : err('provider_unavailable', { status: 200, step: 'repo' });
    },
    getIssue: async (issue) => {
      const token = await getToken();
      if (!token.ok) return token;
      const res = await send('read', `${base}/${issue}`, token.value);
      if (isGone(res)) return ok(null);
      if (!res.ok) return res;
      const v = res.value as Record<string, unknown> | null;
      // A pull request shares the issue numbers: never the item's issue.
      if (v !== null && typeof v === 'object' && v.pull_request !== undefined) {
        return err('mismatch', { reason: 'pull_request', step: 'read' });
      }
      if (typeof v?.title !== 'string' || !Array.isArray(v.labels)) {
        return err('provider_unavailable', { status: 200, step: 'read' });
      }
      const labels = (v.labels as unknown[])
        .map((l) => (typeof l === 'string' ? l : (l as { name?: unknown } | null)?.name))
        .filter((l): l is string => typeof l === 'string');
      return ok({
        title: v.title,
        body: typeof v.body === 'string' ? v.body : '',
        labels,
        locked: v.locked === true,
      });
    },
    updateIssue: async (issue, patch) => {
      const token = await getToken();
      if (!token.ok) return token;
      const url = `${base}/${issue}`;
      const res = await send('update', url, token.value, patch, 'PATCH');
      if (isGone(res)) return ok('gone');
      return res.ok ? ok('done') : res;
    },
    lockIssue: async (issue) => {
      const token = await getToken();
      if (!token.ok) return token;
      const url = `${base}/${issue}/lock`;
      const body = { lock_reason: 'resolved' };
      const res = await send('lock', url, token.value, body, 'PUT');
      if (isGone(res)) return ok('gone');
      return res.ok ? ok('done') : res;
    },
  };
}

/** The App client with one installation token per run, minted on first use. */
export function appGitHub(
  fetchFn: typeof fetch,
  config: GitHubAppConfig,
  timeoutMs: () => number,
  nowSeconds: () => number,
  userAgent = DEFAULT_USER_AGENT,
): GitHubClient {
  let token: Promise<Result<string>> | null = null;
  const getToken = () =>
    (token ??= installationToken(fetchFn, config, nowSeconds(), timeoutMs(), userAgent));
  return githubClient(fetchFn, config, getToken, timeoutMs, userAgent);
}
