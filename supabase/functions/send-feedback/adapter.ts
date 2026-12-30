// Outside calls for send-feedback: the RPCs api.feedback_settings,
// api.feedback_names, api.admit_feedback and api.record_feedback_issue, a visitor's hashes, and
// GitHub through the App client in _shared/github.ts.

import { callRpc, type RpcCall } from '../_shared/db.ts';
import {
  type GitHubAppConfig,
  type GitHubClient,
  githubClient,
  installationToken,
} from '../_shared/github.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { Budget } from './budget.ts';
import { type Admitted, matchesReference, type SendFeedbackAdapter } from './handler.ts';
import type { Names } from './identity.ts';

/** One GitHub call (feedback.github_timeout_ms's default; no api read exposes it yet). */
const GITHUB_TIMEOUT_MS = 8_000;

/**
 * identity.day_time_zone's default (0004_identity.sql). The visitor limits count
 * per local day there, so the IP hash's day must turn at the same midnight.
 * TODO: no api read exposes identity.day_time_zone to a function yet; if the
 * owner changes it, change this too (or add the zone to api.feedback_settings).
 */
export const DAY_TIME_ZONE = 'America/Chicago';

/** The calendar day (YYYY-MM-DD) in `zone` at `at`. */
export function localDay(at: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 of the IP, the salt and the local day: one IP has one hash per counting day. */
export const ipHash = (ip: string, salt: string, day: string) =>
  sha256Hex(`${ip}\n${salt}\n${day}`);

export interface ClientIp {
  /** The address (an IPv6 one as its /64), or 'unknown'. */
  ip: string;
  /** The header it came from, or 'none'; logged, never the value. */
  source: 'cf-connecting-ip' | 'x-real-ip' | 'x-forwarded-for' | 'none';
}

/** An IPv6 address as its /64 (one subscriber's usual block); IPv4 as it is. */
function per64(raw: string): string {
  const ip = raw
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '')
    .toLowerCase();
  const v4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (v4?.[1]) return v4[1];
  const halves = ip.split('::');
  if (!ip.includes(':') || halves.length > 2) return ip;
  const part = (h: string | undefined) => (h ? h.split(':') : []);
  const [head, tail] = [part(halves[0]), part(halves[1])];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return ip;
  const groups = [...head, ...Array<string>(missing).fill('0'), ...tail];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return ip;
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(':')}::/64`;
}

/**
 * The caller's address: cf-connecting-ip, else x-real-ip, else the LAST
 * x-forwarded-for entry (the one the edge appended; a caller can set any
 * before it). TO VERIFY on the hosted project: which header the Supabase edge
 * sets; the `ip_source` on `feedback_admitted` lines shows which one was used.
 */
export function clientIp(headers: Headers): ClientIp {
  const one = (name: string) => headers.get(name)?.trim() || null;
  const last = headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || null;
  for (const [source, ip] of [
    ['cf-connecting-ip', one('cf-connecting-ip')],
    ['x-real-ip', one('x-real-ip')],
    ['x-forwarded-for', last],
  ] as const) {
    if (ip) return { ip: per64(ip), source };
  }
  return { ip: 'unknown', source: 'none' };
}

/** The App client with one installation token per request, every call within the budget. */
export function makeGitHub(
  fetchFn: typeof fetch,
  config: GitHubAppConfig,
  budget: Budget,
  now: () => number,
): GitHubClient {
  const timeoutMs = () => Math.min(GITHUB_TIMEOUT_MS, budget.left());
  let token: Promise<Result<string>> | null = null;
  const getToken = () =>
    (token ??= installationToken(fetchFn, config, Math.floor(now() / 1000), timeoutMs()));
  return githubClient(fetchFn, config, getToken, timeoutMs);
}

export interface AdapterDeps {
  /** Null unless the four GitHub secrets are set. */
  github: GitHubClient | null;
  call: RpcCall;
  ip: ClientIp;
  /** KV_FEEDBACK_IP_SALT; without it visitors are not_configured. */
  ipSalt: string | null;
  log: Logger;
  now: () => number;
  /** The run's 20-second budget; every RPC and GitHub step runs within it. */
  budget: Budget;
}

function readAdmitted(v: unknown): Admitted | null {
  const r = v as Record<string, unknown> | null;
  if (
    typeof r?.submission_id !== 'string' ||
    typeof r.reference !== 'string' ||
    (r.state !== 'pending' && r.state !== 'sent') ||
    typeof r.first_try !== 'boolean' ||
    typeof r.created_at !== 'string'
  ) {
    return null;
  }
  return {
    submissionId: r.submission_id,
    reference: r.reference,
    state: r.state,
    firstTry: r.first_try,
    createdAt: r.created_at,
  };
}

function readNames(v: unknown): Names | null {
  const r = v as { own?: unknown; others?: unknown } | null;
  const own = r?.own;
  const others = r?.others;
  return (own === null || typeof own === 'string') &&
    Array.isArray(others) &&
    others.every((n): n is string => typeof n === 'string')
    ? { own, others }
    : null;
}

export function makeAdapter(deps: AdapterDeps): SendFeedbackAdapter {
  const { github, budget } = deps;
  const rpc = <T>(fn: string, args: Record<string, unknown>) =>
    budget.run(() => callRpc<T>(deps.call, fn, args));
  return {
    configured: github !== null,
    maxTextChars: async () => {
      const rows = await rpc<Array<{ max_text_chars?: unknown }>>('feedback_settings', {});
      if (!rows.ok) return rows;
      const max = Array.isArray(rows.value) ? rows.value[0]?.max_text_chars : undefined;
      return typeof max === 'number' && Number.isInteger(max) && max >= 1
        ? ok(max)
        : err('unknown');
    },
    names: async (account) => {
      const read = await rpc<unknown>('feedback_names', { account });
      if (!read.ok) return read;
      // Unreadable is an error, never "no names": nothing is sent unchecked.
      const names = readNames(read.value);
      return names ? ok(names) : err('unknown');
    },
    visitorHashes: async (deviceId) => {
      if (!deps.ipSalt) return err('not_configured');
      const day = localDay(new Date(deps.now()), DAY_TIME_ZONE);
      // No forwarded address: such visitors share one count, which is stricter, never looser.
      return ok({
        device: await sha256Hex(deviceId),
        ip: await ipHash(deps.ip.ip, deps.ipSalt, day),
      });
    },
    admit: async (r) => {
      // The generated types (packages/kernel/src/database.types.ts) show every
      // argument as non-null, but account, device, ip_hash, area and
      // reply_email are null by design (a visitor has no account, a member no
      // device). RpcCall is untyped here, so the nulls go as they are.
      const done = await rpc<unknown>('admit_feedback', {
        key: r.key,
        account: r.account,
        device: r.device,
        ip_hash: r.ipHash,
        kind: r.kind,
        area: r.area,
        crash: r.crash,
        allow_email: r.allowEmail,
        reply_email: r.replyEmail,
        screenshots: r.screenshots,
      });
      if (!done.ok) return done;
      const item = readAdmitted(done.value);
      return item ? ok(item) : err('unknown');
    },
    findIssue: (reference, since) =>
      github
        ? budget.run(() => github.findIssue(matchesReference(reference), since))
        : Promise.resolve(err('not_configured')),
    createIssue: (issue) =>
      github ? budget.run(() => github.createIssue(issue)) : Promise.resolve(err('not_configured')),
    record: async (submission, issueNumber) => {
      const done = await rpc<null>('record_feedback_issue', {
        submission,
        issue_number: issueNumber,
      });
      return done.ok ? ok(null) : done;
    },
    clock: deps.now,
    timeLeft: budget.left,
    ipSource: deps.ip.source,
    log: deps.log,
  };
}
