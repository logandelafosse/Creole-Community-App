// A feedback item as the phone keeps it (PRD "Help and feedback" 3.9): waiting
// to send, with what the member wrote, or sent, with only its reference. The
// text lives on this device until the team has it, and never after.

export type Kind = 'problem' | 'idea';

/** "Where in the app?" codes, as the send-feedback function takes them. */
export const AREAS = [
  'home',
  'news',
  'events',
  'library',
  'community',
  'messages',
  'profile',
  'settings',
  'sign_in',
  'other',
] as const;
export type Area = (typeof AREAS)[number];
export const isArea = (v: unknown): v is Area => (AREAS as readonly unknown[]).includes(v);

export type Platform = 'ios' | 'android' | 'web';
export type UiLanguage = 'en' | 'fr' | 'lou' | 'es';

/** Why a waiting item was kept: no connection, the member chose to, the daily limit, or the session ended. */
export type SavedWhy = 'offline' | 'later' | 'limit' | 'session';

/** An edited screenshot on this device; mediaId once uploaded (FB10). */
export type Screenshot = { uri: string; mediaId?: string };

type Common = {
  /** This item on this phone; never changes. */
  id: string;
  kind: Kind;
  area: Area | null;
  /** "The app keeps closing" (problems only). */
  crash: boolean;
  savedAt: string;
  savedWhy: SavedWhy;
};

export type WaitingItem = Common & {
  state: 'waiting';
  /** The idempotency key the function dedupes on. */
  key: string;
  /** A send got past the server's admission once, so an edit needs a new key. */
  admitted: boolean;
  text: string;
  /** Ideas only: "What would it help you do?" */
  detail: string | null;
  screenshots: Screenshot[];
  /** Members only: "Let the team email me". */
  allowEmail: boolean;
  /** Visitors only: "Email for a reply". */
  replyEmail: string | null;
};

/** What stays once the team has it: no text, screenshots or email. */
export type SentItem = Common & { state: 'sent'; sentAt: string; reference: string };

export type FeedbackItem = WaitingItem | SentItem;

/** What the write screens collect. */
export type FeedbackDraft = {
  kind: Kind;
  text: string;
  area?: Area | null;
  crash?: boolean;
  detail?: string | null;
  screenshots?: Screenshot[];
  allowEmail?: boolean;
  replyEmail?: string | null;
};

/** What the app adds, from the phone; the review screen shows it before the send. */
export type FeedbackEnv = {
  app: {
    version: string;
    build: string;
    variant: string;
    platform: Platform;
    uiLanguage: UiLanguage;
  };
  /** Model and system version (browser on web); null when unknown. */
  device: { model: string; os: string } | null;
  /** The app has a session. False for a visitor. */
  signedIn: boolean;
  /** A visitor's id from getDeviceId; null for a member. */
  deviceId: string | null;
  /** The member's code, for the review screen only: the server adds it to the issue. */
  memberCode: string | null;
};

// A web page's blob: address dies with the page, so it is never kept (as the composer draft).
export const keptScreenshots = (shots: readonly Screenshot[] | undefined): Screenshot[] =>
  (shots ?? []).flatMap((s) =>
    typeof s?.uri === 'string' && s.uri !== '' && !s.uri.startsWith('blob:')
      ? [typeof s.mediaId === 'string' ? { uri: s.uri, mediaId: s.mediaId } : { uri: s.uri }]
      : [],
  );

function fields(d: FeedbackDraft) {
  const idea = d.kind === 'idea';
  return {
    kind: d.kind,
    text: d.text,
    area: d.area ?? null,
    crash: !idea && (d.crash ?? false),
    detail: idea ? (d.detail ?? null) : null,
    screenshots: keptScreenshots(d.screenshots),
    allowEmail: d.allowEmail ?? false,
    replyEmail: d.replyEmail ?? null,
  };
}

/** A new item, waiting; its id and idempotency key from makeId (the app passes randomUUID). */
export function newFeedback(
  draft: FeedbackDraft,
  makeId: () => string,
  now: Date = new Date(),
): WaitingItem {
  return {
    id: makeId(),
    key: makeId(),
    admitted: false,
    state: 'waiting',
    savedAt: now.toISOString(),
    savedWhy: 'later',
    ...fields(draft),
  };
}

/**
 * The item with the member's changes. It keeps its key while the server never
 * admitted it; once a send got past admission, the server would answer the old
 * key with the old item, so an edit makes a new key.
 */
export function editFeedback(
  item: WaitingItem,
  changes: Partial<FeedbackDraft>,
  makeId: () => string,
): WaitingItem {
  const draft: FeedbackDraft = { ...item, ...changes };
  return {
    ...item,
    ...fields(draft),
    ...(item.admitted ? { key: makeId(), admitted: false } : {}),
  };
}

// validation --------------------------------------------------------------------------------

export type FeedbackProblem = {
  field: 'text' | 'detail' | 'replyEmail';
  code: 'required' | 'too_long' | 'invalid';
};

/** Characters as the function counts them (code points), after trimming. */
const length = (s: string) => [...s.trim()].length;

/** Characters left before max_text_chars; below 0 when over. */
export const charsLeft = (text: string, max: number) => max - length(text);

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** What stops a draft from going to review, field by field; empty when it can go. */
export function validateFeedback(
  draft: FeedbackDraft,
  settings: { maxTextChars: number },
): FeedbackProblem[] {
  const problems: FeedbackProblem[] = [];
  if (length(draft.text) === 0) problems.push({ field: 'text', code: 'required' });
  else if (charsLeft(draft.text, settings.maxTextChars) < 0)
    problems.push({ field: 'text', code: 'too_long' });
  if (draft.kind === 'idea' && draft.detail && charsLeft(draft.detail, settings.maxTextChars) < 0)
    problems.push({ field: 'detail', code: 'too_long' });
  const reply = draft.replyEmail?.trim();
  if (reply && (reply.length > 254 || !EMAIL.test(reply)))
    problems.push({ field: 'replyEmail', code: 'invalid' });
  return problems;
}
