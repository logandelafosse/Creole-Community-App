// Moderation: platform-neutral entry (API client, hooks, types). No react-native imports here.
// Reports (K41). The server decides what happens to a report; members never
// see who reported what.
import { ok, type Client, type Result } from '@kv/kernel';

/** Kinds of thing a member can report. Each is registered on the server. */
export type SubjectType = 'profile' | 'post' | 'comment' | 'message';

/** Why a member reports something, in the order the report sheet lists them. */
export const REPORT_REASONS = [
  'spam',
  'harassment',
  'hate',
  'sexual',
  'violence',
  'false_information',
  'impersonation',
  'other',
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

export const MAX_REPORT_NOTE = 1000;

/**
 * Report a subject. Reporting the same thing twice is fine and counts once.
 * Errors: `invalid`, `not_found`, `rate_limited`, `suspended`, and the gate codes.
 */
export async function report(
  client: Client,
  subjectType: SubjectType,
  subjectId: string,
  reason: ReportReason,
  note?: string,
): Promise<Result<null>> {
  const trimmed = note?.trim();
  const res = await client.rpc('report', {
    subject_type: subjectType,
    subject_id: subjectId,
    reason,
    ...(trimmed ? { note: trimmed } : {}),
  });
  return res.ok ? ok(null) : res;
}
