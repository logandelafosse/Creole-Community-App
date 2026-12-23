// The two reads the screens make before writing: the member-facing settings
// (anyone) and the member's daily quota (signed in).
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
