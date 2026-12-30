// send-feedback: files a member's or a visitor's problem or idea as an issue in
// the public code repo (PRD "Help and feedback" 3.6, 3.7; public since Logan's
// choice of 2026-12-29). The database admits the item (api.admit_feedback:
// switches, limits, the reference) without ever seeing the text; the text goes
// from the request through this function's memory to GitHub. A retry with the
// same idempotency key finds the same row, and a retry after GitHub accepted but
// the record failed finds the issue by its reference before making a new one.
//
// Everyone can read the issue, so nothing in it says who sent it. The words go
// as written or not at all: a text that identifies someone who uses the app is
// refused before anything is admitted (identity.ts), and so is a request without
// `public_ok`, from an app that still told its user "only the team sees it".
//
// Without the GitHub App secrets the answer is `not_configured` and nothing is
// admitted. Logs carry ids and codes only: never the text, an email address,
// a device id, an IP, the key or the reference.

import {
  FEEDBACK_LABEL,
  type IssueDraft,
  matchesReference,
  titleStart,
} from '../_shared/github.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';
import { identifies, type Names, NO_NAMES } from './identity.ts';

export type { IssueDraft };
// The reference match lives in _shared/github.ts, since feedback-erase uses it too.
export { matchesReference, titleStart };

export type Kind = 'problem' | 'idea';

/** The "Where in the app?" codes and how the issue names them. */
export const AREAS = {
  home: 'Home',
  news: 'News',
  events: 'Events',
  library: 'Library',
  community: 'Community',
  messages: 'Messages',
  profile: 'Profile',
  settings: 'Settings',
  sign_in: 'Signing in',
  other: 'Other',
} as const;
export type Area = keyof typeof AREAS;

const PLATFORMS = ['ios', 'android', 'web'] as const;

/** Fixed upper bounds; the configured text limit (feedback.max_text_chars) is checked in handle. */
export const MAX_TEXT_BOUND = 10_000;
/** Fixed upper bound; api.admit_feedback applies feedback.max_screenshots. */
export const MAX_SCREENSHOTS_BOUND = 10;

export interface FeedbackInput {
  idempotencyKey: string;
  /** The app believes it has a session. */
  signedIn: boolean;
  kind: Kind;
  text: string;
  /** Ideas only: "What would it help you do?" */
  detail: string | null;
  area: Area | null;
  crash: boolean;
  app: {
    version: string;
    build: string;
    variant: string;
    platform: (typeof PLATFORMS)[number];
  };
  /**
   * Problems only: the system version, and on web the browser. Never a phone's
   * model: among a few testers it says whose phone it is.
   */
  device: { browser: string | null; os: string } | null;
  /** Ignored for a visitor. */
  allowEmail: boolean;
  /** Visitors only. */
  replyEmail: string | null;
  /** Visitors only. */
  deviceId: string | null;
  /** Members only. */
  screenshots: string[];
}

export interface AdmitRequest {
  key: string;
  /** The verified member, or null for a visitor. */
  account: string | null;
  /** A visitor's SHA-256 of the device id. */
  device: string | null;
  /** A visitor's SHA-256 of the IP, the salt and the local day. */
  ipHash: string | null;
  kind: Kind;
  area: Area | null;
  crash: boolean;
  allowEmail: boolean;
  replyEmail: string | null;
  screenshots: string[];
}

export interface Admitted {
  submissionId: string;
  reference: string;
  state: 'pending' | 'sent';
  firstTry: boolean;
  createdAt: string;
}

