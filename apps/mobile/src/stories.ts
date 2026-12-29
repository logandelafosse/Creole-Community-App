// Whether what members come to do works, counted for Sentry (sentry.ts). Every call to the
// server passes here once it is answered (session.ts), so a story is counted in one place
// and no screen has to remember to. What goes on: the story, how it ended, why, how long it
// took. Never who, or anything they wrote or opened.
import type { Answered } from '@kv/kernel';

/** The robots' stories have the same names (supabase/functions/_shared/sentry.ts). */
export const STORIES = [
  'sign_in',
  'join',
  'home',
  'post',
  'photo',
  'comment',
  'message',
  'join_group',
  'going',
  'block',
  'report',
  'delete_account',
] as const;
export type Story = (typeof STORIES)[number];

/** refused: a rule did its job, such as a daily limit or a wrong code. */
export type Outcome = 'worked' | 'failed' | 'refused';

export type Try = { story: Story; outcome: Outcome; code: string; ms: number };

/** The call that finishes each story. */
const FINISHES = new Map<string, Story>(
  Object.entries({
    verify: 'sign_in',
    token: 'sign_in',
    redeem_invite: 'join',
    get_timeline: 'home',
    create_post: 'post',
    register_media: 'photo',
    add_comment: 'comment',
    send: 'message',
    join: 'join_group',
    set_going: 'going',
    block: 'block',
    report: 'report',
    request_deletion: 'delete_account',
  } as const),
);

/** A call before that one. It ends the story only when it doesn't work. */
const STEPS = new Map<string, Story>([
  ['otp', 'sign_in'],
  ['upload', 'photo'],
]);

/**
 * Codes that can mean a fault of ours. Every other one is a rule that said no. A code that
 * couldn't be sent is always one: the app makes people wait before they ask again, so
 * `rate_limited` there is most often the project's own limit on mails, and nobody can sign in.
 */
const FAULTS = new Set([
  'conflict',
  'forbidden',
  'invalid',
  'not_found',
  'retry',
  'sign_in_failed',
  'timeout',
  'too_large',
  'unauthenticated',
  'unknown',
  'upload_failed',
]);

/** Home shows everyone's posts, or those of the people someone follows. An older page isn't opening it. */
function isHome(args: unknown): boolean {
  const { kind, cursor } = (args ?? {}) as { kind?: unknown; cursor?: unknown };
  return (kind === 'everyone' || kind === 'following') && !cursor;
}

/** Taking back that one is going isn't the story. */
const isGoing = (args: unknown) => (args as { going?: unknown } | undefined)?.going !== false;

/** An invite that is refused comes back as an answer, not as an error. */
function refusalIn(value: unknown): string | null {
  const row = (Array.isArray(value) ? value[0] : null) as { error?: unknown } | null;
  return typeof row?.error === 'string' ? row.error : null;
}

/** The try this answer ends, or null when it ends none. */
export function tryOf({ call, code, ms, args, value }: Answered): Try | null {
  const why = code ?? (call === 'redeem_invite' ? refusalIn(value) : null);
  // The phone had no connection, which says nothing about whether the app works.
  if (why === 'network') return null;
  const story = FINISHES.get(call) ?? (why === null ? undefined : STEPS.get(call));
  if (!story || (call === 'get_timeline' && !isHome(args))) return null;
  if (call === 'set_going' && !isGoing(args)) return null;
  if (why === null) return { story, outcome: 'worked', code: 'none', ms };
  const failed = FAULTS.has(why) || call === 'otp';
  // Ours are all words like these. Anything else could be someone's text.
  const word = /^[a-z_]{1,40}$/.test(why) ? why : 'other';
  return { story, outcome: failed ? 'failed' : 'refused', code: word, ms };
}

/** How long each photo's files took to send, by its id, until the photo is registered. */
const uploads = new Map<string, number>();

/** A photo's time from its files on, not only its last call. */
function withUploads(answered: Answered): Answered {
  const { path, media_id } = (answered.args ?? {}) as { path?: string; media_id?: string };
  if (answered.call === 'upload' && path) {
    // <account>/<photo>/<size>.jpg (packages/media)
    const photo = path.split('/')[1] ?? '';
    if (answered.code) uploads.delete(photo);
    else uploads.set(photo, (uploads.get(photo) ?? 0) + answered.ms);
  } else if (answered.call === 'register_media' && media_id) {
    const ms = answered.ms + (uploads.get(media_id) ?? 0);
    uploads.delete(media_id);
    return { ...answered, ms };
  }
  return answered;
}

/** One tap can fail several times at once, as when a post has four photos: that is one try. */
const SAME_TRY_MS = 10_000;
let last: { story: Story; code: string; at: number } | null = null;

function isSameTry({ story, outcome, code }: Try): boolean {
  if (outcome === 'worked') return false;
  const at = Date.now();
  const same = last?.story === story && last.code === code && Math.abs(at - last.at) < SAME_TRY_MS;
  if (!same) last = { story, code, at };
  return same;
}

let count: ((one: Try) => void) | null = null;

/** Where tries are counted. null: nowhere, as in local development and on the web. */
export function countStoriesWith(counter: ((one: Try) => void) | null): void {
  count = counter;
  last = null;
  uploads.clear();
}

/** Given every answer by the client (session.ts). Counting never disturbs the call. */
export function storyAnswered(answered: Answered): void {
  if (!count) return;
  try {
    const one = tryOf(withUploads(answered));
    if (one && !isSameTry(one)) count(one);
  } catch {
    // A story that isn't counted is better than one that breaks.
  }
}
