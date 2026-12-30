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

// A screen's first path part, and the part of the app it belongs to.
const PATH_AREAS = new Map<string, Area>([
  ['home', 'home'],
  ['news', 'news'],
  ['events', 'events'],
  ['event', 'events'],
  ['library', 'library'],
  ['resource', 'library'],
  ['community', 'community'],
  ['community-rules', 'community'],
  ['group', 'community'],
  ['directory', 'community'],
  ['people', 'community'],
  ['messages', 'messages'],
  ['conversation', 'messages'],
  ['group-chat', 'messages'],
  ['actor', 'profile'],
  ['edit-profile', 'profile'],
  ['settings', 'settings'],
  ['delete-account', 'settings'],
  ['sign-in', 'sign_in'],
]);

/**
 * "Where in the app?" for the screen at this path (such as "/event/e1"), or
 * null when it belongs to no known part (US-FB-14). Route groups are skipped.
 */
export function areaForPath(path: string): Area | null {
  const parts = (path.split(/[?#]/)[0] ?? '').split('/');
  const first = parts.find((p) => p !== '' && !/^\(.*\)$/.test(p));
  return first ? (PATH_AREAS.get(first) ?? null) : null;
}

export type Platform = 'ios' | 'android' | 'web';
export type UiLanguage = 'en' | 'fr' | 'lou' | 'es';

/** Why a waiting item was kept: no connection, the member chose to, the daily limit, or the session ended. */
export type SavedWhy = 'offline' | 'later' | 'limit' | 'session';

/**
 * An edited screenshot on this device; mediaId once uploaded (FB10). uri is
 * null once a stored copy dropped a web page's blob: address.
 */
export type Screenshot = { uri: string | null; mediaId?: string };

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
  /**
   * Screenshots the stored copy could not keep (a web page's blob: address,
   * not yet uploaded): Review says they were taken out before the send.
   * Absent when none.
   */
  lostScreenshots?: number;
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
  /**
   * The member's code, for the review screen only: the server adds it to the
   * issue. ReviewFeedback reads it itself (useFeedbackMemberCode) and sets it here.
   */
  memberCode: string | null;
};

/**
 * Screenshots in a clean shape. A web page's blob: address dies with the page,
 * so a stored copy drops it (as the composer draft); an uploaded one keeps its
 * mediaId, which is all the send needs.
 */
export const keptScreenshots = (shots: readonly unknown[] | undefined, stored = false) =>
  (shots ?? []).flatMap((v): Screenshot[] => {
    const s = v as Partial<Screenshot> | null;
    const uri = typeof s?.uri === 'string' && s.uri !== '' ? s.uri : null;
    const kept = stored && uri?.startsWith('blob:') ? null : uri;
    const mediaId = typeof s?.mediaId === 'string' && s.mediaId !== '' ? s.mediaId : null;
    if (mediaId) return [{ uri: kept, mediaId }];
    return kept ? [{ uri: kept }] : [];
  });

/** Up to max characters of one line, as the function takes it: no control characters. */
const line = (s: string, max: number) =>
  [...s]
    .filter((c) => c.charCodeAt(0) >= 0x20 && c !== '\x7f')
    .slice(0, max)
    .join('')
    .trim();

/** The phone details the function takes (model ≤ 60, system ≤ 40); null when nothing is left. */
export function cleanDevice(device: FeedbackEnv['device']): FeedbackEnv['device'] {
  const model = device ? line(device.model, 60) : '';
  const os = device ? line(device.os, 40) : '';
  return model && os ? { model, os } : null;
}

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

/** A visitor's "Email for a reply", checked for shape only: empty, or one address of at most 254. */
export function isReplyEmail(value: string | null | undefined): boolean {
  const reply = value?.trim();
  return !reply || (reply.length <= 254 && EMAIL.test(reply));
}

/** What stops a draft from going to review, field by field; empty when it can go. */
export function validateFeedback(
  draft: FeedbackDraft,
  settings: { maxTextChars: number },
): FeedbackProblem[] {
  const problems: FeedbackProblem[] = [];
  // The function refuses U+0000 anywhere in what the member wrote.
  if (draft.text.includes('\u0000')) problems.push({ field: 'text', code: 'invalid' });
  else if (length(draft.text) === 0) problems.push({ field: 'text', code: 'required' });
  else if (charsLeft(draft.text, settings.maxTextChars) < 0)
    problems.push({ field: 'text', code: 'too_long' });
  const detail = draft.kind === 'idea' ? draft.detail : null;
  if (detail?.includes('\u0000')) problems.push({ field: 'detail', code: 'invalid' });
  else if (detail && charsLeft(detail, settings.maxTextChars) < 0)
    problems.push({ field: 'detail', code: 'too_long' });
  if (!isReplyEmail(draft.replyEmail)) problems.push({ field: 'replyEmail', code: 'invalid' });
  return problems;
}