export interface SendFeedbackAdapter {
  /** False unless the four GitHub secrets are set. */
  configured: boolean;
  /** feedback.max_text_chars, through api.feedback_settings. */
  maxTextChars(): Promise<Result<number>>;
  /** The member's own name and the other members' (api.feedback_names), to look for in the text. */
  names(account: string): Promise<Result<Names>>;
  /** A visitor's device and IP hashes; not_configured without the IP salt. */
  visitorHashes(deviceId: string): Promise<Result<{ device: string; ip: string }>>;
  admit(request: AdmitRequest): Promise<Result<Admitted>>;
  /** The issue already filed for the reference since the item was admitted, or null. */
  findIssue(reference: string, since: string): Promise<Result<number | null>>;
  createIssue(issue: IssueDraft): Promise<Result<number>>;
  /** api.record_feedback_issue. */
  record(submissionId: string, issueNumber: number): Promise<Result<null>>;
  clock(): number;
  /** Milliseconds left of the run's 20-second budget (budget.ts). */
  timeLeft(): number;
  /** The header a visitor's IP came from (its name, never the value). */
  ipSource: string;
  log: Logger;
}

// parse -----------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A control character (U+0000 to U+001F, U+007F); no regex, which lint forbids for these. */
const hasControl = (s: string) => [...s].some((c) => c.charCodeAt(0) < 0x20 || c === '\x7f');

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const chars = (s: string) => [...s].length;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  (list as readonly unknown[]).includes(v);

/** A short single-line string, 1..max characters. */
function short(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length > 0 && chars(v) <= max && !hasControl(v) ? v : undefined;
}

/** Text the member wrote: trimmed, 1..MAX_TEXT_BOUND characters, no U+0000. */
function words(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.includes('\u0000')) return undefined;
  const t = v.trim();
  return t.length > 0 && chars(t) <= MAX_TEXT_BOUND ? t : undefined;
}

function nullable<T>(v: unknown, read: (v: unknown) => T | undefined): T | null | undefined {
  return v === null || v === undefined ? null : read(v);
}

export function parse(body: unknown): Result<FeedbackInput> {
  if (!isObj(body) || !isObj(body.app)) return err('invalid');
  // An app from before feedback was public promised that only the team would
  // read it. It says "The team isn't taking feedback right now" to this code.
  if (body.public_ok !== true) return err('feedback_off');
  const { app } = body;
  const key = body.idempotency_key;
  const text = words(body.text);
  const detailText =
    typeof body.detail === 'string' && body.detail.trim() === ''
      ? null
      : nullable(body.detail, words);
  const area = nullable(body.area, (v) =>
    typeof v === 'string' && Object.hasOwn(AREAS, v) ? (v as Area) : undefined,
  );
  const device = nullable(body.device, (v) => {
    if (!isObj(v)) return undefined;
    const browser = nullable(v.browser, (b) => short(b, 60));
    const os = short(v.os, 40);
    return os && browser !== undefined ? { browser, os } : undefined;
  });
  const reply = nullable(body.reply_email, (v) =>
    typeof v === 'string' && v.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)
      ? v
      : undefined,
  );
  const deviceId = nullable(body.device_id, (v) =>
    typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : undefined,
  );
  const shots = body.screenshots;
  const version = short(app.version, 20);
  const build = short(app.build, 20);
  const variant = short(app.variant, 20);
  if (
    typeof key !== 'string' ||
    !UUID.test(key) ||
    typeof body.signed_in !== 'boolean' ||
    !oneOf(['problem', 'idea'] as const, body.kind) ||
    text === undefined ||
    detailText === undefined ||
    area === undefined ||
    typeof body.crash !== 'boolean' ||
    (body.crash && body.kind === 'idea') ||
    !version ||
    !build ||
    !variant ||
    !oneOf(PLATFORMS, app.platform) ||
    device === undefined ||
    typeof body.allow_email !== 'boolean' ||
    reply === undefined ||
    deviceId === undefined ||
    !Array.isArray(shots) ||
    shots.length > MAX_SCREENSHOTS_BOUND ||
    !shots.every((s) => typeof s === 'string' && UUID.test(s))
  ) {
    return err('invalid');
  }
  const idea = body.kind === 'idea';
  return ok({
    idempotencyKey: key.toLowerCase(),
    signedIn: body.signed_in,
    kind: body.kind,
    text,
    // An idea's detail only; the system only for a problem (ideas carry the app version alone).
    detail: idea ? detailText : null,
    area,
    crash: body.crash,
    app: { version, build, variant, platform: app.platform },
    device:
      idea || !device
        ? null
        : { ...device, browser: app.platform === 'web' ? device.browser : null },
    allowEmail: body.allow_email,
    replyEmail: reply,
    deviceId,
    screenshots: (shots as string[]).map((s) => s.toLowerCase()),
  });
}

