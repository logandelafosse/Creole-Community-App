// send-feedback: files a member's or a visitor's problem or idea as an issue in
// the private feedback repo (PRD "Help and feedback" 3.6, 3.7). The database
// admits the item (api.admit_feedback: switches, limits, the reference, the
// member code) without ever seeing the text; the text goes from the request
// through this function's memory to GitHub. A retry with the same idempotency
// key finds the same row, and a retry after GitHub accepted but the record
// failed finds the issue by its reference before making a new one.
//
// Without the GitHub App secrets the answer is `not_configured` and nothing is
// admitted. Logs carry ids and codes only: never the text, an email address,
// a device id, an IP, the key or the reference.

import type { Caller } from '../_shared/caller.ts';
import type { IssueDraft } from '../_shared/github.ts';
import type { Logger } from '../_shared/log.ts';
import { err, ok, type Result } from '../_shared/result.ts';
import type { FunctionSpec } from '../_shared/serve.ts';

export type { IssueDraft };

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
const UI_LANGUAGES = ['en', 'fr', 'lou', 'es'] as const;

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
    uiLanguage: (typeof UI_LANGUAGES)[number];
  };
  /** Problems only. */
  device: { model: string; os: string } | null;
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
  /** A member's problem only, while feedback.attach_member_code is on. */
  memberCode: string | null;
  createdAt: string;
}

export interface SendFeedbackAdapter {
  /** False unless the four GitHub secrets are set. */
  configured: boolean;
  /** feedback.max_text_chars, through api.feedback_settings. */
  maxTextChars(): Promise<Result<number>>;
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
    const model = short(v.model, 60);
    const os = short(v.os, 40);
    return model && os ? { model, os } : undefined;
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
    !oneOf(UI_LANGUAGES, app.ui_language) ||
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
    // An idea's detail only; the phone only for a problem (ideas carry the app version alone).
    detail: idea ? detailText : null,
    area,
    crash: body.crash,
    app: { version, build, variant, platform: app.platform, uiLanguage: app.ui_language },
    device: idea ? null : device,
    allowEmail: body.allow_email,
    replyEmail: reply,
    deviceId,
    screenshots: (shots as string[]).map((s) => s.toLowerCase()),
  });
}

// The issue -------------------------------------------------------------------------------

/** The start every feedback title has for a reference; findIssue matches on it. */
export const titleStart = (reference: string) => `Feedback ${reference} ·`;

const APP_SECTION = '### Added by the app\n';

/**
 * The item's issue: its title start, or (renamed) the reference line in the
 * section the app added, the last one, so a member's text cannot fake it.
 */
export const matchesReference =
  (reference: string) =>
  ({ title, body }: { title: string; body: string }) =>
    title.startsWith(titleStart(reference)) ||
    body
      .slice(Math.max(0, body.lastIndexOf(APP_SECTION)))
      .split('\n')
      .includes(`- Reference: ${reference}`);

export function issueTitle(input: FeedbackInput, reference: string): string {
  return `${titleStart(reference)} ${input.kind}${input.area ? ` · ${input.area}` : ''}`;
}

const emailOk = (input: FeedbackInput, caller: Caller) =>
  caller.kind === 'visitor' ? input.replyEmail !== null : input.allowEmail;

export function issueLabels(input: FeedbackInput, caller: Caller): string[] {
  const problem = input.kind === 'problem';
  return [
    'feedback',
    'needs-triage',
    `kind:${input.kind}`,
    ...(input.area ? [`area:${input.area}`] : []),
    ...(problem ? [`platform:${input.app.platform}`] : []),
    ...(input.crash ? ['crash'] : []),
    ...(caller.kind === 'visitor' ? ['signed-out'] : []),
    ...(input.screenshots.length > 0 ? ['has-screenshots'] : []),
    ...(emailOk(input, caller) ? ['email-ok'] : []),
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

/** The time to the second in UTC; the database's own text if it is not a time. */
function received(createdAt: string): string {
  const at = Date.parse(createdAt);
  return Number.isNaN(at) ? plain(createdAt) : new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function issueBody(input: FeedbackInput, admitted: Admitted, caller: Caller): string {
  const problem = input.kind === 'problem';
  const visitor = caller.kind === 'visitor';
  const { app, device } = input;
  const lines = ['### What the member wrote', fenced(input.text)];
  if (input.detail) lines.push('### What it would help them do', fenced(input.detail));
  lines.push(
    '### Added by the app',
    `- Reference: ${plain(admitted.reference)}`,
    `- Type: ${problem ? "Something isn't working" : 'An idea'}`,
    `- Where: ${input.area ? AREAS[input.area] : 'not chosen'}`,
    `- App version: ${span(app.version)} (build ${span(app.build)}), ${span(app.variant)}`,
  );
  if (problem) {
    const code = visitor
      ? 'signed out'
      : admitted.memberCode
        ? plain(admitted.memberCode)
        : 'not attached';
    lines.push(
      `- Phone: ${device ? `${span(device.model)}, ${span(device.os)}` : 'not given'}`,
      `- App language: ${app.uiLanguage}`,
      `- Member code: ${code}`,
    );
  }
  const email = visitor
    ? input.replyEmail
      ? 'address given'
      : 'not allowed'
    : input.allowEmail
      ? 'allowed'
      : 'not allowed';
  lines.push(`- Email follow-up: ${email}`);
  if (input.screenshots.length > 0) {
    lines.push(`- Screenshots: ${input.screenshots.length} (private storage; see the runbook)`);
  }
  if (input.crash) lines.push('- Crash exception: yes');
  lines.push(`- Received: ${received(admitted.createdAt)}`, '');
  return lines.join('\n');
}

// handle ----------------------------------------------------------------------------------

/** The issue for the item: the one a retry finds by its reference, else a new one. */
async function file(
  input: FeedbackInput,
  a: SendFeedbackAdapter,
  caller: Caller,
  item: Admitted,
): Promise<Result<{ issue: number; found: boolean }>> {
  if (!item.firstTry) {
    const found = await a.findIssue(item.reference, item.createdAt);
    if (!found.ok) return found;
    if (found.value !== null) return ok({ issue: found.value, found: true });
  }
  const made = await a.createIssue({
    title: issueTitle(input, item.reference),
    body: issueBody(input, item, caller),
    labels: issueLabels(input, caller),
  });
  return made.ok ? ok({ issue: made.value, found: false }) : made;
}

export const spec: FunctionSpec<FeedbackInput, { reference: string }, SendFeedbackAdapter> = {
  name: 'send-feedback',
  callers: ['member', 'visitor'],
  parse,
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

    const filed = await file(input, a, caller, item);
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
