// Outside calls for robot-check: Supabase Auth, the api as a robot, the run records and Sentry.
//
// Signing in: the server asks Auth for a one-time link for a robot, sends no mail, and
// uses the link's code itself, as the app does with a code from a mail. This can open any
// account, so signIn() takes only an account that api.robots() listed, and refuses one whose
// address isn't a robot's.
//
// Nothing a robot reads leaves this file, only a count or a yes or no. Tokens, codes and
// addresses are in no log and no error.

import { callRpc, rpcErrorCode, type RpcCall, type RpcError } from '../_shared/db.ts';
import { crashFields } from '../_shared/crash.ts';
import type { Logger } from '../_shared/log.ts';
import { makePost } from '../_shared/post.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import { parseDsn, sendMetrics } from '../_shared/sentry.ts';
import type { Robot, RobotAdapter, Robots, SignedIn } from './handler.ts';

/** The goal's own limit (monitoring plan): no answer in 30 seconds is a failure. */
export const STORY_MS = 30_000;
export const RECORD_MS = 5_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** With one story after it and the goodbyes, a run stays under the server's 150 seconds. */
export const WRITES_MS = 70_000;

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
interface StorageError {
  message: string;
  statusCode?: string | undefined;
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
  storage: {
    from(bucket: string): {
      upload(
        name: string,
        body: Uint8Array,
        options: { contentType: string },
      ): Promise<{ error: StorageError | null }>;
      download(name: string): Promise<{ data: Blob | null; error: StorageError | null }>;
    };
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

/** A gray JPEG of 8 by 8. */
const PICTURE = Uint8Array.from(
  atob(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z',
  ),
  (c) => c.charCodeAt(0),
);

function storageCode({ statusCode, message }: StorageError): string {
  if (statusCode === '403' || /row-level security/i.test(message)) return 'forbidden';
  if (statusCode === '404' || /not found/i.test(message)) return 'not_found';
  return /fetch failed|network/i.test(message) ? 'network' : 'unknown';
}

function signedIn(
  account: string,
  api: MemberApi,
  now: () => Date,
  signOut: () => Promise<void>,
): SignedIn {
  const posts = () => api.storage.from('posts');
  const call: RpcCall = (fn, args) => api.rpc(fn, args);
  const nothing = async (fn: string, args: Record<string, unknown>): Promise<Result<null>> => {
    const done = await callRpc<unknown>(call, fn, args);
    return done.ok ? ok(null) : done;
  };
  /** Makes something, and gives the ID that the answer holds. */
  const made = async (fn: string, args: Record<string, unknown>, column?: string) => {
    const done = await callRpc<unknown>(call, fn, args);
    if (!done.ok) return done;
    const id = column
      ? (done.value as Record<string, unknown>[] | null)?.[0]?.[column]
      : done.value;
    return typeof id === 'string' && id ? ok(id) : err<string>('unknown');
  };
  /** Whether a list holds this ID. It asks for the IDs alone, so nobody's words come along. */
  const lists = async (fn: string, args: Record<string, unknown>, column: string, id: string) => {
    const found = await rows(api.rpc(fn, args).select(column));
    return found.ok
      ? ok(found.value.some((row) => (row as Record<string, unknown>)[column] === id))
      : found;
  };
  /** One column of the first row, or of the row whose `where` column is `is`. */
  const pick = async (
    fn: string,
    args: Record<string, unknown>,
    column: string,
    where?: string,
    is?: string,
  ) => {
    const found = await rows(api.rpc(fn, args).select(where ? `${column}, ${where}` : column));
    if (!found.ok) return found;
    const row = (found.value as Record<string, unknown>[]).find((r) => !where || r[where] === is);
    return ok(row?.[column] ?? null);
  };
  const pickId = async (...of: Parameters<typeof pick>) => {
    const id = await pick(...of);
    return id.ok ? ok(typeof id.value === 'string' ? id.value : null) : id;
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
    post: (as, group, text, photo) =>
      made(
        'create_post',
        {
          acting_as: as,
          content_language: 'en',
          text,
          group,
          ...(photo ? { photo_ids: [photo] } : {}),
        },
        'post_id',
      ),
    deletePost: (post) => nothing('delete_post', { post }),
    sendPhoto: async () => {
      const id = crypto.randomUUID();
      // The two sizes that the app sends (packages/media).
      for (const size of ['thumb', 'feed']) {
        const { error } = await posts().upload(`${account}/${id}/${size}.jpg`, PICTURE, {
          contentType: 'image/jpeg',
        });
        if (error) return err(storageCode(error));
      }
      return await made('register_media', {
        media_id: id,
        purpose: 'post',
        width: 8,
        height: 8,
        bytes: PICTURE.length,
      });
    },
    opensPhoto: async (owner, photo) => {
      const { data, error } = await posts().download(`${owner}/${photo}/feed.jpg`);
      if (error) {
        const code = storageCode(error);
        return code === 'not_found' || code === 'forbidden' ? ok(false) : err(code);
      }
      return ok(data?.size === PICTURE.length);
    },
    comment: (as, post, text) => made('add_comment', { post, text, acting_as: as }, 'comment_id'),
    seesComment: (post, comment) => lists('list_comments', { post }, 'comment_id', comment),
    deleteComment: (comment) => nothing('delete_comment', { comment }),
    openTalk: (actor) => made('open_direct', { actor }),
    say: (talk, text) => made('send', { conversation: talk, text }),
    hears: (talk, message) => lists('list_messages', { conversation: talk }, 'message_id', message),
    makeEvent: (as, group, title) =>
      made(
        'create_event',
        {
          input: {
            acting_as: as,
            group,
            title,
            content_language: 'en',
            starts_at: new Date(now().getTime() + WEEK_MS).toISOString(),
            time_zone: 'America/Chicago',
            mode: 'online',
            online_url: 'https://example.com/robot-check',
          },
        },
        'event_id',
      ),
    sayGoing: (event) => nothing('set_going', { event, going: true }),
    countGoing: async (event) => {
      const count = await pick('get_event', { event }, 'going_count');
      return count.ok ? ok(typeof count.value === 'number' ? count.value : null) : count;
    },
    cancelEvent: (event) => nothing('cancel_event', { event }),
    report: (post) => nothing('report', { subject_type: 'post', subject_id: post, reason: 'spam' }),
    findCase: (group, post) =>
      pickId('list_queue', { scope_kind: 'group', scope_id: group }, 'case_id', 'subject_id', post),
    hide: (caseId) =>
      nothing('act', {
        case_or_subject: { case_id: caseId },
        action: 'hide',
        note: 'Robot check.',
      }),
    leaveGroup: (group) => nothing('leave', { group }),
    askToJoin: (group) => made('join', { group }),
    findRequest: (group, actor) =>
      pickId('list_join_requests', { group }, 'request_id', 'actor_id', actor),
    letIn: (request) => nothing('decide_join_request', { request, approve: true }),
    isMember: async (group) => {
      const role = await pickId('get_group', { group }, 'my_role');
      return role.ok ? ok(role.value !== null) : role;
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
    return ok(signedIn(account_id, deps.member(token), deps.now, signOut));
  };

  /** The place only: the message may hold what a robot read. */
  const threw = (e: unknown) => {
    const { kind, place, stack } = crashFields(e);
    log('error', 'handler_threw', { kind, place, stack });
  };
  const broke = (e: unknown): Result<never> => {
    threw(e);
    return err('unknown');
  };

  return {
    storyMs: STORY_MS,
    writesMs: WRITES_MS,
    recordMs: RECORD_MS,
    clock: deps.clock,
    robots: () => callRpc<Robots>(deps.service, 'robots'),
    // supabase-js answers with an error rather than throwing, except for a few.
    makeRobots: () => makeRobots().catch(broke),
    signIn: (robot) => signIn(robot).catch(broke),
    threw,
    tidy: async () => {
      const done = await callRpc<number>(deps.service, 'robots_tidy');
      if (!done.ok) log('warn', 'robots_not_tidied', { code: done.code });
    },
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
    storyFailed: (story, code) => log('warn', 'story_failed', { story, code }),
    sendMetrics: async (metrics) => {
      if (!dsnText || metrics.length === 0) return true;
      return (await sendMetrics(sender, metrics, deps.now())).ok;
    },
  };
}
