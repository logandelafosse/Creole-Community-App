// "Added for you" on the review screen (US-FB-06): exactly the lines the
// send-feedback function adds under "Added by the app" (handler.ts issueBody),
// from the same values sendFeedback sends. Labels are the screen's catalog
// strings; these rows carry only the values.
import { cleanDevice, type FeedbackEnv, type Kind, type UiLanguage } from './item';

export type ReviewRow =
  | { row: 'appVersion'; version: string; build: string; variant: string }
  /** "Phone", or "Browser" on web; null device reads as not given. */
  | { row: 'phone'; web: boolean; device: { model: string; os: string } | null }
  | { row: 'appLanguage'; language: UiLanguage }
  /** The member's code; null when none is attached. A visitor's item reads "signed out". */
  | { row: 'memberCode'; code: string | null; signedOut: boolean };

export function buildReview(item: { kind: Kind }, env: FeedbackEnv): ReviewRow[] {
  const { app } = env;
  const rows: ReviewRow[] = [
    { row: 'appVersion', version: app.version, build: app.build, variant: app.variant },
  ];
  // Ideas carry the app version only (owner's pick).
  if (item.kind === 'idea') return rows;
  rows.push(
    { row: 'phone', web: app.platform === 'web', device: cleanDevice(env.device) },
    { row: 'appLanguage', language: app.uiLanguage },
    env.signedIn
      ? { row: 'memberCode', code: env.memberCode, signedOut: false }
      : { row: 'memberCode', code: null, signedOut: true },
  );
  return rows;
}
