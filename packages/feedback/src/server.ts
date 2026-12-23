// The reads the screens make: the member-facing settings (anyone), the
// member's daily quota and the member's own code for the review screen
// (signed in).
import { err, ok, type Client, type Result } from '@kv/kernel';

export type FeedbackSettings = {
  enabled: boolean;
  visitorEnabled: boolean;
  attachMemberCode: boolean;
  screenshotsEnabled: boolean;
  maxTextChars: number;
  maxScreenshots: number;
  crashException: boolean;
};

export type FeedbackQuota = {
  dailyLimit: number;
  used: number;
  crashLeft: number;
  resetsAt: string;
  /** Both types are off until resetsAt; waiting items stay. */
  atLimit: boolean;
};

const first = <R, T>(rows: Result<R[]>, map: (row: R) => T): Result<T> => {
  if (!rows.ok) return rows;
  const [row] = rows.value;
  return row ? ok(map(row)) : err('not_found');
};

export async function getFeedbackSettings(client: Client): Promise<Result<FeedbackSettings>> {
  return first(await client.rpc('feedback_settings', {}), (r) => ({
    enabled: r.enabled,
    visitorEnabled: r.visitor_enabled,
    attachMemberCode: r.attach_member_code,
    screenshotsEnabled: r.screenshots_enabled,
    maxTextChars: r.max_text_chars,
    maxScreenshots: r.max_screenshots,
    crashException: r.crash_exception,
  }));
}

export async function getFeedbackQuota(client: Client): Promise<Result<FeedbackQuota>> {
  return first(await client.rpc('feedback_quota', {}), (r) => ({
    dailyLimit: r.daily_limit,
    used: r.used,
    crashLeft: r.crash_left,
    resetsAt: r.resets_at,
    atLimit: r.used >= r.daily_limit,
  }));
}

/**
 * The member's own code (api.feedback_member_code, 0083): the code the server
 * attaches to their problems, made on first use. Null while the team has
 * feedback.attach_member_code off: then no code is made, shown or sent.
 */
export async function getFeedbackMemberCode(client: Client): Promise<Result<string | null>> {
  const read = await client.rpc('feedback_member_code', {});
  if (!read.ok) return read;
  // The generated type says text; the function returns null with the switch off.
  const code: unknown = read.value;
  return ok(typeof code === 'string' ? code : null);
}
