// Outside calls for robot-check: Supabase Auth, the api as a robot, the run records and Sentry.
//
// Signing in: the server asks Auth for a one-time link for a robot, sends no mail, and
// uses the link's code itself, as the app does with a code from a mail. This can open any
// account, so signIn() takes only an account that api.robots() listed, and refuses one whose
// address isn't a robot's. makeRobots() makes new accounts and never looks for one by address.
//
// Nothing a robot reads leaves this file: Home becomes a count, a profile and a post a yes
// or no. Tokens, codes and addresses are in no log and no error.

import { callRpc, rpcErrorCode, type RpcCall, type RpcError } from '../_shared/db.ts';
import type { Logger } from '../_shared/log.ts';
import { makePost } from '../_shared/post.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { parseDsn, sendMetrics } from '../_shared/sentry.ts';
import type { Robot, RobotAdapter, Robots, SignedIn } from './handler.ts';

/** The goal's own limit (monitoring plan): no answer in 30 seconds is a failure. */
export const STORY_MS = 30_000;
export const RECORD_MS = 5_000;

const JOB_NAMES = ['writer', 'reader', 'keeper'] as const;
const ADDRESS = /^robot-(writer|reader|keeper)-[0-9a-f-]{36}@robots\.invalid$/;

interface Answer {
  data: unknown;
  error: RpcError | null;
}
interface AuthError {
  status?: number | undefined;
  name?: string | undefined;
}
interface AuthUser {
  id: string;
  email?: string | undefined;
}

/** The parts of supabase-js used here. */
export interface AuthAdmin {
  createUser(user: {
    email: string;
    email_confirm: boolean;
  }): Promise<{ data: { user: AuthUser | null }; error: AuthError | null }>;
  deleteUser(id: string): Promise<{ error: AuthError | null }>;
  getUserById(id: string): Promise<{ data: { user: AuthUser | null }; error: AuthError | null }>;
  generateLink(link: { type: 'magiclink'; email: string }): Promise<{
    data: { user: AuthUser | null; properties: { hashed_token: string } | null };
    error: AuthError | null;
  }>;
  signOut(token: string, scope: 'local'): Promise<{ error: AuthError | null }>;
}
export type VerifyCode = (code: { token_hash: string; type: 'email' }) => Promise<{
  data: { user: AuthUser | null; session: { access_token: string } | null };
  error: AuthError | null;
}>;
export interface MemberApi {
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): PromiseLike<Answer> & { select(columns: string): PromiseLike<Answer> };
  from(view: string): {
    select(columns: string): { eq(column: string, value: string): PromiseLike<Answer> };
  };
}

export interface RobotDeps {
  /** RPCs with the service key. */
  service: RpcCall;
  admin: AuthAdmin;
  /** Uses a code the way the app does, with the public key. */
  verify: VerifyCode;
  /** The api, as the account this token belongs to. */
  member: (token: string) => MemberApi;
  /** KV_ENVIRONMENT: dev or prod. */
  environment: string | undefined;
  /** KV_SENTRY_DSN; unset means no numbers. */
  sentryDsn: string | undefined;
  fetch: typeof fetch;
  now: () => Date;
  clock: () => number;
  log: Logger;
}

function authCode(error: AuthError | null): string {
  if (error?.status === 429) return 'rate_limited';
  if (error?.name === 'AuthRetryableFetchError') return 'network';
  if (error?.status !== undefined && error.status >= 500) return 'unknown';
  return 'unauthenticated';
}

/** Waits for a query and gives its rows; never throws. */
async function rows(query: PromiseLike<Answer>): Promise<Result<unknown[]>> {
  try {
    const { data, error } = await query;
    if (error) return err(rpcErrorCode(error));
    return ok(Array.isArray(data) ? data : []);
  } catch {
    return err('network');
  }
}

