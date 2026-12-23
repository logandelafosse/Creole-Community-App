// The one call that sends feedback. Screens call it only from the press of
// "Send to the team" or "Try again": nothing here, and nothing in the app, sends
// by itself (PRD 3.9). The function answers a Result; the screen gets one of a
// few states, and whether the server got past admission (so an edit needs a new
// key, editFeedback).
import type { Client } from '@kv/kernel';

import type { FeedbackEnv, WaitingItem } from './item';

export const SEND_FUNCTION = 'send-feedback';

export type SendState =
  | { state: 'sent'; reference: string }
  /** No connection: saved, sent later on a press (US-FB-08). */
  | { state: 'offline' }
  /** The daily limit (US-FB-10). */
  | { state: 'limit' }
  /** The session ended while sending (US-FB-11). */
  | { state: 'signedOut' }
  /** "It didn't go through" (US-FB-09): try again with the same key. */
  | { state: 'retry' }
  /** The server refused the item itself; trying again won't help. */
  | { state: 'invalid' }
  /** Feedback is turned off. */
  | { state: 'off' };

export type SendOutcome = SendState & { admitted: boolean };

type Failed = Exclude<SendState['state'], 'sent'>;

const BY_CODE = new Map<string, Failed>(
  Object.entries({
    network: 'offline',
    rate_limited: 'limit',
    unauthenticated: 'signedOut',
    invalid: 'invalid',
    // A screenshot is gone, or the key is another sender's: the same item fails again.
    not_found: 'invalid',
    forbidden: 'invalid',
    feedback_off: 'off',
  } satisfies Record<string, Failed>),
);

/**
 * The screen state for a send-feedback code. timeout, busy, unknown,
 * not_configured, provider_unavailable, provider_config, a 5xx with no body
 * (unknown) and any code not listed are all "try again".
 */
export const stateForCode = (code: string): Failed => BY_CODE.get(code) ?? 'retry';

/** Codes after which the server cannot have admitted the item. */
const NOT_ADMITTED = new Set(['network', 'invalid']);

const blankToNull = (s: string | null | undefined) => {
  const t = s?.trim();
  return t ? t : null;
};

/** The request body send-feedback parses (handler.ts parse()). */
export function feedbackRequest(item: WaitingItem, env: FeedbackEnv): Record<string, unknown> {
  const idea = item.kind === 'idea';
  const visitor = !env.signedIn;
  return {
    idempotency_key: item.key,
    signed_in: env.signedIn,
    kind: item.kind,
    text: item.text.trim(),
    detail: idea ? blankToNull(item.detail) : null,
    area: item.area,
    crash: !idea && item.crash,
    app: {
      version: env.app.version,
      build: env.app.build,
      variant: env.app.variant,
      platform: env.app.platform,
      ui_language: env.app.uiLanguage,
    },
    // Ideas carry the app version only (owner's pick).
    device: idea ? null : env.device,
    allow_email: !visitor && item.allowEmail,
    reply_email: visitor ? blankToNull(item.replyEmail) : null,
    device_id: visitor ? env.deviceId : null,
    screenshots: item.screenshots.map((s) => s.mediaId),
  };
}

/** What the server would refuse anyway, found before sending anything. */
function refusedHere(item: WaitingItem, env: FeedbackEnv): boolean {
  if (item.text.trim() === '') return true;
  if (item.screenshots.some((s) => !s.mediaId)) return true;
  return !env.signedIn && (env.deviceId === null || item.screenshots.length > 0);
}

export async function sendFeedback(
  client: Client,
  item: WaitingItem,
  env: FeedbackEnv,
): Promise<SendOutcome> {
  if (refusedHere(item, env)) return { state: 'invalid', admitted: false };
  let code: string;
  try {
    const answer = await client.invoke<{ reference?: unknown }>(
      SEND_FUNCTION,
      feedbackRequest(item, env),
    );
    if (answer.ok) {
      const reference = answer.value?.reference;
      if (typeof reference === 'string' && reference !== '') {
        return { state: 'sent', reference, admitted: true };
      }
      code = 'unknown';
    } else {
      code = answer.code;
    }
  } catch {
    code = 'unknown';
  }
  return { state: stateForCode(code), admitted: !NOT_ADMITTED.has(code) } as SendOutcome;
}

/** The item as it stands after a send that did not finish: admitted stays once set. */
export const afterSend = (item: WaitingItem, outcome: SendOutcome): WaitingItem =>
  outcome.admitted && !item.admitted ? { ...item, admitted: true } : item;
