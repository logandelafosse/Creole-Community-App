// "Added for you" on the review screen (US-FB-06): the lines the send-feedback
// function adds under "Added by the app" (handler.ts issueBody), from the same
// values sendFeedback sends. The issue is public, so this list is short and none
// of it is about the person. Labels are the screen's catalog strings; these rows
// carry only the values.
import { cleanDevice, type FeedbackEnv, type Kind } from './item';

export type ReviewRow =
  | { row: 'appVersion'; version: string; build: string; variant: string }
  /** "Phone", or "Browser" on web; null device reads as not given. */
  | { row: 'phone'; web: boolean; device: FeedbackEnv['device'] };

export function buildReview(item: { kind: Kind }, env: FeedbackEnv): ReviewRow[] {
  const { app } = env;
  const rows: ReviewRow[] = [
    { row: 'appVersion', version: app.version, build: app.build, variant: app.variant },
  ];
  // Ideas carry the app version only (owner's pick).
  if (item.kind === 'problem') {
    rows.push({ row: 'phone', web: app.platform === 'web', device: cleanDevice(env.device) });
  }
  return rows;
}