function signedIn(api: MemberApi, signOut: () => Promise<void>): SignedIn {
  const call: RpcCall = (fn, args) => api.rpc(fn, args);
  const nothing = async (fn: string, args: Record<string, unknown>): Promise<Result<null>> => {
    const done = await callRpc<unknown>(call, fn, args);
    return done.ok ? ok(null) : done;
  };
  return {
    gate: async () => {
      const gate = await rows(api.rpc('get_gate').select('state, rules_version_due'));
      if (!gate.ok) return gate;
      const row = gate.value[0] as { state?: string; rules_version_due?: number | null };
      if (row?.state !== 'active') return err('not_active');
      return row.rules_version_due == null ? ok(null) : err('rules_not_accepted');
    },
    home: async () => {
      const posts = await rows(api.rpc('get_timeline', { kind: 'everyone' }).select('post_id'));
      return posts.ok ? ok(posts.value.length) : posts;
    },
    seesProfile: async (actor) => {
      const found = await rows(api.from('actor_view').select('actor_id').eq('actor_id', actor));
      return found.ok ? ok(found.value.length > 0) : found;
    },
    seesPost: async (post) => {
      const found = await rows(api.rpc('get_post', { post }).select('post_id'));
      // A post that can't be seen is a row with no id, and a reason.
      return found.ok
        ? ok(found.value.some((r) => (r as { post_id: string | null }).post_id !== null))
        : found;
    },
    block: (actor) => nothing('block', { actor }),
    unblock: (actor) => nothing('unblock', { actor }),
    post: async (as, group, text) => {
      const made = await callRpc<{ post_id: string }[]>(call, 'create_post', {
        acting_as: as,
        content_language: 'en',
        text,
        group,
      });
      if (!made.ok) return made;
      const id = made.value[0]?.post_id;
      return id ? ok(id) : err('unknown');
    },
    signOut,
  };
}

export function makeAdapter(deps: RobotDeps): RobotAdapter {
  const { admin, log } = deps;
  const dsnText = deps.sentryDsn?.trim();
  const sender = {
    dsn: dsnText ? parseDsn(dsnText) : null,
    environment: deps.environment?.trim() || 'unknown',
    client: 'nouzot-robot-check',
    post: makePost(deps),
    log,
  };

  const makeRobots = async (): Promise<Result<null>> => {
    const made: Record<string, string> = {};
    let code = '';
    for (const job of JOB_NAMES) {
      const { data, error } = await admin.createUser({
        email: `robot-${job}-${crypto.randomUUID()}@robots.invalid`,
        email_confirm: true,
      });
      if (error || !data.user) {
        code = authCode(error);
        break;
      }
      made[job] = data.user.id;
    }
    if (!code) {
      const listed = await callRpc<string>(deps.service, 'enroll_robots', made);
      if (listed.ok) return ok(null);
      code = listed.code;
    }
    // Nothing else would ever remove them. If they did get on the list and only the answer
    // was lost, this takes them off it, and the next run makes others.
    let left = 0;
    for (const id of Object.values(made)) {
      const gone = async () => !(await admin.deleteUser(id)).error;
      if (!((await gone()) || (await gone()))) left += 1;
    }
    log('error', 'robots_not_made', { code, left });
    return err(code);
  };

  const signIn = async ({ account_id }: Robot): Promise<Result<SignedIn>> => {
    const found = await admin.getUserById(account_id);
    if (found.error || !found.data.user) return err(authCode(found.error));
    const { id, email = '' } = found.data.user;
    if (id !== account_id || !ADDRESS.test(email)) return err('forbidden');
    const link = await admin.generateLink({ type: 'magiclink', email });
    if (link.error || !link.data.properties) return err(authCode(link.error));
    if (link.data.user?.id !== account_id) return err('forbidden');
    const entered = await deps.verify({
      token_hash: link.data.properties.hashed_token,
      type: 'email',
    });
    const token = entered.data.session?.access_token;
    if (entered.error || !token) return err(authCode(entered.error));
    const signOut = async () => {
      const { error } = await admin.signOut(token, 'local');
      if (error) log('warn', 'robot_not_signed_out', { code: authCode(error) });
    };
    if (entered.data.user?.id !== account_id) {
      await signOut();
      return err('forbidden');
    }
    return ok(signedIn(deps.member(token), signOut));
  };

  return {
    storyMs: STORY_MS,
    recordMs: RECORD_MS,
    clock: deps.clock,
    robots: () => callRpc<Robots>(deps.service, 'robots'),
    // supabase-js answers with an error rather than throwing, except for a few.
    makeRobots: () => makeRobots().catch(() => err('unknown')),
    signIn: (robot) => signIn(robot).catch(() => err('unknown')),
    startRun: (job) => callRpc<number>(deps.service, 'job_start', { job }),
    finishRun: async (run, code, stats) => {
      const done = await callRpc<null>(deps.service, 'job_finish', {
        run_id: run,
        status: code === null ? 'ok' : 'failed',
        stats,
        error: code,
      });
      if (!done.ok) log('error', 'run_not_recorded', { code: done.code });
    },
    sendMetrics: async (metrics) => {
      if (!dsnText || metrics.length === 0) return true;
      return (await sendMetrics(sender, metrics, deps.now())).ok;
    },
  };
}