// The issue -------------------------------------------------------------------------------

export function issueTitle(input: FeedbackInput, reference: string): string {
  return `${titleStart(reference)} ${input.kind}${input.area ? ` · ${input.area}` : ''}`;
}

export function issueLabels(input: FeedbackInput): string[] {
  const problem = input.kind === 'problem';
  return [
    FEEDBACK_LABEL,
    'needs-triage',
    `kind:${input.kind}`,
    ...(input.area ? [`area:${input.area}`] : []),
    ...(problem ? [`platform:${input.app.platform}`] : []),
    ...(input.crash ? ['crash'] : []),
    ...(input.screenshots.length > 0 ? ['has-screenshots'] : []),
  ];
}

/**
 * App and phone strings sit outside a fence, so anything that could mention,
 * link or load (@, brackets, backticks, colons, angle brackets) becomes `_`.
 */
const plain = (s: string) => s.replace(/[^\p{L}\p{N} ._+,-]/gu, '_');

const longestTicks = (s: string) => Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length));

/** An app or phone string, plain, in a code span (longer than any backtick run): no autolink. */
function span(s: string): string {
  const v = plain(s);
  const tick = '`'.repeat(longestTicks(v) + 1);
  return `${tick}${v}${tick}`;
}

/** A fenced block whose fence is longer than any run of backticks in the text. */
function fenced(text: string): string {
  const fence = '`'.repeat(Math.max(3, longestTicks(text) + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/**
 * Everything here is public. The app's lines are what the review screen shows
 * under "Added for you" (packages/feedback/src/review.ts; a test compares
 * them), the reference and the number of screenshots. Who sent it, the time, the
 * app language and the email choice stay out: the reference finds them in the
 * database (docs/runbook/feedback.md). Only members can send screenshots, so a
 * count of them does say that a member wrote it.
 */
export function issueBody(input: FeedbackInput, reference: string): string {
  const problem = input.kind === 'problem';
  const { app, device } = input;
  const lines = ['### What the person wrote', fenced(input.text)];
  if (input.detail) lines.push('### What it would help them do', fenced(input.detail));
  lines.push(
    '### Added by the app',
    `- Reference: ${plain(reference)}`,
    `- Type: ${problem ? "Something isn't working" : 'An idea'}`,
    `- Where: ${input.area ? AREAS[input.area] : 'not chosen'}`,
    `- App version: ${span(app.version)} (build ${span(app.build)}), ${span(app.variant)}`,
  );
  if (problem) {
    const system = device
      ? [device.browser, device.os].flatMap((v) => (v ? [span(v)] : [])).join(', ')
      : 'not given';
    lines.push(`- ${app.platform === 'web' ? 'Browser' : 'Phone'}: ${system}`);
  }
  if (input.screenshots.length > 0) {
    lines.push(`- Screenshots: ${input.screenshots.length}, which only the team can open`);
  }
  if (input.crash) lines.push('- Crash exception: yes');
  return [...lines, ''].join('\n');
}

// handle ----------------------------------------------------------------------------------

/** The issue for the item: the one a retry finds by its reference, else a new one. */
async function file(
  input: FeedbackInput,
  a: SendFeedbackAdapter,
  item: Admitted,
): Promise<Result<{ issue: number; found: boolean }>> {
  if (!item.firstTry) {
    const found = await a.findIssue(item.reference, item.createdAt);
    if (!found.ok) return found;
    if (found.value !== null) return ok({ issue: found.value, found: true });
  }
  const made = await a.createIssue({
    title: issueTitle(input, item.reference),
    body: issueBody(input, item.reference),
    labels: issueLabels(input),
  });
  return made.ok ? ok({ issue: made.value, found: false }) : made;
}

export const spec: FunctionSpec<FeedbackInput, { reference: string }, SendFeedbackAdapter> = {
  name: 'send-feedback',
  callers: ['member', 'visitor'],
  web: true,
  parse,
  // The text and detail parse() takes, at six bytes a character, and the rest.
  maxBodyBytes: 128 * 1024,
  handle: async (input, a, caller) => {
    if (caller.kind !== 'member' && caller.kind !== 'visitor') return err('forbidden');
    // The member check ate the run's budget (and, timed out, left a visitor).
    if (a.timeLeft() <= 0) return err('timeout');
    // The app thinks it has a session but its token was not taken (expired,
    // or an Auth outage): answer so it can sign in again, not file as a visitor.
    if (input.signedIn && caller.kind !== 'member') return err('unauthenticated');
    const visitor = caller.kind === 'visitor';
    if (visitor && (input.screenshots.length > 0 || input.deviceId === null)) return err('invalid');
    if (!a.configured) return err('not_configured');

    const started = a.clock();
    const max = await a.maxTextChars();
    if (!max.ok) return err(max.code);
    if (chars(input.text) > max.value || (input.detail && chars(input.detail) > max.value)) {
      return err('invalid');
    }

    // A visitor's text is checked for ways to reach a person, not for members'
    // names: the answer would tell anyone at all who is a member.
    const names = caller.kind === 'member' ? await a.names(caller.accountId) : ok(NO_NAMES);
    if (!names.ok) return err(names.code);
    if ([input.text, input.detail ?? ''].some((words) => identifies(words, names.value))) {
      a.log('info', 'feedback_personal', { caller: caller.kind });
      return err('personal_details');
    }

    let hashes: { device: string; ip: string } | null = null;
    if (visitor) {
      const h = await a.visitorHashes(input.deviceId as string);
      if (!h.ok) return err(h.code);
      hashes = h.value;
    }
    const admitted = await a.admit({
      key: input.idempotencyKey,
      account: visitor ? null : caller.accountId,
      device: hashes?.device ?? null,
      ipHash: hashes?.ip ?? null,
      kind: input.kind,
      area: input.area,
      crash: input.crash,
      allowEmail: !visitor && input.allowEmail,
      replyEmail: visitor ? input.replyEmail : null,
      screenshots: visitor ? [] : input.screenshots,
    });
    if (!admitted.ok) {
      if (admitted.code === 'rate_limited')
        a.log('info', 'feedback_limited', { caller: caller.kind });
      return err(admitted.code);
    }
    const item = admitted.value;
    const reference = { reference: item.reference };
    a.log('info', 'feedback_admitted', {
      submission_id: item.submissionId,
      kind: input.kind,
      caller: caller.kind,
      first_try: item.firstTry,
      ...(visitor ? { ip_source: a.ipSource } : {}),
    });
    if (item.state === 'sent') {
      a.log('info', 'feedback_duplicate', { submission_id: item.submissionId, found: 'database' });
      return ok(reference);
    }

    const filed = await file(input, a, item);
    if (!filed.ok) {
      a.log(filed.code === 'provider_config' ? 'error' : 'warn', 'feedback_github_failed', {
        code: filed.code,
        ...filed.params,
      });
      return err(filed.code);
    }
    const { issue, found } = filed.value;
    const recorded = await a.record(item.submissionId, issue);
    if (!recorded.ok) {
      // GitHub has it; the row stays pending and a retry finds the issue.
      a.log('warn', 'feedback_not_recorded', {
        submission_id: item.submissionId,
        code: recorded.code,
      });
    }
    if (found) {
      a.log('info', 'feedback_duplicate', {
        submission_id: item.submissionId,
        found: 'github',
        issue_number: issue,
      });
    } else {
      a.log('info', 'feedback_sent', {
        submission_id: item.submissionId,
        issue_number: issue,
        ms: a.clock() - started,
      });
    }
    return ok(reference);
  },
};
